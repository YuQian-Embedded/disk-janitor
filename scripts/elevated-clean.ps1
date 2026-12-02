# elevated-clean.ps1 — 深度管理员清理工具
# 功能：WU 缓存 / Windows Temp / WER 队列 / OfficeAI 僵尸服务 / .NET 历史旧补丁 / EdgeCore旧备份 / 回收站
# 支持参数：直接运行会弹 UAC 提权；日志写入 state\elevated-clean.log

$stateDir = Join-Path (Split-Path -Parent $PSScriptRoot) "state"
if (-not (Test-Path $stateDir)) { New-Item -ItemType Directory -Path $stateDir -Force | Out-Null }
$log = Join-Path $stateDir "elevated-clean.log"

function Log($m) {
  $line = "[{0}] {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $m
  $line | Tee-Object -FilePath $log -Append
}

if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Start-Process powershell.exe -Verb RunAs -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "`"$PSCommandPath`"", "-elevated")
  exit 0
}

Log "=========================================================="
Log ">>> 开始以管理员权限执行系统深度清理"
Log "=========================================================="
$free0 = (Get-PSDrive C).Free

# 1. 停止并清除海鹦 OfficeAI 僵尸服务
Log "== 检查并清除残留流氓服务 (OfficeAIService) =="
Stop-Service -Name "OfficeAIService" -Force -ErrorAction SilentlyContinue
sc.exe delete "OfficeAIService" | Out-Null
if (Test-Path "C:\Program Files (x86)\HaiYingSoft") {
  Remove-Item -LiteralPath "C:\Program Files (x86)\HaiYingSoft" -Recurse -Force -ErrorAction SilentlyContinue
  Log "已彻底移除 C:\Program Files (x86)\HaiYingSoft"
}

# 2. 清理 D 盘根目录残留构建脚本
if (Test-Path "D:\install_tools.bat") {
  Remove-Item -LiteralPath "D:\install_tools.bat" -Force -ErrorAction SilentlyContinue
  Log "已清理 D:\install_tools.bat"
}

# 3. Windows 更新下载缓存（停止 wuauserv/bits 服务）
Log "== 停止 wuauserv / bits 服务 =="
Stop-Service wuauserv -Force -ErrorAction SilentlyContinue
Stop-Service bits -Force -ErrorAction SilentlyContinue
$wu = "C:\Windows\SoftwareDistribution\Download"
if (Test-Path $wu) {
  $sz = (Get-ChildItem $wu -Recurse -File -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum
  Log ("== 清空 Windows Update 缓存: {0} ({1:N1} MB) ==" -f $wu, ($sz/1MB))
  Get-ChildItem $wu -Force -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
}
Start-Service bits -ErrorAction SilentlyContinue
Start-Service wuauserv -ErrorAction SilentlyContinue
Log "== wuauserv / bits 服务已重启 =="

# 4. Windows Temp（清空内容，保留根目录）
$wt = "C:\Windows\Temp"
if (Test-Path $wt) {
  $sz2 = (Get-ChildItem $wt -Recurse -File -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum
  Log ("== 清空 Windows Temp: {0} ({1:N1} MB) ==" -f $wt, ($sz2/1MB))
  Get-ChildItem $wt -Force -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
}

# 5. WER 错误报告队列
foreach ($d in @("C:\ProgramData\Microsoft\Windows\WER\ReportQueue", "C:\ProgramData\Microsoft\Windows\WER\ReportArchive")) {
  if (Test-Path $d) {
    $s = (Get-ChildItem $d -Recurse -File -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum
    Log ("== 清空 WER 目录: {0} ({1:N1} MB) ==" -f $d, ($s/1MB))
    Get-ChildItem $d -Force -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
  }
}

# 6. .NET 共享运行时历史旧补丁物理目录清除
Log "== 清理 .NET 共享库历史旧补丁目录 =="
$oldVers = @("5.0.17", "8.0.26", "8.0.30", "9.0.14", "9.0.15", "9.0.19", "10.0.11")
$roots = @("C:\Program Files\dotnet\shared", "C:\Program Files (x86)\dotnet\shared")
$dotnetFreed = 0

foreach ($root in $roots) {
  if (Test-Path $root) {
    Get-ChildItem $root -Directory | ForEach-Object {
      $appDir = $_.FullName
      foreach ($v in $oldVers) {
        $target = Join-Path $appDir $v
        if (Test-Path $target) {
          $sz = (Get-ChildItem $target -Recurse -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
          if ($sz) { $dotnetFreed += $sz }
          Remove-Item -LiteralPath $target -Recurse -Force -ErrorAction SilentlyContinue
          Log ("已清理 .NET 旧目录: {0} ({1:N1} MB)" -f $target, ($sz/1MB))
        }
      }
    }
  }
}
Log ("== .NET 旧补丁清理完毕，释放 {0:N2} GB ==" -f ($dotnetFreed/1GB))

# 7. 旧版 EdgeCore 备份与 SetupMetrics
Log "== 清理旧版 EdgeCore 备份 =="
$edgeOpt = "C:\Program Files (x86)\Microsoft\EdgeCore\Optimized"
if (Test-Path $edgeOpt) {
  $szEdge = (Get-ChildItem $edgeOpt -Recurse -File -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum
  Remove-Item -LiteralPath $edgeOpt -Recurse -Force -ErrorAction SilentlyContinue
  Log ("已清理 EdgeCore Optimized 备份: {0:N1} MB" -f ($szEdge/1MB))
}
$edgeMetric = "C:\Program Files (x86)\Microsoft\EdgeWebView\Application\SetupMetrics"
if (Test-Path $edgeMetric) {
  Remove-Item -LiteralPath $edgeMetric -Recurse -Force -ErrorAction SilentlyContinue
}

# 8. 清空系统回收站
Log "== 清空 Windows 回收站 =="
Clear-RecycleBin -DriveLetter C -Force -ErrorAction SilentlyContinue

# 9. 百度看图独立模块物理清理
$baiduViewer = "D:\BaiduNetdisk\module\imageviewer"
if (Test-Path $baiduViewer) {
  takeown /f $baiduViewer /r /d y 2>$null | Out-Null
  icacls $baiduViewer /grant "*S-1-5-32-544:F" /t /c /q 2>$null | Out-Null
  Remove-Item -LiteralPath $baiduViewer -Recurse -Force -ErrorAction SilentlyContinue
  Log "已彻底清理百度看图模块: $baiduViewer"
}


# 10. 清理已卸载游戏 (Hogwarts Legacy) 遗留的着色器缓存 (1.22 GB)
$hogwarts = "C:\ProgramData\Hogwarts Legacy"
if (Test-Path $hogwarts) {
  $szHog = (Get-ChildItem $hogwarts -Recurse -File -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum
  Remove-Item -LiteralPath $hogwarts -Recurse -Force -ErrorAction SilentlyContinue
  Log ("已清理已卸载游戏 Hogwarts Legacy 缓存: {0:N1} MB" -f ($szHog/1MB))
}

$free1 = (Get-PSDrive C).Free
$diff = ($free1 - $free0) / 1GB
Log ("==========================================================")
Log ("深度管理员清理完成！C 盘释放空间: {0:N2} GB (可用: {1:N2} GB -> {2:N2} GB)" -f $diff, ($free0/1GB), ($free1/1GB))
Log ("==========================================================")
