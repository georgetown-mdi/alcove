<#
.SYNOPSIS
    Makes a network file-drop folder usable by Alcove running in Docker or
    Podman.
    Run this once before your first exchange.

.DESCRIPTION
    You have a file-drop folder that lives on a network location -- something
    you open in File Explorer as a mapped drive (Z:\Exchange) or a network path
    (\\fileserver\exchange). Docker cannot use that path directly: the Docker
    engine runs inside a Linux virtual machine that cannot see mapped drives or
    network paths at all, which is why passing one to --mount produces
    "bind source path does not exist".

    The fix is to have Docker mount the network folder itself, as a named
    volume. This script does that for you:

      1. Works out the real server behind the path you see in Explorer, and
         asks you to confirm it before going any further.
      2. Tests that the server is reachable and that your credentials work,
         reporting exactly what is wrong when they do not.
      3. Creates the Docker volume and verifies that the filesystem behaviour
         Alcove depends on actually works over it.
      4. Prints the docker command to run your exchange.

    Nothing is installed on Windows; the checks run in throwaway containers.
    It runs docker when docker answers, and podman otherwise.

    A copy of this script comes from an Alcove release, and runs that
    release's image, named by its digest, for the checks and in every command
    it prints. A copy from anywhere else stops before it runs anything. For a
    newer Alcove, download the script from the newer release.

    About the password. The diagnostic phase passes it through an inherited
    environment variable, so it never reaches a command line. Creating the
    volume is different -- Docker requires the credentials as a mount option,
    so:

      - The password appears in this process's command line while the volume
        is created. On a managed endpoint, command-line auditing (event 4688,
        Sysmon, or EDR) records that durably and may forward it off the
        machine. That is a wider boundary than "Docker on this PC".
      - It is then stored in cleartext in the volume metadata, where
        "docker volume inspect" shows it to anyone who can run Docker here.
      - "docker volume rm" removes the volume directory and its options file,
        but the metadata database keeps the record as a freed page, inside the
        Docker Desktop virtual disk that endpoint backup and imaging tooling
        copies wholesale.

    All of that is inherent to Docker CIFS volumes. The mitigation you control
    is the account: use one scoped to the exchange share, or one you are
    prepared to retire, and rotate it when you are finished. See the passwords
    page.

.LINK
    https://github.com/georgetown-mdi/alcove/blob/main/support/windows-network-filedrop/troubleshooting.md

.LINK
    https://github.com/georgetown-mdi/alcove/blob/main/support/windows-network-filedrop/passwords.md

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\Setup-AlcoveFileDrop.ps1

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\Setup-AlcoveFileDrop.ps1 -DropPath 'Z:\Exchange\alcove'

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\Setup-AlcoveFileDrop.ps1 -Server fs-04.agency.gov -Share 'exchange$' -SubPath dropbox
#>

[CmdletBinding()]
param(
    [string] $DropPath,
    [string] $Username,
    [string] $Domain,
    [string] $Server,
    [string] $Share,
    [string] $SubPath,
    [ValidateSet('', 'SMB3', 'SMB2', 'NT1')]
    [string] $Dialect = '',
    [string] $VolumeName = 'alcove-sync',
    [switch] $SkipVolumeTest,
    [switch] $SkipConfirm,
    # Dot-source the script with this switch to define its functions and stop
    # before the setup runs; it is how the Pester suite in
    # support/maintainer-notes drives the path-resolution functions. Not for
    # operators, and the flow runs whenever it is absent, so nothing they type
    # can skip it.
    [switch] $LoadFunctionsOnly
)

$ErrorActionPreference = 'Stop'

# The name is fixed rather than unique so that a run always clears any copy an
# earlier run left behind. Two people setting up the same share at the same
# time would collide on it, which is why the content is a per-run token and the
# volume test compares it rather than merely finding the file.
$MarkerName = 'alcove-setup-check.tmp'

# The drive letters whose mapping has been announced, so that resolving several
# folders on one letter says where it goes once.
$script:AnnouncedDriveLetters = @()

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
    <#  A yes-or-no question. An answer the question does not recognise is put
        again rather than taken as the default: a typed word meaning no would
        otherwise be read as a yes and carry the run on.

        -DefaultYes is where an empty answer goes, which is the letter the
        prompt capitalises.

        Named apart from Start-Alcove.ps1's Read-YesNo, which that script keeps
        a copy of for the runs where this one cannot be loaded at all -- a
        constrained language mode, or no copy of it beside the launcher. The
        suite pins the two to the same answers. #>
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
    <#  Text as lines that fit the block Write-Note and Write-Info indent to.
        The script's own messages are written to that width by hand; a reason
        worked out while the script runs can be any length, and without this it
        reaches the window as one line that wraps wherever the window ends. #>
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
    <#  Removes the password from text about to be shown or pasted into a
        ticket. Docker masks "password=" only as far as the next comma, so its
        own masking cannot be relied on. #>
    param([string] $Text, [string] $Secret)
    if ([string]::IsNullOrEmpty($Text) -or [string]::IsNullOrEmpty($Secret)) { return $Text }
    return $Text.Replace($Secret, '<password removed>')
}

