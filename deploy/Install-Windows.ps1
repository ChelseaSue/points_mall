param(
    [string]$Distribution = 'Ubuntu-24.04',
    [string]$ProjectPath = '/home/alfnoso/projects/points_mall',
    [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$taskName = 'Family Points Shop'
$installDir = Join-Path $env:LOCALAPPDATA 'FamilyPointsShop'
$wslExe = Join-Path $env:SystemRoot 'System32\wsl.exe'
$owner = [Security.Principal.WindowsIdentity]::GetCurrent().Name

if ($Uninstall) {
    if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
        Stop-ScheduledTask -TaskName $taskName
        Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    }
    & $wslExe -d $Distribution --cd $ProjectPath --exec /bin/bash deploy/run.sh --stop
    return
}

if ($Distribution -match '[\r\n"]' -or $ProjectPath -notmatch '^/[^"\r\n]+$') {
    throw 'Invalid WSL distribution name or project path.'
}

& $wslExe -d $Distribution --cd $ProjectPath --exec /usr/bin/test -f node_modules/express/package.json
if ($LASTEXITCODE -ne 0) { throw 'Install the project dependencies in WSL first.' }
& $wslExe -d $Distribution --cd $ProjectPath --exec /usr/bin/test -f data/mall.sqlite
if ($LASTEXITCODE -ne 0) { throw 'Run npm run setup in WSL first.' }

New-Item -ItemType Directory -Path $installDir -Force | Out-Null
$scriptPath = Join-Path $installDir 'Start-Mall.ps1'
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Start-Mall.ps1') -Destination $scriptPath -Force
. (Join-Path $PSScriptRoot 'New-HiddenTaskAction.ps1')
$command = '& {0} -Distribution {1} -ProjectPath {2}' -f (ConvertTo-PowerShellLiteral $scriptPath),
    (ConvertTo-PowerShellLiteral $Distribution), (ConvertTo-PowerShellLiteral $ProjectPath)
$action = New-HiddenTaskAction $command
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $owner
$principal = New-ScheduledTaskPrincipal -UserId $owner -LogonType Interactive -RunLevel Limited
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
Write-Output 'The Family Points Shop login task is installed.'
