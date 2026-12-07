# ============================================================================
# CronForge Native Windows Service Manager (services.msc + Event Viewer)
# Zero external tools required: compiles a lightweight native .NET ServiceBase
# host (CronForgeServiceHost.exe) on Windows and registers it via sc.exe with
# automatic crash recovery policies, falling back to schtasks if non-admin.
# ============================================================================

param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('Install', 'Uninstall')]
  [string]$Action,

  [Parameter(Mandatory = $true)]
  [ValidateSet('ControlPlane', 'Agent')]
  [string]$Role,

  [Parameter(Mandatory = $true)]
  [string]$InstallDir
)

$ErrorActionPreference = 'Stop'

$ServiceName = if ($Role -eq 'ControlPlane') { 'CronForgeControlPlane' } else { 'CronForgeRemoteAgent' }
$DisplayName = if ($Role -eq 'ControlPlane') { 'CronForge Control Plane' } else { 'CronForge Remote Agent' }
$Description = if ($Role -eq 'ControlPlane') {
  'CronForge Enterprise Job Orchestrator Control Plane (Web Console, Scheduler, DAG & Native Connectors)'
} else {
  'CronForge On-Prem Remote Agent Worker (Outbound HTTPS/SSE & NATS JetStream Executor)'
}
$TargetScript = if ($Role -eq 'ControlPlane') {
  Join-Path $InstallDir 'start-control-plane.cmd'
} else {
  Join-Path $InstallDir 'start-agent.cmd'
}
$TaskName = $DisplayName

function Test-IsAdmin {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Ensure-ServiceHostExe {
  param([string]$OutExe)
  if (Test-Path $OutExe) { return $true }

  $csc = Get-ChildItem -Path "$env:WINDIR\Microsoft.NET\Framework64\v4*" -Filter 'csc.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $csc) {
    $csc = Get-ChildItem -Path "$env:WINDIR\Microsoft.NET\Framework\v4*" -Filter 'csc.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
  }
  if (-not $csc) { return $false }

  $csPath = Join-Path $env:TEMP "CronForgeServiceHost_$([guid]::NewGuid().ToString('N')).cs"
  $csSource = @'
using System;
using System.Diagnostics;
using System.IO;
using System.ServiceProcess;

public class CronForgeServiceHost : ServiceBase {
    private readonly string _cmdPath;
    private readonly string _workDir;
    private Process _child;

    public CronForgeServiceHost(string svcName, string cmdPath, string workDir) {
        ServiceName = svcName;
        _cmdPath = cmdPath;
        _workDir = workDir;
        AutoLog = true;
    }

    protected override void OnStart(string[] args) {
        try {
            var logDir = Path.Combine(_workDir, "logs");
            Directory.CreateDirectory(logDir);
            var psi = new ProcessStartInfo("cmd.exe", "/c \"" + _cmdPath + "\"") {
                WorkingDirectory = _workDir,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            _child = Process.Start(psi);
            var logFile = Path.Combine(logDir, ServiceName + ".log");
            _child.OutputDataReceived += (s, e) => { if (!string.IsNullOrEmpty(e.Data)) AppendLog(logFile, e.Data); };
            _child.ErrorDataReceived += (s, e) => { if (!string.IsNullOrEmpty(e.Data)) AppendLog(logFile, "[ERR] " + e.Data); };
            _child.BeginOutputReadLine();
            _child.BeginErrorReadLine();
            EventLog.WriteEntry(ServiceName, "Started CronForge service cleanly.", EventLogEntryType.Information);
        } catch (Exception ex) {
            EventLog.WriteEntry(ServiceName, "Failed to start CronForge service: " + ex.Message, EventLogEntryType.Error);
            throw;
        }
    }

    private static void AppendLog(string path, string line) {
        try { File.AppendAllText(path, DateTime.UtcNow.ToString("o") + " " + line + Environment.NewLine); } catch {}
    }

    protected override void OnStop() {
        try {
            if (_child != null && !_child.HasExited) {
                var kill = Process.Start(new ProcessStartInfo("taskkill.exe", "/PID " + _child.Id + " /T /F") {
                    UseShellExecute = false,
                    CreateNoWindow = true
                });
                if (kill != null) kill.WaitForExit(5000);
            }
            EventLog.WriteEntry(ServiceName, "Stopped CronForge service cleanly.", EventLogEntryType.Information);
        } catch {}
    }

    public static void Main(string[] args) {
        if (args.Length < 3) return;
        ServiceBase.Run(new CronForgeServiceHost(args[0], args[1], args[2]));
    }
}
'@
  Set-Content -Path $csPath -Value $csSource -Encoding UTF8
  try {
    & $csc.FullName /nologo /target:exe /optimize+ /reference:System.ServiceProcess.dll /out:$OutExe $csPath
    return (Test-Path $OutExe)
  } finally {
    Remove-Item -Path $csPath -Force -ErrorAction SilentlyContinue
  }
}

if ($Action -eq 'Uninstall') {
  & sc.exe stop $ServiceName 2>$null | Out-Null
  Start-Sleep -Seconds 1
  & sc.exe delete $ServiceName 2>$null | Out-Null
  & schtasks.exe /Delete /F /TN $TaskName 2>$null | Out-Null
  exit 0
}

$IsAdmin = Test-IsAdmin
$HostExe = Join-Path $InstallDir 'bin\CronForgeServiceHost.exe'
New-Item -ItemType Directory -Force -Path (Join-Path $InstallDir 'bin') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $InstallDir 'logs') | Out-Null

if ($IsAdmin -and (Ensure-ServiceHostExe -OutExe $HostExe)) {
  if (-not [System.Diagnostics.EventLog]::SourceExists($ServiceName)) {
    try { New-EventLog -LogName Application -Source $ServiceName } catch {}
  }

  & sc.exe stop $ServiceName 2>$null | Out-Null
  & sc.exe delete $ServiceName 2>$null | Out-Null
  Start-Sleep -Seconds 1

  $binPath = "`"$HostExe`" `"$ServiceName`" `"$TargetScript`" `"$InstallDir`""
  & sc.exe create $ServiceName binPath= $binPath start= auto DisplayName= $DisplayName | Out-Null
  & sc.exe description $ServiceName $Description | Out-Null
  # Automatic crash recovery: restart after 5s, 15s, 30s; reset failure counter every 24h
  & sc.exe failure $ServiceName reset= 86400 actions= restart/5000/restart/15000/restart/30000 | Out-Null
  & sc.exe start $ServiceName 2>$null | Out-Null
  Write-Host "[CronForge] Registered native Windows Service: $ServiceName (services.msc)"
} else {
  # Graceful fallback for non-admin installs
  & schtasks.exe /Create /F /SC ONLOGON /TN $TaskName /TR "`"$TargetScript`"" | Out-Null
  Write-Host "[CronForge] Registered user Scheduled Task fallback: $TaskName"
}
