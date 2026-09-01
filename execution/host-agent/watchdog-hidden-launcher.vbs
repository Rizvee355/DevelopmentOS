Set objShell = CreateObject("WScript.Shell")
cmd = """C:\Program Files\WindowsApps\Microsoft.PowerShell_7.6.4.0_x64__8wekyb3d8bbwe\pwsh.exe"" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ""D:\AI\AI-OS\Products\n8n Projects\DevelopmentOS\execution\host-agent\watchdog.ps1"""
exitCode = objShell.Run(cmd, 0, True)
WScript.Quit(exitCode)
