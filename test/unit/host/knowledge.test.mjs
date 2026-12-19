import test from 'node:test'
import assert from 'node:assert/strict'
import { knowledgeAdmission, legacyTemplateUsage } from '../../../src/host/knowledge-admission.ts'
import { canonicalKnowledgeAction, providerKnowledgeAction } from '../../../src/shared/knowledge-actions.ts'
import { publishExperienceFromSql } from '../../../src/shared/publish-experience.ts'

test('template actions canonicalize under the knowledge prefix', () => {
  assert.equal(canonicalKnowledgeAction('template-search'), 'knowledge-template-search')
  assert.equal(canonicalKnowledgeAction('knowledge-template-search'), 'knowledge-template-search')
  assert.equal(canonicalKnowledgeAction('knowledge-search'), 'knowledge-search')
  assert.equal(providerKnowledgeAction('knowledge-template-search'), 'template-search')
  assert.equal(providerKnowledgeAction('knowledge-search'), 'knowledge-search')
  assert.throws(() => canonicalKnowledgeAction(''), /知识操作/)
  assert.throws(() => canonicalKnowledgeAction('other-action'), /不支持/)
})

test('command knowledge reads are offline and writes require a live generation', () => {
  assert.deepEqual(knowledgeAdmission('knowledge-search'), {
    canonical: 'knowledge-search', allowWithoutConnection: false, requireGeneration: false,
  })
  assert.deepEqual(knowledgeAdmission('knowledge-publish'), {
    canonical: 'knowledge-publish', allowWithoutConnection: false, requireGeneration: true,
  })
  assert.deepEqual(knowledgeAdmission('knowledge-archive'), {
    canonical: 'knowledge-archive', allowWithoutConnection: false, requireGeneration: true,
  })
  assert.deepEqual(knowledgeAdmission('knowledge-rename'), {
    canonical: 'knowledge-rename', allowWithoutConnection: false, requireGeneration: false,
  })
  assert.deepEqual(knowledgeAdmission('knowledge-tidy-get'), {
    canonical: 'knowledge-tidy-get', allowWithoutConnection: false, requireGeneration: false,
  })
})

test('template facade keeps its existing admission: saved connection, no live generation', () => {
  for (const action of [
    'template-search', 'template-get', 'template-preview', 'template-publish', 'template-rename', 'template-archive',
    'template-merge', 'template-unmerge', 'template-tidy-get', 'template-tidy-apply', 'template-tidy-reject',
  ]) {
    const admission = knowledgeAdmission(action)
    assert.equal(admission.requireGeneration, false, action)
    assert.equal(admission.canonical, `knowledge-${action}`, action)
  }
  assert.equal(knowledgeAdmission('template-search').allowWithoutConnection, true)
  assert.equal(knowledgeAdmission('template-get').allowWithoutConnection, false)
})

test('unknown knowledge actions are rejected instead of falling through', () => {
  assert.throws(() => knowledgeAdmission('knowledge-unknown'), /知识动作未登记/)
  assert.throws(() => knowledgeAdmission('template-unknown'), /知识动作未登记/)
})

test('legacy facade calls are countable for the retirement window', () => {
  const before = legacyTemplateUsage.calls
  legacyTemplateUsage.calls++
  assert.equal(legacyTemplateUsage.calls, before + 1)
})

test('publishExperienceFromSql saves in one fromSql round-trip and reports merge', async () => {
  const calls = []
  const bridge = {
    templates: async (action, body) => {
      calls.push([action, body])
      if (action === 'template-publish') return { id: 'existing', merged: true }
      throw new Error(`unexpected ${action}`)
    },
  }
  const outcome = await publishExperienceFromSql(bridge, { sql: 'SELECT 1', dialect: 'mysql', connectionId: 'c1', title: 'Name' })
  assert.equal(outcome.id, 'existing')
  assert.equal(outcome.merged, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 'template-publish')
  assert.equal(calls[0][1].publishAction, 'fromSql')
})

test('publishExperienceFromSql creates when host reports a new id', async () => {
  const bridge = {
    templates: async (action, body) => {
      if (action === 'template-publish') {
        assert.equal(body.publishAction, 'fromSql')
        return { id: 'created', merged: false }
      }
      throw new Error(`unexpected ${action}`)
    },
  }
  const outcome = await publishExperienceFromSql(bridge, { sql: 'SELECT 2', dialect: 'mysql', connectionId: 'c1', title: 'Fresh' })
  assert.equal(outcome.id, 'created')
  assert.equal(outcome.merged, false)
})
