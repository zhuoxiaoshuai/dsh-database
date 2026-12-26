import { parentPort as threadPort } from 'node:worker_threads'
import { EventEmitter } from 'node:events'
const ipc = new EventEmitter()
if (!threadPort && process.send) {
  process.on('message', message => ipc.emit('message', message))
  process.once('disconnect', () => {ipc.emit('close');setTimeout(()=>process.exit(0),1000).unref()})
}
ipc.postMessage = value => {if(process.connected)process.send(value)}
export const parentPort = threadPort || ipc
