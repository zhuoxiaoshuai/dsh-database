# UU远程通道释放工具

解决：豆包控制桌面后，UU远程连不进来，关掉豆包窗口也没用，只能重启。

## 结论先说：已经装好了自动守护，不用你再操作

登录后守护会静默常驻，每 5 秒检查一次；豆包结束桌面控制、静默满 75 秒后自动注销它残留的影子会话，UU 服务端会自己回到 console 会话。全程**不需要管理员、不弹 UAC、不需要点按钮**。

已经实装的东西：

| 位置 | 内容 |
| --- | --- |
| 启动文件夹 | `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\UU通道守护.vbs`（开机/登录自启，无窗口） |
| 当前进程 | 守护已在跑，PID 见 `uu-watch.log` 最新一行 |
| 日志 | 同目录 `uu-watch.log`，只留最近 2000 行 |

要停就双击 `关闭守护.bat`；要彻底取消自启，把启动文件夹里那个 vbs 删掉。

## 手动工具

| 文件 | 用途 |
| --- | --- |
| `一键释放UU通道.bat` | 清一次影子会话，豆包不动。守护没跑、想立刻清理时用。 |
| `彻底释放并退出豆包.bat` | 先退出豆包再清，从源头断掉影子会话。 |
| `关闭守护.bat` | 停掉后台守护并提示自启项位置。 |

现在双击**不会弹 UAC**，直接出结果，结束停住等回车。

## 原理

豆包办公做桌面控制时，`pip_main.exe`（带 `--auto_destroy_shadow_session`）会建一个**本地回环 RDP 影子会话**：会话 ID ≥ 2，会话名形如 `7A78855482A04FA781DC#0`。UU 的服务端 `GameViewerServer.exe` 被拽进这个会话，于是 UU 客户端连的是一个看不见的会话；豆包结束后会话不被销毁，一直 Active，所以只能重启。

关键发现：`WTSLogoffSession` 注销**自己账号的会话**不需要管理员权限（实测非提权返回 True 并成功销毁）；会话销毁后 UU 服务会自动把 `GameViewerServer` 拉回 console 会话。所以整条链路可以零提权跑完。

脚本做的事：

1. WTS API 枚举会话，认出影子会话（会话内有 `pip_main`，或 console 仍活动却多出一个 GUID 型活动会话）。
2. `WTSLogoffSession` 注销。会话编号是动态分配的（本机历史上出现过 2、3、4、5、12、13），不依赖具体数字。
3. 等 UU 服务端自行回到 console；没回来就调用 `GameViewerService` 的自定义控制码强制重启服务端：**132（停）→ 133（启）**。这两个控制码普通用户就能发（服务 SDDL 给交互用户开了 `SERVICE_USER_DEFINED_CONTROL`，即 UU 客户端自己用的那条路），不需要管理员、不弹 UAC。
4. 复查会话表和 UU 进程所在会话；如果服务端进程在但到 UU 服务器的 TCP 连接数为 0（进程卡死），同样走 132→133 重启。

## 守护的安全阀与自愈

- 检测到 3389 上有已建立的连接（真有人在用远程桌面）时，本轮直接跳过，不去踢人。
- 只注销"含 `pip_main`"或"GUID#0 命名且 console 仍活动"的会话，不影响正常的 RDP 登录。
- **2026-12-22 实证（关键）**：豆包还在控制时（`pip_main_*.log` 仍在写），注销影子会话会让 `pip_main` 在 1 秒内重建一个新影子会话；每次重建 = 一次会话变更 = UU 服务端被连带重启一次。1 分钟连着重启 5-6 次后 `GameViewerService` 进入 `crash_threshold` 限流：**约 30 分钟内**发 132/133 都返回 ok，但只拉起 `GameViewerHealthd`、不拉起 `GameViewerServer`（服务端日志里是 `server_restart result=delayed reason=crash_threshold`），UU 彻底连不上。实测 10:53:38 最后一次崩溃 → 11:22:45 发 133 → 11:22:59 服务端回到 console（约 29 分钟）。
- **新版守护不再"见到影子会话就注销"**：影子会话存在期间，用 `pip_main_YYYYMMDD.log` 的最后写入时间 + `pip_main` 进程 CPU 时间 + 影子会话集合变化当"豆包还在动"的信号；静默满 75 秒（`-QuietSeconds`）才注销，此时豆包多半已经结束、只剩残留会话。注销后 30 秒内又冒出影子会话 → 判定豆包还在控制/重建，不跟它抢，之后静默阈值升到 300 秒、再被重建升到 600 秒。
- **服务端自愈**：进程缺失超过 15 秒、在 console 但到 UU 服务器连接为 0 超过 15 秒、或滞留在非 console 会话超过 2 轮 → 自动发 132→133 重启服务端。修复限频：两次至少隔 60 秒，5 分钟内最多 2 次；一次修复后 10 秒内服务端仍未拉起，视为进入崩溃限流期，冷却 10 分钟不再反复发码。
- 2026-12-21 19:43 实测：UU 服务端进程还在，但经代理（ziyoumao TUN）到 UU 服务器的连接全部变成 CloseWait 失效，客户端连不上；旧版脚本只会清影子会话，帮不上。新版守护 19:52 用 132→133 自动拉回（~20 秒内恢复），已验证。

## 常用参数

```
powershell -ExecutionPolicy Bypass -File .\Release-UUChannel.ps1 -DryRun        # 只体检不动手
powershell -ExecutionPolicy Bypass -File .\Release-UUChannel.ps1 -StopDoubao    # 连豆包一起退
powershell -ExecutionPolicy Bypass -File .\Release-UUChannel.ps1 -SaveLog       # 输出写 last-run.log
powershell -ExecutionPolicy Bypass -File .\Watch-UUChannel.ps1 -Once            # 守护只跑一轮，便于测试
powershell -ExecutionPolicy Bypass -File .\Watch-UUChannel.ps1                  # 前台运行守护，Ctrl+C 停
```

## 已知取舍

- 豆包结束桌面控制后，守护要等它静默 75 秒才注销残留影子会话，所以 UU 恢复最多比"豆包关窗口"晚约 75 秒；换来的是不会在豆包控制中途抢会话、不会把 UU 服务拖进 30 分钟的 crash_threshold 限流。
- 豆包还在控制但静默超过 75 秒（比如模型长时间思考）时，守护可能注销一次；它马上重建的话守护会判定"仍在控制"并退避 5 分钟，不再反复打断。
- 如果已经触发了 `crash_threshold`（服务端缺失且 132/133 只起 Healthd），只能静默等约 30 分钟后自愈；守护修复失败后会自动冷却 10 分钟再试，最多等 ~40 分钟自己回来（实测 29 分钟）。想立刻恢复只能重启电脑或管理员重启 `GameViewerService` 服务。
- 清理是"事后补偿"，不是根治。根治要豆包自己修 `--auto_destroy_shadow_session` 的收尾逻辑，以及 UU 服务端对会话切换的连环重启不加限流。
- 本机同时装了向日葵（`OrayIddDriver`）和 UU（`GameViewer Virtual Display Adapter`）两个虚拟显示器驱动，两家都抢 console 时会互相挤；只用一家的话，把另一家的虚拟显示器在设备管理器里禁用更省事。
- UU 服务端的信令连接走代理（本机是 ziyoumao 的 TUN，198.18.0.1）；代理切节点/断流会让服务端连接变 CloseWait 卡死，新版守护会检测到连接数为 0 并自动重启服务端。