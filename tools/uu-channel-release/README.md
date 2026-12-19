# UU远程通道释放工具

解决：豆包控制桌面后，UU远程连不进来，关掉豆包窗口也没用，只能重启。

## 结论先说：已经装好了自动守护，不用你再操作

登录后守护会静默常驻，每 5 秒检查一次，发现豆包留下的影子会话就自动注销，UU 服务端会自己回到 console 会话。全程**不需要管理员、不弹 UAC、不需要点按钮**。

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
2. `WTSLogoffSession` 注销。会话编号是动态分配的（本机历史上出现过 2、3、4、5），不依赖具体数字。
3. 等 UU 服务端自行回到 console；没回来且恰好是提权状态才重启 `GameViewerService`。
4. 复查会话表和 UU 进程所在会话。

## 守护的安全阀

- 检测到 3389 上有已建立的连接（真有人在用远程桌面）时，本轮直接跳过，不去踢人。
- 只注销"含 `pip_main`"或"GUID#0 命名且 console 仍活动"的会话，不影响正常的 RDP 登录。

## 常用参数

```
powershell -ExecutionPolicy Bypass -File .\Release-UUChannel.ps1 -DryRun        # 只体检不动手
powershell -ExecutionPolicy Bypass -File .\Release-UUChannel.ps1 -StopDoubao    # 连豆包一起退
powershell -ExecutionPolicy Bypass -File .\Release-UUChannel.ps1 -SaveLog       # 输出写 last-run.log
powershell -ExecutionPolicy Bypass -File .\Watch-UUChannel.ps1 -Once            # 守护只跑一轮，便于测试
powershell -ExecutionPolicy Bypass -File .\Watch-UUChannel.ps1                  # 前台运行守护，Ctrl+C 停
```

## 已知取舍

- 豆包正在做桌面控制的那几秒，守护可能会把它的影子会话注销掉，表现为豆包的桌面操作被打断。守护日志里能看到对应记录，介意的话把 `Watch-UUChannel.ps1` 的 `-IntervalSeconds` 调大，或直接停掉守护手动清。
- 清理是"事后补偿"，不是根治。根治要豆包自己修 `--auto_destroy_shadow_session` 的收尾逻辑。
- 本机同时装了向日葵（`OrayIddDriver`）和 UU（`GameViewer Virtual Display Adapter`）两个虚拟显示器驱动，两家都抢 console 时会互相挤；只用一家的话，把另一家的虚拟显示器在设备管理器里禁用更省事。