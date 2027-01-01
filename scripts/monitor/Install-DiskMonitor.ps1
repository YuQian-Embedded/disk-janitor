param(
  [ValidatePattern('^[A-Za-z](,[A-Za-z])*$')][string]$Drives = 'C',
  [ValidateRange(0, 1000000)][double]$MinFreeGiB = 15,
  [ValidateRange(0, 100)][double]$MinFreePercent = 10,
  [ValidateRange(5, 1440)][int]$IntervalMinutes = 30,
  [switch]$Uninstall
)
$ErrorActionPreference = 'Stop'
$taskName = 'disk-janitor-space-monitor'
if ($Uninstall) {
  $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  if ($task) { Unregister-ScheduledTask -TaskName $taskName -Confirm:$false }
  Write-Output 'Monitor task removed. History files are retained.'
  return
}
if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
  throw 'Monitor task already exists. Uninstall it before changing settings.'
}
$script = Join-Path $PSScriptRoot 'Watch-DiskSpace.ps1'
if (-not (Test-Path -LiteralPath $script)) { throw 'Monitor script not found.' }
$arguments = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $script + '" -Drives ' + $Drives + ' -MinFreeGiB ' + $MinFreeGiB.ToString([Globalization.CultureInfo]::InvariantCulture) + ' -MinFreePercent ' + $MinFreePercent.ToString([Globalization.CultureInfo]::InvariantCulture) + ' -Record -Notify'
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arguments
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes $IntervalMinutes) -RepetitionDuration (New-TimeSpan -Days 3650)
$principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings | Out-Null
Write-Output "Installed $taskName. Notifications appear while this user is signed in."
