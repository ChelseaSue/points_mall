param([string]$InterfaceAlias = 'WLAN', [switch]$Uninstall)

#Requires -RunAsAdministrator
$ErrorActionPreference = 'Stop'
$taskName = 'Family Points Shop LAN'
$installDir = Join-Path $env:ProgramFiles 'FamilyPointsShop'
$scriptPath = Join-Path $installDir 'Sync-Lan.ps1'
$owner = [Security.Principal.WindowsIdentity]::GetCurrent().Name

if ($Uninstall) {
    if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
        Stop-ScheduledTask -TaskName $taskName
        Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    }
    if (Test-Path -LiteralPath $scriptPath) { & $scriptPath -Remove }
    return
}

$profile = Get-NetConnectionProfile -InterfaceAlias $InterfaceAlias
if (!$profile.Name) { throw 'Connect to the home Wi-Fi before installing LAN access.' }
if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskName $taskName }
New-Item -ItemType Directory -Path $installDir -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Sync-Lan.ps1') -Destination $scriptPath -Force
$configPath = Join-Path $installDir 'lan.json'
$profiles = @($profile.Name)
if (Test-Path -LiteralPath $configPath) {
    $previousConfig = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
    if ($previousConfig.InterfaceAlias -eq $InterfaceAlias) {
        $profiles += @($previousConfig.ProfileName) + @($previousConfig.ProfileNames)
    }
}
@{ InterfaceAlias = $InterfaceAlias; ProfileNames = @($profiles | Where-Object { $_ } | Select-Object -Unique) } |
    ConvertTo-Json | Set-Content -LiteralPath $configPath -Encoding UTF8
& $scriptPath -Once
$actionArgs = '-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}"' -f $scriptPath
$action = New-ScheduledTaskAction -Execute (Join-Path $PSHOME 'powershell.exe') -Argument $actionArgs
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $owner
$principal = New-ScheduledTaskPrincipal -UserId $owner -LogonType Interactive -RunLevel Highest
$settingsArgs = @{
    ExecutionTimeLimit = [TimeSpan]::Zero
    AllowStartIfOnBatteries = $true
    DontStopIfGoingOnBatteries = $true
    StartWhenAvailable = $true
    MultipleInstances = 'IgnoreNew'
    RestartCount = 3
    RestartInterval = New-TimeSpan -Minutes 1
}
$settings = New-ScheduledTaskSettingsSet @settingsArgs
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $taskName
$installed = Get-Content -LiteralPath (Join-Path $installDir 'lan-state.json') -Raw | ConvertFrom-Json
Write-Output ('Open http://{0}:8765 on the home Wi-Fi.' -f $installed.IPAddress)
