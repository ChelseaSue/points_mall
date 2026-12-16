param(
    [string]$Distribution = 'Ubuntu-24.04',
    [string]$ProjectPath = '/home/alfnoso/projects/points_mall',
    [string]$Client = '/home/alfnoso/Downloads/frp_0.72.0_linux_amd64/frpc',
    [string]$Config = '/home/alfnoso/Downloads/frp_0.72.0_linux_amd64/frpc.toml',
    [switch]$UpdateExisting
)

$ErrorActionPreference = 'Stop'
$wslExe = Join-Path $env:SystemRoot 'System32\wsl.exe'
$taskName = 'Family Points Shop FRP'
$owner = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$configDirectory = $Config.Substring(0, $Config.LastIndexOf('/') + 1)

& $wslExe -d $Distribution --exec /usr/bin/test -x $Client
if ($LASTEXITCODE -ne 0) { throw "FRPC executable not found: $Client" }
& $wslExe -d $Distribution --exec /usr/bin/test -r $Config
if ($LASTEXITCODE -ne 0) { throw "FRPC configuration not readable: $Config" }
& $wslExe -d $Distribution --exec /bin/bash -n "$ProjectPath/deploy/run-frpc.sh"
if ($LASTEXITCODE -ne 0) { throw 'The FRPC startup script failed its syntax check.' }
& $wslExe -d $Distribution --cd $configDirectory --exec $Client verify -c $Config
if ($LASTEXITCODE -ne 0) { throw 'FRPC rejected its configuration.' }

if ((Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) -and !$UpdateExisting) {
    throw "A task named '$taskName' already exists. Review it before installing again."
}

. (Join-Path $PSScriptRoot 'New-HiddenTaskAction.ps1')
$arguments = @('-d', $Distribution, '--cd', $configDirectory, '--exec', '/bin/bash',
    "$ProjectPath/deploy/run-frpc.sh", $Client, $Config)
$quotedArguments = ($arguments | ForEach-Object { ConvertTo-PowerShellLiteral $_ }) -join ' '
$command = '& ' + (ConvertTo-PowerShellLiteral $wslExe) + ' ' + $quotedArguments + '; exit $LASTEXITCODE'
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
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force:$UpdateExisting | Out-Null
Start-ScheduledTask -TaskName $taskName
Write-Output "Installed the Windows login task '$taskName'."
