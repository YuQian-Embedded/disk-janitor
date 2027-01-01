param(
  [ValidatePattern('^[A-Za-z](,[A-Za-z])*$')][string]$Drives = 'C',
  [ValidateRange(0, 1000000)][double]$MinFreeGiB = 15,
  [ValidateRange(0, 100)][double]$MinFreePercent = 10,
  [switch]$Record,
  [switch]$Notify,
  [switch]$Json,
  [string]$DataDir = (Join-Path $env:LOCALAPPDATA 'disk-janitor/monitor')
)

function Get-SpaceLevel {
  param([double]$FreeBytes, [double]$TotalBytes, [double]$MinGiB, [double]$MinPercent)
  if ($TotalBytes -le 0) { return 'unknown' }
  if (($FreeBytes / 1GB -lt $MinGiB) -or (100 * $FreeBytes / $TotalBytes -lt $MinPercent)) { return 'low' }
  return 'ok'
}

function Get-DiskSpaceStatus {
  param([string]$DriveList, [double]$MinGiB, [double]$MinPercent)
  foreach ($letter in ($DriveList.ToUpperInvariant().Split(',') | Select-Object -Unique)) {
    try {
      $drive = [System.IO.DriveInfo]::new("${letter}:\")
      if (-not $drive.IsReady) { throw 'Volume unavailable' }
      $free = $drive.AvailableFreeSpace
      $total = $drive.TotalSize
      [pscustomobject]@{
        timestamp = [DateTimeOffset]::Now.ToString('o')
        drive = "${letter}:"
        freeBytes = $free
        totalBytes = $total
        freeGiB = [math]::Round($free / 1GB, 2)
        freePercent = [math]::Round(100 * $free / $total, 1)
        level = Get-SpaceLevel $free $total $MinGiB $MinPercent
      }
    } catch {
      [pscustomobject]@{ timestamp = [DateTimeOffset]::Now.ToString('o'); drive = "${letter}:"; level = 'unknown' }
    }
  }
}

function Show-DiskSpaceNotice {
  param([string]$Message)
  try {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    $icon = New-Object System.Windows.Forms.NotifyIcon
    try {
      $icon.Icon = [System.Drawing.SystemIcons]::Warning
      $icon.Visible = $true
      $icon.ShowBalloonTip(5000, 'disk-janitor', $Message, [System.Windows.Forms.ToolTipIcon]::Warning)
      Start-Sleep -Seconds 6
    } finally { $icon.Dispose() }
  } catch { Write-Warning 'Windows notification could not be displayed.' }
}

if ($MyInvocation.InvocationName -ne '.') {
  $results = @(Get-DiskSpaceStatus $Drives $MinFreeGiB $MinFreePercent)
  if ($Record -or $Notify) {
    New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
    $history = Join-Path $DataDir 'history.jsonl'
    if ((Test-Path -LiteralPath $history) -and (Get-Item -LiteralPath $history).Length -gt 5MB) {
      Move-Item -LiteralPath $history -Destination (Join-Path $DataDir 'history.previous.jsonl') -Force
    }
    foreach ($result in $results) {
      $result | ConvertTo-Json -Compress | Add-Content -LiteralPath $history -Encoding UTF8
    }
  }
  if ($Notify) {
    $statePath = Join-Path $DataDir 'levels.json'
    $previous = @{}
    if (Test-Path -LiteralPath $statePath) {
      try {
        $saved = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
        foreach ($property in $saved.PSObject.Properties) { $previous[$property.Name] = $property.Value }
      } catch { $previous = @{} }
    }
    $alerts = @()
    foreach ($result in $results) {
      if ($result.level -eq 'low' -and $previous[$result.drive] -ne 'low') {
        $alerts += "$($result.drive) $($result.freeGiB) GiB free"
      }
      $previous[$result.drive] = $result.level
    }
    $previous | ConvertTo-Json | Set-Content -LiteralPath $statePath -Encoding UTF8
    if ($alerts.Count -gt 0) { Show-DiskSpaceNotice ($alerts -join '; ') }
  }
  if ($Json) { ConvertTo-Json -InputObject $results -Depth 4 }
  else { $results | Format-Table drive, freeGiB, freePercent, level -AutoSize }
}
