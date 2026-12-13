export const localUpdateHelper = `$ErrorActionPreference = 'Stop'
$c = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'config.json') -Raw | ConvertFrom-Json
try { Wait-Process -Id $c.pid -Timeout 60 -ErrorAction Stop } catch { if (Get-Process -Id $c.pid -ErrorAction SilentlyContinue) { exit 1 } }
$backup = Join-Path $c.resources ('backup-' + (Get-Date -Format yyyyMMdd-HHmmss-fff))
New-Item -ItemType Directory -Path $backup | Out-Null
$names = @('app.asar', 'app.asar.unpacked'); $moved = @(); $installed = @()
if (!(Test-Path -LiteralPath (Join-Path $c.stage 'app.asar') -PathType Leaf)) { throw 'Missing staged archive' }
$launchArgs = @($c.args | ForEach-Object { '"' + ([string]$_).Replace('"', '\"') + '"' })
try {
 foreach ($name in $names) { $old = Join-Path $c.resources $name; if (Test-Path -LiteralPath $old) { Move-Item -LiteralPath $old -Destination (Join-Path $backup $name); $moved += $name } }
 foreach ($name in $names) { $src = Join-Path $c.stage $name; if (Test-Path -LiteralPath $src) { $installed += $name; Copy-Item -LiteralPath $src -Destination (Join-Path $c.resources $name) -Recurse } }
} catch {
 foreach ($name in $installed) { $target = Join-Path $c.resources $name; if (Test-Path -LiteralPath $target) { Move-Item -LiteralPath $target -Destination (Join-Path $backup ('failed-' + $name)) } }
 foreach ($name in $moved) { Move-Item -LiteralPath (Join-Path $backup $name) -Destination (Join-Path $c.resources $name) }
 $_ | Out-File -LiteralPath (Join-Path $c.stage 'update-error.txt')
 Start-Process -FilePath $c.exe -ArgumentList $launchArgs -WindowStyle Hidden
 exit 1
}
Start-Process -FilePath $c.exe -ArgumentList $launchArgs -WindowStyle Hidden
`
