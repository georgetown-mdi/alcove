# Installs or uninstalls the MSI silently and checks what that left, as
# native_package.yaml runs it on a Windows runner:
#
#   smoke.ps1 install <msi> [-PerMachine]
#   smoke.ps1 uninstall <msi> [-PerMachine]
#
# Installing checks that Windows Installer registered the product in the scope
# asked for and not in the other, with one uninstall entry, and that a PATH
# extended with the scope's own finds alcove.exe in the scope's folder, and
# leaves the calling session's PATH extended. It checks that the scope's Start
# menu, and not the other's, has an entry that runs alcove serve in the home
# folder. Uninstalling checks that the folder, the PATH entry, the Start-menu
# entry and every registration are gone. A failure prints what the msiexec log
# says of the scope and where the registrations are.

param(
    [Parameter(Mandatory)] [ValidateSet('install', 'uninstall')] [string] $Action,
    [Parameter(Mandatory)] [string] $Msi,
    [switch] $PerMachine
)

$ErrorActionPreference = 'Stop'

if ($PerMachine) {
    $scope = 'Machine'
    $folder = Join-Path $env:ProgramFiles 'Alcove'
}
else {
    $scope = 'User'
    $folder = Join-Path $env:LOCALAPPDATA 'Programs\Alcove'
}

function Get-ScopePath {
    [Environment]::GetEnvironmentVariable('Path', $scope)
}

# Under the runner's elevated account, Windows Installer writes the uninstall
# entry under HKLM for a per-user install too, so the product registration, not
# that entry, shows the scope.
$productKeys = @{
    User    = 'HKCU:\Software\Microsoft\Installer\Products'
    Machine = 'HKLM:\SOFTWARE\Classes\Installer\Products'
}
$uninstallKeys = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
    'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall'

$menuEntries = @{
    User    = Join-Path ([Environment]::GetFolderPath('Programs')) 'Alcove console.lnk'
    Machine = Join-Path ([Environment]::GetFolderPath('CommonPrograms')) 'Alcove console.lnk'
}

function Get-AlcoveKey([string[]] $Path, [string] $NameValue) {
    Get-ChildItem -Path $Path -ErrorAction SilentlyContinue |
        Where-Object { $_.GetValue($NameValue) -eq 'Alcove' } |
        ForEach-Object { $_.Name }
}

function Stop-WithScope([string] $Message) {
    if (Test-Path -LiteralPath $log) {
        Write-Host "What $log says of the scope:"
        Select-String -LiteralPath $log -Pattern 'MSI_LUA', '(PROPERTY CHANGE|Property\([CS]\)): .*\b(ALLUSERS|MSIINSTALLPERUSER|INSTALLFOLDER|Privileged)\b' |
            ForEach-Object { Write-Host "  $($_.Line)" }
    }
    Write-Host 'Registrations named Alcove:'
    @(Get-AlcoveKey $productKeys.Values 'ProductName') + @(Get-AlcoveKey $uninstallKeys 'DisplayName') |
        ForEach-Object { Write-Host "  $_" }
    throw $Message
}

$log = Join-Path ([IO.Path]::GetTempPath()) "alcove-$Action-$scope.log"
$verb = if ($Action -eq 'install') { '/i' } else { '/x' }
$arguments = "$verb `"$Msi`" /qn /norestart /l*v `"$log`""
if ($Action -eq 'install' -and $PerMachine) { $arguments += ' ALLUSERS=1' }
$run = Start-Process msiexec.exe -ArgumentList $arguments -Wait -PassThru
if ($run.ExitCode -ne 0) {
    if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Tail 80 }
    Stop-WithScope "msiexec $arguments exited with code $($run.ExitCode)."
}

$entries = @(Get-AlcoveKey $uninstallKeys 'DisplayName')
if ($Action -eq 'install') {
    foreach ($place in $productKeys.Keys) {
        $products = @(Get-AlcoveKey $productKeys[$place] 'ProductName')
        $wanted = if ($place -eq $scope) { 1 } else { 0 }
        if ($products.Count -ne $wanted) { Stop-WithScope "The $scope install left $($products.Count) products named Alcove in $($productKeys[$place]), expected $wanted." }
    }
    if ($entries.Count -ne 1) { Stop-WithScope "The install left $($entries.Count) uninstall entries named Alcove, expected 1." }
    $env:Path += ";$(Get-ScopePath)"
    $expected = Join-Path $folder 'alcove.exe'
    $found = (Get-Command alcove -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
    if ($found -ne $expected) { Stop-WithScope "PATH finds alcove at '$found', expected '$expected'. The $scope PATH is: $(Get-ScopePath)" }
    foreach ($place in $menuEntries.Keys) {
        $present = Test-Path -LiteralPath $menuEntries[$place]
        if ($present -ne ($place -eq $scope)) { Stop-WithScope "The $scope install: $($menuEntries[$place]) is $(if ($present) { 'there' } else { 'missing' })." }
    }
    $entry = (New-Object -ComObject WScript.Shell).CreateShortcut($menuEntries[$scope])
    $start = [Environment]::ExpandEnvironmentVariables($entry.WorkingDirectory)
    if ($entry.TargetPath -ne $expected -or $entry.Arguments -ne 'serve' -or $start -ne $env:USERPROFILE) {
        Stop-WithScope "The Start-menu entry runs '$($entry.TargetPath)' '$($entry.Arguments)' in '$start', expected '$expected' 'serve' in '$env:USERPROFILE'."
    }
    Write-Output "Installed in the $scope scope: PATH finds $found, the Start-menu entry runs it, and the uninstall entry is $entries"
}
else {
    $registrations = @(Get-AlcoveKey $productKeys.Values 'ProductName') + $entries
    if ($registrations.Count -ne 0) { Stop-WithScope "The uninstall left $($registrations.Count) registrations named Alcove." }
    if (Test-Path -LiteralPath $folder) {
        Get-ChildItem -LiteralPath $folder -Recurse -Force | Select-Object -First 20 -ExpandProperty FullName
        Stop-WithScope "The uninstall left $folder."
    }
    $left = "$(Get-ScopePath)" -split ';' | Where-Object { $_.TrimEnd('\') -eq $folder }
    if ($left) { Stop-WithScope "The uninstall left $left on the $scope PATH." }
    $left = $menuEntries.Values | Where-Object { Test-Path -LiteralPath $_ }
    if ($left) { Stop-WithScope "The uninstall left $left." }
    Write-Output "Uninstalled: nothing is left of $folder"
}
