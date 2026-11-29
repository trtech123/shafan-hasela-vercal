param(
  [Parameter(Mandatory = $true)]
  [ValidateScript({ Test-Path -LiteralPath $_ -PathType Leaf })]
  [string]$CertificatePath
)

$ErrorActionPreference = 'Stop'
throw 'STOP: this writer is pinned to the superseded 25 November portable archive. The 29 November physical backup has not passed an external-effect-safe recovery rehearsal; do not apply migrations with this script.'
$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$worktrees = [IO.Path]::GetFullPath((Join-Path $repoRoot '..'))
$psql = Join-Path $worktrees 'payment-integration-20261122\.tmp\postgresql-17-fast\pgsql\bin\psql.exe'
$archive = 'C:\Users\nadav\AppData\Local\ShafanHasela\PortableEncryptedBackups\production-20261125T121600Z.7z'
$archiveHash = 'C56232330D7760098EF20AF3E2DB59762A023A3E972147E9ECCD6601AAE16F52'
$reviewedPreflight = 'C:\Users\nadav\AppData\Local\ShafanHasela\ProductionBackups\standalone-pos-preflight-20261125T124843Z.txt'
$preflightHash = 'FCAFDC3268F3762E3E0792AC4C180C5D6FC543D8297A820B08CCBC22B7F1B542'
$auditRoot = 'C:\Users\nadav\AppData\Local\ShafanHasela\ProductionBackups'
$before = Join-Path $PSScriptRoot 'standalone-pos-release-preconditions.sql'
$migration007 = Join-Path $repoRoot 'supabase\migrations\202611230007_standalone_noncard_uncertainty_guard.sql'
$after007 = Join-Path $PSScriptRoot 'standalone-pos-release-after-007.sql'
$migration008 = Join-Path $repoRoot 'supabase\migrations\202611230008_standalone_pos_verified_site.sql'
$after008 = Join-Path $PSScriptRoot 'standalone-pos-release-after-008.sql'

foreach ($file in @($psql,$archive,$reviewedPreflight,$before,$migration007,$after007,$migration008,$after008)) {
  if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "STOP: required file missing: $file" }
}
if ($env:PGPASSWORD -or $env:PGPASSFILE -or $env:PGSERVICE) {
  throw 'STOP: remove PGPASSWORD, PGPASSFILE and PGSERVICE; use the hidden -W prompt.'
}
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $archiveHash) {
  throw 'STOP: the restored Production archive hash changed.'
}
if ((Get-FileHash -LiteralPath $reviewedPreflight -Algorithm SHA256).Hash -ne $preflightHash) {
  throw 'STOP: the reviewed read-only Production audit changed.'
}
if ((Get-FileHash -LiteralPath $migration007 -Algorithm SHA256).Hash -ne
    '69181C17348D1DACCC590F3C059F5C52DB547525BE201129D2813524FDC4B69D' -or
    (Get-FileHash -LiteralPath $migration008 -Algorithm SHA256).Hash -ne
    '1F7D0895D962A2724022F00B885574FA56CDAF3197C9A1CC38C5B4C734797DAA') {
  throw 'STOP: migration source differs from the offline-rehearsed files.'
}
$auditDir = Get-Item -LiteralPath $auditRoot
if (-not $auditDir.PSIsContainer -or
  -not ($auditDir.Attributes -band [IO.FileAttributes]::Encrypted)) {
  throw 'STOP: release audit directory must be EFS encrypted.'
}
$releaseAudit = Join-Path $auditRoot ("standalone-pos-release-{0}.txt" -f
  (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ'))
if (Test-Path -LiteralPath $releaseAudit) { throw 'STOP: refusing to overwrite an existing audit.' }

$names = @('PGHOST','PGPORT','PGDATABASE','PGUSER','PGSSLMODE','PGSSLROOTCERT',
  'PGCONNECT_TIMEOUT','PGOPTIONS','PGCLIENTENCODING')
$previous = @{}
foreach ($name in $names) {
  $previous[$name] = [Environment]::GetEnvironmentVariable($name,'Process')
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
    PGOPTIONS = '-c lock_timeout=5s -c statement_timeout=120s'
    PGCLIENTENCODING = 'UTF8'
  }
  foreach ($name in $names) {
    [Environment]::SetEnvironmentVariable($name,$settings[$name],'Process')
  }
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
  Write-Host 'Reviewed backup and audit hashes match. Enter the EXISTING database password only at the hidden psql prompt.'
  Write-Host 'The preconditions, 007, 007 postconditions, 008 and 008 postconditions will run in this order.'
  & $psql -X -W -v ON_ERROR_STOP=1 -P pager=off `
    -f $before -f $migration007 -f $after007 -f $migration008 -f $after008 `
    | Tee-Object -FilePath $releaseAudit
  if ($LASTEXITCODE -ne 0) {
    throw "STOP: release SQL failed. Do not retry or deploy. Audit: $releaseAudit"
  }
  Write-Host "PASS: migrations 007 and 008 with all in-session postconditions. Audit: $releaseAudit"
} finally {
  foreach ($name in $names) {
    [Environment]::SetEnvironmentVariable($name,$previous[$name],'Process')
  }
  [Console]::OutputEncoding = $previousConsoleEncoding
}
