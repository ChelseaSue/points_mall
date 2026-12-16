param([switch]$Once, [switch]$Remove)

$ErrorActionPreference = 'Stop'
$netsh = Join-Path $env:SystemRoot 'System32\netsh.exe'
$name = 'FamilyPointsShop-LAN'
$config = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'lan.json') -Raw | ConvertFrom-Json
$allowedProfiles = @($config.ProfileNames) + @($config.ProfileName)
$statePath = Join-Path $PSScriptRoot 'lan-state.json'
$logPath = Join-Path $PSScriptRoot 'lan.log'

function Write-LanLog([string]$Message) {
    if ((Test-Path -LiteralPath $logPath) -and (Get-Item -LiteralPath $logPath).Length -gt 1MB) {
        Move-Item -LiteralPath $logPath -Destination ($logPath + '.1') -Force
    }
    Add-Content -LiteralPath $logPath -Value ('{0:o} {1}' -f (Get-Date), $Message)
}

function Read-LanState {
    if (Test-Path -LiteralPath $statePath) {
        Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
    }
}

function Remove-ManagedForward {
    Get-NetFirewallRule -Name $name -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    $stored = Read-LanState
    if ($stored) {
        $previousIP = $stored.IPAddress
        $expected = '^\s*' + [regex]::Escape($previousIP) + '\s+8765\s+127\.0\.0\.1\s+8766\s*$'
        if ((& $netsh interface portproxy show v4tov4) -match $expected) {
            & $netsh interface portproxy delete v4tov4 "listenaddress=$previousIP" 'listenport=8765' | Out-Null
            if ($LASTEXITCODE -ne 0) { throw "Could not remove the managed forward for $previousIP." }
        }
        Remove-Item -LiteralPath $statePath
    }
}

function Get-Subnet([string]$Address, [int]$PrefixLength) {
    $bytes = [Net.IPAddress]::Parse($Address).GetAddressBytes()
    for ($index = 0; $index -lt 4; $index++) {
        $bits = [Math]::Max(0, [Math]::Min(8, $PrefixLength - 8 * $index))
        $mask = 256 - [Math]::Pow(2, 8 - $bits)
        $bytes[$index] = $bytes[$index] -band [int]$mask
    }
    return (([Net.IPAddress]::new($bytes)).ToString() + '/' + $PrefixLength)
}

function Test-LanListener([string]$Address) {
    return [bool](Get-NetTCPConnection -LocalAddress $Address -LocalPort 8765 -State Listen -ErrorAction SilentlyContinue)
}

function Sync-Lan {
    $profile = Get-NetConnectionProfile -InterfaceAlias $config.InterfaceAlias -ErrorAction SilentlyContinue
    $address = $null
    if ($profile -and $profile.Name -in $allowedProfiles) {
        $address = Get-NetIPAddress -InterfaceAlias $config.InterfaceAlias -AddressFamily IPv4 -AddressState Preferred -ErrorAction SilentlyContinue |
            Where-Object { $_.IPAddress -match '^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)' -and $_.PrefixLength -ge 16 } |
            Select-Object -First 1
    }
    $previous = Read-LanState
    if (!$address) {
        if ($previous) {
            Remove-ManagedForward
            Write-LanLog 'Removed the forward because the configured home Wi-Fi is unavailable.'
        }
        return
    }

    $ip = $address.IPAddress
    $subnet = Get-Subnet $ip $address.PrefixLength
    $listing = & $netsh interface portproxy show v4tov4
    $binding = '^\s*' + [regex]::Escape($ip) + '\s+8765\s+'
    $forward = $binding + '127\.0\.0\.1\s+8766\s*$'
    $rule = Get-NetFirewallRule -Name $name -ErrorAction SilentlyContinue
    if ($previous.IPAddress -eq $ip -and $previous.Subnet -eq $subnet -and $rule.Enabled -eq 'True' -and
        ($listing -match $forward) -and (Test-LanListener $ip)) {
        return
    }
    if (($listing -match $binding) -and ($previous.IPAddress -ne $ip -or !($listing -match $forward))) {
        throw "An unrelated port proxy already listens on $ip port 8765."
    }

    Remove-ManagedForward
    $ruleArgs = @{
        Name = $name
        DisplayName = 'Family Points Shop (home Wi-Fi)'
        Direction = 'Inbound'
        Action = 'Allow'
        Protocol = 'TCP'
        LocalPort = 8765
        LocalAddress = $ip
        RemoteAddress = $subnet
        InterfaceAlias = $config.InterfaceAlias
        Profile = 'Any'
    }
    @{ IPAddress = $ip; Subnet = $subnet } | ConvertTo-Json | Set-Content -LiteralPath $statePath -Encoding Ascii
    try {
        New-NetFirewallRule @ruleArgs | Out-Null
        $output = & $netsh interface portproxy add v4tov4 "listenaddress=$ip" 'listenport=8765' 'connectaddress=127.0.0.1' 'connectport=8766' 'protocol=tcp'
        if ($LASTEXITCODE -ne 0) { throw ($output -join ' ') }
        for ($attempt = 0; $attempt -lt 5 -and !(Test-LanListener $ip); $attempt++) {
            Start-Sleep -Milliseconds 400
        }
        if (!(Test-LanListener $ip)) { throw "Windows did not start listening on ${ip}:8765." }
    } catch {
        Remove-ManagedForward
        throw
    }
    Write-LanLog "Forwarding http://${ip}:8765 for $subnet."
}

if ($Remove) { Remove-ManagedForward; return }
if ($Once) { Sync-Lan; return }
while ($true) {
    try { Sync-Lan } catch { Write-LanLog $_.Exception.Message }
    Start-Sleep -Seconds 30
}
