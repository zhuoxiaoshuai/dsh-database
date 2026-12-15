import test from 'node:test'
import assert from 'node:assert/strict'
import { sqlKnowledgeProvider } from '../src/host/data-sources/sql-knowledge.ts'
test('SQL provider decodes search without a raw Store dispatcher',async()=>{
 let seen;const result=await sqlKnowledgeProvider('mysql').dispatch({searchSummaries(...args){seen=args;return [{id:'one'}]}},'connection',{action:'template-search',query:'orders'})
 assert.deepEqual(result,{items:[{id:'one'}]});assert.deepEqual(seen,['orders','mysql','connection'])
})
