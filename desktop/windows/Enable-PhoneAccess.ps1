# Run from the packaged application folder in an Administrator PowerShell.
# Opens only the HTTPS phone port, for this bundled runtime, on Private networks.
$ErrorActionPreference = 'Stop'
$settings = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'launcher.json') -Raw | ConvertFrom-Json
$runtime = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'runtime/node.exe')).Path
$phonePort = [int]$settings.Port + 1
if ($phonePort -lt 1024 -or $phonePort -gt 65535) { throw 'Invalid phone port.' }
$name = 'VaultSpace-Phone-HTTPS-' + $phonePort
if (Get-NetFirewallRule -Name $name -ErrorAction SilentlyContinue) {
    Set-NetFirewallRule -Name $name -Enabled True -Profile Private -Action Allow -Direction Inbound
    Get-NetFirewallRule -Name $name | Get-NetFirewallApplicationFilter | Set-NetFirewallApplicationFilter -Program $runtime
} else {
    New-NetFirewallRule -Name $name -DisplayName 'VaultSpace phone access (private Wi-Fi only)' -Direction Inbound -Action Allow -Protocol TCP -LocalPort $phonePort -Program $runtime -Profile Private -RemoteAddress LocalSubnet | Out-Null
}
Write-Host "Phone HTTPS port $phonePort is allowed only on Private networks and only from your local subnet."
Write-Host 'Mark your trusted home Wi-Fi as Private in Windows Settings. Public Wi-Fi remains blocked by this rule.'
