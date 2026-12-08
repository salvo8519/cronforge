; ============================================================================
; CronForge Windows x64 Guided Installer (Inno Setup 6)
; Zero prerequisites required (bundles private Node.js 26 runtime + rust-runner)
; ============================================================================

#ifndef AppVersion
  ; Local builds only: release.yml always passes /DAppVersion from the tag.
  #define AppVersion "0.0.0-dev"
#endif
#ifndef StageDir
  #define StageDir "..\..\release\cronforge-win32-x64"
#endif
#ifndef OutputDir
  #define OutputDir "..\..\release\installers"
#endif
#ifndef OutputBaseFilename
  #define OutputBaseFilename "CronForge-Setup-v" + AppVersion + "-x64"
#endif

[Setup]
AppId={{8D6B2A1F-4C9E-4F31-9B10-7A3D82E4C910}
AppName=CronForge
AppVersion={#AppVersion}
AppVerName=CronForge {#AppVersion}
AppPublisher=CronForge Automation
AppPublisherURL=https://github.com/cronforge/cronforge
AppSupportURL=https://github.com/cronforge/cronforge/issues
DefaultDirName={autopf}\CronForge
DefaultGroupName=CronForge
AllowNoIcons=yes
OutputDir={#OutputDir}
OutputBaseFilename={#OutputBaseFilename}
SetupIconFile=..\assets\cronforge.ico
UninstallDisplayIcon={app}\cronforge.ico
WizardImageFile=..\assets\cronforge-wizard-sidebar.bmp
WizardSmallImageFile=..\assets\cronforge-wizard-small.bmp
WizardStyle=modern
Compression=lzma2/ultra64
SolidCompression=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=admin
PrivilegesRequiredOverridesAllowed=dialog
ChangesEnvironment=no

[Languages]
Name: "italian"; MessagesFile: "compiler:Languages\Italian.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[CustomMessages]
italian.CompFull=Installazione Completa (Control Plane + Remote Agent)
italian.CompAgent=Solo Remote Agent (esecutore leggero on-prem)
italian.CompControlPlane=Solo Control Plane (console web centrale)
italian.TaskDesktop=Crea icona CronForge sul Desktop
italian.TaskStartMenu=Aggiungi icona CronForge nella cartella Programmi (Menu Start)
italian.TaskService=Avvia automaticamente CronForge all'avvio di Windows
italian.ConfigTitle=Configurazione CronForge
italian.ConfigSubTitle=Imposta porta Control Plane e/o collegamento Remote Agent (opzionale)
italian.ConfigDesc=Puoi lasciare i campi Agent vuoti se installi solo il Control Plane locale, oppure incollare il token monouso generato dalla console.
italian.PortLabel=Porta Control Plane (default 3000):
italian.ServerLabel=URL Control Plane remoto (per Remote Agent, es. https://cronforge.azienda.it):
italian.AgentNameLabel=Nome Remote Agent:
italian.TokenLabel=Token di Enrollment monouso (cf_enroll_...):
italian.LaunchApp=Avvia CronForge Control Plane nel browser

english.CompFull=Complete Installation (Control Plane + Remote Agent)
english.CompAgent=Remote Agent Only (lightweight on-prem worker)
english.CompControlPlane=Control Plane Only (central web console)
english.TaskDesktop=Create CronForge icon on the Desktop
english.TaskStartMenu=Add CronForge icon to the Programs folder (Start Menu)
english.TaskService=Start CronForge automatically at Windows startup
english.ConfigTitle=CronForge Configuration
english.ConfigSubTitle=Configure Control Plane port and/or Remote Agent enrollment (optional)
english.ConfigDesc=Leave Agent fields empty for local Control Plane only, or paste a one-time enrollment token generated in Security > Installer & Release.
english.PortLabel=Control Plane Port (default 3000):
english.ServerLabel=Remote Control Plane URL (for Remote Agent, e.g. https://cronforge.company.com):
english.AgentNameLabel=Remote Agent Name:
english.TokenLabel=One-time Enrollment Token (cf_enroll_...):
english.LaunchApp=Launch CronForge Control Plane in browser

[Types]
Name: "full"; Description: "{cm:CompFull}"
Name: "agent"; Description: "{cm:CompAgent}"
Name: "controlplane"; Description: "{cm:CompControlPlane}"

[Components]
Name: "core"; Description: "CronForge Core Runtime (Node 26 + Native Connectors + Rust Runner)"; Types: full agent controlplane; Flags: fixed
Name: "controlplane"; Description: "Control Plane Web Console & Scheduler"; Types: full controlplane
Name: "agent"; Description: "Remote On-Prem Agent Worker"; Types: full agent

[Tasks]
Name: "desktopicon"; Description: "{cm:TaskDesktop}"; GroupDescription: "{cm:AdditionalIcons}"; Components: controlplane
Name: "startmenu"; Description: "{cm:TaskStartMenu}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: checkedonce
Name: "winservice"; Description: "{cm:TaskService}"; GroupDescription: "Servizi / Services"; Flags: checkedonce

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
; Programs / Start Menu folder shortcuts with official CronForge icon
Name: "{group}\CronForge Control Plane"; Filename: "{app}\CronForge-Launcher.cmd"; WorkingDir: "{app}"; IconFilename: "{app}\cronforge.ico"; Components: controlplane; Tasks: startmenu
Name: "{group}\CronForge Remote Agent"; Filename: "{app}\start-agent.cmd"; WorkingDir: "{app}"; IconFilename: "{app}\cronforge.ico"; Components: agent; Tasks: startmenu
Name: "{group}\{cm:UninstallProgram,CronForge}"; Filename: "{uninstallexe}"; IconFilename: "{app}\cronforge.ico"; Tasks: startmenu

; Desktop icon with official CronForge icon
Name: "{autodesktop}\CronForge"; Filename: "{app}\CronForge-Launcher.cmd"; WorkingDir: "{app}"; IconFilename: "{app}\cronforge.ico"; Components: controlplane; Tasks: desktopicon

[Run]
; Register native Windows Services (visible in services.msc with automatic crash restart + Event Log; graceful fallback if non-admin)
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\manage-windows-service.ps1"" -Action Install -Role ControlPlane -InstallDir ""{app}"""; Flags: runhidden; Components: controlplane; Tasks: winservice
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\manage-windows-service.ps1"" -Action Install -Role Agent -InstallDir ""{app}"""; Flags: runhidden; Components: agent; Tasks: winservice

; Launch CronForge Control Plane at the end of interactive setup
Filename: "{app}\CronForge-Launcher.cmd"; Description: "{cm:LaunchApp}"; Flags: nowait postinstall skipifsilent; Components: controlplane

[UninstallRun]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\manage-windows-service.ps1"" -Action Uninstall -Role ControlPlane -InstallDir ""{app}"""; Flags: runhidden; RunOnceId: "RemoveCpService"
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\manage-windows-service.ps1"" -Action Uninstall -Role Agent -InstallDir ""{app}"""; Flags: runhidden; RunOnceId: "RemoveAgentService"

[Code]
var
  ConfigPage: TInputQueryWizardPage;

function GetSwitchValue(const SwitchName, DefaultVal: String): String;
begin
  Result := ExpandConstant('{param:' + SwitchName + '|' + DefaultVal + '}');
end;

procedure InitializeWizard;
begin
  ConfigPage := CreateInputQueryPage(
    wpSelectTasks,
    ExpandConstant('{cm:ConfigTitle}'),
    ExpandConstant('{cm:ConfigSubTitle}'),
    ExpandConstant('{cm:ConfigDesc}')
  );
  ConfigPage.Add(ExpandConstant('{cm:PortLabel}'), False);
  ConfigPage.Add(ExpandConstant('{cm:ServerLabel}'), False);
  ConfigPage.Add(ExpandConstant('{cm:AgentNameLabel}'), False);
  ConfigPage.Add(ExpandConstant('{cm:TokenLabel}'), False);

  ConfigPage.Values[0] := GetSwitchValue('PORT', '3000');
  ConfigPage.Values[1] := GetSwitchValue('SERVER', '');
  ConfigPage.Values[2] := GetSwitchValue('AGENTNAME', GetComputerNameString());
  ConfigPage.Values[3] := GetSwitchValue('TOKEN', '');
end;

function CleanEnvVal(const Raw: String): String;
begin
  Result := Trim(Raw);
  StringChangeEx(Result, #13, '', True);
  StringChangeEx(Result, #10, '', True);
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  EnvFile: String;
  Lines: TArrayOfString;
  PortVal, ServerVal, AgentVal, TokenVal: String;
begin
  if CurStep = ssPostInstall then
  begin
    ForceDirectories(ExpandConstant('{app}\config'));
    EnvFile := ExpandConstant('{app}\config\cronforge.env');
    PortVal := CleanEnvVal(ConfigPage.Values[0]);
    if PortVal = '' then PortVal := '3000';
    ServerVal := CleanEnvVal(ConfigPage.Values[1]);
    AgentVal := CleanEnvVal(ConfigPage.Values[2]);
    if AgentVal = '' then AgentVal := GetComputerNameString();
    TokenVal := CleanEnvVal(ConfigPage.Values[3]);

    SetArrayLength(Lines, 6);
    Lines[0] := '# Generated by CronForge Windows Installer';
    Lines[1] := 'NODE_ENV=production';
    Lines[2] := 'PORT=' + PortVal;
    Lines[3] := 'CRONFORGE_SERVER=' + ServerVal;
    Lines[4] := 'CRONFORGE_AGENT_NAME=' + AgentVal;
    Lines[5] := 'CRONFORGE_ENROLL_TOKEN=' + TokenVal;
    SaveStringsToUTF8File(EnvFile, Lines, False);
  end;
end;
