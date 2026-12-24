# 中文朗读 3.6.3

Windows 桌面版 Orca 的朗读插件。支持 Edge 在线语音和 Windows 本地语音。打开右侧「朗读」面板即可使用。
![中文朗读面板](docs/assets/panel-playing.png)

中文朗读是一个面向 Windows Orca 的中文语音插件。它支持 Edge 在线语音和 Windows 本地语音，能自动朗读新回复，也能朗读指定回复、Ctrl 选区和自定义文字。

## 功能

- 自动朗读当前聊天的新回复，并保证同一回复只朗读一次
- Edge 在线语音和 Windows 中文本地语音，支持离线锁定和在线失败回退
- 回复工具栏播放按钮、暂停、继续、切段、快进快退、进度定位和实时音量
- 智能、正文、编程、完整四种文本清理模式
- 音量 0%–200%，支持静音、恢复和试听音色
- Ctrl+鼠标选中聊天文字后直接朗读
- 切换 Orca 项目时暂停当前朗读，切回原项目后从原进度继续

## 开源协议

本项目采用 [MIT License](LICENSE)。

## 项目链接

- GitHub: https://github.com/s486tt-ship-it/orca-read-aloud
- Orca 社区插件目录: 预计提交至 Orca Community Plugins

## 直接使用

- **听聊天回复**　「朗读回复」默认开启。当前聊天出现新回复时，等生成完成后朗读一次。快捷键 Ctrl+Alt+R、状态栏「朗读」和面板「朗读上一条回复」都可以手动播放最近一条。再次按快捷键可停止播放或取消正在获取的请求。
- **指定一条回复**　Orca 在前台且回复的工具栏完整可见时，点击时间旁的小喇叭播放该条，再点一次停止。
- **只读选区**　在聊天区按住 Ctrl，用鼠标左键拖选文字，松开即可切换到选中的片段。可以在「高级设置」单独关闭。面板输入框中的选区不会触发。
- **读自定义内容**　在「朗读文字」中输入，或者点「一键粘贴」覆盖现有文字。点「朗读文字」开始，长文自动分段。点「清空」可清除面板草稿。
- **控制播放**　播放时可以暂停、继续、切换段落、从头播放、前后移动 10 秒，或拖动进度条定位。当前段采用播放器报告的时长，未合成的段落按字数和语速估算，跨段定位和剩余时间会随合成进度校正。
- **音量和音色**　音量 0%–200%，默认 100%。播放时可实时调整、静音、恢复和重置。放大超过 100% 时峰值可能失真。点「试听音色」可测试当前语音。音色与语速更改从后续合成段开始生效。
- **收到其他回复**　「高级设置」中可选跳过、排队朗读或替换当前自动朗读。默认跳过。手动操作优先，停止、切换聊天和关闭自动朗读会清空队列。

## 朗读模式

| 模式 | 处理方式 |
| --- | --- |
| 智能 | 去除常用 Markdown、代码块和网址，保留链接标题与表格内容，拆读常用缩写 |
| 正文 | 进一步略过表格，适合长篇文章 |
| 编程 | 保留代码块内容、原始缩写和网址 |
| 完整 | 按原文分段，保留 Markdown 标记 |

## 依赖与隐私

- 默认使用 Edge 在线语音，朗读内容会分段发送至微软语音服务，包括选区、输入框文字和自动朗读的回复。需要 Python 3 和 edge_tts。网络、合成或播放失败时，插件自动从未完成的位置尝试 Windows 中文语音。
- 选择 Windows 本地语音，或在「高级设置」开启「仅允许离线朗读」，即可在本机合成。需安装 Windows 中文语音，如 Microsoft Huihui。首次读取配置失败时，仅允许离线手动播放，随后自动重试。运行中读取失败则沿用最近的有效设置。
- 用户设置由 Orca 保存。正文、队列与进度只在运行期间使用。在线合成通过标准输入传递文字，分段音频临时存放在系统临时目录，完成或取消后清理。「一键粘贴」调用 Windows PowerShell 的 Get-Clipboard。选中朗读使用 UI Automation。
- 插件以当前 Windows 账户运行 Node.js 与原生辅助进程，可在「设置 → 插件」中禁用。Orca 界面结构变化、回复过快、虚拟列表移除消息等情况可能影响自动检测。可在消息可见时手动重试。

## 检查与排查

在项目根目录用 PowerShell 执行以下命令。原生验收使用固定文字和静音播放，带 --edge 时会发送测试文字到微软。

~~~powershell
./native/build.ps1
orca plugin validate .
orca plugin test .
orca plugin check .
node native/check.mjs
node native/check.mjs --edge
~~~

构建需要 .NET Framework 4.x 的 C# 编译器。若辅助程序正在运行，可用 -OutputDir .orca/build 验证独立构建，待进程释放后再更新 native 中的文件。ReplyButtons.exe --check-protocol 用模拟状态验证扫描消息。ReplyButtons.exe --latest 会输出当前回复的前 40 个字符。

点击小喇叭没反应时，先看 `%TEMP%\orca-read-aloud\helper.log`：

- 没有新的 `click …` 行：鼠标点击没有落到浮动按钮上，先确认 Orca 在前台、这一行完整可见。
- `click … ignored: Orca is not the foreground window`：点击瞬间 Orca 不是前台窗口。
- `click … not in snapshot`：按钮对应的一行已经从当前视野/扫描结果里消失，滚动回该行再点。
- `… empty` 或 `MANUAL … chars=0`：UI Automation 读不到这条回复的文字，可先用 `Ctrl+Alt+R` 或面板里的「试听音色」。
- Ctrl+左键选中朗读没有反应时，看 `helper.log` 中是否有 `select … chars=N` 或 `select empty`：`select empty` 表示松手时聊天区没有读到选中的文字（可能没选中或选区不在聊天区域）；完全没有 `select` 行表示拖动未在聊天区内以 Ctrl+左键开始，或 Orca 当时不在前台。

## 开发

```powershell
orca plugin dev load "D:\Orca Bot\read-aloud"   # 以开发插件覆盖已安装版本，改文件后自动重载
orca plugin test .
orca plugin dev reload
```

版本与改动记录见 [docs/CHANGELOG.md](docs/CHANGELOG.md)；每次修改都要在该文件追加记录并提交到本地 Git。
