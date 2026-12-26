<#
.SYNOPSIS
    Pester suite running cmd_Setup-AlcoveFileDrop.cmd against docker and
    podman stand-ins, for the engine it chooses, what it asks and shows, the
    volumes it makes, and the commands it prints. Maintainer-facing.

.DESCRIPTION
    Each run is a new cmd process whose PATH holds one folder of stand-ins
    and a folder of copied where.exe and findstr.exe, and no system folder,
    where the runner's own docker is; a case whose PATH still reaches an
    engine it means to be absent throws, naming the file. The
    stand-ins are one compiled recorder copied to docker.exe, podman.exe, or
    both. It appends the name it runs as and its arguments to
    ALCOVE_STUB_LOG; exits 1 to every call when ALCOVE_STANDIN_STOPPED_<NAME>
    is 1; and otherwise answers as an engine that has the image and whose
    checks all pass. ALCOVE_STANDIN_IMAGE_ABSENT, ALCOVE_STANDIN_PULL_REFUSED
    and ALCOVE_STANDIN_PULL_MISMATCH take the image away and refuse its
    download; ALCOVE_STANDIN_VOLUMES, _DEVICE, _OPTIONS and _LIST_REFUSED say
    what volumes the PC has, inspected in UTF-8 as docker answers;
    ALCOVE_STANDIN_PROBE_REFUSED and _MOUNT_EXIT fail
    a check; ALCOVE_STANDIN_VERSION replaces the line that answers `version`.
    What the containers get in their environment goes to a second log, with the
    arguments of `volume create`, each in brackets.
    The volume names the real helper makes are cmd-credcheck.test.mjs's to
    check; the stand-in gives fixed ones. It is a program rather than a .cmd because the script calls its
    engine without "call", and cmd does not return from a batch file reached
    that way.

    The runs use a copy with a release's version and digest stamped in, as the
    release workflow stamps them, beside the helper it pipes into the image;
    the repository copy is run only to see it refuse.

    A run with an engine that answers goes through to the closing screen.
    It asserts the version checks asked, the engine every later call reached,
    and the engine the printed command lines name; a failure names the
    expected engine and the ones received. A run where none answers asserts
    the screen it ends on.

    Runs in the Resolution suite of ci-resolution-tests.ps1, the test job of
    .github/workflows/windows_resolution.yaml.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'ConsoleCodePage.ps1')
    $script:CmdScript = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\windows-network-filedrop\cmd_Setup-AlcoveFileDrop.cmd')).Path
    $script:Root = Join-Path $env:TEMP ('alcove-cmd-engine-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType Directory -Path $script:Root | Out-Null

    # A copy stamped as the release stamps it, line for line and keeping the
    # CRLF endings cmd needs, beside the helper the script reads from its own
    # folder.
    $script:TestImageDigest = 'sha256:' + ('0123456789abcdef' * 4)
    $script:TestAlcoveVersion = '0.9.0-rc.1'
    $script:DockerHubImage = "docker.io/gumdi/alcove@$script:TestImageDigest"
    $script:GhcrImage = "ghcr.io/georgetown-mdi/alcove@$script:TestImageDigest"
    $stampFolder = Join-Path $script:Root 'stamped'
    New-Item -ItemType Directory -Path $stampFolder | Out-Null
    $script:StampedCmdScript = Join-Path $stampFolder 'cmd_Setup-AlcoveFileDrop.cmd'
    $stamped = [IO.File]::ReadAllText($script:CmdScript)
    foreach ($pair in @(
            @('set "ALCOVE_VERSION=@@ALCOVE_VERSION@@"', "set `"ALCOVE_VERSION=$script:TestAlcoveVersion`""),
            @('set "ALCOVE_IMAGE_DIGEST=@@ALCOVE_IMAGE_DIGEST@@"', "set `"ALCOVE_IMAGE_DIGEST=$script:TestImageDigest`""))) {
        $next = $stamped.Replace("$($pair[0])`r`n", "$($pair[1])`r`n")
        if ($next -eq $stamped) { throw "the script no longer carries the CRLF line $($pair[0])" }
        $stamped = $next
    }
    [IO.File]::WriteAllText($script:StampedCmdScript, $stamped)
    Copy-Item -LiteralPath (Join-Path (Split-Path -Parent $script:CmdScript) 'cmd_alcove-credcheck.sh') -Destination $stampFolder

    $recorderSource = @'
public static class AlcoveCmdEngineStandIn {
    public static int Main(string[] args) {
        string name = System.IO.Path.GetFileNameWithoutExtension(
            System.Reflection.Assembly.GetEntryAssembly().Location).ToLowerInvariant();
        string log = System.Environment.GetEnvironmentVariable("ALCOVE_STUB_LOG");
        if (!string.IsNullOrEmpty(log)) {
            System.IO.File.AppendAllText(log, name + " " + string.Join(" ", args) + System.Environment.NewLine);
        }
        if (System.Environment.GetEnvironmentVariable("ALCOVE_STANDIN_STOPPED_" + name.ToUpperInvariant()) == "1") {
            System.Console.Error.WriteLine(name + " stand-in: not answering");
            return 1;
        }
        if (args.Length > 0 && args[0] == "version") {
            string answer = Env("ALCOVE_STANDIN_VERSION");
            System.Console.WriteLine(answer == "" ? "linux 27.1.1" : answer);
            return 0;
        }
        if (args.Length > 1 && args[0] == "volume") {
            return Volume(args, name);
        }
        if (System.Array.IndexOf(args, "probe") >= 0) {
            string account = Env("SMB_SHARE") + ":" + Env("SMB_USER");
            Record(log, "probe //" + Env("SMB_SERVER") + "/" + Env("SMB_SHARE") + "/" + Env("SMB_PATH")
                + " " + Env("SMB_DOMAIN") + "\\" + Env("SMB_USER") + " " + Env("SMB_PASS"));
            if (Env("ALCOVE_STANDIN_PROBE_REFUSED") == account) {
                System.Console.WriteLine("stand-in: LOGON_FAILURE");
                return 78;
            }
            return 0;
        }
        if (System.Array.IndexOf(args, "mount") >= 0) {
            string exit = Env("ALCOVE_STANDIN_MOUNT_EXIT");
            if (Env("ALCOVE_STANDIN_MOUNT_SAYS") != "") System.Console.Error.WriteLine(Env("ALCOVE_STANDIN_MOUNT_SAYS"));
            return exit == "" ? 0 : int.Parse(exit);
        }
        if (args.Length > 1 && args[0] == "image" && args[1] == "inspect"
                && System.Environment.GetEnvironmentVariable("ALCOVE_STANDIN_IMAGE_ABSENT") == "1") {
            return 1;
        }
        if (args.Length > 0 && args[0] == "pull") {
            string reference = args[args.Length - 1];
            if (System.Environment.GetEnvironmentVariable("ALCOVE_STANDIN_PULL_MISMATCH") == "1") {
                System.Console.Error.WriteLine("error from registry: manifest digest did not match");
                return 1;
            }
            string refused = System.Environment.GetEnvironmentVariable("ALCOVE_STANDIN_PULL_REFUSED") ?? "";
            foreach (string prefix in refused.Split(new char[] { ',' }, System.StringSplitOptions.RemoveEmptyEntries)) {
                if (reference.StartsWith(prefix, System.StringComparison.Ordinal)) {
                    System.Console.Error.WriteLine("error from daemon: the proxy refused the connection");
                    return 1;
                }
            }
            return 0;
        }
        if (System.Array.IndexOf(args, "--entrypoint") >= 0) {
            System.Console.WriteLine("VERDICT=OK");
            System.Console.WriteLine("TOKEN=standin");
            System.Console.WriteLine("VOLUME_FROM1=alcove-one-00000001");
            System.Console.WriteLine("VOLUME_FROM2=alcove-two-00000002");
            System.Console.WriteLine("VOLUME_FROM_ALL=" + (Env("LOCATION2") == "" ? "alcove-one-00000001" : "alcove-both-00000003"));
            Record(log, "names " + Env("LOCATION1") + " " + Env("LOCATION2"));
        }
        return 0;
    }
    static string Env(string name) {
        return System.Environment.GetEnvironmentVariable(name) ?? "";
    }
    static void Record(string log, string line) {
        if (!string.IsNullOrEmpty(log)) {
            System.IO.File.AppendAllText(log + ".env", line + System.Environment.NewLine);
        }
    }
    static int Volume(string[] args, string name) {
        if (args[1] == "ls") {
            if (Env("ALCOVE_STANDIN_LIST_REFUSED") == "1") {
                System.Console.Error.WriteLine(name + " stand-in: the volume list is unreadable");
                return 1;
            }
            foreach (string held in Env("ALCOVE_STANDIN_VOLUMES").Split(',')) System.Console.WriteLine(held);
        }
        if (args[1] == "create") {
            Record(Env("ALCOVE_STUB_LOG"), "[" + string.Join("] [", args) + "]");
        }
        if (args[1] == "inspect") {
            bool options = string.Join(" ", args).Contains(".Options.o}");
            byte[] answer = new System.Text.UTF8Encoding(false).GetBytes(
                Env(options ? "ALCOVE_STANDIN_OPTIONS" : "ALCOVE_STANDIN_DEVICE") + System.Environment.NewLine);
            using (System.IO.Stream output = System.Console.OpenStandardOutput()) output.Write(answer, 0, answer.Length);
        }
        return 0;
    }
}
'@
    $script:Recorder = Join-Path $script:Root 'recorder.exe'
    Add-Type -TypeDefinition $recorderSource -OutputAssembly $script:Recorder -OutputType ConsoleApplication

    # The runner's own docker is in a system folder, so no system folder goes
    # on a run's PATH: these copies are the system programs the runs reach.
    $script:Tools = Join-Path $script:Root 'tools'
    New-Item -ItemType Directory -Path $script:Tools | Out-Null
    foreach ($tool in @('where.exe', 'findstr.exe')) {
        Copy-Item -LiteralPath (Join-Path $env:SystemRoot "System32\$tool") -Destination $script:Tools
    }

    function Assert-EngineAbsent {
        <#  Throw when an engine a case means to be absent is on its PATH. #>
        param([string[]] $Folders, [string[]] $Absent)
        $extensions = @($env:PATHEXT -split ';' | Where-Object { $_ })
        foreach ($engine in $Absent) {
            foreach ($folder in $Folders) {
                foreach ($extension in $extensions) {
                    $candidate = Join-Path $folder "$engine$extension"
                    if (Test-Path -LiteralPath $candidate) {
                        throw "the case means $engine to be absent, and its PATH reaches $candidate"
                    }
                }
            }
        }
    }

    function Set-ProcessVariable {
        param([Parameter(Mandatory = $true)][string] $Name, $Value)
        [Environment]::SetEnvironmentVariable($Name, $Value, 'Process')
    }

    function Invoke-CmdSetup {
        <#  Run the script with the named stand-ins installed and the named
            ones stopped, and return its exit code, its output, and the calls
            the stand-ins recorded. Lines ends with what the run wrote to
            standard error, where cmd reports a line it cannot parse, and
            Shape is that with the exit code and the calls, for a failure to
            print. Standard input is a file holding the
            password, the one prompt the arguments leave; at its end a prompt
            reads nothing, so a run that reaches another one ends.
            -Arguments and -Answers replace the arguments and the lines of
            standard input, one per prompt; a prompt past the last one gets the
            answer Enter gives. -SystemFolder puts System32 at the end of the
            PATH, for a run that asks Windows about a drive. -Environment sets any of the
            stand-ins' variables and ALCOVE_IMAGE_REGISTRY for the run, which
            every other run has unset. #>
        param(
            [string[]] $Installed = @(),
            [string[]] $Stopped = @(),
            [string] $Script = $script:StampedCmdScript,
            [string] $Arguments = '-Server fs-04.agency.gov -Share exchange -SubPath dropbox -Username alcoveci -Domain AGENCY',
            [string[]] $Answers = @('hunter2'),
            [hashtable] $Environment = @{},
            [switch] $SystemFolder,
            [int] $TimeoutSeconds = 120
        )

        $folder = Join-Path $script:Root ([guid]::NewGuid().ToString('N').Substring(0, 8))
        New-Item -ItemType Directory -Path $folder | Out-Null
        foreach ($engine in $Installed) {
            Copy-Item -LiteralPath $script:Recorder -Destination (Join-Path $folder "$engine.exe")
        }
        $log = Join-Path $folder 'calls.log'
        $inFile = Join-Path $folder 'input.txt'
        $outFile = Join-Path $folder 'stdout.txt'
        $errFile = Join-Path $folder 'stderr.txt'
        Set-Content -LiteralPath $inFile -Value $Answers -Encoding Ascii
        $pathFolders = @($folder, $script:Tools)
        Assert-EngineAbsent -Folders $pathFolders -Absent @(@('docker', 'podman') | Where-Object { $Installed -notcontains $_ })

        if ($SystemFolder) { $pathFolders += Join-Path $env:SystemRoot 'System32' }

        $optional = @('ALCOVE_STANDIN_IMAGE_ABSENT', 'ALCOVE_STANDIN_PULL_REFUSED',
            'ALCOVE_STANDIN_PULL_MISMATCH', 'ALCOVE_IMAGE_REGISTRY', 'ALCOVE_STANDIN_VOLUMES',
            'ALCOVE_STANDIN_DEVICE', 'ALCOVE_STANDIN_OPTIONS', 'ALCOVE_STANDIN_LIST_REFUSED',
            'ALCOVE_STANDIN_PROBE_REFUSED', 'ALCOVE_STANDIN_MOUNT_EXIT', 'ALCOVE_STANDIN_MOUNT_SAYS',
            'ALCOVE_STANDIN_VERSION')
        foreach ($name in $Environment.Keys) {
            if ($optional -notcontains $name) { throw "Invoke-CmdSetup does not set $name" }
        }
        $names = @('PATH', 'ALCOVE_STUB_LOG', 'ALCOVE_STANDIN_STOPPED_DOCKER', 'ALCOVE_STANDIN_STOPPED_PODMAN') + $optional
        $saved = @{}
        foreach ($name in $names) { $saved[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
        try {
            foreach ($name in $optional) { Set-ProcessVariable -Name $name -Value $Environment[$name] }
            Set-ProcessVariable -Name 'PATH' -Value ($pathFolders -join ';')
            Set-ProcessVariable -Name 'ALCOVE_STUB_LOG' -Value $log
            foreach ($engine in @('docker', 'podman')) {
                $value = $null
                if ($Stopped -contains $engine) { $value = '1' }
                Set-ProcessVariable -Name ('ALCOVE_STANDIN_STOPPED_' + $engine.ToUpperInvariant()) -Value $value
            }
            $process = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\cmd.exe') `
                -ArgumentList "/d /s /c `"`"$Script`" $Arguments`"" `
                -WorkingDirectory $folder -NoNewWindow -PassThru `
                -RedirectStandardInput $inFile -RedirectStandardOutput $outFile -RedirectStandardError $errFile
            # As Setup-AlcoveFileDrop.Tests.ps1's Start-PowerShellChild: the
            # handle is touched so that ExitCode is not null after the wait.
            try { $null = $process.Handle } catch { }
            $exited = $process.WaitForExit($TimeoutSeconds * 1000)
            if ($exited) { $process.WaitForExit() }
            else {
                $process.Kill()
                $process.WaitForExit(10000) | Out-Null
            }
        } finally {
            foreach ($name in $names) { Set-ProcessVariable -Name $name -Value $saved[$name] }
        }

        $exitCode = $null
        if ($exited) { $exitCode = $process.ExitCode }
        $output = Get-Content -LiteralPath $outFile -Raw
        if ($null -eq $output) { $output = '' }
        $said = "$(Get-Content -LiteralPath $errFile -Raw)"
        $lines = @(([string] $output).TrimEnd() -split '\r?\n' | ForEach-Object { $_.TrimEnd() })
        if ($said.Trim()) { $lines += @('', 'standard error:') + @($said.Trim() -split '\r?\n') }
        $calls = @()
        if (Test-Path -LiteralPath $log) { $calls = @(Get-Content -LiteralPath $log) }
        $given = @()
        if (Test-Path -LiteralPath "$log.env") { $given = @(Get-Content -LiteralPath "$log.env") }
        return [ordered]@{
            TimedOut = (-not $exited)
            Exit     = $exitCode
            Output   = [string] $output
            Lines    = ($lines -join "`n")
            Shape    = "exit=$exitCode timedout=$(-not $exited) stderr=$($said.Trim()) calls=$($calls -join ' | ')"
            Calls    = $calls
            Given    = $given
        }
    }

    function Get-PrintedCommand {
        <#  The lines of the printed command that starts with -Start, from the
            closing screen of a run. #>
        param([Parameter(Mandatory = $true)] $Run, [Parameter(Mandatory = $true)][string] $Start)

        $taking = $false
        foreach ($line in @($Run.Lines -split "`n")) {
            if ($line.StartsWith("  $Start")) { $taking = $true }
            if (-not $taking) { continue }
            $line
            if (-not $line.EndsWith(' ^')) { return }
        }
    }

    function Invoke-PastedCommand {
        <#  What docker receives when the lines are pasted into Command Prompt.
            cmd reads them from its standard input, which it parses as it does
            a line typed at the prompt and not as a batch file. #>
        param([Parameter(Mandatory = $true)][string[]] $Lines)

        $folder = Join-Path $script:Root ([guid]::NewGuid().ToString('N').Substring(0, 8))
        New-Item -ItemType Directory -Path $folder | Out-Null
        Copy-Item -LiteralPath $script:Recorder -Destination (Join-Path $folder 'docker.exe')
        $log = Join-Path $folder 'calls.log'
        $inFile = Join-Path $folder 'input.txt'
        Set-Content -LiteralPath $inFile -Value ($Lines + 'exit') -Encoding Ascii
        $saved = @{}
        foreach ($name in @('PATH', 'ALCOVE_STUB_LOG')) { $saved[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
        try {
            Set-ProcessVariable -Name 'PATH' -Value $folder
            Set-ProcessVariable -Name 'ALCOVE_STUB_LOG' -Value $log
            $process = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\cmd.exe') -ArgumentList '/d /q' `
                -WorkingDirectory $folder -NoNewWindow -PassThru -RedirectStandardInput $inFile `
                -RedirectStandardOutput (Join-Path $folder 'stdout.txt') -RedirectStandardError (Join-Path $folder 'stderr.txt')
            if (-not $process.WaitForExit(60000)) { $process.Kill() }
        } finally {
            foreach ($name in $saved.Keys) { Set-ProcessVariable -Name $name -Value $saved[$name] }
        }
        if (Test-Path -LiteralPath $log) { return @(Get-Content -LiteralPath $log) }
        throw "docker was not reached from the pasted lines: $(Get-Content -LiteralPath (Join-Path $folder 'stderr.txt') -Raw)"
    }

    function Get-CallEngine {
        <#  The engines a set of recorded calls reached, comma-joined in the
            order first reached. #>
        param([string[]] $Calls = @())
        $seen = New-Object System.Collections.ArrayList
        foreach ($call in $Calls) {
            $engine = ($call -split ' ', 2)[0]
            if (-not $seen.Contains($engine)) { [void] $seen.Add($engine) }
        }
        return ($seen -join ',')
    }

    function Test-VersionCall {
        param([string] $Call)
        return (($Call -split ' ', 3)[1] -eq 'version')
    }
}

AfterAll {
    Remove-Item -LiteralPath $script:Root -Recurse -Force -ErrorAction SilentlyContinue
}

Describe 'The Command Prompt setup script choosing its engine' {
    It 'runs every call through <Expected> when <Case>' -ForEach @(
        @{ Case = 'docker and podman both answer'; Installed = @('docker', 'podman'); Stopped = @(); Expected = 'docker'; Asked = 'docker'; Running = 'Docker engine 27.1.1 is running.' }
        @{ Case = 'docker answers and podman is not installed'; Installed = @('docker'); Stopped = @(); Expected = 'docker'; Asked = 'docker'; Running = 'Docker engine 27.1.1 is running.' }
        @{ Case = 'docker does not answer and podman does'; Installed = @('docker', 'podman'); Stopped = @('docker'); Expected = 'podman'; Asked = 'docker,podman'; Running = 'Podman is running.' }
        @{ Case = 'docker is not installed and podman answers'; Installed = @('podman'); Stopped = @(); Expected = 'podman'; Asked = 'podman'; Running = 'Podman is running.' }
    ) {
        $run = Invoke-CmdSetup -Installed $Installed -Stopped $Stopped
        $shape = $run.Shape
        $versionCalls = @($run.Calls | Where-Object { Test-VersionCall -Call $_ })
        $laterCalls = @($run.Calls | Where-Object { -not (Test-VersionCall -Call $_) })
        $printed = @([regex]::Matches($run.Output, '\b(docker|podman) (run|volume|pull|ps)\b') |
                ForEach-Object { $_.Groups[1].Value })

        $run.TimedOut | Should -BeFalse -Because $shape
        $run.Exit | Should -Be 0 -Because $shape
        $run.Output | Should -Match ([regex]::Escape("  OK    $Running")) -Because $shape
        $run.Output | Should -Match 'Ready to run an exchange' -Because $shape
        Get-CallEngine -Calls $versionCalls | Should -Be $Asked -Because "the version checks ask docker first and stop at the first that answers ($shape)"
        $laterCalls.Count | Should -BeGreaterThan 0 -Because $shape
        Get-CallEngine -Calls $laterCalls | Should -Be $Expected -Because "every call after the version checks should reach the engine chosen ($shape)"
        $printed.Count | Should -BeGreaterThan 0 -Because 'the closing screen prints command lines'
        Get-CallEngine -Calls $printed | Should -Be $Expected -Because 'the printed command lines should name the engine chosen'
    }

    It 'says neither is installed when neither is' {
        $run = Invoke-CmdSetup

        $run.Exit | Should -Be 1 -Because $run.Lines
        $run.Lines | Should -Match ([regex]::Escape(@(
                    '  FAIL  Neither docker nor podman is installed on this PC.',
                    '        Install Docker Desktop, start it, and run this again.') -join "`n"))
        $run.Calls.Count | Should -Be 0
    }

    It 'says how to start each when both are installed and neither answers, then shows what docker said' {
        $run = Invoke-CmdSetup -Installed @('docker', 'podman') -Stopped @('docker', 'podman')

        $run.Exit | Should -Be 1 -Because $run.Lines
        $run.Lines | Should -Match ([regex]::Escape(@(
                    '  FAIL  Docker is installed but is not answering.',
                    '        Start Docker Desktop, wait for the whale icon to stop animating,',
                    '        and run this script again.',
                    '        "Access is denied" below means your account is not in the local',
                    '        docker-users group, which an administrator has to add you to.',
                    '  FAIL  Podman is installed but is not answering.',
                    '        Start the Podman machine with "podman machine start", and run',
                    '        this script again.',
                    '',
                    'docker stand-in: not answering') -join "`n"))
        @($run.Calls | Where-Object { -not (Test-VersionCall -Call $_) }).Count | Should -Be 0 -Because ($run.Calls -join ' | ')
    }

    It 'shows what podman said when it is the only one installed and does not answer' {
        $run = Invoke-CmdSetup -Installed @('podman') -Stopped @('podman')

        $run.Exit | Should -Be 1 -Because $run.Lines
        $run.Lines | Should -Match ([regex]::Escape(@(
                    '  FAIL  Podman is installed but is not answering.',
                    '        Start the Podman machine with "podman machine start", and run',
                    '        this script again.',
                    '',
                    'podman stand-in: not answering') -join "`n"))
        $run.Lines | Should -Not -Match 'Docker is installed'
    }
}

Describe 'The Command Prompt setup script running its release''s image' {
    It 'refuses a copy no release stamped, before it asks the engine anything' {
        $run = Invoke-CmdSetup -Installed @('docker') -Script $script:CmdScript

        $run.Exit | Should -Be 1 -Because $run.Lines
        $run.Lines | Should -Match ([regex]::Escape(@(
                    '  FAIL  This copy of the setup script did not come from a release.',
                    '        It has no image digest, so it cannot tell',
                    '        which Alcove image the checks would run in,',
                    '        and it stops.',
                    '',
                    '        A release copy has the digest filled in. Download one from:',
                    '            https://github.com/georgetown-mdi/alcove/releases',
                    '        or ask whoever in your organisation distributes Alcove for the',
                    '        copy they approved.') -join "`n"))
        $run.Calls.Count | Should -Be 0 -Because ($run.Calls -join ' | ')
    }

    It 'refuses an ALCOVE_IMAGE_REGISTRY that names neither registry, before it asks the engine anything' {
        $run = Invoke-CmdSetup -Installed @('docker') -Environment @{ ALCOVE_IMAGE_REGISTRY = 'quay.io' }

        $run.Exit | Should -Be 1 -Because $run.Lines
        $run.Lines | Should -Match 'ALCOVE_IMAGE_REGISTRY is set to a value that is not a registry this'
        $run.Calls.Count | Should -Be 0 -Because ($run.Calls -join ' | ')
    }

    It 'names its release, and runs and prints the image by the digest stamped into it' {
        $run = Invoke-CmdSetup -Installed @('docker')
        $shape = $run.Shape
        $lines = @($run.Lines -split "`n")

        $run.Exit | Should -Be 0 -Because $shape
        $lines | Should -Contain "  OK    From the Alcove $script:TestAlcoveVersion release, which pins the image to" -Because $run.Lines
        $lines | Should -Contain "        $script:TestImageDigest" -Because $run.Lines
        $lines | Should -Contain "2. Start the Alcove $script:TestAlcoveVersion console:" -Because $run.Lines
        @($run.Calls | Where-Object { $_ -like 'docker image inspect *' }) | Should -Be "docker image inspect $script:DockerHubImage" -Because $shape
        @($run.Calls | Where-Object { $_ -like '* doctor probe' }) | Should -BeLike "* $script:DockerHubImage doctor probe" -Because $shape
        @($run.Calls | Where-Object { $_ -like '* doctor mount *' }) | Should -BeLike "* -v alcove-one-00000001:/rendezvous $script:DockerHubImage doctor mount /rendezvous" -Because $shape
        $run.Output | Should -Match ([regex]::Escape(
                "--env JOB_IMAGE_REGISTRY=docker.io --env JOB_IMAGE_DIGEST=$script:TestImageDigest ")) -Because $run.Lines
        $run.Output | Should -Match ([regex]::Escape("$script:DockerHubImage serve")) -Because $run.Lines
        $run.Output | Should -Not -MatchExactly '(gumdi|georgetown-mdi)/alcove:' -Because $run.Lines
        $run.Calls | Should -Not -Match ' pull ' -Because $shape
    }

    It 'downloads the image from ghcr.io when Docker Hub cannot send it, and runs that copy' {
        $run = Invoke-CmdSetup -Installed @('docker') -Answers @('y', 'hunter2') -Environment @{
            ALCOVE_STANDIN_IMAGE_ABSENT = '1'; ALCOVE_STANDIN_PULL_REFUSED = 'docker.io/' }
        $shape = $run.Shape

        $run.Exit | Should -Be 0 -Because $shape
        (@($run.Calls | Where-Object { $_ -like 'docker pull *' }) -join "`n") | Should -BeExactly (@(
                "docker pull --quiet $script:DockerHubImage",
                "docker pull --quiet $script:GhcrImage") -join "`n") -Because $shape
        $run.Lines | Should -Match 'the proxy refused the connection'
        $run.Lines | Should -Match ([regex]::Escape(
                '  WARN  Could not download from Docker Hub; downloading the same image from ghcr.io instead.'))
        @($run.Calls | Where-Object { $_ -like '* doctor probe' }) | Should -BeLike "* $script:GhcrImage doctor probe" -Because $shape
        $run.Output | Should -Match ([regex]::Escape(
                "--env JOB_IMAGE_REGISTRY=ghcr.io --env JOB_IMAGE_DIGEST=$script:TestImageDigest ")) -Because $run.Lines
        $run.Output | Should -Match ([regex]::Escape("$script:GhcrImage serve")) -Because $run.Lines
    }

    It 'stops when neither registry sends the image, saying both were tried' {
        $run = Invoke-CmdSetup -Installed @('docker') -Answers @('y', 'hunter2') -Environment @{
            ALCOVE_STANDIN_IMAGE_ABSENT = '1'; ALCOVE_STANDIN_PULL_REFUSED = 'docker.io/,ghcr.io/' }

        $run.Exit | Should -Be 1 -Because $run.Lines
        $run.Lines | Should -Match ([regex]::Escape(@(
                    '  FAIL  Could not fetch the Alcove image the checks run in.',
                    '        Both Docker Hub and ghcr.io were tried.') -join "`n"))
        @($run.Calls | Where-Object { $_ -like '* doctor *' }).Count | Should -Be 0 -Because ($run.Calls -join ' | ')
    }

    It 'tries only the registry ALCOVE_IMAGE_REGISTRY names' {
        $run = Invoke-CmdSetup -Installed @('docker') -Answers @('y') -Environment @{
            ALCOVE_IMAGE_REGISTRY = 'ghcr.io'; ALCOVE_STANDIN_IMAGE_ABSENT = '1'; ALCOVE_STANDIN_PULL_REFUSED = 'ghcr.io/' }
        $shape = $run.Shape

        $run.Exit | Should -Be 1 -Because $shape
        $run.Lines | Should -Match ([regex]::Escape(
                '        ALCOVE_IMAGE_REGISTRY is set to ghcr.io, so no other registry was tried.'))
        @($run.Calls | Where-Object { $_ -like 'docker pull *' }) | Should -Be "docker pull --quiet $script:GhcrImage" -Because $shape
        ($run.Calls -join "`n") | Should -Not -Match 'docker\.io/' -Because $shape
    }

    It 'stops on an image that does not match the digest, without trying the other registry' {
        $run = Invoke-CmdSetup -Installed @('docker') -Answers @('y', 'hunter2') -Environment @{
            ALCOVE_STANDIN_IMAGE_ABSENT = '1'; ALCOVE_STANDIN_PULL_MISMATCH = '1' }
        $shape = $run.Shape

        $run.Exit | Should -Be 1 -Because $shape
        $run.Lines | Should -Match 'manifest digest did not match'
        $run.Lines | Should -Match ([regex]::Escape(
                '  FAIL  Docker Hub sent an image that does not match the pinned digest.'))
        $run.Lines | Should -Not -Match 'downloading the same image from'
        @($run.Calls | Where-Object { $_ -like 'docker pull *' }).Count | Should -Be 1 -Because $shape
    }
}

Describe 'The Command Prompt setup script given a DOMAIN\user username' {
    # The kernel takes the volume's username option as it stands, so a
    # DOMAIN\user one fails the mount after the checks in part 3 passed.
    It 'creates the volume for the user alone, with <Domain> as its domain, when <Case>' -ForEach @(
        @{ Case = 'the domain prompt is left empty'; Arguments = '-Server fs-04.agency.gov -Share exchange -SubPath dropbox -Username AGENCY\alcoveci'; Answers = @('', 'hunter2'); Domain = 'AGENCY' }
        @{ Case = 'a domain is given as well'; Arguments = '-Server fs-04.agency.gov -Share exchange -SubPath dropbox -Username AGENCY\alcoveci -Domain OTHER'; Answers = @('hunter2'); Domain = 'OTHER' }
        @{ Case = 'both are typed in double quotes'; Arguments = '-Server fs-04.agency.gov -Share exchange -SubPath dropbox'; Answers = @('"AGENCY\alcoveci"', '"OTHER"', 'hunter2'); Domain = 'OTHER' }
    ) {
        $run = Invoke-CmdSetup -Installed @('docker') -Arguments $Arguments -Answers $Answers
        $shape = $run.Shape

        $run.Exit | Should -Be 0 -Because $shape
        $run.Lines | Should -Match ([regex]::Escape("Using domain '$Domain' and username 'alcoveci'."))
        @($run.Calls | Where-Object { $_ -like 'docker volume create *' }) |
            Should -BeLike "* --opt o=username=alcoveci,password=hunter2,domain=$Domain,uid=1000,gid=1000 alcove-one-00000001" -Because $shape
    }
}

Describe 'The Command Prompt setup script showing and asking' {
    It 'shows each engine command, with only the password hidden' {
        # Every character cmd parses.
        $password = 'Pa!ss&w%rd^1'
        $run = Invoke-CmdSetup -Installed @('docker') -Answers @($password)
        $lines = @($run.Lines -split "`n")
        $create = 'volume create --driver local --opt type=cifs --opt "device=//fs-04.agency.gov/exchange/dropbox"'

        $run.Exit | Should -Be 0 -Because $run.Lines
        $lines | Should -Contain "  > docker image inspect $script:DockerHubImage" -Because $run.Lines
        $lines | Should -Contain '  > docker volume ls --quiet' -Because $run.Lines
        $lines | Should -Contain ("  > docker $create --opt `"o=username=alcoveci,password=<password removed>," +
            'domain=AGENCY,uid=1000,gid=1000" "alcove-one-00000001"') -Because $run.Lines
        $run.Output.Contains($password) | Should -BeFalse -Because $run.Lines
        @($run.Calls | Where-Object { $_ -like '*volume create*' }) | Should -BeExactly (
            'docker volume create --driver local --opt type=cifs --opt device=//fs-04.agency.gov/exchange/dropbox ' +
            "--opt o=username=alcoveci,password=$password,domain=AGENCY,uid=1000,gid=1000 alcove-one-00000001")
        @($lines | Where-Object { $_ -like '  > docker *' }).Count | Should -Be $run.Calls.Count -Because $run.Lines
    }

    It 'leaves a name equal to the password as it is' {
        $run = Invoke-CmdSetup -Installed @('docker') -Arguments '-Server fs-04.agency.gov -Share exchange -Username exchange -Domain AGENCY' -Answers @('exchange')

        $run.Lines | Should -Match ([regex]::Escape(
                '"device=//fs-04.agency.gov/exchange" --opt "o=username=exchange,password=<password removed>,domain=AGENCY,uid=1000')) -Because $run.Lines
    }

    It 'asks before it downloads the image, and stops on a no with nothing downloaded' {
        $run = Invoke-CmdSetup -Installed @('docker') -Answers @('n') -Environment @{ ALCOVE_STANDIN_IMAGE_ABSENT = '1' }

        $run.Exit | Should -Be 1 -Because $run.Lines
        $run.Lines | Should -Match 'Download it now\? \[Y/n\]:'
        $run.Lines | Should -Match 'Nothing was downloaded, and nothing about your file drop was tested\.'
        ($run.Calls -join "`n") | Should -Not -Match ' (pull|run) '
    }

    It 'asks before it writes to the shared folder, and stops on a no with nothing written' {
        $run = Invoke-CmdSetup -Installed @('docker') -Answers @('hunter2', 'maybe', '"', 'n')

        $run.Exit | Should -Be 0 -Because $run.Lines
        $run.Lines | Should -Match 'Write test files to the shared folder\? \[Y/n\]:'
        $run.Lines | Should -Match 'Answer y or n\.'
        $run.Lines | Should -Match 'Nothing was written to the shared folder, and no volume was made\.'
        ($run.Calls -join "`n") | Should -Not -Match ' (doctor|volume) '
    }
}

Describe 'The Command Prompt setup script''s volume' {
    BeforeAll {
        $script:SameShare = 'local cifs //FS-04.agency.gov/exchange/dropbox'
        $script:OtherShare = 'local cifs //fs-02/exchange/clinic-b'
        function Get-VolumeChange {
            param($Run)
            return (@($Run.Calls | Where-Object { $_ -match ' volume (rm|create) ' } |
                        ForEach-Object { ($_ -split ' ')[2] + ' ' + ($_ -split ' ')[-1] }) -join ', ')
        }
    }

    It 'names the volume from the folder''s location' {
        $run = Invoke-CmdSetup -Installed @('docker')

        $run.Given | Should -Contain 'names //fs-04.agency.gov/exchange/dropbox ' -Because $run.Lines
        Get-VolumeChange -Run $run | Should -Be 'create alcove-one-00000001' -Because $run.Lines
    }

    It 'names the volume from <Location> when given <Case>' -ForEach @(
        @{ Case = 'a typed path with a space at each end'; Location = '//127.0.0.1/exchange/dropbox'; Arguments = ''; Answers = @(' \\127.0.0.1\exchange\dropbox ', '', 'hunter2') }
        @{ Case = 'a typed path to a folder whose name starts with a space'; Location = '//127.0.0.1/exchange/ dropbox'; Arguments = ''; Answers = @('\\127.0.0.1\exchange\ dropbox', '', 'hunter2') }
        @{ Case = 'a -SubPath with spaces and doubled slashes at its ends'; Location = '//127.0.0.1/exchange/dropbox'; Arguments = '-Server 127.0.0.1 -Share exchange -SubPath " //dropbox\\ "'; Answers = @('hunter2') }
        @{ Case = 'a -SubPath of spaces alone'; Location = '//127.0.0.1/exchange'; Arguments = '-Server 127.0.0.1 -Share exchange -SubPath "  "'; Answers = @('hunter2') }
    ) {
        $run = Invoke-CmdSetup -Installed @('docker') -Answers $Answers -Arguments "$Arguments -Username alcoveci -Domain AGENCY -SkipConfirm"

        $run.Exit | Should -Be 0 -Because $run.Lines
        $run.Given | Should -Contain "names $Location " -Because $run.Lines
        ($run.Calls -join "`n") | Should -Match ([regex]::Escape("--opt device=$Location --opt")) -Because $run.Lines
    }

    It 'stops at a typed path of spaces alone, naming it empty' {
        $run = Invoke-CmdSetup -Installed @('docker') -Arguments '' -Answers @('  ')

        $run.Exit | Should -Be 1 -Because $run.Lines
        $run.Lines | Should -Match ([regex]::Escape("  FAIL  Could not use that path.`n`n        Empty path.")) -Because $run.Lines
    }

    It 'handles <Case>' -ForEach @(
        @{ Case = 'an alcove-sync of the same share, kept on Enter'; Volumes = 'alcove-sync'; Same = $true; Extra = ''; Answers = @('hunter2', 'y', ''); Changes = ''; Used = 'alcove-sync'; Exit = 0; Prompt = '[y/N]' }
        @{ Case = 'an alcove-sync of the same share, replaced on a yes'; Volumes = 'alcove-sync'; Same = $true; Extra = ''; Answers = @('hunter2', 'y', 'y'); Changes = 'rm alcove-sync, create alcove-sync'; Used = 'alcove-sync'; Exit = 0; Prompt = '[y/N]' }
        @{ Case = 'an alcove-sync of another share, left alone'; Volumes = 'alcove-sync'; Same = $false; Extra = ''; Answers = @('hunter2'); Changes = 'create alcove-one-00000001'; Used = 'alcove-one-00000001'; Exit = 0; Prompt = '' }
        @{ Case = 'a volume of another share under -VolumeName, stopping on Enter'; Volumes = 'mine'; Same = $false; Extra = ' -VolumeName mine'; Answers = @('hunter2', 'y', ''); Changes = ''; Used = ''; Exit = 1; Prompt = '[y/N]' }
        @{ Case = 'the same share at another SMB version, replaced on Enter'; Volumes = 'mine'; Same = $true; Extra = ' -VolumeName mine -Dialect SMB3'; Answers = @('hunter2', 'y', ''); Changes = 'rm mine, create mine'; Used = 'mine'; Exit = 0; Prompt = '[Y/n]' }
    ) {
        $device = $script:OtherShare
        if ($Same) { $device = $script:SameShare }
        $run = Invoke-CmdSetup -Installed @('docker') -Answers $Answers `
            -Arguments "-Server fs-04.agency.gov -Share exchange -SubPath dropbox -Username alcoveci -Domain AGENCY$Extra" `
            -Environment @{ ALCOVE_STANDIN_VOLUMES = $Volumes; ALCOVE_STANDIN_DEVICE = $device
                ALCOVE_STANDIN_OPTIONS = 'username=alcoveci,password=an-older-one,vers=2.1,uid=1000,gid=1000' }

        $run.Exit | Should -Be $Exit -Because $run.Lines
        Get-VolumeChange -Run $run | Should -Be $Changes -Because $run.Lines
        $run.Output | Should -Not -Match 'an-older-one'
        if ($Prompt) { $run.Lines | Should -Match ([regex]::Escape("Replace the volume '$Volumes'? ${Prompt}:")) -Because $run.Lines }
        else { $run.Lines | Should -Not -Match 'Replace the volume' }
        if ($Used) { $run.Lines | Should -Match ([regex]::Escape("    -v `"${Used}:/rendezvous`" ^")) -Because $run.Lines }
        else { $run.Lines | Should -Match ([regex]::Escape('was made for the share //fs-02/exchange/clinic-b.')) }
    }

    It 'keeps <Held> on a second run over a folder with accented letters, and the window its code page' -ForEach @(
        @{ Held = 'alcove-sync'; Folder = "d$([char]0xE9)p$([char]0xF4)t" }
        # Letters code page 437 does not have.
        @{ Held = 'alcove-one-00000001'; Folder = "$([char]0x141)$([char]0xF3)d$([char]0x17A)" }
    ) {
        $ran = Invoke-InCodePage437 -Body {
            Invoke-CmdSetup -Installed @('docker') -Answers @('hunter2', 'y', '') `
                -Arguments "-Server fs-04.agency.gov -Share exchange -SubPath $Folder -Username alcoveci -Domain AGENCY" `
                -Environment @{ ALCOVE_STANDIN_VOLUMES = $Held; ALCOVE_STANDIN_DEVICE = "local cifs //fs-04.agency.gov/exchange/$Folder" }
        }
        $run = $ran.Result

        $run.Exit | Should -Be 0 -Because $run.Lines
        $run.Lines | Should -Match ([regex]::Escape("Using the volume '$Held' as it is.")) -Because $run.Lines
        $run.Lines | Should -Not -Match 'was made for the share' -Because $run.Lines
        Get-VolumeChange -Run $run | Should -Be '' -Because $run.Lines
        $ran.CodePages | Should -Be '437 437'
    }

    It 'gives the options as one argument when the domain is typed with a backslash after it' {
        $run = Invoke-CmdSetup -Installed @('docker') -Answers @('AGENCY\', 'hunter2') `
            -Arguments '-Server fs-04.agency.gov -Share exchange -SubPath dropbox -Username alcoveci -Dialect SMB3'

        $run.Exit | Should -Be 0 -Because $run.Lines
        $run.Given | Should -Contain ('[volume] [create] [--driver] [local] [--opt] [type=cifs] ' +
            '[--opt] [device=//fs-04.agency.gov/exchange/dropbox] ' +
            '[--opt] [o=username=alcoveci,password=hunter2,domain=AGENCY\,vers=3.1.1,uid=1000,gid=1000] ' +
            '[alcove-one-00000001]') -Because $run.Shape
    }

    It 'goes on past <Case>, running nothing from it' -ForEach @(
        @{ Case = 'an engine version that holds quotes and ampersands'; Extra = ''; Answers = @('hunter2'); Exit = 0
            Environment = @{ ALCOVE_STANDIN_VERSION = 'linux"&docker&" 27.1.1&docker' }
            Says = '  OK    Docker engine 27.1.1&docker is running.' }
        @{ Case = 'an alcove-sync whose share holds quotes and ampersands'; Extra = ''; Answers = @('hunter2'); Exit = 0
            Environment = @{ ALCOVE_STANDIN_VOLUMES = 'alcove-sync'; ALCOVE_STANDIN_DEVICE = 'local cifs //fs-02/exchange"&docker held&"b' }
            Says = "Creating volume 'alcove-one-00000001' for //fs-04.agency.gov/exchange/dropbox" }
        @{ Case = 'a volume under -VolumeName whose share holds quotes and ampersands'; Extra = ' -VolumeName mine'; Answers = @('hunter2', 'y', ''); Exit = 1
            Environment = @{ ALCOVE_STANDIN_VOLUMES = 'mine'; ALCOVE_STANDIN_DEVICE = 'local cifs //fs-02/exchange"&docker held&"b' }
            Says = "  WARN  The volume 'mine' was made for the share //fs-02/exchange&docker held&b." }
    ) {
        $run = Invoke-CmdSetup -Installed @('docker') -Answers $Answers -Environment $Environment `
            -Arguments "-Server fs-04.agency.gov -Share exchange -SubPath dropbox -Username alcoveci -Domain AGENCY$Extra"
        $lines = @($run.Lines -split "`n")

        $run.Exit | Should -Be $Exit -Because $run.Lines
        $lines | Should -Contain $Says -Because $run.Lines
        @($lines | Where-Object { $_ -like '  > docker *' }).Count | Should -Be $run.Calls.Count -Because $run.Shape
    }

    It 'makes and removes nothing when the volumes cannot be listed, showing the engine''s message first' {
        $run = Invoke-CmdSetup -Installed @('docker') -Environment @{ ALCOVE_STANDIN_LIST_REFUSED = '1' }

        $run.Exit | Should -Be 1 -Because $run.Lines
        Get-VolumeChange -Run $run | Should -Be ''
        $run.Lines | Should -Match ([regex]::Escape(@(
                    '  FAIL  The volumes on this PC could not be listed.',
                    '',
                    'docker stand-in: the volume list is unreadable',
                    '',
                    '        If the message above says Docker is not running:') -join "`n")) -Because $run.Lines
    }

    It 'leaves a volume that is not a network-share volume alone' {
        $run = Invoke-CmdSetup -Installed @('docker') -Environment @{
            ALCOVE_STANDIN_VOLUMES = 'alcove-one-00000001'; ALCOVE_STANDIN_DEVICE = 'local' }

        $run.Exit | Should -Be 1 -Because $run.Lines
        Get-VolumeChange -Run $run | Should -Be ''
        $run.Lines | Should -Match 'it is not a network-share volume'
    }

    It 'removes the volume it made when a check over it fails, and names the test file left' {
        $run = Invoke-CmdSetup -Installed @('docker') -Environment @{ ALCOVE_STANDIN_MOUNT_EXIT = '78' }

        $run.Exit | Should -Be 1 -Because $run.Lines
        Get-VolumeChange -Run $run | Should -Be 'create alcove-one-00000001, rm alcove-one-00000001' -Because $run.Lines
        $run.Lines | Should -Match ([regex]::Escape(
                "        //fs-04.agency.gov/exchange/dropbox. Delete it if you do not run this script again."))
    }

    It 'keeps a volume it was told to keep when a check over it fails' {
        $run = Invoke-CmdSetup -Installed @('docker') -Answers @('hunter2', 'y', 'n') -Environment @{
            ALCOVE_STANDIN_VOLUMES = 'alcove-sync'; ALCOVE_STANDIN_DEVICE = $script:SameShare; ALCOVE_STANDIN_MOUNT_EXIT = '125' }

        $run.Exit | Should -Be 1 -Because $run.Lines
        Get-VolumeChange -Run $run | Should -Be ''
        $run.Lines | Should -Match ([regex]::Escape("You kept the volume 'alcove-sync' as it was."))
    }

    It 'names the switch to a rootful machine when a rootless Podman machine cannot mount the volume' {
        $refused = 'Error: mounting volume alcove-one-00000001 for container 8ed2806b7c31: mount error(1): Operation not permitted'
        $run = Invoke-CmdSetup -Installed @('podman') -Environment @{
            ALCOVE_STANDIN_MOUNT_EXIT = '126'; ALCOVE_STANDIN_MOUNT_SAYS = $refused }

        $run.Exit | Should -Be 1 -Because $run.Lines
        $run.Lines | Should -Match ([regex]::Escape(@(
                    $refused,
                    '',
                    '  FAIL  The volume could not be mounted.',
                    '        A rootless Podman machine cannot mount a network share. Switch the',
                    '        machine to rootful, then run this script again:',
                    '',
                    '            podman machine stop',
                    '            podman machine set --rootful',
                    '            podman machine start') -join "`n")) -Because $run.Lines
        ($run.Calls -join "`n") | Should -Not -Match 'machine' -Because $run.Shape
    }
}

Describe 'The Command Prompt setup script given a pair of folders' {
    It 'takes one volume of the folder that holds both when they are on one share' {
        $run = Invoke-CmdSetup -Installed @('docker') -Answers @('hunter2') -Arguments (
            '-Server 127.0.0.1 -Share exchange -SubPath studies/from-partner -OutboundPath "\\127.0.0.1\exchange\studies\to-partner" ' +
            '-Username alcoveci -Domain AGENCY -SkipConfirm')

        $run.Exit | Should -Be 0 -Because $run.Lines
        $run.Given | Should -Contain 'names //127.0.0.1/exchange/studies/from-partner //127.0.0.1/exchange/studies/to-partner'
        @($run.Given | Where-Object { $_ -like 'probe *' }).Count | Should -Be 2
        @($run.Calls | Where-Object { $_ -like '*volume create*' }) | Should -BeLike '*--opt device=//127.0.0.1/exchange/studies --opt *alcove-both-00000003'
        ($run.Calls -join "`n") | Should -Match 'alcove-both-00000003:/rendezvous .* doctor mount /rendezvous/from-partner'
        ($run.Calls -join "`n") | Should -Match 'alcove-both-00000003:/rendezvous .* doctor mount /rendezvous/to-partner'
        (Get-PrintedCommand -Run $run -Start 'docker run --rm -p') -join "`n" | Should -BeExactly (@(
                '  docker run --rm -p 127.0.0.1:3000:3000 --env JOB_DATA_ROOT=/work ^',
                '    --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges ^',
                '    --env JOB_SFTP_CREDENTIAL_DIR=/tmp/alcove-sftp-credentials ^',
                "    -v `"$env:USERPROFILE\alcove\alcove-both-00000003\work:/work`" ^",
                "    -v `"$env:USERPROFILE\alcove\alcove-both-00000003\input:/input:ro`" ^",
                '    -v "alcove-both-00000003:/rendezvous" ^',
                '    --env "JOB_RENDEZVOUS_NAME=from-partner" ^',
                '    --env "JOB_RENDEZVOUS_DIR=/rendezvous/from-partner" ^',
                '    --env "JOB_RENDEZVOUS_OUTBOUND_NAME=to-partner" ^',
                '    --env "JOB_RENDEZVOUS_OUTBOUND_DIR=/rendezvous/to-partner" ^',
                "    --env JOB_IMAGE_REGISTRY=docker.io --env JOB_IMAGE_DIGEST=$script:TestImageDigest ^",
                "    $script:DockerHubImage serve") -join "`n") -Because $run.Lines
    }

    It 'gives each share a volume with the account that passed for it' {
        # Both shares are on one server, so the first account is tried for the
        # second share, which refuses it.
        $run = Invoke-CmdSetup -Installed @('docker') -Arguments (
            '-Server 127.0.0.1 -Share exchange -SubPath from-partner -OutboundPath "\\127.0.0.1\other\to-partner" -SkipConfirm') `
            -Answers @('first', 'ONE', 'pass-one', 'y', 'y', 'second', 'TWO', 'pass-two') `
            -Environment @{ ALCOVE_STANDIN_PROBE_REFUSED = 'other:first' }

        $run.Exit | Should -Be 0 -Because $run.Lines
        (@($run.Given | Where-Object { $_ -like 'probe *' }) -join "`n") | Should -BeExactly (@(
                'probe //127.0.0.1/exchange/from-partner ONE\first pass-one',
                'probe //127.0.0.1/other/to-partner ONE\first pass-one',
                'probe //127.0.0.1/other/to-partner TWO\second pass-two') -join "`n") -Because $run.Lines
        $created = @($run.Calls | Where-Object { $_ -like '*volume create*' })
        $created.Count | Should -Be 2 -Because $run.Lines
        $created[0] | Should -BeLike '*device=//127.0.0.1/exchange/from-partner --opt o=username=first,password=pass-one,domain=ONE,uid=1000,gid=1000 alcove-one-00000001'
        $created[1] | Should -BeLike '*device=//127.0.0.1/other/to-partner --opt o=username=second,password=pass-two,domain=TWO,uid=1000,gid=1000 alcove-two-00000002'
        ($run.Calls -join "`n") | Should -Match '-v alcove-one-00000001:/rendezvous \S+ doctor mount /rendezvous(\n|$)'
        ($run.Calls -join "`n") | Should -Match '-v alcove-two-00000002:/rendezvous-out \S+ doctor mount /rendezvous-out(\n|$)'
        (Get-PrintedCommand -Run $run -Start 'docker run --rm --network none') -join "`n" | Should -BeExactly (@(
                '  docker run --rm --network none ^',
                '    --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges ^',
                "    -v `"$env:USERPROFILE\alcove\alcove-both-00000003\work:/work`" ^",
                "    -v `"$env:USERPROFILE\alcove\alcove-both-00000003\input:/input:ro`" ^",
                '    -v "alcove-one-00000001:/rendezvous" ^',
                '    -v "alcove-two-00000002:/rendezvous-out" ^',
                "    $script:DockerHubImage ^",
                '    exchange --log-file=exchange.log /input/input.csv ./') -join "`n") -Because $run.Lines
    }

    It 'refuses <Case>' -ForEach @(
        @{ Case = 'one folder inside the other'; Outbound = '\\fs-04.agency.gov\EXCHANGE\dropbox\inner'; Says = 'one is inside the other' }
        @{ Case = 'the same folder twice'; Outbound = '\\fs-04.agency.gov\exchange\dropbox\'; Says = 'The two folders are the same' }
        @{ Case = 'two folders of one name'; Outbound = '\\fs-02\exchange\Dropbox'; Says = 'names of their own that differ' }
    ) {
        $run = Invoke-CmdSetup -Installed @('docker') -Arguments "-Server fs-04.agency.gov -Share exchange -SubPath dropbox -OutboundPath `"$Outbound`""

        $run.Exit | Should -Be 1 -Because $run.Lines
        $run.Lines | Should -Match $Says
        ($run.Calls -join "`n") | Should -Not -Match ' run '
    }
}

Describe 'The commands the Command Prompt setup script prints' {
    It 'reach docker as meant when pasted, also from a folder named <Folder>' -ForEach @(
        @{ Folder = 'dropbox' }
        @{ Folder = 'R&D 100% (new)^!' }
    ) {
        $run = Invoke-CmdSetup -Installed @('docker') -Arguments "-Server fs-04.agency.gov -Share exchange -SubPath `"$Folder`" -Username alcoveci -Domain AGENCY"
        $mounts = "-v $env:USERPROFILE\alcove\alcove-one-00000001\work:/work " +
            "-v $env:USERPROFILE\alcove\alcove-one-00000001\input:/input:ro -v alcove-one-00000001:/rendezvous"

        $run.Exit | Should -Be 0 -Because $run.Lines
        $run.Calls -join "`n" | Should -Match ([regex]::Escape("--opt device=//fs-04.agency.gov/exchange/$Folder --opt"))
        Invoke-PastedCommand -Lines (Get-PrintedCommand -Run $run -Start 'docker run --rm -p') | Should -BeExactly (
            "docker run --rm -p 127.0.0.1:3000:3000 --env JOB_DATA_ROOT=/work " +
            "--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges " +
            "--env JOB_SFTP_CREDENTIAL_DIR=/tmp/alcove-sftp-credentials $mounts --env JOB_RENDEZVOUS_NAME=$Folder " +
            "--env JOB_IMAGE_REGISTRY=docker.io --env JOB_IMAGE_DIGEST=$script:TestImageDigest $script:DockerHubImage serve")
        Invoke-PastedCommand -Lines (Get-PrintedCommand -Run $run -Start 'docker run --rm --network none') | Should -BeExactly (
            "docker run --rm --network none --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges " +
            "$mounts $script:DockerHubImage exchange --log-file=exchange.log /input/input.csv ./")
        $run.Lines | Should -Match 'Do not skip the invitation'
        $run.Output | Should -Not -Match '/sync|matches\.csv|lockless-rendezvous'
    }

    It 'come with one note that signed receipts are optional, what the signing key is, and where its folder goes' {
        $run = Invoke-CmdSetup -Installed @('docker')

        $run.Exit | Should -Be 0 -Because $run.Lines
        $run.Lines | Should -Match ([regex]::Escape(@(
                    '',
                    '        Signed receipts are optional: your signing key, a private key, signs a',
                    '        receipt of each exchange, so others can check later what you and your',
                    '        partner agreed. To keep the key in a folder of its own, mount that folder',
                    '        at /run/signing and set signing.identity_file in alcove.yaml to its path.',
                    '') -join "`n")) -Because $run.Lines
        @([regex]::Matches($run.Output, 'Signed receipts')).Count | Should -Be 1 -Because $run.Lines
    }

    It 'mount a certificate authority file only for the console' {
        $caFile = Join-Path $script:Root 'agency root.pem'
        Set-Content -LiteralPath $caFile -Value 'certificate' -Encoding Ascii
        $run = Invoke-CmdSetup -Installed @('docker') -Arguments "-Server fs-04.agency.gov -Share exchange -SubPath / -Username alcoveci -Domain AGENCY -CaFile `"$caFile`""
        $console = (Get-PrintedCommand -Run $run -Start 'docker run --rm -p') -join "`n"

        $run.Exit | Should -Be 0 -Because $run.Lines
        # Not the whole path: cmd may write a short folder name of it out in full.
        $console | Should -Match ([regex]::Escape(@(
                    '\agency root.pem:/etc/alcove/ca.pem:ro" ^',
                    '    --env NODE_EXTRA_CA_CERTS=/etc/alcove/ca.pem ^') -join "`n")) -Because $run.Lines
        (Get-PrintedCommand -Run $run -Start 'docker run --rm --network none') -join "`n" | Should -Not -Match 'ca\.pem'
    }

    It 'stops at a -CaFile that is not there, before it asks the engine anything' {
        $run = Invoke-CmdSetup -Installed @('docker') -Arguments '-CaFile C:\nowhere\ca.pem'

        $run.Exit | Should -Be 1 -Because $run.Lines
        $run.Lines | Should -Match ([regex]::Escape('  FAIL  There is no file at C:\nowhere\ca.pem.'))
        $run.Calls.Count | Should -Be 0
    }

    It 'mount a folder on this PC as it is, with no volume and no password' {
        $drop = Join-Path $script:Root 'on-this-pc'
        New-Item -ItemType Directory -Path $drop -Force | Out-Null
        $run = Invoke-CmdSetup -Installed @('docker', 'podman') -SystemFolder -Arguments "-DropPath `"$drop`"" -Answers @('')

        $run.Exit | Should -Be 0 -Because $run.Lines
        $run.Lines | Should -Match ([regex]::Escape("  OK    $drop is on this PC, so it needs no volume."))
        ($run.Calls -join "`n") | Should -Not -Match ' volume | doctor '
        $run.Given | Should -Contain "names $($drop.Replace('\', '/')) "
        (Get-PrintedCommand -Run $run -Start 'docker run --rm --network none') | Should -Contain "    -v `"${drop}:/rendezvous`" ^"
        $run.Lines | Should -Not -Match 'Password:'
    }

    It 'mount the root of a drive on this PC with its backslash' {
        $run = Invoke-CmdSetup -Installed @('docker', 'podman') -SystemFolder -Arguments "-DropPath $env:SystemDrive\" -Answers @('')

        $run.Exit | Should -Be 0 -Because $run.Lines
        $run.Given | Should -Contain "names $env:SystemDrive " -Because $run.Lines
        (Get-PrintedCommand -Run $run -Start 'docker run --rm --network none') | Should -Contain "    -v `"$env:SystemDrive\:/rendezvous`" ^" -Because $run.Lines
    }
}
