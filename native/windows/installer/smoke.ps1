# Installs or uninstalls the MSI silently and checks what that left, as
# native_package.yaml runs it on a Windows runner:
#
#   smoke.ps1 install <msi> [-PerMachine]
#   smoke.ps1 uninstall <msi> [-PerMachine]
#
# Installing checks that the MSI registered one uninstall entry and that a PATH
# extended with the scope's own finds alcove.exe in the scope's folder, and
# leaves the calling session's PATH extended. Uninstalling checks that the
# folder, the PATH entry and the uninstall entry are gone.

param(
    [Parameter(Mandatory)] [ValidateSet('install', 'uninstall')] [string] $Action,
    [Parameter(Mandatory)] [string] $Msi,
    [switch] $PerMachine
)

$ErrorActionPreference = 'Stop'

if ($PerMachine) {
    $scope = 'Machine'
    $hive = 'HKLM:'
    $folder = Join-Path $env:ProgramFiles 'Alcove'
}
else {
    $scope = 'User'
    $hive = 'HKCU:'
    $folder = Join-Path $env:LOCALAPPDATA 'Programs\Alcove'
}

function Get-ScopePath {
    [Environment]::GetEnvironmentVariable('Path', $scope)
}

function Get-UninstallEntry {
    Get-ChildItem "$hive\Software\Microsoft\Windows\CurrentVersion\Uninstall" -ErrorAction SilentlyContinue |
        Where-Object { $_.GetValue('DisplayName') -eq 'Alcove' }
}

$log = Join-Path ([IO.Path]::GetTempPath()) "alcove-$Action-$scope.log"
$verb = if ($Action -eq 'install') { '/i' } else { '/x' }
$arguments = "$verb `"$Msi`" /qn /norestart /l*v `"$log`""
if ($Action -eq 'install' -and $PerMachine) { $arguments += ' ALLUSERS=1' }
$run = Start-Process msiexec.exe -ArgumentList $arguments -Wait -PassThru
if ($run.ExitCode -ne 0) {
    if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Tail 80 }
    throw "msiexec $arguments exited with code $($run.ExitCode)."
}

$entries = @(Get-UninstallEntry)
if ($Action -eq 'install') {
    if ($entries.Count -ne 1) { throw "The install left $($entries.Count) uninstall entries named Alcove in $hive, expected 1." }
    $env:Path += ";$(Get-ScopePath)"
    $expected = Join-Path $folder 'alcove.exe'
    $found = (Get-Command alcove -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
    if ($found -ne $expected) { throw "PATH finds alcove at '$found', expected '$expected'. The $scope PATH is: $(Get-ScopePath)" }
    Write-Output "Installed: PATH finds $found"
}
else {
    if ($entries.Count -ne 0) { throw "The uninstall left $($entries.Count) uninstall entries named Alcove in $hive." }
    if (Test-Path -LiteralPath $folder) {
        Get-ChildItem -LiteralPath $folder -Recurse -Force | Select-Object -First 20 -ExpandProperty FullName
        throw "The uninstall left $folder."
    }
    $left = "$(Get-ScopePath)" -split ';' | Where-Object { $_.TrimEnd('\') -eq $folder }
    if ($left) { throw "The uninstall left $left on the $scope PATH." }
    Write-Output "Uninstalled: nothing is left of $folder"
}
