# Orca 朗读插件 · Read Aloud for Windows

一边看代码，一边听 Orca 讲解。AI 写完回复，插件就会自动朗读，默认跳过代码块，在聊天里框出正在读的句子。只想听几句？按住 **Ctrl** 拖选文字，松开鼠标就能听。切换项目时朗读会暂停，回来后可以接着听。

可选 **Edge 在线语音**或 **Windows 离线语音**。按 **Ctrl + Alt + R** 朗读上一条回复或停止，按 **Ctrl + Alt + P** 暂停或继续。

**Read Aloud** reads AI replies in Orca for Windows. Follow the current sentence in the chat, hold **Ctrl** and drag to hear a selection, or resume playback when you return to a workspace. Choose Edge TTS or offline Windows voices.

[插件中心安装](#从-orca-插件中心安装) · [手动安装](#手动安装) · [本次更新](#本次更新) · [English quick start](#english-quick-start) · [Orca 社区目录](https://onorca.dev/plugins/s486tt-ship-it/orca-read-aloud/) · [最新正式版](https://github.com/s486tt-ship-it/orca-read-aloud/releases/latest) · [反馈问题](https://github.com/s486tt-ship-it/orca-read-aloud/issues)

<p align="center">
  <img src="docs/assets/cover.webp" width="560" alt="Orca Read Aloud 朗读插件，按 Ctrl+Alt+R 朗读上一条回复或停止播放">
</p>

## 本次更新

[3.12.0](https://github.com/s486tt-ship-it/orca-read-aloud/releases/tag/v3.12.0) 支持按会话记录已读、按顺序补读待播回复，并改善了长回复中当前句选框的稳定性。

**每个会话分别记住哪些回复已经听完。** 例如，排队的三条回复中，第一条已读完，第二条读到一半时退出 Orca。重新打开同一聊天后，插件会跳过第一条，从头朗读能匹配到的第二条，再读第三条。想回听某一条，点它旁边的小喇叭即可。

**长回复中的选框更稳定。** 连续朗读同一句时，插件会复用已核对的起点，减少反复从头查找造成的闪烁。手动滚动可以边听边看别处，点「回到朗读位置」即可恢复跟随。

**想连续听新回复？** 打开「高级设置 → 播放时收到新回复」，选择「排队朗读」。默认仍会跳过播放期间另批到达的回复。手动停止会取消本批自动朗读。

**更新提示**　升级前请先听完需要保留进度的内容。此版本不增加权限，保留原有设置和快捷键。首次启动时会在 Windows 本机编译两个助手。详细改动见[变更记录](docs/CHANGELOG.md)。

### 树形图、星级与长文跳读

**遇到树形图也能接着听。** 智能模式跳过独立的框线、转角和箭头，按行读出左右两列，继续读图后的文字。中文语音把 ⭐ 读作「一颗星」，⭐⭐ 读作「两颗星」。连续的实星合并计数，混排的 ☆ 不算实星。聊天原文和输入框保持原样。

**长文可以直接跳到想听的位置。** 按 **Ctrl + Alt + P** 暂停，点播放器的 **…**，输入关键词后按回车。用「上一处」「下一处」选好位置，点「跳到这里」。也可以直接输入段号后按回车。暂停时跳转仍保持暂停，再按一次快捷键继续。

## 安装

需要 **64 位 Windows**、Orca 桌面版 1.4.248 或更新版本、Git 和 .NET Framework 4.x。首次启动时，插件用系统的 C# 编译器在本机生成两个辅助程序，之后会复用它们。

**默认开启自动朗读和 Edge 在线语音。** 在线合成会把要朗读的文字分段发送给微软。需要全程在本机处理时，请在打开新对话前，先到右侧「朗读」面板开启「仅允许离线朗读」。

### 从 Orca 插件中心安装

1. 打开 Orca 的 **设置 → 插件**，确认「插件系统」已开启，切到「全部」。
2. 在「搜索插件」中粘贴完整插件 ID **`s486tt-ship-it.read-aloud`**。如果搜不到，点「刷新目录」，也可以搜索「朗读」。
3. 打开「朗读」，核对发布者为 `s486tt-ship-it`，点击「安装」。阅读权限提示，确认后点「安装并启用」。

已经从插件中心安装过的用户，可以在「设置 → 插件 → 更新」中找到「朗读」并点击「更新」。

### 手动安装

**从 GitHub 安装**

1. 打开 **设置 → 插件 → 添加插件 → 从 Git URL…**。
2. 在「仓库 URL」中粘贴 `https://github.com/s486tt-ship-it/orca-read-aloud`。Orca 会选取最新版本标签。要指定 3.12.0，可使用下方 PowerShell 命令。
3. 核对版本和发布者，点「继续」，按提示确认权限并启用插件。

**从 ZIP 压缩包安装**

1. 下载 [3.12.0 源码 ZIP](https://github.com/s486tt-ship-it/orca-read-aloud/archive/refs/tags/v3.12.0.zip) 并解压。
2. 打开 **设置 → 插件 → 添加插件 → 从文件夹…**，选择直接包含 `orca-plugin.json` 的文件夹，通常是 `orca-read-aloud-3.12.0`。
3. 确认文件夹路径和权限，按提示安装并启用。以后升级时，下载新版本并用新解压的文件夹重复以上步骤。

**使用 PowerShell 安装**

在 PowerShell 里运行以下命令，Orca 会从 GitHub 获取最新版本标签。

~~~powershell
orca plugin install s486tt-ship-it/orca-read-aloud
~~~

如需固定到 3.12.0，改用 `orca plugin install s486tt-ship-it/orca-read-aloud --ref v3.12.0`。

如果 Orca 返回 `approval_required`，核对发布者 `s486tt-ship-it` 和权限，同意后执行它给出的带 `--approve` 的完整命令。通过 GitHub 安装后，可运行 `orca plugin update s486tt-ship-it.read-aloud` 更新。

### 安装后试听

打开右侧「朗读」面板，按下表准备语音。展开「语音设置」，选好「朗读语言」、音色和语速，点「试听音色」。听到样例后，在已有回复的聊天里按 **Ctrl + Alt + R** 朗读上一条回复，再按一次停止。

| 语音 | 需要准备 | 适合的场景 |
| --- | --- | --- |
| Edge 在线语音 | Python 3 和 `python -m pip install edge-tts` | 想用晓晓、云希等自然音色，或经常切换语种 |
| Windows 离线文字转语音 | 安装对应的 Windows 语音，打开「仅允许离线朗读」 | 离线工作或希望文字只在本机合成。仅用本地语音时可跳过 Python |

从 3.6.3 升级时，Orca 会请求新增的工作区读取权限，用来识别项目切换并恢复进度。原有设置和快捷键可继续使用。

## 怎么听最方便

| 想听的内容 | 操作 |
| --- | --- |
| 自动朗读新回复 | 打开「朗读回复」。插件等回复生成完成再读，同一批识别出的多条回复按顺序播放。首次打开已有聊天时略过历史消息 |
| 上一条回复 | 按 **Ctrl + Alt + R**，或点状态栏「朗读」。再次按下会停止播放或取消获取 |
| 暂停或继续 | 按 **Ctrl + Alt + P**，或在命令面板中选择「暂停 / 继续朗读」。空闲时不会启动朗读 |
| 某一条旧回复 | 保持 Orca 在前台，滚动到这条回复，点击时间旁的小喇叭。再点一次停止 |
| 选中的几句话 | 按住 **Ctrl**，在聊天区用鼠标左键拖选，松开即读。可在「高级设置」独立关闭 |
| 当前朗读位置 | 「朗读追踪」默认开启，在原对话中用透明底的边框标出当前句，必要时自动滚动。在「高级设置」调整「框选颜色」和「选框填充」 |
| 剪贴板里的长文 | 在播放器下方的「自定义文字」里直接输入，或点「一键粘贴」，再点「朗读文字」。粘贴会覆盖输入框里的草稿 |

### 只听解释，还是连代码一起读？

展开「高级设置 → 朗读模式」。例如一条回复里有排查思路、三段命令和一张结果表。选「智能」可以听思路和表格，选「正文」只听思路。需要逐行核对命令时，切到「编程」再选中那几行。

| 朗读模式 | 如何处理 Markdown 和代码 |
| --- | --- |
| 智能（默认） | 跳过代码块，简化标记和网址，保留链接标题和表格内容，拆读 API、SQL 等缩写 |
| 正文 | 进一步略过表格，适合读文章和长报告 |
| 编程 | 保留代码、运算符、换行、缩写和网址 |
| 完整 | 按原文分段，包括 Markdown 标记 |

### 逐条朗读记录

- **第一次打开已有聊天**　插件会略过已有消息。此后，即使两条新回复文字相同，也会分别记录。只有完整播放过的版本才算已读。
- **希望一条接一条听**　在「高级设置 → 播放时收到新回复」选择「排队朗读」。默认的「跳过」会略过播放期间另批到达的回复，之后可点小喇叭手动朗读。
- **停止与重读**　暂停、失败、Ctrl 选读和向前跳过部分文字都不会记成整条已读。主动停止会取消这批自动朗读，重建列表不会立刻抢回。排队模式下手动重读另一条，之后仍可依次补读被打断和待播的回复。

### 切换项目、跳段和排队

- **关键词与段号**　查找在每个朗读段内独立匹配，不跨段。按实际朗读的文字搜索，例如查找「两颗星」。跳到段内命中时，前半段用时按长度估算。
- **原文位置**　不同项目的 Ctrl 选读各自保留选区。点「回到朗读位置」会先显示「定位中…」。成功后恢复跟随，无法确认原文时显示「找不到原文」。暂停时定位不会自动播放。

- **跨工作区续播**　切走时自动暂停，切回时恢复。手动暂停过的内容要点「继续」。切回时若聊天视图已重建，插件会核对原回复并恢复选框。之前手动滚动过，仍需点「回到朗读位置」才会恢复跟随。各工作区的进度和队列保存在本次运行的内存中。若已在另一工作区播放，切回时会重新加载当前段并按原进度定位，在线语音可能再次请求该段。
- **长文定位**　展开当前段查看文字，直接拖动进度条定位。点「停止」旁的 **…** 可前后跳 10 秒、切换段落或从头播放。剩余时间会随各段合成进度校正。
- **播放时收到新回复**　默认跳过，可在「高级设置」改成「排队朗读」或「替换自动朗读」。有待播内容时，点「下一条回复」跳过整条。手动播放优先。同一工作区换聊天会清空原队列。
- **停止**　快捷键和「停止」只作用于当前工作区。有后台任务时，点「全部停止」可同时清除其他工作区的进度和队列。

### 中文朗读、粤语和其他语言

提供 **29 个朗读语言及地区选项、63 个 Edge 音色、11 种面板语言**。例如可以用简体中文界面听英语技术文档，也可以把「朗读语言」设为「粤语（香港）」试听粤语。朗读语言控制原文的发音，翻译需另行完成。

- 「语音设置 → 朗读语言」和「高级设置 → 界面语言」默认都跟随 Orca，可分别指定。自动匹配依次尝试相同地区、相同语种和英语。
- Edge 音色按语言和地区分别记忆。切换语言或音色会保留段内进度和暂停状态。面板显示当前生效的音色，Orca 设置页显示上次手动选择。
- 音量可在 0%–300% 间实时调整，默认 100%，支持静音和恢复。放大时峰值可能失真。语速更改从后续合成段开始生效。

## 常见问题

**如何确认正在离线朗读？**

开启「仅允许离线朗读」后，面板会显示「仅在本机合成语音」，限制对所有工作区生效。若保存失败，本次运行仍保持离线，点击「重试保存」即可。首次读取配置失败时，插件只允许手动离线播放并自动重试读取。

**为什么提示缺少 Windows 语音？**

Windows 本地合成使用 System.Speech。请安装它能识别的对应语音，并检查「朗读语言」。中文需匹配具体地区，其他语言可使用同语种的其他地区语音。Edge 在线合成或播放失败时，也会从未完成的位置尝试本地语音。

**读到一半中断，怎么接着听？**

播放器故障会从当前段最近的位置自动重试两次。仍然中断或缺少对应的 Windows 语音时，插件会保留本次进度和待播顺序。等语音服务恢复，或调整朗读语言和音色后，在「朗读」面板点 **继续**。换声时按最近记录的段内比例定位。按 **Ctrl + Alt + R** 或点「停止」会结束本次朗读并清除断点和队列。

**遇到图片或临时切到 Windows 语音时怎么办？**

聊天中的图片会自动跳过，直接接着读后面的文字。如果 Edge 暂时不可用，播放器会改用 Windows。网络恢复后，在播放器里点 **重试在线语音**，从当前段的原进度切回 Edge。原先暂停的朗读会保持暂停，点 **继续** 即可播放。开启「仅允许离线朗读」或主动选择 Windows 时不会显示重试按钮。

**小喇叭或划词朗读没有反应怎么办？**

先点「试听音色」确认语音可用。再把 Orca 切到前台，让目标回复和工具栏滚动到可见区域。选区朗读需从聊天区内开始拖选。Orca 的界面结构、虚拟列表和很快结束的回复都可能影响自动检测，可用快捷键重试。

**如何修改对话中的框选？**

在「朗读」面板开启「朗读追踪」，展开「高级设置」，就能在「框选颜色」下方找到「选框填充」。默认关闭，只显示边框。开启后，框内会显示与边框同色的半透明底色。播放或暂停时都能切换，重新打开插件会保留选择。

Orca 的插件设置中也能调整这几项。边框支持蓝、绿、黄、橙、紫、红六种颜色。关掉追踪会清除框并停止自动滚动，保留语音播放和 Ctrl 选读。

追踪适用于前台聊天中的回复和 Ctrl 选区。缺少句子时间点时会框出当前朗读段。暂停时保留当前位置，停止后清除。切到其他窗口或 Orca 暂时未载入目标文字时会隐藏框。自定义文字和试听音色没有对应的聊天原文。

手动向上或向下滚动聊天后，可以边听边看别处。换句、换段或暂停后继续时，聊天都会停在你浏览的位置。点播放控制下方的 **回到朗读位置**，就能跳回此刻朗读的句子并恢复自动跟随。暂停时也能返回，播放进度保持不变。再次滚动可继续自由浏览。开始新的朗读时，仍按「朗读追踪」设置跟随。

<details>
<summary>查看本机诊断信息</summary>

打开 `%TEMP%\orca-read-aloud\helper.log` 查看按钮和选区事件。日志记录事件、控件标识与字符数，朗读正文通过进程管道传递。

- 缺少 `click` 表示按钮未收到点击。`ignored: Orca is not the foreground window` 表示点击时 Orca 在后台。
- `not in snapshot` 表示该回复已离开当前扫描范围，滚动到该行重试。
- `empty` 或 `chars=0` 表示 Windows UI Automation 未读到文字。检查 `select` 事件可确认是否识别到选区。
- 如果助手启动失败，请检查 `%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe` 和当前账户对 `%LOCALAPPDATA%\OrcaReadAloud\native-v2` 的写入权限。

</details>

## 权限与隐私

插件以可信 Worker 运行，Node.js 和本地辅助程序使用当前 Windows 账户的权限。工作区事件用于区分各项目的播放位置，插件专属存储和设置用于保存偏好。可在「设置 → 插件」中停用。

逐条朗读记录保存在插件专属存储中，最多保留最近 16 个会话，每个会话最多 48 条回复。每条仅保存标识摘要、版本摘要和朗读状态。插件根据工作区、提问与回复的工具栏时间和同秒顺序匹配。同秒同文且重建后只剩部分行、聊天分支尚无可区分的末行、时间格式变化或列表缺失时可能漏读或重复。此时可以手动点小喇叭。

聊天回复和选区通过 Windows UI Automation 读取。「一键粘贴」在点击时调用 PowerShell 的 `Get-Clipboard`。Edge 在线模式会向微软发送朗读内容，包括选区和自定义文字。关键词查找只在内存中进行。

新生成的分段音频位于 `%LOCALAPPDATA%\OrcaReadAloud\audio-v1`。音频不再使用后会在后台清理，暂停中仍需要的音频会保留。插件在启动时及持续运行每 24 小时检查一次，回收异常退出后遗留超过 24 小时的自有音频，以及超过 30 天未用的旧助手构建。当前构建和最近两份回退构建会保留。旧格式缓存不自动清理。

## English quick start

**New in [3.12.0](https://github.com/s486tt-ship-it/orca-read-aloud/releases/tag/v3.12.0):** Read Aloud remembers completed replies per conversation and reduces highlight flicker in long replies. After a restart, it reads matching pending replies in order, starting each one from the beginning. Switching workspaces without restarting keeps your playback position. To hear replies that arrive while another batch is playing, turn on queuing in **Advanced**. The default is to skip them.

The local reading history stores only identifiers and version hashes with playback status, not reply text. It covers up to 16 conversations and 48 replies per conversation. If the chat view lacks enough context to identify a reply, you can replay it with the speaker button.

Read Aloud is an Orca plugin for 64-bit Windows. It reads completed AI responses, selected chat text and pasted articles. The default mode skips fenced code blocks. Choose **Code** to keep code and URLs.

Use Orca 1.4.248 or later with Git and .NET Framework 4.x. On first launch, the plugin builds two helpers locally from C# source.

- **Plugin center** — Open **Settings → Plugins → All**, search for `s486tt-ship-it.read-aloud` and select **朗读** by `s486tt-ship-it`. Click **Install**, review the permissions and select **Install and enable**.
- **Manual install** — Run `orca plugin install s486tt-ship-it/orca-read-aloud` in PowerShell and follow Orca’s approval prompt. Append `--ref v3.12.0` to pin that version or extract the [3.12.0 source ZIP](https://github.com/s486tt-ship-it/orca-read-aloud/archive/refs/tags/v3.12.0.zip). In **Settings → Plugins → Add plugin → From folder…**, select the folder containing `orca-plugin.json` and approve the installation.

After installation, check your voice settings and try playback.

1. Open **朗读** in the sidebar. **Auto-read replies** and **Edge TTS** are on by default. Edge sends the text to Microsoft and requires Python 3 with `edge-tts`. For local synthesis, install a matching Windows voice and turn on **Offline only** before starting a chat.
2. Expand **Voice settings** to pick a **Reading language** and click **Preview voice**. Press **Ctrl + Alt + R** to read the last reply or stop. Hold **Ctrl** and drag across chat text to read just the selection.
3. **Follow reading** outlines the spoken sentence in the original chat and scrolls to it when needed. It is on by default. Expand **Advanced** to pick a **Highlight color** or turn on **Fill highlight** for a translucent background. You can change either setting while playing or paused.
   Scroll up or down to browse while listening. Following stays paused across sentences, paragraphs and playback pauses until you click **Back to reading position**. This returns to the current sentence without changing audio progress. Each new reading uses your tracking setting.
4. **Custom text** stays visible below the player. Type into the box or click **Paste**, then click **Read text**. Pasting replaces your draft.
5. Press **Ctrl + Alt + P** to pause or resume. Open **…** to search within the current reading or jump to a segment number. Jumping while paused keeps playback paused.

The panel and voice can use different languages. Pick from 63 Edge voices across 29 locales, including Mandarin, Cantonese, English and Japanese. Switching workspaces pauses playback. Returning resumes it unless you paused manually. If the chat view was rebuilt, the plugin checks the original reply before restoring the outline. If you scrolled away, select **Back to reading position** to resume following.

Read Aloud skips embedded chat images. If Edge falls back to Windows, choose **Retry online voice** to switch back at the current position. If playback was paused, press **Resume** when ready. The button stays hidden when you choose Windows or enable **Offline only**.

## 开发与验证

在仓库根目录用 PowerShell 运行。静音验收使用固定样例。可选的 `node native/check.mjs --edge` 会将中英文测试样例发送给微软。

~~~powershell
orca plugin types .
npm.cmd exec --package typescript@5.9.3 -- tsc --noEmit
orca plugin validate .
orca plugin test .
orca plugin check .
node native/check.mjs
node native/check-storage.mjs
~~~

回收验收使用独立测试目录、Python 3、本地合成替身和 Windows 静音播放器。如有需要，给测试进程设置 `READALOUD_PYTHON` 指向 python.exe。

手动构建可用 `./native/build.ps1 -OutputDir .orca/build`。运行时编译和手动构建共用 `native/targets.json`。运行时按源码和编译参数缓存到 `%LOCALAPPDATA%\OrcaReadAloud\native-v2`，发布标签仅包含源码、文档及图片。

开发时可运行 `node native/check-chat.mjs`，在屏幕外的 WebView2 样例对话中验证原文框选、滚动和窗口位置。此项测试使用 PowerToys 目录中的 WebView2 组件，或通过 `READALOUD_WEBVIEW2` 指定含 .NET Framework 版 `Microsoft.Web.WebView2.Core.dll` 和 x64 `WebView2Loader.dll` 的目录。使用插件无需安装 PowerToys。

本地 Git 开发目录可用 `orca plugin dev load .` 加载，改动后可用 `orca plugin dev reload .` 重载。Orca 1.4.322 从清单读取固定的设置页文案，随附清单使用简体中文。开发版的「高级设置 → 插件设置页跟随 Orca 语言」默认关闭。开启后，插件等所有工作区朗读结束再更新本地 `orca-plugin.json` 并重载。关闭后保留上次生成的清单语言。

[变更记录](docs/CHANGELOG.md) · [MIT License](LICENSE)
