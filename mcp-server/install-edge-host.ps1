param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[a-p]{32}$')]
    [string]$ExtensionId,
    [switch]$NoRegister
)

$ErrorActionPreference = 'Stop'
$projectRoot = $PSScriptRoot
$hostProject = Join-Path $projectRoot 'native-host\ReMarks.NativeHost.csproj'
$publishDirectory = Join-Path $projectRoot $(if ($NoRegister) { 'native-host\bin\staging' } else { 'native-host\publish' })
$hostExecutable = Join-Path $publishDirectory 'remarks-mcp-native-host.exe'
$hostManifest = Join-Path $publishDirectory 'host-manifest.json'
$clientConfig = Join-Path $publishDirectory 'local-config.json'
$nodePath = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$serverPath = (Resolve-Path -LiteralPath (Join-Path $projectRoot 'src\server.mjs')).Path
$registryPath = 'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.remarks.bookmarks_mcp'

if (-not (Test-Path -LiteralPath $hostProject)) {
    throw "Native host project was not found: $hostProject"
}

if (-not $NoRegister -and (Test-Path -LiteralPath $registryPath)) {
    $existingManifest = (Get-Item -LiteralPath $registryPath).GetValue('')
    if ($existingManifest -ne $hostManifest) {
        throw "The richkobe Bookmarks MCP Native Messaging registration already points elsewhere."
    }
}

Push-Location -LiteralPath (Split-Path -LiteralPath $hostProject)
try {
    dotnet publish --configuration Release --self-contained false --output $publishDirectory
    if ($LASTEXITCODE -ne 0) {
        throw "dotnet publish failed with exit code $LASTEXITCODE"
    }
}
finally {
    Pop-Location
}
if (-not (Test-Path -LiteralPath $hostExecutable)) {
    throw "Published Native Messaging executable was not found: $hostExecutable"
}

$configJson = ConvertTo-Json -InputObject ([ordered]@{command=$nodePath;args=@($serverPath)})
[System.IO.File]::WriteAllText("$clientConfig.tmp", $configJson, [System.Text.UTF8Encoding]::new($false))
if (Test-Path -LiteralPath $clientConfig) {
    [System.IO.File]::Replace("$clientConfig.tmp", $clientConfig, "$clientConfig.bak")
}
else {
    [System.IO.File]::Move("$clientConfig.tmp", $clientConfig)
}

$edgeOrigin = "chrome-extension://$ExtensionId/"
$manifest = [ordered]@{
    name = 'com.remarks.bookmarks_mcp'
    description = 'richkobe Bookmarks local MCP bridge'
    path = $hostExecutable
    type = 'stdio'
    allowed_origins = @($edgeOrigin)
}
$manifestJson = ConvertTo-Json -InputObject $manifest -Depth 5
$stagedManifest = "$hostManifest.tmp"
[System.IO.File]::WriteAllText($stagedManifest, $manifestJson, [System.Text.UTF8Encoding]::new($false))
if (Test-Path -LiteralPath $hostManifest) {
    [System.IO.File]::Replace($stagedManifest, $hostManifest, "$hostManifest.bak")
}
else {
    [System.IO.File]::Move($stagedManifest, $hostManifest)
}
if ($NoRegister) {
    Write-Output "Staged without registering: $hostManifest"
    return
}
if (-not (Test-Path -LiteralPath $registryPath)) {
    New-Item -Path $registryPath -Force | Out-Null
}
Set-Item -LiteralPath $registryPath -Value $hostManifest

Write-Output "Registered richkobe Bookmarks Native Messaging host for Edge extension $ExtensionId."
Write-Output "Host manifest: $hostManifest"
Write-Output "Enable MCP in richkobe Bookmarks to pair the first Edge profile automatically."
