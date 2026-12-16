function New-HiddenTaskAction([string]$Command) {
    $installDir = Join-Path $env:LOCALAPPDATA 'FamilyPointsShop'
    New-Item -ItemType Directory -Path $installDir -Force | Out-Null
    $launcher = Join-Path $installDir 'Run-Hidden.js'
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Run-Hidden.js') -Destination $launcher -Force
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($Command))
    $wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
    New-ScheduledTaskAction -Execute $wscript -Argument ('//B //NoLogo "{0}" {1}' -f $launcher, $encoded)
}

function ConvertTo-PowerShellLiteral([string]$Value) {
    "'" + $Value.Replace("'", "''") + "'"
}
