<#
.SYNOPSIS
    Makes a network file-drop folder usable by Alcove running in Docker or
    Podman, and prints the docker lines that run Alcove over it.

.DESCRIPTION
    Docker cannot open a mapped drive (Z:\Exchange) or a network path
    (\\fileserver\exchange). It can mount the share itself, as a named volume.
    This script makes that volume and never starts Alcove. It:

      1. Works out the server and share behind the folder you see in File
         Explorer, and asks you to confirm them. If your partner named two
         folders, it takes both in the one run.
      2. Asks for the username and password the share accepts, and checks the
         share from inside a throwaway container.
      3. Makes a volume for the share and checks Alcove can work over it.
      4. Prints the lines for you to run: the console, and the exchange on
         its own for a scheduled task.

    It shows each command it runs, with the password hidden. It asks before it
    downloads the Alcove image, before it writes test files to the shared
    folder, and before it replaces a volume. It installs nothing on Windows.

    A copy from an Alcove release runs that release's image, named by its
    digest. A copy from anywhere else stops before it runs anything.

    Docker takes the share password as a mount option, so it is on a command
    line while the volume is made, where monitoring on a managed PC can record
    it, and stays in cleartext in the volume's settings. Use an account scoped
    to this share, and retire it afterwards. See the passwords page.

.PARAMETER DropPath
    The shared folder, as File Explorer shows it. With two folders, the one
    your partner writes into. Asked for when it is not given.

.PARAMETER OutboundPath
    With two folders, the one you write into.

.PARAMETER VolumeName
    A volume name of your own, in place of the one made from the share, or from
    the two folders of a pair on one share.

.PARAMETER CaFile
    A certificate authority file for a network that inspects HTTPS. The console
    line then mounts it read-only and names it in NODE_EXTRA_CA_CERTS.

.PARAMETER Dialect
    The SMB version to use, when the volume will not mount without one.

.LINK
    https://github.com/georgetown-mdi/alcove/blob/main/support/windows-network-filedrop/troubleshooting.md

.LINK
    https://github.com/georgetown-mdi/alcove/blob/main/support/windows-network-filedrop/passwords.md

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\Setup-AlcoveFileDrop.ps1

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\Setup-AlcoveFileDrop.ps1 -DropPath 'Z:\Exchange\from-partner' -OutboundPath 'Z:\Exchange\to-partner'

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\Setup-AlcoveFileDrop.ps1 -Server fs-04.agency.gov -Share 'exchange$' -SubPath dropbox
#>

[CmdletBinding()]
param(
    [string] $DropPath,
    [string] $OutboundPath,
    [string] $Username,
    [string] $Domain,
    [string] $Server,
    [string] $Share,
    [string] $SubPath,
    [ValidateSet('', 'SMB3', 'SMB2', 'NT1')]
    [string] $Dialect = '',
    [string] $VolumeName = '',
    [string] $CaFile = '',
    [switch] $SkipVolumeTest,
    [switch] $SkipConfirm,
    # For the Pester suites and the VM pass driver: defines the functions and
    # stops before the setup runs.
    [switch] $LoadFunctionsOnly
)

$ErrorActionPreference = 'Stop'

# One fixed name, so that a run clears any copy an earlier run left. Its
# content is a token made for the run, which the volume check compares.
$MarkerName = 'alcove-setup-check.tmp'

$script:AnnouncedDriveLetters = @()

# Turned on below the -LoadFunctionsOnly guard, so that a caller of the
# functions alone gets no command lines in their output.
$script:ShowSetupCommands = $false

# The volumes this run made, which a check that fails afterwards removes.
$script:SetupVolumesMade = @()

function Write-Head {
    param([string] $Text)
    Write-Host ''
    Write-Host ('=' * 72) -ForegroundColor DarkGray
    Write-Host $Text -ForegroundColor Cyan
    Write-Host ('=' * 72) -ForegroundColor DarkGray
}
function Write-Good { param([string] $T) Write-Host "  OK    $T" -ForegroundColor Green }
function Write-Bad  { param([string] $T) Write-Host "  FAIL  $T" -ForegroundColor Red }
function Write-Warn { param([string] $T) Write-Host "  WARN  $T" -ForegroundColor Yellow }
function Write-Note { param([string] $T) Write-Host "        $T" -ForegroundColor Yellow }
function Write-Info { param([string] $T) Write-Host "        $T" }

function Read-YesNoAnswer {
    <#  A yes-or-no question, put again for any other answer. -DefaultYes is
        what an empty answer means. #>
    param(
        [Parameter(Mandatory = $true)][string] $Prompt,
        [switch] $DefaultYes
    )

    while ($true) {
        $answer = Read-Host $Prompt
        if (-not $answer -or -not $answer.Trim()) { return [bool] $DefaultYes }
        if ($answer -match '^\s*(y|yes)\s*$') { return $true }
        if ($answer -match '^\s*(n|no)\s*$') { return $false }
        Write-Note 'Answer y or n.'
    }
}

function Split-TextToWidth {
    <#  Text as lines that fit the block Write-Note and Write-Info indent to. #>
    param([string] $Text, [int] $Width = 66)

    $lines = @()
    $line = ''
    foreach ($word in @($Text -split '\s+' | Where-Object { $_ })) {
        if (-not $line) { $line = $word }
        elseif (($line.Length + 1 + $word.Length) -gt $Width) {
            $lines += $line
            $line = $word
        } else { $line = "$line $word" }
    }
    if ($line) { $lines += $line }
    return , $lines
}

function Hide-Secret {
    <#  The text with the password removed. Docker masks "password=" only as
        far as the next comma, so its own masking is not enough. #>
    param([string] $Text, [string] $Secret)
    if ([string]::IsNullOrEmpty($Text) -or [string]::IsNullOrEmpty($Secret)) { return $Text }
    return $Text.Replace($Secret, '<password removed>')
}

function ConvertTo-PastedArgument {
    <#  A value in the single quotes that make PowerShell take it as it is.
        EscapeSingleQuotedStringContent also doubles the curly quotes, which
        PowerShell reads as quotes and a Windows folder name can hold. #>
    param([string] $Value)

    return "'" + [Management.Automation.Language.CodeGeneration]::EscapeSingleQuotedStringContent($Value) + "'"
}

function Show-SetupCommand {
    <#  Prints a command about to run, with the password removed from a
        volume's options word. The password is not searched for elsewhere:
        marking a name equal to it would show what it is. #>
    param([Parameter(Mandatory = $true)][string[]] $Words)

    if (-not $script:ShowSetupCommands) { return }
    $shown = foreach ($word in $Words) {
        if ($word.StartsWith('o=')) {
            $word = $word -replace '(?<=,password=).*?(?=,(?:domain|vers|uid)=|$)', '<password removed>'
        }
        if ($word -match '^[A-Za-z0-9_./:=@\\-]+$') { $word } else { ConvertTo-PastedArgument -Value $word }
    }
    Write-Host "  > $($shown -join ' ')" -ForegroundColor DarkGray
}

