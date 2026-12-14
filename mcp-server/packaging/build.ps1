param(
    [Parameter(Mandatory = $true)][string]$OutputDirectory,
    [Parameter(Mandatory = $true)][string]$NodeDirectory,
    [Parameter(Mandatory = $true)][ValidateRange(1,65535)][int]$BuildNumber,
    [string]$ChineseFile,
    [string]$Compiler = "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe"
)
$ErrorActionPreference = 'Stop'
$server = Split-Path -Parent $PSScriptRoot
$version = (Get-Content -LiteralPath (Join-Path (Split-Path -Parent $server) 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
$output = (New-Item -ItemType Directory -Path $OutputDirectory -Force).FullName
$stage = Join-Path $env:TEMP ('bookmarks-' + [guid]::NewGuid().ToString('N'))
$payload = Join-Path $stage 'host'
$connector = Join-Path $stage 'connector'
$publish = Join-Path $payload 'native-host\publish'
New-Item -ItemType Directory -Path $publish,$connector,(Join-Path $payload 'src') -Force | Out-Null
Write-Output "Build directory: $stage"
foreach ($directory in $payload,$connector) {
    Copy-Item -LiteralPath (Join-Path $NodeDirectory 'node.exe') -Destination $directory
    Copy-Item -LiteralPath (Join-Path $NodeDirectory 'LICENSE') -Destination (Join-Path $directory 'NODE-LICENSE.txt')
}
foreach ($file in 'connector.mjs','setup.cmd','README.md') {
    Copy-Item -LiteralPath (Join-Path $server "connector\$file") -Destination $connector
}
foreach ($file in 'server.mjs','protocol.mjs','lan.mjs') {
    Copy-Item -LiteralPath (Join-Path $server "src\$file") -Destination (Join-Path $payload 'src')
}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'configure.mjs') -Destination $payload
& (Join-Path $NodeDirectory 'node.exe') (Join-Path $PSScriptRoot 'copy-dependencies.mjs') $payload
if ($LASTEXITCODE -ne 0) { throw 'MCP dependencies missing' }
dotnet publish (Join-Path $server 'native-host\ReMarks.NativeHost.csproj') -c Release -r win-x64 --self-contained true -p:NuGetAudit=false -p:DebugType=None -p:DebugSymbols=false -o $publish
if ($LASTEXITCODE -ne 0) { throw 'Host publish failed' }
foreach ($file in 'LICENSE.txt','ThirdPartyNotices.txt') {
    Copy-Item -LiteralPath (Join-Path (Split-Path -Parent (Get-Command dotnet.exe).Source) $file) -Destination (Join-Path $payload "DOTNET-$file")
}
if (Get-ChildItem -LiteralPath $stage -Recurse -Force | Where-Object { $_.Name -match '^(paired-profile|profile-path|local-config|host-manifest|lan-state-|\.env)' }) { throw 'Unexpected local state in build' }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($connector,(Join-Path $output 'richkobe-Bookmarks-Connector.zip'))
$options = @('/Q',"/O$output","/DPayload=$payload","/DVersion=$version","/DBuildNumber=$BuildNumber")
if ($ChineseFile) { $options += "/DChineseFile=$((Resolve-Path -LiteralPath $ChineseFile).Path)" }
& $Compiler @options (Join-Path $PSScriptRoot 'host.iss')
if ($LASTEXITCODE -ne 0) { throw 'Inno Setup compilation failed' }
