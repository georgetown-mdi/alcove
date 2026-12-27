<#
.SYNOPSIS
    Pester suite registering the Task Scheduler lines the web app's
    recurring hand-offs show, each pasted into the shell the panel names, and
    running each task it registers. Maintainer-facing.

.DESCRIPTION
    The lines are read from schedule-lines.txt, each with the shell it is
    pasted into, the trigger it means to register, and the arguments it means
    docker to receive. The web unit test
    apps/web/test/unit/recurring/scheduledRunCommand.test.ts writes that file
    from the line generator and compares it on every run; rewrite it with
    `npx vitest run -u` on that test.

    Each line is used as an operator uses it: the folder placeholder replaced
    with a folder whose name holds a space and a single quote, then run by a
    new cmd or Windows PowerShell process as typed at its prompt. Each line
    runs once under the en-US culture and once under en-GB, set with
    Set-Culture before that process starts, so schtasks and PowerShell read
    dates the way a British machine does.

    The task each line registers is read back with Get-ScheduledTask and
    Get-ScheduledTaskInfo and started. docker and alcove, which the native
    Windows install's line runs, are stand-ins compiled into a folder put first
    on the machine's PATH for the suite: a task's PATH holds the machine's
    folders before the user's, and the runner's own docker is in System32. A
    stand-in writes the arguments it received to a file in the folder the task
    runs in. That folder holds a copy of each, which there writes another file
    instead, and a task that ran the copy fails. A task that runs neither
    within 60 s fails with the task's stored action, the processes it left
    running, and the folder's files.

    So that this check can fail, one line of each program is run without the
    variable that keeps cmd from the task's folder, and must run the copy. The
    schtasks lines of docs/CLI.md and site/guides/cli-schedule.md are run the
    same way as the generated lines.

    One line is pasted once more, under en-US, with a folder whose name holds
    a $ and a backtick, escaped as the PowerShell sentence of
    PASTED_TEXT_ESCAPING_NOTE (apps/web/src/recurring/scheduledRunCommand.ts)
    says. The folder the task changes to and the mount docker receives must
    each be that folder as named; a failure names both paths.

    It then checks the two schtasks behaviors that are why the generator
    writes no schtasks line (windows-network-filedrop.md gives them). Under
    the Eastern time zone, which has daylight saving, it registers a daily and
    an every-few-days line, moves the machine to the Central time zone (the
    one-hour shift of a daylight saving change), and asserts that each task's
    next run is the same UTC instant before and after; both readings and the
    start boundaries are reported as a notice.

    Last, each line is run once more in a new PowerShell an application-control
    policy has put in ConstrainedLanguage (the machine-wide
    __PSLockdownPolicy=4, set in that block's BeforeAll and cleared in its
    AfterAll, as ConstrainedLanguage.Tests.ps1 does), under en-US. The task
    it registers is asserted: its trigger class, its interval, and for the
    weekly line its weekday as the DaysOfWeek bitmask. Each outcome is also
    reported through $global:AlcoveMeasurements, which ci-resolution-tests.ps1
    turns into ::notice annotations, and that script fails the job as a
    harness error when the session under test is not in ConstrainedLanguage.

    Every task the suite creates is stopped and deleted, and the culture and
    time zone restored, test by test. The suite runs alone (the schedule job
    of .github/workflows/windows_resolution.yaml), because the culture, time
    zone and policy it sets reach every process started while they are set.
    Run it through ci-resolution-tests.ps1 -Suite ScheduleLines.
#>

