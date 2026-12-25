# Runs a command in a console window of its own and stops it as a person at
# that window does. scripts/packaged-console-smoke.mjs starts it:
#
#   run-in-window.ps1 -Output <file> -Errors <file> <command> [<argument>...]
#
# It reads one line from standard input: "ctrl-c" presses
# Ctrl+C in the window and "close-window" closes it, naming on standard error
# the window it closed. It then exits with the
# command's own exit code, or ends the command and exits 124 when it is still
# running 20 seconds later. A standard input that ends instead ends the command.

param(
    [Parameter(Mandatory)] [string] $Output,
    [Parameter(Mandatory)] [string] $Errors,
    [Parameter(Mandatory, ValueFromRemainingArguments)] [string[]] $Command
)

$ErrorActionPreference = 'Stop'

Add-Type -Namespace Smoke -Name Window -MemberDefinition @'
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool SetConsoleCtrlHandler(IntPtr handler, bool add);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool GenerateConsoleCtrlEvent(uint ctrlEvent, uint group);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool AttachConsole(uint processId);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool FreeConsole();
[DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();
[DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr window, uint which);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr window, System.Text.StringBuilder name, int size);
[DllImport("user32.dll", SetLastError = true)] public static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
'@

function Assert-Done([bool] $Done, [string] $What) {
    if (-not $Done) { throw "$What failed: Windows error $([Runtime.InteropServices.Marshal]::GetLastWin32Error())." }
}

function Get-WindowClass([IntPtr] $Window) {
    $name = [Text.StringBuilder]::new(256)
    $null = [Smoke.Window]::GetClassName($Window, $name, $name.Capacity)
    "$name"
}

# Opened now: attaching to another console can replace the standard handles.
$log = [Console]::Error

# A process started where Ctrl+C is ignored ignores it too.
$null = [Smoke.Window]::SetConsoleCtrlHandler([IntPtr]::Zero, $false)
$start = @{
    FilePath               = $Command[0]
    RedirectStandardOutput = $Output
    RedirectStandardError  = $Errors
    PassThru               = $true
}
if ($Command.Count -gt 1) { $start.ArgumentList = $Command[1..($Command.Count - 1)] }
$process = Start-Process @start
# Read now, or the exit code is not kept.
$null = $process.Handle

try {
    $how = [Console]::In.ReadLine()
    if ($how) {
        $null = [Smoke.Window]::FreeConsole()
        Assert-Done ([Smoke.Window]::AttachConsole($process.Id)) 'Attaching to the console window'
        if ($how -eq 'ctrl-c') {
            # Attaching clears this process's own handling of Ctrl+C.
            Assert-Done ([Smoke.Window]::SetConsoleCtrlHandler([IntPtr]::Zero, $true)) 'Ignoring Ctrl+C here'
            Assert-Done ([Smoke.Window]::GenerateConsoleCtrlEvent(0, 0)) 'Pressing Ctrl+C'
        }
        else {
            $console = [Smoke.Window]::GetConsoleWindow()
            $null = [Smoke.Window]::FreeConsole()
            # In Windows Terminal the console's own window is a hidden stand-in
            # that the terminal's window owns: 3 is GA_ROOTOWNER, which gives a
            # plain console window itself.
            $window = [Smoke.Window]::GetAncestor($console, 3)
            if ($window -eq [IntPtr]::Zero) { throw "The console has no window to close (handle $console)." }
            $log.WriteLine("closing the window $(Get-WindowClass $window) of the console window $(Get-WindowClass $console)")
            # 0x10 is WM_CLOSE, what the window's close button sends.
            Assert-Done ([Smoke.Window]::PostMessage($window, 0x10, [IntPtr]::Zero, [IntPtr]::Zero)) 'Closing the window'
        }
        if ($process.WaitForExit(20000)) { exit $process.ExitCode }
    }
}
finally {
    if (-not $process.HasExited) { $process.Kill() }
}
exit 124
