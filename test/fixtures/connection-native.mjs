import {EventEmitter} from 'node:events'
import {parentPort,workerData} from 'node:worker_threads'
const driver=new URL(import.meta.url).searchParams.get('driver')
const event=(kind,extra={})=>parentPort?.postMessage({fixtureEvent:{kind,...extra}})
export const RESP_TYPES={BLOB_STRING:1}
export class ErrorReply extends Error{}
const db1Releases=[], catalogReleases=[]
parentPort?.on('message',message=>{if(message.fixtureCatalogRelease)for(const release of catalogReleases.splice(0))release();if(message.fixtureRelease)for(const release of db1Releases.splice(0))release()})
class RedisClient extends EventEmitter{
  constructor(input){super();this.input=input;this.isOpen=false;event('open',{driver:'redis',database:input.database})}
  withTypeMapping(){return this}
  async connect(){this.isOpen=true}
  destroy(){this.isOpen=false;event('close',{database:this.input.database});this.emit('end')}
  async sendCommand(args){
    event('command',{database:this.input.database,args})
    if(args[0]==='PING')return 'PONG'
    if(args[0]==='INFO')return args[1]==='server'?'redis_version:7.0\r\n':''
    if(args[0]==='CONFIG')return ['databases','16']
    if(args[0]==='SCAN'){
      if(workerData?.blockRedisDb1&&Number(this.input.database)===1)await new Promise(resolve=>{db1Releases.push(resolve)})
      if(!this.isOpen)throw new Error('Socket closed')
      return ['0',[]]
    }
    return 'OK'
  }
}
export const createClient=input=>new RedisClient(input)
export const createCluster=createClient,createSentinel=createClient
export function createConnection(){
  const db=new EventEmitter();db.connection=db;db.stream=new EventEmitter()
  db.connect=callback=>queueMicrotask(()=>callback())
  db.destroy=()=>{event('close',{driver:'mysql'});db.emit('end')}
  db.end=async()=>db.destroy()
  const run=async sql=>{const text=typeof sql==='string'?sql:sql.sql;event('sql',{driver:'mysql',sql:text})
    if(workerData?.blockCatalog && text==='SHOW DATABASES')await new Promise(resolve=>catalogReleases.push(resolve))
    return [[{version:'8-fixture',db:'app'}],[]]}
  db.query=(sql,...args)=>{
    if(typeof sql==='object' && sql.rowsAsArray){
      const query=new EventEmitter()
      event('sql',{driver:'mysql',sql:sql.sql})
      queueMicrotask(()=>{query.emit('fields',[{name:'VALUE'}]);query.emit('result',['9007199254740993']);query.emit('end')})
      return query
    }
    return run(sql,...args)
  };db.execute=run;db.rollback=async()=>{};db.beginTransaction=async()=>{}
  db.promise=()=>({query:run,execute:run,rollback:async()=>{},beginTransaction:async()=>{}})
  event('open',{driver:'mysql'})
  return driver==='mysql2/promise'?Promise.resolve(db):db
}
export async function getConnection(){
  const db={oracleServerVersionString:'19-fixture',callTimeout:5000,
    execute:async (sql,_binds,options)=>{event('sql',{driver:'oracle',sql});if(options?.resultSet){
      let rows=[['9007199254740993']]
      return {metaData:[{name:'VALUE',dbTypeName:'NUMBER'}],resultSet:{getRows:async()=>{const page=rows;rows=[];return page},close:async()=>{}}}
    }return {rows:sql.includes('DB_UNIQUE_NAME')?[['INSTANCE','SERVICE','READER']]:[['SERVICE']],rowsAffected:1}},
    close:async()=>event('close',{driver:'oracle'}),break:async()=>{},rollback:async()=>{}}
  event('open',{driver:'oracle'});return db
}
export class Kafka{
  admin(){return {connect:async()=>event('open',{driver:'kafka'}),listTopics:async()=>['fixture-topic'],disconnect:async()=>event('close',{driver:'kafka'})}}
}
export const logLevel={ERROR:1},ConfigResourceTypes={TOPIC:2},AssignerProtocol={}
export default {createConnection,getConnection,Kafka,logLevel,ConfigResourceTypes,AssignerProtocol,initOracleClient(){},STRING:1,OUT_FORMAT_OBJECT:1}
