import {oracleDialect} from '../../src/host/data-sources/oracle/driver.mjs'
import {parentPort} from 'node:worker_threads'
const db=await oracleDialect.openMaintenance({host:'fixture',port:1521,database:'SERVICE',username:'READER',password:'fixture',oracleMode:'service'})
await db.close();parentPort.postMessage({done:true})
