# Measures where Windows finds the Visual C++ runtime when node.exe loads the
# PSI engine's addon, and prints it. It checks nothing itself:
#
#   placement-probe.ps1 <tree> <scratch-folder>
#
# It copies the tree's node.exe and engine three times, with the runtime files
# in no folder, beside node.exe, and beside the addon, and runs
# loaded-modules.mjs on each: on this machine, which has the runtime in
# System32, and in a Nano Server container, after listing the runtime files
# that container's System32 has. An exit code other than 0 is a result here.

param(
    [Parameter(Mandatory)] [string] $Tree,
    [Parameter(Mandatory)] [string] $Scratch
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false

$names = (Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'files.json') | ConvertFrom-Json).files
$addonFolder = 'app\node_modules\@openmined\psi.js\prebuilds\win32-x64'
$placements = 'none', 'beside-node', 'beside-addon'

New-Item -ItemType Directory -Path $Scratch | Out-Null
$checkFolder = Join-Path $Scratch 'check'
New-Item -ItemType Directory -Path $checkFolder | Out-Null
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'files.json'), (Join-Path $PSScriptRoot 'loaded-modules.mjs') -Destination $checkFolder

foreach ($placement in $placements) {
    $copy = Join-Path $Scratch $placement
    New-Item -ItemType Directory -Path (Join-Path $copy 'node'), (Join-Path $copy 'app\node_modules\@openmined') | Out-Null
    Copy-Item -LiteralPath (Join-Path $Tree 'node\node.exe') -Destination (Join-Path $copy 'node')
    foreach ($package in '@openmined\psi.js', 'node-gyp-build') {
        Copy-Item -LiteralPath (Join-Path $Tree "app\node_modules\$package") -Destination (Join-Path $copy "app\node_modules\$package") -Recurse
    }
    foreach ($name in $names) {
        $file = Join-Path $copy "$addonFolder\$name"
        if ($placement -eq 'beside-node') { Move-Item -LiteralPath $file -Destination (Join-Path $copy 'node') }
        elseif ($placement -eq 'none') { Remove-Item -LiteralPath $file }
    }
}

foreach ($placement in $placements) {
    Write-Output "=== This machine, runtime files: $placement"
    $copy = Join-Path $Scratch $placement
    & (Join-Path $copy 'node\node.exe') (Join-Path $checkFolder 'loaded-modules.mjs') $copy 2>&1 | ForEach-Object { "$_" }
    Write-Output "exit code $LASTEXITCODE"
}

# A container on the host's own kernel needs an image of the host's build.
$build = [Environment]::OSVersion.Version.Build
$tag = switch ($build) { 26100 { 'ltsc2025' } 20348 { 'ltsc2022' } default { $null } }
if ($null -eq $tag) {
    Write-Output "No Nano Server image is known here for Windows build $build, so the container part did not run."
    exit 0
}
$image = 'alcove-vc-runtime-probe'
Set-Content -LiteralPath (Join-Path $Scratch 'Dockerfile') -Value "FROM mcr.microsoft.com/windows/nanoserver:$tag", 'COPY . C:/probe'
docker build --tag $image $Scratch 2>&1 | ForEach-Object { "$_" }
if ($LASTEXITCODE -ne 0) {
    Write-Output "docker build exited with code $LASTEXITCODE, so the container part did not run."
    exit 0
}
Write-Output '=== Nano Server: runtime files in System32 (none when it says File Not Found)'
docker run --rm $image cmd /c 'dir /b C:\Windows\System32\msvcp140*.dll C:\Windows\System32\vcruntime140*.dll' 2>&1 | ForEach-Object { "$_" }
Write-Output '=== Nano Server: node.exe --version'
docker run --rm $image C:\probe\none\node\node.exe --version 2>&1 | ForEach-Object { "$_" }
Write-Output "exit code $LASTEXITCODE"
foreach ($placement in $placements) {
    Write-Output "=== Nano Server, runtime files: $placement"
    docker run --rm $image "C:\probe\$placement\node\node.exe" C:\probe\check\loaded-modules.mjs "C:\probe\$placement" 2>&1 | ForEach-Object { "$_" }
    Write-Output "exit code $LASTEXITCODE"
}
exit 0
