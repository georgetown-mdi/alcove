<#
.SYNOPSIS
    Pester suite over Start-Alcove.ps1 -- the release stamp, the registry
    order, the engine it chooses, the console's argument vector, the pair of
    folders, and the screens and prompts it puts under each exit code of the
    image's checks.
    Maintainer-facing: it lives outside the guide folder, and an operator
    following the setup page never receives it.

.DESCRIPTION
    The script under test is dot-sourced with -LoadFunctionsOnly, which defines
    its functions and stops before the launcher flow. Two tests hold that switch
    to its contract from both sides -- a dot-source prints nothing, and an
    ordinary run reaches the banner -- because a guard that silently swallowed
    the flow would leave every operator with a launcher that does nothing.

    Nothing in this file starts a container, reaches a network, or opens a
    picker: the engine is a stub docker, put ahead of the PATH or replaced by a
    function for the call under test. One block asks the PC's own docker
    instead, and stops at the Windows-containers refusal. The POSIX launcher's share of this
    ground -- the same exit codes, driven end to end against a stub engine --
    is covered by scripts/start-alcove-launcher.test.mjs, which runs on Linux
    CI.

    Run it through ci-resolution-tests.ps1 rather than Invoke-Pester directly:
    that script is what reports results as annotations, which is all the CI
    reader can see.
#>

BeforeAll {
    $launcherScript = (Resolve-Path (Join-Path $PSScriptRoot '..\windows-network-filedrop\Start-Alcove.ps1')).Path
    . $launcherScript -LoadFunctionsOnly

    # The shape the launcher itself runs in: it reaches the setup script's path
    # resolution, and its rule for naming a folder within a share, through this
    # same dot-source rather than carrying a second copy of either. The two
    # scripts share no function name, so neither redefines the other's.
    $setupScriptForLauncher = (Resolve-Path (Join-Path $PSScriptRoot '..\windows-network-filedrop\Setup-AlcoveFileDrop.ps1')).Path
    . $setupScriptForLauncher -LoadFunctionsOnly

    # Its own name rather than the setup suite's Start-PowerShellChild: both
    # files run in one Pester invocation, and two helpers sharing a name would
    # give the pair a load order that neither should acquire.
    function Start-LauncherChild {
        <#  Run powershell.exe and return its exit code and both streams.

            $PSHOME rather than the bare name, and a temporary file rather than
            the console for standard input, so that a guard which failed and let
            the flow reach a prompt ends the run rather than blocking it.
            -InputLines fills that file for a run that is meant to reach the
            prompts; a run given none still ends at the first one it reaches. #>
        param(
            [string[]] $Arguments,
            [string[]] $InputLines = @(),
            [int] $TimeoutSeconds = 60,
            [string] $WorkingDirectory = ''
        )

        $outFile = [IO.Path]::GetTempFileName()
        $errFile = [IO.Path]::GetTempFileName()
        $inFile = [IO.Path]::GetTempFileName()
        try {
            if (@($InputLines).Count -gt 0) {
                Set-Content -LiteralPath $inFile -Value $InputLines -Encoding Ascii
            }
            $where = @{}
            if ($WorkingDirectory) { $where['WorkingDirectory'] = $WorkingDirectory }
            $process = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') `
                -ArgumentList $Arguments -NoNewWindow -PassThru @where `
                -RedirectStandardInput $inFile `
                -RedirectStandardOutput $outFile -RedirectStandardError $errFile
            # Touch the handle before the wait: without it the Start-Process
            # wrapper can report ExitCode as null after a timed WaitForExit.
            try { $null = $process.Handle } catch { }
            $exited = $process.WaitForExit($TimeoutSeconds * 1000)
            if ($exited) { $process.WaitForExit() }
            if (-not $exited) {
                $process.Kill()
                $process.WaitForExit(10000) | Out-Null
            }
            $exitCode = $null
            if ($exited) { $exitCode = $process.ExitCode }
            $stdout = Get-Content -LiteralPath $outFile -Raw
            if ($null -eq $stdout) { $stdout = '' }
            $stderr = Get-Content -LiteralPath $errFile -Raw
            if ($null -eq $stderr) { $stderr = '' }
            return [ordered]@{
                TimedOut = (-not $exited)
                Exit     = $exitCode
                Output   = [string] $stdout
                Errors   = [string] $stderr
            }
        } finally {
            Remove-Item -LiteralPath $outFile, $errFile, $inFile -Force -ErrorAction SilentlyContinue
        }
    }

    $script:StampedDigest = 'sha256:' + ('a1b2c3d4' * 8)
}

