param([int]$Port = 8000)
# Starts the Seep game server. Everyone must be on the same Wi-Fi/network as this computer.
$src = Get-Content (Join-Path $PSScriptRoot 'server.cs') -Raw
Add-Type -TypeDefinition $src -ReferencedAssemblies System.dll
Write-Host ""
Write-Host "Seep server running. Keep this window open. Press Ctrl+C to stop." -ForegroundColor Green
Write-Host "Host opens:      http://localhost:$Port"
foreach ($ip in [SeepServer]::LanAddresses()) { Write-Host "Players open:    http://${ip}:$Port" }
Write-Host ""
Write-Host "If phones cannot connect, allow the firewall prompt (Private networks), or run once as admin:"
Write-Host "  New-NetFirewallRule -DisplayName 'Seep' -Direction Inbound -Protocol TCP -LocalPort $Port -Action Allow -Profile Private"
Write-Host ""
[SeepServer]::Run($Port, $PSScriptRoot)
