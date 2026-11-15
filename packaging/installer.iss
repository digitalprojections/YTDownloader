; Inno Setup script for the YTDownloader Windows installer.
; Built by scripts/build-release.ps1, which passes /DAppVersion=... and /DSourceDir=dist\YTDownloader.
#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef SourceDir
  #define SourceDir "..\dist\YTDownloader"
#endif

[Setup]
AppId={{6F1C5B2A-8E4D-4C1B-9A7E-3D2F5B8C9E10}
AppName=YTDownloader
AppVersion={#AppVersion}
AppVerName=YTDownloader {#AppVersion}
AppPublisher=YTDownloader
; Per-user install into %LOCALAPPDATA%\Programs: no administrator prompt needed.
PrivilegesRequired=lowest
DefaultDirName={autopf}\YTDownloader
DisableProgramGroupPage=yes
DisableDirPage=yes
OutputDir=..\dist
OutputBaseFilename=YTDownloader-Setup-{#AppVersion}
Compression=lzma2/max
SolidCompression=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
WizardStyle=modern
UninstallDisplayIcon={app}\YTDownloader.exe
UninstallDisplayName=YTDownloader
CloseApplications=yes
RestartApplications=no

[Tasks]
Name: "desktopicon"; Description: "Create a &desktop shortcut"; GroupDescription: "Shortcuts:"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[InstallDelete]
; Upgrades replace the bundled runtime cleanly.
Type: filesandordirs; Name: "{app}\_internal"
Type: filesandordirs; Name: "{app}\bin"

[Icons]
Name: "{autoprograms}\YTDownloader"; Filename: "{app}\YTDownloader.exe"; Comment: "Download YouTube videos, MP3s, subtitles, and transcripts"
Name: "{autodesktop}\YTDownloader"; Filename: "{app}\YTDownloader.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\YTDownloader.exe"; Description: "Open YTDownloader now"; Flags: nowait postinstall skipifsilent

[UninstallRun]
Filename: "{sys}\taskkill.exe"; Parameters: "/IM YTDownloader.exe /T /F"; Flags: runhidden; RunOnceId: "StopYTDownloader"

[Messages]
FinishedLabel=YTDownloader is installed. It opens in your web browser; keep its small black window open while you use it, and close that window to quit.

[Code]
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  DataDir: String;
begin
  if CurUninstallStep = usPostUninstall then
  begin
    DataDir := ExpandConstant('{localappdata}\YTDownloader');
    if DirExists(DataDir) and not UninstallSilent then
      if MsgBox('Also delete YTDownloader settings, history, and downloaded speech models?' + #13#10 +
                'Your downloaded videos, audio, and transcripts are not affected.',
                mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
        DelTree(DataDir, True, True, True);
  end;
end;
