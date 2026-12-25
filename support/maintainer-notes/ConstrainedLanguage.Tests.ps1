<#
.SYNOPSIS
    Pester suite running Setup-AlcoveFileDrop.ps1 in a session an
    application-control policy has put in ConstrainedLanguage.
    Maintainer-facing: an operator following the setup page never receives it.

.DESCRIPTION
    The policy is the machine-wide __PSLockdownPolicy=4, set after everything
    this session needs is built and cleared in AfterAll. A powershell.exe
    started while it is set runs in ConstrainedLanguage; this session, started
    before it, keeps FullLanguage, which is what lets it drive the run and
    read it back.

    The policy reaches every PowerShell started on the machine while it is
    set, so this suite runs in a job of its own (the clm job of
    .github/workflows/windows_resolution.yaml) and never beside the others.

    The first test is that the mode is in effect: a run in FullLanguage would
    take the script's other branch and prove nothing about this one.
    ci-resolution-tests.ps1 also reports the mode the children ran in as a
    rig assumption, and fails the job as a harness error when it is not
    ConstrainedLanguage.

    Run it through ci-resolution-tests.ps1 -Suite ConstrainedLanguage rather
    than Invoke-Pester directly.
#>

BeforeAll {
    $scriptsDir = (Resolve-Path (Join-Path $PSScriptRoot '..\windows-network-filedrop')).Path
    $script:SetupScript = Join-Path $scriptsDir 'Setup-AlcoveFileDrop.ps1'

    $global:AlcoveRigPremises = [ordered]@{
        clm = [ordered]@{ state = 'not_reached' }
    }

    # Its own name rather than the other suites' helpers: this file runs
    # alone, but a shared name would give the files a load order.
    function Start-ConstrainedChild {
        <#  Run powershell.exe and return its exit code and both streams, with
            standard input from an empty file so that a run reaching a prompt
            ends rather than waits. #>
        param([string[]] $Arguments, [int] $TimeoutSeconds = 150)

        $outFile = [IO.Path]::GetTempFileName()
        $errFile = [IO.Path]::GetTempFileName()
        $inFile = [IO.Path]::GetTempFileName()
        try {
            $process = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') `
                -ArgumentList $Arguments -NoNewWindow -PassThru `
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

    function Invoke-ConstrainedRun {
        <#  One script run against the stub engine: the stub first on PATH and
            nothing else that could answer behind it. Returns the run with the
            stub's call log read back on it. #>
        param(
            [Parameter(Mandatory = $true)][string] $Script,
            [Parameter(Mandatory = $true)][string] $StubDir,
            [int] $TimeoutSeconds = 150
        )

        New-Item -ItemType Directory -Path $StubDir -Force | Out-Null
        $originalPath = $env:PATH
        $originalStubDir = $env:ALCOVE_STUB_DIR
        try {
            $env:PATH = @($script:ClmBin,
                (Join-Path $env:SystemRoot 'System32'),
                $env:SystemRoot,
                (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0')) -join ';'
            $env:ALCOVE_STUB_DIR = $StubDir
            $run = Start-ConstrainedChild -TimeoutSeconds $TimeoutSeconds -Arguments @(
                '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$Script`"")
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

    function Get-RunShape {
        <#  The run's shape and its tail, for a -Because: the failure
            annotation is the only diagnostic that leaves the runner. #>
        param($Run)

        $output = [string] $Run.Output
        return "timedout=$($Run.TimedOut) exit=$($Run.Exit) " +
            "calls=$(@(([string] $Run.Calls) -split '\r?\n' | Where-Object { $_.Trim() }).Count) " +
            "err=$((([string] $Run.Errors).Trim()) -replace '\s+', ' ') tail=" +
            (($output.Substring([Math]::Max(0, $output.Length - 300))) -replace '\s+', ' ')
    }

    function Get-LanguageModeOfChild {
        <#  The language mode a new powershell.exe reports, by -Command and by
            -File: a policy can treat the two differently. #>
        param([string] $ModeScript)

        $commandRun = Start-ConstrainedChild -TimeoutSeconds 60 -Arguments @(
            '-NoProfile', '-NonInteractive', '-Command', '$ExecutionContext.SessionState.LanguageMode')
        $fileRun = Start-ConstrainedChild -TimeoutSeconds 60 -Arguments @(
            '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', "`"$ModeScript`"")
        return [ordered]@{
            Command = ([string] $commandRun.Output).Trim()
            File    = ([string] $fileRun.Output).Trim()
        }
    }

    $suffix = [guid]::NewGuid().ToString('N').Substring(0, 8)
    $script:ClmRoot = Join-Path $env:TEMP "alcove-clm-$suffix"
    $script:ClmBin = Join-Path $script:ClmRoot 'bin'
    foreach ($directory in @($script:ClmRoot, $script:ClmBin)) {
        New-Item -ItemType Directory -Path $directory -Force | Out-Null
    }

    # An engine that records the argument vector it is handed and answers
    # every call.
    Set-Content -LiteralPath (Join-Path $script:ClmBin 'docker.cmd') -Encoding Ascii -Value @(
        '@echo off',
        'echo %* >> "%ALCOVE_STUB_DIR%\calls.log"',
        'exit /b 0')

    $script:ModeScript = Join-Path $script:ClmRoot 'language-mode.ps1'
    Set-Content -LiteralPath $script:ModeScript -Value '$ExecutionContext.SessionState.LanguageMode' -Encoding Ascii
    $before = Get-LanguageModeOfChild -ModeScript $script:ModeScript

    # The policy last, once nothing this session still has to load is left.
    $script:LockdownName = '__PSLockdownPolicy'
    $script:LockdownBefore = [Environment]::GetEnvironmentVariable($script:LockdownName, 'Machine')
    $script:LockdownSet = $false
    $script:ChildModes = [ordered]@{ Command = 'not_measured'; File = 'not_measured' }
    try {
        [Environment]::SetEnvironmentVariable($script:LockdownName, '4', 'Machine')
        $script:LockdownSet = $true
        $script:ChildModes = Get-LanguageModeOfChild -ModeScript $script:ModeScript
        $global:AlcoveRigPremises.clm = [ordered]@{
            state      = 'policy_set'
            route      = 'machine_PSLockdownPolicy_4'
            before_cmd = $before.Command
            child_cmd  = $script:ChildModes.Command
            child_file = $script:ChildModes.File
            harness    = [string] $ExecutionContext.SessionState.LanguageMode
        }
    } catch {
        $global:AlcoveRigPremises.clm = [ordered]@{
            state = 'failed'
            route = 'machine_PSLockdownPolicy_4'
            error = $_.Exception.Message
        }
    }
}

AfterAll {
    if ($script:LockdownSet) {
        [Environment]::SetEnvironmentVariable($script:LockdownName, $script:LockdownBefore, 'Machine')
    }
    Remove-Item -LiteralPath $script:ClmRoot -Recurse -Force -ErrorAction SilentlyContinue
}

Describe 'Constrained language mode, imposed by policy' {
    It 'is in effect in a new PowerShell, while this session keeps FullLanguage' {
        $shape = ($global:AlcoveRigPremises.clm.Keys | ForEach-Object {
                "$_=$($global:AlcoveRigPremises.clm[$_])" }) -join ' '
        $script:LockdownSet | Should -BeTrue -Because $shape
        $script:ChildModes.Command | Should -Be 'ConstrainedLanguage' -Because $shape
        $script:ChildModes.File | Should -Be 'ConstrainedLanguage' -Because $shape
        [string] $ExecutionContext.SessionState.LanguageMode | Should -Be 'FullLanguage' -Because $shape
    }
}

Describe 'The setup script in constrained language mode' {
    It 'refuses before it reaches the engine, and points at the Command Prompt script' {
        $run = Invoke-ConstrainedRun -Script $script:SetupScript `
            -StubDir (Join-Path $script:ClmRoot 'setup-stub') -TimeoutSeconds 60
        $shape = Get-RunShape -Run $run
        $output = [string] $run.Output

        $run.TimedOut | Should -BeFalse -Because $shape
        $output | Should -BeLike '*PowerShell is running in ConstrainedLanguage mode.*' -Because $shape
        $output | Should -BeLike '*Use the Command Prompt version instead*' -Because $shape
        $run.Exit | Should -Be 1 -Because $shape
        ([string] $run.Calls).Trim() | Should -BeNullOrEmpty -Because $shape
    }
}
