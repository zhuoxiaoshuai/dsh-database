import { fork, type Serializable } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Worker } from 'node:worker_threads'
import { databaseWorkspaceRoot } from './dsh-home.ts'

const LOG_FILE_MAX_BYTES = 128 * 1024
const LOG_FILE_KEEP_BYTES = 32 * 1024
/** 单次连接最多转存多少字节 stderr，避免异常刷屏把宿主主线程拖住 */
const STDERR_LOG_BUDGET_BYTES = 64 * 1024
/** 优雅结束后仍未退出则强杀，避免 terminate() 永久挂住插件卸载 */
const TERMINATE_GRACE_MS = 3000
/** 只保留 Node/OCI 的崩溃与告警形态行，业务 SQL 与口令不会被写进日志 */
const DIAGNOSTIC_LINE = /^(?:FATAL|WARNING|ERROR|(?:Type|Range|Reference|Syntax|URI)?Error\b|node:internal|\s{2,}at\s)/

/** 限额诊断日志：写失败不得影响连接建立与关闭。 */
function appendDiagnostic(line: string): void {
  try {
    const file = join(databaseWorkspaceRoot(), 'oracle-runtime.log')
    mkdirSync(dirname(file), { recursive: true })
    if (existsSync(file) && statSync(file).size > LOG_FILE_MAX_BYTES) writeFileSync(file, readFileSync(file).subarray(-LOG_FILE_KEEP_BYTES))
    appendFileSync(file, line.endsWith('\n') ? line : `${line}\n`, 'utf8')
  } catch { /* 诊断日志不可用时应继续工作 */ }
}

/** Worker-compatible transport; a Thick runtime never initializes OCI in the Host. */
export function createOracleProcess(url: URL): Worker {
  const options={windowsHide:true,serialization:'advanced' as const,stdio:['ignore','ignore','pipe','ipc'] as ['ignore','ignore','pipe','ipc'],execArgv:['--max-old-space-size=128']}
  const child=fork(fileURLToPath(url),[],options)
  const channel=new EventEmitter() as EventEmitter & {postMessage(value:unknown):void;terminate():Promise<number>}
  child.on('message',message=>channel.emit('message',message))
  child.on('error',error=>{appendDiagnostic(`[error] ${error.name}: ${error.message}`);channel.emit('error',error)})
  child.on('exit',(code,signal)=>{appendDiagnostic(`[exit] code=${code ?? 'null'} signal=${signal ?? 'null'}`);channel.emit('exit',code ?? 1)})
  let remaining=STDERR_LOG_BUDGET_BYTES
  child.stderr?.on('data',(chunk:Buffer)=>{
    if(remaining<=0)return
    const kept=chunk.toString('utf8').split(/\r?\n/).filter(line=>DIAGNOSTIC_LINE.test(line))
    if(!kept.length)return
    const text=kept.map(line=>line.slice(0,400)).join('\n')
    remaining-=Buffer.byteLength(text,'utf8')
    appendDiagnostic(text)
  })
  channel.postMessage=value=>{if(!child.connected)throw new Error('Oracle 执行进程已关闭。');child.send(value as Serializable)}
  channel.terminate=()=>new Promise(resolve=>{
    if(child.exitCode!==null||child.signalCode){resolve(child.exitCode??1);return}
    const timer=setTimeout(()=>{
      try{child.kill('SIGKILL')}catch{console.warn('[database] Oracle 执行进程强杀失败。')}
      resolve(1)
    },TERMINATE_GRACE_MS)
    timer.unref?.()
    child.once('exit',code=>{clearTimeout(timer);resolve(code??1)})
    try{child.kill()}catch{clearTimeout(timer);resolve(1)}
  })
  return channel as unknown as Worker
}
