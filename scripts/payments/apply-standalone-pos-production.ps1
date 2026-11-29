param(
  [Parameter(Mandatory = $true)]
  [ValidateScript({ Test-Path -LiteralPath $_ -PathType Leaf })]
  [string]$CertificatePath
)

$ErrorActionPreference = 'Stop'
$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$worktrees = [IO.Path]::GetFullPath((Join-Path $repoRoot '..'))
$psql = Join-Path $worktrees 'payment-integration-20261122\.tmp\postgresql-17-fast\pgsql\bin\psql.exe'
$generator = Join-Path $PSScriptRoot 'build-standalone-pos-atomic.mjs'
$postcheck = Join-Path $PSScriptRoot 'standalone-pos-postcheck.sql'
$migration007 = Join-Path $repoRoot 'supabase\migrations\202611230007_standalone_noncard_uncertainty_guard.sql'
$migration008 = Join-Path $repoRoot 'supabase\migrations\202611230008_standalone_pos_verified_site.sql'
$auditRoot = 'C:\Users\nadav\AppData\Local\ShafanHasela\ProductionBackups'

foreach ($file in @($psql,$generator,$postcheck,$migration007,$migration008)) {
  if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "STOP: required file missing: $file" }
}
if ($env:PGPASSWORD -or $env:PGPASSFILE -or $env:PGSERVICE) {
  throw 'STOP: remove PGPASSWORD, PGPASSFILE and PGSERVICE; use the hidden -W prompt.'
}
if ((Get-FileHash -LiteralPath $migration007 -Algorithm SHA256).Hash -ne
    'AE0B94B975FED0E18FD9472F2D9966CC52A04D2337B60D3569D8AA3B255205CD' -or
    (Get-FileHash -LiteralPath $migration008 -Algorithm SHA256).Hash -ne
    '0D7247113565B24A36F4B69AE4A2AA966968E387555B7EF0734554635AA9CB72') {
  throw 'STOP: migration source differs from the atomic offline rehearsal.'
}
$auditDir = Get-Item -LiteralPath $auditRoot
if (-not $auditDir.PSIsContainer -or -not ($auditDir.Attributes -band [IO.FileAttributes]::Encrypted)) {
  throw 'STOP: release audit directory must be EFS encrypted.'
}
$stamp = (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ')
$bundle = Join-Path $auditRoot "standalone-pos-atomic-$stamp.sql"
$releaseAudit = Join-Path $auditRoot "standalone-pos-release-$stamp.txt"
if ((Test-Path -LiteralPath $bundle) -or (Test-Path -LiteralPath $releaseAudit)) {
  throw 'STOP: refusing to overwrite an existing release file.'
}
& node $generator $bundle
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $bundle -PathType Leaf)) {
  throw 'STOP: atomic SQL bundle generation failed.'
}
Write-Host "Atomic SQL SHA-256: $((Get-FileHash -LiteralPath $bundle -Algorithm SHA256).Hash)"
Write-Host 'The SQL checks Production and seven financial digests before one COMMIT. Enter the existing database password only at the hidden psql prompt.'

$names = @('PGHOST','PGPORT','PGDATABASE','PGUSER','PGSSLMODE','PGSSLROOTCERT',
  'PGCONNECT_TIMEOUT','PGOPTIONS','PGCLIENTENCODING')
$previous = @{}
foreach ($name in $names) { $previous[$name] = [Environment]::GetEnvironmentVariable($name,'Process') }
$previousConsoleEncoding = [Console]::OutputEncoding
try {
  $settings = @{
    PGHOST = 'aws-1-ap-southeast-2.pooler.supabase.com'
    PGPORT = '5432'
    PGDATABASE = 'postgres'
    PGUSER = 'postgres.divzxsynczeifkpnpupl'
    PGSSLMODE = 'verify-full'
    PGSSLROOTCERT = (Resolve-Path -LiteralPath $CertificatePath).Path
    PGCONNECT_TIMEOUT = '10'
    PGOPTIONS = '-c lock_timeout=5s -c statement_timeout=120s'
    PGCLIENTENCODING = 'UTF8'
  }
  foreach ($name in $names) { [Environment]::SetEnvironmentVariable($name,$settings[$name],'Process') }
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
  # Windows PowerShell 5.1 wraps native stderr (including PostgreSQL NOTICE)
  # as NativeCommandError when 2>&1 is piped under ErrorActionPreference=Stop.
  # Let the native process finish; ON_ERROR_STOP and its exit code remain the
  # authority for SQL errors, including failures before COMMIT.
  $savedErrorActionPreference = $ErrorActionPreference
  $psqlExitCode = $null
  try {
    $ErrorActionPreference = 'Continue'
    $global:LASTEXITCODE = $null
    & $psql -X -W -v ON_ERROR_STOP=1 -P pager=off -f $bundle -f $postcheck 2>&1 |
      ForEach-Object { if ($_ -is [Management.Automation.ErrorRecord]) { $_.Exception.Message } else { $_ } } |
      Tee-Object -FilePath $releaseAudit -ErrorAction Stop
    $psqlExitCode = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $savedErrorActionPreference
  }
  if ($null -eq $psqlExitCode -or $psqlExitCode -ne 0) {
    throw "STOP: atomic release failed. Do not retry or deploy. Audit: $releaseAudit"
  }
  Write-Host "PASS: atomic 007/008 and postcheck. Audit: $releaseAudit"
} finally {
  foreach ($name in $names) { [Environment]::SetEnvironmentVariable($name,$previous[$name],'Process') }
  [Console]::OutputEncoding = $previousConsoleEncoding
}
