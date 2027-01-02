# Checks that the installed alcove starts Windows' own programs by their full
# paths, as native_package.yaml runs it on a Windows runner, in Windows
# PowerShell, whose Add-Type builds a program:
#
#   program-paths-smoke.ps1 <install folder>
#
# It runs alcove in a folder holding stand-ins named icacls.exe, whoami.exe,
# powershell.exe and smbclient.exe, each of which leaves a file beside itself
# when it runs, and fails when one did. What alcove prints shows that a command
# got as far as each program:
#
# - making a signing key narrows its access list, with whoami and icacls;
# - loading one whose access list grants another account names that grant, read
#   with PowerShell;
# - loading it where PowerShell is held to its constrained language, so that its
#   reading fails, names the grant in other words, read with icacls and whoami;
# - loading it from a folder with a curly quote in its name names the grant as
#   PowerShell reads it;
# - doctor probe on this machine's own file server finds no smbclient;
# - doctor mount on a folder on a drive letter this machine does not have says
#   that this session has no such drive (it starts no program).
#
# It sets a machine-wide variable and removes it: run it only on a machine that
# is thrown away.

param([Parameter(Mandatory)] [string] $Install)

$ErrorActionPreference = 'Stop'

$standIns = 'icacls.exe', 'whoami.exe', 'powershell.exe', 'smbclient.exe'
$folder = Join-Path ([IO.Path]::GetTempPath()) ('alcove programs ' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$alcove = Join-Path $Install 'alcove.exe'
$lockdown = '__PSLockdownPolicy'

function Get-Ran {
    Get-ChildItem -LiteralPath $folder -Filter '*.ran' | ForEach-Object { $_.Name }
}

function Invoke-Alcove([int] $ExpectedExitCode, [string] $ExpectedText, [string[]] $Arguments) {
    # Windows PowerShell makes an error of each line a program writes to
    # standard error, which must not end the script.
    $ErrorActionPreference = 'Continue'
    $printed = (& $alcove @Arguments 2>&1 | ForEach-Object { "$_" }) -join "`n"
    $code = $LASTEXITCODE
    $shown = "alcove $($Arguments -join ' ')"
    if ($code -ne $ExpectedExitCode) { throw "$shown exited with code $code, expected ${ExpectedExitCode}:`n$printed" }
    if (-not $printed.Contains($ExpectedText)) { throw "$shown did not print '$ExpectedText':`n$printed" }
    Write-Host "$shown printed '$ExpectedText'"
}

New-Item -ItemType Directory -Path $folder | Out-Null
Push-Location -LiteralPath $folder
try {
    $source = @'
public static class AlcoveStandIn {
    public static void Main() {
        System.IO.File.WriteAllText(System.Reflection.Assembly.GetExecutingAssembly().Location + ".ran", "");
    }
}
'@
    $built = Join-Path $folder $standIns[0]
    Add-Type -TypeDefinition $source -OutputAssembly $built -OutputType ConsoleApplication
    foreach ($name in $standIns | Select-Object -Skip 1) {
        Copy-Item -LiteralPath $built -Destination (Join-Path $folder $name)
    }
    foreach ($name in $standIns) {
        & (Join-Path $folder $name)
        if (-not (Test-Path -LiteralPath (Join-Path $folder "$name.ran"))) {
            throw "The stand-in $name left no file when it ran."
        }
    }
    Remove-Item -Path (Join-Path $folder '*.ran')

    # Printed and not required: where it is False, a bare name would pass too.
    & (Join-Path $Install 'node\node.exe') -e "require('node:child_process').spawnSync('whoami')"
    Write-Host "Node started the stand-in for the bare name whoami: $(@(Get-Ran).Count -gt 0)"
    Remove-Item -Path (Join-Path $folder '*.ran')

    $key = Join-Path $folder 'signing-key.json'
    $fingerprint = @('signing', 'fingerprint', '--identity-file', $key)
    Invoke-Alcove 0 'Made your signing key' ($fingerprint + @('--identity', 'Smoke Test Agency'))

    # The Guests group by its SID, since its name differs by language.
    & (Join-Path $env:SystemRoot 'System32\icacls.exe') $key /grant '*S-1-5-32-546:(R)' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "icacls exited with code $LASTEXITCODE." }
    Invoke-Alcove 0 'has ACL entries granting read access to other users' $fingerprint
    try {
        [Environment]::SetEnvironmentVariable($lockdown, '4', 'Machine')
        Invoke-Alcove 0 'has ACL entries granting access to other users' $fingerprint
    }
    finally {
        [Environment]::SetEnvironmentVariable($lockdown, $null, 'Machine')
    }

    # A move within a volume keeps the access list. U+2019 is a quotation mark
    # to PowerShell.
    $quoted = Join-Path $folder "Sam$([char] 0x2019)s files"
    New-Item -ItemType Directory -Path $quoted | Out-Null
    Move-Item -LiteralPath $key -Destination $quoted
    $moved = @('signing', 'fingerprint', '--identity-file', (Join-Path $quoted 'signing-key.json'))
    Invoke-Alcove 0 'has ACL entries granting read access to other users' $moved

    $letter = [char[]] (81..90) | Where-Object { -not [IO.Directory]::Exists("${_}:\") } | Select-Object -First 1
    Invoke-Alcove 69 'this session has no drive' @('doctor', 'mount', "${letter}:\folder")

    $env:SMB_SERVER = '127.0.0.1'
    $env:SMB_SHARE = 'none'
    $env:SMB_USER = 'nobody'
    $env:SMB_PASS = 'example-password'
    Invoke-Alcove 69 'smbclient is not available' @('doctor', 'probe')

    $ran = @(Get-Ran)
    if ($ran.Count -gt 0) { throw "alcove started a stand-in: $($ran -join ', ')" }
    Write-Host "alcove started none of the stand-ins: $($standIns -join ', ')"
}
finally {
    Pop-Location
    Remove-Item -LiteralPath $folder -Recurse -Force -ErrorAction Continue
}
# Actions ends the step with the last program's exit code, which doctor probe's
# is, unless the script sets its own.
exit 0
