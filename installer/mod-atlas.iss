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

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then SetOnPath(True);
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usPostUninstall then SetOnPath(False);
end;
