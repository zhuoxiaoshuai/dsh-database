import { createHash } from 'node:crypto'
import { oracleType, oracleInterval } from '../../../shared/oracle-types.mjs'
import { bindExtendedOracleTemporal, normalizeOracleFetchedString } from '../../../shared/oracle-temporal.mjs'

export function bindOracleValue(column, input, placeholder) {
  const policy = oracleType(column)
  if (!policy.writable) throw new Error(policy.reason || '该字段不可编辑。')
  const tagged = input && typeof input === 'object' && !Array.isArray(input) ? input : undefined
  if (tagged?.kind === 'upload') {
    if (!['lob','xml'].includes(policy.kind) || policy.base === 'BFILE' || typeof tagged.id !== 'string' || !/^[a-f0-9]{64}$/.test(tagged.sha256)) throw new Error('上传引用与字段类型不匹配。')
    return { value: { oracleType: policy.base, upload: tagged.id, sha256: tagged.sha256, originalSha256: tagged.originalSha256 }, expression: policy.kind === 'xml' ? `XMLTYPE(${placeholder})` : placeholder }
  }
  if (tagged?.kind === 'empty-lob') {
    if (!['CLOB','NCLOB','BLOB'].includes(policy.base)) throw new Error('此字段不能使用空 LOB。')
    return { value: {oracleType: policy.base, value: ''}, expression: placeholder }
  }
  if (policy.kind === 'object') {
    if (!tagged || tagged.kind !== 'object' || !tagged.value || typeof tagged.value !== 'object') throw new Error('对象字段需要带类型的结构化值。')
    return {value:{oracleType:'OBJECT', typeName:column.typeName || `${column.typeOwner}.${column.type}`, value:tagged.value,sourceRef:tagged.sourceRef}, expression:placeholder}
  }
  if (policy.base === 'BFILE') {
    if (!tagged || tagged.kind !== 'bfile' || !/^[\w$#]{1,128}$/.test(tagged.directory) || typeof tagged.filename !== 'string' || !tagged.filename || tagged.filename.length>1024 || /[\x00-\x1f/\\]/.test(tagged.filename)) throw new Error('BFILE 需要目录别名和文件名。')
    return {value:JSON.stringify([tagged.directory,tagged.filename]), expression:`(SELECT BFILENAME(j.dir,j.file_name) FROM JSON_TABLE(${placeholder}, '$' COLUMNS (dir VARCHAR2(128) PATH '$[0]',file_name VARCHAR2(1024) PATH '$[1]')) j)`}
  }
  const value = tagged?.kind === 'bytes' ? tagged.value : tagged?.value ?? input
  if (typeof value !== 'string') throw new Error('字段值需要原始字符串或明确的类型标签。')
  if (policy.kind === 'temporal') {
    return bindExtendedOracleTemporal(column,value,placeholder)
  }
  if (policy.kind === 'interval') return { value:oracleInterval(column,value), expression:`${/YEAR/.test(policy.base) ? 'TO_YMINTERVAL' : 'TO_DSINTERVAL'}(${placeholder})` }
  if (policy.kind === 'number') {
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value.trim())) throw new Error('Oracle 数值格式无效。')
    const [rawMantissa,rawExponent='0']=value.trim().replace(/^[+-]/,'').toLowerCase().split('e')
    const coefficient=rawMantissa.replace('.','').replace(/^0+/,'')
    const power=coefficient.length-1+Number(rawExponent)-(rawMantissa.split('.')[1]||'').length
    if(coefficient && (coefficient.replace(/0+$/,'').length>38 || !Number.isFinite(power) || power < -130 || power > 125))throw new Error('Oracle NUMBER 有效数字或指数超出无损范围。')
    const definition=/NUMBER\(\s*(\d+|\*)\s*(?:,\s*(-?\d+))?\)/i.exec(column.type || '')
    const precision=definition ? (definition[1]==='*'?38:Number(definition[1])) : column.precision
    const scale=definition ? Number(definition[2] || 0) : column.scale
    if(precision!=null && scale!=null && Number(scale)!==-127) {
      const [mantissa,exponent='0']=value.trim().replace(/^[+-]/,'').toLowerCase().split('e')
      const fraction=(mantissa.split('.')[1] || '').length
      let digits=mantissa.replace('.','').replace(/^0+/,'') || '0'
      const shift=Number(exponent)-fraction+Number(scale)
      if(Math.abs(shift)>1000)throw new Error('Oracle 数值超出指数范围。')
      if(shift<0) {if(digits!=='0' && !digits.endsWith('0'.repeat(-shift)))throw new Error('数值会被字段精度舍入，请明确调整后再提交。');digits=digits.slice(0,Math.max(0,digits.length+shift))}
      else if(digits!=='0')digits+='0'.repeat(shift)
      if(digits.replace(/^0+/,'').length>Number(precision))throw new Error('数值超过字段精度。')
    }
    // NLS_NUMERIC_CHARACTERS is fixed on every maintenance and query session.
    return {value:value.trim(), expression:`TO_NUMBER(${placeholder})`}
  }
  if (policy.kind === 'float') {
    if (!/^(?:[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[+-]?(?:Infinity|Inf)|NaN)$/i.test(value.trim())) throw new Error('Oracle 浮点格式无效。')
    return {value:{oracleType:policy.base,value:value.trim()}, expression:placeholder}
  }
  if (policy.binary) {
    const text = value.replace(/^0x/i,'')
    if (!/^(?:[a-f0-9]{2})*$/i.test(text)) throw new Error('二进制字段需要完整的十六进制字节。')
    const max = Number(column.byteLength || column.length || (policy.base === 'RAW' ? 2000 : 16384))
    if (policy.kind === 'binary' && text.length / 2 > max) throw new Error('二进制值超过字段长度。')
    return {value:{oracleType:policy.base,value:text,encoding:'hex'},expression:placeholder}
  }
  if (policy.kind === 'lob' || policy.kind === 'xml') return {value:{oracleType:policy.kind === 'xml' ? 'CLOB' : policy.base,value},expression:policy.kind === 'xml' ? `XMLTYPE(${placeholder})` : placeholder}
  if (policy.kind === 'text') {
    const n = Number(column.length), bytes = Number(column.byteLength)
    if (n && Array.from(value).length > n || column.charUsed === 'B' && bytes && Buffer.byteLength(value) > bytes) throw new Error('文本超过字段字符或字节长度。')
    if(/^N(?:CHAR|VARCHAR2)/.test(policy.base))return {value:{oracleType:policy.base==='NCHAR'?'NCHAR':'NVARCHAR',value},expression:placeholder}
  }
  return {value,expression:placeholder}
}

export function oracleColumnDescriptor(meta) {
  const type = meta.dbTypeName || meta.type || meta.dbType?.columnTypeName || 'UNKNOWN'
  const objectType = meta.dbTypeClass?.prototype
  const policy = oracleType({...meta, type, objectType})
  return {name:meta.name,type,kind:policy.kind,precision:meta.precision,scale:meta.scale,byteLength:meta.byteSize ?? meta.byteLength,
    binary:policy.binary,capabilities:{writable:policy.writable,sortable:policy.sortable,filters:policy.filters},reason:policy.reason,
    ...(objectType ? {typeOwner:objectType.schema,typeName:objectType.fqn,attributes:Object.entries(objectType.attributes || {}).map(([name,a]) => ({name,type:a.typeName,precision:a.precision,scale:a.scale}))} : {})}
}

export function encodeOracleScalar(value, meta, depth = 0) {
  if (value == null) return null
  if (depth > 12) throw new Error('对象嵌套超过 12 层。')
  const policy = oracleType(meta)
  if (value instanceof Uint8Array) return '0x' + Buffer.from(value).toString('hex')
  if (typeof value === 'string') return policy.kind === 'temporal' ? normalizeOracleFetchedString(value.replace(/ AD$/,'')) : value
  if (policy.kind === 'interval' && typeof value === 'object') {
    const sign=Object.values(value).some(v=>typeof v==='number'&&v<0)?'-':'+'
    if('years' in value)return `${sign}${Math.abs(value.years)}-${String(Math.abs(value.months)).padStart(2,'0')}`
    return `${sign}${Math.abs(value.days)} ${String(Math.abs(value.hours)).padStart(2,'0')}:${String(Math.abs(value.minutes)).padStart(2,'0')}:${String(Math.abs(value.seconds)).padStart(2,'0')}.${String(Math.abs(value.fseconds)).padStart(9,'0')}`
  }
  if (typeof value === 'number') return Object.is(value,-0) ? '-0' : String(value)
  if (typeof value === 'bigint') return value.toString()
  if (value instanceof Date) throw new Error('时间字段未经无损读取转换。')
  if (typeof value === 'object') {
    if (typeof value.getData === 'function' || typeof value.getRows === 'function') throw new Error('此值需要通过大字段通道读取。')
    const encode = (item, level) => {
      if (level > 12) throw new Error('对象嵌套超过 12 层。')
      if (item == null) return null
      if (typeof item === 'bigint' || typeof item === 'number') return Object.is(item,-0) ? '-0' : String(item)
      if (typeof item !== 'object') return item
      if (item instanceof Uint8Array) return {$bytes:Buffer.from(item).toString('hex')}
      if (typeof item.getData === 'function') return {$unavailable:'嵌套 LOB 需要大字段读取通道'}
      if (item.isCollection && typeof item.getKeys === 'function') return {$type:item.fqn,$collection:item.getKeys().map(key => ({index:key,value:encode(item.getElement(key),level+1)}))}
      if (Array.isArray(item)) return item.map(v => encode(v,level+1))
      const attributes = item.attributes || item.constructor?.prototype?.attributes
      return Object.fromEntries((attributes ? Object.keys(attributes) : Object.keys(item)).map(key => [key,encode(item[key],level+1)]))
    }
    return JSON.stringify(encode(value,depth))
  }
  throw new Error('数据库返回了未识别的值类型。')
}

export async function hydrateOracleBinds(connection, params, resources, connectionId) {
  const oracle = (await import('oracledb')).default
  const cleanup = []
  const values = []
  try {
    for (const param of params) {
      if (!param || typeof param !== 'object' || !param.oracleType) { values.push(param); continue }
      if (param.upload) {
        const upload = await resources.uploadFile(param.upload,param.sha256,connectionId)
        const lob = await connection.createLob(param.oracleType === 'BLOB' ? oracle.BLOB : param.oracleType === 'NCLOB' ? oracle.NCLOB : oracle.CLOB)
        cleanup.push(async () => {await lob.close().catch(()=>{})})
        const { createReadStream } = await import('node:fs')
        const input=createReadStream(upload.path),decoder=param.oracleType==='BLOB'?undefined:new TextDecoder('utf-8',{fatal:true})
        const ignoreError=()=>{};lob.on('error',ignoreError)
        const write=part=>new Promise((resolve,reject)=>lob.write(part,error=>error?reject(error):resolve()))
        for await(const bytes of input){const part=decoder?decoder.decode(bytes,{stream:true}):bytes;if(part.length)await write(part)}
        if(decoder){const tail=decoder.decode();if(tail)await write(tail)}
        await new Promise((resolve,reject)=>{const fail=error=>reject(error);lob.once('error',fail);lob.end(()=>{lob.off('error',fail);resolve()})})
        values.push({type:param.oracleType === 'BLOB' ? oracle.BLOB : param.oracleType === 'NCLOB' ? oracle.NCLOB : oracle.CLOB,val:lob})
      } else if (param.oracleType === 'OBJECT') {
        const Type = await connection.getDbObjectClass(param.typeName)
        // Server constructors keep decimal NUMBER attributes out of JS Number.
        const args=[]
        const construct=async original=>{
          if(original && original.fqn!==Type.prototype.fqn)throw new Error('对象原值引用类型不匹配。')
          const expression=await objectConstructor(Type,param.value,args,0,original)
          const nested=await hydrateOracleBinds(connection,args,resources,connectionId)
          cleanup.push(nested.close)
          const result=await connection.execute(`SELECT ${expression} FROM DUAL`,nested.values)
          return {type:Type,val:result.rows[0][0]}
        }
        values.push(param.sourceRef?await resources.withObject(param.sourceRef,connectionId,construct):await construct())
      } else if(param.copyLob) {
        const type=oracle['DB_TYPE_'+param.oracleType],lob=await connection.createLob(type)
        cleanup.push(async()=>{await lob.close().catch(()=>{})});lob.on('error',()=>{})
        let offset=1
        while(offset<=param.copyLob.length){const part=await param.copyLob.getData(offset,Math.min(16384,param.copyLob.length-offset+1));if(!part.length)throw new Error('对象大字段读取未完成。');await new Promise((resolve,reject)=>lob.write(part,error=>error?reject(error):resolve()));offset+=part.length}
        await new Promise(resolve=>lob.end(resolve));values.push({type,val:lob})
      } else {
        if(['CLOB','NCLOB','BLOB'].includes(param.oracleType) && param.value===''){const lob=await connection.createLob(param.oracleType==='BLOB'?oracle.BLOB:param.oracleType==='NCLOB'?oracle.NCLOB:oracle.CLOB);cleanup.push(async()=>{await lob.close().catch(()=>{})});values.push({type:lob.type,val:lob});continue}
        const type = oracle['DB_TYPE_' + (param.oracleType === 'LONG RAW' ? 'LONG_RAW' : param.oracleType)]
        let val = param.value
        if (param.encoding === 'hex') val = Buffer.from(val,'hex')
        else if (param.oracleType.startsWith('BINARY_')) val = /^[-+]?inf(?:inity)?$/i.test(val) ? (val[0] === '-' ? -Infinity : Infinity) : Number(val)
        else if (param.oracleType === 'BLOB') val = Buffer.from(val)
        values.push({type,val})
      }
    }
    return {values,close:async () => {for(const fn of cleanup) await fn()}}
  } catch(error) {for(const fn of cleanup) await fn();throw error}
}

async function objectConstructor(Type,raw,params,depth=0,original) {
  if(depth>12)throw new Error('对象嵌套超过 12 层。')
  if(raw===null){params.push(null);return ':'+params.length}
  const meta=Type.prototype, quote=s=>'"'+String(s).replaceAll('"','""')+'"'
  const name=quote(meta.schema)+'.'+quote(meta.name)
  const scalar=async(info,value,old)=>{
    if(info.typeClass)return objectConstructor(info.typeClass,value,params,depth+1,old)
    if(value===null){params.push(null);return ':'+params.length}
    if(value && Object.hasOwn(value,'$lob')){if(!old||typeof old.getData!=='function'||!['CLOB','NCLOB','BLOB'].includes(info.typeName))throw new Error('保留对象大字段需要有效的原值引用。');params.push({oracleType:info.typeName,copyLob:old});return ':'+params.length}
    if(typeof value==='number')throw new Error('对象数值属性必须使用精确字符串，不能使用 JSON 数字。')
    if(value?.$bytes)value={kind:'bytes',value:value.$bytes}
    const bound=bindOracleValue({type:info.typeName,precision:info.precision,scale:info.scale},value,':'+(params.length+1))
    params.push(bound.value);return bound.expression
  }
  const expressions=[]
  if(meta.isCollection) {
    const items=Array.isArray(raw)?raw:raw?.$collection
    if(!Array.isArray(items)||items.length>1000)throw new Error('集合值无效或超过 1000 项。')
    for(let i=0;i<items.length;i++){
      const entry=Array.isArray(raw)?{index:i,value:items[i]}:items[i]
      if(entry.index!==i)throw new Error('稀疏集合保留索引用于查看，当前构造写入只支持连续索引。')
      expressions.push(await scalar({typeName:meta.elementTypeName,typeClass:meta.elementTypeClass},entry.value,original?.getElement(i)))
    }
  } else {
    if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('对象属性无效。')
    const attributes=meta.attributes
    if(Object.keys(raw).some(key=>!Object.hasOwn(attributes,key)))throw new Error('对象包含未声明属性。')
    for(const [key,info]of Object.entries(attributes))expressions.push(await scalar(info,raw[key]??null,original?.[key]))
  }
  return `${name}(${expressions.join(',')})`
}

/** Canonical streaming object representation; never emits live locator IDs. */
/** Offsets are one-based UTF-16 units. Read one extra unit to detect a split pair. */
export async function readOracleTextChunk(value, offset, count) {
  const remaining = value.length - offset + 1
  if (remaining <= count) return value.getData(offset, remaining)
  let text
  try { text = await value.getData(offset, count + 1) }
  catch (error) {
    // Some Oracle clients reject an amount ending inside a supplementary character.
    if (error.errorNum !== 22831 && error.code !== 'ORA-22831') throw error
    text = await value.getData(offset, count)
  }
  const splitPair = /[\uD800-\uDBFF]/.test(text[count - 1] || '') && /[\uDC00-\uDFFF]/.test(text[count] || '')
  return text.slice(0, splitPair ? count === 1 ? 2 : count - 1 : count)
}

export async function* oracleObjectParts(value,depth=0) {
  if(depth>12)throw new Error('对象嵌套超过 12 层。')
  if(value==null){yield 'null';return}
  if(typeof value!=='object'){yield JSON.stringify(typeof value==='number'||typeof value==='bigint'?String(value):value);return}
  if(value instanceof Date)throw new Error('对象时间属性需要显式 SQL 投影以保留数据库精度。')
  if(value instanceof Uint8Array){yield JSON.stringify({$bytes:Buffer.from(value).toString('hex')});return}
  if(typeof value.getData==='function'){
    const binary=['BLOB','BFILE'].includes(value.type?.columnTypeName)
    if(value.type?.columnTypeName==='BFILE'){yield JSON.stringify({$bfile:value.getDirFileName()});return}
    yield binary?'{"$bytes":"':'{"$lob":"'
    for(let offset=1;offset<=value.length;){const part=binary?await value.getData(offset,Math.min(16384,value.length-offset+1)):await readOracleTextChunk(value,offset,16384);if(!part.length)throw new Error('对象大字段读取未完成。');yield binary?Buffer.from(part).toString('hex'):JSON.stringify(part).slice(1,-1);offset+=part.length}
    yield '"}';return
  }
  if(value.isCollection&&typeof value.getKeys==='function'){
    yield '{"$type":'+JSON.stringify(value.fqn)+',"$collection":[';let first=true
    for(const index of value.getKeys()){if(!first)yield ',';first=false;yield '{"index":'+index+',"value":';yield*oracleObjectParts(value.getElement(index),depth+1);yield '}'}
    yield ']}';return
  }
  const array=Array.isArray(value),keys=array?value.map((_,i)=>i):Object.keys(value.attributes||value)
  yield array?'[':'{';let first=true
  for(const key of keys){if(!first)yield ',';first=false;if(!array)yield JSON.stringify(key)+':';yield*oracleObjectParts(value[key],depth+1)}
  yield array?']':'}'
}

export async function digestOracleObject(value,signal,maxBytes=256*1024*1024) {
  const hash=createHash('sha256');let bytes=0
  for await(const part of oracleObjectParts(value)){if(signal?.aborted)throw new Error('摘要计算已取消。');bytes+=Buffer.byteLength(part);if(bytes>maxBytes)throw new Error('对象内容超过摘要校验上限。');hash.update(part)}
  return {sha256:hash.digest('hex'),bytes}
}
