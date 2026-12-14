#define HostKey "Software\Microsoft\Edge\NativeMessagingHosts\com.remarks.bookmarks_mcp"
#define Registration "Software\richkobe\BookmarksMCP"
#define HostManifest "{app}\native-host\publish\host-manifest.json"
[Setup]
AppId=richkobe.BookmarksMCP
AppName=richkobe Bookmarks MCP
AppVersion={#Version}
VersionInfoVersion={#Version}.{#BuildNumber}
AppPublisher=richkobe
DefaultDirName={localappdata}\Programs\richkobe Bookmarks MCP
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
WizardStyle=modern
DisableProgramGroupPage=yes
OutputBaseFilename=richkobe-Bookmarks-MCP-Setup
Compression=lzma2/fast
SolidCompression=yes
UninstallDisplayIcon={app}\native-host\publish\remarks-mcp-native-host.exe
CloseApplications=no
RestartApplications=no

[Languages]
#ifdef ChineseFile
Name: "chinesesimp"; MessagesFile: "{#ChineseFile}"
#endif
Name: "english"; MessagesFile: "compiler:Default.isl"

[Files]
Source: "{#Payload}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[UninstallDelete]
Type: files; Name: "{app}\native-host\publish\local-config.json"
Type: files; Name: "{app}\native-host\publish\profile-path.txt"
Type: files; Name: "{app}\src\profile-path.txt"
Type: files; Name: "{#HostManifest}"

[Code]
procedure CurStepChanged(CurStep: TSetupStep);
var
  Previous: String;
  ExitCode: Integer;
begin
  if CurStep <> ssPostInstall then exit;
  if not RegQueryStringValue(HKCU, '{#HostKey}', '', Previous) then Previous := '';
  if (Pos('"', Previous) > 0) or not Exec(ExpandConstant('{app}\node.exe'), '"' + ExpandConstant('{app}\configure.mjs') + '" "' + Previous + '"', ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, ExitCode) or (ExitCode <> 0) then
    RaiseException('Cannot register the MCP host. Check the previous Edge installation and extension ID.');
  if CompareText(Previous, ExpandConstant('{#HostManifest}')) <> 0 then
    if not RegWriteStringValue(HKCU, '{#Registration}', 'PreviousManifest', Previous) then RaiseException('Cannot preserve previous registration.');
  if not RegWriteStringValue(HKCU, '{#HostKey}', '', ExpandConstant('{#HostManifest}')) then RaiseException('Unable to register the Edge host.');
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Current, Previous: String;
begin
  if CurUninstallStep <> usUninstall then exit;
  if RegQueryStringValue(HKCU, '{#HostKey}', '', Current) and (CompareText(Current, ExpandConstant('{#HostManifest}')) = 0) then begin
    if RegQueryStringValue(HKCU, '{#Registration}', 'PreviousManifest', Previous) and FileExists(Previous) then
      RegWriteStringValue(HKCU, '{#HostKey}', '', Previous)
    else begin
      RegDeleteValue(HKCU, '{#HostKey}', '');
      RegDeleteKeyIfEmpty(HKCU, '{#HostKey}');
    end;
  end;
  RegDeleteValue(HKCU, '{#Registration}', 'PreviousManifest');
  RegDeleteKeyIfEmpty(HKCU, '{#Registration}');
end;
