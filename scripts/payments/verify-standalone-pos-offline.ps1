param(
  [string]$ArchivePath = 'C:\Users\nadav\AppData\Local\ShafanHasela\PortableEncryptedBackups\production-20261124T132522Z.7z',
  [string]$ExpectedSha256 = 'D95DA4500947940EF03A8E7F4E448F5C4B101E3C4EDB52ACD13B95A7F0F2FA9F'
)
$ErrorActionPreference = 'Stop'
$archive = [IO.Path]::GetFullPath($ArchivePath)
if ($ExpectedSha256 -notmatch '^[0-9a-fA-F]{64}$') { throw 'ExpectedSha256 must be a SHA-256 hex digest.' }
$stage = Join-Path 'C:\Users\nadav\AppData\Local\ShafanHasela\ProductionBackups' `
  ([IO.Path]::GetFileNameWithoutExtension($archive))
$roles = Join-Path $stage 'roles.sql'
$dump = Join-Path $stage 'database.dump'
$image = 'supabase/postgres@sha256:69e57a409628a809e3778a4d176eb97e32d7c961131ac025b77ad094c0b2d49e'
$runner = Join-Path $PSScriptRoot 'restore-standalone-pos-offline.sh'
$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$security = Join-Path $repoRoot 'supabase\migrations\202611230001_verified_sale_source_only.sql'
$customer = Join-Path $repoRoot 'supabase\migrations\202611230006_customer_business_types.sql'
$uncertainty = Join-Path $repoRoot 'supabase\migrations\202611230007_standalone_noncard_uncertainty_guard.sql'
$site = Join-Path $repoRoot 'supabase\migrations\202611230008_standalone_pos_verified_site.sql'

foreach ($file in @($archive, $roles, $dump, $runner, $security, $customer, $uncertainty, $site)) {
  if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing local file: $file" }
}
$stageInfo = Get-Item -LiteralPath $stage
if (-not ($stageInfo.Attributes -band [IO.FileAttributes]::Encrypted)) {
  throw 'Plaintext staging must remain EFS encrypted.'
}
$actualHash = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash
if ($actualHash -ne $ExpectedSha256) { throw 'Encrypted archive SHA-256 differs from the recorded backup digest.' }
$rolesHash = (Get-FileHash -LiteralPath $roles -Algorithm SHA256).Hash.ToLowerInvariant()
$dumpHash = (Get-FileHash -LiteralPath $dump -Algorithm SHA256).Hash.ToLowerInvariant()

$archiveWsl = '/mnt/c/' + $archive.Substring(3).Replace('\', '/')
$runnerWsl = '/mnt/c/' + $runner.Substring(3).Replace('\', '/')
$securityWsl = '/mnt/c/' + $security.Substring(3).Replace('\', '/')
$customerWsl = '/mnt/c/' + $customer.Substring(3).Replace('\', '/')
$uncertaintyWsl = '/mnt/c/' + $uncertainty.Substring(3).Replace('\', '/')
$siteWsl = '/mnt/c/' + $site.Substring(3).Replace('\', '/')
& wsl.exe -d Ubuntu-22.04 -- test -f $archiveWsl
if ($LASTEXITCODE -ne 0) { throw 'Archive is not readable through WSL.' }
& wsl.exe -d Ubuntu-22.04 -- test -f $runnerWsl
if ($LASTEXITCODE -ne 0) { throw 'Restore script is not readable through WSL.' }
foreach ($file in @($securityWsl, $customerWsl, $uncertaintyWsl, $siteWsl)) {
  & wsl.exe -d Ubuntu-22.04 -- test -f $file
  if ($LASTEXITCODE -ne 0) { throw "Migration is not readable through WSL: $file" }
}

Write-Host 'The archive hash matches. The isolated container has no network and uses tmpfs for restored data.'
Write-Host 'Enter the archive passphrase only at the hidden 7-Zip prompt in this PowerShell window.'
& wsl.exe -d Ubuntu-22.04 -- docker run -it --rm --pull never `
  --network none --read-only --cap-drop ALL --security-opt no-new-privileges `
  --pids-limit 128 --memory 1g `
  --tmpfs /work:rw,size=512m --tmpfs /tmp:rw,size=64m --user postgres `
  --mount "type=bind,source=$archiveWsl,target=/inbox/backup.7z,readonly" `
  --mount "type=bind,source=$runnerWsl,target=/runner.sh,readonly" `
  --mount "type=bind,source=$securityWsl,target=/security.sql,readonly" `
  --mount "type=bind,source=$customerWsl,target=/customer.sql,readonly" `
  --mount "type=bind,source=$uncertaintyWsl,target=/uncertainty.sql,readonly" `
  --mount "type=bind,source=$siteWsl,target=/site.sql,readonly" `
  --mount 'type=bind,source=/home/daniel/shafan-restore-tools/7zip/7zz,target=/sevenzip,readonly' `
  --mount 'type=bind,source=/lib/x86_64-linux-gnu,target=/ubuntu-libs,readonly' `
  --mount 'type=bind,source=/lib/x86_64-linux-gnu/ld-linux-x86-64.so.2,target=/ubuntu-ld,readonly' `
  --entrypoint /bin/sh $image /runner.sh $rolesHash $dumpHash
if ($LASTEXITCODE -ne 0) { throw "Offline POS migration rehearsal failed (exit $LASTEXITCODE)." }
Write-Host 'PASS: encrypted Production archive restored; security and customer patches plus two POS migrations rehearsed offline.'