Describe 'The -LoadFunctionsOnly guard' {
    It 'defines the launcher functions and runs nothing else' {
        $command = ". '$launcherScript' -LoadFunctionsOnly; " +
            "if (Get-Command Invoke-DoctorLoop -ErrorAction SilentlyContinue) { 'LOADED' }"
        $run = Start-LauncherChild -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', $command)

        # Null-safe reads and a -Because carrying the run's shape: the failure
        # annotation is the only diagnostic that leaves the runner, so an
        # assertion here must describe the run it judged, never throw.
        $stdout = ([string] $run.Output).Trim()
        $stderr = ([string] $run.Errors).Trim()
        $shape = "timedout=$($run.TimedOut) exit=$($run.Exit) " +
            "out_null=$($null -eq $run.Output) err_null=$($null -eq $run.Errors)"
        $run.TimedOut | Should -BeFalse -Because $shape
        $run.Exit | Should -Be 0 -Because $shape
        $stderr | Should -BeNullOrEmpty -Because $shape
        # Exactly the one word: the flow announces itself with a banner before
        # it does anything, so any of it running shows up here.
        $stdout | Should -Be 'LOADED' -Because $shape
    }

    It 'keeps its own digest when it loads a setup script stamped with another' {
        # Both scripts are stamped, each with its release's digest, and a
        # launcher may sit beside a setup script from a different release. The
        # setup script sets its digest below its guard, so the dot-source must
        # leave the launcher's alone.
        $folder = Join-Path $env:TEMP ('alcove-stamp-pair-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        New-Item -ItemType Directory -Path $folder -Force | Out-Null
        try {
            $launcherDigest = 'sha256:' + ('a' * 64)
            $setupDigest = 'sha256:' + ('b' * 64)
            $launcherCopy = Join-Path $folder 'Start-Alcove.ps1'
            $setupCopy = Join-Path $folder 'Setup-AlcoveFileDrop.ps1'
            $launcherSource = Get-Content -Raw -LiteralPath $launcherScript
            $launcherStamped = $launcherSource.Replace(
                "`$AlcoveImageDigest = '@@ALCOVE_IMAGE_DIGEST@@'", "`$AlcoveImageDigest = '$launcherDigest'")
            $setupSource = Get-Content -Raw -LiteralPath $setupScriptForLauncher
            $setupStamped = $setupSource.Replace(
                "`$SetupImageDigest = '@@ALCOVE_IMAGE_DIGEST@@'", "`$SetupImageDigest = '$setupDigest'")
            $launcherStamped | Should -Not -Be $launcherSource
            $setupStamped | Should -Not -Be $setupSource
            [IO.File]::WriteAllText($launcherCopy, $launcherStamped)
            [IO.File]::WriteAllText($setupCopy, $setupStamped)

            $command = ". '$launcherCopy' -LoadFunctionsOnly; . '$setupCopy' -LoadFunctionsOnly; " +
                "'DIGEST:' + `$AlcoveImageDigest; " +
                "'SETUP:' + [string] (Get-Variable SetupImageDigest -ValueOnly -ErrorAction SilentlyContinue)"
            $run = Start-LauncherChild -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', $command)
            $stdout = ([string] $run.Output).Trim()
            $shape = "timedout=$($run.TimedOut) exit=$($run.Exit) out=$($stdout -replace '\s+', ' ')"

            $run.Exit | Should -Be 0 -Because $shape
            $stdout | Should -Match ([regex]::Escape("DIGEST:$launcherDigest")) -Because $shape
            $stdout | Should -Match '(?m)^SETUP:\s*$' -Because $shape
        } finally {
            Remove-Item -LiteralPath $folder -Recurse -Force -ErrorAction SilentlyContinue
        }
    }

    It 'leaves an ordinary run running the flow, which refuses this unstamped copy' {
        $run = Start-LauncherChild -Arguments @(
            '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$launcherScript`"")

        $run.TimedOut | Should -BeFalse
        $run.Output | Should -Match 'Alcove console'
        # The copy in this repository carries the placeholder, so the flow must
        # stop before it reaches an engine at all.
        $run.Output | Should -Match 'did not come from a release'
        # A null exit must not satisfy "not zero": the guard would then pass
        # vacuously on the same helper fault the dot-source test catches.
        $run.Exit | Should -Not -BeNullOrEmpty
        $run.Exit | Should -Not -Be 0
    }
}

Describe 'The release stamp' {
    It 'refuses the placeholder this repository carries' {
        Test-AlcoveImageStamp | Should -BeFalse
        Test-AlcoveImageStamp -Digest '@@ALCOVE_IMAGE_DIGEST@@' | Should -BeFalse
    }

    It 'accepts a real digest' {
        Test-AlcoveImageStamp -Digest $script:StampedDigest | Should -BeTrue
    }

    It 'refuses a digest that is the wrong length, algorithm, or case' {
        Test-AlcoveImageStamp -Digest ('sha256:' + ('ab' * 31)) | Should -BeFalse
        Test-AlcoveImageStamp -Digest ('sha512:' + ('ab' * 32)) | Should -BeFalse
        Test-AlcoveImageStamp -Digest ('sha256:' + ('AB' * 32)) | Should -BeFalse
        Test-AlcoveImageStamp -Digest '' | Should -BeFalse
    }

    It 'names the registry in the reference it builds' {
        Get-AlcoveImage | Should -BeLike 'docker.io/gumdi/alcove@*'
    }
}

Describe 'Where the image is downloaded from' {
    BeforeAll {
        $script:DockerHubReference = "docker.io/gumdi/alcove@$AlcoveImageDigest"
        $script:GhcrReference = "ghcr.io/georgetown-mdi/alcove@$AlcoveImageDigest"
        # Output naming a manifest other than the digest asked for: the wording
        # the mismatch check matches, staged rather than driven.
        $script:MismatchOutput = 'Error: copying system image from manifest list: Digest did not match, expected sha256:1, got sha256:2'
        $script:RefusedOutput = 'Error response from daemon: denied: requested access to the resource is denied'

        function Get-SaidLines {
            param($Output)
            return @($Output | Where-Object { $_ -is [System.Management.Automation.InformationRecord] } |
                    ForEach-Object { ([string] $_).TrimEnd() })
        }
    }

    BeforeEach {
        $script:AlcoveImageRepository = $AlcoveDockerHubRepository
        $script:Pulled = @()
        $script:PullFails = @{}
        # Nothing is on this PC unless a test says so.
        function Invoke-EngineQuiet { return @{ Ran = $true; Output = ''; ExitCode = 1 } }
        function Invoke-EnginePull {
            param([string] $Reference)
            $script:Pulled += $Reference
            $registry = ($Reference -split '/', 2)[0]
            if ($script:PullFails.ContainsKey($registry)) {
                return @{ Ran = $true; Output = $script:PullFails[$registry]; ExitCode = 1 }
            }
            return @{ Ran = $true; Output = "pulled $Reference"; ExitCode = 0 }
        }
    }

    It 'tries Docker Hub and then ghcr.io when nothing is chosen' {
        (@((Get-RepositoryCandidates -Choice '').Repositories) -join ' | ') |
            Should -Be 'docker.io/gumdi/alcove | ghcr.io/georgetown-mdi/alcove'
    }

    It 'keeps to the one registry ALCOVE_IMAGE_REGISTRY names, in each direction' {
        (@((Get-RepositoryCandidates -Choice 'ghcr.io').Repositories) -join ' | ') | Should -Be 'ghcr.io/georgetown-mdi/alcove'
        (@((Get-RepositoryCandidates -Choice 'docker.io').Repositories) -join ' | ') | Should -Be 'docker.io/gumdi/alcove'
    }

    It 'refuses a registry it does not download from' {
        $output = @(Get-RepositoryCandidates -Choice 'quay.io' 6>&1)
        $result = @($output | Where-Object { $_ -is [hashtable] })[0]
        $result.Ok | Should -BeFalse
        (Get-SaidLines $output)[0] |
            Should -BeExactly "  FAIL  ALCOVE_IMAGE_REGISTRY is set to 'quay.io', which is not a registry this launcher downloads from."
    }

    It 'downloads from Docker Hub and not from ghcr.io when that works' {
        $found = Find-AlcoveImage -Repositories (Get-RepositoryCandidates -Choice '').Repositories 6>$null

        $found | Should -BeTrue
        (@($script:Pulled) -join ' | ') | Should -Be $script:DockerHubReference
        Get-AlcoveImage | Should -Be $script:DockerHubReference
    }

    It 'downloads the same digest from ghcr.io after a failed Docker Hub download, and says so in one line' {
        $script:PullFails['docker.io'] = $script:RefusedOutput

        $output = @(Find-AlcoveImage -Repositories (Get-RepositoryCandidates -Choice '').Repositories 6>&1)

        @($output | Where-Object { $_ -is [bool] })[0] | Should -BeTrue
        (@($script:Pulled) -join ' | ') | Should -Be "$script:DockerHubReference | $script:GhcrReference"
        @(Get-SaidLines $output | Where-Object { $_ -like '  WARN*' }) |
            Should -Be @('  WARN  Could not download from Docker Hub; downloading the same image from ghcr.io instead.')
        Get-AlcoveImage | Should -Be $script:GhcrReference
    }

    It 'does not fall back when Docker Hub sends something other than the pinned digest' {
        $script:PullFails['docker.io'] = $script:MismatchOutput

        $output = @(Find-AlcoveImage -Repositories (Get-RepositoryCandidates -Choice '').Repositories 6>&1)

        @($output | Where-Object { $_ -is [bool] })[0] | Should -BeFalse
        (@($script:Pulled) -join ' | ') | Should -Be $script:DockerHubReference
        (Get-SaidLines $output) | Should -Contain '  FAIL  Docker Hub sent an image that does not match the pinned digest.'
    }

    It 'does not fall back when ALCOVE_IMAGE_REGISTRY keeps it to Docker Hub' {
        $script:PullFails['docker.io'] = $script:RefusedOutput

        $output = @(Find-AlcoveImage -Repositories (Get-RepositoryCandidates -Choice 'docker.io').Repositories 6>&1)

        @($output | Where-Object { $_ -is [bool] })[0] | Should -BeFalse
        (@($script:Pulled) -join ' | ') | Should -Be $script:DockerHubReference
        (Get-SaidLines $output) | Should -Contain '        ALCOVE_IMAGE_REGISTRY is set to docker.io, so no other registry was tried.'
    }

    It 'downloads from ghcr.io alone when ALCOVE_IMAGE_REGISTRY names it' {
        $found = Find-AlcoveImage -Repositories (Get-RepositoryCandidates -Choice 'ghcr.io').Repositories 6>$null

        $found | Should -BeTrue
        (@($script:Pulled) -join ' | ') | Should -Be $script:GhcrReference
    }

    It 'uses an image already on this PC without downloading it' {
        function Invoke-EngineQuiet {
            param([string[]] $EngineArgs)
            if ($EngineArgs[-1] -like 'ghcr.io/*') { return @{ Ran = $true; Output = ''; ExitCode = 0 } }
            return @{ Ran = $true; Output = ''; ExitCode = 1 }
        }

        $found = Find-AlcoveImage -Repositories (Get-RepositoryCandidates -Choice '').Repositories 6>$null

        $found | Should -BeTrue
        @($script:Pulled).Count | Should -Be 0
        Get-AlcoveImage | Should -Be $script:GhcrReference
    }

    It 'tells the console the registry it downloaded from and the digest it runs' {
        $script:AlcoveImageRepository = $AlcoveGhcrRepository
        $engineArgs = Get-ConsoleEngineArgs -ContainerName 'alcove-console-1' -ConsolePort 3000 `
            -DataMount 'C:\work'

        $engineArgs | Should -Contain 'JOB_IMAGE_REGISTRY=ghcr.io'
        $engineArgs | Should -Contain "JOB_IMAGE_DIGEST=$AlcoveImageDigest"
        $engineArgs[-2] | Should -Be $script:GhcrReference
    }
}

Describe 'Show-FromContainer' {
    It 'blanks a raw carriage return rather than letting it rewrite the line' {
        # Left alone, a raw CR pulls the cursor back over output already on
        # the line.
        $records = Show-FromContainer -Text ('before' + [char]13 + 'after') 6>&1
        $text = @($records | ForEach-Object { [string] $_ }) -join ''

        $text | Should -Match 'before after'
        $text | Should -Not -Match ([string] [char]13)
    }
}

Describe 'Read-YesNo' {
    It 'takes the answers it knows, whatever their case' {
        # A child run rather than this session: every answer has to come from a
        # prompt, which is the thing under test. That a redirected standard
        # input answers one is held by a case in the flow suite below.
        $command = ". '$launcherScript' -LoadFunctionsOnly; " +
            "`$said = @(); " +
            "foreach (`$n in 1..8) { `$said += [string] (Read-YesNo -Prompt 'q' -DefaultYes) }; " +
            "'SAID:' + (`$said -join ',')"
        $run = Start-LauncherChild -Arguments @(
            '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', $command) `
            -InputLines @('y', 'Y', 'yes', 'YES', 'n', 'N', 'no', ' No ')

        $stdout = ([string] $run.Output).Trim()
        $shape = "timedout=$($run.TimedOut) exit=$($run.Exit) out=$($stdout -replace '\s+', ' ')"
        $run.TimedOut | Should -BeFalse -Because $shape
        $stdout | Should -Match 'SAID:True,True,True,True,False,False,False,False' -Because $shape
    }

    It 'takes a blank answer as the default the prompt capitalises' {
        $command = ". '$launcherScript' -LoadFunctionsOnly; " +
            "'SAID:' + [string] (Read-YesNo -Prompt 'q' -DefaultYes) + " +
            "',' + [string] (Read-YesNo -Prompt 'q')"
        $run = Start-LauncherChild -Arguments @(
            '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', $command) `
            -InputLines @('', '   ')

        $stdout = ([string] $run.Output).Trim()
        $shape = "timedout=$($run.TimedOut) exit=$($run.Exit) out=$($stdout -replace '\s+', ' ')"
        $run.TimedOut | Should -BeFalse -Because $shape
        $stdout | Should -Match 'SAID:True,False' -Because $shape
    }

    It 'puts the question again until the answer is one it knows' {
        # The whole reason this reader exists: a word meaning no, and a
        # keystroke meaning nothing, are neither of them the default.
        $command = ". '$launcherScript' -LoadFunctionsOnly; " +
            "'SAID:' + [string] (Read-YesNo -Prompt 'q' -DefaultYes)"
        $run = Start-LauncherChild -Arguments @(
            '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', $command) `
            -InputLines @('B', 'maybe', 'n')

        $stdout = ([string] $run.Output).Trim()
        $shape = "timedout=$($run.TimedOut) exit=$($run.Exit) out=$($stdout -replace '\s+', ' ')"
        $run.TimedOut | Should -BeFalse -Because $shape
        $stdout | Should -Match 'SAID:False' -Because $shape
        # Once per answer it could not read.
        @([regex]::Matches($stdout, 'Answer y or n')).Count | Should -Be 2 -Because $shape
    }

    It 'answers as the setup script''s reader does, over every answer' {
        # The launcher asks its questions with a reader of its own so that a run
        # which could not load the setup script can still ask one, and this is
        # what holds that copy to Read-YesNoAnswer, the rule it copies: an edit
        # to either that the other did not get fails here.
        $answers = @('', '   ', 'y', 'Y', 'yes', 'YES', ' y ', 'n', 'N', 'no', 'NO', ' n ')
        $command = ". '$launcherScript' -LoadFunctionsOnly; " +
            ". '$setupScriptForLauncher' -LoadFunctionsOnly; " +
            "`$said = @(); " +
            "foreach (`$n in 1..$($answers.Count)) { `$said += " +
            "([string] (Read-YesNo -Prompt 'q' -DefaultYes) + '/' + " +
            "[string] (Read-YesNoAnswer -Prompt 'q' -DefaultYes)) }; " +
            "'SAID:' + (`$said -join ',')"
        # Each answer twice: one reader is asked, then the other, and the pair
        # is what the case compares.
        $lines = @()
        foreach ($answer in $answers) { $lines += $answer; $lines += $answer }
        $run = Start-LauncherChild -Arguments @(
            '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', $command) -InputLines $lines

        $stdout = ([string] $run.Output).Trim()
        $shape = "timedout=$($run.TimedOut) exit=$($run.Exit) out=$($stdout -replace '\s+', ' ')"
        $run.TimedOut | Should -BeFalse -Because $shape
        $said = ''
        if ($stdout -match 'SAID:(\S+)') { $said = $Matches[1] }
        $said | Should -Not -BeNullOrEmpty -Because $shape
        @($said -split ',').Count | Should -Be $answers.Count -Because $shape
        foreach ($pair in ($said -split ',')) {
            $halves = $pair -split '/'
            $halves[0] | Should -Be $halves[1] -Because "[$pair] $shape"
        }
    }
}

Describe 'Get-ScriptParameterName' {
    It 'reads the parameter names out of the script beside this one' {
        # What the launcher protects itself with across the dot-source: the
        # names come from the two param() blocks rather than from a list.
        $names = Get-ScriptParameterName -Path (Join-Path (Split-Path -Parent $launcherScript) 'Setup-AlcoveFileDrop.ps1')

        $names | Should -Contain 'VolumeName'
        $names | Should -Contain 'Server'
        $names | Should -Contain 'LoadFunctionsOnly'
    }

    It 'reads its own' {
        $names = Get-ScriptParameterName -Path $launcherScript

        $names | Should -Contain 'VolumeName'
        $names | Should -Contain 'Port'
        # Common parameters belong to CmdletBinding rather than to the param()
        # block, and neither script's flow has a variable of its own to protect
        # from them.
        $names | Should -Not -Contain 'Verbose'
    }
}

Describe 'The Docker wrappers' {
    BeforeAll {
        $script:WrapperStubRoot = Join-Path $env:TEMP ('alcove-launcher-docker-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        $script:NoDockerRoot = Join-Path $script:WrapperStubRoot 'none'
        $script:BlankLineDockerRoot = Join-Path $script:WrapperStubRoot 'blankline'
        New-Item -ItemType Directory -Path $script:NoDockerRoot -Force | Out-Null
        New-Item -ItemType Directory -Path $script:BlankLineDockerRoot -Force | Out-Null

        # The doctor writes its lines to standard error, a blank one among
        # them, and each redirected line reaches the wrapper as an error record
        # whose ToString() answers with a type name when the line it holds is
        # empty.
        Set-Content -LiteralPath (Join-Path $script:BlankLineDockerRoot 'docker.cmd') -Encoding Ascii -Value @(
            '@echo off',
            '>&2 echo FAIL: /rz could not be read.',
            '>&2 echo(',
            '>&2 echo COULD NOT RUN THE CHECKS',
            'exit /b 69')

        function Invoke-WithPath {
            <#  -RootOnly leaves the Windows folders off the PATH: a hosted
                runner keeps a real docker in one of them. #>
            param(
                [Parameter(Mandatory = $true)][string] $Root,
                [Parameter(Mandatory = $true)][scriptblock] $Call,
                [switch] $RootOnly
            )

            $originalPath = $env:PATH
            try {
                $env:PATH = if ($RootOnly) { $Root }
                else { @($Root, (Join-Path $env:SystemRoot 'System32'), $env:SystemRoot) -join ';' }
                return (& $Call)
            } finally {
                $env:PATH = $originalPath
            }
        }
    }

    AfterAll {
        Remove-Item -LiteralPath $script:WrapperStubRoot -Recurse -Force -ErrorAction SilentlyContinue
    }

    It 'answers a PC with no docker without borrowing an earlier code' {
        # A native command run first, leaving a 0 in $LASTEXITCODE, so that the
        # answers below cannot have been taken from there -- a 0 would read as
        # an engine that ran and was happy. What such a call does without the
        # guard, raise rather than answer, has a case of its own in the setup
        # script's suite.
        & cmd /c exit 0

        $quiet = Invoke-WithPath -Root $script:NoDockerRoot -RootOnly -Call { Invoke-EngineQuiet -EngineArgs @('version') }
        $pulled = Invoke-WithPath -Root $script:NoDockerRoot -RootOnly -Call { Invoke-EnginePull -Reference 'ghcr.io/georgetown-mdi/alcove:latest' }

        $quiet.Ran | Should -Be $false
        $quiet.ExitCode | Should -Not -Be 0
        $quiet.Output | Should -Match 'docker is not a command'
        $pulled.Ran | Should -Be $false
        $pulled.ExitCode | Should -Not -Be 0
    }

    It 'carries the doctor''s lines back, a blank one as a blank line' {
        $ErrorActionPreference = 'Stop'

        $result = Invoke-WithPath -Root $script:BlankLineDockerRoot -Call { Invoke-EngineQuiet -EngineArgs @('run') }

        $result.Ran | Should -Be $true
        $result.ExitCode | Should -Be 69
        (@($result.Output -split '\r?\n') -join '|') |
            Should -Be 'FAIL: /rz could not be read.||COULD NOT RUN THE CHECKS'
    }
}

Describe 'The engine the launcher chooses' {
    BeforeAll {
        function Get-ChoiceScreen {
            param($Output)
            return (@($Output | Where-Object { $_ -is [System.Management.Automation.InformationRecord] } |
                        ForEach-Object { ([string] $_).TrimEnd() }) -join "`n")
        }
    }

    BeforeEach {
        $script:EnginesAsked = @()
    }

    It 'chooses podman when docker is not installed' {
        function Invoke-EngineQuiet {
            param([string[]] $EngineArgs, [string] $Engine)
            $script:EnginesAsked += $Engine
            if ($Engine -eq 'podman') { return @{ Ran = $true; Output = ''; ExitCode = 0 } }
            return @{ Ran = $false; Output = "$Engine is not a command on this PC."; ExitCode = 127 }
        }

        Find-ContainerEngine | Should -Be 'podman'
        ($script:EnginesAsked -join ',') | Should -Be 'docker,podman'
    }

    It 'chooses podman when docker is installed but does not answer' {
        function Invoke-EngineQuiet {
            param([string[]] $EngineArgs, [string] $Engine)
            $script:EnginesAsked += $Engine
            if ($Engine -eq 'podman') { return @{ Ran = $true; Output = ''; ExitCode = 0 } }
            return @{ Ran = $true; Output = 'error during connect: is the docker daemon running?'; ExitCode = 1 }
        }

        Find-ContainerEngine | Should -Be 'podman'
        ($script:EnginesAsked -join ',') | Should -Be 'docker,podman'
    }

    It 'keeps docker when it answers, without asking podman' {
        function Invoke-EngineQuiet {
            param([string[]] $EngineArgs, [string] $Engine)
            $script:EnginesAsked += $Engine
            return @{ Ran = $true; Output = ''; ExitCode = 0 }
        }

        Find-ContainerEngine | Should -Be 'docker'
        ($script:EnginesAsked -join ',') | Should -Be 'docker'
    }

    It 'skips an engine that is not there rather than choosing it' {
        Find-ContainerEngine -Candidates @('alcove-no-such-engine') | Should -BeNullOrEmpty
    }

    It 'says neither engine is installed when neither is' {
        function Test-EngineCommand { param([string] $Engine) return $false }

        $screen = Get-ChoiceScreen @(Show-NoEngine 6>&1)

        $screen | Should -BeExactly (@(
                '  FAIL  Neither docker nor podman is installed on this PC.',
                '        Install Docker Desktop, start it, and run this again.') -join "`n")
    }

    It 'names the Podman machine when podman alone is installed and does not answer' {
        function Test-EngineCommand { param([string] $Engine) return ($Engine -eq 'podman') }

        $screen = Get-ChoiceScreen @(Show-NoEngine 6>&1)

        $screen | Should -BeExactly (@(
                '  FAIL  Podman is installed but is not answering.',
                '        Start the Podman machine with "podman machine start", and run',
                '        this script again.') -join "`n")
    }
}

Describe 'The console argument vector' {
    It 'publishes to host loopback and keeps nothing' {
        $engineArgs = Get-ConsoleEngineArgs -ContainerName 'alcove-console-1' -ConsolePort 3000 `
            -DataMount 'C:\work'

        # The publish binding is the console's whole reachability control: the
        # job API carries no authentication.
        $engineArgs | Should -Contain '127.0.0.1:3000:3000'
        $engineArgs | Should -Contain '--rm'
        $engineArgs | Should -Contain 'JOB_DATA_ROOT=/data'
        $engineArgs | Should -Contain 'C:\work:/data'
        $engineArgs[-1] | Should -Be 'serve'
    }

    It 'leaves the input and rendezvous mounts out of a single-folder console' {
        $engineArgs = Get-ConsoleEngineArgs -ContainerName 'alcove-console-1' -ConsolePort 3000 `
            -DataMount 'C:\work'

        ($engineArgs -join ' ') | Should -Not -Match 'JOB_INPUT_DIR'
        ($engineArgs -join ' ') | Should -Not -Match 'JOB_RENDEZVOUS_DIR'
    }

    It 'mounts the split folders when they are given' {
        $engineArgs = Get-ConsoleEngineArgs -ContainerName 'alcove-console-1' -ConsolePort 8080 `
            -DataMount 'C:\work' -InputMount 'C:\input' -RendezvousMount 'alcove-sync'

        $engineArgs | Should -Contain '127.0.0.1:8080:3000'
        $engineArgs | Should -Contain 'JOB_INPUT_DIR=/input'
        $engineArgs | Should -Contain 'C:\input:/input'
        $engineArgs | Should -Contain 'JOB_RENDEZVOUS_DIR=/rendezvous'
        # A named volume mounts by name exactly as a host path does.
        $engineArgs | Should -Contain 'alcove-sync:/rendezvous'
    }

    It 'passes the shared folder name beside a rendezvous mount' {
        $engineArgs = Get-ConsoleEngineArgs -ContainerName 'alcove-console-1' -ConsolePort 3000 `
            -DataMount 'C:\work' -RendezvousMount 'alcove-sync' -RendezvousName 'agency-a-agency-b'

        $engineArgs | Should -Contain 'JOB_RENDEZVOUS_NAME=agency-a-agency-b'
    }

    It 'passes the shared folder name with no rendezvous mount at all' {
        # A single-folder console rendezvouses out of the data mount, which the
        # container sees as /data: the operator's folder still has a name.
        $engineArgs = Get-ConsoleEngineArgs -ContainerName 'alcove-console-1' -ConsolePort 3000 `
            -DataMount 'C:\work' -RendezvousName 'county-exchange'

        $engineArgs | Should -Contain 'JOB_RENDEZVOUS_NAME=county-exchange'
        ($engineArgs -join ' ') | Should -Not -Match 'JOB_RENDEZVOUS_DIR'
    }

    It 'passes an empty name when there is none to give' {
        $engineArgs = Get-ConsoleEngineArgs -ContainerName 'alcove-console-1' -ConsolePort 3000 `
            -DataMount 'C:\work'

        # The variable travels empty rather than being left out: an omitted one
        # has the console name the folder after the mount point THIS script
        # picked, and mint that as the name the partner is told to look for.
        $engineArgs | Should -Contain 'JOB_RENDEZVOUS_NAME='
    }

    It 'reaches a pair on one share through one mount and a path for each' {
        # The shape a pair on one share takes: one volume over the folder that
        # holds both, and each folder named as a path within it.
        $engineArgs = Get-ConsoleEngineArgs -ContainerName 'alcove-console-1' -ConsolePort 3000 `
            -DataMount 'C:\work' -RendezvousMount 'alcove-sync' `
            -RendezvousName 'from-clinic' -InboundLeg 'from-clinic' `
            -OutboundLeg 'to-clinic' -OutboundName 'to-clinic'

        $engineArgs | Should -Contain 'JOB_RENDEZVOUS_DIR=/rendezvous/from-clinic'
        $engineArgs | Should -Contain 'JOB_RENDEZVOUS_OUTBOUND_DIR=/rendezvous/to-clinic'
        $engineArgs | Should -Contain 'alcove-sync:/rendezvous'
        $engineArgs | Should -Contain 'JOB_RENDEZVOUS_NAME=from-clinic'
        $engineArgs | Should -Contain 'JOB_RENDEZVOUS_OUTBOUND_NAME=to-clinic'
        # One mount, so there is no second one to bind.
        ($engineArgs -join ' ') | Should -Not -Match ':/rendezvous-out'
    }

    It 'reaches a pair that cannot share a mount through two mounts' {
        $engineArgs = Get-ConsoleEngineArgs -ContainerName 'alcove-console-1' -ConsolePort 3000 `
            -DataMount 'C:\work' -RendezvousMount 'C:\drops\from-clinic' `
            -RendezvousName 'from-clinic' -OutboundMount 'alcove-sync-outbound' `
            -OutboundName 'to-clinic'

        $engineArgs | Should -Contain 'JOB_RENDEZVOUS_DIR=/rendezvous'
        $engineArgs | Should -Contain 'C:\drops\from-clinic:/rendezvous'
        $engineArgs | Should -Contain 'JOB_RENDEZVOUS_OUTBOUND_DIR=/rendezvous-out'
        $engineArgs | Should -Contain 'alcove-sync-outbound:/rendezvous-out'
        $engineArgs | Should -Contain 'JOB_RENDEZVOUS_OUTBOUND_NAME=to-clinic'
    }

    It 'leaves the outbound variables out of a console with one folder' {
        # The outbound directory variable is the console's only signal that a
        # pair is provisioned, so -- unlike the name -- it never travels empty:
        # an empty one would have the console refuse every shared-folder
        # exchange rather than run the single-folder one this is.
        $engineArgs = Get-ConsoleEngineArgs -ContainerName 'alcove-console-1' -ConsolePort 3000 `
            -DataMount 'C:\work' -RendezvousMount 'alcove-sync' -RendezvousName 'from-clinic'

        ($engineArgs -join ' ') | Should -Not -Match 'JOB_RENDEZVOUS_OUTBOUND_DIR'
        ($engineArgs -join ' ') | Should -Not -Match 'JOB_RENDEZVOUS_OUTBOUND_NAME'
    }

    It 'passes an empty name for a drive root, through the name it derives' {
        # The whole path the launcher takes for a folder it cannot name, driven
        # end to end: the drive root reduces to no name, and that is what reaches
        # the vector.
        $engineArgs = Get-ConsoleEngineArgs -ContainerName 'alcove-console-1' -ConsolePort 3000 `
            -DataMount 'D:\' -RendezvousName (Get-RendezvousFolderName -Path 'D:\')

        $engineArgs | Should -Contain 'JOB_RENDEZVOUS_NAME='
        ($engineArgs -join ' ') | Should -Not -Match 'JOB_RENDEZVOUS_NAME=\S'
    }

    It 'passes the launcher variables it is given, ahead of the image' {
        $engineArgs = Get-ConsoleEngineArgs -ContainerName 'alcove-console-1' -ConsolePort 3000 `
            -DataMount 'C:\work' -LauncherEnvArgs @('--env', 'JOB_LAUNCHER_PATH=C:\alcove\Start-Alcove.ps1')

        $engineArgs | Should -Contain 'JOB_LAUNCHER_PATH=C:\alcove\Start-Alcove.ps1'
        $engineArgs[-1] | Should -Be 'serve'

        $bare = Get-ConsoleEngineArgs -ContainerName 'alcove-console-1' -ConsolePort 3000 -DataMount 'C:\work'
        ($bare -join ' ') | Should -Not -Match 'JOB_LAUNCHER'
    }
}

Describe 'Where the launcher and its folders are, for the hand-off' {
    BeforeAll {
        $script:HostRoot = (Get-Item -LiteralPath $TestDrive).FullName
        foreach ($name in 'work', 'input', 'shared', 'out') {
            New-Item -ItemType Directory -Path (Join-Path $script:HostRoot $name) -Force | Out-Null
        }
    }

    It 'names a folder this session can open by its full path, a relative one included' {
        Push-Location -LiteralPath $script:HostRoot
        try {
            Get-HostFolderPath -Path 'work' | Should -Be (Join-Path $script:HostRoot 'work')
        } finally { Pop-Location }
    }

    It 'names a drive or network path it cannot open as typed, and anything else not at all' {
        Get-HostFolderPath -Path '\\alcove-ci-server\exchange\drop' | Should -Be '\\alcove-ci-server\exchange\drop'
        Get-HostFolderPath -Path 'Q:\no-such-folder' | Should -Be 'Q:\no-such-folder'
        Get-HostFolderPath -Path 'no-such-folder' | Should -Be ''
        Get-HostFolderPath -Path '' | Should -Be ''
    }

    It 'passes the launcher and every folder it was given' {
        $engineArgs = @(Get-LauncherEnvArgs -LauncherPath 'C:\alcove\Start-Alcove.ps1' `
                -DataRoot (Join-Path $script:HostRoot 'work') -InputDir (Join-Path $script:HostRoot 'input') `
                -RendezvousDir (Join-Path $script:HostRoot 'shared') `
                -RendezvousOutboundDir (Join-Path $script:HostRoot 'out'))

        $engineArgs | Should -Contain 'JOB_LAUNCHER_PATH=C:\alcove\Start-Alcove.ps1'
        $engineArgs | Should -Contain "JOB_DATA_ROOT_HOST_PATH=$(Join-Path $script:HostRoot 'work')"
        $engineArgs | Should -Contain "JOB_INPUT_DIR_HOST_PATH=$(Join-Path $script:HostRoot 'input')"
        $engineArgs | Should -Contain "JOB_RENDEZVOUS_DIR_HOST_PATH=$(Join-Path $script:HostRoot 'shared')"
        $engineArgs | Should -Contain "JOB_RENDEZVOUS_OUTBOUND_DIR_HOST_PATH=$(Join-Path $script:HostRoot 'out')"
        ($engineArgs -join ' ') | Should -Not -Match 'JOB_LAUNCHER_NETWORK_SHARE|JOB_LAUNCHER_VOLUME_NAME'
    }

    It 'passes the volume name with the network-share flag, and without it only with a share' {
        $withShare = @(Get-LauncherEnvArgs -LauncherPath 'C:\alcove\Start-Alcove.ps1' `
                -DataRoot (Join-Path $script:HostRoot 'work') -NetworkShare -VolumeName 'alcove-two')
        $withShare | Should -Contain 'JOB_LAUNCHER_NETWORK_SHARE=1'
        $withShare | Should -Contain 'JOB_LAUNCHER_VOLUME_NAME=alcove-two'

        $withoutShare = @(Get-LauncherEnvArgs -LauncherPath 'C:\alcove\Start-Alcove.ps1' `
                -DataRoot (Join-Path $script:HostRoot 'work') -VolumeName 'alcove-two')
        ($withoutShare -join ' ') | Should -Not -Match 'JOB_LAUNCHER_VOLUME_NAME'
    }

    It 'passes only the folders it was given, and the network-share flag when set' {
        $engineArgs = @(Get-LauncherEnvArgs -LauncherPath 'C:\alcove\Start-Alcove.ps1' `
                -DataRoot (Join-Path $script:HostRoot 'work') -NetworkShare)

        ($engineArgs -join ' ') | Should -Not -Match 'JOB_INPUT_DIR_HOST_PATH|JOB_RENDEZVOUS_DIR_HOST_PATH|OUTBOUND'
        $engineArgs | Should -Contain 'JOB_LAUNCHER_NETWORK_SHARE=1'
    }

    It 'passes the folders as they stand, so a relative one is never made into a different path' {
        Push-Location -LiteralPath $script:HostRoot
        try {
            @(Get-LauncherEnvArgs -LauncherPath 'C:\alcove\Start-Alcove.ps1' -DataRoot 'work').Count | Should -Be 0
            $settled = Get-HostFolderPath -Path 'work'
        } finally { Pop-Location }
        $engineArgs = @(Get-LauncherEnvArgs -LauncherPath 'C:\alcove\Start-Alcove.ps1' -DataRoot $settled)
        $engineArgs | Should -Contain "JOB_DATA_ROOT_HOST_PATH=$(Join-Path $script:HostRoot 'work')"
    }

    It 'passes nothing where the launcher, the working folder, or a folder''s full path is missing' {
        @(Get-LauncherEnvArgs -DataRoot (Join-Path $script:HostRoot 'work')).Count | Should -Be 0
        @(Get-LauncherEnvArgs -LauncherPath 'C:\alcove\Start-Alcove.ps1').Count | Should -Be 0
        @(Get-LauncherEnvArgs -LauncherPath 'C:\alcove\Start-Alcove.ps1' `
                -DataRoot (Join-Path $script:HostRoot 'work') -InputDir 'no-such-folder').Count | Should -Be 0
    }
}

Describe 'The exchange argument vector' {
    It 'mounts what the console mounts, for each layout' {
        $layouts = @(
            @{ DataMount = 'C:\work' },
            @{ DataMount = 'C:\work'; InputMount = 'C:\input'; RendezvousMount = 'alcove-sync' },
            @{ DataMount = 'C:\work'; RendezvousMount = 'C:\drops\from-clinic'; OutboundMount = 'alcove-sync-outbound' })
        foreach ($layout in $layouts) {
            $console = Get-ConsoleEngineArgs -ContainerName 'alcove-console-1' -ConsolePort 3000 @layout
            $exchange = Get-ExchangeEngineArgs -InputName 'clients.csv' @layout
            $volumes = {
                param($EngineArgs)
                for ($i = 1; $i -lt $EngineArgs.Count; $i++) {
                    if ($EngineArgs[$i - 1] -eq '--volume') { $EngineArgs[$i] }
                }
            }
            (@(& $volumes $exchange) -join ' ') | Should -Be (@(& $volumes $console) -join ' ') `
                -Because ($layout.Keys -join ',')
        }
    }

    It 'runs alcove exchange in /data on its alcove.yaml, and starts no console' {
        $exchange = Get-ExchangeEngineArgs -DataMount 'C:\work' -InputName 'clients.csv'

        $exchange[0..1] -join ' ' | Should -Be 'run --rm'
        $exchange[$exchange.IndexOf('--workdir') + 1] | Should -Be '/data'
        ($exchange[-7..-1]) -join ' ' |
            Should -Be "$(Get-AlcoveImage) exchange --config-file /data/alcove.yaml --log-file=exchange.log /data/clients.csv ./"
        ($exchange -join ' ') | Should -Not -Match '--publish|--name|--detach|serve'
    }

    It 'reads the input file from the input folder when there is one' {
        $exchange = Get-ExchangeEngineArgs -DataMount 'C:\work' -InputMount 'C:\input' -InputName 'clients.csv'

        $exchange[-2] | Should -Be '/input/clients.csv'
    }

    It 'takes a file name for -Exchange, and refuses a path or nothing' {
        Test-ExchangeName -Name 'clients.csv' | Should -BeTrue
        Test-ExchangeName -Name '-clients.csv' | Should -BeTrue
        foreach ($name in '', 'sub\clients.csv', '..\clients.csv', 'sub/clients.csv') {
            Test-ExchangeName -Name $name | Should -BeFalse -Because "'$name'"
        }
    }
}

Describe 'The mount a pair of folders shares' {
    BeforeAll {
        # Built through the setup script's own resolution rather than by hand,
        # so an edit to what it reports about a network path is an edit this
        # suite runs.
        function Resolve-Pair {
            param([string] $Inbound, [string] $Outbound)
            return @{
                Inbound  = (Resolve-DropPath -Raw $Inbound)
                Outbound = (Resolve-DropPath -Raw $Outbound)
            }
        }
    }

    It 'mounts the folder that holds both and names each folder within it' {
        $pair = Resolve-Pair '\\fileserver\exchange\clinic-study\from-clinic' `
            '\\fileserver\exchange\clinic-study\to-clinic'
        $plan = Resolve-SharedShareMount -Inbound $pair.Inbound -Outbound $pair.Outbound

        $plan.Shared | Should -BeTrue
        $plan.Server | Should -Be 'fileserver'
        $plan.Share | Should -Be 'exchange'
        $plan.SubPath | Should -Be 'clinic-study'
        $plan.InboundLeg | Should -Be 'from-clinic'
        $plan.OutboundLeg | Should -Be 'to-clinic'
    }

    It 'keeps the whole of a folder path that is more than one segment deep' {
        $pair = Resolve-Pair '\\fileserver\exchange\study\in\drop' `
            '\\fileserver\exchange\study\out\drop'
        $plan = Resolve-SharedShareMount -Inbound $pair.Inbound -Outbound $pair.Outbound

        $plan.SubPath | Should -Be 'study'
        $plan.InboundLeg | Should -Be 'in/drop'
        $plan.OutboundLeg | Should -Be 'out/drop'
    }

    It 'falls back to the share root when the two sit at the top of it' {
        # The case the guidance exists to avoid: the container then reaches the
        # whole share rather than one exchange folder.
        $pair = Resolve-Pair '\\fileserver\exchange\from-clinic' `
            '\\fileserver\exchange\to-clinic'
        $plan = Resolve-SharedShareMount -Inbound $pair.Inbound -Outbound $pair.Outbound

        $plan.Shared | Should -BeTrue
        $plan.SubPath | Should -BeNullOrEmpty
        $plan.InboundLeg | Should -Be 'from-clinic'
        $plan.OutboundLeg | Should -Be 'to-clinic'
    }

    It 'matches the shared part without case and reads either separator' {
        $pair = Resolve-Pair '//fileserver/exchange/Clinic-Study/from-clinic' `
            '\\FILESERVER\Exchange\clinic-study\to-clinic'
        $plan = Resolve-SharedShareMount -Inbound $pair.Inbound -Outbound $pair.Outbound

        $plan.Shared | Should -BeTrue
        $plan.InboundLeg | Should -Be 'from-clinic'
        $plan.OutboundLeg | Should -Be 'to-clinic'
    }

    It 'gives no shared mount for two shares on one server' {
        $pair = Resolve-Pair '\\fileserver\inbound\drop' '\\fileserver\outbound\drop'
        (Resolve-SharedShareMount -Inbound $pair.Inbound -Outbound $pair.Outbound).Shared |
            Should -BeFalse
    }

    It 'gives no shared mount for two servers' {
        $pair = Resolve-Pair '\\fileserver-a\exchange\in' '\\fileserver-b\exchange\out'
        (Resolve-SharedShareMount -Inbound $pair.Inbound -Outbound $pair.Outbound).Shared |
            Should -BeFalse
    }

    It 'gives no shared mount when a folder is on this PC' {
        # A folder on this PC is bind-mounted as it stands, so there is no
        # volume for it to share.
        $network = Resolve-DropPath -Raw '\\fileserver\exchange\in'
        $local = @{ Kind = 'Local'; LocalPath = 'C:\drops\out' }

        (Resolve-SharedShareMount -Inbound $network -Outbound $local).Shared | Should -BeFalse
        (Resolve-SharedShareMount -Inbound $local -Outbound $network).Shared | Should -BeFalse
        (Resolve-SharedShareMount -Inbound $local -Outbound $local).Shared | Should -BeFalse
    }
}

Describe 'The credential a pair of folders on one server takes' {
    BeforeEach {
        # What a run starts from, so that no case here reads what another left:
        # the flow drops both once the volumes are made.
        $script:AlcoveShareCredential = $null
        $script:AlcoveShareCredentialServer = ''
        $script:CredentialAsks = 0
        $script:ReusePrompts = @()
        $script:VolumeUsers = @()
    }

    It 'asks once for two shares of one server' {
        # The three things this function reaches that no session here can: the
        # password prompt reads the console rather than a redirect, and the
        # volume and the batteries reach the engine. What each is asked to do
        # is driven by the flow cases below against a stub engine; the
        # bookkeeping around them is what the cases here are for.
        function Read-ShareCredential {
            $script:CredentialAsks++
            return @{ Username = 'alcoveci'; Domain = ''; Password = 'hunter2' }
        }
        # As an empty answer is read: the question the second share asks
        # defaults to the answer already given.
        function Read-YesNo {
            param([string] $Prompt, [switch] $DefaultYes)
            $script:ReusePrompts += $Prompt
            return [bool] $DefaultYes
        }
        function New-ShareVolume { return $true }
        function Invoke-DoctorLoop { return $true }

        $inbound = New-RendezvousShareMount -VolumeName 'alcoveci-in' -Server 'fs-04' -Share 'exchange' `
            -Legs @(@{ Label = 'the folder your partner writes into'; Path = 'from-clinic' }) 6>&1
        $outbound = New-RendezvousShareMount -VolumeName 'alcoveci-out' -Server 'fs-04' -Share 'outbound' `
            -Legs @(@{ Label = 'the folder you write into'; Path = 'to-clinic' }) 6>&1
        $said = @(@($inbound) + @($outbound) | ForEach-Object { [string] $_ }) -join ' '

        $script:CredentialAsks | Should -Be 1 -Because $said
        @([regex]::Matches($said, 'Credentials for the file server')).Count | Should -Be 1 -Because $said
        # The second share names the share it is asking about, so the
        # operator can tell which one the answer would be used for.
        @($script:ReusePrompts).Count | Should -Be 1 -Because $said
        $script:ReusePrompts[0] | Should -Be 'Use the same credentials for \\fs-04\outbound? [Y/n]' -Because $said
        $script:AlcoveShareCredentialServer | Should -Be 'fs-04' -Because $said
    }

    It 'asks again when the operator declines reuse' {
        # Two shares of one server reached by different accounts: the
        # question is how the second account is given, and the answer the
        # volume is made from is the one just typed.
        function Read-ShareCredential {
            $script:CredentialAsks++
            return @{ Username = ('alcoveci' + $script:CredentialAsks); Domain = ''; Password = 'hunter2' }
        }
        function Read-YesNo {
            param([string] $Prompt, [switch] $DefaultYes)
            $script:ReusePrompts += $Prompt
            return $false
        }
        function New-ShareVolume {
            param($VolumeName, $Server, $Share, $SubPath, $Username, $Password, $Domain)
            $script:VolumeUsers += $Username
            return $true
        }
        function Invoke-DoctorLoop { return $true }

        $inbound = New-RendezvousShareMount -VolumeName 'alcoveci-in' -Server 'fs-04' -Share 'exchange' `
            -Legs @(@{ Label = 'the folder your partner writes into'; Path = 'from-clinic' }) 6>&1
        $outbound = New-RendezvousShareMount -VolumeName 'alcoveci-out' -Server 'fs-04' -Share 'outbound' `
            -Legs @(@{ Label = 'the folder you write into'; Path = 'to-clinic' }) 6>&1
        $said = @(@($inbound) + @($outbound) | ForEach-Object { [string] $_ }) -join ' '

        $script:CredentialAsks | Should -Be 2 -Because $said
        @([regex]::Matches($said, 'Credentials for the file server')).Count | Should -Be 2 -Because $said
        @($script:ReusePrompts).Count | Should -Be 1 -Because $said
        (@($script:VolumeUsers) -join ' ') | Should -Be 'alcoveci1 alcoveci2' -Because $said
        $script:AlcoveShareCredential.Username | Should -Be 'alcoveci2' -Because $said
        $script:AlcoveShareCredentialServer | Should -Be 'fs-04' -Because $said
    }

    It 'asks for each of two servers' {
        function Read-ShareCredential {
            $script:CredentialAsks++
            return @{ Username = 'alcoveci'; Domain = ''; Password = 'hunter2' }
        }
        # Defined here as well as asserted below: a branch that reached it
        # would otherwise read the console, which this session has none of.
        function Read-YesNo {
            param([string] $Prompt, [switch] $DefaultYes)
            $script:ReusePrompts += $Prompt
            return $false
        }
        function New-ShareVolume { return $true }
        function Invoke-DoctorLoop { return $true }

        $inbound = New-RendezvousShareMount -VolumeName 'alcoveci-in' -Server 'fs-04' -Share 'exchange' `
            -Legs @(@{ Label = 'the folder your partner writes into'; Path = 'from-clinic' }) 6>&1
        $outbound = New-RendezvousShareMount -VolumeName 'alcoveci-out' -Server 'fs-09' -Share 'exchange' `
            -Legs @(@{ Label = 'the folder you write into'; Path = 'to-clinic' }) 6>&1
        $said = @(@($inbound) + @($outbound) | ForEach-Object { [string] $_ }) -join ' '

        $script:CredentialAsks | Should -Be 2 -Because $said
        @($script:ReusePrompts).Count | Should -Be 0 -Because $said
        $script:AlcoveShareCredentialServer | Should -Be 'fs-09' -Because $said
    }

    It 'drops both halves of the answer' {
        # The flow's own drop -- the finally around Part 2 and the call
        # before each exit within it -- runs in a child process whose script
        # scope no case here can read, so what is held here is that the drop
        # clears both the credential and the server it was given for.
        $script:AlcoveShareCredential = @{ Username = 'alcoveci'; Domain = ''; Password = 'hunter2' }
        $script:AlcoveShareCredentialServer = 'fs-04'

        Clear-ShareCredential

        $script:AlcoveShareCredential | Should -BeNullOrEmpty
        $script:AlcoveShareCredentialServer | Should -BeNullOrEmpty
    }

    AfterAll {
        # Left as the session found it: no answer held for a server.
        $script:AlcoveShareCredential = $null
        $script:AlcoveShareCredentialServer = ''
    }
}

Describe 'What the launcher prints under the checks' {
    BeforeAll {
        # What `alcove doctor` prints, recorded from the checks themselves:
        # apps/cli/src/doctor/mount.ts run against a folder that answers each
        # way, rendered by verdict.ts.
        $script:MountWriteDenied = @(
            'OK: /rz is readable.',
            'FAIL: could not write and rename in this folder (EACCES).',
            'MEANING: the mount reached a folder but Alcove cannot write in it. Either',
            '         the account this container runs as does not own the folder, or it',
            '         can open the folder but not create files in it, or the share is out',
            '         of space.',
            'ACTION:  see ''The folder cannot be written to'' on the troubleshooting page,',
            '         https://github.com/georgetown-mdi/alcove/blob/main/support/windows-network-filedrop/troubleshooting.md',
            'SKIP: refusing to create a file twice - not run.',
            'SKIP: renaming onto an existing file - not run.',
            'MEANING: an earlier check failed and stopped the run.',
            '',
            'NOT READY YET - follow the ACTION lines above and run this again.')
        $script:MountUnreadable = @(
            'FAIL: /rz could not be read (ENOENT).',
            'MEANING: the folder the exchange runs in is not there, or is not a directory',
            '         this process can list. Nothing about the share itself has been',
            '         established.',
            'ACTION:  check that the volume is mounted at this path and that the',
            '         container was started with it attached.',
            'SKIP: matching the file the network checks left behind - not run.',
            'SKIP: writing a file and renaming it into place - not run.',
            'SKIP: refusing to create a file twice - not run.',
            'SKIP: renaming onto an existing file - not run.',
            'MEANING: an earlier check failed and stopped the run.',
            '',
            'COULD NOT RUN THE CHECKS - fix the failure above and run this again.')
        $script:RefusedServer = @(
            '[2026-10-28T17:21:06.949Z] [ERROR] [doctor-probe] alcove doctor cannot run with the environment it was given: SMB_SERVER must not contain a path separator')

        $script:BatteryLead = @(
            'Running the checks. They take a moment, and everything they found',
            'is printed together when they finish.',
            '')

        function Get-LauncherScreen {
            <#  The lines a battery or a loop of them put on the screen, as one
                text to compare whole, so a change to a word of it fails the
                comparison. Write-Host output only: a function's return value
                travels the same merged stream and is not on the screen. #>
            param($Output)

            return (@($Output | Where-Object { $_ -is [System.Management.Automation.InformationRecord] } |
                        ForEach-Object { ([string] $_).TrimEnd() }) -join "`n")
        }

        function Invoke-StagedBattery {
            <#  Invoke-DoctorBattery over an engine that answers with the lines
                and exit code given, returning the screen and the code. The
                engine answers a version query with -EngineVersionExit. #>
            param([string[]] $Lines = @(), [int] $ExitCode, [int] $EngineVersionExit = 0)

            $script:StagedRun = @{ Ran = $true; Output = ($Lines -join [Environment]::NewLine); ExitCode = $ExitCode }
            $script:StagedVersion = @{ Ran = $true; Output = ''; ExitCode = $EngineVersionExit }
            function Invoke-EngineQuiet {
                param([string[]] $EngineArgs, [string] $Engine)
                if ($EngineArgs[0] -eq 'version') { return $script:StagedVersion }
                return $script:StagedRun
            }
            $output = @(Invoke-DoctorBattery -EngineArgs @('--volume', 'C:\data:/rz') `
                    -BatteryArgs @('doctor', 'mount', '/rz') 6>&1)
            return @{
                Screen = (Get-LauncherScreen $output)
                Code   = @($output | Where-Object { $_ -is [int] })[0]
            }
        }
    }

    It 'prints the doctor''s lines whole and nothing under a pass' {
        $run = Invoke-StagedBattery -Lines @('OK: /rz is readable.', '', 'READY') -ExitCode 0

        $run.Code | Should -Be 0
        $run.Screen | Should -BeExactly (($script:BatteryLead + @('OK: /rz is readable.', '', 'READY')) -join "`n")
    }

    It 'points a run that is not ready at the troubleshooting page' {
        $run = Invoke-StagedBattery -Lines $script:MountWriteDenied -ExitCode 78

        $run.Code | Should -Be 78
        $run.Screen | Should -BeExactly (($script:BatteryLead + $script:MountWriteDenied + @(
                    '',
                    "        The troubleshooting page explains each of these: $AlcoveTroubleshootingUrl")) -join "`n")
    }

    It 'points checks that could not run at their own ACTION line' {
        $run = Invoke-StagedBattery -Lines $script:MountUnreadable -ExitCode 69

        $run.Code | Should -Be 69
        $run.Screen | Should -BeExactly (($script:BatteryLead + $script:MountUnreadable + @(
                    '',
                    '        Follow the ACTION line above, then run this script again.')) -join "`n")
    }

    It 'names a refused value without blaming the launcher' {
        $run = Invoke-StagedBattery -Lines $script:RefusedServer -ExitCode 64

        $run.Code | Should -Be 64
        $run.Screen | Should -BeExactly (($script:BatteryLead + $script:RefusedServer + @(
                    '',
                    '  FAIL  The checks refused a value they were given, so nothing was tested.',
                    '        The line above names the value. SMB_SERVER is the server,',
                    '        SMB_SHARE the share, SMB_PATH the folder within it, and SMB_USER',
                    '        the username; correct the one it names and run this script again.',
                    '        Any other name is a value this script set, not one you typed:',
                    '        report it as a problem with this script.')) -join "`n")
        $run.Screen | Should -Not -Match 'defect'
    }

    It 'reads Docker''s own range as Docker failing, not as the folder' {
        $run = Invoke-StagedBattery -Lines @('docker: error during connect') -ExitCode 125

        $run.Code | Should -Be 125
        $run.Screen | Should -BeExactly (($script:BatteryLead + @(
                    'docker: error during connect',
                    '',
                    '  FAIL  Docker could not start the container (exit 125).',
                    '        Nothing about your folder was tested; the message above says why.',
                    '        If it says Docker is not running:',
                    '        Start Docker Desktop, wait for the whale icon to stop animating,',
                    '        and run this script again.')) -join "`n")
    }

    It 'names Podman and its machine when podman could not start the container' {
        $script:AlcoveEngine = 'podman'
        try {
            $run = Invoke-StagedBattery -Lines @('Error: unable to connect to Podman socket') -ExitCode 125
        } finally {
            $script:AlcoveEngine = 'docker'
        }

        $run.Code | Should -Be 125
        $run.Screen | Should -BeExactly (($script:BatteryLead + @(
                    'Error: unable to connect to Podman socket',
                    '',
                    '  FAIL  Podman could not start the container (exit 125).',
                    '        Nothing about your folder was tested; the message above says why.',
                    '        If it says Podman is not running:',
                    '        Start the Podman machine with "podman machine start", and run',
                    '        this script again.')) -join "`n")
        $run.Screen | Should -Not -Match 'Docker Desktop'
    }

    It 'reads a code the checks never give as a launcher out of step with its image' {
        $run = Invoke-StagedBattery -ExitCode 3

        $run.Code | Should -Be 3
        $run.Screen | Should -BeExactly (($script:BatteryLead + @(
                    '',
                    '',
                    '  FAIL  The checks ended with exit 3, which this launcher does not know.',
                    '        Nothing was established about your folder. Use the launcher',
                    '        published with the image it runs.')) -join "`n")
    }

    It 'says Docker stopped when the run ended with 1 and the engine no longer answers' {
        $run = Invoke-StagedBattery -Lines @('failed to connect to the docker API') -ExitCode 1 -EngineVersionExit 1

        $run.Code | Should -Be 1
        $run.Screen | Should -BeExactly (($script:BatteryLead + @(
                    'failed to connect to the docker API',
                    '',
                    '  FAIL  Docker stopped during the checks.',
                    '        Start Docker Desktop, wait for the whale icon to stop animating,',
                    '        and run this script again.')) -join "`n")
    }

    It 'names Podman when the run ended with 1 and podman no longer answers' {
        $script:AlcoveEngine = 'podman'
        try {
            $run = Invoke-StagedBattery -Lines @('Error: unable to connect to Podman socket') -ExitCode 1 -EngineVersionExit 1
        } finally {
            $script:AlcoveEngine = 'docker'
        }

        $run.Code | Should -Be 1
        $run.Screen | Should -BeExactly (($script:BatteryLead + @(
                    'Error: unable to connect to Podman socket',
                    '',
                    '  FAIL  Podman stopped during the checks.',
                    '        Start the Podman machine with "podman machine start", and run',
                    '        this script again.')) -join "`n")
        $run.Screen | Should -Not -Match 'Docker'
    }

    It 'keeps the unknown-code text for a code of 1 while the engine answers' {
        $run = Invoke-StagedBattery -ExitCode 1 -EngineVersionExit 0

        $run.Screen | Should -Match 'ended with exit 1, which this launcher does not know'
        $run.Screen | Should -Not -Match 'Docker stopped'
    }

    It 'blanks a raw carriage return in what the checks printed' {
        $run = Invoke-StagedBattery -Lines @('before' + [char]13 + 'after') -ExitCode 0

        $run.Screen | Should -Match 'before after'
        $run.Screen | Should -Not -Match ([string] [char]13)
    }

    It 'leaves the share password out of a volume Docker could not mount' {
        $script:AlcoveShareCredential = @{ Username = 'alcoveci'; Domain = ''; Password = 'hunter2' }
        try {
            $run = Invoke-StagedBattery -ExitCode 125 -Lines @(
                'docker: Error response from daemon: failed to mount local volume: mount //fs-04/exchange:/var/lib/docker/volumes/alcove-rz/_data, data: vers=3.1.1,username=alcoveci,password=hunter2: permission denied.')
        } finally {
            $script:AlcoveShareCredential = $null
        }

        $run.Code | Should -Be 125
        $run.Screen | Should -Not -Match 'hunter2'
        $run.Screen | Should -Match 'username=alcoveci,password=<password removed>: permission denied'
    }

    It 'leaves no part of a held password with a comma in it, and marks it once' {
        $script:AlcoveShareCredential = @{ Username = 'alcoveci'; Domain = ''; Password = 'hun,ter2' }
        try {
            $text = Hide-ShareSecrets (
                'docker: Error response from daemon: failed to mount local volume: data: vers=3.1.1,username=alcoveci,password=hun,ter2,uid=1000: invalid argument.')
        } finally {
            $script:AlcoveShareCredential = $null
        }

        $text | Should -Not -Match 'hun'
        $text | Should -Not -Match 'ter2'
        [regex]::Matches($text, '<password removed>').Count | Should -Be 1
        $text | Should -BeExactly (
            'docker: Error response from daemon: failed to mount local volume: data: vers=3.1.1,username=alcoveci,password=<password removed>,uid=1000: invalid argument.')
    }

    It 'leaves the share password out of a console that would not start, once none is held' {
        $script:AlcoveShareCredential = $null
        $screen = Get-LauncherScreen @(Show-ConsoleStartFailure -Output (
                'docker: Error response from daemon: failed to mount local volume: data: vers=3.1.1,username=alcoveci,PASSWORD=s3cret,uid=0: permission denied.') 6>&1)

        $screen | Should -Match 'FAIL  The console container would not start.'
        $screen | Should -Not -Match 's3cret'
        $screen | Should -Match 'username=alcoveci,password=<password removed>,uid=0: permission denied'
    }

    It 'leaves Docker output that carries no password untouched' {
        $script:AlcoveShareCredential = $null
        $text = 'docker: Error response from daemon: port is already allocated.'

        Hide-ShareSecrets $text | Should -BeExactly $text
        Hide-ShareSecrets '' | Should -BeExactly ''
    }
}

Describe 'The loop over a battery' {
    BeforeAll {
        # The battery's exit codes in turn, the answers the prompts are given in
        # turn, and every step recorded in the order it happened.
        function Invoke-DoctorBattery {
            $code = $script:Codes[$script:Turn]
            $script:Turn++
            $script:Events += "checks:$code"
            return $code
        }
        function Read-YesNo {
            param([string] $Prompt, [switch] $DefaultYes)
            $script:Prompts += "$Prompt default=$([bool] $DefaultYes)"
            $answer = $script:Answers[0]
            $script:Answers = @($script:Answers | Select-Object -Skip 1)
            $script:Events += "asked:$answer"
            return $answer
        }
        function Update-ShareCredential {
            $script:Events += 'signin'
            return $script:SignInGiven
        }
    }

    BeforeEach {
        $script:Turn = 0
        $script:Events = @()
        $script:Prompts = @()
        $script:Answers = @()
        $script:SignInGiven = $true
    }

    It 'passes on a 0 and asks nothing' {
        $script:Codes = @(0)

        Invoke-DoctorLoop -EngineArgs @('x') -BatteryArgs @('doctor', 'probe') -OfferSignIn 6>$null | Should -BeTrue
        @($script:Prompts).Count | Should -Be 0
    }

    It 'stops on every code no run again can change, asking nothing' {
        foreach ($code in 69, 64, 125, 3) {
            $script:Turn = 0
            $script:Prompts = @()
            $script:Codes = @($code)

            Invoke-DoctorLoop -EngineArgs @('x') -BatteryArgs @('doctor', 'probe') -OfferSignIn 6>$null |
                Should -BeFalse -Because "exit $code"
            @($script:Prompts).Count | Should -Be 0 -Because "exit $code"
            $script:Turn | Should -Be 1 -Because "exit $code"
        }
    }

    It 'stops a run that is not ready when the run again is declined' {
        $script:Codes = @(78)
        $script:Answers = @($false)

        $output = @(Invoke-DoctorLoop -EngineArgs @('x') -BatteryArgs @('doctor', 'probe') -OfferSignIn 6>&1)

        (@($output | Where-Object { $_ -is [bool] }) -join ' ') | Should -Be 'False'
        ($script:Prompts -join ' | ') | Should -Be 'Run the checks again? [Y/n] default=True'
        (@($output | ForEach-Object { [string] $_ }) -join ' ') | Should -Match 'Stopping without starting the console.'
    }

    It 'runs again without offering the sign-in to a battery that does not sign in' {
        $script:Codes = @(78, 0)
        $script:Answers = @($true)

        Invoke-DoctorLoop -EngineArgs @('x') -BatteryArgs @('doctor', 'mount', '/rz') 6>$null | Should -BeTrue
        ($script:Events -join ' ') | Should -Be 'checks:78 asked:True checks:0'
    }

    It 'offers the sign-in again with no as the default, and keeps the answer given on no' {
        $script:Codes = @(78, 0)
        $script:Answers = @($true, $false)

        Invoke-DoctorLoop -EngineArgs @('x') -BatteryArgs @('doctor', 'probe') -OfferSignIn 6>$null | Should -BeTrue
        ($script:Prompts -join ' | ') |
            Should -Be 'Run the checks again? [Y/n] default=True | Enter the username and password again first? [y/N] default=False'
        ($script:Events -join ' ') | Should -Be 'checks:78 asked:True asked:False checks:0'
    }

    It 'takes the sign-in again before the checks run again on yes' {
        $script:Codes = @(78, 0)
        $script:Answers = @($true, $true)

        Invoke-DoctorLoop -EngineArgs @('x') -BatteryArgs @('doctor', 'probe') -OfferSignIn 6>$null | Should -BeTrue
        ($script:Events -join ' ') | Should -Be 'checks:78 asked:True asked:True signin checks:0'
    }

    It 'stops without running the checks again when no sign-in is given' {
        $script:Codes = @(78, 0)
        $script:Answers = @($true, $true)
        $script:SignInGiven = $false

        Invoke-DoctorLoop -EngineArgs @('x') -BatteryArgs @('doctor', 'probe') -OfferSignIn 6>$null | Should -BeFalse
        ($script:Events -join ' ') | Should -Be 'checks:78 asked:True asked:True signin'
    }

    It 'stops on a finding without asking in a run with -Exchange' {
        $script:Codes = @(78, 0)
        $script:Answers = @($true)
        $script:AlcoveRunMode = $true
        try {
            $output = @(Invoke-DoctorLoop -EngineArgs @('x') -BatteryArgs @('doctor', 'mount', '/rz') 6>&1)
        } finally { $script:AlcoveRunMode = $false }

        (@($output | Where-Object { $_ -is [bool] }) -join ' ') | Should -Be 'False'
        @($script:Prompts).Count | Should -Be 0
        ($script:Events -join ' ') | Should -Be 'checks:78'
        (@($output | ForEach-Object { [string] $_ }) -join ' ') | Should -Match 'Stopping without running the exchange.'
    }
}

Describe 'The sign-in taken again, through a share''s volume' {
    BeforeAll {
        # The probe fails once and passes after; every run records the account
        # it would have signed in with.
        function Invoke-DoctorBattery {
            $script:BatteryTurn++
            $script:Events += "checks:$env:SMB_USER/$env:SMB_PASS"
            if ($script:BatteryTurn -eq 1) { return 78 }
            return 0
        }
        function Read-YesNo {
            param([string] $Prompt, [switch] $DefaultYes)
            if ($Prompt -like 'Enter the username*') {
                $script:Events += "signin:$script:SignInAgain"
                return $script:SignInAgain
            }
            $script:Events += 'again'
            return $true
        }
        function Read-ShareCredential {
            $script:CredentialAsks++
            $script:Events += 'ask'
            return @{ Username = ('alcoveci' + $script:CredentialAsks); Domain = ''; Password = ('hunter' + (2 + $script:CredentialAsks)) }
        }
        function New-ShareVolume {
            param($VolumeName, $Server, $Share, $SubPath, $Username, $Password, $Domain)
            $script:VolumeAccounts += "${Username}:$Password"
            return $true
        }
    }

    BeforeEach {
        $script:AlcoveShareCredential = $null
        $script:AlcoveShareCredentialServer = ''
        $script:Events = @()
        $script:BatteryTurn = 0
        $script:CredentialAsks = 0
        $script:VolumeAccounts = @()
    }

    It 'makes the volume from the answer the checks accepted' {
        $script:SignInAgain = $true

        $mount = @(New-RendezvousShareMount -VolumeName 'alcoveci-in' -Server 'fs-04' -Share 'exchange' `
                -Legs @(@{ Label = 'the folder your partner writes into'; Path = 'from-clinic' }) 6>$null)[0]

        $mount.Mounted | Should -BeTrue
        (@($script:VolumeAccounts) -join ' ') | Should -Be 'alcoveci2:hunter4'
        # The last run is the check through the volume, made after the retry.
        ($script:Events -join ' ') |
            Should -Be 'ask checks:alcoveci1/hunter3 again signin:True ask checks:alcoveci2/hunter4 checks:alcoveci2/hunter4'
    }

    It 'keeps the answer given when the sign-in is not taken again' {
        $script:SignInAgain = $false

        $mount = @(New-RendezvousShareMount -VolumeName 'alcoveci-in' -Server 'fs-04' -Share 'exchange' `
                -Legs @(@{ Label = 'the folder your partner writes into'; Path = 'from-clinic' }) 6>$null)[0]

        $mount.Mounted | Should -BeTrue
        (@($script:VolumeAccounts) -join ' ') | Should -Be 'alcoveci1:hunter3'
        ($script:Events -join ' ') |
            Should -Be 'ask checks:alcoveci1/hunter3 again signin:False checks:alcoveci1/hunter3 checks:alcoveci1/hunter3'
    }

    AfterEach {
        foreach ($name in 'SMB_USER', 'SMB_DOMAIN', 'SMB_PASS') {
            Remove-Item "env:$name" -ErrorAction SilentlyContinue
        }
    }

    AfterAll {
        $script:AlcoveShareCredential = $null
        $script:AlcoveShareCredentialServer = ''
    }
}

Describe 'Join-SharePath' {
    It 'joins the two parts with the separator a share takes' {
        Join-SharePath -Parent 'clinic-study' -Child 'from-clinic' |
            Should -Be 'clinic-study/from-clinic'
    }

    It 'answers either part alone when the other is empty' {
        Join-SharePath -Parent '' -Child 'from-clinic' | Should -Be 'from-clinic'
        Join-SharePath -Parent 'clinic-study' -Child '' | Should -Be 'clinic-study'
        Join-SharePath -Parent '' -Child '' | Should -BeNullOrEmpty
    }
}

Describe 'The pair of folders an exchange over two folders needs' {
    It 'accepts two folders side by side' {
        $verdict = Test-RendezvousPair -InboundPath '\\fileserver\exchange\study\from-clinic' `
            -OutboundPath '\\fileserver\exchange\study\to-clinic' `
            -InboundName 'from-clinic' -OutboundName 'to-clinic'

        $verdict.Usable | Should -BeTrue
    }

    It 'refuses one folder given twice, however it was written' {
        # Either separator, a trailing one, and a different case are all the
        # same folder to the file server.
        foreach ($outbound in @('\\fileserver\exchange\drop', '//fileserver/exchange/drop',
                '\\fileserver\exchange\drop\', '\\FILESERVER\Exchange\DROP')) {
            $verdict = Test-RendezvousPair -InboundPath '\\fileserver\exchange\drop' `
                -OutboundPath $outbound -InboundName 'drop' -OutboundName 'drop'
            $verdict.Usable | Should -BeFalse -Because "[$outbound]"
            $verdict.Remedy | Should -Not -BeNullOrEmpty -Because "[$outbound]"
        }
    }

    It 'refuses a folder inside the other, whichever way round it is' {
        # This side would read its own writes back as the partner's.
        $inside = Test-RendezvousPair -InboundPath '\\fileserver\exchange\study' `
            -OutboundPath '\\fileserver\exchange\study\to-clinic' `
            -InboundName 'study' -OutboundName 'to-clinic'
        $outside = Test-RendezvousPair -InboundPath '\\fileserver\exchange\study\from-clinic' `
            -OutboundPath '\\fileserver\exchange\study' `
            -InboundName 'from-clinic' -OutboundName 'study'

        $inside.Usable | Should -BeFalse
        $inside.Reason | Should -Match 'inside'
        $outside.Usable | Should -BeFalse
        $outside.Reason | Should -Match 'inside'
    }

    It 'refuses a folder with no name of its own' {
        # A drive root and a share root reduce to no name, and an invitation
        # holds a name for each folder of a pair: the console can put a locator
        # on neither half, so it refuses every shared-folder exchange.
        $verdict = Test-RendezvousPair -InboundPath 'D:\' -OutboundPath 'C:\drops\to-clinic' `
            -InboundName (Get-LocalFolderName -Path 'D:\') -OutboundName 'to-clinic'

        $verdict.Usable | Should -BeFalse
        $verdict.Remedy | Should -Not -BeNullOrEmpty
    }

    It 'refuses two folders of the same name' {
        # The partner is given a name per folder and has to tell the two apart.
        $verdict = Test-RendezvousPair -InboundPath '\\fileserver\in\alcove' `
            -OutboundPath '\\fileserver\out\alcove' `
            -InboundName 'alcove' -OutboundName 'alcove'

        $verdict.Usable | Should -BeFalse
        $verdict.Reason | Should -Match 'alcove'
    }

    It 'keeps a folder on this PC apart from one on a share' {
        $verdict = Test-RendezvousPair -InboundPath 'C:\drops\from-clinic' `
            -OutboundPath '\\fileserver\exchange\to-clinic' `
            -InboundName 'from-clinic' -OutboundName 'to-clinic'

        $verdict.Usable | Should -BeTrue
    }

    It 'names a reason and a remedy on every refusal' {
        # The refusal is the whole of what the operator gets, so neither half of
        # it may be empty.
        foreach ($case in @(
                @{ In = 'C:\drops\x'; Out = 'C:\drops\x'; InName = 'x'; OutName = 'x' },
                @{ In = 'C:\drops'; Out = 'C:\drops\x'; InName = 'drops'; OutName = 'x' },
                @{ In = 'D:\'; Out = 'C:\drops\x'; InName = ''; OutName = 'x' },
                @{ In = 'C:\a\x'; Out = 'C:\b\x'; InName = 'x'; OutName = 'x' })) {
            $verdict = Test-RendezvousPair -InboundPath $case.In -OutboundPath $case.Out `
                -InboundName $case.InName -OutboundName $case.OutName
            $verdict.Usable | Should -BeFalse -Because "[$($case.In) | $($case.Out)]"
            $verdict.Reason | Should -Not -BeNullOrEmpty -Because "[$($case.In) | $($case.Out)]"
            $verdict.Remedy | Should -Not -BeNullOrEmpty -Because "[$($case.In) | $($case.Out)]"
        }
    }
}

Describe 'The volumes a run made, named on the way out' {
    It 'names every volume and the command that removes them' {
        $records = Show-VolumeRemoval -VolumeNames @('alcove-sync', 'alcove-sync-outbound') 6>&1
        $text = @($records | ForEach-Object { [string] $_ }) -join ' '

        $text | Should -Match 'cleartext in each volume''s'
        $text | Should -Match 'volume inspect alcove-sync alcove-sync-outbound'
        $text | Should -Match 'volume rm alcove-sync alcove-sync-outbound'
    }

    It 'reads one volume in the singular' {
        $records = Show-VolumeRemoval -VolumeNames @('alcove-sync') 6>&1
        $text = @($records | ForEach-Object { [string] $_ }) -join ' '

        $text | Should -Match 'cleartext in the volume''s'
        $text | Should -Match 'volume rm alcove-sync'
    }

    It 'says a scheduled run uses the volume only where the caller says so' {
        $with = @(Show-VolumeRemoval -VolumeNames @('alcove-sync') -ScheduledRunUsesIt 6>&1 |
                ForEach-Object { [string] $_ }) -join ' '
        $without = @(Show-VolumeRemoval -VolumeNames @('alcove-sync') 6>&1 |
                ForEach-Object { [string] $_ }) -join ' '

        $with | Should -Match 'keep it until'
        $without | Should -Not -Match 'keep it until'
        $without | Should -Match 'volume rm alcove-sync'
    }

    It 'prints nothing for a run that made none' {
        $records = Show-VolumeRemoval -VolumeNames @() 6>&1
        $text = @($records | ForEach-Object { [string] $_ }) -join ''

        $text | Should -BeNullOrEmpty
    }
}

Describe 'The volume name an exchange gets' {
    BeforeAll {
        # An engine holding the volumes in $script:StubVolumes, each name
        # answered with what its inspection prints. Each case below puts it in
        # place of Invoke-EngineQuiet for the calls it makes.
        $script:StubEngine = {
            param([string[]] $EngineArgs)
            $script:EngineCalls += ($EngineArgs -join ' ')
            if ($EngineArgs[0] -eq 'volume' -and $EngineArgs[1] -eq 'ls') {
                return @{ Ran = $true; Output = (@($script:StubVolumes.Keys) -join "`n"); ExitCode = 0 }
            }
            if ($EngineArgs[0] -eq 'volume' -and $EngineArgs[1] -eq 'inspect') {
                $answer = $script:StubVolumes[$EngineArgs[-1]]
                if ($null -eq $answer) { return @{ Ran = $true; Output = 'no such volume'; ExitCode = 1 } }
                return @{ Ran = $true; Output = $answer; ExitCode = 0 }
            }
            return @{ Ran = $true; Output = ''; ExitCode = 0 }
        }

        function Get-SaidText {
            <#  What a call printed, as one line, without what it returned. #>
            param($Records)
            return ((@($Records | Where-Object { $_ -isnot [bool] } | ForEach-Object { [string] $_ }) -join ' ') -replace '\s+', ' ')
        }
    }

    BeforeEach {
        $script:EngineCalls = @()
        $script:StubVolumes = @{}
    }

    It 'names a new exchange''s volume after its working folder and a hash of its path, the same way on every run' {
        # The digits are the 32-bit FNV-1a hash of the lower-cased path's
        # characters; every pinned digest here was computed in node
        # (h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0), so a
        # drift in the rule fails here.
        Get-ExchangeVolumeName -DataRoot 'C:\alcove\partner-b' |
            Should -BeExactly 'alcove-c-alcove-partner-b-4e19d7e7'
        Get-ExchangeVolumeName -DataRoot 'C:\Users\Dana Lee\Alcove\Partner B\' |
            Should -BeExactly 'alcove-c-users-dana-lee-alcove-partner-b-41e5aabe'
        Get-ExchangeVolumeName -DataRoot 'c:\users\dana lee\alcove\partner b' |
            Should -BeExactly 'alcove-c-users-dana-lee-alcove-partner-b-41e5aabe'
        Get-ExchangeVolumeName -DataRoot 'C:\alcove\partner-c' |
            Should -Not -Be (Get-ExchangeVolumeName -DataRoot 'C:\alcove\partner-b')
    }

    It 'gives the same folder the same name twice' {
        $folder = 'D:\Exchanges\Clinic A'
        Get-ExchangeVolumeName -DataRoot $folder |
            Should -BeExactly (Get-ExchangeVolumeName -DataRoot $folder)
    }

    It 'keeps two folders whose readable parts match apart' {
        $spaced = Get-ExchangeVolumeName -DataRoot 'C:\alcove\partner b'
        $hyphenated = Get-ExchangeVolumeName -DataRoot 'C:\alcove\partner-b'
        $spaced | Should -BeExactly 'alcove-c-alcove-partner-b-442083ee'
        $hyphenated | Should -BeExactly 'alcove-c-alcove-partner-b-4e19d7e7'
        $spaced | Should -Not -Be $hyphenated
    }

    It 'gives a folder named only in non-Latin letters alcove- and 8 hex digits' {
        $folder = "\\$([char] 0x0441)$([char] 0x0435)$([char] 0x0440)$([char] 0x0432)$([char] 0x0435)$([char] 0x0440)" +
            "\$([char] 0x043F)$([char] 0x0430)$([char] 0x043F)$([char] 0x043A)$([char] 0x0430)"

        $name = Get-ExchangeVolumeName -DataRoot $folder
        $name | Should -Match '^alcove-[0-9a-f]{8}$'
        # The digits come from node's FNV-1a over the lower-cased path.
        $name | Should -BeExactly 'alcove-0488ea92'
        $name | Should -Not -Be 'alcove-sync'
        $other = "\\$([char] 0x0441)$([char] 0x0435)$([char] 0x0440)$([char] 0x0432)$([char] 0x0435)$([char] 0x0440)" +
            "\$([char] 0x043F)$([char] 0x0430)$([char] 0x043F)$([char] 0x043A)$([char] 0x0438)"
        Get-ExchangeVolumeName -DataRoot $other | Should -Not -Be $name
    }

    It 'keeps the name within 56 characters for a long path' {
        $folder = 'C:\' + ('abcdefghij' * 30)
        $folder.Length | Should -Be 303
        $name = Get-ExchangeVolumeName -DataRoot $folder
        $name.Length | Should -BeLessOrEqual 56
        $name | Should -BeExactly 'alcove-abcdefghijabcdefghijabcdefghijabcdefghij-eb3ac438'
        $name | Should -Match '^[a-zA-Z0-9][a-zA-Z0-9_.-]*$'
    }

    It 'trims what leads the cut readable part' {
        $folder = 'C:\' + ('a' * 37) + '\b'
        $name = Get-ExchangeVolumeName -DataRoot $folder
        $name | Should -BeExactly 'alcove-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-b-c969c6d5'
    }

    It 'keeps the last folder''s name for a long path' {
        $folder = 'C:\Users\runneradmin\AppData\Local\Temp\0f3c9d1e-aaaa-bbbb\data'
        $name = Get-ExchangeVolumeName -DataRoot $folder
        $name | Should -BeExactly 'alcove-pdata-local-temp-0f3c9d1e-aaaa-bbbb-data-422e15be'
        $name | Should -BeLike '*-data-*'
    }

    It 'gives a name Docker accepts, whatever the folder is called' {
        foreach ($folder in @("C:\Donn$([char] 0x00E9)es\$([char] 0x00E9)t$([char] 0x00E9) 2026",
                'D:\(test) & co\x$y', 'C:\_\.', 'C:\')) {
            Get-ExchangeVolumeName -DataRoot $folder |
                Should -Match '^[a-zA-Z0-9][a-zA-Z0-9_.-]*$' -Because $folder
        }
    }

    It 'keeps alcove-sync for a setup whose alcove-sync volume is for this exchange''s share' {
        function Invoke-EngineQuiet { param([string[]] $EngineArgs, [string] $Engine) & $script:StubEngine $EngineArgs }
        $script:StubVolumes = @{
            'alcove-sync'          = 'local cifs //fs-04/exchange/drop'
            'alcove-sync-outbound' = 'local cifs //fs-09/outbound/to-clinic'
        }

        Select-DefaultVolumeName -OwnVolumeName 'alcove-c-work-1a2b3c4d' -AlcoveSyncShares @(
            @{ Volume = 'alcove-sync'; Device = '//fs-04/exchange/drop' }) |
            Should -BeExactly 'alcove-sync'
        # The folder you write into, on a share of its own, kept its volume.
        Select-DefaultVolumeName -OwnVolumeName 'alcove-c-work-1a2b3c4d' -AlcoveSyncShares @(
            @{ Volume = 'alcove-sync'; Device = '//fs-04/exchange/other' },
            @{ Volume = 'alcove-sync-outbound'; Device = '//fs-09/outbound/to-clinic' }) |
            Should -BeExactly 'alcove-sync'
    }

    It 'gives a new setup its own name where alcove-sync is missing or made for another share' {
        function Invoke-EngineQuiet { param([string[]] $EngineArgs, [string] $Engine) & $script:StubEngine $EngineArgs }
        $shares = @(@{ Volume = 'alcove-sync'; Device = '//fs-04/exchange/other' })

        Select-DefaultVolumeName -OwnVolumeName 'alcove-c-work-1a2b3c4d' -AlcoveSyncShares $shares |
            Should -BeExactly 'alcove-c-work-1a2b3c4d'

        $script:StubVolumes = @{ 'alcove-sync' = 'local cifs //fs-04/exchange/drop' }
        Select-DefaultVolumeName -OwnVolumeName 'alcove-c-work-1a2b3c4d' -AlcoveSyncShares $shares |
            Should -BeExactly 'alcove-c-work-1a2b3c4d'

        $script:StubVolumes = @{ 'alcove-sync' = 'local ' }
        Select-DefaultVolumeName -OwnVolumeName 'alcove-c-work-1a2b3c4d' -AlcoveSyncShares $shares |
            Should -BeExactly 'alcove-c-work-1a2b3c4d'
    }

    It 'refuses a kept volume made for another share, naming both shares and the remedy' {
        function Invoke-EngineQuiet { param([string[]] $EngineArgs, [string] $Engine) & $script:StubEngine $EngineArgs }
        $script:BatteriesRun = 0
        function Invoke-DoctorBattery { $script:BatteriesRun++; return 0 }
        $script:StubVolumes = @{ 'alcove-sync' = 'local cifs //fs-01/exchange/clinic-a' }

        $records = @(Test-KeptShareVolume -VolumeName 'alcove-sync' -Server 'fs-02' -Share 'exchange' `
                -SubPath 'clinic-b' -Legs @(@{ Label = 'the shared folder'; Path = '' }) `
                -SuggestedName 'alcove-c-alcove-clinic-b-1a2b3c4d' 6>&1)
        $said = Get-SaidText -Records $records

        $verdicts = @($records | Where-Object { $_ -is [bool] })
        $verdicts.Count | Should -Be 1 -Because $said
        $verdicts[0] | Should -BeFalse -Because $said
        $said | Should -BeLike '*The volume ''alcove-sync'' on this PC was made for the share //fs-01/exchange/clinic-a.*'
        $said | Should -BeLike '*This exchange uses the share //fs-02/exchange/clinic-b.*'
        $said | Should -BeLike '*Give this exchange its own volume name*'
        $said | Should -BeLike '*-VolumeName alcove-c-alcove-clinic-b-1a2b3c4d (run this script without -Exchange)*'
        $said | Should -BeLike '*schedule the new line the console shows in place of this one*'
        $script:BatteriesRun | Should -Be 0 -Because $said
        ($script:EngineCalls -join ' :: ') | Should -Not -Match 'volume (rm|create)' -Because $said
    }

    It 'asks for a name no other exchange uses where it has none to suggest' {
        function Invoke-EngineQuiet { param([string[]] $EngineArgs, [string] $Engine) & $script:StubEngine $EngineArgs }
        $script:StubVolumes = @{ 'alcove-c-work-1a2b3c4d' = 'local cifs //fs-01/exchange/clinic-a' }

        $records = @(Test-KeptShareVolume -VolumeName 'alcove-c-work-1a2b3c4d' -Server 'fs-02' -Share 'exchange' `
                -Legs @(@{ Label = 'the shared folder'; Path = '' }) 6>&1)
        $said = Get-SaidText -Records $records

        $verdicts = @($records | Where-Object { $_ -is [bool] })
        $verdicts.Count | Should -Be 1 -Because $said
        $verdicts[0] | Should -BeFalse -Because $said
        $said | Should -BeLike '*made for the share //fs-01/exchange/clinic-a*'
        $said | Should -BeLike '*uses the share //fs-02/exchange.*'
        $said | Should -BeLike '*-VolumeName and a name no other exchange uses*'
    }
}

Describe 'The name the launcher gives a folder on this PC' {
    It 'names a folder by its own last segment' {
        Get-LocalFolderName -Path 'C:\Users\dana\Egnyte\agency-a-agency-b' |
            Should -Be 'agency-a-agency-b'
    }

    It 'ignores a trailing separator, and reads either one' {
        Get-LocalFolderName -Path 'C:\drops\studyA\' | Should -Be 'studyA'
        Get-LocalFolderName -Path 'C:/drops/studyA' | Should -Be 'studyA'
    }

    It 'gives no name for a drive root, which has none' {
        # Naming it 'D:' would ask the partner to match a drive letter that means
        # nothing on their machine; the console degrades to no name instead.
        Get-LocalFolderName -Path 'D:\' | Should -BeNullOrEmpty
        Get-LocalFolderName -Path 'D:' | Should -BeNullOrEmpty
    }

    It 'gives no name for a path it could read no segment out of' {
        Get-LocalFolderName -Path '' | Should -BeNullOrEmpty
        Get-LocalFolderName -Path '\' | Should -BeNullOrEmpty
    }

    It 'answers the same in a constrained language mode' {
        # The other run that reaches the console without the setup script's
        # functions: an application-control policy has left the session in
        # ConstrainedLanguage, and the launcher does not attempt the dot-source
        # there at all. The mode is set here rather than by a policy this suite
        # could impose, so what this holds is the half that is the launcher's
        # own -- that naming a folder is nothing a constrained session refuses.
        $command = "`$ExecutionContext.SessionState.LanguageMode = 'ConstrainedLanguage'; " +
            ". '$launcherScript' -LoadFunctionsOnly; " +
            "'NAME:' + (Get-LocalFolderName -Path 'C:\drops\studyA\') + " +
            "':' + (Get-LocalFolderName -Path 'D:\') + ':END'"
        $run = Start-LauncherChild -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', $command)

        $stdout = ([string] $run.Output).Trim()
        $stderr = ([string] $run.Errors).Trim()
        $shape = "timedout=$($run.TimedOut) exit=$($run.Exit) " +
            "err=$($stderr -replace '\s+', ' ')"
        $run.TimedOut | Should -BeFalse -Because $shape
        $stdout | Should -Be 'NAME:studyA::END' -Because $shape
    }

    It 'answers as the setup script''s rule does, over every shape a path takes' {
        # The launcher names a local folder itself so that a run which could not
        # load the setup script still gives the partner a name, and this is what
        # holds that copy to the rule it copies: both are dot-sourced above, and
        # an edit to either that the other did not get fails here.
        foreach ($path in @(
                'C:\Users\dana\Egnyte\agency-a-agency-b', 'C:\drops\studyA\',
                'C:/drops/studyA', 'C:\drops\\studyA', 'C:\drops\study A ',
                'C:\drops', 'C:\', 'D:\', 'D:', '', '\', '/', 'Z:\studyA',
                '\\server\exchange\agency-a\agency-b', '\\server\exchange',
                '\\?\C:\drops\x', 'relative\folder')) {
            $fromLauncher = Get-LocalFolderName -Path $path
            $fromSetupScript = Get-RendezvousFolderName -Path $path
            $fromLauncher | Should -Be $fromSetupScript -Because "[$path]"
        }
    }
}

Describe 'The launcher flow, driven against a stub engine' {
    BeforeAll {
        $script:FlowRoot = Join-Path $env:TEMP ('alcove-launcher-flow-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        $script:FlowBin = Join-Path $script:FlowRoot 'bin'
        $script:FlowStub = Join-Path $script:FlowRoot 'stub'
        $script:FlowData = Join-Path $script:FlowRoot 'data'
        # A call log of its own per flow case, so that what one run called is
        # read back whatever else in this file has run.
        $script:SplitStub = Join-Path $script:FlowRoot 'split-stub'
        $script:LocalStub = Join-Path $script:FlowRoot 'local-stub'
        $script:RefusalStub = Join-Path $script:FlowRoot 'refusal-stub'
        $script:TwoVolumeStub = Join-Path $script:FlowRoot 'two-volume-stub'
        $script:MountFailStub = Join-Path $script:FlowRoot 'mount-fail-stub'
        # A second stub engine, on a PATH entry of its own: the stub below
        # answers every battery the same way, and one case needs the checks
        # over a volume to fail while the ones before it pass.
        $script:MountFailBin = Join-Path $script:FlowRoot 'mount-fail-bin'
        $script:LocalInbound = Join-Path $script:FlowRoot 'from-clinic'
        $script:LocalOutbound = Join-Path $script:FlowRoot 'to-clinic'
        # The run with -Exchange, and a stub engine whose exchange exits 3.
        $script:RunStub = Join-Path $script:FlowRoot 'run-stub'
        $script:ExchangeFailStub = Join-Path $script:FlowRoot 'exchange-fail-stub'
        $script:ExchangeFailBin = Join-Path $script:FlowRoot 'exchange-fail-bin'
        # A run with -Exchange over a network share: an engine holding the
        # volume the console's start made, and one whose mount of it is refused.
        $script:KeptBin = Join-Path $script:FlowRoot 'kept-bin'
        $script:KeptRefusedBin = Join-Path $script:FlowRoot 'kept-refused-bin'
        $script:KeptStub = Join-Path $script:FlowRoot 'kept-stub'
        $script:KeptMissingStub = Join-Path $script:FlowRoot 'kept-missing-stub'
        $script:KeptOtherStub = Join-Path $script:FlowRoot 'kept-other-stub'
        $script:KeptRefusedStub = Join-Path $script:FlowRoot 'kept-refused-stub'
        # The volume name a start not given -VolumeName chooses: an engine
        # holding an alcove-sync volume made for //alcove-ci-server/exchange/drop,
        # and a start that replaces a volume made for another share.
        $script:SyncBin = Join-Path $script:FlowRoot 'sync-bin'
        $script:OwnNameStub = Join-Path $script:FlowRoot 'own-name-stub'
        $script:SyncConsoleStub = Join-Path $script:FlowRoot 'sync-console-stub'
        $script:SyncRunStub = Join-Path $script:FlowRoot 'sync-run-stub'
        $script:ReplaceOtherStub = Join-Path $script:FlowRoot 'replace-other-stub'
        # Relative folders typed with the setup script beside the launcher.
        $script:RelativeSetupConsoleStub = Join-Path $script:FlowRoot 'relative-setup-console-stub'
        $script:RelativeSetupRunStub = Join-Path $script:FlowRoot 'relative-setup-run-stub'
        foreach ($directory in @($script:FlowRoot, $script:FlowBin, $script:FlowStub, $script:FlowData,
                $script:SplitStub, $script:LocalStub, $script:RefusalStub, $script:TwoVolumeStub,
                $script:MountFailStub, $script:MountFailBin,
                $script:KeptBin, $script:KeptRefusedBin, $script:KeptStub, $script:KeptMissingStub,
                $script:KeptOtherStub, $script:KeptRefusedStub,
                $script:SyncBin, $script:OwnNameStub, $script:SyncConsoleStub, $script:SyncRunStub,
                $script:ReplaceOtherStub,
                $script:RunStub, $script:ExchangeFailStub, $script:ExchangeFailBin,
                $script:RelativeSetupConsoleStub, $script:RelativeSetupRunStub,
                $script:LocalInbound, $script:LocalOutbound)) {
            New-Item -ItemType Directory -Path $directory -Force | Out-Null
        }
        $script:FlowCalls = Join-Path $script:FlowStub 'calls.log'

        function Invoke-LauncherFlow {
            <#  One launcher run against the stub engine: the stub first on PATH
                and nothing else that could answer behind it, so a runner with a
                real engine installed is never reached. $BinDir names which stub
                engine answers, and defaults to the one that blocks nothing.
                Returns the run with the stub's call log read back on it. #>
            param(
                [Parameter(Mandatory = $true)][string] $Launcher,
                [Parameter(Mandatory = $true)][string] $StubDir,
                [string] $BinDir = '',
                [string[]] $Arguments = @(),
                [string[]] $InputLines = @(),
                [int] $TimeoutSeconds = 150,
                [string] $WorkingDirectory = '',
                # As the Task Scheduler line runs it, where a prompt throws.
                [switch] $NonInteractive
            )

            $hostArgs = @('-NoProfile')
            if ($NonInteractive) { $hostArgs += '-NonInteractive' }
            $engineDir = $BinDir
            if (-not $engineDir) { $engineDir = $script:FlowBin }

            $originalPath = $env:PATH
            $originalStubDir = $env:ALCOVE_STUB_DIR
            try {
                $env:PATH = @($engineDir,
                    (Join-Path $env:SystemRoot 'System32'),
                    $env:SystemRoot,
                    (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0')) -join ';'
                $env:ALCOVE_STUB_DIR = $StubDir
                $run = Start-LauncherChild -Arguments ($hostArgs + @(
                        '-ExecutionPolicy', 'Bypass', '-File', "`"$Launcher`"") + $Arguments) `
                    -InputLines $InputLines -TimeoutSeconds $TimeoutSeconds -WorkingDirectory $WorkingDirectory
            } finally {
                $env:PATH = $originalPath
                if ($null -eq $originalStubDir) {
                    Remove-Item 'env:ALCOVE_STUB_DIR' -ErrorAction SilentlyContinue
                } else {
                    $env:ALCOVE_STUB_DIR = $originalStubDir
                }
            }

            $calls = ''
            $log = Join-Path $StubDir 'calls.log'
            if (Test-Path -LiteralPath $log) { $calls = [string] (Get-Content -LiteralPath $log -Raw) }
            $run['Calls'] = $calls
            return $run
        }

        function Get-FlowShape {
            <#  The run's shape and its tail, for a -Because: the failure
                annotation is the only diagnostic that leaves the runner. #>
            param($Run)

            $output = [string] $Run.Output
            return "timedout=$($Run.TimedOut) exit=$($Run.Exit) " +
                "calls=$(@(([string] $Run.Calls) -split '\r?\n').Count) tail=" +
                (($output.Substring([Math]::Max(0, $output.Length - 300))) -replace '\s+', ' ')
        }

        function Get-ConsoleCalls {
            <#  The recorded calls that started the console. 'serve' is matched
                as the last argument of the run, which 'The console argument
                vector' above holds, rather than anywhere in the line: the
                engine's own 'version --format {{.Server.Os}}' and a volume made
                for a file server both hold the word as text and start nothing. #>
            param([string] $Calls)

            return @($Calls -split '\r?\n' | ForEach-Object { $_.Trim() } |
                    Where-Object { $_ -and (($_ -split '\s+')[-1] -eq 'serve') })
        }

        # An engine that records the argument vector it is handed and answers
        # every doctor battery with a pass. A .cmd rather than something this
        # session could run itself: the launcher reaches its engine as a native
        # command, and the exit code and the merged streams it reads back are
        # properties of that.
        Set-Content -LiteralPath (Join-Path $script:FlowBin 'docker.cmd') -Encoding Ascii -Value @(
            '@echo off',
            'echo %* >> "%ALCOVE_STUB_DIR%\calls.log"',
            'echo %* | findstr /c:"doctor" >nul',
            'if not errorlevel 1 echo READY 1>&2',
            'exit /b 0')

        # The same engine, except that the checks over a volume fail: the
        # share answers over the network and the volume is made, and only the
        # battery run through it says no. Checks that could not run rather than
        # a finding to fix, so the run stops where it is rather than prompting.
        Set-Content -LiteralPath (Join-Path $script:MountFailBin 'docker.cmd') -Encoding Ascii -Value @(
            '@echo off',
            'echo %* >> "%ALCOVE_STUB_DIR%\calls.log"',
            'echo %* | findstr /c:"doctor mount" >nul',
            'if not errorlevel 1 goto :mount',
            'echo %* | findstr /c:"doctor" >nul',
            'if not errorlevel 1 echo READY 1>&2',
            'exit /b 0',
            ':mount',
            'echo COULD NOT RUN THE CHECKS 1>&2',
            'exit /b 69')

        Set-Content -LiteralPath (Join-Path $script:ExchangeFailBin 'docker.cmd') -Encoding Ascii -Value @(
            '@echo off',
            'echo %* >> "%ALCOVE_STUB_DIR%\calls.log"',
            'echo %* | findstr /c:"--config-file" >nul',
            'if not errorlevel 1 goto :exchange',
            'echo %* | findstr /c:"doctor" >nul',
            'if not errorlevel 1 echo READY 1>&2',
            'exit /b 0',
            ':exchange',
            'echo THE EXCHANGE FAILED 1>&2',
            'exit /b 3')

        # An engine holding the volume 'alcoveci-kept', made for
        # //alcove-ci-server/exchange/drop, and answering every battery with a
        # pass; the same engine with its mount of that volume refused; and the
        # first engine with the volume called 'alcove-sync' instead.
        foreach ($kept in @(@{ Bin = $script:KeptBin; Refused = $false; Volume = 'alcoveci-kept' },
                @{ Bin = $script:KeptRefusedBin; Refused = $true; Volume = 'alcoveci-kept' },
                @{ Bin = $script:SyncBin; Refused = $false; Volume = 'alcove-sync' })) {
            $mountLines = @()
            if ($kept.Refused) {
                $mountLines = @(
                    'echo %* | findstr /c:"doctor mount" >nul',
                    'if errorlevel 1 goto :pass',
                    'echo error while mounting volume: permission denied 1>&2',
                    'exit /b 125')
            }
            Set-Content -LiteralPath (Join-Path $kept.Bin 'docker.cmd') -Encoding Ascii -Value (@(
                    '@echo off',
                    'echo %* >> "%ALCOVE_STUB_DIR%\calls.log"',
                    'echo %* | findstr /c:"volume ls" >nul',
                    'if not errorlevel 1 goto :list',
                    'echo %* | findstr /c:"volume inspect" >nul',
                    'if not errorlevel 1 goto :inspect') + $mountLines + @(
                    ':pass',
                    'echo %* | findstr /c:"doctor" >nul',
                    'if not errorlevel 1 echo READY 1>&2',
                    'exit /b 0',
                    ':list',
                    "echo $($kept.Volume)",
                    'exit /b 0',
                    ':inspect',
                    'echo local cifs //alcove-ci-server/exchange/drop',
                    'exit /b 0'))
        }

        function Get-ExchangeCalls {
            <#  The recorded calls that ran the exchange, matched on './' as the
                last argument, which 'The exchange argument vector' holds. #>
            param([string] $Calls)

            return @($Calls -split '\r?\n' | ForEach-Object { $_.Trim() } |
                    Where-Object { $_ -and (($_ -split '\s+')[-1] -eq './') })
        }

        function Assert-RelativeFoldersSettled {
            <#  Run $Launcher on folders typed relative to $WorkingDirectory,
                once for the console and once with -Exchange, and check that
                each folder's mount and hand-off variable name one full path,
                and that it is the folder meant. That path is read back from
                the mount and the folder recognised by a marker file put in it:
                Windows names a folder by a long and a short (8.3) path alike,
                and which one the launcher's resolution gives is not this
                check's to fix. Each of $Folders is a hashtable of Flag, Typed,
                Folder, Mount and HostVariable. #>
            param(
                [Parameter(Mandatory = $true)][string] $Launcher,
                [Parameter(Mandatory = $true)][string] $WorkingDirectory,
                [Parameter(Mandatory = $true)][string] $ConsoleStub,
                [Parameter(Mandatory = $true)][string] $RunStub,
                [Parameter(Mandatory = $true)][hashtable[]] $Folders,
                [switch] $SetupScriptBeside
            )

            $arguments = @()
            foreach ($folder in $Folders) {
                $arguments += @($folder.Flag, $folder.Typed)
                $folder['Marker'] = 'alcove-marker-' + [guid]::NewGuid().ToString('N').Substring(0, 8)
                New-Item -ItemType File -Path (Join-Path $folder.Folder $folder.Marker) -Force | Out-Null
            }

            $console = Invoke-LauncherFlow -Launcher $Launcher -StubDir $ConsoleStub `
                -WorkingDirectory $WorkingDirectory `
                -Arguments ($arguments + @('-Port', $script:FlowPort, '-NoBrowser')) -InputLines @('', '')
            $consoleShape = Get-FlowShape -Run $console
            $console.TimedOut | Should -BeFalse -Because $consoleShape
            ([string] $console.Output) | Should -Match 'The console is at' -Because $consoleShape
            $absent = '*Setup-AlcoveFileDrop.ps1 is not in this folder*'
            if ($SetupScriptBeside) {
                ([string] $console.Output) | Should -Not -BeLike $absent -Because $consoleShape
            } else {
                ([string] $console.Output) | Should -BeLike $absent -Because $consoleShape
            }
            $served = @(Get-ConsoleCalls -Calls ([string] $console.Calls)) -join ' :: '

            $run = Invoke-LauncherFlow -Launcher $Launcher -StubDir $RunStub `
                -WorkingDirectory $WorkingDirectory -Arguments ($arguments + @('-Exchange', 'clients.csv'))
            $runShape = Get-FlowShape -Run $run
            $run.TimedOut | Should -BeFalse -Because $runShape
            $run.Exit | Should -Be 0 -Because $runShape
            $ran = @(Get-ExchangeCalls -Calls ([string] $run.Calls))
            $ran.Count | Should -Be 1 -Because $runShape

            foreach ($folder in $Folders) {
                $mountPattern = '--volume ([^\s"]+):' + [regex]::Escape($folder.Mount) + ' '
                $mounted = [regex]::Match($served, $mountPattern).Groups[1].Value
                $because = "$($folder.Flag) $($folder.Typed) mounted as '$mounted'; $consoleShape"
                $mounted | Should -Not -BeNullOrEmpty -Because $because
                [IO.Path]::IsPathRooted($mounted) | Should -BeTrue -Because $because
                Test-Path -LiteralPath (Join-Path $mounted $folder.Marker) | Should -BeTrue -Because $because
                $served | Should -BeLike "*$($folder.HostVariable)=$mounted *" -Because $because
                $ran[0] | Should -BeLike "*--volume ${mounted}:$($folder.Mount) *" -Because $runShape
            }
        }

        # The launcher refuses to run unstamped, so the copy under test carries
        # a digest. The setup script travels with it: the launcher requires one
        # beside itself, and the dot-source of it is what this drives.
        $source = Get-Content -Raw -LiteralPath $launcherScript
        $placeholderLine = "`$AlcoveImageDigest = '@@ALCOVE_IMAGE_DIGEST@@'"
        $stamped = $source.Replace($placeholderLine, "`$AlcoveImageDigest = '$script:StampedDigest'")
        if ($stamped -eq $source) { throw 'the launcher no longer carries the digest line this suite stamps' }
        $script:FlowLauncher = Join-Path $script:FlowRoot 'Start-Alcove.ps1'
        [IO.File]::WriteAllText($script:FlowLauncher, $stamped)

        # A second copy with nothing beside it, and a stub log of its own so
        # that what it called is read back whatever else in this file has run.
        # The flow's other route past the setup script -- a constrained language
        # mode -- is an application-control policy this suite cannot impose over
        # a whole run, and both routes leave the flow on the same branch.
        $script:AloneRoot = Join-Path $script:FlowRoot 'alone'
        $script:AloneStub = Join-Path $script:AloneRoot 'stub'
        $script:AloneData = Join-Path $script:AloneRoot 'agency-a-agency-b'
        foreach ($directory in @($script:AloneRoot, $script:AloneStub, $script:AloneData)) {
            New-Item -ItemType Directory -Path $directory -Force | Out-Null
        }
        $script:AloneCalls = Join-Path $script:AloneStub 'calls.log'
        # Relative folders are taken from the alone copy's own folder, and its
        # stub logs are kept apart from the case that names a folder absolutely.
        $script:AloneInput = Join-Path $script:AloneRoot 'agency-a-input'
        $script:RelativeConsoleStub = Join-Path $script:AloneRoot 'relative-console-stub'
        $script:RelativeRunStub = Join-Path $script:AloneRoot 'relative-run-stub'
        foreach ($directory in @($script:AloneInput, $script:RelativeConsoleStub, $script:RelativeRunStub)) {
            New-Item -ItemType Directory -Path $directory -Force | Out-Null
        }
        $script:AloneLauncher = Join-Path $script:AloneRoot 'Start-Alcove.ps1'
        [IO.File]::WriteAllText($script:AloneLauncher, $stamped)

        # The credential prompt is the one part of the flow that cannot be
        # driven, which the case below holds as a check: it reads the console
        # rather than a redirected standard input. The copy beside the launcher
        # answers it from a definition of its own and is otherwise the script
        # itself -- the param() block whose collision this drives is the real
        # one, and so are the resolution and volume sequences.
        $setupScript = Join-Path (Split-Path -Parent $launcherScript) 'Setup-AlcoveFileDrop.ps1'
        $setupSource = Get-Content -Raw -LiteralPath $setupScript
        $guardLine = "if (`$LoadFunctionsOnly) { return }"
        $answeredCredential = @(
            'function Read-ShareCredential {',
            "    return @{ Username = 'alcoveci'; Domain = ''; Password = 'hunter2' }",
            '}',
            '') -join [Environment]::NewLine
        $patched = $setupSource.Replace($guardLine, $answeredCredential + $guardLine)
        if ($patched -eq $setupSource) { throw 'the setup script no longer carries the guard line this suite patches' }
        [IO.File]::WriteAllText((Join-Path $script:FlowRoot 'Setup-AlcoveFileDrop.ps1'), $patched)

        # Something has to answer on the console's port for the flow to reach
        # its end: the stub engine exits rather than holding one open.
        $script:FlowListener = New-Object -TypeName Net.Sockets.TcpListener `
            -ArgumentList ([Net.IPAddress]::Loopback, 0)
        $script:FlowListener.Start()
        $script:FlowPort = ([Net.IPEndPoint] $script:FlowListener.LocalEndpoint).Port
    }

    AfterAll {
        if ($script:FlowListener) { $script:FlowListener.Stop() }
        Remove-Item -LiteralPath $script:FlowRoot -Recurse -Force -ErrorAction SilentlyContinue
    }

    It 'reads an ordinary prompt from a redirected standard input' {
        # The premise the flow below is driven on: a prompt this suite could not
        # answer would hang a launcher that is behaving perfectly.
        $probe = Join-Path $script:FlowRoot 'probe-prompt.ps1'
        Set-Content -LiteralPath $probe -Encoding Ascii -Value @(
            '$ErrorActionPreference = ''Stop''',
            '$answer = Read-Host ''Answer''',
            'Write-Output ("READ:" + $answer)')

        $run = Start-LauncherChild -Arguments @(
            '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$probe`"") `
            -InputLines @('alcoveci') -TimeoutSeconds 60

        $run.TimedOut | Should -BeFalse
        ([string] $run.Output) | Should -Match 'READ:alcoveci'
    }

    It 'cannot read a password prompt from a redirected standard input' {
        # Why the copy of the setup script under test answers the credential
        # prompt from a definition of its own: -AsSecureString reads the console
        # itself, so a redirected standard input answers nothing and the run
        # waits. Held as a check rather than stated in a comment, so that a
        # Windows PowerShell which does read it fails here rather than leaving
        # the flow test carrying a substitution nobody needs.
        $probe = Join-Path $script:FlowRoot 'probe-password.ps1'
        Set-Content -LiteralPath $probe -Encoding Ascii -Value @(
            '$ErrorActionPreference = ''Stop''',
            '$secure = Read-Host ''Password'' -AsSecureString',
            'Write-Output ("READ:" + $secure.Length)')

        $run = Start-LauncherChild -Arguments @(
            '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$probe`"") `
            -InputLines @('hunter2') -TimeoutSeconds 20

        $run.TimedOut | Should -BeTrue
        ([string] $run.Output) | Should -Not -Match 'READ:'
    }

    It 'carries -VolumeName through the dot-source to every later use of it' {
        # The launcher dot-sources the setup script for its resolution,
        # credential and volume sequences, and that runs the setup script's own
        # param() block in the launcher's scope. What the operator typed here
        # has to survive it.
        $volumeName = 'alcoveci-' + [guid]::NewGuid().ToString('N').Substring(0, 8)

        $originalPath = $env:PATH
        $originalStubDir = $env:ALCOVE_STUB_DIR
        try {
            # The stub first and nothing else that could answer behind it: a
            # runner with a real engine installed must not be reached by this.
            $env:PATH = @($script:FlowBin,
                (Join-Path $env:SystemRoot 'System32'),
                $env:SystemRoot,
                (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0')) -join ';'
            $env:ALCOVE_STUB_DIR = $script:FlowStub
            $run = Start-LauncherChild -Arguments @(
                '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$script:FlowLauncher`"",
                '-DataRoot', "`"$script:FlowData`"",
                '-RendezvousDir', '\\alcove-ci-server\exchange\drop',
                '-VolumeName', $volumeName,
                '-Port', $script:FlowPort,
                '-NoBrowser') `
                -InputLines @('y', '', '', '') -TimeoutSeconds 150
        } finally {
            $env:PATH = $originalPath
            if ($null -eq $originalStubDir) {
                Remove-Item 'env:ALCOVE_STUB_DIR' -ErrorAction SilentlyContinue
            } else {
                $env:ALCOVE_STUB_DIR = $originalStubDir
            }
        }

        $calls = ''
        if (Test-Path -LiteralPath $script:FlowCalls) {
            $calls = [string] (Get-Content -LiteralPath $script:FlowCalls -Raw)
        }
        $output = [string] $run.Output
        # The failure annotation is the only diagnostic that leaves the runner,
        # so every assertion below carries the run's shape and its tail.
        $shape = "timedout=$($run.TimedOut) exit=$($run.Exit) calls=$(@($calls -split '\r?\n').Count) tail=" +
            (($output.Substring([Math]::Max(0, $output.Length - 300))) -replace '\s+', ' ')

        $run.TimedOut | Should -BeFalse -Because $shape
        $output | Should -Match 'The console is at' -Because $shape

        $created = @($calls -split '\r?\n' | Where-Object { $_ -like '*volume create*' }) -join ' :: '
        $checked = @($calls -split '\r?\n' | Where-Object { $_ -like '*doctor mount*' }) -join ' :: '
        $served = @(Get-ConsoleCalls -Calls $calls) -join ' :: '

        $created | Should -BeLike "*$volumeName*" -Because $shape
        $checked | Should -BeLike "*--volume ${volumeName}:/rz*" -Because $shape
        $served | Should -BeLike "*--volume ${volumeName}:/rendezvous*" -Because $shape
        $output | Should -BeLike "*volume rm $volumeName*" -Because $shape
        # A shared folder on a network share, whose note the hand-off shows,
        # and the network path the line names it by.
        $served | Should -BeLike '*JOB_LAUNCHER_NETWORK_SHARE=1*' -Because $shape
        $served | Should -BeLike "*JOB_LAUNCHER_VOLUME_NAME=$volumeName*" -Because $shape
        $served | Should -BeLike '*JOB_RENDEZVOUS_DIR_HOST_PATH=\\alcove-ci-server\exchange\drop*' -Because $shape

        # The setup script's default for the same parameter name, which its
        # param() block puts in place of what the operator typed.
        $calls | Should -Not -BeLike '*alcove-sync*' -Because $shape
        $output | Should -Not -BeLike '*alcove-sync*' -Because $shape
    }

    It 'reaches a pair on one share through one volume over the folder above them' {
        # The whole of the network pair, driven end to end: one volume for the
        # folder that holds both, a folder named for each leg within it, and
        # each leg checked through the volume it will be reached by.
        $volumeName = 'alcoveci-' + [guid]::NewGuid().ToString('N').Substring(0, 8)
        $run = Invoke-LauncherFlow -Launcher $script:FlowLauncher -StubDir $script:SplitStub `
            -Arguments @(
                '-DataRoot', "`"$script:FlowData`"",
                '-RendezvousDir', '\\alcove-ci-server\exchange\clinic-study\from-clinic',
                '-RendezvousOutboundDir', '\\alcove-ci-server\exchange\clinic-study\to-clinic',
                '-VolumeName', $volumeName,
                '-Port', $script:FlowPort,
                '-NoBrowser') `
            -InputLines @('y', '', '', '', '')

        $calls = [string] $run.Calls
        $output = [string] $run.Output
        $shape = Get-FlowShape -Run $run

        $run.TimedOut | Should -BeFalse -Because $shape
        $output | Should -Match 'The console is at' -Because $shape

        $created = @($calls -split '\r?\n' | Where-Object { $_ -like '*volume create*' }) -join ' :: '
        $probed = @($calls -split '\r?\n' | Where-Object { $_ -like '*doctor probe*' })
        $checked = @($calls -split '\r?\n' | Where-Object { $_ -like '*doctor mount*' }) -join ' :: '
        $served = @(Get-ConsoleCalls -Calls $calls) -join ' :: '

        # One volume, over the folder that holds both rather than over either.
        @($calls -split '\r?\n' | Where-Object { $_ -like '*volume create*' }).Count |
            Should -Be 1 -Because $shape
        $created | Should -BeLike '*device=//alcove-ci-server/exchange/clinic-study*' -Because $shape
        $created | Should -BeLike "*$volumeName*" -Because $shape

        # Each folder asked about over the share, then checked again through the
        # volume: the marker the first leaves is what the second looks for.
        $probed.Count | Should -Be 2 -Because $shape
        $checked | Should -BeLike '*doctor mount /rz/from-clinic*' -Because $shape
        $checked | Should -BeLike '*doctor mount /rz/to-clinic*' -Because $shape

        $served | Should -BeLike "*--volume ${volumeName}:/rendezvous *" -Because $shape
        $served | Should -BeLike '*JOB_RENDEZVOUS_DIR=/rendezvous/from-clinic*' -Because $shape
        $served | Should -BeLike '*JOB_RENDEZVOUS_OUTBOUND_DIR=/rendezvous/to-clinic*' -Because $shape
        $served | Should -BeLike '*JOB_RENDEZVOUS_NAME=from-clinic*' -Because $shape
        $served | Should -BeLike '*JOB_RENDEZVOUS_OUTBOUND_NAME=to-clinic*' -Because $shape

        # Nothing here removes the volume, so the closing screen has to name it.
        $output | Should -BeLike "*volume rm $volumeName*" -Because $shape
    }

    It 'reaches a pair of folders on this PC as two mounts' {
        # No share, so no volume and no credential: each folder is bind-mounted
        # as it stands and checked over that mount.
        $run = Invoke-LauncherFlow -Launcher $script:FlowLauncher -StubDir $script:LocalStub `
            -Arguments @(
                '-DataRoot', "`"$script:FlowData`"",
                '-RendezvousDir', "`"$script:LocalInbound`"",
                '-RendezvousOutboundDir', "`"$script:LocalOutbound`"",
                '-Port', $script:FlowPort,
                '-NoBrowser') `
            -InputLines @('', '')

        $calls = [string] $run.Calls
        $output = [string] $run.Output
        $shape = Get-FlowShape -Run $run

        $run.TimedOut | Should -BeFalse -Because $shape
        $output | Should -Match 'The console is at' -Because $shape

        $checked = @($calls -split '\r?\n' | Where-Object { $_ -like '*doctor mount*' })
        $served = @(Get-ConsoleCalls -Calls $calls) -join ' :: '

        $checked.Count | Should -Be 2 -Because $shape
        $calls | Should -Not -BeLike '*volume create*' -Because $shape

        $served | Should -BeLike '*from-clinic:/rendezvous *' -Because $shape
        $served | Should -BeLike '*to-clinic:/rendezvous-out*' -Because $shape
        $served | Should -BeLike '*JOB_RENDEZVOUS_DIR=/rendezvous *' -Because $shape
        $served | Should -BeLike '*JOB_RENDEZVOUS_OUTBOUND_DIR=/rendezvous-out*' -Because $shape
        $served | Should -BeLike '*JOB_RENDEZVOUS_NAME=from-clinic*' -Because $shape
        $served | Should -BeLike '*JOB_RENDEZVOUS_OUTBOUND_NAME=to-clinic*' -Because $shape

        # Where the launcher and each folder are, for the hand-off's line.
        $served | Should -BeLike '*JOB_LAUNCHER_PATH=*Start-Alcove.ps1*' -Because $shape
        $served | Should -BeLike '*JOB_DATA_ROOT_HOST_PATH=*data*' -Because $shape
        $served | Should -BeLike '*JOB_RENDEZVOUS_DIR_HOST_PATH=*from-clinic*' -Because $shape
        $served | Should -BeLike '*JOB_RENDEZVOUS_OUTBOUND_DIR_HOST_PATH=*to-clinic*' -Because $shape
        $served | Should -Not -BeLike '*JOB_LAUNCHER_NETWORK_SHARE*' -Because $shape
    }

    It 'runs the exchange once with -Exchange, over the mounts the console takes' {
        $run = Invoke-LauncherFlow -Launcher $script:FlowLauncher -StubDir $script:RunStub `
            -Arguments @(
                '-DataRoot', "`"$script:FlowData`"",
                '-RendezvousDir', "`"$script:LocalInbound`"",
                '-RendezvousOutboundDir', "`"$script:LocalOutbound`"",
                '-Exchange', 'clients.csv')

        $calls = [string] $run.Calls
        $output = [string] $run.Output
        $shape = Get-FlowShape -Run $run

        $run.TimedOut | Should -BeFalse -Because $shape
        $run.Exit | Should -Be 0 -Because $shape
        $output | Should -Match 'Alcove exchange' -Because $shape
        @($calls -split '\r?\n' | Where-Object { $_ -like '*doctor mount*' }).Count | Should -Be 2 -Because $shape
        @(Get-ConsoleCalls -Calls $calls).Count | Should -Be 0 -Because $shape

        $ran = @(Get-ExchangeCalls -Calls $calls)
        $ran.Count | Should -Be 1 -Because $shape
        $ran[0] | Should -BeLike '*data:/data *from-clinic:/rendezvous *to-clinic:/rendezvous-out *' -Because $shape
        $ran[0] | Should -BeLike '*--workdir /data *exchange --config-file /data/alcove.yaml --log-file=exchange.log /data/clients.csv ./' -Because $shape
    }

    It 'ends a run with -Exchange with the exchange''s own exit code' {
        $run = Invoke-LauncherFlow -Launcher $script:FlowLauncher -StubDir $script:ExchangeFailStub `
            -BinDir $script:ExchangeFailBin `
            -Arguments @('-DataRoot', "`"$script:FlowData`"", '-Exchange', 'clients.csv')

        $shape = Get-FlowShape -Run $run

        $run.TimedOut | Should -BeFalse -Because $shape
        $run.Exit | Should -Be 3 -Because $shape
        ([string] $run.Output) | Should -BeLike '*THE EXCHANGE FAILED*' -Because $shape
        @(Get-ExchangeCalls -Calls ([string] $run.Calls)).Count | Should -Be 1 -Because $shape
    }

    It 'refuses -Exchange with a path, or without -DataRoot, before reaching the engine' {
        foreach ($arguments in @(
                @('-DataRoot', "`"$script:FlowData`"", '-Exchange', 'sub\clients.csv'),
                @('-Exchange', 'clients.csv'))) {
            $run = Invoke-LauncherFlow -Launcher $script:FlowLauncher -StubDir $script:RefusalStub `
                -Arguments $arguments -TimeoutSeconds 60
            $shape = Get-FlowShape -Run $run

            $run.TimedOut | Should -BeFalse -Because $shape
            $run.Exit | Should -Be 64 -Because $shape
            ([string] $run.Output) | Should -BeLike '*-Exchange*' -Because $shape
            ([string] $run.Output) | Should -Not -BeLike '*Using docker*' -Because $shape
        }
    }

    It 'runs the exchange over a network share on the kept volume, asking nothing' {
        $run = Invoke-LauncherFlow -Launcher $script:FlowLauncher -StubDir $script:KeptStub `
            -BinDir $script:KeptBin -NonInteractive `
            -Arguments @(
                '-DataRoot', "`"$script:FlowData`"",
                '-RendezvousDir', '\\alcove-ci-server\exchange\drop',
                '-VolumeName', 'alcoveci-kept',
                '-Exchange', 'clients.csv')

        $calls = [string] $run.Calls
        $output = [string] $run.Output
        $shape = Get-FlowShape -Run $run

        $run.TimedOut | Should -BeFalse -Because $shape
        $run.Exit | Should -Be 0 -Because $shape
        $output | Should -Not -BeLike '*Are those correct*' -Because $shape
        $output | Should -Not -BeLike '*Credentials for the file server*' -Because $shape
        $calls | Should -Not -BeLike '*volume create*' -Because $shape
        $calls | Should -Not -BeLike '*volume rm*' -Because $shape
        $calls | Should -Not -BeLike '*doctor probe*' -Because $shape
        $calls | Should -BeLike '*--volume alcoveci-kept:/rz *doctor mount /rz*' -Because $shape
        $output | Should -Not -BeLike '*volume rm*' -Because $shape

        $ran = @(Get-ExchangeCalls -Calls $calls)
        $ran.Count | Should -Be 1 -Because $shape
        $ran[0] | Should -BeLike '*--volume alcoveci-kept:/rendezvous *' -Because $shape
    }

    It 'refuses a run with -Exchange whose volume is missing or made for another share' {
        # The volume made for another share is named with both shares, and
        # its remedy is a volume name of this exchange's own rather than the
        # start that would replace the other exchange's volume.
        foreach ($case in @(
                @{ Bin = $script:FlowBin; Stub = $script:KeptMissingStub
                   Folder = '\\alcove-ci-server\exchange\drop'
                   Said = @('*There is no volume called ''alcoveci-kept''*', '*the share up again*') },
                @{ Bin = $script:KeptBin; Stub = $script:KeptOtherStub
                   Folder = '\\alcove-ci-server\exchange\other'
                   Said = @('*''alcoveci-kept'' on this PC was made for the share //alcove-ci-server/exchange/drop*',
                       '*This exchange uses the share //alcove-ci-server/exchange/other*',
                       '*Give this exchange its own volume name*',
                       '*schedule the new line*')
                   Match = '-VolumeName alcove-(?:[a-z0-9_.-]*-)?data-[0-9a-f]{8}\b' })) {
            $run = Invoke-LauncherFlow -Launcher $script:FlowLauncher -StubDir $case.Stub `
                -BinDir $case.Bin -NonInteractive -TimeoutSeconds 60 `
                -Arguments @(
                    '-DataRoot', "`"$script:FlowData`"",
                    '-RendezvousDir', $case.Folder,
                    '-VolumeName', 'alcoveci-kept',
                    '-Exchange', 'clients.csv')

            $calls = [string] $run.Calls
            $output = [string] $run.Output
            $shape = Get-FlowShape -Run $run

            $run.TimedOut | Should -BeFalse -Because $shape
            $run.Exit | Should -Be 1 -Because $shape
            foreach ($said in $case.Said) { $output | Should -BeLike $said -Because $shape }
            # The name ends in the folder's own name whatever the path's length.
            if ($case.Match) { $output | Should -Match $case.Match -Because $shape }
            $calls | Should -Not -BeLike '*volume create*' -Because $shape
            $calls | Should -Not -BeLike '*volume rm*' -Because $shape
            @(Get-ExchangeCalls -Calls $calls).Count | Should -Be 0 -Because $shape
        }
    }

    It 'stops a run with -Exchange whose share refuses the kept volume, and names the remedy' {
        $run = Invoke-LauncherFlow -Launcher $script:FlowLauncher -StubDir $script:KeptRefusedStub `
            -BinDir $script:KeptRefusedBin -NonInteractive -TimeoutSeconds 60 `
            -Arguments @(
                '-DataRoot', "`"$script:FlowData`"",
                '-RendezvousDir', '\\alcove-ci-server\exchange\drop',
                '-VolumeName', 'alcoveci-kept',
                '-Exchange', 'clients.csv')

        $calls = [string] $run.Calls
        $output = [string] $run.Output
        $shape = Get-FlowShape -Run $run

        $run.TimedOut | Should -BeFalse -Because $shape
        $run.Exit | Should -Be 1 -Because $shape
        $output | Should -BeLike '*error while mounting volume*' -Because $shape
        $output | Should -BeLike '*the share up again*' -Because $shape
        $calls | Should -Not -BeLike '*volume create*' -Because $shape
        @(Get-ExchangeCalls -Calls $calls).Count | Should -Be 0 -Because $shape
    }

    It 'gives a new setup a volume of its own, named after its working folder' {
        $run = Invoke-LauncherFlow -Launcher $script:FlowLauncher -StubDir $script:OwnNameStub `
            -Arguments @(
                '-DataRoot', "`"$script:FlowData`"",
                '-RendezvousDir', '\\alcove-ci-server\exchange\drop',
                '-Port', $script:FlowPort,
                '-NoBrowser') `
            -InputLines @('y', '', '', '')

        $calls = [string] $run.Calls
        $output = [string] $run.Output
        $shape = Get-FlowShape -Run $run

        $run.TimedOut | Should -BeFalse -Because $shape
        $output | Should -Match 'The console is at' -Because $shape

        $created = @($calls -split '\r?\n' | Where-Object { $_ -like '*volume create*' })
        $created.Count | Should -Be 1 -Because $shape
        $volumeName = ($created[0].Trim() -split '\s+')[-1]
        $volumeName | Should -Match '^alcove-[a-z0-9].*-[0-9a-f]{8}$' -Because $shape
        $volumeName | Should -Match '^[a-zA-Z0-9][a-zA-Z0-9_.-]*$' -Because $shape

        $served = @(Get-ConsoleCalls -Calls $calls) -join ' :: '
        $served | Should -BeLike "*--volume ${volumeName}:/rendezvous *" -Because $shape
        $served | Should -BeLike "*JOB_LAUNCHER_VOLUME_NAME=$volumeName *" -Because $shape
        $output | Should -BeLike "*volume rm $volumeName*" -Because $shape
        $calls | Should -Not -BeLike '*alcove-sync:*' -Because $shape
    }

    It 'keeps alcove-sync for a setup whose alcove-sync volume is for this share' {
        # A scheduled line that names no volume still finds the alcove-sync
        # volume its start made.
        $run = Invoke-LauncherFlow -Launcher $script:FlowLauncher -StubDir $script:SyncRunStub `
            -BinDir $script:SyncBin -NonInteractive `
            -Arguments @(
                '-DataRoot', "`"$script:FlowData`"",
                '-RendezvousDir', '\\alcove-ci-server\exchange\drop',
                '-Exchange', 'clients.csv')

        $calls = [string] $run.Calls
        $shape = Get-FlowShape -Run $run

        $run.TimedOut | Should -BeFalse -Because $shape
        $run.Exit | Should -Be 0 -Because $shape
        $calls | Should -Not -BeLike '*volume create*' -Because $shape
        $ran = @(Get-ExchangeCalls -Calls $calls)
        $ran.Count | Should -Be 1 -Because $shape
        $ran[0] | Should -BeLike '*--volume alcove-sync:/rendezvous *' -Because $shape

        # A start over the same folders makes the volume again under that name,
        # with no warning, and hands it to the console's lines.
        $start = Invoke-LauncherFlow -Launcher $script:FlowLauncher -StubDir $script:SyncConsoleStub `
            -BinDir $script:SyncBin `
            -Arguments @(
                '-DataRoot', "`"$script:FlowData`"",
                '-RendezvousDir', '\\alcove-ci-server\exchange\drop',
                '-Port', $script:FlowPort,
                '-NoBrowser') `
            -InputLines @('y', '', '', '')

        $startCalls = [string] $start.Calls
        $startOutput = [string] $start.Output
        $startShape = Get-FlowShape -Run $start

        $start.TimedOut | Should -BeFalse -Because $startShape
        $startOutput | Should -Match 'The console is at' -Because $startShape
        $startOutput | Should -Not -BeLike '*was made for the share*' -Because $startShape
        $created = @($startCalls -split '\r?\n' | Where-Object { $_ -like '*volume create*' })
        $created.Count | Should -Be 1 -Because $startShape
        ($created[0].Trim() -split '\s+')[-1] | Should -BeExactly 'alcove-sync' -Because $startShape
        (@(Get-ConsoleCalls -Calls $startCalls) -join ' :: ') |
            Should -BeLike '*JOB_LAUNCHER_VOLUME_NAME=alcove-sync *' -Because $startShape
    }

    It 'warns before replacing a volume made for another share, and goes on' {
        $run = Invoke-LauncherFlow -Launcher $script:FlowLauncher -StubDir $script:ReplaceOtherStub `
            -BinDir $script:KeptBin `
            -Arguments @(
                '-DataRoot', "`"$script:FlowData`"",
                '-RendezvousDir', '\\alcove-ci-server\exchange\other',
                '-VolumeName', 'alcoveci-kept',
                '-Port', $script:FlowPort,
                '-NoBrowser') `
            -InputLines @('y', '', '', '')

        $calls = [string] $run.Calls
        $output = [string] $run.Output
        $shape = Get-FlowShape -Run $run

        $run.TimedOut | Should -BeFalse -Because $shape
        $output | Should -BeLike '*WARN  The volume ''alcoveci-kept'' was made for the share //alcove-ci-server/exchange/drop.*' -Because $shape
        $output | Should -BeLike '*replaced with one for //alcove-ci-server/exchange/other*' -Because $shape
        $calls | Should -BeLike '*volume rm alcoveci-kept*' -Because $shape
        @($calls -split '\r?\n' | Where-Object { $_ -like '*volume create*' }).Count | Should -Be 1 -Because $shape
        $output | Should -Match 'The console is at' -Because $shape
    }

    It 'refuses a pair with only one folder given, and names what to give' {
        # Half a pair never falls back to the single-folder shape: the console
        # would read the data root as the folder the partner writes into, and
        # the run would sync the key file, the input and the results to them.
        $run = Invoke-LauncherFlow -Launcher $script:FlowLauncher -StubDir $script:RefusalStub `
            -Arguments @(
                '-DataRoot', "`"$script:FlowData`"",
                '-RendezvousOutboundDir', '\\alcove-ci-server\exchange\to-clinic',
                '-Port', $script:FlowPort,
                '-NoBrowser') `
            -TimeoutSeconds 60

        $output = [string] $run.Output
        $shape = Get-FlowShape -Run $run

        $run.TimedOut | Should -BeFalse -Because $shape
        $run.Exit | Should -Be 1 -Because $shape
        $output | Should -BeLike '*Only one of the two folders shared with your partner*' -Because $shape
        $output | Should -BeLike '*-RendezvousDir*' -Because $shape
        (@(Get-ConsoleCalls -Calls ([string] $run.Calls)) -join ' :: ') |
            Should -BeNullOrEmpty -Because $shape
    }

    It 'refuses a pair whose folders are one inside the other' {
        $run = Invoke-LauncherFlow -Launcher $script:FlowLauncher -StubDir $script:RefusalStub `
            -Arguments @(
                '-DataRoot', "`"$script:FlowData`"",
                '-RendezvousDir', "`"$script:LocalInbound`"",
                '-RendezvousOutboundDir', "`"$(Join-Path $script:LocalInbound 'to-clinic')`"",
                '-Port', $script:FlowPort,
                '-NoBrowser') `
            -TimeoutSeconds 60

        $output = [string] $run.Output
        $shape = Get-FlowShape -Run $run

        $run.TimedOut | Should -BeFalse -Because $shape
        $run.Exit | Should -Be 1 -Because $shape
        $output | Should -BeLike '*inside the other*' -Because $shape
        (@(Get-ConsoleCalls -Calls ([string] $run.Calls)) -join ' :: ') |
            Should -BeNullOrEmpty -Because $shape
    }

    It 'names the folder for the console with no setup script beside it' {
        # A folder on this PC is what this run still supports, and its name is
        # part of what supporting it means: the partner is told which folder to
        # look for by the invitation the console mints, and a run that passed no
        # name would leave them nothing to match.
        $originalPath = $env:PATH
        $originalStubDir = $env:ALCOVE_STUB_DIR
        try {
            $env:PATH = @($script:FlowBin,
                (Join-Path $env:SystemRoot 'System32'),
                $env:SystemRoot,
                (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0')) -join ';'
            $env:ALCOVE_STUB_DIR = $script:AloneStub
            $run = Start-LauncherChild -Arguments @(
                '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$script:AloneLauncher`"",
                '-DataRoot', "`"$script:AloneData`"",
                '-Port', $script:FlowPort,
                '-NoBrowser') `
                -InputLines @('', '') -TimeoutSeconds 150
        } finally {
            $env:PATH = $originalPath
            if ($null -eq $originalStubDir) {
                Remove-Item 'env:ALCOVE_STUB_DIR' -ErrorAction SilentlyContinue
            } else {
                $env:ALCOVE_STUB_DIR = $originalStubDir
            }
        }

        $calls = ''
        if (Test-Path -LiteralPath $script:AloneCalls) {
            $calls = [string] (Get-Content -LiteralPath $script:AloneCalls -Raw)
        }
        $output = [string] $run.Output
        $shape = "timedout=$($run.TimedOut) exit=$($run.Exit) calls=$(@($calls -split '\r?\n').Count) tail=" +
            (($output.Substring([Math]::Max(0, $output.Length - 300))) -replace '\s+', ' ')

        $run.TimedOut | Should -BeFalse -Because $shape
        # The branch this case is here to drive: without it the run resolved
        # paths after all, and the name it passed came from the other rule.
        $output | Should -BeLike '*Setup-AlcoveFileDrop.ps1 is not in this folder*' -Because $shape
        $output | Should -Match 'The console is at' -Because $shape

        $served = @(Get-ConsoleCalls -Calls $calls) -join ' :: '
        $served | Should -BeLike '*JOB_RENDEZVOUS_NAME=agency-a-agency-b*' -Because $shape
    }

    It 'mounts and hands off a relative folder as the one full path, with no setup script beside it' {
        # Without the setup script a relative folder is accepted as typed. The
        # mounts, the doctor's check and the hand-off variables must all name
        # the folder the working directory makes of it.
        Assert-RelativeFoldersSettled -Launcher $script:AloneLauncher -WorkingDirectory $script:AloneRoot `
            -ConsoleStub $script:RelativeConsoleStub -RunStub $script:RelativeRunStub `
            -Folders @(
                @{ Flag = '-DataRoot'; Typed = 'agency-a-agency-b'; Folder = $script:AloneData; Mount = '/data'; HostVariable = 'JOB_DATA_ROOT_HOST_PATH' },
                @{ Flag = '-InputDir'; Typed = 'agency-a-input'; Folder = $script:AloneInput; Mount = '/input'; HostVariable = 'JOB_INPUT_DIR_HOST_PATH' }) `
            -SetupScriptBeside:$false
    }

    It 'mounts and hands off a relative folder as the one full path, with the setup script beside it' {
        # The shipped layout: the setup script classifies each folder, and a
        # relative one reaches it settled to its full path rather than refused
        # as not on this PC.
        Assert-RelativeFoldersSettled -Launcher $script:FlowLauncher -WorkingDirectory $script:FlowRoot `
            -ConsoleStub $script:RelativeSetupConsoleStub -RunStub $script:RelativeSetupRunStub `
            -Folders @(
                @{ Flag = '-DataRoot'; Typed = 'data'; Folder = $script:FlowData; Mount = '/data'; HostVariable = 'JOB_DATA_ROOT_HOST_PATH' },
                @{ Flag = '-RendezvousDir'; Typed = 'from-clinic'; Folder = $script:LocalInbound; Mount = '/rendezvous'; HostVariable = 'JOB_RENDEZVOUS_DIR_HOST_PATH' }) `
            -SetupScriptBeside:$true
    }

    It 'explains nothing about folder layout when -DataRoot named the folder' {
        # -DataRoot is the answer that question asks for, so the explanation
        # ahead of it has nothing left to explain. The folder named here does
        # not exist, which ends the run just below the branch -- far enough to
        # read what it printed, and short of anything that starts a container.
        $missing = Join-Path $script:FlowRoot 'no-such-working-folder'
        $run = Invoke-LauncherFlow -Launcher $script:FlowLauncher -StubDir $script:RefusalStub `
            -Arguments @(
                '-DataRoot', "`"$missing`"",
                '-Port', $script:FlowPort,
                '-NoBrowser') `
            -TimeoutSeconds 60

        $output = [string] $run.Output
        $shape = Get-FlowShape -Run $run

        $run.TimedOut | Should -BeFalse -Because $shape
        $run.Exit | Should -Be 1 -Because $shape
        $output | Should -BeLike '*There is no folder at*' -Because $shape
        $output | Should -Not -BeLike '*One folder for all of it*' -Because $shape
        $output | Should -Not -BeLike '*Use one folder for everything*' -Because $shape
    }

    It 'names the volume already made when a later folder is refused' {
        # Two folders on two shares take a volume each, and the first is made
        # before the second is confirmed. A run that stops at the second has
        # left a volume holding the share password, so what the closing screen
        # would have said is said on the way out instead.
        $volumeName = 'alcoveci-' + [guid]::NewGuid().ToString('N').Substring(0, 8)
        $run = Invoke-LauncherFlow -Launcher $script:FlowLauncher -StubDir $script:TwoVolumeStub `
            -Arguments @(
                '-DataRoot', "`"$script:FlowData`"",
                '-RendezvousDir', '\\alcove-ci-fs\exchange\from-clinic',
                '-RendezvousOutboundDir', '\\alcove-ci-fs\outbound\to-clinic',
                '-VolumeName', $volumeName,
                '-Port', $script:FlowPort,
                '-NoBrowser') `
            -InputLines @('', 'n', '', '', '')

        $calls = [string] $run.Calls
        $output = [string] $run.Output
        $shape = Get-FlowShape -Run $run

        $run.TimedOut | Should -BeFalse -Because $shape
        $run.Exit | Should -Be 1 -Because $shape
        # Where the run stopped: the second folder's server and share were not
        # confirmed, and neither route out of that reaches a second volume.
        $output | Should -BeLike '*DFS tab*' -Because $shape
        @($calls -split '\r?\n' | Where-Object { $_ -like '*volume create*' }).Count |
            Should -Be 1 -Because $shape
        (@(Get-ConsoleCalls -Calls $calls) -join ' :: ') | Should -BeNullOrEmpty -Because $shape

        $output | Should -BeLike '*cleartext*' -Because $shape
        $output | Should -BeLike "*volume rm $volumeName*" -Because $shape
        $output | Should -Not -BeLike "*$volumeName-outbound*" -Because $shape
    }

    It 'names the volume it made when the checks over it fail' {
        # The volume is made before the folders are checked through it, so a
        # failure there leaves one behind holding the share password. Nothing
        # here removes it, so the run names it on the way out rather than
        # leaving the operator a volume they were never told about.
        $volumeName = 'alcoveci-' + [guid]::NewGuid().ToString('N').Substring(0, 8)
        $run = Invoke-LauncherFlow -Launcher $script:FlowLauncher -StubDir $script:MountFailStub `
            -BinDir $script:MountFailBin `
            -Arguments @(
                '-DataRoot', "`"$script:FlowData`"",
                '-RendezvousDir', '\\alcove-ci-server\exchange\clinic-study\from-clinic',
                '-RendezvousOutboundDir', '\\alcove-ci-server\exchange\clinic-study\to-clinic',
                '-VolumeName', $volumeName,
                '-Port', $script:FlowPort,
                '-NoBrowser') `
            -InputLines @('', '') -TimeoutSeconds 90

        $calls = [string] $run.Calls
        $output = [string] $run.Output
        $shape = Get-FlowShape -Run $run

        $run.TimedOut | Should -BeFalse -Because $shape
        $run.Exit | Should -Be 1 -Because $shape

        # Where the run stopped: the volume was made, and the first folder
        # checked through it is what failed.
        @($calls -split '\r?\n' | Where-Object { $_ -like '*volume create*' }).Count |
            Should -Be 1 -Because $shape
        $checked = @($calls -split '\r?\n' | Where-Object { $_ -like '*doctor mount*' })
        $checked.Count | Should -Be 1 -Because $shape
        $checked[0] | Should -BeLike '*doctor mount /rz/from-clinic*' -Because $shape
        (@(Get-ConsoleCalls -Calls $calls) -join ' :: ') | Should -BeNullOrEmpty -Because $shape

        $output | Should -BeLike '*cleartext*' -Because $shape
        $output | Should -BeLike "*volume rm $volumeName*" -Because $shape
    }

    It 'shows the elevated-window refusal for a drive letter it cannot see' {
        # The launcher reaches the refusal through the setup script beside it,
        # so that copy answers the elevation question: this suite cannot put a
        # run in an elevated window.
        $elevatedRoot = Join-Path $script:FlowRoot 'elevated'
        $elevatedStub = Join-Path $elevatedRoot 'stub'
        New-Item -ItemType Directory -Path $elevatedStub -Force | Out-Null
        $elevatedLauncher = Join-Path $elevatedRoot 'Start-Alcove.ps1'
        Copy-Item -LiteralPath $script:FlowLauncher -Destination $elevatedLauncher
        $setupSource = Get-Content -Raw -LiteralPath (Join-Path (Split-Path -Parent $launcherScript) 'Setup-AlcoveFileDrop.ps1')
        $guardLine = "if (`$LoadFunctionsOnly) { return }"
        $patched = $setupSource.Replace($guardLine,
            'function Test-Elevated { return $true }' + [Environment]::NewLine + $guardLine)
        if ($patched -eq $setupSource) { throw 'the setup script no longer carries the guard line this suite patches' }
        [IO.File]::WriteAllText((Join-Path $elevatedRoot 'Setup-AlcoveFileDrop.ps1'), $patched)

        $letter = @('Y', 'X', 'W', 'V', 'U', 'T', 'S', 'R') | Where-Object {
            -not (Test-Path -LiteralPath "${_}:\" -ErrorAction SilentlyContinue) -and
            -not (Get-PSDrive -Name $_ -ErrorAction SilentlyContinue)
        } | Select-Object -First 1
        $letter | Should -Not -BeNullOrEmpty -Because 'the refusal needs a letter nothing holds'

        $run = Invoke-LauncherFlow -Launcher $elevatedLauncher -StubDir $elevatedStub `
            -Arguments @(
                '-DataRoot', "`"$script:FlowData`"",
                '-RendezvousDir', "${letter}:\Exchange",
                '-Port', $script:FlowPort,
                '-NoBrowser') `
            -TimeoutSeconds 90
        $shape = Get-FlowShape -Run $run

        $run.TimedOut | Should -BeFalse -Because $shape
        $run.Exit | Should -Be 1 -Because $shape
        $expected = @(
            "  FAIL  Could not use ${letter}:\Exchange.",
            '',
            '        This window is running as Administrator, and an elevated session',
            "        cannot see the drive letters you mapped as yourself -- ${letter}: is",
            '        invisible here even if File Explorer shows it. Close this window,',
            '        open PowerShell normally, and run the script again.')
        $lines = @(([string] $run.Output).TrimEnd() -split '\r?\n' | ForEach-Object { $_.TrimEnd() })
        (@($lines | Select-Object -Last $expected.Count) -join "`n") |
            Should -BeExactly ($expected -join "`n") -Because $shape
    }
}

Describe 'The Windows-containers refusal, against this PC''s own engine' {
    BeforeAll {
        # Whatever docker the session's PATH reaches, with no stub ahead of it.
        # The hosted Windows runner's engine serves Windows containers.
        $engineOs = Invoke-EngineQuiet -Engine 'docker' -EngineArgs @('version', '--format', '{{.Server.Os}}')
        $script:NoWindowsEngine = ''
        if (-not $engineOs.Ran) { $script:NoWindowsEngine = 'docker is not installed on this PC' }
        elseif ($engineOs.ExitCode -ne 0) { $script:NoWindowsEngine = "docker did not answer: $($engineOs.Output)" }
        elseif ($engineOs.Output.Trim() -ne 'windows') {
            $script:NoWindowsEngine = "the engine serves $($engineOs.Output.Trim()) containers, not windows"
        }

        $script:RealEngineRoot = Join-Path $env:TEMP ('alcove-launcher-real-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        New-Item -ItemType Directory -Path $script:RealEngineRoot -Force | Out-Null
        $source = Get-Content -Raw -LiteralPath $launcherScript
        $placeholderLine = "`$AlcoveImageDigest = '@@ALCOVE_IMAGE_DIGEST@@'"
        $stamped = $source.Replace($placeholderLine, "`$AlcoveImageDigest = '$script:StampedDigest'")
        if ($stamped -eq $source) { throw 'the launcher no longer carries the digest line this suite stamps' }
        $script:RealEngineLauncher = Join-Path $script:RealEngineRoot 'Start-Alcove.ps1'
        [IO.File]::WriteAllText($script:RealEngineLauncher, $stamped)
    }

    AfterAll {
        Remove-Item -LiteralPath $script:RealEngineRoot -Recurse -Force -ErrorAction SilentlyContinue
    }

    It 'refuses at its preflight and leaves the volumes as they were' {
        if ($script:NoWindowsEngine) {
            if ($env:GITHUB_ACTIONS -eq 'true') { throw $script:NoWindowsEngine }
            Set-ItResult -Skipped -Because $script:NoWindowsEngine
            return
        }

        $before = Invoke-EngineQuiet -Engine 'docker' -EngineArgs @('volume', 'ls', '--quiet')
        $run = Start-LauncherChild -Arguments @(
            '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$script:RealEngineLauncher`"") -TimeoutSeconds 120
        $after = Invoke-EngineQuiet -Engine 'docker' -EngineArgs @('volume', 'ls', '--quiet')

        $output = [string] $run.Output
        $shape = "timedout=$($run.TimedOut) exit=$($run.Exit) tail=" +
            (($output.Substring([Math]::Max(0, $output.Length - 300))) -replace '\s+', ' ')
        $run.TimedOut | Should -BeFalse -Because $shape
        $run.Exit | Should -Be 1 -Because $shape
        $lines = @($output -split '\r?\n' | ForEach-Object { $_.TrimEnd() })
        ($lines -contains '  FAIL  Docker Desktop is in Windows containers mode.') | Should -BeTrue -Because $shape
        $before.ExitCode | Should -Be 0 -Because "volume ls said: $($before.Output)"
        $after.Output | Should -BeExactly $before.Output
    }
}
