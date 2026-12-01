// type-only 传递依赖守卫。
// 这类包在本仓源码里搜不到 import，引用点全在第三方 .d.ts 里；缺了以后 skipLibCheck: true
// 会把 TS2307 吞掉、让类型退化成 any，tsc 照样显示通过。这里用一条真实探针把它们钉死。
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { performance } from 'node:perf_hooks'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const MANIFEST = join(ROOT, 'package.json')
const ARTIFACTS_DIR = join(ROOT, 'artifacts')
// artifacts/ 已被 .gitignore 覆盖，也在两套 tsconfig 的 exclude 里，探针不会进入任何构建。
const PROBE_DIR = join(ARTIFACTS_DIR, 'type-only-deps-probe')
const DEPENDENCY_SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']

/**
 * 需要死守的 type-only 传递依赖清单。
 * 新增条目必须写清「谁在引用」与「删了会怎样」，否则失败信息无法定位。
 */
const TYPE_ONLY_PROVIDERS = [
  {
    name: '@deepseek-ai/dsh-client-store',
    referencedBy: [
      '@deepseek-ai/dsh-api-session-controller/lib/types/client/contract/sessions.d.ts:16 用 `import type { ObservableSnapshot }` 定义 ISessions.list',
      '@deepseek-ai/dsh-api-session-controller/lib/types/client/contract/events.d.ts 与 contract/session.d.ts 同样从它取 SnapshotStore',
    ],
    impact: 'ctx.sessions.list 退化成 any，subscribe / getSnapshot 的用法失去类型检查',
  },
  {
    name: '@deepseek-ai/dsh-client-ui-slots',
    referencedBy: [
      "@deepseek-ai/dsh-client-ui-conversation/lib/types/client/apply.d.ts:4 用 `declare module '@deepseek-ai/dsh-client-ui-slots'` 做插槽类型增强",
    ],
    impact: '插槽增强声明落空，槽位 props 退化为 any，注册方与消费方都不再有类型约束',
  },
  {
    name: '@deepseek-ai/dsh-client-ui-sidebar-right',
    referencedBy: [
      'src/client/index.tsx 通过 /client 类型入口取得 sidebarRightTabs、sidebarRight 与 PropsRuntime<sidebar.right.pane.tab> 增强',
    ],
    impact: '右侧栏服务与 keyed tab body 的 props 失去官方约束，注册可能再次退化为宽泛结构断言',
  },
]

function readManifest() {
  return JSON.parse(readFileSync(MANIFEST, 'utf8'))
}

/** 返回包在 manifest 中的依赖段名，未声明时返回空串。 */
function declaredSection(manifest, name) {
  return DEPENDENCY_SECTIONS.find(section => Object.hasOwn(manifest[section] ?? {}, name)) ?? ''
}

