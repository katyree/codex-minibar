# Registers the Muse extension's native messaging host for the current Windows user.
param(
    [string]$MinibarPath = (Join-Path $env:LOCALAPPDATA 'Codex Minibar\codex-minibar.exe'),
    [switch]$Remove
)

$ErrorActionPreference = 'Stop'
$hostName = 'com.katyree.codex_minibar_muse'
$hostKey = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName"
$hostDir = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Codex Minibar\Chrome'
$hostManifest = Join-Path $hostDir "$hostName.json"

if ($Remove) {
    $registeredHost = Get-Item -LiteralPath $hostKey -ErrorAction SilentlyContinue
    if ($registeredHost -and $registeredHost.GetValue('') -eq $hostManifest) {
        Remove-Item -LiteralPath $hostKey
    }
    Write-Host 'Muse Chrome connection removed from Minibar.'
    return
}

$executable = Get-Item -LiteralPath $MinibarPath
if ($executable.PSIsContainer -or $executable.Name -ne 'codex-minibar.exe') {
    throw 'Choose the installed codex-minibar.exe with -MinibarPath.'
}

# Chrome derives the unpacked extension ID from the public manifest key.
$extensionManifest = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'manifest.json') -Raw |
    ConvertFrom-Json
$publicKey = [Convert]::FromBase64String($extensionManifest.key)
$extensionId = -join ([Security.Cryptography.SHA256]::Create().ComputeHash($publicKey)[0..15] |
    ForEach-Object { [char](97 + ($_ -shr 4)); [char](97 + ($_ -band 15)) })
if ($extensionId -ne 'cbkmeoeeicekkfbmlmihpmoomdkgkbfd') {
    throw 'The Muse extension does not have the expected Chrome ID.'
}

New-Item -ItemType Directory -Path $hostDir -Force | Out-Null
$config = [ordered]@{
    name = $hostName
    description = 'Codex Minibar Muse quota bridge'
    path = $executable.FullName
    type = 'stdio'
    allowed_origins = @("chrome-extension://$extensionId/")
}
[IO.File]::WriteAllText($hostManifest, ($config | ConvertTo-Json))
New-Item -Path $hostKey -Force | Out-Null
Set-Item -LiteralPath $hostKey -Value $hostManifest
Write-Host 'Muse Chrome connection registered. In your signed-in Chrome profile, click Connect to Minibar.'
