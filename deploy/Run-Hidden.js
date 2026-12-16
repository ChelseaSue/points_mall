if (WScript.Arguments.length !== 1) {
    WScript.Quit(2);
}

var encodedCommand = WScript.Arguments.Item(0);
if (!/^[a-z0-9+/]+={0,2}$/i.test(encodedCommand)) {
    WScript.Quit(2);
}

var shell = new ActiveXObject("WScript.Shell");
var powershell = shell.ExpandEnvironmentStrings("%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
var command = '"' + powershell + '" -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ' + encodedCommand;
WScript.Quit(shell.Run(command, 0, true));
