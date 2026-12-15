/**
 * AI 大结果文件写入器：把已脱敏的查询结果序列化为 CSV 写入会话工作区，
 * 并清理超过保留数量的旧文件。所有失败均以结果对象返回，绝不抛异常。
 */

/** 结果文件固定目录（相对会话工作区）。 */
const RESULT_DIR = '.dsh/database-results'
/** 默认最多保留的结果文件数量。 */
const DEFAULT_MAX_FILES = 20
/** executionId 允许的字符集；同时禁止 `.`/`..` 以免路径穿越。 */
const EXECUTION_ID = /^[A-Za-z0-9._-]+$/
/** 脱敏单元格在 CSV 中的固定明文标记。 */
const REDACTED = '[REDACTED]'
/** 表格软件会把这些字符开头的字符串单元格当作公式执行（CWE-1236）。 */
const FORMULA_LEADING = /^[=+\-@\t\r]/
/** 前置空白后再判断公式起始字符，防止 ` =1+1` 之类的绕过。 */
const FORMULA_LEADING_AFTER_WHITESPACE = /^[=+\-@]/
/** 公式中和前缀：英文单引号让表格软件按文本处理。 */
const FORMULA_GUARD = "'"
/** UTF-8 BOM：与前端手工导出一致，避免 Excel 直接打开中文乱码。 */
const UTF8_BOM = '\uFEFF'
/** BOM 在 UTF-8 下的固定字节数；体积阈值估算必须与落盘内容同口径。 */
const UTF8_BOM_BYTES = 3

/** 已脱敏单元格，落盘时写为固定标记，原文不得出现。 */
export interface MaskedCell {
  masked: true
  type: string
  length?: number
  empty?: boolean
}

/** 结果单元格：标量、null、脱敏对象，或任意可 JSON 序列化的对象/数组。 */
export type ResultCell = string | number | boolean | null | MaskedCell | object

/** 写入器使用的最小目标接口，宿主 FsTarget 结构兼容。 */
export interface ResultFileTarget {
  targetKey: unknown
  displayPath: string
}

/** 写入器使用的最小元数据接口。 */
export interface ResultFileStat {
  type: 'file' | 'directory' | 'other'
  version?: unknown
  size?: number
  /** 修改时间（毫秒）；宿主未暴露时清理排序退回版本 token。 */
  mtimeMs?: number
}

/** 写入器使用的最小目录项接口。 */
export interface ResultFileDirEntry {
  name: string
  type: 'file' | 'directory' | 'other'
  target: ResultFileTarget
  version?: unknown
  size?: number
}

/**
 * 结构化最小文件系统接口：宿主 `ctx.fs` 可直接传入，测试可用假实现。
 * 参数保持方法签名，以兼容具体 FileSystem 类的额外可选参数。
 */
export interface ResultFileFs {
  resolve(path: string, opts?: { cwd?: string }): Promise<ResultFileTarget>
  contains(parent: ResultFileTarget, child: ResultFileTarget): boolean
  listDir(target: ResultFileTarget): Promise<ResultFileDirEntry[]>
  stat(target: ResultFileTarget): Promise<ResultFileStat | undefined>
  writeText(target: ResultFileTarget, content: string): Promise<unknown>
  deleteFile(target: ResultFileTarget): Promise<unknown>
}

export interface ResultFileInput {
  /** 宿主文件系统服务；缺失时降级。 */
  fs?: ResultFileFs
  /** 会话工作区绝对路径。 */
  cwd?: string
  /** 会话 id；只用于清理失败的告警，不参与落盘路径。 */
  conversationId?: string
  executionId: string
  columns: string[]
  rows: readonly (readonly ResultCell[])[]
  /** 最多保留的 .csv 文件数，默认 20。 */
  maxFiles?: number
}

export type ResultFileFailureReason =
  | 'fs-unavailable'
  | 'cwd-unavailable'
  | 'invalid-execution-id'
  | 'path-escape'
  | 'write-failed'

