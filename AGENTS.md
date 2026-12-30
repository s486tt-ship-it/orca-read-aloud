# 中文朗读插件

开工先读本文件、docs/大纲.md、docs/记录.md 和 docs/CHANGELOG.md。项目使用 Windows PowerShell，源码使用 UTF-8。保留旧设置和快捷键，日志不得写入朗读正文。更新原生协议时同时更新两端、重建两个本地 EXE 并回归测试。Orca 社区目录要求发布标签仅包含源码和允许的图片资源，两个 EXE 由插件在 Windows 本机编译。

在项目根目录运行以下命令。

- 手动编译原生工具用 native/build.ps1 -OutputDir .orca/build。运行时编译和手动构建共用 native/targets.json。
- 发布前用 git ls-files --stage 检查暂存的文件类型，在干净副本运行静音验收，确认从源码生成并复用两个助手。
- 类型检查用 npm.cmd exec --package typescript@5.9.3 -- tsc --noEmit。
- 依次运行 orca plugin validate .、orca plugin test . 和 orca plugin check .。
- 原生静音验收用 node native/check.mjs。加 --edge 会将固定样例发往微软，验证在线合成。
- 回收验收用 node native/check-storage.mjs。仅在项目 .orca 下生成隔离样例，使用 Python 3、本地合成替身和 Windows 静音播放器。需要时仅为测试进程设置 READALOUD_PYTHON 指向 python.exe。禁止使用已有音频或用户缓存作为样例。
- 聊天框选验收用 node native/check-chat.mjs。它在屏幕外创建 WebView2 样例对话，只检查样例的 UI Automation 范围和高亮窗口。测试依赖默认从 PowerToys 目录读取，也可用 READALOUD_WEBVIEW2 指向含 Microsoft.Web.WebView2.Core.dll 和 x64 WebView2Loader.dll 的目录。
- 用 orca plugin shot . --scenario playing --width 320 --theme dark 检查独立面板。只用样例数据，桌面截图需用户同意。

跟随状态按一次朗读管理，换句、暂停继续、临时清框和助手重连不能恢复自动滚动。所有原生定位写操作都要经过 FollowSession.TryScroll，保留可见文字的高亮。回归时分别核对输入范围、视口位置、音频进度及显式返回后的下一段。屏幕外样例模拟输入，不能作为真实 Orca 前台操作的证明。

修改运行中的开发版前用 `(orca plugin dev request . speech.get --json | ConvertFrom-Json).result.result | Select-Object playing,fetching,queued,suspended` 检查前后台是否空闲，避免热重载打断朗读或输出正文。默认缓存检查失败时保留原缓存，仅在测试进程给 LOCALAPPDATA 指定项目 .orca 下的独立空目录复验，分别记录两次结果。

本机体验按用户约定执行。朗读插件验收可用后，确认没有播放、取文、排队或后台挂起任务，再直接提供与本地 Git 清单版本一致的本机体验。若运行的是独立副本，将上面命令的 `.` 换成运行副本的绝对路径，查询失败不能视为空闲。切换前核对已验收提交的文件、权限和快捷键，保留用户设置、声音偏好和可回退的旧副本。切换后复核来源、运行状态、版本、配置和权限。启动失败时恢复旧版。GitHub 推送、打标签和发布均须等用户体验后另行明确要求。

开工同时查看 PROGRESS.md，若有 HANDOFF.md 也要先读。记录实际验收范围。修改后更新 PROGRESS.md、大纲、记录、CHANGELOG 并检查 git diff --check。仅在获授权且验证通过后本地提交。

2026-12-30 选框修复本次收尾按用户要求执行。在岗子 AI 本人实际请求超过 50 次后收拢、交接并退出。停止派发和自动接班，等用户新任务。
