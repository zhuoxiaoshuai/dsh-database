import {kafkaTarget} from './connection-rules.mjs'
import {connectionFingerprint} from './connection-input.ts'
import type {SourceConnectionInput,SourceConnectionSettings} from './workbench.ts'
export function reusableLogin(saved:SourceConnectionSettings|undefined,input:SourceConnectionInput):boolean {
  if(!saved||saved.dialect!==input.dialect||input.caPem||input.resetSavedCa)return false
  if(saved.dialect==='kafka'||input.dialect==='kafka')return JSON.stringify(kafkaTarget(saved))===JSON.stringify(kafkaTarget(input))
  return connectionFingerprint(saved)===connectionFingerprint(input)
}