function resolveInstalled(name) {
  try {
    return { path: createRequire(MANIFEST).resolve(`${name}/package.json`) }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

function writeProbe(providers) {
  mkdirSync(PROBE_DIR, { recursive: true })
  const lines = [
    '// 自动生成的类型解析探针：脚本结束即删除，不要提交。',
    ...providers.map(provider => `import type {} from '${provider.name}'`),
    '',
  ]
  writeFileSync(join(PROBE_DIR, 'probe.ts'), lines.join('\n'))
  writeFileSync(join(PROBE_DIR, 'tsconfig.json'), `${JSON.stringify({
    compilerOptions: {
      target: 'ES2023',
      lib: ['ES2023', 'DOM', 'DOM.Iterable'],
      module: 'ESNext',
      moduleResolution: 'Bundler',
      strict: true,
      // 这正是生产配置里被关掉的那一项：关掉它才看得见 type-only 依赖缺失。
      skipLibCheck: false,
      noEmit: true,
      types: [],
    },
    files: ['probe.ts'],
  }, null, 2)}\n`)
}

function removeProbe() {
  rmSync(PROBE_DIR, { recursive: true, force: true })
  // 只在 artifacts/ 是本次新建且已空时回收，避免留下空目录。
  try {
    if (existsSync(ARTIFACTS_DIR) && readdirSync(ARTIFACTS_DIR).length === 0) rmSync(ARTIFACTS_DIR, { recursive: true, force: true })
  } catch { /* 目录被其他会话占用时保留，不影响结论 */ }
}

function runProbe() {
  const tsc = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc')
  if (!existsSync(tsc)) return { status: 1, output: `找不到本地 tsc：${tsc}` }
  const result = spawnSync(process.execPath, [tsc, '-p', PROBE_DIR, '--noEmit'], { cwd: ROOT, encoding: 'utf8' })
  return { status: result.status ?? 1, output: `${result.stdout ?? ''}${result.stderr ?? ''}` }
}

function report(failures) {
  for (const failure of failures) {
    const { provider, reason } = failure
    console.error(`[type-only-deps] 失败：${provider.name}`)
    console.error(`  原因：${reason}`)
    console.error('  被谁引用：')
    for (const line of provider.referencedBy) console.error(`    - ${line}`)
    console.error(`  删了会怎样：${provider.impact}`)
    console.error('  怎么办：恢复 package.json 里的依赖声明并重新安装，不要换替代包')
    console.error('')
  }
  console.error(`[type-only-deps] ${failures.length} 项检查失败。这类缺失会被 skipLibCheck: true 掩盖成 any，tsc 不会替你报错。`)
}

function main() {
  const started = performance.now()
  const manifest = readManifest()
  const failures = []
  const installed = []

  for (const provider of TYPE_ONLY_PROVIDERS) {
    const section = declaredSection(manifest, provider.name)
    if (!section) {
      failures.push({ provider, reason: 'package.json 的 dependencies / devDependencies / optionalDependencies / peerDependencies 里都没有声明它' })
      continue
    }
    const resolved = resolveInstalled(provider.name)
    if (resolved.error) {
      failures.push({ provider, reason: `node_modules 里解析不到 ${provider.name}/package.json（package.json 的 ${section} 仍声明着 ${manifest[section][provider.name]}）：${resolved.error}` })
      continue
    }
    installed.push({ provider, section, version: manifest[section][provider.name] })
  }

  // 声明与安装都齐了才值得编译探针；否则上面的报错已经足够定位。
  if (failures.length === 0) {
    try {
      writeProbe(installed.map(entry => entry.provider))
      const probe = runProbe()
      if (probe.status !== 0) {
        const missing = [...probe.output.matchAll(/Cannot find module '([^']+)'/g)].map(match => match[1])
        const unresolved = missing.filter(name => !TYPE_ONLY_PROVIDERS.some(provider => provider.name === name))
        for (const name of new Set(missing)) {
          const provider = TYPE_ONLY_PROVIDERS.find(item => item.name === name)
          if (provider) failures.push({ provider, reason: `探针编译失败：TS2307 找不到模块 '${name}'（包已装上，但类型入口/导出映射不可用）` })
        }
        if (unresolved.length > 0) {
          console.error(`[type-only-deps] 探针编译带出了清单外的类型缺失：${[...new Set(unresolved)].join(', ')}`)
        }
        if (failures.length === 0) {
          console.error(probe.output.trim())
          failures.push({
            provider: TYPE_ONLY_PROVIDERS[0],
            reason: '探针编译失败，但错误不是清单内的包缺失（完整输出见上），请先修 tsc 报错',
          })
        }
      }
    } finally {
      removeProbe()
    }
  }

  const seconds = ((performance.now() - started) / 1000).toFixed(1)
  if (failures.length > 0) {
    report(failures)
    process.exitCode = 1
    return
  }
  console.log(`[type-only-deps] 通过：${installed.length} 个 type-only 依赖已声明、可解析、类型入口可编译（${seconds}s）`)
  for (const entry of installed) console.log(`  - ${entry.provider.name} ${entry.version}（${entry.section}）`)
}

main()
