# Runs a command in a console window of its own and stops it as a person at
# that window does. scripts/packaged-console-smoke.mjs,
# scripts/packaged-console-lines-smoke.mjs and smoke.mjs start it:
#
#   run-in-window.ps1 [-Output <file> -Errors <file>] <command> [<argument>...]
#
# With no files named, the command writes in the window. It reads one line from
# standard input: "ctrl-c" presses Ctrl+C in the window, "enter" presses Enter
# there each second, "yes" types y and presses Enter there each second,
# "close-window" closes it, naming on standard error the window it closed, and
# "wait" does nothing. It then exits with the command's own exit code, or ends
# the command and exits 124 when it is still running 20 seconds later. A standard
# input that ends instead ends the command.

[CmdletBinding(PositionalBinding = $false)]
param(
    [string] $Output,
    [string] $Errors,
    [Parameter(Mandatory, Position = 0, ValueFromRemainingArguments)] [string[]] $Command
)

$ErrorActionPreference = 'Stop'

Add-Type -Namespace Smoke -Name Window -MemberDefinition @'
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool SetConsoleCtrlHandler(IntPtr handler, bool add);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool GenerateConsoleCtrlEvent(uint ctrlEvent, uint group);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool AttachConsole(uint processId);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool FreeConsole();
[DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();
[DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] public static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool WriteConsoleInputW(IntPtr input, KeyEvent[] events, uint count, out uint written);
[StructLayout(LayoutKind.Explicit, Size = 20)] public struct KeyEvent {
    [FieldOffset(0)] public ushort EventType;
    [FieldOffset(4)] public int KeyDown;
    [FieldOffset(8)] public ushort RepeatCount;
    [FieldOffset(10)] public ushort VirtualKey;
    [FieldOffset(12)] public ushort ScanCode;
    [FieldOffset(14)] public ushort Character;
    [FieldOffset(16)] public uint ControlKeys;
}
public static bool TypeKeys(string text) {
    // Read and write access, shared, to the console attached to.
    IntPtr input = CreateFileW("CONIN$", 0xC0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
    if (input == new IntPtr(-1)) return false;
    KeyEvent[] events = new KeyEvent[2 * text.Length];
    for (int at = 0; at < text.Length; at++) {
        // A letter's virtual key is its capital, and Enter's is a carriage return.
        KeyEvent key = new KeyEvent { EventType = 1, KeyDown = 1, RepeatCount = 1, VirtualKey = char.ToUpperInvariant(text[at]), ScanCode = (ushort)(text[at] == '\r' ? 0x1C : 0), Character = text[at] };
        events[2 * at] = key;
        key.KeyDown = 0;
        events[2 * at + 1] = key;
    }
    uint written;
    return WriteConsoleInputW(input, events, (uint)events.Length, out written);
}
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
$start = @{ FilePath = $Command[0]; PassThru = $true }
if ($Output) { $start.RedirectStandardOutput = $Output }
if ($Errors) { $start.RedirectStandardError = $Errors }
if ($Command.Count -gt 1) { $start.ArgumentList = $Command[1..($Command.Count - 1)] }
$process = Start-Process @start
# Read now, or the exit code is not kept.
$null = $process.Handle

try {
    $how = [Console]::In.ReadLine()
    if ($how -eq 'wait') {
        if ($process.WaitForExit(20000)) { exit $process.ExitCode }
    }
    elseif ($how) {
        $null = [Smoke.Window]::FreeConsole()
        Assert-Done ([Smoke.Window]::AttachConsole($process.Id)) 'Attaching to the console window'
        if ($how -eq 'ctrl-c') {
            # Attaching clears this process's own handling of Ctrl+C.
            Assert-Done ([Smoke.Window]::SetConsoleCtrlHandler([IntPtr]::Zero, $true)) 'Ignoring Ctrl+C here'
            Assert-Done ([Smoke.Window]::GenerateConsoleCtrlEvent(0, 0)) 'Pressing Ctrl+C'
        }
        elseif ($how -in 'enter', 'yes') {
            $keys = if ($how -eq 'yes') { "y`r" } else { "`r" }
            for ($press = 0; $press -lt 20; $press++) {
                Assert-Done ([Smoke.Window]::TypeKeys($keys)) "Typing the answer '$how'"
                if ($process.WaitForExit(1000)) { exit $process.ExitCode }
            }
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
