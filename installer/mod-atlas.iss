; Windows installer for the standalone build. Compile with: iscc /DVersion=x.y.z installer\mod-atlas.iss
; Per user, no administrator rights. Same folder as the script installer, which it replaces.
#ifndef Version
  #define Version "0.0.0"
#endif

[Setup]
AppId={{6E1B6B0E-5B0C-4C57-9B1E-2F7E4F0A9D31}
AppName=Mod Atlas
AppVersion={#Version}
AppPublisher=BrodXI
AppPublisherURL=https://github.com/BrodXI/ModAtlasMCP
DefaultDirName={localappdata}\Programs\ModAtlas
DisableProgramGroupPage=yes
DisableDirPage=auto
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputDir=..\build
OutputBaseFilename=ModAtlas-Setup-{#Version}
SetupIconFile=mod-atlas.ico
UninstallDisplayIcon={app}\mod-atlas.ico
LicenseFile=..\LICENSE
WizardStyle=modern
; The two programs are nearly identical, so one large solid block stores the runtime once.
Compression=lzma2/ultra64
SolidCompression=yes
LZMADictionarySize=131072
ChangesEnvironment=yes
CloseApplications=yes
RestartApplications=no

[Tasks]
Name: desktopicon; Description: "Create a desktop shortcut"

[InstallDelete]
; Left behind by the script installer, which ran on a separate Node.
Type: filesandordirs; Name: "{app}\dist"
Type: filesandordirs; Name: "{app}\node"
Type: filesandordirs; Name: "{app}\installer"
Type: filesandordirs; Name: "{app}\docs"
Type: files; Name: "{app}\mod-atlas.cmd"
Type: files; Name: "{userprograms}\Mod Atlas settings.lnk"

[Files]
Source: "..\build\app\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion

[Icons]
Name: "{userprograms}\Mod Atlas"; Filename: "{app}\Mod Atlas.exe"; IconFilename: "{app}\mod-atlas.ico"
Name: "{userdesktop}\Mod Atlas"; Filename: "{app}\Mod Atlas.exe"; IconFilename: "{app}\mod-atlas.ico"; Tasks: desktopicon

[Run]
Filename: "{app}\mod-atlas.exe"; Parameters: "configure"; StatusMsg: "Connecting your AI apps..."; Flags: runhidden
Filename: "{app}\Mod Atlas.exe"; Description: "Open Mod Atlas"; Flags: postinstall nowait skipifsilent

[UninstallRun]
Filename: "{app}\mod-atlas.exe"; Parameters: "unconfigure"; Flags: runhidden; RunOnceId: "unconfigure"

[Code]
{ "mod-atlas" works in a new terminal, as it does after the script installer. }
procedure SetOnPath(Add: Boolean);
var
  Path, Dir: String;
  P: Integer;
begin
  Dir := ExpandConstant('{app}');
  if not RegQueryStringValue(HKCU, 'Environment', 'Path', Path) then Path := '';
  P := Pos(';' + Uppercase(Dir) + ';', ';' + Uppercase(Path) + ';');
  if Add and (P = 0) then
  begin
    if (Path <> '') and (Path[Length(Path)] <> ';') then Path := Path + ';';
    RegWriteExpandStringValue(HKCU, 'Environment', 'Path', Path + Dir);
  end
  else if (not Add) and (P > 0) then
  begin
    Delete(Path, P, Length(Dir) + 1);
    RegWriteExpandStringValue(HKCU, 'Environment', 'Path', Path);
  end;
end;

{ Run over an existing install, the wizard starts by offering Update or Uninstall, as a Windows Installer package does. }
const
  UninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{6E1B6B0E-5B0C-4C57-9B1E-2F7E4F0A9D31}_is1';
var
  ChoicePage: TInputOptionWizardPage;
  Leaving: Boolean;

function InstalledVersion: String;
begin
  if not RegQueryStringValue(HKCU, UninstallKey, 'DisplayVersion', Result) then Result := '';
end;

{ 1 when this setup is newer than the installed copy, 0 when it is the same, -1 when it is older. }
function Direction: Integer;
var
  Old, New: Int64;
begin
  Result := 1;
  if StrToVersion(InstalledVersion, Old) and StrToVersion('{#Version}', New) then
    Result := ComparePackedVersion(New, Old);
end;

function ActionName: String;
begin
  if Direction > 0 then Result := 'Update'
  else if Direction = 0 then Result := 'Repair'
  else Result := 'Downgrade';
end;

function InitializeSetup: Boolean;
begin
  { An unattended run never replaces a newer copy with an older one. }
  Result := not (WizardSilent and (InstalledVersion <> '') and (Direction < 0));
end;

procedure InitializeWizard;
var
  First: String;
begin
  if InstalledVersion = '' then exit;
  WizardForm.Caption := ActionName + ' Mod Atlas';
  ChoicePage := CreateInputOptionPage(wpWelcome, 'Mod Atlas is already installed',
    'Installed version: ' + InstalledVersion + '.   This setup: {#Version}.',
    'Choose what to do, then click Next. Your keys, settings and packs are kept either way.', True, False);
  if Direction > 0 then First := 'Update to version {#Version}'
  else if Direction = 0 then First := 'Repair: install version {#Version} again'
  else First := 'Replace the newer version with {#Version}';
  ChoicePage.Add(First);
  ChoicePage.Add('Uninstall Mod Atlas');
  ChoicePage.SelectedValueIndex := 0;
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  { The licence was accepted when Mod Atlas was first installed. }
  Result := (PageID = wpLicense) and (InstalledVersion <> '');
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  Uninstaller: String;
  Code: Integer;
begin
  Result := True;
  if (ChoicePage = nil) or (CurPageID <> ChoicePage.ID) or (ChoicePage.SelectedValueIndex <> 1) then exit;
  Result := False;
  if RegQueryStringValue(HKCU, UninstallKey, 'UninstallString', Uninstaller) and
     Exec(RemoveQuotes(Uninstaller), '', '', SW_SHOW, ewNoWait, Code) then
  begin
    Leaving := True;
    WizardForm.Close;
  end
  else
    MsgBox('Could not start the uninstaller. Use Windows Settings, then Apps.', mbError, MB_OK);
end;

procedure CancelButtonClick(CurPageID: Integer; var Cancel, Confirm: Boolean);
begin
  if Leaving then Confirm := False;
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if (CurPageID = wpReady) and (InstalledVersion <> '') then
  begin
    WizardForm.PageNameLabel.Caption := 'Ready to ' + Lowercase(ActionName);
    WizardForm.PageDescriptionLabel.Caption := 'Installed version ' + InstalledVersion + ', new version {#Version}. Your keys, settings and packs are kept.';
    WizardForm.NextButton.Caption := ActionName;
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then SetOnPath(True);
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usPostUninstall then SetOnPath(False);
end;
