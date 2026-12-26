# Installs the MSI as an account without administrator rights, runs alcove
# --version as it and uninstalls, as native_package.yaml runs it on a Windows
# runner, whose own account is an administrator:
#
#   standard-account-smoke.ps1 <msi> <version>
#
# It makes a local account with a password made here and never printed, and
# starts itself again as that account with -AsAccount. That process fails when
# its token names the Administrators group, enabled or not, or is above medium
# integrity. smoke.ps1 checks the install and the uninstall, and prints the
# msiexec exit code and the lines of its log that name the cause when either
# fails. A failure names the part it was in.
#
# It changes the machine: run it only on one that is thrown away.

param(
    [Parameter(Mandatory)] [string] $Msi,
    [Parameter(Mandatory)] [string] $Version,
    [switch] $AsAccount
)

$ErrorActionPreference = 'Stop'

function Assert-NothingPerMachine {
    $folder = Join-Path $env:ProgramFiles 'Alcove'
    if (Test-Path -LiteralPath $folder) { throw "The install made $folder." }
    $onPath = "$([Environment]::GetEnvironmentVariable('Path', 'Machine'))" -split ';' | Where-Object { $_ -match '\\Alcove\\?$' }
    if ($onPath) { throw "The install put $onPath on the machine's PATH." }
}

function Invoke-AsAccount {
    $smoke = Join-Path $PSScriptRoot 'smoke.ps1'

    $script:part = "checking the account's rights"
    # By its full path: Git for Windows has a whoami of its own.
    $groups = "$(& (Join-Path $env:SystemRoot 'System32\whoami.exe') /groups /fo csv /nh)"
    if ($LASTEXITCODE -ne 0) { throw "whoami /groups exited with code $LASTEXITCODE." }
    $integrity = [regex]::Match($groups, 'S-1-16-\d+').Value
    Write-Host "Running as $([Environment]::UserName), integrity level $integrity, with the profile $env:USERPROFILE"
    if ($groups -match 'S-1-5-32-544\b') { throw 'The account is in the Administrators group.' }
    if ($integrity -ne 'S-1-16-8192') { throw "The process has integrity level '$integrity', expected medium, S-1-16-8192." }

    $script:part = 'the install'
    & $smoke install $Msi | Write-Host
    Assert-NothingPerMachine

    $script:part = 'running alcove --version'
    $printed = "$(alcove --version)".Trim()
    if ($LASTEXITCODE -ne 0) { throw "alcove --version exited with code $LASTEXITCODE and printed '$printed'." }
    if ($printed -ne $Version) { throw "alcove --version printed '$printed', expected '$Version'." }
    Write-Host "alcove --version prints $printed"

    $script:part = 'the uninstall'
    & $smoke uninstall $Msi | Write-Host
}

function Start-AsNewAccount {
    $script:part = 'making the account'
    $name = 'alcove-standard'
    $bytes = New-Object byte[] 24
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    # The suffix has each kind of character a password policy may ask for.
    $password = ConvertTo-SecureString ([Convert]::ToBase64String($bytes) + 'aA1!') -AsPlainText -Force
    New-LocalUser -Name $name -Password $password | Out-Null
    # The Users group, which may log on to a server. New-LocalUser adds none.
    Add-LocalGroupMember -SID 'S-1-5-32-545' -Member $name

    $script:part = 'preparing the machine for the account'
    $shared = Join-Path $env:SystemDrive 'alcove-standard-account'
    New-Item -ItemType Directory -Path $shared | Out-Null
    icacls.exe $shared /grant "${name}:(OI)(CI)RX" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "icacls exited with code $LASTEXITCODE." }
    $sharedMsi = Join-Path $shared 'alcove.msi'
    Copy-Item -LiteralPath $Msi -Destination $sharedMsi
    Copy-Item -LiteralPath $PSCommandPath, (Join-Path $PSScriptRoot 'smoke.ps1') -Destination $shared
    # Windows Server may refuse an install by a standard account where this
    # policy is unset (advisory). 0 allows it, as desktop Windows does.
    $policy = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\Installer'
    if (-not (Test-Path -Path $policy)) { New-Item -Path $policy -Force | Out-Null }
    Write-Host "The DisableMSI policy was '$((Get-Item -Path $policy).GetValue('DisableMSI'))' (empty: not set). Setting it to 0."
    Set-ItemProperty -Path $policy -Name DisableMSI -Value 0 -Type DWord

    $script:part = 'starting a process as the account'
    Write-Host "The Secondary Logon service, which starts it, is $((Get-Service seclogon).Status), start type $((Get-Service seclogon).StartType)."
    $start = New-Object Diagnostics.ProcessStartInfo
    $start.FileName = (Get-Command pwsh.exe -CommandType Application | Select-Object -First 1).Source
    $copy = Join-Path $shared (Split-Path -Leaf $PSCommandPath)
    $start.Arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$copy`" `"$sharedMsi`" `"$Version`" -AsAccount"
    $start.WorkingDirectory = $shared
    $start.UserName = $name
    $start.Domain = $env:COMPUTERNAME
    $start.Password = $password
    # With the profile loaded and no environment given, Windows gives the
    # process the account's own environment, not the runner's.
    $start.LoadUserProfile = $true
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $process = [Diagnostics.Process]::Start($start)

    $script:part = "the account's process"
    # An arbitrary limit, above smoke.ps1's on each msiexec and under the
    # workflow step's own.
    $minutes = 7
    $deadline = [DateTime]::UtcNow.AddMinutes($minutes)
    $errors = $process.StandardError.ReadToEndAsync()
    $line = $process.StandardOutput.ReadLineAsync()
    while ($line.Wait([Math]::Max(0, [int] ($deadline - [DateTime]::UtcNow).TotalMilliseconds)) -and $null -ne $line.Result) {
        Write-Host "  $($line.Result)"
        $line = $process.StandardOutput.ReadLineAsync()
    }
    $ended = $process.WaitForExit([Math]::Max(0, [int] ($deadline - [DateTime]::UtcNow).TotalMilliseconds))
    if (-not $ended) { taskkill.exe /T /F /PID $process.Id | Out-Null }
    if ($errors.Wait(5000) -and $errors.Result) { Write-Host "Its error output:`n$($errors.Result)" }
    if (-not $ended) { throw "It was still running after $minutes minutes, and was stopped. Its last line above shows how far it came." }
    if ($process.ExitCode -ne 0) {
        throw "It exited with code $($process.ExitCode) (0x$('{0:X8}' -f $process.ExitCode)). Its lines above say which part failed; with no lines, Windows did not start it properly."
    }
}

$part = 'starting'
try {
    if ($AsAccount) { Invoke-AsAccount } else { Start-AsNewAccount }
}
catch {
    $cause = $_.Exception.GetBaseException()
    $code = if ($cause -is [ComponentModel.Win32Exception]) { " (Windows error $($cause.NativeErrorCode))" }
    Write-Host "FAILED in ${part}: $($cause.Message)$code"
    exit 1
}
Write-Host $(if ($AsAccount) { 'Installed, ran and uninstalled.' } else { 'The per-user install works for an account without administrator rights.' })
