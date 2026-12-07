param([switch]$NoOpen)

$ErrorActionPreference = 'Stop'
$settingsFolder = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'MAXMONEYSIX\AffiliateAnalytics'
$settingsPath = Join-Path $settingsFolder 'settings.json'
if (-not (Test-Path -LiteralPath $settingsPath -PathType Leaf)) {
  throw 'The private dashboard settings are missing. Install the collector credentials on this Windows account first.'
}

$localUrl = 'http://127.0.0.1:8796/'
$listeners = @(Get-NetTCPConnection -LocalPort 8796 -State Listen -ErrorAction SilentlyContinue)
if ($listeners.Count -gt 0) {
  $health = Invoke-RestMethod -Uri ($localUrl + 'api/health') -TimeoutSec 3
  if ($health.service -ne 'affiliate-analytics') {
    throw 'Port 8796 is already used by another service.'
  }
} else {
  $settings = Get-Content -Raw -LiteralPath $settingsPath | ConvertFrom-Json
  $encryptedToken = ConvertTo-SecureString $settings.encryptedReadToken
  $readCredentials = [Management.Automation.PSCredential]::new('dashboard-reader', $encryptedToken)
  try {
    $env:ANALYTICS_LOCAL_PORT = '8796'
    $env:ANALYTICS_REMOTE_URL = $settings.workerOrigin
    $env:ANALYTICS_REMOTE_READ_TOKEN = $readCredentials.GetNetworkCredential().Password
    $null = Start-Process -FilePath (Get-Command node.exe).Source -ArgumentList 'local-server.mjs' -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru
  } finally {
    Remove-Item Env:ANALYTICS_LOCAL_PORT,Env:ANALYTICS_REMOTE_URL,Env:ANALYTICS_REMOTE_READ_TOKEN -ErrorAction SilentlyContinue
  }
}
if (-not $NoOpen) { Start-Process $localUrl }
$localUrl