function Invoke-Docker {
    <#  Runs docker and returns a hashtable of whether it ran at all, its
        combined output, and its exit code.

        Docker is never called with a bare "2>&1" in this script, because
        Windows PowerShell 5.1 turns every stderr line of a native program
        into an ErrorRecord when its stderr is redirected -- and this script
        runs with $ErrorActionPreference = 'Stop', which makes that record
        throw. Docker writes routine, expected messages to stderr ("no such
        volume" when removing one that was never created, which is what every
        first run hits), so the redirect must happen with the preference
        relaxed or the script dies partway through with a raw .NET error
        instead of the message it meant to print.

        The arguments are passed as one explicit array rather than as loose
        trailing words: a function that collects remaining arguments is an
        advanced function, so PowerShell binds docker's own short flags to the
        common parameters first -- "-v" becomes -Verbose and never reaches
        docker, which then reads the volume spec as the image name and fails
        with "invalid reference format".

        Each redirected stderr line arrives as an ErrorRecord, whose ToString()
        answers with the exception's type name when the line is empty -- so a
        blank line in a container's output would reach the window as
        "System.Management.Automation.RemoteException". The message is read off
        the record instead, which keeps a blank line blank.

        An engine missing from this PC is answered here rather than called:
        calling it raises CommandNotFoundException, which the relaxed
        preference does not soften and nothing here catches, so a run would end
        on a raw .NET error instead of the message the flow means to print. Ran
        is what tells that apart from an engine that ran and exited: 127 is the
        shell convention for a command that is not there, and a container that
        exits 127 reports the same code.

        -Engine names the command to run: docker, or podman where the flow
        below or the launcher chose it. #>
    param(
        [Parameter(Mandatory = $true)][string[]] $DockerArgs,
        [string] $Engine = 'docker'
    )

    if ([string]::IsNullOrWhiteSpace($Engine) -or -not (Get-Command $Engine -ErrorAction SilentlyContinue)) {
        $named = $Engine
        if ([string]::IsNullOrWhiteSpace($named)) { $named = '(no engine)' }
        return @{ Ran = $false; Output = "$named is not a command on this PC."; ExitCode = 127 }
    }

    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $lines = & $Engine @DockerArgs 2>&1 | ForEach-Object {
            if ($_ -is [System.Management.Automation.ErrorRecord]) { [string] $_.Exception.Message }
            else { "$_" }
        }
        return @{ Ran = $true; Output = ($lines -join [Environment]::NewLine); ExitCode = $LASTEXITCODE }
    }
    finally { $ErrorActionPreference = $previous }
}

function Get-EngineVersionQuery {
    <#  The question that tells whether an engine answers. Docker is asked its
        server's OS and version, which the start-up check reads; podman a bare
        "version", since the template fields differ between the two and
        podman's have not been tried here. #>
    param([string] $Engine = 'docker')

    if ($Engine -eq 'docker') { return @('version', '--format', '{{.Server.Os}} {{.Server.Version}}') }
    return @('version')
}

function Test-DockerAnswers {
    <#  Whether the engine answers the version query the start-up check
        makes. A run against a stopped engine exits 1, which says nothing by
        itself about whether the engine is up. #>
    param([string] $Engine = 'docker')

    return ((Invoke-Docker -Engine $Engine -DockerArgs (Get-EngineVersionQuery -Engine $Engine)).ExitCode -eq 0)
}

function Find-SetupEngine {
    <#  docker first, podman second, each counting only when it answers: a
        docker that cannot reach its engine is the ordinary "Docker Desktop is
        not started yet" case, and must not be chosen over a podman that works.
        Named apart from Start-Alcove.ps1's Find-ContainerEngine, which that
        script runs before it can load this one.

        Returns @{ Engine; Output }: the engine and what its version query
        printed, or an empty Engine and what the first one installed said. #>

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
    <#  The "vers=" mount option for a -Dialect name.

        smbclient's SMB3 is 3.1.1, not 3.0, and pinning the mount to 3.0 while
        the checks ran at 3.1.1 produces exactly the "step 3 passed, step 4
        failed" confusion the flag exists to remove. #>
    param([string] $Dialect)

    $versMap = @{ 'SMB3' = '3.1.1'; 'SMB2' = '2.1'; 'NT1' = '1.0' }
    return $versMap[$Dialect]
}

