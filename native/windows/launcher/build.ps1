# Builds alcove.exe from alcove.c and alcove.rc into dist\ beside this script,
# with the Visual Studio C compiler vswhere finds and the MSI's version, which
# scripts\build-native-windows-msi.mjs prints, so it needs Node.js. Run from any
# folder:
#
#   pwsh -NoProfile -File native\windows\launcher\build.ps1
#
# /MT links the C runtime statically, so the launcher needs no Visual C++
# redistributable on the machine it is installed on. The libraries the folder
# dialog needs load only when it is shown: a process that has user32.dll gets no
# console event as Windows logs off or shuts down.

$ErrorActionPreference = 'Stop'

# Before the developer shell, which can put Visual Studio's own Node.js on PATH.
$version = & node (Join-Path $PSScriptRoot '..\..\..\scripts\build-native-windows-msi.mjs') --print-version
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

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
$resource = Join-Path $PSScriptRoot 'alcove.rc'
$output = Join-Path $PSScriptRoot 'dist'
New-Item -ItemType Directory -Force -Path $output | Out-Null

Push-Location $output
try {
    Set-Content -LiteralPath 'alcove-version.h' -Encoding ascii -Value @(
        "#define ALCOVE_VERSION_NUMBERS $($version -replace '\.', ','),0"
        "#define ALCOVE_VERSION_TEXT `"$version`""
    )
    & rc.exe /nologo /i . /fo alcove.res $resource
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    & cl.exe /nologo /W4 /WX /O2 /MT /guard:cf /utf-8 /DUNICODE /D_UNICODE $source /Fealcove.exe /link /SUBSYSTEM:CONSOLE /GUARD:CF /DYNAMICBASE /NXCOMPAT /CETCOMPAT /DELAYLOAD:ole32.dll /DELAYLOAD:shell32.dll /DELAYLOAD:user32.dll ole32.lib shell32.lib user32.lib uuid.lib delayimp.lib alcove.res
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
finally {
    Pop-Location
}
Write-Output (Join-Path $output 'alcove.exe')
