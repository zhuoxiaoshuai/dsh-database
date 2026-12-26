import {parentPort} from '../../src/host/data-sources/oracle/runtime-port.mjs'
parentPort.on('message',message=>parentPort.postMessage({requestId:message.requestId,result:message.payload}))