export interface ResultFileSuccess {
  ok: true
  path: string
  format: 'csv'
  rowCount: number
  bytes: number
  /** 清理失败告警；结果文件属会话工作区，不进 storageDegraded。 */
  warnings?: ResultFileWarning[]
}

/**
 * 结果文件清理失败告警：四个字段固定，供诊断接口与宿主日志读取。
 * 结果文件写在用户会话工作区，插件既不拥有也管不了它，因此不进 `storageDegraded`。
 */
export interface ResultFileWarning {
  conversationId: string
  executionId: string
  path: string
  reason: string
}

export interface ResultFileFailure {
  ok: false
  reason: ResultFileFailureReason
  message?: string
}

export type ResultFileOutcome = ResultFileSuccess | ResultFileFailure

function failure(reason: ResultFileFailureReason, message?: string): ResultFileFailure {
  return { ok: false, reason, ...(message ? { message } : {}) }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isMasked(value: ResultCell): value is MaskedCell {
  return typeof value === 'object' && value !== null && (value as { masked?: unknown }).masked === true
}

/** 中和 CSV 公式注入：仅字符串单元格加前缀，数字/布尔/null/masked 不受影响。 */
function guardFormula(value: string): string {
  const leading = FORMULA_LEADING.test(value) || FORMULA_LEADING_AFTER_WHITESPACE.test(value.trimStart())
  return leading ? `${FORMULA_GUARD}${value}` : value
}

function serializeCell(value: ResultCell): string {
  if (value === null) return ''
  if (isMasked(value)) return REDACTED
  if (typeof value === 'string') return guardFormula(value)
  if (typeof value === 'number') return String(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    // 循环引用等无法序列化的对象退化为空单元格，避免整次写入失败。
    return ''
  }
}

function escapeField(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

/** 序列化为 CSV；行用 '\n' 连接，并前置 UTF-8 BOM 保证 Excel 正确识别中文。 */
function buildCsv(columns: readonly string[], rows: readonly (readonly ResultCell[])[]): string {
  const lines = [columns.map(escapeField).join(',')]
  for (const row of rows) {
    lines.push(columns.map((_, index) => escapeField(serializeCell(row[index] ?? null))).join(','))
  }
  return `${UTF8_BOM}${lines.join('\n')}`
}

/**
 * 判断 CSV 落盘体积是否超过给定字节数：与 buildCsv 同口径逐格累加，
 * 超限即提前返回，避免为估算再完整拼接一次大字符串。
 * 初始字节数含表头行与 BOM 的 3 字节——漏加会让阈值判定比实际落盘少 3 字节。
 */
export function resultCsvExceedsBytes(
  columns: readonly string[],
  rows: readonly (readonly ResultCell[])[],
  limit: number,
): boolean {
  let bytes = byteLength(columns.map(escapeField).join(',')) + UTF8_BOM_BYTES
  if (bytes > limit) return true
  for (const row of rows) {
    bytes += 1 // buildCsv 用 '\n' 连接各行
    for (let index = 0; index < columns.length; index += 1) {
      if (index > 0) bytes += 1 // 字段间逗号
      bytes += byteLength(escapeField(serializeCell(row[index] ?? null)))
      if (bytes > limit) return true
    }
  }
  return bytes > limit
}

const TEXT_ENCODER = new TextEncoder()

function byteLength(content: string): number {
  return TEXT_ENCODER.encode(content).length
}

function validExecutionId(value: unknown): value is string {
  return typeof value === 'string' && EXECUTION_ID.test(value) && value !== '.' && value !== '..'
}

function normalizeMaxFiles(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_MAX_FILES
  const whole = Math.floor(value)
  return whole >= 1 ? whole : 1
}

interface CleanupCandidate {
  name: string
  target: ResultFileTarget
  mtimeMs?: number
  version: string
}

/** 越旧越靠前；缺少修改时间时用版本 token 兜底，最后按文件名保证确定性。 */
function compareRecency(left: CleanupCandidate, right: CleanupCandidate): number {
  if (left.mtimeMs !== undefined || right.mtimeMs !== undefined) {
    if (left.mtimeMs === undefined) return -1
    if (right.mtimeMs === undefined) return 1
    if (left.mtimeMs !== right.mtimeMs) return left.mtimeMs - right.mtimeMs
  }
  if (left.version !== right.version) return left.version < right.version ? -1 : 1
  return left.name < right.name ? -1 : left.name > right.name ? 1 : 0
}

/** 结果目录自带的忽略规则：目录内产物一律不进用户版本库。 */
const GITIGNORE_NAME = '.gitignore'
/** `.gitignore` 内容固定为 `*`：整个结果目录都不入版本库。 */
const GITIGNORE_CONTENT = '*\n'

/**
 * 首次创建结果目录时写一份自带忽略。用户仓的 `.gitignore` 我们改不了，
 * 只能靠目录自带规则让 `git status` 干净；写失败不影响结果交付。
 */
async function ensureDirectoryIgnore(fs: ResultFileFs, cwd: string): Promise<void> {
  try {
    const target = await fs.resolve(`${RESULT_DIR}/${GITIGNORE_NAME}`, { cwd })
    const existing = await fs.stat(target).catch(() => undefined)
    if (existing) return
    await fs.writeText(target, GITIGNORE_CONTENT)
  } catch {
    // 忽略规则缺失只让用户多看到一个未跟踪目录，不应中断结果写入。
  }
}

/** 清理超出保留数量的最旧 .csv；删除失败按文件记四字段告警，不影响写入结果。 */
async function cleanupResults(
  fs: ResultFileFs,
  directory: ResultFileTarget,
  keepName: string,
  maxFiles: number,
  ids: { conversationId: string; executionId: string },
): Promise<ResultFileWarning[]> {
  const warnings: ResultFileWarning[] = []
  let entries: ResultFileDirEntry[]
  try {
    entries = await fs.listDir(directory)
  } catch (error) {
    // 目录读不到就无法清理，按目录级告警记录，同样不进 storageDegraded。
    warnings.push({ conversationId: ids.conversationId, executionId: ids.executionId, path: RESULT_DIR, reason: errorText(error) })
    return warnings
  }
  const csvEntries = entries.filter(entry => entry.type === 'file' && entry.name.endsWith('.csv'))
  const excess = csvEntries.length - maxFiles
  if (excess <= 0) return warnings
  const candidates: CleanupCandidate[] = []
  for (const entry of csvEntries) {
    if (entry.name === keepName) continue
    const info = await fs.stat(entry.target).catch(() => undefined)
    candidates.push({
      name: entry.name,
      target: entry.target,
      ...(typeof info?.mtimeMs === 'number' ? { mtimeMs: info.mtimeMs } : {}),
      version: info?.version === undefined ? '' : String(info.version),
    })
  }
  candidates.sort(compareRecency)
  for (const candidate of candidates.slice(0, Math.min(excess, candidates.length))) {
    try {
      await fs.deleteFile(candidate.target)
    } catch (error) {
      warnings.push({
        conversationId: ids.conversationId,
        executionId: ids.executionId,
        path: `${RESULT_DIR}/${candidate.name}`,
        reason: errorText(error),
      })
    }
  }
  return warnings
}

async function write(input: ResultFileInput): Promise<ResultFileOutcome> {
  const fs = input.fs
  if (!fs) return failure('fs-unavailable')
  const cwd = input.cwd
  if (typeof cwd !== 'string' || cwd.length === 0) return failure('cwd-unavailable')
  if (!validExecutionId(input.executionId)) return failure('invalid-execution-id')

  const name = `${input.executionId}.csv`
  const relativePath = `${RESULT_DIR}/${name}`

  const cwdTarget = await fs.resolve(cwd)
  const directory = await fs.resolve(RESULT_DIR, { cwd })
  const file = await fs.resolve(relativePath, { cwd })
  if (!fs.contains(cwdTarget, directory) || !fs.contains(cwdTarget, file)) return failure('path-escape')

  const content = buildCsv(input.columns, input.rows) // 已含 BOM
  await fs.writeText(file, content)
  await ensureDirectoryIgnore(fs, cwd)
  const warnings = await cleanupResults(fs, directory, name, normalizeMaxFiles(input.maxFiles), {
    conversationId: input.conversationId ?? '',
    executionId: input.executionId,
  })

  // bytes 直接量 content（含 BOM），不要再额外 +3，避免重复计算。
  return {
    ok: true,
    path: relativePath,
    format: 'csv',
    rowCount: input.rows.length,
    bytes: byteLength(content),
    ...(warnings.length ? { warnings } : {}),
  }
}

/**
 * 把结果写入 `<cwd>/.dsh/database-results/<executionId>.csv`。
 * 路径越界、fs/cwd 不可用与写入失败都以失败结果返回，绝不抛异常。
 */
export async function writeResultFile(input: ResultFileInput): Promise<ResultFileOutcome> {
  try {
    return await write(input)
  } catch (error) {
    return failure('write-failed', errorText(error))
  }
}

export interface ResultFilePurgeInput {
  /** 宿主文件系统服务；缺失时全部记为跳过。 */
  fs?: ResultFileFs
  /** 会话工作区绝对路径；会话已删或取不到时为空。 */
  cwd?: string
  /** 会话 id；只用于失败告警的四字段，不参与路径计算。 */
  conversationId?: string
  /** 待清理的执行 id（来自该会话的执行记录）。 */
  executionIds: readonly string[]
}

export interface ResultFilePurgeOutcome {
  removed: number
  /** 没有文件、id 非法或 fs/cwd 不可用：不算失败，但确实没清。 */
  skipped: number
  /** 删除抛错或路径越界的文件，四字段同写入告警，供宿主日志与诊断按会话定位残留。 */
  failed: ResultFileWarning[]
}

/**
 * 删除会话执行记录对应的结果文件。只按 `<cwd>/.dsh/database-results/<executionId>.csv` 定位，
 * 不做目录级删除；fs/cwd 不可用、路径越界、删除失败都汇总返回，绝不抛异常。
 */
export async function removeResultFiles(input: ResultFilePurgeInput): Promise<ResultFilePurgeOutcome> {
  const conversationId = input.conversationId ?? ''
  const outcome: ResultFilePurgeOutcome = { removed: 0, skipped: 0, failed: [] }
  const fail = (executionId: string, reason: string) => {
    outcome.failed.push({ conversationId, executionId, path: `${RESULT_DIR}/${executionId}.csv`, reason })
  }
  const candidates = input.executionIds.filter(validExecutionId)
  outcome.skipped += input.executionIds.length - candidates.length
  if (!candidates.length) return outcome
  const fs = input.fs
  const cwd = input.cwd
  if (!fs || typeof cwd !== 'string' || cwd.length === 0) {
    outcome.skipped += candidates.length
    return outcome
  }
  let cwdTarget: ResultFileTarget
  let directory: ResultFileTarget
  try {
    cwdTarget = await fs.resolve(cwd)
    directory = await fs.resolve(RESULT_DIR, { cwd })
  } catch {
    outcome.skipped += candidates.length
    return outcome
  }
  if (!fs.contains(cwdTarget, directory)) {
    for (const executionId of candidates) fail(executionId, 'path-escape')
    return outcome
  }
  for (const executionId of candidates) {
    try {
      const file = await fs.resolve(`${RESULT_DIR}/${executionId}.csv`, { cwd })
      if (!fs.contains(cwdTarget, file)) { fail(executionId, 'path-escape'); continue }
      const info = await fs.stat(file).catch(() => undefined)
      if (!info || info.type !== 'file') { outcome.skipped += 1; continue }
      await fs.deleteFile(file)
      outcome.removed += 1
    } catch (error) {
      fail(executionId, errorText(error))
    }
  }
  return outcome
}
