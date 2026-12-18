# 变更记录

本文件记录「中文朗读」插件的每一次修改。每次提交前追加一条，写清：日期、版本、问题、原因、改动、验证方式。
格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。

## [3.5.0] - 2026-12-18

### 新增

- **音量调整功能，最高可放大到 200%**：面板新增「音量（%）」滑块（0–200，步进 10，默认 100），Orca 插件设置新增 `volume` 整数项（0–200），配置项 `volume` 经由 `speech.configure` 保存并将超界值限制到 0–200。
  - 0%–100%：Edge 在线语音通过播放器音量、Windows 本地语音通过 `SpeechSynthesizer.Volume` 直接降低音量。
  - 100%–200%：新增原生工具 `native/AudioGain.cs` / `native/AudioGain.exe`（`native/build.ps1` 一并编译），使用 Windows Media Foundation 把 MP3 或 WAV 解码为 16 位 PCM，按 `volume / 100` 缩放每个采样（超过 16 位范围时裁剪）写入临时 WAV 再播放；本地语音放大时改为 `SetOutputToWaveFile` 合成后同样放大播放。临时放大文件在播放完成或停止后清理。
  - 在线语音分段播放时为每段按需放大；`speakReply` 中抽取 `volumeOf` 统一读取/限制音量。
  - `speech.configure` 请求改为串行队列，避免快速拖动滑块时多个异步保存请求乱序导致旧值覆盖新值。

### 修复

- **停止朗读时可能残留半个在线合成 MP3**：中止正在预取的下一段 `edge_tts` 时先删除其输出文件，并接住该预取 Promise 的取消拒绝，避免临时音频残留或未处理的 Promise 拒绝。

### 验证

- `orca plugin test .`：9/9 通过（新增 `volumeOf` 范围/默认值测试，面板滑块与 worker 音量保存/裁剪测试更新）；`orca plugin validate .` 与 `orca plugin check .` 通过。
- 实测 `native/AudioGain.exe`：24kHz/22050Hz 16 位 WAV 在 1.5x / 2x 增益下 RMS 精确放大（含轻微峰值裁剪）；MP3（Edge 语音输出）经 Media Foundation 解码后 1x / 1.5x / 2x 增益 RMS 分别为 3335.6 / 5003.5 / 6670.1。
- 重新加载开发插件（3.5.0，批准新指纹）后：在真实 Orca 中分别用本地语音 160%、Edge 在线语音 200%、本地语音 50% 朗读测试文本，均正常开始并回到「朗读完成」，临时 WAV 文件已清理；面板截图确认音量滑块与数值显示正常（显示 160%）。在 200% 放大播放中途停止，状态变为「已停止」，`%TEMP%\orca-read-aloud` 中无残留 MP3/WAV（仅保留辅助进程日志）。

## [3.4.0] - 2026-12-18

### 修复 / 更正

- **Ctrl + 鼠标左键选中朗读此前理解有误（3.3.0 做成了在面板输入框内选中），现已改为在聊天对话框内选中任意文字。**
  - 原生辅助进程 `native/ReplyButtons.cs` 新增选区监听线程：轮询左键与 Ctrl 状态，仅当在聊天区域（对话滚动区）内按下 Ctrl+左键、移动并松开、且 Orca 在前台时，读取 UI Automation 文本选区；确认选区矩形位于聊天区域内后，发送 `SELECT <回复ID|-> <base64文字>` 给 worker。
  - `src/watch.mjs` 处理 `SELECT` 事件并交给 worker 手动朗读；会停止当前朗读。若选区在已完成的回复内，会带上该回复 ID，小喇叭和停止语义保持一致。
  - 移除 3.3.0 面板输入框内的 Ctrl+左键选中朗读逻辑及临时诊断；面板恢复为 components 面板（3.2.0 的界面），不再需要 HTML 面板，恢复面板测试；输入框仍保留「朗读文字」「一键粘贴（覆盖）」「清空」，Ctrl+Enter 保持取消。
  - 面板提示文案更新为：在聊天对话框里按住 Ctrl 用鼠标左键选中任意文字，松开即朗读选中内容。

### 验证

- `orca plugin test .`：8/8 通过；`orca plugin check .` 通过。
- 重新编译 `native/ReplyButtons.exe` 并重载插件后，在实际 Orca 窗口用 Ctrl+左键拖选聊天文字两次：`helper.log` 记录 `select - chars=10` 与 `select - chars=57`；第二次松手后立即查询 worker 状态为 `playing: true`、`正在使用 Edge 在线语音`，朗读完成后回到 `朗读完成`。
- 清理了调试脚本与临时探针文件。

## [3.3.0] - 2026-12-18

### 改动

- **「朗读文字」的快捷方式由 Ctrl+Enter 改为 Ctrl + 鼠标左键选中松开即朗读**：在输入框内按住 Ctrl 拖动左键选中文字，松开后自动朗读选中的部分；未选中文字不会触发，正在朗读时只提示先停止。已移除 Ctrl+Enter 提交。
- 面板由 components（TSX）改为 HTML 面板（`src/panel.html`，`ui: "html"`）：Orca 的 components 面板不暴露鼠标与文本选区事件，无法实现上述交互。界面沿用 Orca 主题变量（`--orca-*`）绘制，原有设置项、按钮、提示、「一键粘贴」覆盖输入框和清空按钮全部保留。
- 移除 `src/panel.tsx`、`src/panel.test.tsx`、`src/panel.check.ts`（components 面板专用）。

