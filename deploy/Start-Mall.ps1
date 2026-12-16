param(
    [Parameter(Mandatory = $true)][string]$Distribution,
    [Parameter(Mandatory = $true)][string]$ProjectPath
)

$wslExe = Join-Path $env:SystemRoot 'System32\wsl.exe'
while ($true) {
    & $wslExe -d $Distribution --cd $ProjectPath --exec /bin/bash deploy/run.sh
    Start-Sleep -Seconds 5
}
