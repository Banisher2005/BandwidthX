#Requires -RunAsAdministrator
<#
.SYNOPSIS
  Elevated end-to-end verification script for BandwidthX 3.x:
  1. Runs real Windows SCM + Named Pipe DACL + WFP Exclusive Mode integration tests.
  2. Installs & starts target\release\bandwidthx-service.exe.
  3. Verifies the Read-Only Pipe (BandwidthX_Telemetry_RO) rejects mutating requests (403)
     and reports protocol_version == 2 + active ETW session.
  4. Generates known TCP + UDP payloads from an isolated child PID and compares
     ETW per-PID rx_bytes / tx_bytes deltas against expected byte counts.
  5. Cleans up service, test listeners, child processes, and verifies no leaked ETW session.
#>
[CmdletBinding()]
param(
    [switch]$SkipBuild,
    [switch]$VerifyInstallerUpgrade
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $RepoRoot

function Write-Section([string]$Title) {
    Write-Host ""
    Write-Host "================================================================" -ForegroundColor Cyan
    Write-Host "  $Title" -ForegroundColor Cyan
    Write-Host "================================================================" -ForegroundColor Cyan
}

function Invoke-PipeJsonRequest {
    param(
        [Parameter(Mandatory = $true)][string]$PipeName,
        [Parameter(Mandatory = $true)][hashtable]$Payload
    )

    $pipe = New-Object System.IO.Pipes.NamedPipeClientStream(
        ".",
        $PipeName,
        [System.IO.Pipes.PipeDirection]::InOut
    )
    try {
        $pipe.Connect(3000)
        $json = $Payload | ConvertTo-Json -Compress -Depth 6
        $bodyBytes = [System.Text.Encoding]::UTF8.GetBytes($json)
        $lenBytes = [BitConverter]::GetBytes([uint32]$bodyBytes.Length)
        if ([BitConverter]::IsLittleEndian) {
            [Array]::Reverse($lenBytes)
        }

        $pipe.Write($lenBytes, 0, 4)
        $pipe.Write($bodyBytes, 0, $bodyBytes.Length)
        $pipe.Flush()

        $respLenBuf = New-Object byte[] 4
        $readHeader = 0
        while ($readHeader -lt 4) {
            $n = $pipe.Read($respLenBuf, $readHeader, 4 - $readHeader)
            if ($n -le 0) { throw "Unexpected EOF reading IPC response header from $PipeName" }
            $readHeader += $n
        }
        if ([BitConverter]::IsLittleEndian) {
            [Array]::Reverse($respLenBuf)
        }
        $respLen = [BitConverter]::ToUInt32($respLenBuf, 0)
        if ($respLen -gt 1048576) {
            throw "Response length $respLen exceeds 1MB IPC bound"
        }

        $respBuf = New-Object byte[] $respLen
        $readBody = 0
        while ($readBody -lt $respLen) {
            $n = $pipe.Read($respBuf, $readBody, $respLen - $readBody)
            if ($n -le 0) { throw "Unexpected EOF reading IPC response body from $PipeName" }
            $readBody += $n
        }

        $respJson = [System.Text.Encoding]::UTF8.GetString($respBuf)
        return $respJson | ConvertFrom-Json
    }
    finally {
        $pipe.Dispose()
    }
}

function Wait-ServiceStopped {
    param([int]$TimeoutSec = 10)
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while ((Get-Date) -lt $deadline) {
        $q = & sc.exe query BandwidthX 2>&1 | Out-String
        if ($LASTEXITCODE -ne 0 -or $q -match "STOPPED") {
            return $true
        }
        Start-Sleep -Milliseconds 300
    }
    return $false
}

function Remove-ExistingService {
    $null = & sc.exe query BandwidthX 2>&1
    if ($LASTEXITCODE -eq 0) {
        Write-Host "Stopping existing BandwidthX service..."
        $null = & sc.exe stop BandwidthX 2>&1
        $stopped = Wait-ServiceStopped -TimeoutSec 10
        if (-not $stopped) {
            Get-Process -Name "bandwidthx-service" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
            Start-Sleep -Milliseconds 500
        }
        $null = & sc.exe delete BandwidthX 2>&1
        Start-Sleep -Milliseconds 1000
    }
}

$tcpListener = $null
$udpServer = $null
$childProc = $null
$serverRunspace = $null

try {
    $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw "This script MUST be executed from an elevated Administrator PowerShell."
    }

    Write-Section "Step 0: Clean Pre-Existing Service State"
    Remove-ExistingService

    $ServiceExe = Join-Path $RepoRoot "target\release\bandwidthx-service.exe"
    if (-not $SkipBuild -or -not (Test-Path $ServiceExe)) {
        Write-Section "Step 1: Build Release Service Binary"
        & cargo build --release -p bandwidthx-service
        if ($LASTEXITCODE -ne 0) { throw "cargo build --release -p bandwidthx-service failed." }
    }
    if (-not (Test-Path $ServiceExe)) {
        throw "Service binary missing at $ServiceExe"
    }
    Write-Host "Using service binary: $ServiceExe"

    Write-Section "Step 2: Run real_windows_scm_integration Suite"
    & cargo test -p bandwidthx-service --test real_windows_scm_integration -- --test-threads=1 --nocapture
    if ($LASTEXITCODE -ne 0) {
        throw "real_windows_scm_integration failed with exit code $LASTEXITCODE"
    }

    Write-Section "Step 3: Install, Start & Verify ETW + Dual Pipes"
    & $ServiceExe --install
    if ($LASTEXITCODE -ne 0) { throw "--install failed with exit code $LASTEXITCODE" }
    & $ServiceExe --start
    if ($LASTEXITCODE -ne 0) { throw "--start failed with exit code $LASTEXITCODE" }
    Start-Sleep -Seconds 2

    $scOut = & sc.exe query BandwidthX 2>&1
    Write-Host ($scOut -join "`n")
    if ($LASTEXITCODE -ne 0 -or ($scOut -join "`n") -notmatch "RUNNING") {
        throw "BandwidthX service did not reach RUNNING state."
    }

    # Verify ETW kernel trace session exists
    $logmanOut = & logman.exe query -ets BandwidthXKernelNetworkTrace 2>&1
    if ($LASTEXITCODE -ne 0) {
        throw "Expected ETW session 'BandwidthXKernelNetworkTrace' to be active. logman output: $($logmanOut -join ' ')"
    }
    Write-Host "Verified active ETW session: BandwidthXKernelNetworkTrace" -ForegroundColor Green

    # Check GetStatus on Read-Only Pipe
    $roStatus = Invoke-PipeJsonRequest -PipeName "BandwidthX_Telemetry_RO" -Payload @{ action = "GetStatus" }
    Write-Host "RO Pipe GetStatus -> status=$($roStatus.status) version=$($roStatus.data.version) protocol_version=$($roStatus.data.protocol_version)"
    if ($roStatus.status -ne "Status" -or [int]$roStatus.data.protocol_version -lt 2) {
        throw "Unexpected RO Pipe GetStatus payload: $($roStatus | ConvertTo-Json -Compress)"
    }

    # Verify RO Pipe rejects mutating commands with 403
    $roMutate = Invoke-PipeJsonRequest -PipeName "BandwidthX_Telemetry_RO" -Payload @{ action = "DisableExclusiveMode" }
    Write-Host "RO Pipe DisableExclusiveMode -> status=$($roMutate.status) code=$($roMutate.data.code) msg=$($roMutate.data.message)"
    if ($roMutate.status -ne "Error" -or [int]$roMutate.data.code -ne 403) {
        throw "Security violation: Read-Only pipe did not reject mutating request with code 403!"
    }

    Write-Section "Step 4: Generate TCP & UDP Traffic and Verify ETW Per-PID Bytes"
    # Bind local TCP + UDP listeners inside a background runspace so our traffic generator PID is cleanly isolated
    $tcpListener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
    $tcpListener.Start()
    $tcpPort = ($tcpListener.LocalEndpoint).Port

    $udpServer = New-Object System.Net.Sockets.UdpClient(0)
    $udpPort = ($udpServer.Client.LocalEndPoint).Port

    $expectedTcpTx = 262144  # 256 KiB sent by child
    $expectedTcpRx = 131072  # 128 KiB received by child
    $udpPackets = 64
    $udpPayloadSize = 1024
    $expectedUdpTx = $udpPackets * $udpPayloadSize  # 64 KiB sent by child

    $serverState = [hashtable]::Synchronized(@{ Stop = $false; TcpReceived = 0; UdpReceived = 0 })
    $ps = [powershell]::Create()
    $null = $ps.AddScript({
        param($tcpListener, $udpServer, $expectedTcpRx, $state)
        $udpServer.Client.ReceiveTimeout = 200
        $remoteEp = New-Object System.Net.IPEndPoint([System.Net.IPAddress]::Any, 0)
        $tcpTask = $tcpListener.AcceptTcpClientAsync()
        while (-not $state.Stop) {
            if ($tcpTask.IsCompleted) {
                $client = $tcpTask.Result
                $stream = $client.GetStream()
                $buf = New-Object byte[] 16384
                while (($n = $stream.Read($buf, 0, $buf.Length)) -gt 0) {
                    $state.TcpReceived += $n
                    if ($state.TcpReceived -ge 262144) { break }
                }
                $reply = New-Object byte[] $expectedTcpRx
                $stream.Write($reply, 0, $reply.Length)
                $stream.Flush()
                $client.Close()
                $tcpTask = $tcpListener.AcceptTcpClientAsync()
            }
            try {
                if ($udpServer.Available -gt 0) {
                    $d = $udpServer.Receive([ref]$remoteEp)
                    $state.UdpReceived += $d.Length
                }
            } catch {}
            Start-Sleep -Milliseconds 10
        }
    }).AddArgument($tcpListener).AddArgument($udpServer).AddArgument($expectedTcpRx).AddArgument($serverState)
    $serverRunspace = $ps.BeginInvoke()

    # Launch isolated child PowerShell that pauses briefly so we sample baseline PID telemetry, then sends TCP + UDP traffic
    $childScript = @"
Start-Sleep -Seconds 2
`$tcp = New-Object System.Net.Sockets.TcpClient('127.0.0.1', $tcpPort)
`$s = `$tcp.GetStream()
`$tx = New-Object byte[] $expectedTcpTx
(New-Object Random 42).NextBytes(`$tx)
`$s.Write(`$tx, 0, `$tx.Length)
`$s.Flush()
`$rxBuf = New-Object byte[] 16384
`$totalRx = 0
while (`$totalRx -lt $expectedTcpRx) {
    `$r = `$s.Read(`$rxBuf, 0, `$rxBuf.Length)
    if (`$r -le 0) { break }
    `$totalRx += `$r
}
`$tcp.Close()

`$udp = New-Object System.Net.Sockets.UdpClient
`$uBuf = New-Object byte[] $udpPayloadSize
(New-Object Random 7).NextBytes(`$uBuf)
for (`$i = 0; `$i -lt $udpPackets; `$i++) {
    `$null = `$udp.Send(`$uBuf, `$uBuf.Length, '127.0.0.1', $udpPort)
}
`$udp.Close()
Start-Sleep -Seconds 3
"@
    $encoded = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($childScript))
    $childProc = Start-Process -FilePath "powershell.exe" -ArgumentList "-NoProfile -EncodedCommand $encoded" -WindowStyle Hidden -PassThru
    $childPid = $childProc.Id
    Write-Host "Spawned isolated traffic generator PID: $childPid (TCP TX=$($expectedTcpTx)B, TCP RX=$($expectedTcpRx)B, UDP TX=$($expectedUdpTx)B)"

    Start-Sleep -Milliseconds 700
    $before = Invoke-PipeJsonRequest -PipeName "BandwidthX_Telemetry_RO" -Payload @{ action = "GetProcessTelemetry" }
    $beforeEntry = $before.data.counters | Where-Object { [int]$_.pid -eq $childPid } | Select-Object -First 1
    $beforeRx = if ($beforeEntry) { [uint64]$beforeEntry.rx_bytes } else { 0 }
    $beforeTx = if ($beforeEntry) { [uint64]$beforeEntry.tx_bytes } else { 0 }

    $null = $childProc.WaitForExit(15000)
    Start-Sleep -Milliseconds 1500

    $after = Invoke-PipeJsonRequest -PipeName "BandwidthX_Telemetry_RO" -Payload @{ action = "GetProcessTelemetry" }
    if (-not $after.data.etw_active) {
        throw "ETW telemetry reported etw_active=false during traffic test!"
    }
    $afterEntry = $after.data.counters | Where-Object { [int]$_.pid -eq $childPid } | Select-Object -First 1
    $afterRx = if ($afterEntry) { [uint64]$afterEntry.rx_bytes } else { 0 }
    $afterTx = if ($afterEntry) { [uint64]$afterEntry.tx_bytes } else { 0 }

    $deltaRx = $afterRx - $beforeRx
    $deltaTx = $afterTx - $beforeTx
    $expectedMinTx = $expectedTcpTx + $expectedUdpTx

    Write-Host ("Server received: TCP={0}B, UDP={1}B" -f $serverState.TcpReceived, $serverState.UdpReceived)
    Write-Host ("ETW Measured PID {0}: deltaTx={1}B (expected >= {2}B), deltaRx={3}B (expected >= {4}B)" -f `
        $childPid, $deltaTx, $expectedMinTx, $deltaRx, $expectedTcpRx)

    if ($deltaTx -lt ($expectedMinTx * 0.90) -or $deltaRx -lt ($expectedTcpRx * 0.90)) {
        throw "ETW per-PID counters deviated significantly below expected transfer volume!"
    }
    Write-Host "PASS: ETW TCP+UDP per-PID byte counters matched expected traffic." -ForegroundColor Green

    if ($VerifyInstallerUpgrade) {
        Write-Section "Step 4B: Optional NSIS Installer Upgrade Verification"
        $installer = Get-ChildItem (Join-Path $RepoRoot "target\release\bundle\nsis\*-setup.exe") | Select-Object -First 1
        if (-not $installer) {
            throw "No NSIS setup executable found under target\release\bundle\nsis\. Run 'npx tauri build --bundles nsis' first."
        }
        Write-Host "Running silent installer upgrade with: $($installer.FullName)"
        Start-Process -FilePath $installer.FullName -ArgumentList "/S" -Wait
        Start-Sleep -Seconds 3
        $installedStatus = Invoke-PipeJsonRequest -PipeName "BandwidthX_Telemetry_RO" -Payload @{ action = "GetStatus" }
        Write-Host "Post-upgrade service status -> version=$($installedStatus.data.version) protocol_version=$($installedStatus.data.protocol_version)"
        if ([int]$installedStatus.data.protocol_version -lt 2) {
            throw "Post-installer service does not report protocol_version >= 2"
        }
        $uninstaller = "$env:ProgramFiles\BandwidthX\uninstall.exe"
        if (Test-Path $uninstaller) {
            Start-Process -FilePath $uninstaller -ArgumentList "/S" -Wait
            Start-Sleep -Seconds 3
        }
    }
}
finally {
    Write-Section "Step 5: Cleanup & Post-Verification Checks"
    if ($serverState) { $serverState.Stop = $true }
    if ($childProc -and -not $childProc.HasExited) {
        Stop-Process -Id $childProc.Id -Force -ErrorAction SilentlyContinue
    }
    if ($tcpListener) { try { $tcpListener.Stop() } catch {} }
    if ($udpServer) { try { $udpServer.Dispose() } catch {} }
    if ($ps -and $serverRunspace) { try { $ps.EndInvoke($serverRunspace); $ps.Dispose() } catch {} }

    # Trigger emergency restore via admin pipe if still running, then stop & uninstall
    try {
        $null = Invoke-PipeJsonRequest -PipeName "BandwidthX_IPC" -Payload @{ action = "EmergencyRestore" }
    } catch {}

    Remove-ExistingService

    # Confirm no leaked ETW session remains
    $null = & logman.exe query -ets BandwidthXKernelNetworkTrace 2>&1
    if ($LASTEXITCODE -eq 0) {
        Write-Warning "Stopping leftover ETW session BandwidthXKernelNetworkTrace..."
        $null = & logman.exe stop BandwidthXKernelNetworkTrace -ets 2>&1
    } else {
        Write-Host "Clean: no active BandwidthXKernelNetworkTrace ETW session." -ForegroundColor Green
    }

    $null = & sc.exe query BandwidthX 2>&1
    if ($LASTEXITCODE -eq 1060) {
        Write-Host "Clean: BandwidthX service unregistered (sc query exit code 1060)." -ForegroundColor Green
    }
}
