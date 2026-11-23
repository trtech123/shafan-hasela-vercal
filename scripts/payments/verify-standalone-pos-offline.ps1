$ErrorActionPreference = 'Stop'
$archive = 'C:\Users\nadav\AppData\Local\ShafanHasela\PortableEncryptedBackups\production-20261123T141203Z.7z'
$expectedHash = '6019597B94089BE47A9F1F3CE0DAF61EA63D680EB584F10666975874E1486005'
$image = 'supabase/postgres@sha256:69e57a409628a809e3778a4d176eb97e32d7c961131ac025b77ad094c0b2d49e'
$runner = Join-Path $PSScriptRoot 'restore-standalone-pos-offline.sh'
$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$security = Join-Path $repoRoot 'supabase\migrations\202611230001_verified_sale_source_only.sql'
$customer = Join-Path $repoRoot 'supabase\migrations\202611230006_customer_business_types.sql'
$uncertainty = Join-Path $repoRoot 'supabase\migrations\202611230007_standalone_noncard_uncertainty_guard.sql'
$site = Join-Path $repoRoot 'supabase\migrations\202611230008_standalone_pos_verified_site.sql'

foreach ($file in @($archive, $runner, $security, $customer, $uncertainty, $site)) {
  if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing local file: $file" }
}
$actualHash = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash
if ($actualHash -ne $expectedHash) { throw 'Encrypted archive SHA-256 differs from the verified backup.' }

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
  --entrypoint /bin/sh $image /runner.sh
if ($LASTEXITCODE -ne 0) { throw "Offline POS migration rehearsal failed (exit $LASTEXITCODE)." }
Write-Host 'PASS: encrypted Production archive restored; security and customer patches plus two POS migrations rehearsed offline.'
