param([string]$OutputDir = $PSScriptRoot)
$ErrorActionPreference = 'Stop'
[IO.Directory]::CreateDirectory($OutputDir) | Out-Null
$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
& "$framework\csc.exe" /nologo /optimize+ /codepage:65001 /target:exe /platform:anycpu "/out:$OutputDir\ReplyButtons.exe" "/reference:$framework\WPF\UIAutomationClient.dll" "/reference:$framework\WPF\UIAutomationTypes.dll" "/reference:$framework\WPF\WindowsBase.dll" /reference:System.Windows.Forms.dll /reference:System.Drawing.dll "$PSScriptRoot\ReplyButtons.cs"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& "$framework\csc.exe" /nologo /optimize+ /codepage:65001 /target:exe /platform:anycpu "/out:$OutputDir\AudioGain.exe" "/reference:$framework\WPF\System.Speech.dll" "$PSScriptRoot\AudioGain.cs" "$PSScriptRoot\Player.cs"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
