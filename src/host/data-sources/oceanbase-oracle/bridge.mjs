import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join, isAbsolute, dirname, delimiter } from 'node:path'
import { access } from 'node:fs/promises'
import { EventEmitter } from 'node:events'

const FRAME = 2 * 1024 * 1024
export function javaExecutable(env = process.env) {
  if (env.DSH_DATABASE_JAVA) {
    if (!isAbsolute(env.DSH_DATABASE_JAVA)) throw new Error('DSH_DATABASE_JAVA 必须是 Java 可执行文件的绝对路径。')
    return env.DSH_DATABASE_JAVA
  }
  return env.JAVA_HOME ? join(env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java') : 'java'
}
export class JdbcBridge extends EventEmitter {
  #child; #pending = new Map(); #containment = new Map(); #next = 0; #buffer = Buffer.alloc(0); #closed = false; #ready; #exited = Promise.resolve(); #started = false
  constructor({ executable = javaExecutable(), jar = fileURLToPath(new URL('./oceanbase-bridge.jar', import.meta.url)), classpath, main = 'local.dsh.ObBridge' } = {}) {
    super()
    this.#ready = (async () => {
      await access(jar)
      if (this.#closed) throw new Error('JDBC bridge closed')
      // Only trusted Node callers choose classpath/main (fixtures); connection inputs never reach these options.
      const driver = join(dirname(jar),'oceanbase-client-2.4.11.jar')
      this.#child = spawn(executable, ['-Xmx128m', '-cp', classpath || [driver,jar].join(delimiter), main], { windowsHide: true, stdio: ['pipe','pipe','pipe'] })
      this.#exited = new Promise(resolve => { this.#child.once('exit',resolve); this.#child.once('error',resolve) })
      this.#child.stdout.on('data', chunk => this.#receive(chunk))
      this.#child.stderr.on('data', () => {}) // no vendor diagnostics containing SQL or credentials
      this.#child.stdin.on('error', error => this.#fail(error))
      this.#child.on('error', () => this.#fail(Object.assign(new Error('无法启动 Java，请检查 DSH_DATABASE_JAVA、JAVA_HOME 或 PATH。'),{category:'configuration'})))
      this.#child.on('exit', () => this.#fail(Object.assign(new Error(this.#started?'JDBC bridge 已退出，数据库会话已失效。':'JDBC bridge 未能启动，请检查 Java 8 及以上版本和安装文件。'),{category:this.#started?'network':'configuration'})))
      const hello = await this.#send('hello', {}, 5000)
      if (hello.version !== 2 || hello.driver !== '2.4.11') throw new Error('JDBC bridge 版本不匹配。')
      const major=Number(String(hello.java).replace(/^1\./,'').split('.')[0])
      if(!Number.isInteger(major)||major<8)throw new Error('OceanBase 需要 Java 8 及以上版本。')
      this.#started=true
      return hello
    })().catch(error => { if(!this.#started)error.category='configuration';this.#fail(error); throw error })
    this.#ready.catch(() => {})
  }
  get pid() { return this.#child?.pid }
  get closed() { return this.#closed }
  async ready() { return this.#ready }
  #receive(chunk) {
    this.#buffer = Buffer.concat([this.#buffer, chunk])
    for (;;) {
      const end = this.#buffer.indexOf(10)
      if (end < 0) { if (this.#buffer.length > FRAME) this.#fail(new Error('JDBC bridge 响应超过上限。')); return }
      if (end > FRAME) { this.#fail(new Error('JDBC bridge 响应超过上限。')); return }
      const raw = this.#buffer.subarray(0,end); this.#buffer = this.#buffer.subarray(end+1)
      let response
      try { response = JSON.parse(raw.toString('utf8')) } catch { this.#fail(new Error('JDBC bridge 响应格式无效。')); return }
      if (response.v !== 2 || typeof response.id !== 'string' || (!!response.error === !!response.result)) { this.#fail(new Error('JDBC bridge 响应身份无效。')); return }
      if (!this.#pending.has(response.id)) {
        // IDs are monotonically allocated by this process. Completed/expired IDs are stale receipts.
        if (/^[1-9]\d*$/.test(response.id) && Number.isSafeInteger(Number(response.id)) && Number(response.id) <= this.#next) continue
        this.#fail(new Error('JDBC bridge 响应身份无效。'));return
      }
      const pending = this.#pending.get(response.id); this.#pending.delete(response.id); clearTimeout(pending.timer)
      if (response.error) {
        const e = response.error
        const sqlState=String(e.sqlState || ''),vendorCode=Number(e.vendorCode || 0)
        const category=/^08/.test(sqlState)?'network':/^28/.test(sqlState)||[1017,28000,28001].includes(vendorCode)?'authentication':sqlState==='42501'||vendorCode===1031?'permission':'operation'
        pending.reject(Object.assign(new Error(String(e.message || 'JDBC operation failed')), { code: 'OB_JDBC', sqlState, vendorCode, category }))
      } else pending.resolve(response.result)
    }
  }
  #fail(error) {
    if (this.#closed) return
    this.#closed = true
    const safe = Object.assign(error instanceof Error ? error : new Error('JDBC bridge failed'), { code: 'OB_BRIDGE_CLOSED', category: error?.category || 'network' })
    for (const pending of this.#pending.values()) { clearTimeout(pending.timer); pending.reject(safe) }
    this.#pending.clear(); this.#child?.stdin.destroy(); this.#child?.kill()
    this.emit('lost', safe)
  }
  #send(op, input, timeout) {
    if (this.#closed || !this.#child) return Promise.reject(new Error('JDBC bridge closed'))
    if (this.#pending.size >= 32) return Promise.reject(new Error('JDBC bridge 请求过多。'))
    const id = String(++this.#next)
    const data = JSON.stringify({ ...input, op, id, v: 2 }) + '\n'
    if (Buffer.byteLength(data) > FRAME) return Promise.reject(new Error('JDBC bridge 请求超过上限。'))
    return new Promise((resolve,reject) => {
      const timer = Number.isFinite(timeout) ? setTimeout(() => {
        const error = Object.assign(new Error('JDBC 操作超时；正在隔离对应会话，已派发写入需要核验。'), {code:'OB_BRIDGE_TIMEOUT',category:'network'})
        this.#pending.delete(id)
        if(op==='open') {
          // Keep the creator's reservation until Java confirms late-resource cleanup.
          void this.#send('open-cancel',{openId:input.openId},10000).then(()=>reject(error),async failure=>{this.#fail(failure);await this.waitClosed();reject(error)})
          return
        }
        reject(error)
        if (!input.session || ['cancel','close'].includes(op)) {this.#fail(error);return}
        // Controls have their own Java executor. Only failed containment poisons the bridge.
        const entry = {settled:false,promise:this.#send('cancel',{session:input.session},1500).then(
          () => this.#send('close',{session:input.session},2000)
        )}
        this.#containment.set(input.session,entry)
        void entry.promise.catch(failure => this.#fail(failure)).finally(() => {
          entry.settled=true
          for(const [session,retired] of this.#containment) {
            if(this.#containment.size<=128)break
            if(retired.settled)this.#containment.delete(session)
          }
        })
      }, timeout) : undefined
      this.#pending.set(id,{ resolve,reject,timer })
      this.#child.stdin.write(data, error => { if (error) this.#fail(error) })
    })
  }
  async request(op, input = {}, timeout = 30000, {signal} = {}) {
    await this.#ready
    if(op==='open') {
      const openId=randomUUID()
      if(signal?.aborted)throw Object.assign(new Error('建连已取消。'),{cancelled:true})
      let abort
      const cancelled=new Promise((_,reject)=>{
        abort=()=>{void this.#send('open-cancel',{openId},10000).then(()=>reject(Object.assign(new Error('建连已取消。'),{cancelled:true})),async failure=>{this.#fail(failure);await this.waitClosed();reject(failure)})}
      })
      const pending=this.#send(op,{...input,openId},timeout)
      signal?.addEventListener('abort',abort,{once:true})
      try {
        const result=await Promise.race([pending,cancelled])
        if(signal?.aborted)throw Object.assign(new Error('建连已取消。'),{cancelled:true})
        await this.#send('open-accept',{openId},2000)
        return result
      } catch(error) {
        if(!this.closed)await this.#send('open-cancel',{openId},10000).catch(async failure=>{this.#fail(failure);await this.waitClosed()})
        if(signal?.aborted)throw Object.assign(new Error('建连已取消。'),{cancelled:true})
        throw error
      } finally {signal?.removeEventListener('abort',abort)}
    }
    const contained=this.#containment.get(input.session)
    if(contained) {
      if(['cancel','close'].includes(op)) {await contained.promise;return {closed:true}}
      throw Object.assign(new Error('JDBC session closed after timeout'),{code:'OB_SESSION_CLOSED',sqlState:'08003',category:'network'})
    }
    return this.#send(op,input,timeout)
  }
  async waitClosed() { await this.#exited }
  async close() {
    if (!this.#child || this.#closed) { this.#fail(new Error('JDBC bridge closed')); await this.#exited; return }
    const child = this.#child
    const exited = new Promise(resolve => child.once('exit', resolve))
    child.stdin.end()
    const timer = setTimeout(() => child.kill(), 2500)
    await exited; clearTimeout(timer)
  }
}

/** Translate only numeric bind tokens outside strings, q-quotes, identifiers and comments. */
export function jdbcBindings(sql, params = []) {
  let text = '', ordered = [], i = 0, found = false
  while (i < sql.length) {
    const start = i
    if (sql.startsWith('--', i)) { const n=sql.indexOf('\n', i); i=n<0?sql.length:n+1 }
    else if (sql.startsWith('/*', i)) { const n=sql.indexOf('*/', i+2); if(n<0) throw new Error('未闭合 SQL 注释。'); i=n+2 }
    else if (/[qQ]/.test(sql[i]) && sql[i+1] === "'") {
      const open=sql[i+2], close=({'[':']','{':'}','(':')','<':'>'})[open] || open
      const n=sql.indexOf(close+"'", i+3); if(n<0) throw new Error('未闭合 SQL 字符串。'); i=n+2
    } else if (sql[i] === "'" || sql[i] === '"') {
      const quote=sql[i++]; let closed=false
      while(i<sql.length) { if(sql[i++]===quote) { if(sql[i]===quote) i++; else {closed=true;break} } }
      if(!closed) throw new Error('未闭合 SQL 字符串。')
    } else if (sql[i] === ':' && /^:\d+\b/.test(sql.slice(i))) {
      const token=sql.slice(i).match(/^:(\d+)\b/); const position=Number(token[1])-1
      if(position<0 || position>=params.length) throw new Error('SQL 参数缺失。')
      found=true; ordered.push(params[position]); text+='?'; i+=token[0].length; continue
    } else i++
    text+=sql.slice(start,i)
  }
  return { sql:text, params:found?ordered:params }
}
