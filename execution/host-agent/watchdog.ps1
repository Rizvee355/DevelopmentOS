# ============================================================
#  Development OS - Host Agent Watchdog (v0.3 production hardening)
#  Usage:  & 'D:\AI\AI-OS\Products\n8n Projects\DevelopmentOS\execution\host-agent\watchdog.ps1'
#  Intended trigger: Scheduled Task 'DevOS-HostAgent-Watchdog', every 5 min.
# ============================================================
# ONE check-and-act per invocation, then exits - no internal loop, so a stuck
# run can never accumulate. Deliberately lives OUTSIDE both n8n and the Host
# Agent: if the Host Agent itself is what's down, nothing inside it (or inside
# n8n's sandboxed Code node, which cannot safely relaunch a Windows process)
# can recover it. This is the one thing that can.
#
# Only relaunches the Host Agent if n8n is ALSO still up - that is the signal
# the operator wants the system running right now. If n8n is down too, the
# stack was very likely stopped deliberately via stop-devos.ps1, and this
# watchdog must not fight that (the operator's stated preference is manual
# startup - this script only reacts to a mid-session crash, never does an
# unattended cold start).
#
# Same launch invocation as start-devos.ps1's Host Agent block, kept in sync
# by hand (both are tiny and rarely change) rather than sourced from one
# another, to avoid coupling this recovery path to start-devos.ps1's other
# two components (ngrok/n8n), which this watchdog deliberately does not touch.

$ErrorActionPreference = 'Continue'
$hostAgentDir = 'D:\AI\AI-OS\Products\n8n Projects\DevelopmentOS\execution\host-agent'
$logFile      = Join-Path $hostAgentDir 'watchdog.log'
$ramLogFile   = Join-Path $hostAgentDir 'ram-history.log'
$configFile   = Join-Path $hostAgentDir 'config.json'

function Write-Log($line) {
    $entry = "[$([DateTime]::UtcNow.ToString('o'))] $line"
    Add-Content -Path $logFile -Value $entry -Encoding UTF8
}

function Test-Port($p) { [bool](Get-NetTCPConnection -State Listen -LocalPort $p -ErrorAction SilentlyContinue) }

function Start-Hidden($cmdLine) {
    $vbs = Join-Path $env:TEMP ("devos_watchdog_" + [guid]::NewGuid().ToString('N') + ".vbs")
    Set-Content -Path $vbs -Value ('CreateObject("WScript.Shell").Run "' + $cmdLine.Replace('"', '""') + '", 0, False') -Encoding ASCII
    & wscript.exe $vbs
    Start-Sleep -Seconds 2
    Remove-Item $vbs -ErrorAction SilentlyContinue
}

try {
    $config = Get-Content $configFile -Raw | ConvertFrom-Json
    $token = $config.token
    $port = $config.port
}
catch {
    Write-Log "FATAL: could not read config.json ($($_.Exception.Message)) - cannot check or recover the Host Agent."
    exit 1
}

$healthy = $false
$health = $null
try {
    $health = Invoke-RestMethod -Uri "http://127.0.0.1:$port/health" -Headers @{ Authorization = "Bearer $token" } -TimeoutSec 8 -ErrorAction Stop
    if ($health.status -eq 'ok') { $healthy = $true }
}
catch {
    $healthy = $false
}

if ($healthy) {
    # RAM/leak visibility - a flat, greppable trend file. RAM is the
    # documented #1 stability risk on this host; this is the cheapest
    # possible signal for a slow leak over a 72h run, piggybacked on a
    # check that already has to run anyway (never a separate poll).
    $ramLine = "$([DateTime]::UtcNow.ToString('o')),$($health.ramFreeMb),$($health.ramTotalMb),$($health.cpuPct),$($health.uptime_ms)"
    Add-Content -Path $ramLogFile -Value $ramLine -Encoding UTF8
    exit 0
}

Write-Log "Host Agent /health check FAILED (port $port)."

if (-not (Test-Port 5678)) {
    Write-Log "n8n (5678) is also down - assuming a deliberate stop-devos.ps1, NOT relaunching. (Manual startup is the operator's stated preference.)"
    exit 0
}

Write-Log "n8n is up but Host Agent is down - relaunching (matches start-devos.ps1's own invocation)."
Start-Hidden ('cmd /c cd /d "' + $hostAgentDir + '" && node agent.js')

Start-Sleep -Seconds 5
# Re-check via the actual /health endpoint, not just Test-Port. A port listener
# alone is not proof of recovery: if the ORIGINAL process is wedged (alive,
# still bound to the port, just unresponsive - not crashed/exited), the new
# `node agent.js` we just tried to spawn fails immediately with EADDRINUSE and
# exits, leaving the same stuck process still holding the port. Test-Port would
# see "something is listening" and falsely log success while the Host Agent is
# still completely down. Re-running the same health check used above is the
# only way to tell "a new, working process is here" from "the old broken one
# never left".
$recovered = $false
try {
    $recheck = Invoke-RestMethod -Uri "http://127.0.0.1:$port/health" -Headers @{ Authorization = "Bearer $token" } -TimeoutSec 8 -ErrorAction Stop
    if ($recheck.status -eq 'ok') { $recovered = $true }
}
catch { $recovered = $false }

if ($recovered) {
    Write-Log "Relaunch OK - Host Agent /health returned ok again (port $port)."
}
else {
    Write-Log "Relaunch FAILED - Host Agent /health still not responding correctly 5s after restart attempt (port $port may still be held by a stuck process that never released it, not a fresh instance). Manual attention needed."
}
