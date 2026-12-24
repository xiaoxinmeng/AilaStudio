#define MyAppName "Aila Studio"
#define MyAppVersion "0.3.2"
#define MyAppPublisher "DeepSeek 智能体 & xiaoxinmeng"
#define MyAppExeName "AilaStudio.exe"
#define MyAppId "{{A6D1F4E2-8C39-4B7A-9E52-71C4D0B3F6A8}}"
#ifndef StageDir
#define StageDir "..\build\package\AilaStudio"
#endif
#ifndef OutDir
#define OutDir "..\dist"
#endif
[Setup]
AppId={#MyAppId}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
DefaultDirName={localappdata}\Programs\Aila Studio
DefaultGroupName=Aila Studio
DisableProgramGroupPage=no
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
OutputDir={#OutDir}
OutputBaseFilename=AilaStudio-0.3.2-win-x64-setup
Compression=lzma2/ultra64
SolidCompression=yes
LZMAUseSeparateProcess=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
UninstallDisplayName=Aila Studio 0.3.2
UninstallDisplayIcon={app}\AilaStudio.exe
CloseApplications=yes
CloseApplicationsFilter=AilaStudio.exe
RestartApplications=no
AllowNoIcons=yes
UsePreviousAppDir=no
AlwaysShowDirOnReadyPage=yes
DirExistsWarning=no
CreateUninstallRegKey=yes
Uninstallable=yes
VersionInfoVersion=0.3.2.0
VersionInfoProductName=Aila Studio
VersionInfoDescription=Aila Studio local AI workbench
VersionInfoProductVersion=0.3.2
VersionInfoCompany=DeepSeek 智能体 & xiaoxinmeng
VersionInfoCopyright=Copyright (c) 2026 DeepSeek 智能体 and xiaoxinmeng
SetupIconFile={#StageDir}\assets\aila.ico
LicenseFile={#StageDir}\LICENSE
[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"
[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked
[Types]
Name: full; Description: Full installation; Flags: iscustom
[Components]
Name: "frontend"; Description: "Aila Studio frontend (WebView2 shell, web UI, local backend, portable Python runtime)"; Types: full; Flags: fixed
[Files]
; Runtime data under data\ and logs\ is generated after installation and preserved by default.
Source: "{#StageDir}\*"; DestDir: "{app}"; Components: frontend; Flags: ignoreversion recursesubdirs createallsubdirs; Excludes: "__pycache__,__pycache__\*,*.pyc,data,data\*,logs,logs\*,server\data,server\data\*,*.sqlite3,*.sqlite3-*,settings.json"
[Icons]
Name: "{group}\Aila Studio"; Filename: "{app}\AilaStudio.exe"; Components: frontend
Name: "{group}\Uninstall Aila Studio"; Filename: "{uninstallexe}"; Components: frontend
Name: "{autodesktop}\Aila Studio"; Filename: "{app}\AilaStudio.exe"; Tasks: desktopicon; Components: frontend
[Run]
Filename: "{app}\AilaStudio.exe"; Description: "{cm:LaunchProgram,Aila Studio}"; Flags: nowait postinstall skipifsilent unchecked
[UninstallRun]
; Inno Setup CloseApplications closes AilaStudio.exe before uninstall; no extra process termination command.
[Code]
var
  DeleteUserDataCheckBox: TNewCheckBox;
  DeleteUserDataChecked: Boolean;
procedure DeleteAilaStudioUserData();
var
  DataDir: string;
begin
  DataDir := ExpandConstant('{app}\data');
  if DirExists(DataDir) then DelTree(DataDir, True, True, True);
  DataDir := ExpandConstant('{app}\logs');
  if DirExists(DataDir) then DelTree(DataDir, True, True, True);
  { Remove the application root only if empty; never touch external engine/model paths. }
  RemoveDir(ExpandConstant('{app}'));
end;
function ShouldDeleteUserDataAtUninstall: Boolean;
var I: Integer;
begin
  Result := False;
  for I := 1 to ParamCount do begin
    if LowerCase(Trim(ParamStr(I))) = '/deleteuserdata' then begin Result := True; Exit; end;
  end;
end;
procedure InitializeUninstallProgressForm();
var
  Form: TUninstallProgressForm;
  Panel: TPanel;
  LabelText: TNewStaticText;
begin
  if UninstallSilent then Exit;
  Form := GetUninstallProgressForm;
  Panel := TPanel.Create(Form);
  Panel.Parent := Form.MainPanel;
  Panel.Align := alBottom;
  Panel.Height := 78;
  Panel.BevelOuter := bvNone;
  LabelText := TNewStaticText.Create(Panel);
  LabelText.Parent := Panel;
  LabelText.Left := 16; LabelText.Top := 8; LabelText.Width := Panel.Width - 32;
  LabelText.Caption := 'Aila Studio local data and logs are stored in the installation folder (data and logs).';
  LabelText.AutoSize := True;
  DeleteUserDataCheckBox := TNewCheckBox.Create(Panel);
  DeleteUserDataCheckBox.Parent := Panel;
  DeleteUserDataCheckBox.Left := 16; DeleteUserDataCheckBox.Top := 36; DeleteUserDataCheckBox.Width := Panel.Width - 32;
  DeleteUserDataCheckBox.Caption := 'Also delete local data and logs [unchecked keeps them]';
  DeleteUserDataCheckBox.Checked := False;
  DeleteUserDataChecked := False;
end;
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then begin
    if (not UninstallSilent) and (DeleteUserDataCheckBox <> nil) then DeleteUserDataChecked := DeleteUserDataCheckBox.Checked;
  end else if CurUninstallStep = usPostUninstall then begin
    if ShouldDeleteUserDataAtUninstall or ((not UninstallSilent) and DeleteUserDataChecked) then begin
      Log('Aila Studio: deleting local data and logs by explicit opt-in'); DeleteAilaStudioUserData();
    end else Log('Aila Studio: preserving local data and logs');
  end;
end;