### 验证

- `orca plugin validate .`、`orca plugin check .` 通过；`orca plugin test .`：6/6 通过（worker 与剪贴板测试）。
- 在 Chromium 中用模拟 `orca` 网关实测：Ctrl+左键拖选输入框文字松开后发出 `speech.start { source: "text", text: 选中文字 }`；「一键粘贴」两次均覆盖输入框。
- 已重新加载开发插件并截图确认面板外观与状态显示正常。

## [3.2.0] - 2026-12-18

### 新增

- **面板「朗读文字」输入框**：可以输入或粘贴任意文字，点击「朗读文字」（或 Ctrl+Enter）直接用当前音色、语速朗读，不影响自动朗读开关，也不会保存文字。
- 输入框旁的「一键粘贴」按钮：通过 Windows PowerShell `Get-Clipboard` 读取剪贴板（base64 传输避免中文乱码），**每次点击都会覆盖输入框里的现有内容**；剪贴板为空会清空输入框并提示，读取失败会提示手动粘贴。
- 配套「清空」按钮、6000 字上限提示、隐私说明。

### 改进

- 面板去掉未使用的 `Slider` 导入；粘贴/清空后会给出清晰的状态提示。
- 新增 `clipboard.mjs` 及对应单元测试（编码还原、空剪贴板）；worker 新增 `speech.clipboard` 请求，可注入读取实现便于测试。

### 验证

- `orca plugin test .`：8/8 通过（含面板「一键粘贴覆盖输入框并朗读」与 worker 剪贴板读取/失败用例）；`orca plugin check .`：通过。
- 本机实测 `readClipboard()` 可正常启动 PowerShell 并返回剪贴板内容。

## [3.1.0] - 2026-12-16

### 修复

- **点击回复下方的小喇叭没有反应（本次的主问题）。**
  - 根因（诊断日志实测）：
    1. 鼠标按下小喇叭时，浮动按钮自己变成了前台窗口（`foreground=<按钮窗口>`）。WinForms 在鼠标按下时会 `Focus()` 自己，尽管设置了 `WS_EX_NOACTIVATE`。
    2. 绘制循环只认「前台窗口 == Orca 主窗口」，一看前台变成按钮，立刻把**所有**浮动按钮销毁（日志：`down → foreground=<按钮窗口> → dispose`）。
    3. 按钮在鼠标抬起前被销毁，`Click` 事件永远不会触发；即便触发，旧处理器还要求「前台 == Orca」，同样会把点击丢弃。所以表现就是完全没反应。
  - 改动：
    - 浮动按钮拦截 `WM_MOUSEACTIVATE` 返回 `MA_NOACTIVATE`，点击不再抢走 Orca 的前台/键盘焦点；万一仍然抢到，点击后主动把前台还给 Orca。
    - 绘制循环接受「前台窗口属于本进程」这一状态，不再在点击瞬间销毁按钮。
    - 点击按回复 ID 定位，不再依赖鼠标坐标二次校验；点击后立即显示停止方块，由 worker 的 `PLAY`/`STOP` 纠正。
    - 工具提示等本进程窗口遮住按钮时，不再误判为「被别的窗口挡住」。
    - 文字读取失败会重试一次；仍为空时回报 `EMPTY`/`MISS`，面板和状态栏会提示「这条回复没有可朗读的文字」或「没能定位这条回复，请重试」。
    - 点击后 350ms 内的重复点击会被忽略，避免双击导致「读一句又停」。
    - 新增诊断日志：设置 `READALOUD_LOG` 后，助手把启动、前台变化、扫描、创建/销毁按钮、悬停、按下/抬起、点击、朗读结果写入该文件；插件默认写到 `%TEMP%\orca-read-aloud\helper.log`（超过 1MB 自动重建）。

- **停止按钮对面板/快捷键发起的朗读无效。** 旧版 `STOP` 只在回复 ID 匹配时才停止，而 `readLatest` 发起的朗读没有 ID，导致小喇叭一直显示「停止」却停不下来。
- **本地语音缺少中文音色时提示错误。** 旧版把「没有可用的 Windows 中文语音」误报成「没有找到已完成的回复」，并新增退出码 12 区分。

### 改进

- 面板新增「试听音色」按钮：不用等回复，直接试听当前音色和语速。
- 在线合成失败时只清理本次任务产生的临时文件，不再删除整个临时目录；启动时顺带清理 24 小时前的残留音频。

### 验证

- `orca plugin test .`：5/5 通过；`orca plugin check .`：通过。
- 诊断日志已复现旧行为：`down → foreground=<按钮窗口> → dispose`，随后新按钮 `handle` 变化、`Click` 缺失。
- 待验证：修复后点击小喇叭，日志应出现 `click … playing=False` 与 `MANUAL … chars=N`，按钮保持同一个 `handle`，状态栏显示「停止」。

## [3.0.0] - 2026-12-16

基线版本（导入本仓库时的状态）。

- 自动朗读聊天回复，回复完成后触发一次。
- Edge 在线语音（晓晓等 7 种中文音色）与 Windows 本地语音两种提供方，在线失败自动回退本地。
- 回复底部浮动小喇叭、状态栏「朗读」、`Ctrl+Alt+R` 快捷键、右侧「朗读」面板。
- 在线语音通过本机 Python 的 `edge_tts` 合成（v2 令牌），本地语音使用 System.Speech。
