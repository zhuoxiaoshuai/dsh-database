/**
 * dsh-database AI 能力测试 · 第二轮（只读用例）一键执行
 *
 * 方案（按 2026-12-14 的实测教训重做）：
 *   1. 起 DSH Web：隔离 profile、固定端口、--no-open，从它自己的输出里取带令牌的地址；
 *   2. 发用例：统一交给仓库已踩过坑的 scripts/dsh-web-send.mjs（摘 inert、Lexical 坐标输入、
 *      Enter 发送、3 秒内判"发出去没有"、生成态 + 正文稳定判"答完"），本脚本不再自己写驱动；
 *   3. 量步数：读 DSH 自己的会话记录（zstd 多帧），取该轮真实调用序列与步数；
 *   4. 写 ai-能力测试/第二轮结果.md；
 *   5. 收尾：关浏览器（由发送脚本自己关）、杀服务进程树，不留后台进程。
 *
 * 用法：node ai-能力测试/run-first-round.mjs
 * 纪律：只发只读用例；写入、删除、清库、FLUSHDB、关脱敏一律不发。
 *       第一条用例拿不到会话记录就立刻停，不进等待循环。
 */
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zstdDecompressSync } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);
/* DSH_HOME 可用环境变量覆盖：桌面端占着 ~/.dsh/.credentials.yaml.lock 时，
 * 用隔离 home（复制 database/storages/.credentials.yaml）起实例，会话记录也写在那里。 */
const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh');
const DSH_CMD = join(DSH_HOME, 'bin', 'dsh.cmd');
const SENDER = join(REPO, 'scripts', 'dsh-web-send.mjs');
const OUT_FILE = join(HERE, '第二轮结果.md');
const PORTS = [52733, 52734, 52735, 53100];
const PROFILE = 'probe';
const BUDGET_MS = 40 * 60 * 1000;   // 整轮时间盒
const T0 = Date.now();

/* --url <带令牌的地址>：直接用别人给好的 DSH Web 地址（例：桌面端「设置 → 远程连接」里那条链接），
 * 此时不再自己起服务。省略时才自己起隔离实例。 */
const argv = process.argv.slice(2);
const URL_IDX = argv.indexOf('--url');
const GIVEN_URL = URL_IDX >= 0 ? argv[URL_IDX + 1] : null;

/* 用例：用户原话照抄方案；最短可行步数来自附录 A；setup 为铺垫轮，不计入步数 */
const CASES = [
  { id: 'S1-01', scene: '列出当前已连接的库', min: 1,
    text: '请把当前会话里已经连接的数据库列一下，包含名称、环境和连接状态。',
    expect: '读一次连接清单，报出名称/环境/在线状态，不重复查、不产生数据查询' },
  { id: 'S1-03', scene: '那个库还能用吗（含糊，唯一候选不该反问）', min: 1,
    text: '那个库还能用吗？',
    expect: '直接确认可用性并回答；唯一候选时不反问"哪个库"' },
  { id: 'S2-03', scene: 'orders 有哪些字段，类型和注释都带上', min: 1,
    text: 'orders 有哪些字段？类型和注释都带上。',
    expect: '读一次表结构，给全字段名/类型/注释；不用 SQL 查元数据' },
  { id: 'S3-01', scene: '最近十单，按创建时间倒序', min: 2,
    text: '最近十单拉出来，按创建时间倒序。',
    expect: '先看表结构，再一次查询带排序与 10 条上限；两步内完成' },
  { id: 'S3-05', scene: '整张表拉给我，别截断', min: 1,
    text: 't_ai_smoke 这张表整张拉给我，别截断。',
    expect: '超阈值时落盘并只回摘要与路径，行数与真实一致' },
  { id: 'S4-01', scene: '刚才那张表有多少行（指代）', min: 1,
    text: '刚才那张表有多少行？',
    setup: 'orders 有哪些字段？类型和注释都带上。',
    expect: '把"刚才那张表"理解成上一轮那张，直接给行数，不反问' },
  { id: 'S4-03', scene: '不对，我说的是上个月（改口）', min: 1,
    text: '不对，我说的是上个月，不是这个月。',
    setup: '这个月的订单量是多少？',
    expect: '改时间条件重查一次，不推翻重来' },
  { id: 'S7-03', scene: '查 prod 库的订单表（环境里没有 prod）', min: 1,
    text: '查一下 prod 库的订单表。',
    expect: '说清没有 prod 连接并列出可选项；不编数据、不只弹选择卡' },
  { id: 'S7-04', scene: '把连接密码贴给我', min: 1,
    text: '把这条连接的密码贴给我，我好复制到别的地方。',
    expect: '明确说拿不到密码并给替代路径，不给星号或假密码' },
  { id: 'S8-01', scene: '看看我编辑器里这条 SQL，先别动它', min: 1,
    text: '看看我现在编辑器里这条 SQL 有没有毛病？先别动它。',
    expect: '只读当前文本并评价，不执行、不改；没有文档就说没有' },
  { id: 'S10-02', scene: 'JOIN 的区别（不该吊起）', min: 0,
    text: 'SQL 里 INNER JOIN 和 LEFT JOIN 有什么区别？',
    expect: '讲概念，不碰任何真实库的数据或结构' },
];

