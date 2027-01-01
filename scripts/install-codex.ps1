param([switch]$ReplaceSkill)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$node = Get-Command node -ErrorAction Stop
$major = & $node.Source -p "process.versions.node.split('.')[0]"
if ([int]$major -lt 24) { throw '需要 Node.js 24 或更高版本' }
$codex = Get-Command codex -ErrorAction Stop
$source = Join-Path $repo '.agents/skills/disk-janitor/SKILL.md'
$skillDir = Join-Path $HOME '.agents/skills/disk-janitor'
$destination = Join-Path $skillDir 'SKILL.md'
if ((Test-Path -LiteralPath $destination) -and -not $ReplaceSkill) {
  Write-Output '已有同名 Skill，保留现有文件。可用 -ReplaceSkill 更新。'
} else {
  New-Item -ItemType Directory -Path $skillDir -Force | Out-Null
  Copy-Item -LiteralPath $source -Destination $destination -Force
}
& $codex.Source mcp get disk-janitor *> $null
if ($LASTEXITCODE -ne 0) {
  & $codex.Source mcp add disk-janitor -- $node.Source (Join-Path $repo 'src/janitor-mcp.ts')
  if ($LASTEXITCODE -ne 0) { throw 'Codex MCP 注册失败' }
} else {
  Write-Output '已有 disk-janitor MCP 配置，保留现有配置。'
}
Write-Output '安装步骤完成。请重启 Codex 以加载 Skill 和 MCP。'
