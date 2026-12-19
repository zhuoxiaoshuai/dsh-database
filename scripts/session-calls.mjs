// 读 DSH 自己的会话记录（zstd 多帧 jsonl），列工具调用与回执摘要。
// 用法：
//   node scripts/session-calls.mjs <session.v4.jsonl.zstd>
//   node scripts/session-calls.mjs --latest 3         最近 3 个会话
//   node scripts/session-calls.mjs --latest 1 --text  只看对话文本
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';
import { homedir } from 'node:os';

const MAGIC = [0x28, 0xb5, 0x2f, 0xfd];

function decompress(path) {
  const buf = readFileSync(path);
  const starts = [];
  for (let i = 0; i + 3 < buf.length; i++) {
    if (buf[i] === MAGIC[0] && buf[i + 1] === MAGIC[1] && buf[i + 2] === MAGIC[2] && buf[i + 3] === MAGIC[3]) starts.push(i);
  }
  // 第一帧从 0 开始（文件头即魔数），后续每帧另起
  if (!starts.length || starts[0] !== 0) starts.unshift(0);
  let text = '';
  let bad = 0;
  for (let k = 0; k < starts.length; k++) {
    const slice = buf.subarray(starts[k], k + 1 < starts.length ? starts[k + 1] : buf.length);
    try {
      text += zstdDecompressSync(slice).toString('utf8');
    } catch {
      bad++;
    }
  }
  return { text, frames: starts.length, bad };
}

function rows(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {}
  }
  return out;
}

function brief(value, n = 220) {
  const s = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  return s.replace(/\s+/g, ' ').slice(0, n);
}

function report(path, opts) {
  const { text, frames, bad } = decompress(path);
  const list = rows(text);
  const id = list.find((r) => r.type === 'session')?.id || path;
  console.log(`\n### ${id}  (${frames} 帧, 坏帧 ${bad}, ${list.length} 条记录)`);
  if (opts.text) {
    for (const r of list) {
      if (r.type === 'user/message') {
        const parts = r.data?.message?.content ?? r.data?.content ?? r.content;
        const text = Array.isArray(parts) ? parts.filter((p) => p.type === 'text').map((p) => p.text).join(' ') : String(parts ?? '');
        console.log('USER> ' + brief(text, 300));
      }
      if (r.type === 'assistant/message') {
        for (const p of r.data?.message?.content || []) {
          if (p.type === 'text' && String(p.text || '').trim()) console.log('AI>   ' + brief(p.text, 600));
          if (p.type === 'reasoning' && opts.think) console.log('THINK ' + brief(p.text, 400));
        }
      }
    }
    return;
  }
  let n = 0;
  for (const r of list) {
    if (r.type === 'tool/call') {
      n++;
      console.log(`[${n}] ${r.data?.name || '?'} ${brief(r.data?.arguments, 260)}`);
    }
    if (r.type === 'tool/result') {
      const d = r.data || {};
      const state = d.isError || d.error ? 'ERROR' : 'ok';
      console.log(`     ↳ ${state} ${brief(d.content ?? d.result ?? '', 160)}`);
    }
  }
  console.log(`-- 工具调用 ${n} 条`);
}

function latest(count) {
  const root = join(homedir(), '.dsh', 'sessions');
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.name === 'session.v4.jsonl.zstd') found.push({ p, m: statSync(p).mtimeMs });
    }
  };
  walk(root);
  return found.sort((a, b) => b.m - a.m).slice(0, count).map((f) => f.p);
}

const args = process.argv.slice(2);
const opts = { text: args.includes('--text'), think: args.includes('--think') };
const li = args.indexOf('--latest');
if (li >= 0) {
  const count = Number(args[li + 1] || 1);
  for (const p of latest(count)) report(p, opts);
} else if (args[0] && !args[0].startsWith('--')) {
  report(args[0], opts);
} else {
  console.log('用法: node scripts/session-calls.mjs <session.v4.jsonl.zstd> | --latest N [--text]');
  process.exit(1);
}

