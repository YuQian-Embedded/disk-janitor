param([switch]$OpenWindowsCleanup)
$ErrorActionPreference = 'Stop'
if (-not $OpenWindowsCleanup) {
  Write-Output '请先在 Windows 设置的 系统 > 存储 > 临时文件 中检查清理项目。'
  Write-Output '如需打开 Windows 磁盘清理界面，使用 -OpenWindowsCleanup。'
  exit 0
}
Start-Process -FilePath 'cleanmgr.exe' -ArgumentList '/d','C:'
