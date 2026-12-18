# The installer step of Naqi's updates (T14.1, src/main/update.js): run by Windows PowerShell after Naqi has ended.
# Swaps in the downloaded pieces; every step is undone if a later one fails. Tested by build/test-update-apply.mjs.
# Its settings are in apply.json next to it: naqiPid, app (the app folder), stage (the downloaded pieces), result
# (where to say how it went), version, relaunch (start Naqi again after).
$cfg = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'apply.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$NaqiPid = [int]$cfg.naqiPid; $App = [string]$cfg.app; $Stage = [string]$cfg.stage; $Result = [string]$cfg.result
$Version = [string]$cfg.version; $Relaunch = [bool]$cfg.relaunch
$ErrorActionPreference = 'Stop'
$log = Join-Path (Split-Path $Stage) 'apply.log'
function Log($t) { Add-Content -LiteralPath $log -Value ("{0:HH:mm:ss.fff} {1}" -f (Get-Date), $t) -Encoding UTF8 }
function Say($ok, $text) { (@{ version = $Version; ok = $ok; error = $text } | ConvertTo-Json) | Set-Content -LiteralPath $Result -Encoding UTF8 }
$res = Join-Path $App 'resources'
$undo = New-Object System.Collections.ArrayList
Log "update to $Version, app $App"
try {
  # 1. wait for Naqi and its engine to end (its files cannot be replaced while they run)
  try { Wait-Process -Id $NaqiPid -Timeout 90 -ErrorAction Stop } catch {}
  $until = (Get-Date).AddSeconds(60)
  do {
    $left = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($App + '\', [StringComparison]::OrdinalIgnoreCase) })
    if ($left.Count -eq 0) { break }
    Start-Sleep -Milliseconds 300
  } while ((Get-Date) -lt $until)
  if ($left.Count -gt 0) { throw "Naqi did not close ($($left[0].Name))" }
  Log 'Naqi has ended'
  # 2. the window and the engine: whole folders swapped; the models move from the old engine into the new one
  foreach ($name in @('app', 'engine')) {
    $new = Join-Path $Stage $name
    if (-not (Test-Path -LiteralPath $new)) { continue }
    $cur = Join-Path $res $name; $old = "$cur.old"
    if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Recurse -Force }
    Move-Item -LiteralPath $cur -Destination $old
    [void]$undo.Add(@{ kind = 'dir'; cur = $cur; old = $old; new = $new })
    Move-Item -LiteralPath $new -Destination $cur
    if ($name -eq 'engine') {
      $from = Join-Path $old '_internal\models'; $to = Join-Path $cur '_internal\models'
      if (Test-Path -LiteralPath $from) {
        Move-Item -LiteralPath $from -Destination $to
        [void]$undo.Add(@{ kind = 'move'; from = $to; to = $from })
      }
    }
    Log "$name swapped"
  }
  # 3. Electron's own files, one by one (the old ones kept until the end)
  $shell = Join-Path $Stage 'shell'
  if (Test-Path -LiteralPath $shell) {
    $keep = Join-Path $Stage 'shell.old'
    foreach ($f in Get-ChildItem -LiteralPath $shell -Recurse -File) {
      $rel = $f.FullName.Substring($shell.Length + 1)
      $dst = Join-Path $App $rel
      $parent = Split-Path $dst
      if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
      if (Test-Path -LiteralPath $dst) {
        $bak = Join-Path $keep $rel
        New-Item -ItemType Directory -Path (Split-Path $bak) -Force | Out-Null
        Move-Item -LiteralPath $dst -Destination $bak
        [void]$undo.Add(@{ kind = 'move'; from = $bak; to = $dst; placed = $true })
      } else { [void]$undo.Add(@{ kind = 'new'; at = $dst }) }
      Move-Item -LiteralPath $f.FullName -Destination $dst
    }
    Log 'shell files replaced'
  }
  # 4. which pieces this folder has now, and the version Windows shows in Installed apps
  Copy-Item -LiteralPath (Join-Path $Stage 'pieces.json') -Destination (Join-Path $res 'pieces.json') -Force
  try { Set-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{4C7E2B19-93D5-4E0A-B6F1-2A8D5C3E7F40}_is1' -Name DisplayVersion -Value $Version -ErrorAction Stop } catch {}
  Say $true ''
  Log 'done'
  $ok = $true
} catch {
  $why = $_.Exception.Message
  Log "FAILED: $why; putting everything back"
  for ($i = $undo.Count - 1; $i -ge 0; $i--) {
    $u = $undo[$i]
    try {
      if ($u.kind -eq 'dir') {
        if (Test-Path -LiteralPath $u.cur) { Move-Item -LiteralPath $u.cur -Destination $u.new }
        Move-Item -LiteralPath $u.old -Destination $u.cur
      } elseif ($u.kind -eq 'move') {
        if ($u.placed -and (Test-Path -LiteralPath $u.to)) { Remove-Item -LiteralPath $u.to -Force }
        Move-Item -LiteralPath $u.from -Destination $u.to
      } elseif ($u.kind -eq 'new') { Remove-Item -LiteralPath $u.at -Force -ErrorAction SilentlyContinue }
    } catch { Log "undo step failed: $($_.Exception.Message)" }
  }
  # what was downloaded is dropped: the next check downloads it again, whole
  Remove-Item -LiteralPath $Stage -Recurse -Force -ErrorAction SilentlyContinue
  Say $false $why
  $ok = $false
}
if ($Relaunch) { Start-Process -FilePath (Join-Path $App 'Naqi.exe'); Log 'Naqi started again' }
if ($ok) {
  foreach ($old in @((Join-Path $res 'app.old'), (Join-Path $res 'engine.old'), $Stage)) {
    if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Recurse -Force -ErrorAction SilentlyContinue }
  }
  Log 'old files removed'
}
