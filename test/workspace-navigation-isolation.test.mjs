import test from 'node:test'
import assert from 'node:assert/strict'
import {registerNavigationGuard,allowNavigation} from '../src/client/workspace/parts/navigation-guard.ts'

test('deleting one connection checks only its own dirty editors', async () => {
  const calls=[]
  const removeA=registerNavigationGuard('page-a',()=>{calls.push('a');return false},'a')
  const removeB=registerNavigationGuard('page-b',()=>{calls.push('b');return true},'b')
  try {
    assert.equal(await allowNavigation({connectionId:'a'},'switch-connection'),true)
    assert.deepEqual(calls,[])
    assert.equal(await allowNavigation({connectionId:'b'}),true)
    assert.deepEqual(calls,['b'])
    assert.equal(await allowNavigation({connectionId:'a'}),false)
    assert.deepEqual(calls,['b','a'])
  } finally {removeA();removeB()}
})

test('guard replacement and cleanup cannot unregister the newer guard', async () => {
  const old=registerNavigationGuard('page',()=>false,'a')
  const current=registerNavigationGuard('page',()=>true,'a')
  try {
    old()
    assert.equal(await allowNavigation({connectionId:'a'}),true)
  } finally {current()}
})
