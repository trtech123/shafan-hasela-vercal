$ErrorActionPreference = 'Stop'

function Invoke-Fixture([int]$ExitCode) {
  $savedErrorActionPreference = $ErrorActionPreference
  $nativeExitCode = $null
  try {
    $ErrorActionPreference = 'Continue'
    $global:LASTEXITCODE = $null
    & node -e "process.stderr.write('NOTICE: local fixture\n'); process.exit($ExitCode)" 2>&1 |
      ForEach-Object { if ($_ -is [Management.Automation.ErrorRecord]) { $_.Exception.Message } else { $_ } } |
      Tee-Object -Variable captured -ErrorAction Stop | Out-Null
    $nativeExitCode = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $savedErrorActionPreference
  }
  if (-not (($captured | Out-String) -match 'NOTICE: local fixture')) {
    throw 'Native stderr was not captured.'
  }
  return $nativeExitCode
}

if ((Invoke-Fixture 0) -ne 0) { throw 'A zero-exit NOTICE was treated as failure.' }
$stopped = $false
try {
  $psqlExitCode = Invoke-Fixture 3
  if ($null -eq $psqlExitCode -or $psqlExitCode -ne 0) {
    throw 'STOP: simulated SQL error'
  }
} catch {
  $stopped = $_.Exception.Message -eq 'STOP: simulated SQL error'
}
if (-not $stopped) { throw 'A nonzero native exit did not stop the release path.' }
Write-Output 'PASS: PowerShell 5.1 NOTICE survives and SQL-error exit remains nonzero.'