BeforeDiscovery {
    $entries = New-Object System.Collections.ArrayList
    $current = $null
    foreach ($text in Get-Content -LiteralPath (Join-Path $PSScriptRoot 'schedule-lines.txt')) {
        if ($text.StartsWith('shell: ')) {
            $current = @{ Shell = $text.Substring(7); Trigger = $null; Line = $null; Arguments = New-Object System.Collections.ArrayList }
            [void] $entries.Add($current)
        } elseif ($null -eq $current) {
            if ($text.Trim().Length -ne 0) { throw "schedule-lines.txt starts with a line that is not a shell: $text" }
        } elseif ($text.StartsWith('trigger: ')) {
            $current.Trigger = $text.Substring(9)
        } elseif ($text -match '^  \[(.*)\]$') {
            [void] $current.Arguments.Add($Matches[1])
        } elseif ($text.Trim().Length -ne 0) {
            if ($null -ne $current.Line) { throw "schedule-lines.txt holds two lines for one entry: $text" }
            $current.Line = $text
        }
    }
    $zoneLines = @(
        @($entries | Where-Object { $_.Trigger -match '^interval=1 ' })[-1],
        @($entries | Where-Object { $_.Trigger -notmatch '^interval=(1|7) ' })[0]
    ) | ForEach-Object { @{ Trigger = $_.Trigger; Line = $_.Line } }
    $zoneCases = @(@{ ZoneLines = @($zoneLines) })
    $escapedCases = @(@{ Shell = $entries[0].Shell; Line = $entries[0].Line; Arguments = @($entries[0].Arguments) })
    $programCases = foreach ($program in @('docker', 'alcove')) {
        $entry = @($entries | Where-Object { $_.Line -match ('"" && ' + $program + ' ') })[0]
        if ($null -eq $entry) { throw "schedule-lines.txt holds no line that runs $program" }
        @{ Program = $program; Shell = $entry.Shell; Line = $entry.Line }
    }
    $documentedCases = foreach ($page in @('docs\CLI.md', 'site\guides\cli-schedule.md')) {
        $text = @(Get-Content -LiteralPath (Join-Path $PSScriptRoot "..\..\$page") -Encoding UTF8 |
                Where-Object { $_ -match '^schtasks .* /TR "cmd /c .*cd /d ' })
        if ($text.Count -ne 1) { throw "$page holds $($text.Count) schtasks lines that change folder, not 1" }
        if ($text[0] -notmatch 'cd /d (\S+) && (\S+) (.*)"$') { throw "the schtasks line of $page is not one this suite reads: $($text[0])" }
        @{ Page = $page; Line = $text[0]; DocumentedFolder = $Matches[1]; Program = $Matches[2]; Arguments = @($Matches[3] -split ' ') }
    }
    $constrainedCases = for ($index = 0; $index -lt $entries.Count; $index++) {
        @{ Number = $index + 1; Shell = $entries[$index].Shell; Trigger = $entries[$index].Trigger; Line = $entries[$index].Line }
    }
    $cases = foreach ($culture in @('en-US', 'en-GB')) {
        foreach ($entry in $entries) {
            @{
                Culture   = $culture
                Shell     = $entry.Shell
                Trigger   = $entry.Trigger
                Line      = $entry.Line
                Arguments = @($entry.Arguments)
            }
        }
    }
}

