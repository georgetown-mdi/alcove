<#
.SYNOPSIS
    Runs a test's body with the console in code page 437, for the two setup
    script suites. Maintainer-facing; dot-source it from a suite's BeforeAll.

.DESCRIPTION
    A window on an en-US PC is in code page 437, and the console a CI step gets
    may be in UTF-8, where a script that misreads docker's UTF-8 passes. The
    code page belongs to the console, so a child started with -NoNewWindow has
    it too, and one it leaves changed is seen here.
#>

function Invoke-InCodePage437 {
    <#  Returns @{ Result; CodePages }: what -Body gave, and the console's input
        and output code pages after it, as "437 437" when they were put back. #>
    param([Parameter(Mandatory = $true)][scriptblock] $Body)

    Add-Type -Namespace AlcoveTest -Name ConsoleCodePage -MemberDefinition @'
[DllImport("kernel32.dll")] public static extern uint GetConsoleCP();
[DllImport("kernel32.dll")] public static extern uint GetConsoleOutputCP();
[DllImport("kernel32.dll")] public static extern bool SetConsoleCP(uint codePage);
'@
    $inputBefore = [AlcoveTest.ConsoleCodePage]::GetConsoleCP()
    $outputBefore = [Console]::OutputEncoding
    try {
        [Console]::OutputEncoding = [Text.Encoding]::GetEncoding(437)
        if (-not [AlcoveTest.ConsoleCodePage]::SetConsoleCP(437)) {
            throw 'the console did not take code page 437, so this test would establish nothing'
        }
        $result = & $Body
        $after = "$([AlcoveTest.ConsoleCodePage]::GetConsoleCP()) $([AlcoveTest.ConsoleCodePage]::GetConsoleOutputCP())"
        return @{ Result = $result; CodePages = $after }
    } finally {
        [Console]::OutputEncoding = $outputBefore
        [AlcoveTest.ConsoleCodePage]::SetConsoleCP($inputBefore) | Out-Null
    }
}
