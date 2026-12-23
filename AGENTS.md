# 中文朗读插件

开工先读本文件、docs/大纲.md、docs/记录.md 和 docs/CHANGELOG.md。项目使用 Windows PowerShell，源码使用 UTF-8。保留旧设置和快捷键，日志不得写入朗读正文。更新原生协议时同时更新两端、随附 EXE 和回归测试。

在项目根目录运行以下命令。

- 编译原生工具用 native/build.ps1。文件被占用时用独立输出目录参数 -OutputDir .orca/build。
- 类型检查用 npm.cmd exec --package typescript@5.9.3 -- tsc --noEmit。
- 依次运行 orca plugin validate .、orca plugin test . 和 orca plugin check .。
- 原生静音验收用 node native/check.mjs。加 --edge 会将固定样例发往微软，验证在线合成。
- 用 orca plugin shot . --scenario playing --width 320 --theme dark 检查独立面板。只用样例数据，桌面截图需用户同意。

记录实际验收范围。修改后更新三份文档并检查 git diff --check。仅在获授权且验证通过后本地提交。