function Invoke-Docker {
    <#  Shows and runs one engine command. Returns whether it ran at all, its
        combined output, and its exit code: 127 with Ran = $false where the
        engine is not on this PC.

        Under 'Stop', Windows PowerShell 5.1 turns a native program's
        redirected stderr into a terminating error, so the preference is
        relaxed around the call. Each stderr line's message is read off its
        record, because ToString() on an empty one gives a type name. The
        arguments come as one array, so that "-v" is not read as -Verbose. #>
    param(
        [Parameter(Mandatory = $true)][string[]] $DockerArgs,
        [string] $Engine = 'docker'
    )

    if ([string]::IsNullOrWhiteSpace($Engine) -or -not (Get-Command $Engine -ErrorAction SilentlyContinue)) {
        $named = $Engine
        if ([string]::IsNullOrWhiteSpace($named)) { $named = '(no engine)' }
        return @{ Ran = $false; Output = "$named is not a command on this PC."; ExitCode = 127 }
    }

    Show-SetupCommand -Words (@($Engine) + $DockerArgs)
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $windowEncoding = $null
    try {
        # The engine answers in UTF-8, and PowerShell reads a program's output
        # in the window's code page. That cannot be set without a console or in
        # a constrained language session, which read it as they would anyway.
        try {
            $windowEncoding = [Console]::OutputEncoding
            [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
        } catch { $windowEncoding = $null }
        $lines = & $Engine @DockerArgs 2>&1 | ForEach-Object {
            if ($_ -is [System.Management.Automation.ErrorRecord]) { [string] $_.Exception.Message }
            else { "$_" }
        }
        return @{ Ran = $true; Output = ($lines -join [Environment]::NewLine); ExitCode = $LASTEXITCODE }
    }
    finally {
        $ErrorActionPreference = $previous
        if ($windowEncoding) { [Console]::OutputEncoding = $windowEncoding }
    }
}

function Get-EngineVersionQuery {
    <#  The question that tells whether an engine answers. Docker's answer also
        names its server's OS and version; podman's template fields differ, so
        it is asked for its bare version. #>
    param([string] $Engine = 'docker')

    if ($Engine -eq 'docker') { return @('version', '--format', '{{.Server.Os}} {{.Server.Version}}') }
    return @('version')
}

function Test-DockerAnswers {
    <#  Whether the engine answers the version query. #>
    param([string] $Engine = 'docker')

    return ((Invoke-Docker -Engine $Engine -DockerArgs (Get-EngineVersionQuery -Engine $Engine)).ExitCode -eq 0)
}

function Find-SetupEngine {
    <#  docker first, podman second, each counting only when it answers, so
        that a Docker Desktop not started yet is not chosen over a podman that
        works. Returns @{ Engine; Output }: the engine and what its version
        query printed, or an empty Engine and what the first one said. #>

    $said = ''
    foreach ($candidate in @('docker', 'podman')) {
        $answer = Invoke-Docker -Engine $candidate -DockerArgs (Get-EngineVersionQuery -Engine $candidate)
        if ($answer.ExitCode -eq 0) { return @{ Engine = $candidate; Output = $answer.Output } }
        if ($answer.Ran -and -not $said) { $said = $answer.Output }
    }
    return @{ Engine = ''; Output = $said }
}

function Test-Elevated {
    try {
        $id = [Security.Principal.WindowsIdentity]::GetCurrent()
        return (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole(
            [Security.Principal.WindowsBuiltInRole]::Administrator)
    } catch { return $false }
}

function Get-DialectMountVersion {
    <#  The "vers=" mount option for a -Dialect name. smbclient's SMB3 is
        3.1.1, so the mount asks for the version the checks used. #>
    param([string] $Dialect)

    $versMap = @{ 'SMB3' = '3.1.1'; 'SMB2' = '2.1'; 'NT1' = '1.0' }
    return $versMap[$Dialect]
}

function Get-SetupEngineLabel {
    <#  The engine's name as the operator knows it. #>
    param([string] $Engine = 'docker')

    if ($Engine -eq 'podman') { return 'Podman' }
    return 'Docker'
}

function Write-StartEngine {
    <#  How to start the engine, for every message about one not answering. #>
    param([string] $Engine = 'docker')

    if ($Engine -eq 'podman') {
        Write-Note 'Start the Podman machine with "podman machine start", and run'
        Write-Note 'this script again.'
        return
    }
    Write-Note 'Start Docker Desktop, wait for the whale icon to stop animating,'
    Write-Note 'and run this script again.'
}

function Write-DoctorOutcome {
    <#  What to read after the doctor's own lines, by its exit code. Those lines
        explain 0, 78 and 69, which add only a pointer here. #>
    param(
        [Parameter(Mandatory = $true)][int] $ExitCode,
        [string] $Engine = 'docker'
    )

    if ($ExitCode -eq 0) { return }
    Write-Host ''
    if ($ExitCode -ge 125) {
        $label = Get-SetupEngineLabel -Engine $Engine
        Write-Bad "$label could not start the container (exit $ExitCode)."
        Write-Note 'Nothing was tested; the message above says why.'
        Write-Note "If it says $label is not running:"
        Write-StartEngine -Engine $Engine
        return
    }
    switch ($ExitCode) {
        78 {
            Write-Info 'The troubleshooting page explains each of these in more detail:'
            Write-Info 'https://github.com/georgetown-mdi/alcove/blob/main/support/windows-network-filedrop/troubleshooting.md'
        }
        69 {
            Write-Info 'Follow the ACTION line above, then run this again.'
        }
        64 {
            Write-Bad 'The checks refused a value they were given, so nothing was tested.'
            Write-Note 'The line above names the value. SMB_SERVER is the server,'
            Write-Note 'SMB_SHARE the share, SMB_PATH the folder within it, and SMB_USER'
            Write-Note 'the username; correct the one it names and run this again.'
            Write-Note 'Any other name is a value this script set, not one you typed:'
            Write-Note 'report it as a problem with this script.'
        }
        default {
            if (-not (Test-DockerAnswers -Engine $Engine)) {
                Write-Bad "$(Get-SetupEngineLabel -Engine $Engine) stopped during the checks."
                Write-StartEngine -Engine $Engine
                return
            }
            Write-Bad "The checks ended with exit $ExitCode, which this script does not know."
            Write-Note 'Nothing was established about your file drop. Look for a newer'
            Write-Note 'copy of this script wherever you downloaded it.'
        }
    }
}

# ==========================================================================
# The image
# ==========================================================================

function Test-SetupImageStamp {
    <#  Whether a digest is one a release stamped, and not the placeholder. #>
    param([string] $Digest)

    return [bool]($Digest -cmatch '^sha256:[0-9a-f]{64}$')
}

function Get-SetupRegistryLabel {
    <#  The registry a repository or reference is on, as the operator knows
        it. #>
    param([string] $Repository)

    $registry = ($Repository -split '/', 2)[0]
    if ($registry -eq 'docker.io') { return 'Docker Hub' }
    return $registry
}

function Get-SetupRepositoryCandidates {
    <#  The repositories to try, in order, from ALCOVE_IMAGE_REGISTRY: unset,
        Docker Hub and then ghcr.io; set, that one alone, so an organisation
        that approved one registry is kept to it. Returns @{ Ok; Repositories },
        having said why when the value names neither. #>
    param(
        [Parameter(Mandatory = $true)][string] $DockerHubRepository,
        [Parameter(Mandatory = $true)][string] $GhcrRepository,
        [string] $Choice = $env:ALCOVE_IMAGE_REGISTRY
    )

    switch -CaseSensitive ("$Choice") {
        '' { return @{ Ok = $true; Repositories = @($DockerHubRepository, $GhcrRepository) } }
        'docker.io' { return @{ Ok = $true; Repositories = @($DockerHubRepository) } }
        'ghcr.io' { return @{ Ok = $true; Repositories = @($GhcrRepository) } }
    }
    Write-Bad "ALCOVE_IMAGE_REGISTRY is set to '$($Choice -replace '[\x00-\x1f\x7f]', ' ')',"
    Write-Note 'which is not a registry this script downloads from. Set it to'
    Write-Note 'docker.io or ghcr.io to use that registry alone, or remove it to'
    Write-Note 'try Docker Hub first and ghcr.io if that fails.'
    return @{ Ok = $false; Repositories = @() }
}

function Test-SetupPullMismatch {
    <#  Whether a failed download's output says the registry sent something
        other than the digest asked for. Best effort: the phrases have not
        been seen from a real engine refusing a mismatched image, and wording
        they miss is treated as an ordinary failed download -- whose fallback
        still runs only the pinned digest. #>
    param([string] $Output)

    return [bool]($Output -match 'did not match|digest mismatch|verification failed|unexpected commit digest')
}

function Find-SetupImage {
    <#  The pinned image's reference in the first of -Repositories that has
        it, or nothing, having said why. One on this PC is used as it is.
        Otherwise it asks, and then downloads: the next registry is tried only
        on a failed download, never on a mismatch, which is reported. #>
    param(
        [Parameter(Mandatory = $true)][string[]] $Repositories,
        [Parameter(Mandatory = $true)][string] $Digest,
        [string] $Engine = 'docker'
    )

    foreach ($repository in $Repositories) {
        $reference = "$repository@$Digest"
        if ((Invoke-Docker -Engine $Engine -DockerArgs @('image', 'inspect', $reference)).ExitCode -eq 0) {
            return $reference
        }
    }

    Write-Host 'The Alcove image is not on this PC. The checks and the exchange both'
    Write-Host 'run in it. It is a few hundred megabytes, so the download can take'
    Write-Host 'several minutes with nothing on screen.'
    if (-not (Read-YesNoAnswer -Prompt 'Download it now? [Y/n]' -DefaultYes)) {
        Write-Note 'Nothing was downloaded, and nothing about your file drop was tested.'
        Write-Note 'Run this script again when you want to download the image.'
        return
    }
    $label = Get-SetupEngineLabel -Engine $Engine
    for ($index = 0; $index -lt $Repositories.Count; $index++) {
        $reference = "$($Repositories[$index])@$Digest"
        $pull = Invoke-Docker -Engine $Engine -DockerArgs @('pull', '--quiet', $reference)
        if ($pull.ExitCode -eq 0) { return $reference }

        $registry = Get-SetupRegistryLabel -Repository $Repositories[$index]
        Write-Host ''
        Write-Host $pull.Output
        if (Test-SetupPullMismatch -Output $pull.Output) {
            Write-Host ''
            Write-Bad "$registry sent an image that does not match the pinned digest."
            Write-Note 'Nothing was run, and no other registry was tried: the image'
            Write-Note 'that arrived is not the one this script names. Send the'
            Write-Note 'message above to whoever in your organisation distributes'
            Write-Note 'Alcove. The troubleshooting page:'
            Write-Info 'https://github.com/georgetown-mdi/alcove/blob/main/support/windows-network-filedrop/troubleshooting.md'
            return
        }
        if ($index + 1 -lt $Repositories.Count) {
            Write-Warn "Could not download from $registry; downloading the same image from $(Get-SetupRegistryLabel -Repository $Repositories[$index + 1]) instead."
        }
    }

    Write-Host ''
    Write-Bad 'Could not fetch the Alcove image the checks run in.'
    if ($Repositories.Count -gt 1) {
        Write-Note 'Both Docker Hub and ghcr.io were tried.'
    } else {
        Write-Note "ALCOVE_IMAGE_REGISTRY is set to $(($Repositories[0] -split '/', 2)[0]), so no other registry was tried."
    }
    Write-Note 'Nothing about your file drop has been tested yet -- this is'
    Write-Note "$label being unable to reach its registry. A corporate proxy"
    Write-Note 'intercepting HTTPS is the usual cause. The troubleshooting page'
    Write-Note 'covers it under "The image download fails with a certificate'
    Write-Note 'error" and, if the registry refused the request, "The image'
    Write-Note 'download is refused":'
    Write-Info 'https://github.com/georgetown-mdi/alcove/blob/main/support/windows-network-filedrop/troubleshooting.md'
    Write-Info ''
    Write-Info 'The checks run in the same image as the exchange itself, so'
    Write-Info "nothing will run until $label can fetch it."
    return
}

# ==========================================================================
# The credentials and the volume
# ==========================================================================

function Read-ShareCredential {
    <#  The account the container signs in to the share with. -Username and
        -Domain are answers already in hand; -DomainSupplied says an empty
        domain is one of them. Returns @{ Username; Domain; Password }, or
        nothing for an answer that cannot be used, having said why. #>
    param(
        [string] $Username = '',
        [string] $Domain = '',
        [switch] $DomainSupplied
    )

    Write-Host 'These are the credentials the CONTAINER will use to reach the share.'
    Write-Host 'It cannot borrow your Windows sign-in, so it needs a username and'
    Write-Host 'password of its own.'
    Write-Host ''
    Write-Warn 'Prefer an account scoped to this share, or one you are prepared to'
    Write-Note 'retire. The password is kept in cleartext in the volume metadata'
    Write-Note 'and is put on a command line while the volume is created.'
    Write-Note 'Do not use a domain administrator account, and do not use one whose'
    Write-Note 'password protects anything else you care about.'
    Write-Info ''
    Write-Info 'See the passwords page, "Where the password ends up".'
    Write-Host ''

    if (-not $Username) { $Username = Read-Host 'Username' }
    if (-not $DomainSupplied) {
        $Domain = Read-Host 'Domain (press Enter if you do not have one)'
    }
    if ($Username -match '^(.+?)\\(.+)$') {
        if (-not $Domain) { $Domain = $Matches[1] }
        $Username = $Matches[2]
        Write-Note "Using domain '$Domain' and username '$Username'."
    }
    if (-not $Username.Trim()) {
        Write-Bad 'No username entered.'
        Write-Note 'The container signs in to the share with a username of its own.'
        Write-Note 'Run this again and enter one.'
        return
    }

    $securePass = Read-Host 'Password' -AsSecureString
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePass)
    # PtrToStringAuto reads UTF-8 off Windows and cuts the password short there.
    try   { $plainPass = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }

    if ([string]::IsNullOrEmpty($plainPass)) {
        Write-Bad 'No password entered.'
        Write-Note 'If you never type a password when opening this folder in Explorer,'
        Write-Note 'Windows signs you in automatically and this approach may not work at'
        Write-Note 'all. Read the troubleshooting page, "The share never asks for a'
        Write-Note 'password", first.'
        return
    }

    # Docker takes the mount options as one comma-separated string with no way to
    # escape a comma. Said now, because the failure text would show the rest of
    # the password.
    if ($plainPass.Contains(',')) {
        Write-Bad 'That password contains a comma, which a volume cannot take.'
        Write-Note 'Mount options are separated by commas, so the password is cut off at'
        Write-Note 'the first one and the mount fails with "invalid argument". There is'
        Write-Note 'no way to quote or escape it, here or by hand.'
        Write-Info ''
        Write-Info 'Use an account whose password has no comma. The troubleshooting'
        Write-Info 'page has a ready-made request for one, under "What to ask your'
        Write-Info 'IT department for".'
        return
    }

    if ($plainPass -ne $plainPass.TrimStart()) {
        Write-Warn 'That password begins with a space.'
        Write-Note 'The credentials file the checks use drops leading spaces, so it will'
        Write-Note 'be tried without one and reported as a wrong password. If the checks'
        Write-Note 'below say LOGON_FAILURE, that is why, and it is not your mistake.'
    }

    return @{ Username = $Username; Domain = $Domain; Password = $plainPass }
}

function Get-ShareLocation {
    <#  A share and the folder within it, as a volume's device option names
        them: //server/share[/folder]. #>
    param(
        [Parameter(Mandatory = $true)][string] $Server,
        [Parameter(Mandatory = $true)][string] $Share,
        [string] $SubPath = ''
    )

    if ($SubPath) { return "//$Server/$Share/$SubPath" }
    return "//$Server/$Share"
}

function Get-VolumeOnPc {
    <#  What this PC has under a volume name: @{ Exists; IsShare; Location }.

        Existence comes from the volume list, not from the inspection's exit
        code: an inspection that fails for any other reason would otherwise
        read as "no such volume". The template holds no quotes, because Windows
        PowerShell strips them from a native command line.

        Nothing, having said why, when the volumes cannot be listed. #>
    param([Parameter(Mandatory = $true)][string] $VolumeName, [string] $Engine = 'docker')

    $listed = Invoke-Docker -Engine $Engine -DockerArgs @('volume', 'ls', '--quiet')
    if ($listed.ExitCode -ne 0) {
        Write-Bad 'The volumes on this PC could not be listed.'
        Write-Host ''
        Write-Host $listed.Output
        Write-Host ''
        Write-Note "If the message above says $(Get-SetupEngineLabel -Engine $Engine) is not running:"
        Write-StartEngine -Engine $Engine
        return
    }
    if (@($listed.Output -split '\r?\n' | Where-Object { $_.Trim() -eq $VolumeName }).Count -eq 0) {
        return @{ Exists = $false; IsShare = $false; Location = '' }
    }
    $existing = Invoke-Docker -Engine $Engine -DockerArgs @('volume', 'inspect', '--format',
        '{{.Driver}} {{.Options.type}} {{.Options.device}}', $VolumeName)
    if ($existing.ExitCode -eq 0 -and $existing.Output.Trim() -match '^local cifs(?: (.*))?$') {
        return @{ Exists = $true; IsShare = $true; Location = ([string] $Matches[1]).Trim() }
    }
    return @{ Exists = $true; IsShare = $false; Location = '' }
}

function Get-ShareVolumeName {
    <#  The name made from a location: alcove-, up to 40 characters of the
        location, and the first 8 hex digits of its SHA-256. The digits keep
        two locations apart whose readable parts match. Case is dropped first,
        as a file server drops it, so one share gives one name on every run. #>
    param([Parameter(Mandatory = $true)][string] $Location)

    $key = $Location.ToLowerInvariant()
    $readable = ($key -creplace '[^a-z0-9_.-]+', '-') -creplace '^[-_.]+|[-_.]+$', ''
    if ($readable.Length -gt 40) {
        $readable = $readable.Substring($readable.Length - 40) -creplace '^[-_.]+', ''
    }
    # This class also works where Windows is set to allow only FIPS algorithms.
    $sha256 = New-Object System.Security.Cryptography.SHA256CryptoServiceProvider
    $hash = $sha256.ComputeHash([Text.Encoding]::UTF8.GetBytes($key))
    $digits = -join ($hash[0..3] | ForEach-Object { $_.ToString('x2') })
    if (-not $readable) { return "alcove-$digits" }
    return "alcove-$readable-$digits"
}

function Select-ShareVolumeName {
    <#  The volume name for a share when -VolumeName gives none: alcove-sync
        where that volume is on this PC for the same share, and otherwise the
        name made from -NamedFrom, or from the share without it. Nothing when
        the volumes cannot be listed. #>
    param(
        [Parameter(Mandatory = $true)][string] $Location,
        [string] $NamedFrom = '',
        [string] $Engine = 'docker'
    )

    $held = Get-VolumeOnPc -VolumeName 'alcove-sync' -Engine $Engine
    if (-not $held) { return }
    if ($held.IsShare -and $held.Location -eq $Location) { return 'alcove-sync' }
    if (-not $NamedFrom) { $NamedFrom = $Location }
    return (Get-ShareVolumeName -Location $NamedFrom)
}

function Get-VolumeMountVersion {
    <#  The vers= a network-share volume's options state, or an empty string.
        The options hold the share password, so nothing else of them leaves
        this function. #>
    param([Parameter(Mandatory = $true)][string] $VolumeName, [string] $Engine = 'docker')

    $options = Invoke-Docker -Engine $Engine -DockerArgs @('volume', 'inspect', '--format',
        '{{.Options.o}}', $VolumeName)
    if ($options.ExitCode -eq 0 -and $options.Output -match '(?:^|,)vers=([^,\s]+)') { return $Matches[1] }
    return ''
}

function New-ShareVolume {
    <#  Makes the volume that mounts //Server/Share[/SubPath]. A volume of that
        name that is not a network share is refused. One that is, is replaced
        only on a yes, and a no keeps a volume of the same share and stops at
        one made for another. An empty answer is a no, except for a volume of
        the same share that does not state the -MountVersion asked for.

        Returns $true when the volume is there to be mounted, and $false when
        the reason it is not has been printed. #>
    param(
        [Parameter(Mandatory = $true)][string] $VolumeName,
        [Parameter(Mandatory = $true)][string] $Server,
        [Parameter(Mandatory = $true)][string] $Share,
        [string] $SubPath = '',
        [Parameter(Mandatory = $true)][string] $Username,
        [string] $Password = '',
        [string] $Domain = '',
        [string] $MountVersion = '',
        [string] $Engine = 'docker'
    )

    $device = Get-ShareLocation -Server $Server -Share $Share -SubPath $SubPath

    # Alcove runs in the container as uid 1000, and a Windows file server gives
    # the mount no owner to read. Without uid and gid, every write is refused.
    # They come last, so that a backslash at the end of the domain does not
    # meet the quote Windows PowerShell may put after the options.
    $opts = "username=$Username,password=$Password"
    if ($Domain)       { $opts = "$opts,domain=$Domain" }
    if ($MountVersion) { $opts = "$opts,vers=$MountVersion" }
    $opts = "$opts,uid=1000,gid=1000"

    $held = Get-VolumeOnPc -VolumeName $VolumeName -Engine $Engine
    if (-not $held) { return $false }
    if ($held.Exists) {
        if (-not $held.IsShare) {
            Write-Bad "A volume called '$VolumeName' already exists and was not"
            Write-Note 'made by this script -- it is not a network-share volume. It has'
            Write-Note 'been left alone; removing it could destroy data belonging to'
            Write-Note 'something else on this PC.'
            Write-Info ''
            Write-Info 'Run this script again with -VolumeName <another-name>, or remove'
            Write-Info "that volume yourself if you are certain: $Engine volume rm $VolumeName"
            return $false
        }
        $sameShare = (-not $held.Location -or $held.Location -eq $device)
        if (-not $sameShare) {
            Write-Warn "The volume '$VolumeName' was made for the share $($held.Location)."
            Write-Note "Replacing it with one for $device stops anything"
            Write-Note 'that uses it for the other share.'
        }
        $question = "Replace the volume '$VolumeName'? [y/N]"
        $versionDiffers = $false
        if ($sameShare -and $MountVersion) {
            $heldVersion = Get-VolumeMountVersion -VolumeName $VolumeName -Engine $Engine
            $versionDiffers = $heldVersion -ne $MountVersion
        }
        if ($versionDiffers) {
            $has = 'sets none'
            if ($heldVersion) { $has = "has $heldVersion" }
            $question = "Replace the volume '$VolumeName'? [Y/n]"
            Write-Host "The volume '$VolumeName' for this share is already on this PC, and"
            Write-Host "its SMB version differs: it $has, and this run asks for $MountVersion."
            Write-Host 'Replace it to use the version you asked for.'
        } elseif ($sameShare) {
            Write-Host "The volume '$VolumeName' for this share is already on this PC."
            Write-Host 'Replace it if the username or password has changed.'
        }
        if (-not (Read-YesNoAnswer -Prompt $question -DefaultYes:$versionDiffers)) {
            if ($sameShare) {
                Write-Good "Using the volume '$VolumeName' as it is."
                return $true
            }
            Write-Note 'The volume was left as it is. To make another for this share, run'
            Write-Note 'this script again without -VolumeName, or with a different name.'
            return $false
        }
        # docker volume create on a name in use exits 0 and keeps the old
        # options, so the volume is removed first.
        $removed = Invoke-Docker -Engine $Engine -DockerArgs @('volume', 'rm', $VolumeName)
        if ($removed.ExitCode -ne 0) {
            Write-Bad "Could not replace the existing '$VolumeName' volume."
            Write-Host ''
            Write-Host (Hide-Secret -Text $removed.Output -Secret $Password)
            Write-Host ''
            Write-Note 'A container is probably still using it. Stop any exchange that is'
            Write-Note "running, then try again: $Engine ps"
            return $false
        }
        Write-Info "Replaced the existing '$VolumeName' volume."
    }

    Write-Host "Creating volume '$VolumeName' for $device"
    $create = Invoke-Docker -Engine $Engine -DockerArgs @(
        'volume', 'create', '--driver', 'local',
        '--opt', 'type=cifs', '--opt', "device=$device", '--opt', "o=$opts",
        $VolumeName)
    if ($create.ExitCode -ne 0) {
        Write-Bad 'Could not create the volume.'
        Write-Host ''
        Write-Host (Hide-Secret -Text $create.Output -Secret $Password)
        return $false
    }
    $script:SetupVolumesMade = @($script:SetupVolumesMade) + $VolumeName
    Write-Good 'Volume created. It is mounted the first time it is used.'
    return $true
}

function Remove-SetupVolumes {
    <#  Removes the volumes this run made, after a check that failed. One it
        was told to keep is left alone. #>
    param([string] $Engine = 'docker')

    foreach ($name in @($script:SetupVolumesMade)) {
        Invoke-Docker -Engine $Engine -DockerArgs @('volume', 'rm', $name) | Out-Null
    }
    $script:SetupVolumesMade = @()
}

# ==========================================================================
# Path resolution: Explorer-visible path -> real server, share, subdirectory
# ==========================================================================

function Get-NetUseRemoteName {
    <#  The UNC root `net use` reports for a drive letter, or $null. For a
        letter it does not hold, `net use` writes to standard error, which
        'Stop' turns into the throw caught here. #>
    param([string] $Letter)

    Show-SetupCommand -Words @('net', 'use', "${Letter}:")
    try {
        $netUse = & net use "${Letter}:" 2>$null
        if ($LASTEXITCODE -eq 0) {
            foreach ($line in $netUse) {
                if ($line -match '\\\\[^\s]+') { return $Matches[0] }
            }
        }
    } catch { }

    return $null
}

function Resolve-MappedDrive {
    <#  The UNC root a drive letter maps to, or $null. Which of the three ways
        works varies with the Windows version and how the drive was mapped. All
        three see only this sign-in's drives, so an elevated window does not
        see the ones you mapped as yourself. #>
    param([string] $Letter)

    try {
        $psd = Get-PSDrive -Name $Letter -ErrorAction SilentlyContinue
        if ($psd -and $psd.DisplayRoot -and $psd.DisplayRoot -like '\\*') {
            return $psd.DisplayRoot
        }
    } catch { }

    try {
        $conn = Get-CimInstance -ClassName Win32_NetworkConnection -ErrorAction SilentlyContinue |
                Where-Object { $_.LocalName -eq "${Letter}:" }
        if ($conn -and $conn.RemoteName) { return $conn.RemoteName }
    } catch { }

    return (Get-NetUseRemoteName -Letter $Letter)
}

function Get-DriveKind {
    <#  'Fixed', 'Removable', 'Network', 'Absent' or 'Unknown' for a drive
        letter. #>
    param([string] $Letter)

    try {
        $info = New-Object IO.DriveInfo("${Letter}:")
        switch ($info.DriveType) {
            'Fixed'           { return 'Fixed' }
            'Removable'       { return 'Removable' }
            'Network'         { return 'Network' }
            'Ram'             { return 'Fixed' }
            'CDRom'           { return 'Removable' }
            'NoRootDirectory' { return 'Absent' }
            default           { return 'Unknown' }
        }
    } catch { }

    if (Test-Path -LiteralPath "${Letter}:\") { return 'Unknown' }
    return 'Absent'
}

function Resolve-DropPath {
    <#  Classify the path the user sees in Explorer: Kind = Local, Network with
        Server, Share and SubPath, or Unknown with a Reason. RetypingWillNotHelp
        marks a reason that another path does not answer.

        A DFS path is not resolved, because Windows gives no reliable way to
        read its target here. The confirmation step covers it. #>
    param([string] $Raw)

    # Windows accepts either slash; the patterns below see one.
    $p = $Raw.Trim().Trim('"').Replace('/', '\').TrimEnd('\')
    if (-not $p) { return @{ Kind = 'Unknown'; Reason = 'Empty path' } }

    # --- the \\?\ and \\.\ device prefixes --------------------------------
    if ($p -match '^\\\\[\?\.]\\UNC\\(.*)$') { $p = "\\$($Matches[1])" }
    elseif ($p -match '^\\\\[\?\.]\\(.*)$')  { $p = $Matches[1] }

    # --- drive letter -----------------------------------------------------
    if ($p -match '^([A-Za-z]):($|\\.*$)') {
        $letter = $Matches[1]
        $rest   = $Matches[2].TrimStart('\')

        $unc  = Resolve-MappedDrive -Letter $letter
        $kind = Get-DriveKind -Letter $letter

        if (-not $unc) {
            if ($kind -eq 'Fixed' -or $kind -eq 'Removable') {
                return @{ Kind = 'Local'; LocalPath = $p }
            }

            # Either the letter is not there at all, or it is a network drive
            # this session cannot see. Neither is a local folder.
            if (Test-Elevated) {
                return @{ Kind = 'Unknown'
                          RetypingWillNotHelp = $true
                          Reason = "This window is running as Administrator, and an elevated session cannot see the drive letters you mapped as yourself -- ${letter}: is invisible here even if File Explorer shows it. Close this window, open PowerShell normally, and run the script again" }
            }
            if ($kind -eq 'Network') {
                return @{ Kind = 'Unknown'
                          Reason = "${letter}: is a network drive but Windows will not say what it maps to. Run 'net use' in this window and pass the answer with -Server and -Share" }
            }
            return @{ Kind = 'Unknown'
                      Reason = "There is no ${letter}: drive on this PC. If it is a network drive that is not connected right now, open it in File Explorer first, then run the script again" }
        }
        # Once per letter, since a pair of folders is often on one drive.
        if ($script:AnnouncedDriveLetters -notcontains $letter.ToUpperInvariant()) {
            $script:AnnouncedDriveLetters += $letter.ToUpperInvariant()
            Write-Good "${letter}: is mapped to $unc"
        }
        $p = if ($rest) { "$unc\$rest" } else { $unc }
    }

    # --- UNC naming a server but no share ---------------------------------
    if ($p -match '^\\\\([^\\]+)$') {
        return @{ Kind = 'Unknown'
                  Reason = "'$Raw' names the server '$($Matches[1])' but no share. Include the share as well, as in \\$($Matches[1])\exchange" }
    }

    # --- UNC --------------------------------------------------------------
    if ($p -match '^\\\\([^\\]+)\\([^\\]+)($|\\.*$)') {
        return @{ Kind    = 'Network'
                  Server  = $Matches[1]
                  Share   = $Matches[2]
                  SubPath = $Matches[3].TrimStart('\').Replace('\', '/')
                  Unc     = "\\$($Matches[1])\$($Matches[2])"
                  Full    = $p }
    }

    # --- plain local path -------------------------------------------------
    if ($p -match '^[A-Za-z]:') { return @{ Kind = 'Local'; LocalPath = $p } }

    return @{ Kind = 'Unknown'; Reason = "Could not interpret '$Raw'" }
}

function Get-RendezvousFolderName {
    <#  The shared folder's name as you and your partner know it, which the
        console puts in the invitation: the last segment of the path, or the
        share's own name at its root. Empty for a drive root, which has no
        name a partner could match. #>
    param(
        [string] $Path = '',
        [string] $Share = '',
        [string] $SubPath = ''
    )

    $source = if ($Share) { if ($SubPath) { $SubPath } else { $Share } } else { $Path }
    $segments = @($source -split '[\\/]+' | Where-Object { $_ })
    if ($segments.Count -eq 0) { return '' }
    $name = $segments[-1].Trim()
    # What a drive root comes down to.
    if ($name -match '^[A-Za-z]:$') { return '' }
    return $name
}

# ==========================================================================
# The folders, their mounts, and the lines to run
# ==========================================================================

function Read-SharedFolder {
    <#  A folder as the operator gave it, resolved: @{ Kind; Name } with
        Server, Share, SubPath and WindowsPath for a network one, or LocalPath
        for one on this PC. Nothing, having said why, for a path it could not
        use. #>
    param([string] $Path)

    $resolved = Resolve-DropPath -Raw $Path
    if ($resolved.Kind -eq 'Local') {
        return @{ Kind = 'Local'; LocalPath = $resolved.LocalPath
                  Name = (Get-RendezvousFolderName -Path $resolved.LocalPath) }
    }
    if ($resolved.Kind -eq 'Network') {
        return @{ Kind = 'Network'; Server = $resolved.Server; Share = $resolved.Share
                  SubPath = $resolved.SubPath; WindowsPath = $resolved.Full
                  Name = (Get-RendezvousFolderName -Share $resolved.Share -SubPath $resolved.SubPath) }
    }
    Write-Bad 'Could not use that path.'
    Write-Host ''
    foreach ($line in (Split-TextToWidth -Text "$($resolved.Reason).")) { Write-Note $line }
    if (-not $resolved.RetypingWillNotHelp) {
        Write-Info ''
        Write-Info 'Enter it as a drive letter path (Z:\Exchange) or a network path'
        Write-Info '(\\server\share\folder). Copy it from the Explorer address bar.'
    }
}

function Get-FolderLocation {
    <#  Where a folder is, in the one form the script compares and names by. #>
    param([Parameter(Mandatory = $true)][hashtable] $Folder)

    if ($Folder.Kind -eq 'Local') { return $Folder.LocalPath.Replace('\', '/') }
    return (Get-ShareLocation -Server $Folder.Server -Share $Folder.Share -SubPath $Folder.SubPath)
}

function Get-NamingLocation {
    <#  What the names of a run are made from: the folder's location, or both
        locations of a pair, since another pair may sit under the same parent.
        The line feed between them is in no path. #>
    param([Parameter(Mandatory = $true)][hashtable[]] $Folders)

    return (@($Folders | ForEach-Object { Get-FolderLocation -Folder $_ }) -join "`n")
}

function Get-PairProblem {
    <#  Why two folders cannot be the pair of one exchange, by the console's
        rules for a pair, or an empty string. #>
    param([Parameter(Mandatory = $true)][hashtable[]] $Folders)

    $first = (Get-FolderLocation -Folder $Folders[0]).TrimEnd('/') + '/'
    $second = (Get-FolderLocation -Folder $Folders[1]).TrimEnd('/') + '/'
    $anyCase = [StringComparison]::OrdinalIgnoreCase
    if ($first.StartsWith($second, $anyCase) -or $second.StartsWith($first, $anyCase)) {
        return 'The two folders are the same, or one is inside the other. Give two separate folders, side by side.'
    }
    if (-not $Folders[0].Name -or -not $Folders[1].Name -or $Folders[0].Name -eq $Folders[1].Name) {
        return 'The two folders need names of their own that differ, because the invitation tells your partner each name. Rename one, or give a named folder in place of a drive.'
    }
    return ''
}

function Get-FolderMounts {
    <#  The mounts that reach one folder or a pair, each @{ Kind; Target } with
        where it comes from. Sets each folder's Mount, and its Within: the
        folder's path inside that mount, or nothing.

        Two folders on one share take one mount of the folder that holds both,
        so the container reaches everything in that folder. Otherwise the
        second has a mount of its own at /rendezvous-out. #>
    param([Parameter(Mandatory = $true)][hashtable[]] $Folders)

    $first = $Folders[0]
    if ($Folders.Count -eq 2 -and $first.Kind -eq 'Network' -and $Folders[1].Kind -eq 'Network' -and
        $first.Server -eq $Folders[1].Server -and $first.Share -eq $Folders[1].Share) {
        $firstParts = @($first.SubPath -split '/' | Where-Object { $_ })
        $secondParts = @($Folders[1].SubPath -split '/' | Where-Object { $_ })
        $common = 0
        while ($common -lt $firstParts.Count -and $common -lt $secondParts.Count -and
            $firstParts[$common] -eq $secondParts[$common]) { $common++ }
        $mount = @{ Kind = 'Network'; Target = '/rendezvous'; Server = $first.Server; Share = $first.Share
                    SubPath = (@($firstParts | Select-Object -First $common) -join '/') }
        $first.Within = '/' + (@($firstParts | Select-Object -Skip $common) -join '/')
        $Folders[1].Within = '/' + (@($secondParts | Select-Object -Skip $common) -join '/')
        $first.Mount = $mount
        $Folders[1].Mount = $mount
        return $mount
    }

    $target = '/rendezvous'
    foreach ($folder in $Folders) {
        $mount = @{ Kind = $folder.Kind; Target = $target; Source = $folder.LocalPath
                    Server = $folder.Server; Share = $folder.Share; SubPath = $folder.SubPath }
        $folder.Within = ''
        $folder.Mount = $mount
        $target = '/rendezvous-out'
        $mount
    }
}

function Join-CommandLine {
    <#  The parts of one command as the lines to copy, each but the last ending
        in the backtick that continues it. #>
    param([Parameter(Mandatory = $true)][string[]] $Parts)

    for ($i = 0; $i -lt $Parts.Count; $i++) {
        $line = '    ' + $Parts[$i]
        if ($i -eq 0) { $line = '  ' + $Parts[$i] }
        if ($i -lt $Parts.Count - 1) { $line += ' `' }
        $line
    }
}

function Get-MountParts {
    <#  The -v parts both printed commands share: the work folder, the input
        folder read-only, and the shared folder or folders. #>
    param(
        [Parameter(Mandatory = $true)][hashtable[]] $Mounts,
        [Parameter(Mandatory = $true)][string] $WorkFolder,
        [Parameter(Mandatory = $true)][string] $InputFolder
    )

    '-v ' + (ConvertTo-PastedArgument -Value "${WorkFolder}:/work")
    '-v ' + (ConvertTo-PastedArgument -Value "${InputFolder}:/input:ro")
    foreach ($mount in $Mounts) {
        # A drive root is resolved to "E:", which leaves -v an empty field.
        $source = $mount.Source -replace '^([A-Za-z]):$', '$1:\'
        '-v ' + (ConvertTo-PastedArgument -Value "${source}:$($mount.Target)")
    }
}

function Get-ConsoleCommandLines {
    <#  The command that starts the console, as lines to copy.

        A folder's name is passed even when it is empty: without the variable
        the console names the folder after its mount point, a name no partner
        could match. The registry and digest make the commands the console
        shows name the image this PC has. The console keeps a pasted SFTP
        credential in JOB_SFTP_CREDENTIAL_DIR, whose default is on the root
        --read-only makes unwritable. #>
    param(
        [Parameter(Mandatory = $true)][hashtable[]] $Folders,
        [Parameter(Mandatory = $true)][hashtable[]] $Mounts,
        [Parameter(Mandatory = $true)][string] $WorkFolder,
        [Parameter(Mandatory = $true)][string] $InputFolder,
        [Parameter(Mandatory = $true)][string] $Image,
        [string] $CaFile = '',
        [string] $Engine = 'docker'
    )

    $parts = @("$Engine run --rm -p 127.0.0.1:3000:3000 --env JOB_DATA_ROOT=/work",
        '--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges',
        '--env JOB_SFTP_CREDENTIAL_DIR=/tmp/alcove-sftp-credentials')
    $parts += @(Get-MountParts -Mounts $Mounts -WorkFolder $WorkFolder -InputFolder $InputFolder)
    $variables = @('JOB_RENDEZVOUS', 'JOB_RENDEZVOUS_OUTBOUND')
    for ($i = 0; $i -lt $Folders.Count; $i++) {
        $parts += '--env ' + (ConvertTo-PastedArgument -Value "$($variables[$i])_NAME=$($Folders[$i].Name)")
        if ($Folders[$i].Within) {
            $parts += '--env ' + (ConvertTo-PastedArgument -Value "$($variables[$i])_DIR=/rendezvous$($Folders[$i].Within)")
        }
    }
    if ($CaFile) {
        $parts += '-v ' + (ConvertTo-PastedArgument -Value "${CaFile}:/etc/alcove/ca.pem:ro")
        $parts += '--env NODE_EXTRA_CA_CERTS=/etc/alcove/ca.pem'
    }
    $parts += "--env JOB_IMAGE_REGISTRY=$(($Image -split '/', 2)[0]) --env JOB_IMAGE_DIGEST=$(($Image -split '@', 2)[-1])"
    $parts += "$Image serve"
    return (Join-CommandLine -Parts $parts)
}

function Get-ExchangeCommandLines {
    <#  The command that runs the exchange once, with nobody at the keyboard,
        as lines to copy. --log-file is quoted because Windows PowerShell
        splits an unquoted word that starts with - at its first dot. #>
    param(
        [Parameter(Mandatory = $true)][hashtable[]] $Mounts,
        [Parameter(Mandatory = $true)][string] $WorkFolder,
        [Parameter(Mandatory = $true)][string] $InputFolder,
        [Parameter(Mandatory = $true)][string] $Image,
        [string] $Engine = 'docker'
    )

    $parts = @("$Engine run --rm --network none", '--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges')
    $parts += @(Get-MountParts -Mounts $Mounts -WorkFolder $WorkFolder -InputFolder $InputFolder)
    $parts += $Image
    $parts += "exchange '--log-file=exchange.log' /input/input.csv ./"
    return (Join-CommandLine -Parts $parts)
}

# Everything above defines something; everything below runs the setup.
if ($LoadFunctionsOnly) { return }

# --- Release stamp ---------------------------------------------------------
# The release workflow rewrites the version and digest lines below, whole. A
# copy that still carries a placeholder did not come from a release and refuses
# to run.
$SetupAlcoveVersion = '@@ALCOVE_VERSION@@'
$SetupImageDigest = '@@ALCOVE_IMAGE_DIGEST@@'
$SetupDockerHubRepository = 'docker.io/gumdi/alcove'
$SetupGhcrRepository = 'ghcr.io/georgetown-mdi/alcove'
$SetupReleasesUrl = 'https://github.com/georgetown-mdi/alcove/releases'

$script:ShowSetupCommands = $true

# ==========================================================================
# Preflight
# ==========================================================================
Write-Head 'Alcove file-drop setup'

if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {
    Write-Bad "PowerShell is running in $($ExecutionContext.SessionState.LanguageMode) mode."
    Write-Note 'An application-control policy on this PC (WDAC or AppLocker) has'
    Write-Note 'restricted what scripts may do, and this one needs operations that'
    Write-Note 'are blocked. It cannot run here, and there is nothing you can'
    Write-Note 'change locally to allow it.'
    Write-Info ''
    Write-Info 'Use the Command Prompt version instead, which the same policy'
    Write-Info 'does not reach: see the troubleshooting page, "The script will'
    Write-Info 'not run". Doing it by hand has a Command Prompt form too; the'
    Write-Info 'PowerShell commands there meet this same policy.'
    exit 1
}

if (-not (Test-SetupImageStamp -Digest $SetupImageDigest)) {
    Write-Bad 'This copy of the setup script did not come from a release.'
    Write-Note 'It has no image digest, so it cannot tell'
    Write-Note 'which Alcove image the checks would run in,'
    Write-Note 'and it stops.'
    Write-Info ''
    Write-Info 'A release copy has the digest filled in. Download one from:'
    Write-Info "    $SetupReleasesUrl"
    Write-Info 'or ask whoever in your organisation distributes Alcove for the'
    Write-Info 'copy they approved.'
    exit 1
}
Write-Good "From the Alcove $SetupAlcoveVersion release, which pins the image to"
Write-Info $SetupImageDigest
Write-Info 'Each line below that starts with > is a command this script runs.'

if ($CaFile) {
    if (-not (Test-Path -LiteralPath $CaFile -PathType Leaf)) {
        Write-Bad "There is no file at $CaFile."
        Write-Note 'Give -CaFile the path of the certificate authority file from your'
        Write-Note 'IT department, in PEM form.'
        exit 1
    }
    $CaFile = (Resolve-Path -LiteralPath $CaFile).ProviderPath
}

$repositoryCandidates = Get-SetupRepositoryCandidates `
    -DockerHubRepository $SetupDockerHubRepository -GhcrRepository $SetupGhcrRepository
if (-not $repositoryCandidates.Ok) { exit 1 }

Write-Host 'Checking for Docker or Podman...'
$engineFound = Find-SetupEngine
$containerEngine = $engineFound.Engine
if (-not $containerEngine) {
    $dockerInstalled = $null -ne (Get-Command docker -ErrorAction SilentlyContinue)
    $podmanInstalled = $null -ne (Get-Command podman -ErrorAction SilentlyContinue)
    if (-not $dockerInstalled -and -not $podmanInstalled) {
        Write-Bad 'Neither docker nor podman is installed on this PC.'
        Write-Note 'Install Docker Desktop, start it, and run this again.'
        exit 1
    }
    if ($dockerInstalled) {
        Write-Bad 'Docker is installed but is not answering.'
        Write-StartEngine -Engine 'docker'
        Write-Note '"Access is denied" below means your account is not in the local'
        Write-Note 'docker-users group, which an administrator has to add you to.'
    }
    if ($podmanInstalled) {
        Write-Bad 'Podman is installed but is not answering.'
        Write-StartEngine -Engine 'podman'
    }
    Write-Host ''
    Write-Host $engineFound.Output
    exit 1
}
$engineLabel = Get-SetupEngineLabel -Engine $containerEngine
if ($containerEngine -eq 'docker') {
    $dockerOs = ($engineFound.Output -split '\s+')[0]
    if ($dockerOs -eq 'windows') {
        Write-Bad 'Docker Desktop is in Windows containers mode.'
        Write-Note 'Alcove and these checks are Linux containers. In this mode the'
        Write-Note 'engine answers normally and then every container fails to start.'
        Write-Info ''
        Write-Info 'Right-click the Docker whale icon in the notification area and'
        Write-Info 'choose "Switch to Linux containers...", then run this again.'
        exit 1
    }
    Write-Good "Docker engine $(($engineFound.Output -split '\s+')[1]) is running."
} else {
    Write-Good 'Podman is running.'
}

# Found before the first container, because an image that cannot be fetched
# exits 125 there, and would read as a fault in the share.
$SetupImage = Find-SetupImage -Repositories $repositoryCandidates.Repositories `
    -Digest $SetupImageDigest -Engine $containerEngine
if (-not $SetupImage) { exit 1 }

# ==========================================================================
# Part 1: work out where the shared folder, or the pair, really lives
# ==========================================================================
Write-Head 'Part 1: locating the file drop'

if ($SubPath) { $SubPath = $SubPath.Trim().Replace('\', '/').Trim('/') }

if ($Server -and $Share) {
    $folder = @{ Kind = 'Network'; Server = $Server; Share = $Share; SubPath = $SubPath
                 Name = (Get-RendezvousFolderName -Share $Share -SubPath $SubPath) }
} else {
    $folderAsked = -not $DropPath
    if ($folderAsked) {
        Write-Host 'Enter the file-drop folder exactly as you see it in File Explorer.'
        Write-Host 'Examples:  Z:\Exchange\alcove'
        Write-Host '           \\fileserver.agency.gov\exchange\alcove'
        Write-Host 'If you and your partner agreed on two folders, enter the one your'
        Write-Host 'partner writes into.'
        Write-Host ''
        $DropPath = Read-Host 'File-drop folder'
    }
    $folder = Read-SharedFolder -Path $DropPath
    if (-not $folder) { exit 1 }
    if ($folder.Kind -eq 'Network' -and $PSBoundParameters.ContainsKey('SubPath')) {
        $folder.SubPath = $SubPath
        $folder.Name = Get-RendezvousFolderName -Share $folder.Share -SubPath $SubPath
    }
    if ($folderAsked -and -not $OutboundPath) {
        Write-Host ''
        Write-Host 'If you agreed on two folders, enter the one you write into.'
        Write-Host 'If there is one folder for both of you, press Enter.'
        $OutboundPath = Read-Host 'Folder you write into'
    }
}
$folders = @($folder)
if ($OutboundPath -and $OutboundPath.Trim()) {
    $folder = Read-SharedFolder -Path $OutboundPath
    if (-not $folder) { exit 1 }
    $folders += $folder
    $problem = Get-PairProblem -Folders $folders
    if ($problem) {
        Write-Bad 'These two folders cannot be used together.'
        foreach ($line in (Split-TextToWidth -Text $problem)) { Write-Note $line }
        exit 1
    }
}
$networkFolders = @($folders | Where-Object { $_.Kind -eq 'Network' })
$foldersToConfirm = @($networkFolders | Where-Object { $_.WindowsPath })

foreach ($folder in $folders) {
    Write-Host ''
    if ($folders.Count -eq 2) {
        $whose = 'your partner writes into'
        if ($folder -eq $folders[1]) { $whose = 'you write into' }
        Write-Host "The folder ${whose}:"
    }
    if ($folder.Kind -eq 'Local') {
        Write-Good "$($folder.LocalPath) is on this PC, so it needs no volume."
        if (-not (Test-Path -LiteralPath $folder.LocalPath)) {
            Write-Warn 'It does not exist yet. Create it before you run Alcove.'
        }
        continue
    }
    if ($folder.WindowsPath -and -not (Test-Path -LiteralPath $folder.WindowsPath)) {
        Write-Warn "Windows cannot open $($folder.WindowsPath) either."
        Write-Note 'The checks below will probably fail. Confirm the path opens in'
        Write-Note 'File Explorer before reading too much into what they say.'
    }
    Write-Good "Server:       $($folder.Server)"
    Write-Good "Share:        $($folder.Share)"
    Write-Good "Subdirectory: $(if ($folder.SubPath) { $folder.SubPath } else { '(share root)' })"
}

if ($foldersToConfirm.Count -gt 0 -and -not $SkipConfirm) {
    Write-Host ''
    Write-Host 'Everything below depends on those being right, and one case where'
    Write-Host 'they will not be is a DFS path: it names a namespace rather than a'
    Write-Host 'machine, and the real server, share and folder can all be different.'
    Write-Host 'Windows will tell you -- open the folder in Explorer, right-click,'
    Write-Host 'Properties, and read the DFS tab if there is one.'
    Write-Host ''
    if (-not (Read-YesNoAnswer -Prompt 'Are those correct? [Y/n]' -DefaultYes)) {
        Write-Host ''
        Write-Note 'Run the script again with the real values:'
        Write-Info ''
        Write-Info '    .\Setup-AlcoveFileDrop.ps1 -Server fs-04.agency.gov -Share ''exchange$'' -SubPath dropbox'
        Write-Info ''
        Write-Info 'With two folders, give the real path of the one you write into as'
        Write-Info 'well: -OutboundPath ''\\fs-04.agency.gov\exchange$\to-partner'''
        Write-Info ''
        Write-Info 'See the troubleshooting page, "Reading the real path from'
        Write-Info 'Windows".'
        exit 0
    }
}

$mounts = @(Get-FolderMounts -Folders $folders)
$networkMounts = @($mounts | Where-Object { $_.Kind -eq 'Network' })
$token = [Guid]::NewGuid().ToString('N')
$credentials = @{}
$writeAgreed = $false
# The folders a check left its marker in, which the check of the volume removes.
$foldersMarked = @()

try {
    $env:SMB_DIALECT = $Dialect
    $env:SMB_MARKER  = if ($SkipVolumeTest) { '' } else { $MarkerName }
    $env:SMB_TOKEN   = $token

    foreach ($folder in $networkFolders) {
        # ==================================================================
        # Part 2: credentials, once for each server
        # ==================================================================
        if (-not $credentials.ContainsKey($folder.Server)) {
            Write-Head "Part 2: credentials for the file server $($folder.Server)"
            $credential = Read-ShareCredential -Username $Username -Domain $Domain `
                -DomainSupplied:($PSBoundParameters.ContainsKey('Domain'))
            if (-not $credential) { exit 1 }
            $credentials[$folder.Server] = $credential
        }

        # ==================================================================
        # Part 3: test the share from inside a container
        # ==================================================================
        Write-Head 'Part 3: testing the share from inside a container'
        if (-not $writeAgreed) {
            Write-Host 'The checks write small test files to the shared folder and remove'
            Write-Host 'them. Your partner may see them for a moment.'
            if (-not (Read-YesNoAnswer -Prompt 'Write test files to the shared folder? [Y/n]' -DefaultYes)) {
                Write-Note 'Nothing was written to the shared folder, and no volume was made.'
                exit 0
            }
            $writeAgreed = $true
        }

        $env:SMB_SERVER = $folder.Server
        $env:SMB_SHARE  = $folder.Share
        $env:SMB_PATH   = $folder.SubPath
        while ($true) {
            # The password goes by the variable's name, so this command line
            # does not hold it.
            $credential = $credentials[$folder.Server]
            $env:SMB_USER   = $credential.Username
            $env:SMB_DOMAIN = $credential.Domain
            $env:SMB_PASS   = $credential.Password

            Write-Host "Checking $(Get-FolderLocation -Folder $folder). This takes a moment, and"
            Write-Host 'everything the checks found is printed together when they finish.'
            $probe = Invoke-Docker -Engine $containerEngine -DockerArgs @(
                'run', '--rm',
                '--env', 'SMB_SERVER', '--env', 'SMB_SHARE', '--env', 'SMB_PATH',
                '--env', 'SMB_USER', '--env', 'SMB_DOMAIN', '--env', 'SMB_PASS',
                '--env', 'SMB_DIALECT', '--env', 'SMB_MARKER', '--env', 'SMB_TOKEN',
                $SetupImage, 'doctor', 'probe')
            Write-Host ''
            Write-Host (Hide-Secret -Text $probe.Output -Secret $credential.Password)
            Write-DoctorOutcome -ExitCode $probe.ExitCode -Engine $containerEngine
            if ($probe.ExitCode -eq 0) {
                # The volume takes the account that passed for this share; a
                # later share on the server may need another.
                $folder.Mount.Credential = $credential
                if (-not $SkipVolumeTest) { $foldersMarked += Get-FolderLocation -Folder $folder }
                break
            }
            if ($probe.ExitCode -ne 78) { exit $probe.ExitCode }

            # A wrong password tried again is one more failed sign-in, and a
            # handful of those lock an account out, so no is the default.
            Write-Host ''
            if (-not (Read-YesNoAnswer -Prompt 'Enter the username and password again and run the checks again? [y/N]')) {
                exit 78
            }
            Write-Head "Part 2: credentials for the file server $($folder.Server)"
            $credential = Read-ShareCredential
            if (-not $credential) { exit 1 }
            $credentials[$folder.Server] = $credential
            Write-Head 'Part 3: testing the share from inside a container'
        }
    }

    if ($SkipVolumeTest) {
        Write-Note 'Skipping volume creation as requested.'
        exit 0
    }

    # ======================================================================
    # Part 4: make the volume and check Alcove can work over it
    # ======================================================================
    if ($networkMounts.Count -gt 0) {
        Write-Head 'Part 4: creating the volume'
        if ($Dialect -eq 'NT1') {
            Write-Warn "The $engineLabel VM kernel is built without SMB1, so the mount below"
            Write-Note 'will be refused however well the checks went. -Dialect NT1 is'
            Write-Note 'useful for diagnosis only. If the server speaks nothing newer,'
            Write-Note 'ask IT for a scheduled mirror to a local folder instead -- the'
            Write-Note 'troubleshooting page has the request, under "What to ask'
            Write-Note 'your IT department for".'
        }
    }

    foreach ($mount in $networkMounts) {
        if (-not $VolumeName) {
            $namedFrom = ''
            if ($folders.Count -eq 2 -and $mounts.Count -eq 1) {
                $namedFrom = Get-NamingLocation -Folders $folders
            }
            $mount.Source = Select-ShareVolumeName -Location (Get-FolderLocation -Folder $mount) `
                -NamedFrom $namedFrom -Engine $containerEngine
        } elseif ($mount -eq $networkMounts[0]) {
            $mount.Source = $VolumeName
        } else {
            $mount.Source = "$VolumeName-outbound"
        }
        $credential = $mount.Credential
        $volumeReady = $false
        # No name where the volumes could not be listed to choose one.
        if ($mount.Source) {
            $volumeReady = New-ShareVolume -VolumeName $mount.Source `
                -Server $mount.Server -Share $mount.Share -SubPath $mount.SubPath `
                -Username $credential.Username -Password $credential.Password -Domain $credential.Domain `
                -MountVersion (Get-DialectMountVersion -Dialect $Dialect) -Engine $containerEngine
        }
        if (-not $volumeReady) {
            Remove-SetupVolumes -Engine $containerEngine
            exit 8
        }
    }

    # SMB_MARKER and SMB_TOKEN are still set from part 3, which is what shows
    # that the volume and those checks reached the same folder.
    foreach ($folder in $networkFolders) {
        $volume = $folder.Mount.Source
        $suffix = $folder.Mount.Target.Substring('/rendezvous'.Length)
        Write-Host "Mounting '$volume' and running the checks over it..."
        $test = Invoke-Docker -Engine $containerEngine -DockerArgs @(
            'run', '--rm', '--env', 'SMB_MARKER', '--env', 'SMB_TOKEN',
            '-v', "${volume}:/rendezvous$suffix",
            $SetupImage, 'doctor', 'mount', "/rendezvous$suffix$($folder.Within)")
        $testOut = Hide-Secret -Text $test.Output -Secret $folder.Mount.Credential.Password
        Write-Host ''
        Write-Host $testOut
        if ($test.ExitCode -eq 0) {
            $foldersMarked = @($foldersMarked | Where-Object { $_ -ne (Get-FolderLocation -Folder $folder) })
            continue
        }

        # Docker keeps 125 and above for a container it could not start, which
        # is where a refused mount lands, with the kernel's message in it.
        if ($test.ExitCode -ge 125) {
            Write-Host ''
            Write-Bad 'The volume could not be mounted.'
            if ($containerEngine -eq 'podman' -and $testOut -match 'mount error\(1\): Operation not permitted') {
                Write-Note 'A rootless Podman machine cannot mount a network share. Switch the'
                Write-Note 'machine to rootful, then run this script again:'
                Write-Info ''
                Write-Info '    podman machine stop'
                Write-Info '    podman machine set --rootful'
                Write-Info '    podman machine start'
            }
            elseif ($testOut -match 'invalid argument') {
                Write-Note 'The mount options were malformed. An equals sign or a special'
                Write-Note 'character in the password or the domain is the usual cause.'
            }
            elseif ($testOut -match 'permission denied') {
                Write-Note 'The kernel refused the mount even though the checks in part 3'
                Write-Note 'authenticated. The SMB dialect is the most likely difference:'
                Write-Note 'run again with -Dialect SMB3, and if that fails, -Dialect SMB2.'
            }
            elseif ($testOut -match 'host is down') {
                Write-Note 'The server accepted the connection and then dropped it, which'
                Write-Note 'almost always means it requires a newer SMB dialect than the'
                Write-Note 'mount asked for. Run again with -Dialect SMB3.'
            }
            elseif ($testOut -match 'operation not supported') {
                Write-Note 'The server refused an option the mount asked for -- usually SMB'
                Write-Note 'encryption or signing. Run again with -Dialect SMB3.'
            }
            elseif ($testOut -match 'required key not available') {
                Write-Note "The mount wanted a Kerberos ticket and the $engineLabel VM has none."
                Write-Note 'The server is refusing password authentication. See the'
                Write-Note 'troubleshooting page, "The share never asks for a password".'
            }
            else {
                Write-Note 'The message above says why.'
            }
        } else {
            Write-DoctorOutcome -ExitCode $test.ExitCode -Engine $containerEngine
        }
        if ($script:SetupVolumesMade -notcontains $volume) {
            Write-Info ''
            Write-Info "You kept the volume '$volume' as it was. If its username or"
            Write-Info 'password is out of date, or you are trying a -Dialect it was not made'
            Write-Info 'with, run this script again and answer y when it asks to replace the'
            Write-Info 'volume.'
        }
        Remove-SetupVolumes -Engine $containerEngine
        exit 9
    }
}
finally {
    foreach ($v in 'SMB_SERVER', 'SMB_SHARE', 'SMB_PATH', 'SMB_USER', 'SMB_DOMAIN',
                   'SMB_PASS', 'SMB_DIALECT', 'SMB_MARKER', 'SMB_TOKEN') {
        Remove-Item "env:$v" -ErrorAction SilentlyContinue
    }
    $credential = $null
    $credentials = $null
    foreach ($mount in $networkMounts) { $mount.Credential = $null }
    foreach ($location in $foldersMarked) {
        Write-Info ''
        Write-Info "The test file $MarkerName may still be in"
        Write-Info "$location. Delete it if you do not run this script again."
    }
}

# ==========================================================================
# Done: the lines for the operator to run
# ==========================================================================
$volumeNames = @($networkMounts | ForEach-Object { $_.Source })
# A pair's folders on this PC are named after the pair, also where the volume
# is alcove-sync.
$setupName = if ($mounts[0].Kind -eq 'Network' -and ($folders.Count -eq 1 -or $VolumeName)) {
    $mounts[0].Source
} else {
    Get-ShareVolumeName -Location (Get-NamingLocation -Folders $folders)
}
$workFolder = "$env:USERPROFILE\alcove\$setupName\work"
$inputFolder = "$env:USERPROFILE\alcove\$setupName\input"

Write-Head 'Ready to run an exchange'
foreach ($name in $volumeNames) {
    Write-Host "The volume '$name' is set up and survives reboots."
}
if ($volumeNames.Count -gt 0) {
    Write-Host 'You do not need to run this script again unless the password changes.'
}
Write-Host 'This script does not start Alcove. Copy the commands below and run them.'
Write-Host ''
Write-Host '1. Make two folders on this PC, one for your input and one for results:' -ForegroundColor Cyan
Write-Host ''
Write-Host "  New-Item -ItemType Directory -Force $(ConvertTo-PastedArgument -Value $workFolder), $(ConvertTo-PastedArgument -Value $inputFolder)"
Write-Host ''
Write-Info 'Save your input file in the input folder as input.csv. To use other'
Write-Info 'folders, change both paths in every command. They must be on this PC.'
Write-Host ''
Write-Host "2. Start the Alcove $SetupAlcoveVersion console:" -ForegroundColor Cyan
Write-Host ''
Get-ConsoleCommandLines -Folders $folders -Mounts $mounts -WorkFolder $workFolder `
    -InputFolder $inputFolder -Image $SetupImage -CaFile $CaFile -Engine $containerEngine |
    ForEach-Object { Write-Host $_ }
Write-Host ''
Write-Info 'Then open http://127.0.0.1:3000 and create an invitation, or accept'
Write-Info 'the one your partner sent. Only this PC can open that address.'
Write-Host ''
Write-Warn 'Do not skip the invitation. It gives you and your partner a shared'
Write-Note 'secret. A quick exchange has none, so anyone who can write to the'
Write-Note 'shared folder could take your partner''s place and learn which of'
Write-Note 'your records match. Send the invitation by encrypted email or read'
Write-Note 'it out by phone, never through the shared folder.'
Write-Host ''
Write-Host '3. After the first exchange, run a later one without the console:' -ForegroundColor Cyan
Write-Host ''
Get-ExchangeCommandLines -Mounts $mounts -WorkFolder $workFolder -InputFolder $inputFolder `
    -Image $SetupImage -Engine $containerEngine |
    ForEach-Object { Write-Host $_ }
Write-Host ''
Write-Info 'It runs the exchange saved in the work folder over input.csv, asks'
Write-Info 'nothing, and has no network: it reaches only the folders above. To'
Write-Info 'run it on a schedule, see "Windows Task Scheduler" on this page:'
Write-Info 'https://alcoveproject.org/docs/CLI'
Write-Info 'The console needs a network for its web page. To limit what it can'
Write-Info 'reach, see "Restricting the container''s outbound network access":'
Write-Info 'https://alcoveproject.org/docs/DEPLOYMENT'
Write-Host ''
Write-Info 'Signed receipts are optional: your signing key, a private key, signs a'
Write-Info 'receipt of each exchange, so others can check later what you and your'
Write-Info 'partner agreed. To keep the key in a folder of its own, mount that folder'
Write-Info 'at /run/signing and set signing.identity_file in alcove.yaml to its path.'
Write-Host ''
Write-Warn 'Alcove writes an alcove-record-....keys.json file in the work folder.'
Write-Note 'It is not a result: it holds the keys to the exchange. Protect it as'
Write-Note 'you do the input data, and do not send it on with the matches.'
Write-Host ''
Write-Warn 'Run one exchange at a time over a shared folder. A second one started'
Write-Note 'before the first has finished fails on both sides. Agree with your'
Write-Note 'partner who goes when.'
if ($folders.Count -eq 2) {
    Write-Host ''
    Write-Warn 'An exchange over two folders keeps its files. In the console, choose'
    Write-Note 'to keep every exchange file when you create the invitation.'
}
Write-Host ''
Write-Warn 'If a sync service (OneDrive, Dropbox, Egnyte, ShareFile) keeps the'
Write-Note 'folder in step with your partner, both sides must choose lockless'
Write-Note 'rendezvous in the console. See the troubleshooting page, "Synced'
Write-Note 'folders".'
if ($volumeNames.Count -gt 0) {
    Write-Host ''
    Write-Warn "$engineLabel keeps the share password in cleartext with the volume, where"
    Write-Note "'$containerEngine volume inspect' shows it to anyone who can run $engineLabel on"
    Write-Note 'this PC. When you are finished:'
    Write-Info ''
    Write-Info "    $containerEngine volume rm $($volumeNames -join ' ')"
    Write-Info ''
    Write-Info 'That does not remove every trace of the password, so retire or'
    Write-Info 'rotate the account when the exchanges are done. The passwords page,'
    Write-Info '"Ending the exposure", says why.'
}
Write-Host ''
Write-Info 'To send this output to whoever is helping you, copy it out of this'
Write-Info 'window: right-click the title bar, then Edit > Select All, Edit >'
Write-Info 'Copy. Nothing you typed as a password is on it.'
