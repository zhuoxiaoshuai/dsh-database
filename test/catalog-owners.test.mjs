import test from 'node:test'
import assert from 'node:assert/strict'
import {CatalogOwner} from '../src/client/sql/catalog-owner.ts'

test('workspace catalog transport survives pane remounts and keeps loaded data across carrier generations',async()=>{
 const owner=new CatalogOwner(),row={id:'same',generation:'g1',dialect:'mysql',live:true}
 const calls=[]
 const host={catalog:async()=>{calls.push('call');return {items:[{name:'x'}]}}}
 const cache=owner.get(host,[row],()=>{})
 assert.equal(owner.get(host,[row],()=>{}),cache)
 await cache.loadSchemas(row)
 assert.equal(calls.length,1)
 let invalidations=0,adoptions=0
 const invalidate=cache.invalidateConnection.bind(cache)
 cache.invalidateConnection=connection=>{invalidations++;invalidate(connection)}
 const adopt=cache.adoptGeneration.bind(cache)
 cache.adoptGeneration=(from,to)=>{adoptions++;adopt(from,to)}
 owner.sync([{...row}]);assert.equal(invalidations,0);assert.equal(adoptions,0)
 // 载体换代不是新连接：搬代次保留已加载内容，而不是整棵树清空重拉。
 owner.sync([{...row,generation:'g2'}])
 assert.equal(adoptions,1);assert.equal(invalidations,0)
 assert.deepEqual(cache.schemasSnapshot({...row,generation:'g2'})?.map(item=>item.name),['x'])
 assert.equal(cache.schemasStatus({...row,generation:'g2'})?.refreshing,undefined)
 owner.sync([{...row,generation:'g2'}]);assert.equal(adoptions,1)
 // 连接被移除才允许丢弃目录。
 owner.sync([]);assert.equal(invalidations,1)
 owner.sync([]);assert.equal(invalidations,1)
 owner.dispose()
})
