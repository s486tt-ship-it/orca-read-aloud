param([string]$OutputDir = $PSScriptRoot)
$ErrorActionPreference = 'Stop'
[IO.Directory]::CreateDirectory($OutputDir) | Out-Null
$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$targets = Get-Content -LiteralPath "$PSScriptRoot\targets.json" -Raw -Encoding UTF8 | ConvertFrom-Json
foreach ($target in $targets.PSObject.Properties) {
    $output = Join-Path $OutputDir ($target.Name + '.exe')
    $references = @($target.Value.references | ForEach-Object { '/reference:' + (Join-Path $framework $_) })
    $sources = @($target.Value.sources | ForEach-Object { Join-Path $PSScriptRoot $_ })
    & "$framework\csc.exe" /nologo /optimize+ /codepage:65001 /target:exe /platform:anycpu "/out:$output" @references @sources
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
