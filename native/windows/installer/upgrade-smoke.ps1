# Installs the MSI over an earlier version and checks what that left, as
# native_package.yaml runs it on a Windows runner:
#
#   upgrade-smoke.ps1 prepare <folder>
#   upgrade-smoke.ps1 run <folder> <msi>
#
# prepare runs while the MSI is installed for the current user. It copies that
# install into the folder, states version 0.0.1 in the copy's manifest, which
# alcove --version prints, adds a file the current version does not have, and
# adds bytes to the end of its alcove.exe, which still runs and keeps its file
# version: by default Windows Installer leaves an installed file of equal version
# in place. It builds an MSI of version 0.0.1 from the copy, uncompressed to save
# time.
#
# run starts with nothing installed. It installs the earlier version, puts a
# file in the user's data folder and one in a working folder, and installs the
# MSI over it. smoke.ps1 checks each install, one entry in Apps among the rest.
# This checks that alcove and Apps state the new version, that the installed
# files are those of a clean install, alcove.exe byte for byte, that PATH has
# the folder once, and that the user's files are unchanged, the uninstall
# included.

param(
    [Parameter(Mandatory)] [ValidateSet('prepare', 'run')] [string] $Action,
    [Parameter(Mandatory)] [string] $Folder,
    [string] $Msi
)

$ErrorActionPreference = 'Stop'

$earlierVersion = '0.0.1'
$earlierOnly = 'only-in-the-earlier-version.txt'
$installed = Join-Path $env:LOCALAPPDATA 'Programs\Alcove'
$tree = Join-Path $Folder 'tree'
$earlierMsi = Join-Path $Folder 'alcove-earlier.msi'
$currentLauncher = Join-Path $Folder 'alcove-current.exe'
$smoke = Join-Path $PSScriptRoot 'smoke.ps1'
$repository = Join-Path $PSScriptRoot '..\..\..'

function Get-RelativeFile([string] $Root) {
    $full = (Get-Item -LiteralPath $Root).FullName
    Get-ChildItem -LiteralPath $full -Recurse -File -Force | ForEach-Object { $_.FullName.Substring($full.Length + 1) }
}

function Assert-Version([string] $Expected) {
    $printed = "$(alcove --version)".Trim()
    if ($LASTEXITCODE -ne 0) { throw "alcove --version exited with code $LASTEXITCODE." }
    if ($printed -ne $Expected) { throw "alcove --version printed '$printed', expected '$Expected'." }
    Write-Output "alcove --version prints $printed"
}

if ($Action -eq 'prepare') {
    New-Item -ItemType Directory -Force -Path $Folder | Out-Null
    Copy-Item -LiteralPath $installed -Destination $tree -Recurse
    $manifestPath = Join-Path $tree 'app\apps\cli\package.json'
    $manifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json
    $manifest.version = $earlierVersion
    $manifest | ConvertTo-Json -Depth 20 | Set-Content -LiteralPath $manifestPath
    Copy-Item -LiteralPath (Join-Path $installed 'alcove.exe') -Destination $currentLauncher
    [IO.File]::AppendAllText((Join-Path $tree 'alcove.exe'), 'earlier version')
    Set-Content -LiteralPath (Join-Path $tree $earlierOnly) -Value 'The current version does not have this file.'
    node (Join-Path $repository 'scripts\build-native-windows-msi.mjs') $tree $earlierMsi --version $earlierVersion --uncompressed
    if ($LASTEXITCODE -ne 0) { throw "Building the earlier MSI failed with exit code $LASTEXITCODE." }
    return
}

$version = (Get-Content -Raw -LiteralPath (Join-Path $repository 'apps\cli\package.json') | ConvertFrom-Json).version
$userFiles = (Join-Path $env:LOCALAPPDATA 'alcove\upgrade-smoke.txt'), (Join-Path $Folder 'working folder\results.csv')

function Assert-UserFile([string] $After) {
    foreach ($file in $userFiles) {
        if (-not (Test-Path -LiteralPath $file)) { throw "$After removed $file." }
        if ((Get-FileHash -LiteralPath $file).Hash -ne $hashes[$file]) { throw "$After changed $file." }
    }
    Write-Output "$After left the user's files unchanged"
}

& $smoke install $earlierMsi
Assert-Version $earlierVersion

$hashes = @{}
foreach ($file in $userFiles) {
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $file) | Out-Null
    Set-Content -LiteralPath $file -Value "Written before the upgrade: $([Guid]::NewGuid())"
    $hashes[$file] = (Get-FileHash -LiteralPath $file).Hash
}

& $smoke install $Msi
Assert-Version $version

# The entry Apps shows. Windows Installer has no prerelease suffix in it.
$entry = @(Get-ChildItem -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall', 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall' -ErrorAction SilentlyContinue |
        Where-Object { $_.GetValue('DisplayName') -eq 'Alcove' })
$shown = @($entry | ForEach-Object { $_.GetValue('DisplayVersion') })
$expected = $version -replace '[-+].*$'
if ("$shown" -ne $expected) { throw "Apps shows version '$shown', expected '$expected'." }
$launcher = Get-Item -LiteralPath (Join-Path $installed 'alcove.exe')
if ("$($launcher.VersionInfo.FileVersionRaw)" -ne "$expected.0") { throw "alcove.exe has file version '$($launcher.VersionInfo.FileVersionRaw)', expected '$expected.0'." }
if ((Get-FileHash -LiteralPath $launcher.FullName).Hash -ne (Get-FileHash -LiteralPath $currentLauncher).Hash) { throw 'The upgrade left the earlier alcove.exe in place.' }
$publisher = @($entry | ForEach-Object { $_.GetValue('Publisher') })
$expected = "Georgetown University's Massive Data Institute"
if ("$publisher" -cne $expected) { throw "Apps shows publisher '$publisher', expected '$expected'." }

# Windows Installer can leave out a file that both versions have, so the whole
# list is compared.
$clean = @(Get-RelativeFile $tree | Where-Object { $_ -ne $earlierOnly })
$difference = @(Compare-Object -ReferenceObject $clean -DifferenceObject @(Get-RelativeFile $installed))
if ($difference.Count -ne 0) {
    $difference | Select-Object -First 20 | ForEach-Object { Write-Host "  $($_.SideIndicator) $($_.InputObject)" }
    throw "The upgraded install differs from a clean one in $($difference.Count) files: '<=' marks a missing file, '=>' one left over."
}

$onPath = @("$([Environment]::GetEnvironmentVariable('Path', 'User'))" -split ';' | Where-Object { $_.TrimEnd('\') -eq $installed })
if ($onPath.Count -ne 1) { throw "The user's PATH has $installed $($onPath.Count) times, expected once." }
Write-Output "Upgraded from $earlierVersion to ${shown}: $($clean.Count) files, as in a clean install"
Assert-UserFile 'The upgrade'

& $smoke uninstall $Msi
Assert-UserFile 'The uninstall'
