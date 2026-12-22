# Builds alcove.exe from alcove.c into dist\ beside this script, with the
# Visual Studio C compiler vswhere finds. Run from any folder:
#
#   pwsh -NoProfile -File native\windows\launcher\build.ps1
#
# /MT links the C runtime statically, so the launcher needs no Visual C++
# redistributable on the machine it is installed on.

$ErrorActionPreference = 'Stop'

$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
if (-not (Test-Path $vswhere)) {
    throw "vswhere.exe was not found at $vswhere. Install Visual Studio or its Build Tools with the C++ x64 tools."
}
$vs = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vs) {
    throw 'No Visual Studio install with the C++ x64 tools was found. Install Visual Studio or its Build Tools with the C++ x64 tools.'
}

Import-Module (Join-Path $vs 'Common7\Tools\Microsoft.VisualStudio.DevShell.dll')
Enter-VsDevShell -VsInstallPath $vs -SkipAutomaticLocation -DevCmdArguments '-arch=x64 -host_arch=x64' | Out-Null

$source = Join-Path $PSScriptRoot 'alcove.c'
$output = Join-Path $PSScriptRoot 'dist'
New-Item -ItemType Directory -Force -Path $output | Out-Null

Push-Location $output
try {
    & cl.exe /nologo /W4 /WX /O2 /MT /guard:cf /utf-8 /DUNICODE /D_UNICODE $source /Fealcove.exe /link /SUBSYSTEM:CONSOLE /GUARD:CF /DYNAMICBASE /NXCOMPAT /CETCOMPAT
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
finally {
    Pop-Location
}
Write-Output (Join-Path $output 'alcove.exe')
