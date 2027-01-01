param([string]$OutputDirectory = (Join-Path (Split-Path -Parent $PSScriptRoot) 'artifacts'))
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
$stage = Join-Path ([IO.Path]::GetTempPath()) ('disk-janitor-package-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $stage | Out-Null
try {
  $monitor = Join-Path $stage 'disk-janitor-monitor'
  New-Item -ItemType Directory -Path $monitor | Out-Null
  Copy-Item -LiteralPath (Join-Path $root 'scripts/monitor/Watch-DiskSpace.ps1'),(Join-Path $root 'scripts/monitor/Install-DiskMonitor.ps1'),(Join-Path $root 'scripts/monitor/README.md') -Destination $monitor
  Compress-Archive -LiteralPath $monitor -DestinationPath (Join-Path $OutputDirectory 'disk-janitor-monitor.zip') -Force
  $full = Join-Path $stage 'disk-janitor'
  New-Item -ItemType Directory -Path $full | Out-Null
  foreach ($name in @('src','scripts','tests','docs','assets','.agents')) {
    $source = Join-Path $root $name
    Get-ChildItem -LiteralPath $source -Recurse -File -Force | Where-Object {
      $_.FullName -notmatch '[\\/](node_modules|__pycache__|state|temp_sandbox)[\\/]' -and
      $_.Extension -in @('.ts','.ps1','.py','.md','.svg','.json')
    } | ForEach-Object {
      $relative = $_.FullName.Substring($root.Length).TrimStart('\','/')
      $destination = Join-Path $full $relative
      New-Item -ItemType Directory -Path (Split-Path -Parent $destination) -Force | Out-Null
      Copy-Item -LiteralPath $_.FullName -Destination $destination
    }
  }
  foreach ($name in @('README.md','AGENT.md','package.json')) {
    Copy-Item -LiteralPath (Join-Path $root $name) -Destination $full
  }
  Compress-Archive -LiteralPath $full -DestinationPath (Join-Path $OutputDirectory 'disk-janitor-full.zip') -Force
  Write-Output "Packages created in $OutputDirectory"
} finally {
  if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
}
