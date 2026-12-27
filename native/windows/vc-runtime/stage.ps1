# Copies the Visual C++ runtime files that files.json names into a new folder,
# from the redistributable folder of the Visual Studio vswhere finds, for
# scripts/assemble-native-windows-tree.mjs to put in the tree:
#
#   stage.ps1 <out-dir>
#
# Where Visual Studio has more than one version, it takes the newest: the
# runtime must be at least as new as the compiler that built the addon. It
# checks each copy's Authenticode signature, fails on one that is not valid or
# whose signer's organization is not Microsoft Corporation, and prints each
# file's version, SHA-256 and signer. A failure can leave the folder partly
# written. It runs in PowerShell 7.

param([Parameter(Mandatory)] [string] $OutDir)

$ErrorActionPreference = 'Stop'

if (Test-Path -LiteralPath $OutDir) { throw "$OutDir already exists. Name a folder that does not exist." }
$names = (Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'files.json') | ConvertFrom-Json).files

$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
if (-not (Test-Path -LiteralPath $vswhere)) {
    throw "vswhere.exe was not found at $vswhere. Install Visual Studio or its Build Tools with the C++ x64 tools."
}
$vs = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vs) {
    throw 'No Visual Studio install with the C++ x64 tools was found. Install Visual Studio or its Build Tools with the C++ x64 tools.'
}

$pattern = Join-Path $vs 'VC\Redist\MSVC\*\x64\Microsoft.VC*.CRT'
$candidates = @(
    foreach ($folder in Get-ChildItem -Path $pattern -Directory) {
        $runtime = Join-Path $folder.FullName 'vcruntime140.dll'
        if (Test-Path -LiteralPath $runtime) {
            [pscustomobject]@{
                Folder  = $folder.FullName
                Version = (Get-Item -LiteralPath $runtime).VersionInfo.FileVersionRaw
            }
        }
    }
) | Sort-Object -Property Version -Descending
if (-not $candidates) {
    throw "No folder matching $pattern holds vcruntime140.dll. Install the Visual Studio component 'C++ Redistributable Update'."
}
Write-Output 'Visual C++ runtime folders found, newest first:'
$candidates | ForEach-Object { Write-Output "  $($_.Version) $($_.Folder)" }
$source = @($candidates)[0].Folder

New-Item -ItemType Directory -Path $OutDir | Out-Null
foreach ($name in $names) {
    $target = Join-Path $OutDir $name
    Copy-Item -LiteralPath (Join-Path $source $name) -Destination $target

    $signature = Get-AuthenticodeSignature -LiteralPath $target
    if ($signature.Status -ne 'Valid') {
        throw "The signature of $name from $source is not valid: $($signature.Status), $($signature.StatusMessage)"
    }
    $certificate = $signature.SignerCertificate
    # 2.5.4.10 is the organization. A name with several values in one part
    # throws, which refuses it.
    $organization = @(
        $certificate.SubjectName.EnumerateRelativeDistinguishedNames($true) |
            Where-Object { $_.GetSingleElementType().Value -eq '2.5.4.10' } |
            ForEach-Object { $_.GetSingleElementValue() }
    )
    if ($organization.Count -ne 1 -or $organization[0] -cne 'Microsoft Corporation') {
        throw "$name from $source is signed by '$($certificate.Subject)', not by Microsoft Corporation."
    }

    $version = (Get-Item -LiteralPath $target).VersionInfo.FileVersionRaw
    $hash = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant()
    Write-Output "$name $version sha256 $hash"
    Write-Output "  signature $($signature.Status) ($($signature.SignatureType)), signer $($certificate.Subject), issuer $($certificate.Issuer)"
}
