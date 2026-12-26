// 用无头浏览器往 DSH 的 Web UI 发一句话，等它答完，把回复打出来。
//
// 四个坑（都是实测踩到的）：
//   1) 页面加载后应用根节点被挂 inert + 一层「预览版说明」遮罩，getByRole().click()
//      会一直报 "mask intercepts pointer events" 直到 30s 超时。必须先摘 inert。
//   2) 输入框是 Lexical（contenteditable + data-lexical-editor），fill() 和
//      execCommand('insertText') 都写不进去。必须先用坐标点一下拿焦点，再 keyboard.type。
//   3) 输入框为空时「发送消息」按钮是 disabled，只能按 Enter。
//   4) 生成态没有稳定选择器，靠正文里出现「停止/正在生成/思考中」判断，配合正文长度
//      稳定 6s 以上才算答完。
//
// 用法：
//   node scripts/dsh-web-send.mjs --url "http://127.0.0.1:7799/?token=xxx" --text "你连了几个库？"
//   node scripts/dsh-web-send.mjs --url ... --text ... --dump     只截图和打印页面状态，不发消息
//   选项：--timeout 180000  --shots  --new 0（不新建会话，接着当前会话聊）
import { chromium } from 'playwright';

const argv = process.argv.slice(2);
const pick = (flag, fallback) => {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const URL_ = pick('--url', process.env.DSH_URL);
const PROMPT = pick('--text', '');
const TIMEOUT = Number(pick('--timeout', '180000'));
const NEW_SESSION = pick('--new', '1') !== '0';
const SHOTS = argv.includes('--shots');
const DUMP = argv.includes('--dump');

if (!URL_) {
  console.error(
    [
      '缺少 --url。地址必须从下面两处之一拿：',
      '  a) 开一个真实终端窗口跑 dsh probe --no-open --host 127.0.0.1 --port 7799，复制它打印的',
      '     dsh web: http://127.0.0.1:7799/?token=...',
      '  b) DSH 界面 → 设置 → 远程连接，复制那条带 token 的链接。',
      '注意：把 probe 的输出重定向到管道或文件时，这行地址不会出现（实测管道、文件都是空的），',
      '服务已经在监听也照样没输出。所以别指望脚本自己去猜或从日志里捞。',
    ].join('\n'),
  );
  process.exit(1);
}
if (!PROMPT && !DUMP) {
  console.error('缺少 --text。');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const COMPOSER = '[contenteditable="true"][data-lexical-editor="true"]';
const BUSY = /停止|正在生成|生成中|思考中|正在思考|运行中|执行中/;

async function unlock(page) {
  const n = await page.evaluate(() => {
    let count = 0;
    document.querySelectorAll('[inert]').forEach((el) => {
      el.removeAttribute('inert');
      count++;
    });
    document.querySelectorAll('[role="presentation"]').forEach((el) => {
      if (/预览版说明|暂时无法保存/.test(el.textContent || '')) {
        el.remove();
        count++;
      }
    });
    return count;
  });
  await sleep(600);
  return n;
}

async function typeInto(page, composer, text) {
  const box = await composer.boundingBox();
  if (!box) throw new Error('输入框没有 boundingBox，页面可能没渲染完');
  const want = text.slice(0, 6);
  const strategies = [
    async () => {
      await page.mouse.click(box.x + 24, box.y + box.height / 2);
      await sleep(250);
      await page.keyboard.type(text, { delay: 6 });
    },
    async () => {
      await composer.evaluate((el) => el.focus());
      await page.keyboard.insertText(text);
    },
    async () => {
      await composer.fill(text);
    },
  ];
  for (let i = 0; i < strategies.length; i++) {
    await strategies[i]();
    await sleep(400);
    if ((await composer.innerText()).includes(want)) return { ok: true, via: i + 1 };
  }
  return { ok: false, got: await composer.innerText() };
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
  const noise = [];
  page.on('pageerror', (e) => noise.push('pageerror ' + e.message.slice(0, 140)));
  page.on('response', (r) => {
    if (/\/api\//.test(r.url()) && r.status() >= 500) noise.push('HTTP ' + r.status() + ' ' + r.url().slice(0, 100));
  });

  await page.goto(URL_, { waitUntil: 'domcontentloaded' });
  await sleep(4500);

  const body = await page.evaluate(() => document.body.innerText.trim());
  if (/^unauthorized$/i.test(body) || (body.length < 40 && !(await page.locator(COMPOSER).count()))) {
    await page.screenshot({ path: 'dsh-unauthorized.png' });
    console.error('页面只回了 "' + body.slice(0, 40) + '"，说明 token 无效或已随实例重启失效。重新取一条。');
    await browser.close();
    process.exit(2);
  }

  const unlocked = await unlock(page);
  if (NEW_SESSION) {
    const btn = page.getByRole('button', { name: '新建会话' }).first();
    if (await btn.count()) {
      await btn.click({ force: true }).catch(() => {});
      await sleep(2500);
      await unlock(page);
    }
  }

  const composer = page.locator(COMPOSER).first();
  const hasComposer = await composer.count();

  if (DUMP) {
    const state = await page.evaluate(() => ({
      url: location.href,
      composer: !!document.querySelector('[contenteditable="true"][data-lexical-editor="true"]'),
      inert: document.querySelectorAll('[inert]').length,
      buttons: [...document.querySelectorAll('button')].map((b) => (b.getAttribute('aria-label') || b.innerText).trim().slice(0, 20)).filter(Boolean).slice(0, 25),
      text: document.body.innerText.slice(0, 600),
    }));
    console.log(JSON.stringify({ unlocked, state }, null, 2));
    await page.screenshot({ path: 'dsh-dump.png', fullPage: false });
    console.log('截图：dsh-dump.png');
    await browser.close();
    return;
  }

  if (!hasComposer) {
    await page.screenshot({ path: 'dsh-no-composer.png' });
    throw new Error('页面上没有输入框。多半是遮罩没摘干净或页面没渲染完，用 --dump 看状态。');
  }

  const typed = await typeInto(page, composer, PROMPT);
  if (!typed.ok) {
    if (SHOTS) await page.screenshot({ path: 'dsh-typing-fail.png' });
    throw new Error('文字没进输入框（第 ' + typed.via + ' 种写法也没成）。输入框现在的内容：[' + typed.got + ']');
  }

  await page.keyboard.press('Enter');
  await sleep(1500);

  // 三秒内判生死：输入框该空，正文该出现这句话，按钮该变成「停止」
  const after = await page.evaluate(
    (snip) => ({
      left: (document.querySelector('[contenteditable="true"][data-lexical-editor="true"]')?.innerText || '').trim(),
      visible: document.body.innerText.includes(snip),
      busy: /停止|正在生成|生成中|思考中/.test(document.body.innerText),
    }),
    PROMPT.slice(0, 8),
  );

  if (after.left.length > 0 && !after.visible) {
    const send = page.getByRole('button', { name: '发送消息' });
    if (await send.count()) await send.first().click({ force: true }).catch(() => {});
    await sleep(1200);
  }

  const sent = await page.evaluate(
    (snip) => ({
      visible: document.body.innerText.includes(snip),
      busy: /停止|正在生成|生成中|思考中/.test(document.body.innerText),
    }),
    PROMPT.slice(0, 8),
  );

  if (!sent.visible && !sent.busy) {
    if (SHOTS) await page.screenshot({ path: 'dsh-submit-fail.png' });
    throw new Error('消息没发出去：正文里没有这句话，也没进入生成态。别继续等，先修发送。');
  }

  const started = Date.now();
  let lastLen = 0;
  let stableAt = 0;
  let sawBusy = sent.busy;
  while (Date.now() - started < TIMEOUT) {
    await sleep(2500);
    const text = await page.evaluate(() => document.body.innerText);
    const busy = BUSY.test(text);
    if (busy) sawBusy = true;
    if (text.length === lastLen) {
      if (!stableAt) stableAt = Date.now();
      // 生成太快时轮询看不到 busy 态：正文稳定 6s 且已过 20s，也按答完结束。
      if (!busy && Date.now() - stableAt > 6000 && (sawBusy || Date.now() - started > 20000)) break;
    } else {
      lastLen = text.length;
      stableAt = 0;
    }
  }

  const elapsed = Math.round((Date.now() - started) / 1000);
  const finalText = await page.evaluate(() => document.body.innerText);
  const reply = finalText.slice(Math.max(0, finalText.lastIndexOf(PROMPT.slice(0, 8))));
  if (SHOTS) await page.screenshot({ path: 'dsh-done.png' });

  console.log('发送成功，等了 ' + elapsed + 's，结束判据：' + (sawBusy ? '生成态消失后正文稳定 6s' : '正文稳定（没观察到生成态）'));
  if (noise.length) console.log('页面异常：' + noise.slice(0, 5).join(' | '));
  console.log('---- 回复 ----');
  console.log(reply.slice(-2000));
  await browser.close();
}

main().catch(async (err) => {
  console.error('FAILED: ' + err.message);
  process.exit(1);
});
