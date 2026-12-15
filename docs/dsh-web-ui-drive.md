# 用无头浏览器给 DSH 的 Web UI 发一句话

写给"要让另一个模型照着做"的场景。目标只有一个：把一句话真的送进会话，并且能判断它有没有送进去、有没有答完。

## 结论

四条硬要求，缺一条就必然卡：

1. 先摘掉页面上的 `inert` 和「预览版说明」遮罩，否则任何 `click()` 都会 30 秒超时。
2. 输入框是 Lexical，`fill()` / `execCommand` 都写不进去，必须坐标点击 + `keyboard.type`。
3. 发送用 `Enter`，不要指望「发送消息」按钮（输入框为空时它是 disabled）。
4. 发出去了没有，必须在 3 秒内用三个信号判断，判断不过就立刻报错，绝不进入等待循环。

脚本：`scripts/dsh-web-send.mjs`。

## 一、先把地址拿到

```powershell
dsh probe --no-open --host 127.0.0.1 --port 7799
```

正常情况下它会打印一行：

```
dsh web: http://127.0.0.1:7799/?token=xxxxxxxx
```

**这一行是唯一入口。** 拿不到就只有两种办法：开一个真实终端窗口跑上面那条命令，人工复制；或者从 DSH 界面「设置 → 远程连接」里复制那条带 token 的链接。

2026-12-14 在 0.2.3-alpha.2 上实测过的情况，写下来省得再试：

- 用 PowerShell 后台任务抓输出：只有一行 crashpad 报错，地址没有。
- `Start-Process -RedirectStandardOutput` 抓输出：同上。
- `cmd /c ... > 文件 2>&1` 抓到文件：同上。此时 7799 已经在监听、接口能返回 401，说明服务起来了，只是这行地址没打印。
- 带 `--open` 让它自己开浏览器，再从浏览器进程命令行里捞 URL：也没有，因为默认浏览器已在运行，只是新开标签页，命令行里不会出现 URL。

所以别写"从日志里捞 token""猜 token""把 token 写死"这类逻辑。token 每个实例随机、重启即换。

## 二、四个坑

| 现象 | 真正的原因 | 解法 |
| --- | --- | --- |
| `getByRole('button').click()` 卡 30 秒，报 `mask intercepts pointer events` | 应用根节点被挂 `inert`，上面还压着一层「预览版说明」弹窗 | `page.evaluate` 里删掉所有 `[inert]` 属性，删掉 `[role="presentation"]` 中文本含「预览版说明」的节点 |
| 遮罩删了还是点不准，`elementFromPoint` 返回 `BODY` | 遮罩只是隐藏不是移除 | 删完等 600ms 再取坐标；确认 `elementFromPoint` 命中 `DIV` 且 class 含 `input` |
| `locator.fill()` 没反应，`execCommand('insertText')` 也没反应 | 输入框是 Lexical（`contenteditable` + `data-lexical-editor`），只认真实输入事件 | `boundingBox()` 取坐标 → `mouse.click` 拿焦点 → `keyboard.type`，写完回读 `innerText` 校验前 6 个字 |
| 消息发出去没反应，或停在输入框里 | 发送按钮在空输入时是 disabled；点了没效果 | 直接 `keyboard.press('Enter')` |

点「继续」关弹窗这条路走不通：会报「暂时无法保存确认状态，请重试」，因为 `~/.dsh/.credentials.yaml.lock` 被占。所以别去点弹窗，直接在 DOM 层删。

## 三、怎么确认消息真的发出去了

按 Enter 之后等 1.5 秒，一次读全三个信号：

```js
const after = await page.evaluate((snip) => ({
  left: (document.querySelector('[contenteditable="true"][data-lexical-editor="true"]')?.innerText || '').trim(),
  visible: document.body.innerText.includes(snip),
  busy: /停止|正在生成|生成中|思考中/.test(document.body.innerText),
}), prompt.slice(0, 8));
```

- 输入框清空 + 正文出现这句话 → 发出去了。
- 出现「停止」按钮 → 模型在跑。
- 三条全不满足 → 没发出去，立刻截图报错，**不要**进入等待。

这条判据是整件事的分水岭。另一个模型跑了 1 小时 51 分、编辑文件若干次、反复"进行了 N 次会话操作"，最后才在结论里写"第一条用例迟迟没有会话记录，说明消息可能没发出去"——它一直在等一个根本不存在的回复。按上面的判据，第一秒就能知道。

## 四、答完了没有

生成态没有稳定选择器，用组合判据：

```js
const busy = /停止|正在生成|生成中|思考中|正在思考/.test(text);
// 每 2.5s 读一次 document.body.innerText
// 见过 busy，并且 busy 消失后正文长度稳定 6 秒以上 → 视为答完
```

只看「正文不变」不够：模型思考时正文会长时间不动，会误判成结束。必须叠加"见过 busy 且现在不 busy"。

## 五、用法

```powershell
# 发一句话并打印回复
node scripts/dsh-web-send.mjs --url "http://127.0.0.1:7799/?token=xxx" --text "你连了几个库？"

# 只诊断：截图 + 打印页面状态，不发消息
node scripts/dsh-web-send.mjs --url "http://127.0.0.1:7799/?token=xxx" --dump

# 选项
--new 0        不新建会话，在当前会话里接着聊
--timeout 180000
--shots        关键节点落截图（dsh-done.png / dsh-submit-fail.png 等）
```

输出末尾会说明"用了多少秒、按哪个判据收的"，然后给回复正文。

## 六、结果去哪儿核对

不要靠截图判断 AI 干了什么，读记录：

- 工具调用流水：`~/.dsh/database/ai-executions.json`（`records[]`，字段 `operation/environment/sql/status/events/conclusion`）。
- 会话原文：`~/.dsh/sessions/--G-ai-DSH--/session-*/session.v4.jsonl.zstd`。zstd 是多帧追加，`zstdDecompressSync` 只能解出第一帧（191 字节的 session 头），要扫魔数 `28 B5 2F FD` 切帧逐帧解——`scripts/session-calls.mjs` 已经处理好了：

```powershell
node scripts/session-calls.mjs --latest 1            # 最近一个会话的工具调用
node scripts/session-calls.mjs --latest 1 --text     # 对话正文
node scripts/session-calls.mjs --latest 1 --think    # 推理过程
```

## 七、排障对照表

| 看到什么 | 说明 | 怎么办 |
| --- | --- | --- |
| 页面正文只有 `unauthorized` | token 无效，或实例重启过 | 重新取地址 |
| 脚本打印「页面上没有输入框」 | 遮罩没摘干净，或页面没渲染完 | 先 `--dump` 看 `inert` 数量和按钮列表 |
| 打印「文字没进输入框」 | Lexical 没拿到焦点 | 换 `--dump` 里看到的真实坐标再点；确认没有别的弹窗压着 |
| 打印「消息没发出去」 | 正文没有这句话，也没有生成态 | 检查是不是点进了别的会话；`--new 1` 重开 |
| 有回复但很短/是报错 | 模型确实回了，问题在模型或工具 | 去读 `ai-executions.json` |

## 八、几条纪律

- 不要用 `getByRole().click()` 硬点按钮，除非已经确认 `inert` 摘掉了。
- 不要用 `locator.fill()` 写 Lexical。
- 不要在"没确认发出"的情况下按固定时长 sleep 然后断言"AI 没回"。
- 不要同时起第二个 DSH 实例：`~/.dsh/.credentials.yaml.lock` 会被占，报 `atomic-write: timed out waiting for the writer lock`，整个进程起不来。
- token 每次重启都换，别缓存。