BeforeAll {
    $script:TaskName = 'alcove exchange'
    $script:Placeholder = 'C:\path\to\your\exchange-folder'
    $script:CultureBefore = (Get-Culture).Name
    $script:ZoneBefore = (Get-TimeZone).Id

    $global:AlcoveRigPremises = [ordered]@{ schedule = [ordered]@{ state = 'not_reached'; culture_before = $script:CultureBefore; zone_before = $script:ZoneBefore } }
    $global:AlcoveMeasurements = [ordered]@{}

    # On the system drive rather than under the runner's profile, whose temp
    # path is an 8.3 short name.
    $script:Folder = Join-Path $env:SystemDrive ("alcove sched it's " + [guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType Directory -Path $script:Folder | Out-Null
    $script:Recorded = Join-Path $script:Folder 'program-argv.txt'
    $script:Programs = Join-Path $env:SystemDrive ('alcove programs ' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType Directory -Path $script:Programs | Out-Null
    # Written under another name and moved, so the file is whole once it
    # exists. Brackets keep an empty or space-edged argument visible.
    $recorderSource = @'
public static class AlcoveScheduledProgramRecorder {
    public static void Main(string[] args) {
        string[] lines = new string[args.Length];
        for (int i = 0; i < args.Length; i++) { lines[i] = "[" + args[i] + "]"; }
        string folder = System.Environment.CurrentDirectory;
        string own = System.AppDomain.CurrentDomain.BaseDirectory;
        if (string.Equals(own.TrimEnd('\\'), folder.TrimEnd('\\'), System.StringComparison.OrdinalIgnoreCase)) {
            System.IO.File.WriteAllLines(System.IO.Path.Combine(folder, "folder-program-ran.txt"), lines);
            return;
        }
        string partial = System.IO.Path.Combine(folder, "program-argv.partial");
        System.IO.File.WriteAllLines(partial, lines);
        System.IO.File.Move(partial, System.IO.Path.Combine(folder, "program-argv.txt"));
    }
}
'@
    Add-Type -TypeDefinition $recorderSource -OutputAssembly (Join-Path $script:Programs 'docker.exe') -OutputType ConsoleApplication
    [IO.File]::Copy((Join-Path $script:Programs 'docker.exe'), (Join-Path $script:Programs 'alcove.exe'))

    function Copy-ProgramsInto {
        param([Parameter(Mandatory = $true)][string] $Folder)
        foreach ($name in @('docker.exe', 'alcove.exe')) {
            [IO.File]::Copy([IO.Path]::Combine($script:Programs, $name), [IO.Path]::Combine($Folder, $name))
        }
    }
    Copy-ProgramsInto -Folder $script:Folder

    function Get-MachinePath {
        <#  The machine's PATH as stored, with its %SystemRoot% unexpanded. #>
        $key = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\CurrentControlSet\Control\Session Manager\Environment')
        try {
            return [string] $key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        } finally {
            $key.Close()
        }
    }

    function Set-MachinePath {
        param([Parameter(Mandatory = $true)][string] $Value)
        $key = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\CurrentControlSet\Control\Session Manager\Environment', $true)
        try {
            $key.SetValue('Path', $Value, [Microsoft.Win32.RegistryValueKind]::ExpandString)
        } finally {
            $key.Close()
        }
        # Removing a variable that is not there changes nothing, and tells
        # running programs to read the environment again.
        [Environment]::SetEnvironmentVariable('ALCOVE_SCHEDULE_SUITE', $null, 'Machine')
    }

    $script:MachinePathBefore = Get-MachinePath
    if ($script:MachinePathBefore.Length -eq 0) { throw 'the machine has no PATH to add the stand-ins to' }
    Set-MachinePath -Value ($script:Programs + ';' + $script:MachinePathBefore)
    $global:AlcoveRigPremises.schedule['programs'] = $script:Programs
    $global:AlcoveRigPremises.schedule.state = 'built'
    $global:AlcoveRigPremises.schedule['folder'] = $script:Folder

    function Remove-TestTask {
        Unregister-ScheduledTask -TaskName $script:TaskName -Confirm:$false -ErrorAction SilentlyContinue
    }

    function Get-NextRunReading {
        <#  The task's next run as local time and as UTC, read after the
            cached time zone is dropped so that both follow the zone now in
            force. Returns null when the task has no next run. #>
        [TimeZoneInfo]::ClearCachedData()
        $next = (Get-ScheduledTaskInfo -TaskName $script:TaskName).NextRunTime
        if ($null -eq $next) { return $null }
        $invariant = [Globalization.CultureInfo]::InvariantCulture
        return [ordered]@{
            Local = $next.ToString('yyyy-MM-ddTHH:mm:ss', $invariant)
            Utc   = $next.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss', $invariant) + 'Z'
            Kind  = $next.Kind.ToString()
        }
    }

    function Invoke-PastedLine {
        <#  Run one line as typed at a prompt of $Shell, in a new process, so
            it reads the culture set before it started. Returns the exit code
            and both streams. #>
        param([Parameter(Mandatory = $true)][string] $Shell, [Parameter(Mandatory = $true)][string] $Line)

        $info = New-Object System.Diagnostics.ProcessStartInfo
        if ($Shell -eq 'Command Prompt') {
            $info.FileName = Join-Path $env:SystemRoot 'System32\cmd.exe'
            # With /s, cmd drops the outer quotes and reads the rest as typed.
            $info.Arguments = '/d /s /c "' + $Line + '"'
        } elseif ($Shell -eq 'PowerShell') {
            $info.FileName = Join-Path $PSHOME 'powershell.exe'
            $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($Line))
            $info.Arguments = "-NoProfile -NonInteractive -EncodedCommand $encoded"
        } else {
            throw "schedule-lines.txt names a shell this suite does not run: $Shell"
        }
        $info.UseShellExecute = $false
        $info.RedirectStandardOutput = $true
        $info.RedirectStandardError = $true
        $process = [System.Diagnostics.Process]::Start($info)
        $output = $process.StandardOutput.ReadToEndAsync()
        $errors = $process.StandardError.ReadToEndAsync()
        if (-not $process.WaitForExit(120000)) {
            $process.Kill()
            throw "the $Shell line did not finish within 120 s"
        }
        return [ordered]@{ Exit = $process.ExitCode; Output = (($output.Result + ' ' + $errors.Result) -replace '\s+', ' ').Trim() }
    }

    function Clear-ProgramFiles {
        param([Parameter(Mandatory = $true)][string] $Folder)
        foreach ($name in @('program-argv.txt', 'folder-program-ran.txt')) {
            [IO.File]::Delete([IO.Path]::Combine($Folder, $name))
        }
    }

    function Wait-ForProgram {
        <#  Which program the task ran in $Folder: 'PATH', the stand-in on the
            PATH, 'folder', the copy in $Folder, or 'none' within the time. #>
        param([Parameter(Mandatory = $true)][string] $Folder, [int] $TimeoutSeconds = 60)
        $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
        while ($true) {
            if ([IO.File]::Exists([IO.Path]::Combine($Folder, 'folder-program-ran.txt'))) { return 'folder' }
            if ([IO.File]::Exists([IO.Path]::Combine($Folder, 'program-argv.txt'))) { return 'PATH' }
            if ((Get-Date) -ge $deadline) { return 'none' }
            Start-Sleep -Milliseconds 500
        }
    }

    function Get-TaskRunDiagnostics {
        <#  One line stating what the task stored and what it left running:
            its actions, the cmd processes the Task Scheduler service started
            and their descendants, any docker, alcove or WerFault process, and
            the folder's files. #>
        param([string] $Folder = $script:Folder)
        $parts = New-Object System.Collections.ArrayList
        $task = Get-ScheduledTask -TaskName $script:TaskName -ErrorAction SilentlyContinue
        foreach ($action in @($task.Actions)) {
            [void] $parts.Add("action Execute=[$($action.Execute)] Arguments=[$($action.Arguments)] WorkingDirectory=[$($action.WorkingDirectory)]")
        }
        $processes = @(Get-CimInstance Win32_Process)
        $schedulePid = (Get-CimInstance Win32_Service -Filter "Name='Schedule'").ProcessId
        $shown = @{}
        $pending = New-Object System.Collections.Queue
        foreach ($process in $processes) {
            if ($process.ParentProcessId -eq $schedulePid -and $process.Name -eq 'cmd.exe') { $pending.Enqueue($process) }
            if (@('docker.exe', 'alcove.exe', 'WerFault.exe') -contains $process.Name) { $pending.Enqueue($process) }
        }
        while ($pending.Count -gt 0) {
            $process = $pending.Dequeue()
            if ($shown.ContainsKey($process.ProcessId)) { continue }
            $shown[$process.ProcessId] = $true
            [void] $parts.Add("process $($process.ProcessId) parent $($process.ParentProcessId) $($process.ExecutablePath): $($process.CommandLine)")
            foreach ($child in $processes) {
                if ($child.ParentProcessId -eq $process.ProcessId) { $pending.Enqueue($child) }
            }
        }
        if ($shown.Count -eq 0) { [void] $parts.Add('process none from the Task Scheduler service') }
        [void] $parts.Add("folder holds [$((@(Get-ChildItem -LiteralPath $Folder -Name)) -join ', ')]")
        return ($parts -join ' || ')
    }
}

AfterAll {
    Remove-TestTask
    Set-Culture -CultureInfo $script:CultureBefore
    Set-TimeZone -Id $script:ZoneBefore
    if ($script:MachinePathBefore) { Set-MachinePath -Value $script:MachinePathBefore }
    Remove-Item -LiteralPath $script:Folder, $script:Programs -Recurse -Force -ErrorAction SilentlyContinue
}

Describe 'The Task Scheduler lines, pasted and run' {
    It 'reads PowerShell lines from the generated file' {
        $shells = @(Get-Content -LiteralPath (Join-Path $PSScriptRoot 'schedule-lines.txt') |
                Where-Object { $_.StartsWith('shell: ') } | Sort-Object -Unique)
        $shells | Should -Be @('shell: PowerShell')
    }

    It 'under <Culture>, the <Shell> line registers <Trigger> and runs its program with its arguments' -ForEach $cases {
        $expected = @{}
        foreach ($pair in $Trigger -split ' ') {
            $name, $value = $pair -split '=', 2
            $expected[$name] = $value
        }
        $intended = @($Arguments | ForEach-Object { $_.Replace($script:Placeholder, $script:Folder) })

        Remove-TestTask
        Clear-ProgramFiles -Folder $script:Folder
        Set-Culture -CultureInfo $Culture
        try {
            $run = Invoke-PastedLine -Shell $Shell -Line $Line.Replace($script:Placeholder, $script:Folder)
            $task = Get-ScheduledTask -TaskName $script:TaskName -ErrorAction SilentlyContinue
            $task | Should -Not -BeNullOrEmpty -Because "the line registered no task (exit $($run.Exit): $($run.Output))"

            $trigger = @($task.Triggers)[0]
            $start = [string] $trigger.StartBoundary
            $start | Should -Match ('T' + $expected.time + ':00') -Because 'the task starts at the line''s time'
            if ($expected.start -ne '-') {
                $start | Should -Match ('^' + $expected.start + 'T') -Because 'the start date is the first window''s'
            }
            $next = (Get-ScheduledTaskInfo -TaskName $script:TaskName).NextRunTime
            $next | Should -Not -BeNullOrEmpty -Because "the task has no next run (start $start)"
            $next.ToString('HH:mm', [Globalization.CultureInfo]::InvariantCulture) | Should -Be $expected.time
            if ($expected.weekday -ne '-') {
                $trigger.CimClass.CimClassName | Should -Be 'MSFT_TaskWeeklyTrigger'
                $trigger.WeeksInterval | Should -Be 1
                $next.DayOfWeek.ToString() | Should -Be $expected.weekday
            } else {
                $trigger.CimClass.CimClassName | Should -Be 'MSFT_TaskDailyTrigger'
                $trigger.DaysInterval | Should -Be ([int] $expected.interval)
            }
            if ($expected.start -ne '-') {
                $first = [datetime]::ParseExact($expected.start, 'yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
                (($next.Date - $first).Days % [int] $expected.interval) | Should -Be 0 -Because "the next run, $next, is a whole number of intervals from the first window"
            }

            Start-ScheduledTask -TaskName $script:TaskName
            $ran = Wait-ForProgram -Folder $script:Folder
            $diagnostics = if ($ran -eq 'PATH') { '' } else { Get-TaskRunDiagnostics }
            $ran | Should -Be 'PATH' -Because "the task runs the program on the PATH, in the folder, within 60 s (last result $((Get-ScheduledTaskInfo -TaskName $script:TaskName).LastTaskResult)): $diagnostics"
            $received = @(Get-Content -LiteralPath $script:Recorded | ForEach-Object { $_.Substring(1, $_.Length - 2) })
            ($received -join ' | ') | Should -Be ($intended -join ' | ')
        } finally {
            # A task still running would otherwise outlive its deletion.
            Stop-ScheduledTask -TaskName $script:TaskName -ErrorAction SilentlyContinue
            Remove-TestTask
            Set-Culture -CultureInfo $script:CultureBefore
        }
    }
}

Describe 'Which program a task runs, with one of the same name in its folder' {
    It 'the <Program> line without NoDefaultCurrentDirectoryInExePath runs the folder''s' -ForEach $programCases {
        $unset = $Line.Replace('set NoDefaultCurrentDirectoryInExePath=1&& ', '')
        $unset | Should -Not -Be $Line -Because 'the line sets the variable'
        Remove-TestTask
        Clear-ProgramFiles -Folder $script:Folder
        try {
            $run = Invoke-PastedLine -Shell $Shell -Line $unset.Replace($script:Placeholder, $script:Folder)
            $task = Get-ScheduledTask -TaskName $script:TaskName -ErrorAction SilentlyContinue
            $task | Should -Not -BeNullOrEmpty -Because "the line registered no task (exit $($run.Exit): $($run.Output))"
            Start-ScheduledTask -TaskName $script:TaskName
            $ran = Wait-ForProgram -Folder $script:Folder
            $diagnostics = if ($ran -eq 'folder') { '' } else { Get-TaskRunDiagnostics }
            $ran | Should -Be 'folder' -Because "cmd looks in its own folder first (last result $((Get-ScheduledTaskInfo -TaskName $script:TaskName).LastTaskResult)): $diagnostics"
        } finally {
            Stop-ScheduledTask -TaskName $script:TaskName -ErrorAction SilentlyContinue
            Remove-TestTask
        }
    }

    It 'the schtasks line of <Page> runs <Program> from the PATH with its arguments' -ForEach $documentedCases {
        # No space or quote, as in the folder the page names.
        $folder = $env:SystemDrive + '\alcove-doc-' + [guid]::NewGuid().ToString('N').Substring(0, 8)
        [void] [IO.Directory]::CreateDirectory($folder)
        Remove-TestTask
        try {
            Copy-ProgramsInto -Folder $folder
            $run = Invoke-PastedLine -Shell 'Command Prompt' -Line $Line.Replace($DocumentedFolder, $folder)
            $task = Get-ScheduledTask -TaskName $script:TaskName -ErrorAction SilentlyContinue
            $task | Should -Not -BeNullOrEmpty -Because "schtasks registered no task (exit $($run.Exit): $($run.Output))"
            Start-ScheduledTask -TaskName $script:TaskName
            $ran = Wait-ForProgram -Folder $folder
            $diagnostics = if ($ran -eq 'PATH') { '' } else { Get-TaskRunDiagnostics -Folder $folder }
            $ran | Should -Be 'PATH' -Because "the task runs the program on the PATH, in the folder, within 60 s (last result $((Get-ScheduledTaskInfo -TaskName $script:TaskName).LastTaskResult)): $diagnostics"
            $received = @(Get-Content -LiteralPath ([IO.Path]::Combine($folder, 'program-argv.txt')) | ForEach-Object { $_.Substring(1, $_.Length - 2) })
            $intended = @($Arguments | ForEach-Object { $_.Replace($DocumentedFolder, $folder) })
            ($received -join ' | ') | Should -Be ($intended -join ' | ')
        } finally {
            Stop-ScheduledTask -TaskName $script:TaskName -ErrorAction SilentlyContinue
            Remove-TestTask
            Remove-Item -LiteralPath $folder -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

Describe 'A pasted folder escaped as the hand-off''s note says' {
    BeforeAll {
        # Unescaped, PowerShell would expand $HOME and read `t as a tab. Made
        # through .NET, so that no cmdlet's -Path reads the backtick as a
        # wildcard escape.
        $script:EscapedFolder = $env:SystemDrive + '\alcove $HOME `t ' + [guid]::NewGuid().ToString('N').Substring(0, 8)
        [void] [IO.Directory]::CreateDirectory($script:EscapedFolder)
        Copy-ProgramsInto -Folder $script:EscapedFolder
        $script:EscapedRecorded = [IO.Path]::Combine($script:EscapedFolder, 'program-argv.txt')
    }

    AfterAll {
        Remove-TestTask
        Remove-Item -LiteralPath $script:EscapedFolder -Recurse -Force -ErrorAction SilentlyContinue
    }

    It 'a folder holding a $ and a backtick, each given a backtick, reaches the task and docker intact' -ForEach $escapedCases {
        $folder = $script:EscapedFolder
        # The PowerShell sentence of PASTED_TEXT_ESCAPING_NOTE in
        # apps/web/src/recurring/scheduledRunCommand.ts: a ` before each $, `,
        # and typographic double quote.
        $escaped = $folder -replace '([$`\u201C\u201D\u201E])', '`$1'
        $intended = @($Arguments | ForEach-Object { $_.Replace($script:Placeholder, $folder) })

        Remove-TestTask
        Set-Culture -CultureInfo 'en-US'
        try {
            $run = Invoke-PastedLine -Shell $Shell -Line $Line.Replace($script:Placeholder, $escaped)
            $task = Get-ScheduledTask -TaskName $script:TaskName -ErrorAction SilentlyContinue
            $task | Should -Not -BeNullOrEmpty -Because "the line with the folder pasted as [$escaped] registered no task (exit $($run.Exit): $($run.Output))"

            $stored = [string] @($task.Actions)[0].Arguments
            $storedFolder = if ($stored -match '^/c set \w+=1&& cd /d "([^"]*)"') { $Matches[1] } else { "no cd /d folder in [$stored]" }
            $storedFolder | Should -Be $folder -Because "the folder pasted as [$escaped] is the folder the task changes to"

            Start-ScheduledTask -TaskName $script:TaskName
            $ran = Wait-ForProgram -Folder $folder
            $diagnostics = if ($ran -eq 'PATH') { '' } else { Get-TaskRunDiagnostics -Folder $folder }
            $ran | Should -Be 'PATH' -Because "the task runs the docker on the PATH, in [$folder], within 60 s (last result $((Get-ScheduledTaskInfo -TaskName $script:TaskName).LastTaskResult)): $diagnostics"
            $received = @(Get-Content -LiteralPath $script:EscapedRecorded | ForEach-Object { $_.Substring(1, $_.Length - 2) })
            ($received -join ' | ') | Should -Be ($intended -join ' | ') -Because "docker mounts the folder [$folder], pasted as [$escaped]"
        } finally {
            Stop-ScheduledTask -TaskName $script:TaskName -ErrorAction SilentlyContinue
            Remove-TestTask
            Set-Culture -CultureInfo $script:CultureBefore
        }
    }
}

Describe 'What schtasks does to a start date and a single quote' {
    It 'reads /SD 03/04/2026 as 3 April under en-GB' {
        Remove-TestTask
        Set-Culture -CultureInfo 'en-GB'
        try {
            $run = Invoke-PastedLine -Shell 'Command Prompt' -Line ('schtasks /Create /TN "' + $script:TaskName + '" /SC DAILY /MO 3 /SD 03/04/2026 /ST 14:30 /TR "cmd /c exit 0"')
            $task = Get-ScheduledTask -TaskName $script:TaskName -ErrorAction SilentlyContinue
            $task | Should -Not -BeNullOrEmpty -Because "schtasks registered no task (exit $($run.Exit): $($run.Output))"
            [string] @($task.Triggers)[0].StartBoundary | Should -Match '^2026-04-03T14:30:00'
        } finally {
            Remove-TestTask
            Set-Culture -CultureInfo $script:CultureBefore
        }
    }

    It 'stores a single quote in /TR as a double quote' {
        Remove-TestTask
        try {
            $run = Invoke-PastedLine -Shell 'Command Prompt' -Line ('schtasks /Create /TN "' + $script:TaskName + '" /SC DAILY /ST 14:30 /TR "cmd /c echo it''s"')
            $task = Get-ScheduledTask -TaskName $script:TaskName -ErrorAction SilentlyContinue
            $task | Should -Not -BeNullOrEmpty -Because "schtasks registered no task (exit $($run.Exit): $($run.Output))"
            @($task.Actions)[0].Arguments | Should -Be '/c echo it"s'
        } finally {
            Remove-TestTask
        }
    }
}

Describe 'The Task Scheduler lines, registered under a time zone with daylight saving' {
    It 'keep the UTC time they were registered for when the machine''s UTC offset changes' -ForEach $zoneCases {
        $zoneEast = 'Eastern Standard Time'
        $zoneWest = 'Central Standard Time'
        $measurement = [ordered]@{ zone_registered = $zoneEast; zone_moved_to = $zoneWest; zone_before = $script:ZoneBefore }
        try {
            foreach ($zoneLine in $ZoneLines) {
                $expected = @{}
                foreach ($pair in $zoneLine.Trigger -split ' ') {
                    $name, $value = $pair -split '=', 2
                    $expected[$name] = $value
                }
                $label = "interval_$($expected.interval)"
                Remove-TestTask
                Set-TimeZone -Id $zoneEast
                $run = Invoke-PastedLine -Shell 'PowerShell' -Line $zoneLine.Line.Replace($script:Placeholder, $script:Folder)
                $task = Get-ScheduledTask -TaskName $script:TaskName -ErrorAction SilentlyContinue
                $task | Should -Not -BeNullOrEmpty -Because "the interval $($expected.interval) line registered no task (exit $($run.Exit): $($run.Output))"
                $start = [string] @($task.Triggers)[0].StartBoundary
                $measurement["start_$label"] = $start
                # The boundary is written with the offset in force on the day of
                # registration, so a start date on the other side of a daylight
                # saving change reads at another hour: compare instants.
                $boundary = [DateTimeOffset]::Parse($start, [Globalization.CultureInfo]::InvariantCulture)
                $startDay = if ($expected.start -eq '-') { $boundary.ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture) } else { $expected.start }
                $wallTime = [datetime]::ParseExact("$startDay $($expected.time)", 'yyyy-MM-dd HH:mm', [Globalization.CultureInfo]::InvariantCulture)
                $intendedStart = [TimeZoneInfo]::ConvertTimeToUtc($wallTime, [TimeZoneInfo]::FindSystemTimeZoneById($zoneEast))
                $boundary.UtcDateTime | Should -Be $intendedStart -Because "the task starts at the line's time, $($expected.time) on $startDay under $zoneEast ($intendedStart UTC), not at $start"

                $before = Get-NextRunReading
                $before | Should -Not -BeNullOrEmpty -Because "the interval $($expected.interval) task has no next run under $zoneEast (start boundary $start)"
                $measurement["before_local_$label"] = $before.Local
                $measurement["before_utc_$label"] = $before.Utc
                $measurement["before_kind_$label"] = $before.Kind

                Set-TimeZone -Id $zoneWest
                # Read again for up to 30 s, in case the service takes a moment
                # to recompute after the zone change; the first reading's UTC
                # instant is what the task must keep.
                $waited = [Diagnostics.Stopwatch]::StartNew()
                $after = Get-NextRunReading
                while ($waited.Elapsed.TotalSeconds -lt 30 -and ($null -eq $after -or $after.Utc -ne $before.Utc)) {
                    Start-Sleep -Milliseconds 500
                    $after = Get-NextRunReading
                }
                $waitedText = [math]::Round($waited.Elapsed.TotalSeconds, 1).ToString([Globalization.CultureInfo]::InvariantCulture)
                $measurement["waited_seconds_$label"] = $waitedText
                $after | Should -Not -BeNullOrEmpty -Because "the interval $($expected.interval) task has no next run under $zoneWest (start boundary $start)"
                $measurement["after_local_$label"] = $after.Local
                $measurement["after_utc_$label"] = $after.Utc
                $after.Utc | Should -Be $before.Utc -Because "the interval $($expected.interval) task's next run was $($before.Local) local ($($before.Utc) UTC) under $zoneEast and $($after.Local) local ($($after.Utc) UTC) under $zoneWest after $waitedText s, start boundary $start"
                Remove-TestTask
            }
        } finally {
            $global:AlcoveMeasurements['schedule_zone'] = $measurement
            Remove-TestTask
            Set-TimeZone -Id $script:ZoneBefore
        }
    }
}

Describe 'The Task Scheduler lines, pasted into a PowerShell in ConstrainedLanguage' {
    BeforeAll {
        # The ScheduledTasks module is loaded here, before the policy, so this
        # session never has to load it under the policy.
        Import-Module ScheduledTasks

        function Start-ConstrainedPastedLine {
            <#  Run one line in a new powershell.exe and return its exit code
                and both streams, with standard input from a file so that a
                run reaching a prompt ends rather than waits. #>
            param([Parameter(Mandatory = $true)][string] $Line, [int] $TimeoutSeconds = 120)

            $outFile = [IO.Path]::GetTempFileName()
            $errFile = [IO.Path]::GetTempFileName()
            $inFile = [IO.Path]::GetTempFileName()
            try {
                $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($Line))
                $process = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') `
                    -ArgumentList @('-NoProfile', '-NonInteractive', '-EncodedCommand', $encoded) `
                    -NoNewWindow -PassThru -RedirectStandardInput $inFile `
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
                $stdout = [string] (Get-Content -LiteralPath $outFile -Raw)
                $stderr = [string] (Get-Content -LiteralPath $errFile -Raw)
                return [ordered]@{
                    TimedOut = (-not $exited)
                    Exit     = $exitCode
                    Output   = (($stdout + ' ' + $stderr) -replace '\s+', ' ').Trim()
                }
            } finally {
                Remove-Item -LiteralPath $outFile, $errFile, $inFile -Force -ErrorAction SilentlyContinue
            }
        }

        $global:AlcoveRigPremises.clm = [ordered]@{ state = 'not_reached' }
        $script:LockdownName = '__PSLockdownPolicy'
        $script:LockdownBefore = [Environment]::GetEnvironmentVariable($script:LockdownName, 'Machine')
        $script:LockdownSet = $false
        $script:ChildMode = 'not_measured'
        # The policy last, once nothing this session still has to load is left.
        try {
            [Environment]::SetEnvironmentVariable($script:LockdownName, '4', 'Machine')
            $script:LockdownSet = $true
            $probe = Start-ConstrainedPastedLine -Line '$ExecutionContext.SessionState.LanguageMode' -TimeoutSeconds 60
            $script:ChildMode = $probe.Output
            $global:AlcoveRigPremises.clm = [ordered]@{
                state         = 'policy_set'
                route         = 'machine_PSLockdownPolicy_4'
                child_encoded = $script:ChildMode
                harness       = [string] $ExecutionContext.SessionState.LanguageMode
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
        Remove-TestTask
        Set-Culture -CultureInfo $script:CultureBefore
    }

    It 'is in effect in a new PowerShell, while this session keeps FullLanguage' {
        $shape = ($global:AlcoveRigPremises.clm.Keys | ForEach-Object {
                "$_=$($global:AlcoveRigPremises.clm[$_])" }) -join ' '
        $script:LockdownSet | Should -BeTrue -Because $shape
        $script:ChildMode | Should -Be 'ConstrainedLanguage' -Because $shape
        [string] $ExecutionContext.SessionState.LanguageMode | Should -Be 'FullLanguage' -Because $shape
    }

    It 'line <Number> registers its trigger' -ForEach $constrainedCases {
        $expected = @{}
        foreach ($pair in $Trigger -split ' ') {
            $name, $value = $pair -split '=', 2
            $expected[$name] = $value
        }
        $weekly = $expected.weekday -ne '-'
        $intendedClass = if ($weekly) { 'MSFT_TaskWeeklyTrigger' } else { 'MSFT_TaskDailyTrigger' }
        $intendedInterval = if ($weekly) { 1 } else { [int] $expected.interval }
        # Task Scheduler's DaysOfWeek bitmask: Sunday 1, Monday 2, Tuesday 4, ...
        $intendedDays = if ($weekly) { 1 -shl [int] [DayOfWeek] $expected.weekday } else { $null }

        Remove-TestTask
        Set-Culture -CultureInfo 'en-US'
        try {
            $run = Start-ConstrainedPastedLine -Line $Line.Replace($script:Placeholder, $script:Folder)
            $task = Get-ScheduledTask -TaskName $script:TaskName -ErrorAction SilentlyContinue
            $measurement = [ordered]@{
                intended   = $Trigger
                registered = ($null -ne $task)
                exit       = $run.Exit
                timedout   = $run.TimedOut
            }
            $start = $null
            $class = $null
            $interval = $null
            $days = $null
            if ($task) {
                $registered = @($task.Triggers)[0]
                $start = [string] $registered.StartBoundary
                $class = [string] $registered.CimClass.CimClassName
                $interval = if ($class -eq 'MSFT_TaskWeeklyTrigger') { [int] $registered.WeeksInterval } else { [int] $registered.DaysInterval }
                if ($class -eq 'MSFT_TaskWeeklyTrigger') { $days = [int] $registered.DaysOfWeek }
                $measurement['as_intended'] = ($class -eq $intendedClass) -and ($interval -eq $intendedInterval) -and ($days -eq $intendedDays)
                $measurement['start'] = $start
                $measurement['trigger_class'] = $class
                $measurement['interval'] = $interval
                if ($null -ne $days) { $measurement['days_of_week'] = $days }
            }
            $measurement['output'] = $run.Output
            $global:AlcoveMeasurements["schedule_clm_line$Number"] = $measurement

            $task | Should -Not -BeNullOrEmpty -Because "the line registered no task (exit $($run.Exit), timed out $($run.TimedOut): $($run.Output))"
            $class | Should -Be $intendedClass
            $interval | Should -Be $intendedInterval -Because 'a weekly trigger repeats every week, and a daily one every interval'
            if ($weekly) {
                $days | Should -Be $intendedDays -Because "the DaysOfWeek bitmask for $($expected.weekday) is $intendedDays"
            }
            $start | Should -Match ('T' + $expected.time + ':00') -Because 'the task starts at the line''s time'
            if ($expected.start -ne '-') {
                $start | Should -Match ('^' + $expected.start + 'T') -Because 'the start date is the first window''s'
            }
        } finally {
            Remove-TestTask
            Set-Culture -CultureInfo $script:CultureBefore
        }
    }
}
