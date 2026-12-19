/**
 * L4 结构守卫：数据源 provider 实现与客户端描述的依赖方向边界。
 *
 * 原属契约层的源码目录扫描（跨 provider 实现引用、客户端描述泄漏宿主/驱动引用）
 * 是结构性依赖方向不变量，按 testing-strategy §4.8 归入守卫层；守卫允许读取
 * src/ 源码做静态清单校验。故障注入：在某 provider 目录加入对兄弟 provider 的
 * `import '../oracle/...'` 或在共享描述中引入 `node:` 内置模块，对应用例即报红。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve, dirname } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const sourceRoot = resolve(here, '../../src/host/data-sources')
const sharedRoot = resolve(here, '../../src/shared/data-sources')

const SQL_IDS = ['mysql', 'oceanbase-mysql', 'oracle', 'oceanbase-oracle', 'sqlite', 'sqlserver', 'postgresql']

// 派生方言允许复用其父方言的实现；其余跨源引用一律禁止。
const DERIVED_FROM = new Map([['oceanbase-oracle', 'oracle'], ['oceanbase-mysql', 'mysql']])

test('provider source trees do not import sibling provider implementations', () => {
  for (const id of SQL_IDS) {
    const dir = resolve(sourceRoot, id)
    for (const entry of readdirSync(dir)) {
      if (!/\.(?:mjs|ts)$/.test(entry)) continue
      const source = readFileSync(resolve(dir, entry), 'utf8')
      for (const other of SQL_IDS) {
        if (other === id || DERIVED_FROM.get(id) === other) continue
        const escaped = other.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        // 同时覆盖 `from '...'`、`import('...')` 与无绑定的 `import '...'` 三种写法。
        assert.doesNotMatch(source, new RegExp(`(?:from|import)\\s*\\(?\\s*['"](?:\\.\\./)+${escaped}/`), `${id} 不得引用 ${other} 的实现`)
      }
    }
  }
})

test('shared client descriptors do not leak driver packages, node builtins or host source', () => {
  for (const id of SQL_IDS) {
    const descriptor = readFileSync(resolve(sharedRoot, `${id}.ts`), 'utf8')
    assert.doesNotMatch(descriptor, /mysql2|oracledb|node:|src\/host/, `${id} 客户端描述不得携带宿主/驱动引用`)
  }
})
