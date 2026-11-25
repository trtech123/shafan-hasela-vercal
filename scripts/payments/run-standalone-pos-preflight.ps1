param(
  [Parameter(Mandatory = $true)]
  [ValidateScript({ Test-Path -LiteralPath $_ -PathType Leaf })]
  [string]$CertificatePath,
  [Parameter(Mandatory = $true)]
  [ValidateScript({ Test-Path -LiteralPath $_ -PathType Leaf })]
  [string]$ArchivePath,
  [Parameter(Mandatory = $true)]
  [ValidatePattern('^[0-9a-fA-F]{64}$')]
  [string]$ExpectedSha256,
  [switch]$Details,
  [switch]$Drift,
  [switch]$Poststate
)

$ErrorActionPreference = 'Stop'
if (@($Details, $Drift, $Poststate).Where({ [bool]$_ }).Count -gt 1) {
  throw 'Choose Details, Drift or Poststate, not more than one.'
}
$worktrees = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
$psql = Join-Path $worktrees 'payment-integration-20261122\.tmp\postgresql-17-fast\pgsql\bin\psql.exe'
$query = Join-Path $PSScriptRoot $(if ($Poststate) {
  'standalone-pos-postcheck.sql'
} elseif ($Details) {
  'standalone-pos-unresolved-details.sql'
} elseif ($Drift) {
  'standalone-pos-backup-drift.sql'
} else {
  'standalone-pos-site-preflight.sql'
})
$archive = [IO.Path]::GetFullPath($ArchivePath)
$archiveName = [IO.Path]::GetFileName($archive)
if ($archiveName -notmatch '^production-(\d{8}T\d{6}Z)\.7z$') {
  throw 'Expected a timestamped production-YYYYMMDDTHHMMSSZ.7z archive.'
}
$backupStartedUtc = [DateTime]::ParseExact($Matches[1], 'yyyyMMddTHHmmssZ',
  [Globalization.CultureInfo]::InvariantCulture,
  [Globalization.DateTimeStyles]::AssumeUniversal -bor [Globalization.DateTimeStyles]::AdjustToUniversal)
$backupStartedSql = $backupStartedUtc.ToString('yyyy-MM-dd HH:mm:ss+00',
  [Globalization.CultureInfo]::InvariantCulture)
if ($backupStartedSql -ne '2026-11-24 21:21:17+00') {
  throw 'STOP: this release preflight is pinned to the restored 24 November 21:21:17 UTC archive.'
}
$auditRoot = 'C:\Users\nadav\AppData\Local\ShafanHasela\ProductionBackups'

foreach ($file in @($psql, $query, $archive)) {
  if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Required local file missing: $file" }
}
if ($env:PGPASSWORD -or $env:PGPASSFILE -or $env:PGSERVICE) {
  throw 'Remove PGPASSWORD, PGPASSFILE and PGSERVICE from this session; use the hidden -W prompt.'
}
$auditDir = Get-Item -LiteralPath $auditRoot -ErrorAction Stop
if (-not $auditDir.PSIsContainer -or
  -not ($auditDir.Attributes -band [IO.FileAttributes]::Encrypted)) {
  throw 'The audit directory must be EFS encrypted.'
}
$actualHash = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash
if ($actualHash -ne $ExpectedSha256) {
  throw 'STOP: encrypted backup hash differs from the recorded current archive.'
}
$prefix = if ($Poststate) { 'standalone-pos-postcheck' } elseif ($Details) {
  'standalone-pos-unresolved'
} elseif ($Drift) {
  'standalone-pos-backup-drift'
} else { 'standalone-pos-preflight' }
$auditPath = Join-Path $auditRoot ("{0}-{1}.txt" -f $prefix,
  (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ'))
if (Test-Path -LiteralPath $auditPath) { throw 'Refusing to overwrite an existing audit.' }

$names = @('PGHOST','PGPORT','PGDATABASE','PGUSER','PGSSLMODE','PGSSLROOTCERT',
  'PGCONNECT_TIMEOUT','PGOPTIONS','PGCLIENTENCODING')
$previous = @{}
foreach ($name in $names) {
  $previous[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}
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
    PGOPTIONS = '-c default_transaction_read_only=on'
    PGCLIENTENCODING = 'UTF8'
  }
  foreach ($name in $names) {
    [Environment]::SetEnvironmentVariable($name, $settings[$name], 'Process')
  }
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
  Write-Host 'Backup SHA-256 matches the recorded current archive; review the separate offline restore PASS before release.'
  Write-Host 'Enter the EXISTING database password only at the hidden psql prompt.'
  & $psql -X -W -v ON_ERROR_STOP=1 -P pager=off `
    -c 'BEGIN READ ONLY' -f $query -c 'ROLLBACK' | Tee-Object -FilePath $auditPath
  if ($LASTEXITCODE -ne 0) {
    throw "STOP: Production read-only preflight failed. Audit: $auditPath"
  }
  Write-Host "PASS: all SELECT statements executed read-only. Audit: $auditPath"
  Write-Host 'PASS means execution only; review each result before any migration or deployment.'
} finally {
  foreach ($name in $names) {
    [Environment]::SetEnvironmentVariable($name, $previous[$name], 'Process')
  }
  [Console]::OutputEncoding = $previousConsoleEncoding
}