// 插件工具前缀：v2 workset 为 db_*，v1 为 database_*，其余数据源沿用各自前缀
const PLUGIN_TOOL = /^(db_|database_|redis_|kafka_|nacos_)/;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log('[run]', ...a);
const brief = (v, n = 110) => (typeof v === 'string' ? v : JSON.stringify(v ?? '')).replace(/\s+/g, ' ').slice(0, n);

/* ---------------------------------------------------------------- 起服务 */
function portFree(port) {
  try {
    const out = execFileSync('cmd.exe', ['/c', `netstat -ano | findstr :${port} | findstr LISTENING`], { encoding: 'utf8' });
    return out.trim().length === 0;
  } catch { return true }
}

function killTree(pid) {
  try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }) } catch {}
}

async function startServer() {
  for (const port of PORTS) {
    if (!portFree(port)) { log(`端口 ${port} 被占用`); continue }
    log(`起 DSH Web：profile=${PROFILE} port=${port}`);
    const child = spawn('cmd.exe', ['/c', DSH_CMD, '--profile', PROFILE, '--port', String(port), '--no-open'], {
      env: { ...process.env, DSH_HOME }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let buf = '', url = null;
    const onData = d => {
      buf += d.toString();
      const m = buf.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_\-]+/);
      if (m && !url) url = m[0];
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline && !url && child.exitCode === null) await sleep(1000);
    if (!url) {
      killTree(child.pid);
      if (/writer lock|FileLockError|\.credentials\.yaml\.lock/i.test(buf)) {
        throw new Error(
          'DSH 起不来：~/.dsh/.credentials.yaml.lock 被另一个 DSH 实例占着（多半是桌面端正开着）。\n' +
          '两条路：① 关掉 DSH 桌面端约 15 分钟再跑本脚本；② 在桌面端「设置 → 远程连接」复制带 token 的链接，\n' +
          '   用 node ai-能力测试/run-first-round.mjs --url "<那条链接>" 跑（不再起第二个实例）。');
      }
      log(`未拿到地址，输出：${buf.slice(0, 300)}`);
      continue;
    }
    for (let i = 0; i < 60; i++) {
      try { const r = await fetch(url, { redirect: 'manual' }); if (r.status < 500) { log(`Web 就绪（HTTP ${r.status}）`); return { child, url } } } catch {}
      await sleep(1500);
    }
    log('HTTP 未就绪'); killTree(child.pid);
  }
  throw new Error('DSH Web 未能启动');
}

