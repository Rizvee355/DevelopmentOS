' Runs watchdog.ps1 with NO console window, for the DevOS-HostAgent-Watchdog
' scheduled task (every 5 minutes). Waits for the script and propagates its
' exit code so Task Scheduler reflects the real result.
'
' 2026-09-01 (D-03): this launcher hard-pinned
'   C:\Program Files\WindowsApps\Microsoft.PowerShell_7.6.4.0_x64__8wekyb3d8bbwe\pwsh.exe
' PowerShell updated to 7.6.5 and that versioned MSIX directory was removed, so
' watchdog.ps1 had not executed since 2026-08-18 while the task reported
' LastTaskResult 0 every 5 minutes for 14 days. An unhandled Run error still
' lets wscript exit 0 - that silent zero is why nobody noticed the Host Agent
' had been down since 2026-08-03.
' Fix: resolve pwsh at run time (App Execution Alias, version-independent), and
' on failure write a timestamped line to launcher-errors.log and exit non-zero.
' Same intent as start-devos.ps1's Get-Command pwsh resolution (18 July).

Option Explicit

Dim objShell, objFS, scriptDir, logFile, pwshPath, wdScript, cmd, rc

Set objShell = CreateObject("WScript.Shell")
Set objFS    = CreateObject("Scripting.FileSystemObject")

scriptDir = objFS.GetParentFolderName(WScript.ScriptFullName)
logFile   = objFS.BuildPath(scriptDir, "launcher-errors.log")
wdScript  = objFS.BuildPath(scriptDir, "watchdog.ps1")

' Prefer the App Execution Alias - it is not version-numbered and survives updates.
pwshPath = objShell.ExpandEnvironmentStrings("%LOCALAPPDATA%\Microsoft\WindowsApps\pwsh.exe")
If Not objFS.FileExists(pwshPath) Then pwshPath = "pwsh.exe"   ' fall back to PATH

If Not objFS.FileExists(wdScript) Then
    LogFail "watchdog.ps1 not found at " & wdScript
    WScript.Quit 2
End If

cmd = """" & pwshPath & """ -NoProfile -NonInteractive -ExecutionPolicy Bypass -File """ & wdScript & """"

On Error Resume Next
rc = objShell.Run(cmd, 0, True)
If Err.Number <> 0 Then
    LogFail "launch FAILED: " & cmd & " | error 0x" & Hex(Err.Number) & " " & Err.Description
    WScript.Quit 1
End If
On Error GoTo 0

' watchdog.ps1 exits 0 in normal operation; non-zero is a real fatal it has
' already logged to watchdog.log. Record it here too and pass it up.
If rc <> 0 Then LogFail "watchdog.ps1 exited " & rc

WScript.Quit rc

Sub LogFail(msg)
    Dim f
    On Error Resume Next
    Set f = objFS.OpenTextFile(logFile, 8, True)   ' 8 = ForAppending, True = create
    If Err.Number = 0 Then
        f.WriteLine Now & "  [" & WScript.ScriptName & "] " & msg
        f.Close
    End If
End Sub
