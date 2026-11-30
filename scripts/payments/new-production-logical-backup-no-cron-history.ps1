param(
  [Parameter(Mandatory = $true)]
  [ValidateScript({ Test-Path -LiteralPath $_ -PathType Leaf })]
  [string]$CertificatePath
)

$ErrorActionPreference = 'Stop'
$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$toolRoot = [IO.Path]::GetFullPath((Join-Path $repoRoot '..\payment-integration-20261122'))
$bin = Join-Path $toolRoot '.tmp\postgresql-17-fast\pgsql\bin'
$pgDumpAll = Join-Path $bin 'pg_dumpall.exe'
$pgDump = Join-Path $bin 'pg_dump.exe'
$pgRestore = Join-Path $bin 'pg_restore.exe'
$sevenZip = Join-Path $toolRoot '.tmp\7zr.exe'
$stagingRoot = 'C:\Users\nadav\AppData\Local\ShafanHasela\ProductionBackups'
$archiveRoot = 'C:\Users\nadav\AppData\Local\ShafanHasela\PortableEncryptedBackups'

foreach ($file in @($pgDumpAll, $pgDump, $pgRestore, $sevenZip)) {
  if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Required local tool is missing: $file" }
}
if ($env:PGPASSWORD -or $env:PGPASSFILE -or $env:PGSERVICE) {
  throw 'Remove PGPASSWORD, PGPASSFILE and PGSERVICE from this session first; use hidden password prompts.'
}
foreach ($directory in @($stagingRoot, $archiveRoot)) {
  $item = Get-Item -LiteralPath $directory -ErrorAction Stop
  if (-not $item.PSIsContainer -or $item.FullName -ne $directory -or
      ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw "Unexpected backup directory: $directory"
  }
}
if (-not ((Get-Item -LiteralPath $stagingRoot).Attributes -band [IO.FileAttributes]::Encrypted)) {
  throw 'Staging directory is not EFS encrypted.'
}

$stamp = (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ')
$stage = Join-Path $stagingRoot "production-$stamp"
$archive = Join-Path $archiveRoot "production-$stamp.7z"
if ((Test-Path -LiteralPath $stage) -or (Test-Path -LiteralPath $archive)) {
  throw 'Backup timestamp collision; no existing backup will be overwritten.'
}
$names = @('PGHOST', 'PGPORT', 'PGDATABASE', 'PGUSER', 'PGSSLMODE', 'PGSSLROOTCERT', 'PGCONNECT_TIMEOUT', 'PGOPTIONS')
$previous = @{}
foreach ($name in $names) { $previous[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }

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
  }
  foreach ($name in $names) { [Environment]::SetEnvironmentVariable($name, $settings[$name], 'Process') }
  New-Item -ItemType Directory -Path $stage -ErrorAction Stop | Out-Null
  if (-not ((Get-Item -LiteralPath $stage).Attributes -band [IO.FileAttributes]::Encrypted)) {
    throw 'New staging directory did not inherit EFS encryption.'
  }

  Write-Host 'Capturing global roles/grants. Enter the existing database password at the hidden prompt.'
  & $pgDumpAll --globals-only --no-role-passwords -W -f (Join-Path $stage 'roles.sql')
  if ($LASTEXITCODE -ne 0) { throw "pg_dumpall failed ($LASTEXITCODE). Encrypted staging remains for inspection." }

  Write-Host 'Capturing one consistent database snapshot. Only cron.job_run_details row history is excluded.'
  Write-Host 'Enter the existing database password at the hidden prompt.'
  & $pgDump -W --format=custom --lock-wait-timeout=10s `
    --exclude-table-data=cron.job_run_details -f (Join-Path $stage 'database.dump')
  if ($LASTEXITCODE -ne 0) { throw "pg_dump failed ($LASTEXITCODE). Encrypted staging remains for inspection." }
  $toc = & $pgRestore --list (Join-Path $stage 'database.dump')
  if ($LASTEXITCODE -ne 0) { throw 'The database archive table of contents is invalid.' }
  $tocPath = Join-Path $stage 'database.toc.txt'
  [IO.File]::WriteAllLines($tocPath, [string[]]$toc)
  if ($toc -match '^\d+;.* TABLE DATA cron job_run_details ') {
    throw 'STOP: excluded pg_cron run history unexpectedly remains in the dump.'
  }
  if (-not ($toc -match '^\d+;.* EXTENSION - pg_cron ?$') -or
      -not ($toc -match '^\d+;.* TABLE DATA cron job ')) {
    throw 'STOP: pg_cron extension or scheduled-job data is missing.'
  }
  foreach ($table in @('orders','sales','payment_transactions','payper_document_ledger',
      'rivhit_journal_sources','rivhit_journal_entries')) {
    if (-not ($toc -match "^\d+;.* TABLE DATA public $table ")) {
      throw "STOP: required financial table data missing from dump: $table"
    }
  }
  Write-Host 'PASS: only pg_cron run-history rows excluded; schedules and financial table data included.'

  Write-Host 'Encrypting both files as one portable 7zAES archive. Enter a NEW unique archive passphrase at the hidden prompt; keep it in your password manager.'
  Push-Location -LiteralPath $stage
  try {
    & $sevenZip a -t7z -p -mhe=on "-w$stage" $archive 'roles.sql' 'database.dump'
    if ($LASTEXITCODE -ne 0) { throw "7-Zip archive creation failed ($LASTEXITCODE)." }
  } finally { Pop-Location }

  Write-Host 'Testing encrypted archive. Re-enter its passphrase at the hidden prompt.'
  & $sevenZip t $archive
  if ($LASTEXITCODE -ne 0) { throw "Encrypted archive integrity test failed ($LASTEXITCODE)." }
  $archiveInfo = Get-Item -LiteralPath $archive
  $hash = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash
  Write-Host "Encrypted archive: $($archiveInfo.FullName)"
  Write-Host "Bytes: $($archiveInfo.Length)"
  Write-Host "SHA-256: $hash"
  Write-Host "Completed UTC: $((Get-Date).ToUniversalTime().ToString('o'))"
  Write-Host "EFS staging retained: $stage"
  Write-Host 'Limitation: historical cron.job_run_details rows are intentionally absent; cron.job schedules and the pg_cron extension remain.'
  Write-Host 'Do not remove staging until an offline restore verifies the archive and roles. No restore or Production change was performed.'
} finally {
  foreach ($name in $names) { [Environment]::SetEnvironmentVariable($name, $previous[$name], 'Process') }
}
