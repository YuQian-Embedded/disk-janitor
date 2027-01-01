$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts/monitor/Watch-DiskSpace.ps1')
$cases = @(
  @{ Free = 20GB; Total = 100GB; GiB = 15; Percent = 10; Expected = 'ok' },
  @{ Free = 10GB; Total = 100GB; GiB = 15; Percent = 5; Expected = 'low' },
  @{ Free = 20GB; Total = 1000GB; GiB = 15; Percent = 10; Expected = 'low' },
  @{ Free = 15GB; Total = 100GB; GiB = 15; Percent = 15; Expected = 'ok' },
  @{ Free = 0; Total = 0; GiB = 15; Percent = 10; Expected = 'unknown' }
)
foreach ($case in $cases) {
  $actual = Get-SpaceLevel $case.Free $case.Total $case.GiB $case.Percent
  if ($actual -ne $case.Expected) { throw "Expected $($case.Expected), got $actual" }
}
"Monitor threshold tests passed: $($cases.Count)"
