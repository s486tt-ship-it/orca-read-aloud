# 中文朗读 3.3

Windows 桌面版 Orca 的本地朗读插件：自动朗读聊天回复，默认使用 Edge 在线语音（晓晓等自然音色），在线不可用时改用 Windows 本地语音。

## 使用

- 打开右侧「朗读」面板，或在 设置 → 插件 → 中文朗读 中调整。
- 面板里的「试听音色」可以直接听当前音色和语速，不需要等一条回复。
- 面板新增「朗读文字」输入框：输入或点「一键粘贴」读取剪贴板内容（每次都覆盖输入框里的旧内容），再点「朗读文字」朗读；也可以在输入框里**按住 Ctrl 用鼠标左键选中文字，松开左键即朗读选中内容**。「清空」可快速清掉。输入的文字不会保存，超过 6000 字的部分不会朗读。
- 「朗读回复」默认开启：当前聊天出现新回复时，等回复写完后自动朗读。
- 按 Ctrl+Alt+R 或点状态栏「朗读」：朗读上一条已完成的回复；正在朗读时再按一次停止。
- 回复底部时间旁会出现蓝色小喇叭，点击可重听该条回复，再点一次停止。小喇叭仅在 Orca 位于前台且该行完整可见时显示。
  点击后按钮会立刻变成停止方块；若没变成停止方块，说明点击没有落到插件上（Orca 不在前台、按钮刚被滚动移除，或读不到这条回复的文字），面板状态会给出提示。
- 音色可选晓晓、晓伊、云希、云健、云扬、晓北、晓妮；语速六档。
- 选择「Windows 本地语音」后完全离线，不上传文字。

## 工作方式

- 在线语音通过本机 Python 的 `edge_tts` 调用微软 Edge 朗读服务，回复会被分段合成，边合成边播放，首句更快出声。
- 在线合成或播放失败时，自动改用 Windows 本地中文语音，并在面板状态中提示。
- 自动朗读通过 Windows UI Automation 观察当前聊天：只在一次回复由「生成中」变为完成后触发一次，不会在打开历史记录时朗读。检测到用户手动播放时，本次自动朗读跳过。
- 手动朗读和自动朗读都需要回复在屏幕上可被定位。极快的回复、虚拟列表移除消息或 Orca 更改界面结构时可能漏读；此时可用 Ctrl+Alt+R 重试。
- 在线语音会把回复正文和输入框里要朗读的文字发送到微软语音服务；本地语音不联网。插件只在本机保存音色、语速和开关设置，不保存回复正文和输入框文字。

## 依赖与隐私

- 在线语音依赖 Python 3 和 `edge_tts` 包（本机已安装）。缺失或网络不可用时自动回退本地语音。
- 本地语音使用 Windows 自带中文语音（如 Microsoft Huihui）。
- 「一键粘贴」通过 Windows PowerShell 的 `Get-Clipboard` 读取剪贴板，仅在本机读取，不上传。
- 插件以当前 Windows 账户运行 Node.js 与辅助组件，可执行本机程序。可通过插件设置禁用或卸载。

## 检查与排查

在插件目录运行 `orca plugin test .`、`orca plugin check .`。`native/build.ps1` 用于重新编译 `native/ReplyButtons.cs` 为 `native/ReplyButtons.exe`（在允许本地脚本的 PowerShell 中运行）。`native/ReplyButtons.exe --latest` 可静默检查当前聊天能否读出上一条已完成回复。

点击小喇叭没反应时，先看 `%TEMP%\orca-read-aloud\helper.log`：

- 没有新的 `click …` 行：鼠标点击没有落到浮动按钮上，先确认 Orca 在前台、这一行完整可见。
- `click … ignored: Orca is not the foreground window`：点击瞬间 Orca 不是前台窗口。
- `click … not in snapshot`：按钮对应的一行已经从当前视野/扫描结果里消失，滚动回该行再点。
- `… empty` 或 `MANUAL … chars=0`：UI Automation 读不到这条回复的文字，可先用 `Ctrl+Alt+R` 或面板里的「试听音色」。

## 开发

```powershell
orca plugin dev load "D:\Orca Bot\read-aloud"   # 以开发插件覆盖已安装版本，改文件后自动重载
orca plugin test .
orca plugin dev reload
```

版本与改动记录见 [docs/CHANGELOG.md](docs/CHANGELOG.md)；每次修改都要在该文件追加记录并提交到本地 Git。
