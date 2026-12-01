import { execFile } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { mapNavicatGroups, mapNavicatQueries, mapNavicatRows, NAVICAT_QUERY_SQL_LIMIT, type NavicatGroupItem, type NavicatImportItem, type NavicatQueryRow, type NavicatScanResult, type NavicatSkipped } from '../shared/navicat.ts'

/** 只读取这些注册表值；密码、SSH、HTTP 隧道等凭据字段一律不登记。 */
const SCAN_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$mapped = @{ 'Navicat' = 'mysql'; 'NavicatOra' = 'oracle' }
$items = @()
foreach ($product in $mapped.Keys) {
  $path = "HKCU:\\Software\\PremiumSoft\\$product\\Servers"
  if (-not (Test-Path -LiteralPath $path)) { continue }
  foreach ($key in @(Get-ChildItem -LiteralPath $path)) {
    $v = Get-ItemProperty -LiteralPath $key.PSPath
    $items += [pscustomobject]@{
      product = $mapped[$product]
      name = [string]$key.PSChildName
      host = [string]$v.Host
      port = $v.Port
      username = [string]$v.UserName
      database = [string]$v.Database
      initialDatabase = [string]$v.InitialDatabase
      tns = [string]$v.TNS
      oraServiceNameType = [string]$v.OraServiceNameType
      serviceName = [string]$v.ServiceName
      sid = [string]$v.SID
      tls = ($v.UseSSL -eq 1 -or $v.UseSSL -eq $true)
      createTime = $v.CreateTime
    }
  }
}
$unsupported = @()
foreach ($key in @(Get-ChildItem -LiteralPath 'HKCU:\\Software\\PremiumSoft' -ErrorAction SilentlyContinue)) {
  $name = $key.PSChildName
  if ($mapped.ContainsKey($name)) { continue }
  $servers = Join-Path $key.PSPath 'Servers'
  if (-not (Test-Path -LiteralPath $servers)) { continue }
  $count = @(Get-ChildItem -LiteralPath $servers -ErrorAction SilentlyContinue).Count
  if ($count -gt 0) { $unsupported += [pscustomobject]@{ product = $name; count = $count } }
}
$autosave = @(Get-ChildItem 'HKCU:\\Software\\PremiumSoft\\NavicatPremium\\AutoSave2' -ErrorAction SilentlyContinue)
$roots = @()
$defaultRoot = Join-Path $env:USERPROFILE 'Documents\\Navicat'
if (Test-Path -LiteralPath $defaultRoot) { $roots += $defaultRoot }
foreach ($key in $autosave) {
  $v = Get-ItemProperty -LiteralPath $key.PSPath -ErrorAction SilentlyContinue
  try {
    foreach ($entry in @(ConvertFrom-Json ([string]$v.AutoSaveLocations))) {
      $p = [string]$entry.path
      if ($p -match '^(.*?[\\\\/]Navicat)[\\\\/]') { $roots += $matches[1] }
    }
  } catch { }
}
$roots = @($roots | Sort-Object -Unique)
$queryFiles = @()
$dialectDirs = @{ 'MySQL' = 'mysql'; 'Oracle' = 'oracle' }
foreach ($root in $roots) {
  foreach ($dirName in $dialectDirs.Keys) {
    $servers = Join-Path $root "$dirName\\Servers"
    if (-not (Test-Path -LiteralPath $servers)) { continue }
    foreach ($conn in @(Get-ChildItem -LiteralPath $servers -Directory -ErrorAction SilentlyContinue)) {
      foreach ($file in @(Get-ChildItem -LiteralPath $conn.FullName -Recurse -File -Filter *.sql -ErrorAction SilentlyContinue)) {
        $rel = $file.DirectoryName.Substring($conn.FullName.Length).Trim('\\', '/')
        $queryFiles += [pscustomobject]@{
          dialect = $dialectDirs[$dirName]
          connectionName = $conn.PSChildName
          schema = @($rel -split '[\\\\/]' | Where-Object { $_ })[0]
          name = $file.BaseName
          relativePath = if ($rel) { "$rel/$($file.Name)" } else { $file.Name }
          path = $file.FullName
        }
      }
    }
  }
}
foreach ($key in $autosave) {
  $v = Get-ItemProperty -LiteralPath $key.PSPath -ErrorAction SilentlyContinue
  $connType = ([string]$v.ServerConnType).ToUpperInvariant()
  $dialect = ''
  if ($connType -eq 'MYSQL' -or $connType -eq 'MARIADB') { $dialect = 'mysql' }
  elseif ($connType -eq 'ORACLE') { $dialect = 'oracle' }
  if (-not $dialect) { continue }
  $name = [string]$v.Name
  if (-not $name) { $name = '未命名查询' }
  try {
    foreach ($entry in @(ConvertFrom-Json ([string]$v.AutoSaveLocations))) {
      $p = [string]$entry.path
      if (-not $p -or -not (Test-Path -LiteralPath $p)) { continue }
      $queryFiles += [pscustomobject]@{
        dialect = $dialect
        connectionName = [string]$v.ServerName
        schema = [string]$v.SchemaName
        name = $name
        autosaveKey = $key.PSChildName
        path = $p
      }
    }
  } catch { }
}
$payload = [pscustomobject]@{ items = @($items); unsupported = @($unsupported); queryFiles = @($queryFiles); roots = @($roots) }
[Console]::Out.Write(($payload | ConvertTo-Json -Depth 6 -Compress))
`

/** Navicat 其他产品的注册表键 → 界面可读名称。 */
const PRODUCT_LABELS: Record<string, string> = {
  NavicatPG: 'PostgreSQL',
  NavicatSQLITE: 'SQLite',
  NavicatMSSQL: 'SQL Server',
  NavicatMongo: 'MongoDB',
  NavicatRedis: 'Redis',
}

function powershellPath(): string {
  return join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

function runScan(): Promise<string> {
  const encoded = Buffer.from(SCAN_SCRIPT, 'utf16le').toString('base64')
  return new Promise((resolve, reject) => {
    execFile(powershellPath(), ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      windowsHide: true, timeout: 20000, maxBuffer: 2097152, encoding: 'utf8',
    }, (error, stdout) => {
      if (error) reject(new Error('读取 Navicat 配置失败，请确认 Navicat 已安装并至少创建过一个连接。'))
      else resolve(stdout.trim())
    })
  })
}

type ScanPayload = { items?: unknown; unsupported?: unknown; queryFiles?: unknown; roots?: unknown }

/** PowerShell 5.1 把单元素数组序列化成对象，这里统一还原成数组。 */
function asRows(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  return value && typeof value === 'object' ? [value] : []
}

function unsupportedSkips(value: unknown): NavicatSkipped[] {
  return asRows(value).flatMap(entry => {
    const row = entry && typeof entry === 'object' ? entry as { product?: unknown; count?: unknown } : {}
    const product = typeof row.product === 'string' ? row.product : ''
    const count = typeof row.count === 'number' && Number.isInteger(row.count) && row.count > 0 ? row.count : 0
    if (!product || !count) return []
    return [{ name: PRODUCT_LABELS[product] || product, reason: 'unsupported' as const, message: `${count} 条连接不在插件支持范围内。` }]
  })
}

/** 读取设置位置下的 vgroup.json，还原分组路径与连接归属。 */
function readGroups(roots: unknown): {
  groups: NavicatGroupItem[]
  members: { dialect: 'mysql' | 'oracle'; connectionName: string; path: string }[]
} {
  const groups = new Map<string, NavicatGroupItem>()
  const members: { dialect: 'mysql' | 'oracle'; connectionName: string; path: string }[] = []
  for (const root of asRows(roots)) {
    if (typeof root !== 'string') continue
    const file = join(root, 'Premium', 'profiles', 'vgroup.json')
    if (!existsSync(file)) continue
    try {
      const parsed = mapNavicatGroups(JSON.parse(readFileSync(file, 'utf8')))
      for (const group of parsed.groups) groups.set(group.path, group)
      members.push(...parsed.members)
    } catch { /* 损坏的分组文件不影响连接导入 */ }
  }
  return {
    groups: [...groups.values()].sort((left, right) => left.path.split('/').length - right.path.split('/').length),
    members,
  }
}

/** 读取查询文件正文；路径只来自本机扫描，不接受客户端传入。 */
export function readNavicatQueryRows(files: unknown, connections: NavicatImportItem[]): { rows: NavicatQueryRow[]; skipped: NavicatSkipped[] } {
  const byConnection = new Map<string, NavicatImportItem>()
  for (const item of connections) byConnection.set(`${item.dialect}\0${item.name}`, item)
  const rows: NavicatQueryRow[] = []
  const skipped: NavicatSkipped[] = []
  for (const entry of asRows(files)) {
    const file = entry && typeof entry === 'object'
      ? entry as { dialect?: unknown; connectionName?: unknown; schema?: unknown; name?: unknown; path?: unknown; relativePath?: unknown; autosaveKey?: unknown }
      : {}
    const connectionName = typeof file.connectionName === 'string' ? file.connectionName : ''
    const dialect = typeof file.dialect === 'string' ? file.dialect : ''
    const name = typeof file.name === 'string' && file.name ? file.name : '未命名查询'
    const path = typeof file.path === 'string' ? file.path : ''
    const connection = byConnection.get(`${dialect}\0${connectionName}`)
    if (!connection) { skipped.push({ name, reason: 'invalid', message: '未在 Navicat 当前连接列表中找到该连接。' }); continue }
    let size = 0
    try { size = statSync(path).size } catch { skipped.push({ name, reason: 'invalid', message: '查询文件无法读取。' }); continue }
    if (size > NAVICAT_QUERY_SQL_LIMIT * 2) { skipped.push({ name, reason: 'invalid', message: '查询文件超过 64 KB，未导入。' }); continue }
    let sql = ''
    try { sql = readFileSync(path, 'utf8') } catch { skipped.push({ name, reason: 'invalid', message: '查询文件无法读取。' }); continue }
    const schema = typeof file.schema === 'string' ? file.schema : ''
    // 稳定身份：连接 CreateTime + 文件相对路径；自动保存用页签 UUID。
    const connectionKey = connection.sourceKey || `${dialect}:name:${connectionName}`
    const autosaveKey = typeof file.autosaveKey === 'string' ? file.autosaveKey : ''
    const relativePath = typeof file.relativePath === 'string' ? file.relativePath : ''
    const sourceKey = autosaveKey ? `${connectionKey}|autosave:${autosaveKey}` : `${connectionKey}|${relativePath || `${schema}/${name}.sql`}`
    rows.push({
      connectionName,
      dialect,
      schema,
      name,
      sql,
      sourceKey,
      ...(connection ? { host: connection.host, port: connection.port, username: connection.username } : {}),
    })
  }
  return { rows, skipped }
}

export async function scanNavicatConnections(): Promise<NavicatScanResult> {
  if (process.platform !== 'win32') {
    return { platform: process.platform, supported: false, items: [], queries: [], groups: [], skipped: [], querySkipped: [], removed: [], message: '仅支持读取 Windows 上安装的 Navicat 配置。' }
  }
  const output = await runScan()
  if (!output) return { platform: process.platform, supported: true, items: [], queries: [], groups: [], skipped: [], querySkipped: [], removed: [], message: '没有找到 Navicat 连接配置。' }
  let payload: ScanPayload
  try { payload = JSON.parse(output.replace(/^\uFEFF/, '')) as ScanPayload } catch { throw new Error('Navicat 配置返回格式无法识别。') }
  const mapped = mapNavicatRows(asRows(payload.items))
  const groupInfo = readGroups(payload.roots)
  const memberPath = new Map<string, string>()
  for (const member of groupInfo.members) {
    const key = `${member.dialect}\0${member.connectionName}`
    if (!memberPath.has(key)) memberPath.set(key, member.path)
  }
  const items = mapped.items.map(item => {
    const groupPath = memberPath.get(`${item.dialect}\0${item.name}`)
    return groupPath ? { ...item, groupPath } : item
  })
  const files = readNavicatQueryRows(payload.queryFiles, mapped.items)
  const mappedQueries = mapNavicatQueries(files.rows)
  const skipped = [...mapped.skipped, ...unsupportedSkips(payload.unsupported)]
  const querySkipped = [...files.skipped, ...mappedQueries.skipped]
  const parts = [`${mapped.items.length} 条连接`, `${mappedQueries.queries.length} 条查询`]
  const message = mapped.items.length || mappedQueries.queries.length
    ? `找到 ${parts.join('、')}。`
    : '没有找到可导入的 Navicat 连接或查询。'
  return {
    platform: process.platform,
    supported: true,
    items,
    queries: mappedQueries.queries,
    groups: groupInfo.groups,
    skipped,
    querySkipped,
    removed: [],
    message,
  }
}