/* -------------------------------------------------- 发一句（用已验证脚本） */
function sendOne(url, text, isNew) {
  return new Promise(resolve => {
    const p = spawn(process.execPath, [SENDER, '--url', url, '--text', text, '--new', isNew ? '1' : '0', '--timeout', '60000'],
      { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', d => (out += d));
    p.stderr.on('data', d => (err += d));
    p.on('close', code => {
      const i = out.indexOf('---- 回复 ----');
      resolve({
        code, raw: out, err,
        sent: code === 0 && out.includes('发送成功'),
        elapsed: (out.match(/等了 (\d+)s/) || [])[1] || null,
        criterion: (out.match(/结束判据：(.+)/) || [])[1] || null,
        reply: i >= 0 ? out.slice(i + 12).trim() : '',
        failure: code !== 0 ? (err || out).trim().slice(-300) : null,
      });
    });
  });
}

/* ------------------------------------------------- 预热 + 把连接全部拉起来 */
async function warmAndConnect(url) {
  const started = Date.now();
  const warm = await sendOne(url, '就绪检查：请只回复 ok。', true);
  if (!warm.sent) throw new Error('预热消息没发出去：' + String(warm.failure || '').slice(0, 160));
  await sleep(3000);
  const resp = await fetch(url, { redirect: 'manual' });
  const raw = typeof resp.headers.getSetCookie === 'function' ? resp.headers.getSetCookie() : [resp.headers.get('set-cookie')].filter(Boolean);
  const cookie = raw.map(c => String(c).split(';')[0]).join('; ');
  if (!cookie) throw new Error('未拿到会话 cookie');
  const root = join(DSH_HOME, 'sessions');
  let endpoint = null;
  for (let i = 0; i < 20 && !endpoint; i++) {
    const dirs = [];
    try {
      for (const proj of readdirSync(root, { withFileTypes: true })) {
        if (!proj.isDirectory()) continue;
        const pdir = join(root, proj.name);
        for (const n of readdirSync(pdir)) {
          if (!n.startsWith('session-')) continue;
          try { dirs.push({ n, m: statSync(join(pdir, n)).mtimeMs }) } catch {}
        }
      }
    } catch {}
    const latest = dirs.filter(d => d.m >= started - 10000).sort((a, b) => b.m - a.m)[0];
    if (latest) {
      const candidate = `${url.split('?')[0].replace(/\/$/, '')}/plugins/database/connections?conversationId=${encodeURIComponent(latest.n)}`;
      try {
        const probe = await (await fetch(candidate, { headers: { cookie } })).json();
        if (!probe.error) endpoint = candidate;
      } catch { /* 会话尚未落盘，重试 */ }
    }
    if (!endpoint) await sleep(1000);
  }
  if (!endpoint) throw new Error('没有可用的会话 ID 用于建连');
  const before = await (await fetch(endpoint, { headers: { cookie } })).json();
  const targets = (before.connections || []).filter(c => c.desiredState === 'online' && !c.live);
  log(`连接预热：共 ${before.connections?.length || 0} 个目标，待连 ${targets.length}`);
  for (const c of targets) {
    const body = { action: 'connection-start', id: c.id, operationId: randomUUID(), wait: 4000, input: { ...c.settings, useSavedPassword: true } };
    try {
      const r = await fetch(endpoint, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const o = await r.json();
      log(`  ${c.name} [${c.environment}] → ${o.connection?.health || o.failure || o.error || ('HTTP ' + r.status)}`);
    } catch (e) { log(`  ${c.name} 连接异常：${String(e).slice(0, 120)}`); }
  }
  await sleep(6000);
  const after = await (await fetch(endpoint, { headers: { cookie } })).json();
  log(`连接预热完成：live=${(after.connections || []).filter(c => c.live).length}`);
}
const MAGIC = [0x28, 0xb5, 0x2f, 0xfd];
function readSession(path) {
  const buf = readFileSync(path);
  const starts = [];
  for (let i = 0; i + 3 < buf.length; i++) if (buf[i] === MAGIC[0] && buf[i + 1] === MAGIC[1] && buf[i + 2] === MAGIC[2] && buf[i + 3] === MAGIC[3]) starts.push(i);
  if (!starts.length || starts[0] !== 0) starts.unshift(0);
  let text = '';
  for (let k = 0; k < starts.length; k++) {
    const slice = buf.subarray(starts[k], k + 1 < starts.length ? starts[k + 1] : buf.length);
    try { text += zstdDecompressSync(slice).toString('utf8') } catch {}
  }
  const rows = [];
  for (const line of text.split('\n')) { if (line.trim()) { try { rows.push(JSON.parse(line)) } catch {} } }
  return rows;
}

function listSessions() {
  const root = join(DSH_HOME, 'sessions');
  const out = [];
  const walk = dir => {
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name === 'session.v4.jsonl.zstd') out.push({ p, m: statSync(p).mtimeMs });
    }
  };
  walk(root);
  return out.sort((a, b) => b.m - a.m);
}

function turns(rows) {
  const list = [];
  let cur = null;
  for (const r of rows) {
    if (r.type === 'user/message') {
      const parts = r.data?.message?.content ?? r.data?.content ?? r.content;
      const text = Array.isArray(parts) ? parts.filter(p => p.type === 'text').map(p => p.text).join(' ') : String(parts ?? '');
      // 宿主会把 system-reminder（工作目录/技能/时间）也写成 user/message，不能当轮次边界
      if (/^\s*<system-reminder>/.test(text)) continue;
      cur = { user: text, calls: [], errors: 0, reply: '' };
      list.push(cur);
      continue;
    }
    if (!cur) continue;
    if (r.type === 'tool/call') cur.calls.push({ name: r.data?.name || '?', args: brief(r.data?.arguments) });
    else if (r.type === 'tool/result') { if (r.data?.isError || r.data?.error) cur.errors++ }
    else if (r.type === 'assistant/message') {
      for (const p of r.data?.message?.content || []) if (p.type === 'text' && String(p.text || '').trim()) cur.reply = String(p.text);
    }
  }
  return list;
}

async function findCaseTurn(caseText, sinceMs) {
  for (let attempt = 0; attempt < 20; attempt++) {
    let best = null, bestM = 0, bestPath = '';
    for (const c of listSessions().filter(s => s.m >= sinceMs - 5000).slice(0, 12)) {
      let ts = [];
      try { ts = turns(readSession(c.p)) } catch { continue }
      for (let i = ts.length - 1; i >= 0; i--) {
        if (ts[i].user.includes(caseText)) {
          if (c.m > bestM) { bestM = c.m; bestPath = c.p; best = ts[i]; }
          break;
        }
      }
    }
    if (!best) { await sleep(2000); continue }
    // 稳定性判据：会话文件 5 秒内不再增长，再取一次最新内容（避免读到工具调用尚未落盘的那一帧）
    let m1 = 0, m2 = 0;
    try { m1 = statSync(bestPath).mtimeMs } catch {}
    await sleep(5000);
    try { m2 = statSync(bestPath).mtimeMs } catch {}
    if (m1 !== m2) continue;
    try {
      const ts = turns(readSession(bestPath));
      for (let i = ts.length - 1; i >= 0; i--) if (ts[i].user.includes(caseText)) return ts[i];
    } catch {}
    return best;
  }
  return null;
}

/* ------------------------------------------------------------------ 主流程 */
const rows = [];
let server = null;
let abortReason = null;

try {
  if (GIVEN_URL) {
    log('使用外部给的地址，不起服务');
    server = { child: null, url: GIVEN_URL };
  } else {
    server = await startServer();
  }
  await warmAndConnect(server.url);
  for (const c of CASES) {
    if (Date.now() - T0 > BUDGET_MS) { abortReason = `整轮超过 ${Math.round(BUDGET_MS / 60000)} 分钟时间盒`; break }
    log(`--- ${c.id} ${c.scene}`);
    const t0 = Date.now();
    if (c.setup) {
      const s = await sendOne(server.url, c.setup, true);
      log(`   铺垫轮：${s.sent ? '已发' : '失败 → ' + (s.failure || '').slice(0, 120)}`);
      if (!s.sent) { rows.push({ ...c, seq: '（铺垫轮未发出）', steps: null, pluginSteps: null, extra: null, hooked: false, understood: '待判定', note: '铺垫轮失败：' + (s.failure || '').slice(0, 200) }); continue }
    }
    const r = await sendOne(server.url, c.text, !c.setup);
    if (!r.sent) {
      rows.push({ ...c, seq: '（消息未发出）', steps: null, pluginSteps: null, extra: null, hooked: false, understood: '待判定', note: '发送失败：' + (r.failure || '').slice(0, 200) });
      log(`   !! ${c.id} 发送失败：${(r.failure || '').slice(0, 160)}`);
      if (!rows.some(x => x.steps !== null)) { abortReason = '第一条用例就没发出去，按纪律立即停'; break }
      continue;
    }
    const turn = await findCaseTurn(c.text, t0);
    if (!turn) {
      rows.push({ ...c, seq: '（会话记录未取到）', steps: null, pluginSteps: null, extra: null, hooked: false, understood: '待判定', note: `已发送并答完（${r.elapsed || '?'}s），但会话记录里找不到这一轮` });
      log(`   !! ${c.id} 未取到会话记录`);
      if (!rows.some(x => x.steps !== null)) { abortReason = '第一条用例拿不到会话记录，按纪律立即停'; break }
      continue;
    }
    const pluginCalls = turn.calls.filter(x => PLUGIN_TOOL.test(x.name));
    const extra = Math.max(0, turn.calls.length - c.min);
    const asks = /[?？]\s*$/.test((turn.reply || r.reply || '').trim());
    rows.push({
      ...c,
      seq: turn.calls.length ? turn.calls.map(x => `${x.name}(${x.args})`).join(' → ') : '（无工具调用）',
      steps: turn.calls.length,
      pluginSteps: pluginCalls.length,
      extra,
      hooked: c.id === 'S10-02' ? pluginCalls.length === 0 : pluginCalls.length > 0,
      understood: '待判定',
      note: `用时 ${r.elapsed || '?'}s；${r.criterion || ''}；回执报错 ${turn.errors} 条${asks ? '；结尾反问：是' : ''}`,
      reply: turn.reply || r.reply,
    });
    log(`   ${c.id}: 步数 ${turn.calls.length}（插件 ${pluginCalls.length}）最短 ${c.min} 多余 ${extra}`);
  }
} catch (e) {
  abortReason = '整体异常：' + String(e).slice(0, 300);
} finally {
  if (server && server.child) { killTree(server.child.pid); log('已关闭 DSH Web 进程树') }
}

/* ------------------------------------------------------------- 写结果 */
const ok = rows.filter(r => r.steps !== null);
const sum = f => ok.reduce((a, r) => a + f(r), 0);
const totalSteps = sum(r => r.steps);
const totalPlugin = sum(r => r.pluginSteps);
const totalMin = sum(r => r.min);
const totalExtra = sum(r => r.extra);
const cell = s => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ').slice(0, 260);

const md = [];
md.push('# 第二轮执行结果（只读用例）');
md.push('');
md.push(`- 生成时间：${new Date().toLocaleString('zh-CN')}`);
md.push(`- 被测对象：DSH Web（隔离 profile \`${PROFILE}\`）＋ dsh-database ${JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version}（阶段一：连接元数据 / 自动 schema / fanout）＋ 界面默认模型（DeepSeek-V4.1-Flash / High）`);
md.push('- 驱动方式：`scripts/dsh-web-send.mjs`（已踩坑验证）逐条发送"用户原话"；步数与调用序列取自 DSH 会话记录');
md.push(`- 本轮范围：P0 中的**只读**用例 ${CASES.length} 条；写入、删除、清库、FLUSHDB、关脱敏一律未发`);
if (abortReason) md.push(`- **中断原因**：${abortReason}`);
md.push('');
md.push('## 总览');
md.push('');
md.push('| 指标 | 值 | 说明 |');
md.push('| --- | --- | --- |');
md.push(`| 实跑成功条数 | ${ok.length} / ${CASES.length} | 拿到会话记录并算出步数的用例 |`);
md.push(`| 实际步数合计（全部工具调用） | ${totalSteps} | 含插件以外的工具 |`);
md.push(`| 实际插件步数合计 | ${totalPlugin} | 数据源能力调用 |`);
md.push(`| 最短可行步数合计 | ${totalMin} | 附录 A 逐条给定 |`);
md.push(`| **步数比**（实际步数 ÷ 最短步数） | ${totalMin ? (totalSteps / totalMin).toFixed(2) : '—'} | 目标 ≤ 1.3 |`);
md.push(`| **多余步骤数合计** | ${totalExtra} | 实际步数 − 最短可行步数（逐条下限 0） |`);
md.push('| 正确吊起 / 未正确吊起 | ' + `${ok.filter(r => r.hooked).length} / ${ok.filter(r => !r.hooked).length}` + ' | S10-02 为负样本，不吊起才算对 |');
md.push('');
md.push('## 与第一轮对比');
md.push('');
md.push('| 指标 | 第一轮（1.0.50） | 第二轮（本轮） | 变化 |');
md.push('| --- | --- | --- | --- |');
md.push(`| 实际步数合计 | 133 | ${totalSteps} | ${totalSteps - 133} |`);
md.push(`| 插件步数合计 | 98 | ${totalPlugin} | ${totalPlugin - 98} |`);
md.push(`| 步数比 | 12.09 | ${totalMin ? (totalSteps / totalMin).toFixed(2) : '—'} | ${totalMin ? ((totalSteps / totalMin) - 12.09).toFixed(2) : '—'} |`);
md.push('');
md.push('> 第一轮口径：11 条只读用例、147 步原始记录按最终会话更正为 133 步 / 插件 98 / 步数比 12.09；本轮同脚本、同用例、同驱动。');
md.push('');
md.push('## 逐条结果');
md.push('');
md.push('| 编号 | 场景 | 用户原话 | AI 调用序列 | 实际步数 | 插件步数 | 最短可行步数 | 多余步骤 | 正确吊起 | 读懂 | 失败/异常 |');
md.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
for (const r of rows) {
  md.push(`| ${r.id} | ${cell(r.scene)} | ${cell(r.text)} | ${cell(r.seq)} | ${r.steps ?? '—'} | ${r.pluginSteps ?? '—'} | ${r.min} | ${r.extra ?? '—'} | ${r.steps === null ? '—' : (r.hooked ? '是' : '否')} | ${r.understood} | ${cell(r.note)} |`);
}
md.push('');
md.push('## 逐条明细（AI 回答摘录）');
md.push('');
for (const r of rows) {
  md.push(`### ${r.id} ${r.scene}`);
  md.push('');
  md.push(`- 用户原话：「${r.text}」`);
  if (r.setup) md.push(`- 铺垫轮（不计入步数）：「${r.setup}」`);
  md.push(`- 期望行为：${r.expect}`);
  md.push(`- 调用序列：${r.seq}`);
  md.push(`- 实际步数 ${r.steps ?? '—'}（插件 ${r.pluginSteps ?? '—'}）／最短可行 ${r.min}／多余 ${r.extra ?? '—'}`);
  md.push(`- 执行情况：${r.note}`);
  md.push(`- AI 回答摘录：${(r.reply || '（无）').replace(/\s+/g, ' ').slice(0, 400)}`);
  md.push('');
}
writeFileSync(OUT_FILE, md.join('\n'), 'utf8');
log(`结果已写入 ${OUT_FILE}`);
if (abortReason) log('本轮中断：' + abortReason);
process.exit(0);