function Get-SetupEngineLabel {
    <#  The engine's name as the operator knows it. Named apart from
        Start-Alcove.ps1's Get-EngineLabel, which dot-sourcing this script
        would otherwise replace. #>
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
    <#  What to read after the doctor's own lines, by the exit code it ended
        with. The doctor's lines say what was found and what to do, and its
        last line says whether the checks passed, so 0, 78 and 69 add only a
        pointer; the other codes are ones the doctor's lines do not explain.
        Named apart from Start-Alcove.ps1's Show-DoctorOutcome, which that
        script keeps for the folders it checks without this one loaded. #>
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
#
# Each of these is named apart from its counterpart in Start-Alcove.ps1, which
# dot-sources this script and would otherwise have its own replaced.
# ==========================================================================

function Test-SetupImageStamp {
    <#  Whether a digest is one a release stamped: sha256: and 64 lowercase
        hex digits. Established positively rather than by looking for the
        placeholder, so a half-applied stamp is refused on the same branch as
        none. #>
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
        other than the digest asked for. Best effort, with the phrases
        Start-Alcove.ps1 reads: they have not been seen from a real engine
        refusing a mismatched image, and wording they miss is treated as an
        ordinary failed download -- whose fallback still runs only the pinned
        digest. #>
    param([string] $Output)

    return [bool]($Output -match 'did not match|digest mismatch|verification failed|unexpected commit digest')
}

function Find-SetupImage {
    <#  The pinned image's reference in the first of -Repositories that has
        it, or nothing, having said why. One already on this PC is used
        without a download. Otherwise each is downloaded in turn, and the next
        is tried only on a failed download -- never on a mismatch, which is
        reported instead. #>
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

    # `pull --quiet` prints nothing until it finishes, so say first how long it
    # takes: an unannounced wait of minutes looks like a hang.
    Write-Host 'Fetching the Alcove image (first run only).'
    Write-Host 'It is a few hundred megabytes -- the same image the exchange itself'
    Write-Host 'runs -- so this can take several minutes with nothing on screen.'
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
#
# Both are shared with Start-Alcove.ps1, which dot-sources this script and
# needs the same two sequences: one copy, run against a real file server,
# rather than two that drift apart.
# ==========================================================================

function Read-ShareCredential {
    <#  The account the CONTAINER signs in to the share with, asked of the
        operator, together with the two refusals and the warning that have to
        happen before Docker is asked to carry the password.

        -Username and -Domain are answers already in hand; an empty one is
        asked for. -DomainSupplied distinguishes "there is no domain, do not
        ask" from "not answered yet", which an empty string cannot.

        Returns a hashtable with Username, Domain and Password, or nothing when
        the password is one Docker cannot carry -- the caller stops rather than
        this ending the script, so each caller keeps its own exit code. #>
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
    # PtrToStringBSTR and not PtrToStringAuto: the buffer is UTF-16 and BSTR is the
    # only one of the two that says so. Auto happens to pick the right reader on
    # Windows and picks UTF-8 elsewhere, where it truncates the password at the
    # first character without complaining.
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

    # Docker separates mount options with commas, so a comma in the password ends
    # the option and the rest becomes a malformed option of its own. There is no
    # escaping available: the local driver takes the credentials only as one
    # comma-separated string. Said now rather than after the volume fails, because
    # the failure text carries the tail of the password in the clear.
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

function New-ShareVolume {
    <#  Create the Docker volume that mounts //Server/Share[/SubPath] over
        CIFS, replacing one an earlier run of this script made and refusing one
        it did not. Replacing one made for another share warns first, naming
        both shares, and goes on.

        -MountVersion is the "vers=" option for a pinned dialect, empty to let
        the mount negotiate. -Engine is the engine the caller chose. Returns
        $true when the volume is there to be mounted, and $false when the
        reason it is not has been printed. #>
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

    $device = "//$Server/$Share"
    if ($SubPath) { $device = "$device/$SubPath" }

    # uid/gid are what make the mount writable from the Alcove image, which runs
    # as an unprivileged account (uid 1000). A Windows SMB server serves no Unix
    # ownership for the client to read, so without them the whole tree presents
    # as owned by root and every write is refused inside the container. They map
    # ownership rather than switching enforcement off, which is what the blunter
    # "noperm" would do.
    $opts = "username=$Username,password=$Password,uid=1000,gid=1000"
    if ($Domain)       { $opts = "$opts,domain=$Domain" }
    if ($MountVersion) { $opts = "$opts,vers=$MountVersion" }

    # Existence is established from the volume list rather than from the exit
    # code of the inspection below. Anything that stops the inspection running
    # -- a template Docker will not parse, a daemon that answers oddly -- also
    # exits non-zero, and reading that as "no such volume" walks straight past
    # the guard and into the removal further down.
    $listed = Invoke-Docker -Engine $Engine -DockerArgs @('volume', 'ls', '--quiet')
    $volumeExists = ($listed.ExitCode -eq 0 -and
        (@($listed.Output -split '\r?\n' | Where-Object { $_.Trim() -eq $VolumeName }).Count -gt 0))

    if ($volumeExists) {
        # No quotes inside the template. Windows PowerShell strips them while
        # building a native command line, so "{{index .Options """type"""}}"
        # reaches Docker as {{index .Options type}} and fails to parse -- for
        # every volume, which disables the check entirely.
        $existing = Invoke-Docker -Engine $Engine -DockerArgs @('volume', 'inspect', '--format',
                                                                '{{.Driver}} {{.Options.type}} {{.Options.device}}', $VolumeName)
        $heldDevice = $null
        if ($existing.ExitCode -eq 0 -and $existing.Output.Trim() -match '^local cifs(?: (.*))?$') {
            $heldDevice = ([string] $Matches[1]).Trim()
        }
        if ($null -eq $heldDevice) {
            Write-Bad "A volume called '$VolumeName' already exists and was not"
            Write-Note 'made by this script -- it is not a network-share volume. It has'
            Write-Note 'been left alone; removing it could destroy data belonging to'
            Write-Note 'something else on this PC.'
            Write-Info ''
            Write-Info 'Run this script again with -VolumeName <another-name>, or remove'
            Write-Info "that volume yourself if you are certain: $Engine volume rm $VolumeName"
            return $false
        }
        # A warning, not a refusal: the operator may mean to move the volume
        # to the new share.
        if ($heldDevice -and $heldDevice -ne $device) {
            Write-Warn "The volume '$VolumeName' was made for the share $heldDevice."
            Write-Note "It will be replaced with one for $device, so anything that"
            Write-Note "uses '$VolumeName' for the other share stops working. To keep"
            Write-Note 'both, give each share its own volume name with -VolumeName.'
        }
        # docker volume create on an existing name exits 0 and silently keeps
        # the options the volume already has, so a run after a password change
        # would quietly go on using the old one. Removing it first is what
        # makes a re-run mean anything.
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
    Write-Good 'Volume created. It is mounted the first time it is used.'
    return $true
}

# ==========================================================================
# Path resolution: Explorer-visible path -> real server, share, subdirectory
# ==========================================================================

function Get-NetUseRemoteName {
    <#  The UNC root `net use` reports for a drive letter, or $null when it
        reports none.

        Resolve-MappedDrive's third method, in a function of its own so that it
        can be driven on its own: the two methods before it answer whenever they
        can, so on a machine where either works nothing reaches this one through
        them, and a suite that only drove Resolve-MappedDrive would leave it
        unexecuted.

        The catch is load-bearing rather than defensive. `net use` writes to
        standard error for a letter it does not hold, and the redirect turns
        that into a terminating record while this script runs at
        $ErrorActionPreference = 'Stop' -- so "nothing is mapped there" arrives
        as a throw rather than as the non-zero exit code the line above reads.
        A letter that is mapped writes nothing there and answers normally. #>
    param([string] $Letter)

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
    <#  Given 'Z', return the UNC root it maps to, or $null if it is not a
        mapped network drive. Three independent methods, because which ones are
        available varies with Windows version and how the drive was mapped.

        All three read the drive table of the logon session they are called
        from, so none of them sees a drive mapped by a different session --
        which is what makes an elevated window blind to the user's own
        mappings. The caller has to account for that; this function cannot. #>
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
    <#  'Fixed', 'Removable', 'Network', 'Absent', or 'Unknown' for a drive
        letter, established positively rather than inferred from the absence
        of a mapping. #>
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
    <#  Classify the path the user sees in Explorer. Returns a hashtable with
        Kind = Local | Network | Unknown, plus Server/Share/SubPath when
        Kind is Network.

        An Unknown carries a Reason, and RetypingWillNotHelp where entering a
        different path is not the answer to it -- the elevated window, whose
        remedy is to close the window. A caller printing the reason leaves its
        own "enter it as a drive letter or network path" advice off that one.

        There is deliberately no attempt to work out the file server behind a
        DFS namespace. Reading the SMB connection list needs Administrator
        rights, an elevated window cannot see the mapped drives this function
        depends on, and a namespace path holds a connection to the namespace
        root as well as to the target -- so the answer the connection list
        gives is at best the name already in hand. The confirmation step below
        is what covers this instead: it shows the operator what was worked out
        and lets them correct it from the DFS tab, which is the method that
        actually works. #>
    param([string] $Raw)

    # Windows accepts either slash, and a path copied out of a browser, a
    # ticket, or a shell script often arrives with forward ones. Fold them to
    # backslashes up front so the patterns below only ever see one separator;
    # matching a share name as "anything but a backslash" otherwise swallows
    # //server/share/sub whole and reports the entire tail as the share.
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
        # Once per letter: the launcher resolves a path per folder, and a pair
        # of folders on one drive would otherwise announce the same mapping
        # twice.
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
    <#  The name of the folder shared with the partner, as the operator knows
        it, for the console to mint into the invitation. Shared with
        Start-Alcove.ps1, which dot-sources this script rather than carrying a
        share rule of its own. It does carry the -Path arm below, for the runs
        that cannot load this script and are left with a local folder; the suite
        pins the two to the same answers.

        The console cannot work this name out for itself. It sees only the
        container's side of the mount, and the scripts pick that side: the
        command below binds the share at /sync, and the launcher binds every
        folder an operator chooses at /rendezvous, or rendezvouses out of /data
        for a single-folder run. So the last segment of what the container sees
        names a script's layout, not the operator's folder, and the name has to
        be passed in beside the mount.

        A network share is not mounted by path at all -- the volume stands for a
        server and share -- so the name comes from the resolved share: the last
        segment of the subfolder within it, or the share itself when the folder
        IS the share root.

        Returns an empty string when there is no folder name to give: a drive
        root has none, and neither has a path no last segment could be read out
        of. That empty string is passed to the console as it stands, which is
        what leaves the console with no name for the folder at all; naming the
        drive letter instead would be a name no partner could match. #>
    param(
        [string] $Path = '',
        [string] $Share = '',
        [string] $SubPath = ''
    )

    $source = if ($Share) { if ($SubPath) { $SubPath } else { $Share } } else { $Path }
    $segments = @($source -split '[\\/]+' | Where-Object { $_ })
    if ($segments.Count -eq 0) { return '' }
    $name = $segments[-1].Trim()
    # A bare drive designator (C:) is what a drive root reduces to, and it names
    # a drive rather than a folder.
    if ($name -match '^[A-Za-z]:$') { return '' }
    return $name
}

function Get-ConsoleCommandLines {
    <#  The browser console's docker command as the closing screen prints it,
        returned rather than written so that what an operator is told to run can
        be read back by a test.

        The rendezvous folder's name travels beside the mount whether or not
        this script could work one out: an empty value is what tells the console
        it has no name for the folder, while omitting the variable would instead
        have the console name the folder /sync -- the mount point THIS script
        picked, and a name no partner could match.

        -Image is the repository@digest reference the checks ran in. Its
        registry and digest are passed to the console as well, so the commands
        the console shows name the image this PC downloaded. #>
    param(
        [Parameter(Mandatory = $true)][string] $VolumeName,
        [Parameter(Mandatory = $true)][string] $Image,
        [string] $RendezvousName = '',
        [string] $Engine = 'docker'
    )

    $imageRegistry = ($Image -split '/', 2)[0]
    $imageDigest = ($Image -split '@', 2)[-1]
    return @(
        "  $Engine run --rm -p 127.0.0.1:3000:3000 ``",
        "    --env JOB_DATA_ROOT=/data --env JOB_RENDEZVOUS_DIR=/sync ``",
        "    --env 'JOB_RENDEZVOUS_NAME=$RendezvousName' ``",
        "    --env JOB_IMAGE_REGISTRY=$imageRegistry --env JOB_IMAGE_DIGEST=$imageDigest ``",
        "    -v 'C:\path\to\your\work:/data' ``",
        "    -v '${VolumeName}:/sync' ``",
        "    $Image serve")
}

# Everything above defines something; everything below runs the setup. A
# dot-source that asked for the definitions alone stops here.
if ($LoadFunctionsOnly) { return }

# --- Release stamp ---------------------------------------------------------
# The release workflow rewrites the version and digest lines below, whole, to
# the release's version and the digest it signed with cosign. A copy that still
# carries a placeholder did not come from a release and refuses to run. Below
# the guard, so that Start-Alcove.ps1's dot-source leaves its own digest alone.
# Both registries hold that digest, signed.
$SetupAlcoveVersion = '@@ALCOVE_VERSION@@'
$SetupImageDigest = '@@ALCOVE_IMAGE_DIGEST@@'
$SetupDockerHubRepository = 'docker.io/gumdi/alcove'
$SetupGhcrRepository = 'ghcr.io/georgetown-mdi/alcove'
$SetupReleasesUrl = 'https://github.com/georgetown-mdi/alcove/releases'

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

# The checks are the image's own -- `alcove doctor` -- run in the image this
# release built, by the digest stamped above, and every command line printed
# below names the same reference: the checks and the exchange run one image.
#
# Found here rather than left to the first docker run: an image that cannot be
# fetched exits 125, which is indistinguishable from the checks deciding
# something about the share, and would be reported as a share problem with no
# diagnosis printed above it.
$SetupImage = Find-SetupImage -Repositories $repositoryCandidates.Repositories `
    -Digest $SetupImageDigest -Engine $containerEngine
if (-not $SetupImage) { exit 1 }

# ==========================================================================
# Part 1: work out where the file drop really lives
# ==========================================================================
Write-Head 'Part 1: locating the file drop'

$explicitTarget = [bool]($Server -and $Share)

if (-not $explicitTarget) {
    if (-not $DropPath) {
        Write-Host 'Enter the file-drop folder exactly as you see it in File Explorer.'
        Write-Host 'Examples:  Z:\Exchange\alcove'
        Write-Host '           \\fileserver.agency.gov\exchange\alcove'
        Write-Host ''
        $DropPath = Read-Host 'File-drop folder'
    }

    $resolved = Resolve-DropPath -Raw $DropPath

    switch ($resolved.Kind) {
        'Local' {
            Write-Head 'This folder is already local'
            Write-Good "$($resolved.LocalPath) is on this PC, not a network server."
            if (-not (Test-Path -LiteralPath $resolved.LocalPath)) {
                Write-Warn 'It does not exist yet -- create it before running the exchange.'
            }
            Write-Host ''
            Write-Host 'That means you do not need a volume at all -- you can mount'
            Write-Host "the folder directly. Run your exchange with Alcove $SetupAlcoveVersion like this:"
            Write-Host ''
            Write-Host "  $containerEngine run --rm ``"
            Write-Host "    -v 'C:\path\to\your\work:/work' ``"
            Write-Host "    -v '$($resolved.LocalPath):/sync' ``"
            Write-Host "    $SetupImage ``"
            Write-Host "    file:///sync input.csv matches.csv"
            Write-Host ''
            Write-Warn 'If this folder is kept in step with your partner by a sync client'
            Write-Note '(OneDrive, Dropbox, Egnyte, ShareFile), both sides must also pass'
            Write-Note '--lockless-rendezvous, after the command line above:'
            Write-Info ''
            Write-Info '    file:///sync input.csv matches.csv --lockless-rendezvous'
            Write-Info ''
            Write-Info 'See the troubleshooting page, "Synced folders".'
            exit 0
        }
        'Unknown' {
            Write-Bad 'Could not use that path.'
            Write-Host ''
            foreach ($line in (Split-TextToWidth -Text "$($resolved.Reason).")) { Write-Note $line }
            if (-not $resolved.RetypingWillNotHelp) {
                Write-Info ''
                Write-Info 'Enter it as a drive letter path (Z:\Exchange) or a network path'
                Write-Info '(\\server\share\folder). Copy it from the Explorer address bar.'
            }
            exit 1
        }
    }

    $Server = $resolved.Server
    $Share  = $resolved.Share
    if (-not $PSBoundParameters.ContainsKey('SubPath')) { $SubPath = $resolved.SubPath }

    # Worth knowing before the container is blamed for not reaching a path
    # Windows itself cannot reach. -LiteralPath and not Get-ChildItem: this is
    # one round trip rather than an enumeration of a drop folder that may hold
    # thousands of files.
    if ($resolved.Full) {
        Write-Host 'Checking that Windows itself can reach it...'
        if (-not (Test-Path -LiteralPath $resolved.Full)) {
            Write-Warn "Windows cannot open $($resolved.Full) either."
            Write-Note 'The checks below will probably fail. Confirm the path opens in'
            Write-Note 'File Explorer before reading too much into what they say.'
        }
    }
}

# -SubPath may arrive from the command line with backslashes; everything
# downstream of here -- the SMB path and the Docker device string -- wants
# forward slashes.
if ($SubPath) { $SubPath = $SubPath.Trim().Replace('\', '/').Trim('/') }

Write-Host ''
Write-Good "Server:       $Server"
Write-Good "Share:        $Share"
Write-Good "Subdirectory: $(if ($SubPath) { $SubPath } else { '(share root)' })"

if (-not $explicitTarget -and -not $SkipConfirm) {
    Write-Host ''
    Write-Host 'Everything below depends on those three being right, and one case'
    Write-Host 'where they will not be is a DFS path: it names a namespace rather'
    Write-Host 'than a machine, and the real server, share and folder can all be'
    Write-Host 'different. Windows will tell you -- open the folder in Explorer,'
    Write-Host 'right-click, Properties, and read the DFS tab if there is one.'
    Write-Host ''
    if (-not (Read-YesNoAnswer -Prompt 'Are those correct? [Y/n]' -DefaultYes)) {
        Write-Host ''
        Write-Note 'Run the script again with the real values:'
        Write-Info ''
        Write-Info '    .\Setup-AlcoveFileDrop.ps1 -Server fs-04.agency.gov -Share ''exchange$'' -SubPath dropbox'
        Write-Info ''
        Write-Info 'See the troubleshooting page, "Reading the real path from'
        Write-Info 'Windows".'
        exit 0
    }
}

# ==========================================================================
# Part 2: credentials
# ==========================================================================
Write-Head 'Part 2: credentials for the file server'

$credential = Read-ShareCredential -Username $Username -Domain $Domain `
    -DomainSupplied:($PSBoundParameters.ContainsKey('Domain'))
if (-not $credential) { exit 1 }

# ==========================================================================
# Part 3: test the share from inside a container
# ==========================================================================
Write-Head 'Part 3: testing the share from inside a container'

$token = [Guid]::NewGuid().ToString('N')

try {
    $env:SMB_SERVER  = $Server
    $env:SMB_SHARE   = $Share
    $env:SMB_PATH    = $SubPath
    $env:SMB_DIALECT = $Dialect
    $env:SMB_MARKER  = if ($SkipVolumeTest) { '' } else { $MarkerName }
    $env:SMB_TOKEN   = $token

    # The image's own checks, `alcove doctor probe`. The environment is the
    # whole of their input -- the password is passed by NAME, so it never
    # becomes a command-line argument any process listing on this PC could
    # read -- and their exit code is the verdict.
    #
    # Collected rather than streamed: the checks write their lines to standard
    # error, and re-emitting them with Write-Host is what puts them in the file
    # the troubleshooting page's logging recipe writes.
    while ($true) {
        $env:SMB_USER   = $credential.Username
        $env:SMB_DOMAIN = $credential.Domain
        $env:SMB_PASS   = $credential.Password

        Write-Host 'Running the checks against the server. They take a moment, and'
        Write-Host 'everything they found is printed together when they finish.'
        $probe = Invoke-Docker -Engine $containerEngine -DockerArgs @(
            'run', '--rm',
            '--env', 'SMB_SERVER', '--env', 'SMB_SHARE', '--env', 'SMB_PATH',
            '--env', 'SMB_USER', '--env', 'SMB_DOMAIN', '--env', 'SMB_PASS',
            '--env', 'SMB_DIALECT', '--env', 'SMB_MARKER', '--env', 'SMB_TOKEN',
            $SetupImage, 'doctor', 'probe')
        Write-Host ''
        Write-Host (Hide-Secret -Text $probe.Output -Secret $credential.Password)
        Write-DoctorOutcome -ExitCode $probe.ExitCode -Engine $containerEngine
        if ($probe.ExitCode -eq 0) { break }
        if ($probe.ExitCode -ne 78) { exit $probe.ExitCode }

        # A wrong password tried again is one more failed sign-in against an
        # account a handful of those lock out, and most findings are not about
        # the sign-in at all, so no is the default.
        Write-Host ''
        if (-not (Read-YesNoAnswer -Prompt 'Enter the username and password again and run the checks again? [y/N]')) {
            exit 78
        }
        Write-Head 'Part 2: credentials for the file server'
        $credential = Read-ShareCredential
        if (-not $credential) { exit 1 }
        Write-Head 'Part 3: testing the share from inside a container'
    }

    if ($SkipVolumeTest) {
        Write-Note 'Skipping volume creation as requested.'
        exit 0
    }

    # ======================================================================
    # Part 4: create and test the volume
    # ======================================================================
    Write-Head 'Part 4: creating the volume'

    if ($Dialect -eq 'NT1') {
        Write-Warn "The $engineLabel VM kernel is built without SMB1, so the mount below"
        Write-Note 'will be refused however well the checks went. -Dialect NT1 is'
        Write-Note 'useful for diagnosis only. If the server speaks nothing newer,'
        Write-Note 'ask IT for a scheduled mirror to a local folder instead -- the'
        Write-Note 'troubleshooting page has the request, under "What to ask'
        Write-Note 'your IT department for".'
    }

    $volumeMade = New-ShareVolume -VolumeName $VolumeName `
        -Server $Server -Share $Share -SubPath $SubPath `
        -Username $credential.Username -Password $credential.Password -Domain $credential.Domain `
        -MountVersion (Get-DialectMountVersion -Dialect $Dialect) -Engine $containerEngine
    if (-not $volumeMade) { exit 8 }

    # The kernel-side half of the checks, run over the real mount rather than
    # over smbclient, which refuses a rename onto an existing file whatever the
    # server would have allowed. SMB_MARKER and SMB_TOKEN are still set from
    # part 3, which is what lets this confirm that the volume and those checks
    # reached the same directory.
    Write-Host 'Mounting it and running the checks over it...'
    $test = Invoke-Docker -Engine $containerEngine -DockerArgs @(
        'run', '--rm', '--env', 'SMB_MARKER', '--env', 'SMB_TOKEN',
        '-v', "${VolumeName}:/rz",
        $SetupImage, 'doctor', 'mount', '/rz')
    $testOut = Hide-Secret -Text $test.Output -Secret $credential.Password
    Write-Host ''
    Write-Host $testOut

    # Docker reserves 125 and above for its own failure to start a container,
    # which is where a refused mount lands; the message classified is the
    # daemon's, lowercase as Go renders the mount(2) errno, so that the batch
    # script's findstr can match the same literals.
    if ($test.ExitCode -ge 125) {
        Write-Host ''
        Write-Bad 'The volume could not be mounted.'
        if ($testOut -match 'invalid argument') {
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
        Invoke-Docker -Engine $containerEngine -DockerArgs @('volume', 'rm', $VolumeName) | Out-Null
        exit 9
    }
    Write-DoctorOutcome -ExitCode $test.ExitCode -Engine $containerEngine
    if ($test.ExitCode -ne 0) {
        Invoke-Docker -Engine $containerEngine -DockerArgs @('volume', 'rm', $VolumeName) | Out-Null
        exit 9
    }
}
finally {
    foreach ($v in 'SMB_SERVER', 'SMB_SHARE', 'SMB_PATH', 'SMB_USER', 'SMB_DOMAIN',
                   'SMB_PASS', 'SMB_DIALECT', 'SMB_MARKER', 'SMB_TOKEN') {
        Remove-Item "env:$v" -ErrorAction SilentlyContinue
    }
    $credential = $null
}

# ==========================================================================
# Done
# ==========================================================================
Write-Head 'Ready to run an exchange'
Write-Host "The volume '$VolumeName' is set up and survives reboots. You do not"
Write-Host 'need to run this script again unless the password changes.'
Write-Host ''
Write-Host "Run your exchange with Alcove $SetupAlcoveVersion like this:" -ForegroundColor Cyan
Write-Host ''
Write-Host "  $containerEngine run --rm ``"
Write-Host "    -v 'C:\path\to\your\work:/work' ``"
Write-Host "    -v '${VolumeName}:/sync' ``"
Write-Host "    $SetupImage ``"
Write-Host "    file:///sync input.csv matches.csv"
Write-Host ''
Write-Info 'C:\path\to\your\work is a LOCAL folder on this PC holding your input'
Write-Info 'CSV; results are written back there. It must not be a network path.'
Write-Info 'input.csv and matches.csv are named relative to that folder. Keep the'
Write-Info 'quotes -- a work folder under OneDrive has a space in its path.'
Write-Host ''
Write-Warn 'The exchange also writes an alcove-record-....keys.json file into that'
Write-Note 'folder. It is not a result: it holds the keys to the exchange and'
Write-Note 'should be treated like the input data, not sent on with the matches.'
Write-Host ''
Write-Warn 'One exchange per folder. Running a second one against this file drop'
Write-Note 'before the first has finished and been cleared will fail on both'
Write-Note 'sides. Agree with your partner who goes when.'
Write-Host ''
Write-Warn 'Check with your exchange partner: if this folder is kept in step by a'
Write-Note 'sync service rather than being a live file server, both sides must'
Write-Note 'pass --lockless-rendezvous, at the end of the command line:'
Write-Info ''
Write-Info '    file:///sync input.csv matches.csv --lockless-rendezvous'
Write-Info ''
Write-Info 'See the troubleshooting page, "Synced folders".'
Write-Host ''
Write-Host "There is also a browser console for Alcove ${SetupAlcoveVersion}:" -ForegroundColor Cyan
Write-Host ''
# The share's own folder name, worked out under the same rule the launcher
# names a folder by, and passed to the console because what the container is
# shown is this script's mount point rather than anything the partner knows.
$shareFolderName = Get-RendezvousFolderName -Share $Share -SubPath $SubPath
foreach ($line in (Get-ConsoleCommandLines -VolumeName $VolumeName -Image $SetupImage `
        -RendezvousName $shareFolderName -Engine $containerEngine)) {
    Write-Host $line
}
Write-Host ''
Write-Info 'then open http://127.0.0.1:3000'
Write-Info ''
Write-Info 'The console cannot set --lockless-rendezvous. If you were told above'
Write-Info 'that you need it, or this is a synced folder, use the command-line'
Write-Info 'form instead.'
Write-Host ''
Write-Warn "$engineLabel stored the share password in cleartext in this volume's"
Write-Note "metadata: '$containerEngine volume inspect $VolumeName' shows it to anyone who"
Write-Note "can run $engineLabel on this PC. When you are finished:"
Write-Info ''
Write-Info "    $containerEngine volume rm $VolumeName"
Write-Info ''
Write-Info 'That removes the volume but not every trace of the password, so'
Write-Info 'retire or rotate the account when the exchanges are done. The'
Write-Info 'passwords page, "Ending the exposure", says why.'
Write-Host ''
Write-Info 'To send this output to whoever is helping you, copy it out of this'
Write-Info 'window: right-click the title bar, then Edit > Select All, Edit >'
Write-Info 'Copy. Nothing you typed as a password is on it.'
