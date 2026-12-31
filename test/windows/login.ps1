# A real sign-in, sign-out and second sign-in of a plain account on this machine, over its own Remote Desktop.
param([string]$Bun)
$ErrorActionPreference = 'Continue'
$pass = 'Qz9!vK2#' + [guid]::NewGuid().ToString('N').Substring(0, 10)
$null = New-LocalUser -Name plain -Password (ConvertTo-SecureString $pass -AsPlainText -Force) -PasswordNeverExpires
Add-LocalGroupMember -SID S-1-5-32-545 -Member plain; Add-LocalGroupMember -SID S-1-5-32-555 -Member plain
Set-ItemProperty 'HKLM:\System\CurrentControlSet\Control\Terminal Server' fDenyTSConnections 0
Set-ItemProperty 'HKLM:\System\CurrentControlSet\Control\Terminal Server\WinStations\RDP-Tcp' UserAuthentication 0
Set-ItemProperty 'HKLM:\System\CurrentControlSet\Control\Terminal Server\WinStations\RDP-Tcp' SecurityLayer 0
$null = New-Item 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\OOBE' -Force; Set-ItemProperty 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\OOBE' DisablePrivacyExperience 1
Set-Service TermService -StartupType Manual; Start-Service TermService
"me: $(whoami), session $((Get-Process -Id $PID).SessionId)"; query session
$dir = 'C:\t'; $null = New-Item -ItemType Directory -Force $dir; icacls $dir /grant '*S-1-5-32-545:(OI)(CI)M' | Out-Null
Copy-Item $Bun "$dir\bun.exe"
@'
import { appendFileSync } from 'node:fs';
const say = t => appendFileSync('C:\\t\\' + process.argv[2] + '.log', new Date().toISOString() + ' ' + process.pid + ' ' + t + '\n');
say('start by ' + process.argv[2] + ' PATH ' + (process.env.PATH ?? '').length + ' profile ' + process.env.USERPROFILE);
for (const s of ['SIGHUP', 'SIGTERM', 'SIGINT', 'SIGBREAK']) process.on(s, () => say(s));
process.on('exit', c => say('exit ' + c));
setInterval(() => say('alive'), 1000);
'@ | Set-Content "$dir\p.mjs"
[IO.File]::WriteAllText("$dir\w.js", 'new ActiveXObject("WScript.Shell").Run("\"C:\\t\\bun.exe\" \"C:\\t\\p.mjs\" wscript", 0, false);', [Text.Encoding]::Unicode)
@'
$k = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
Set-ItemProperty $k a1 'C:\Windows\System32\wscript.exe //B //Nologo //E:JScript "C:\t\w.js"'
Set-ItemProperty $k a2 'C:\Windows\System32\conhost.exe --headless "C:\t\bun.exe" "C:\t\p.mjs" conhost'
Set-ItemProperty $k a3 'C:\t\bun.exe C:\t\p.mjs plainkey'
'@ | Set-Content "$dir\keys.ps1"
$cred = [pscredential]::new("$env:COMPUTERNAME\plain", (ConvertTo-SecureString $pass -AsPlainText -Force))
$p = Start-Process powershell.exe -Credential $cred -LoadUserProfile -WorkingDirectory C:\t -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File C:\t\keys.ps1' -Wait -PassThru; "keys: $($p.ExitCode)"
cmdkey /generic:TERMSRV/127.0.0.2 "/user:$env:COMPUTERNAME\plain" "/pass:$pass" | Out-Null
$null = New-Item 'HKCU:\Software\Microsoft\Terminal Server Client' -Force; Set-ItemProperty 'HKCU:\Software\Microsoft\Terminal Server Client' AuthenticationLevelOverride 0 -Type DWord
@"
full address:s:127.0.0.2
username:s:$env:COMPUTERNAME\plain
authentication level:i:0
prompt for credentials:i:0
enablecredsspsupport:i:0
desktopwidth:i:1024
desktopheight:i:700
"@ | Set-Content "$dir\x.rdp"
function Session { foreach ($l in (query session 2>$null)) { if ($l -match '\splain\s+(\d+)') { return $Matches[1] } } }
function Shot($name) { Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $b = [Windows.Forms.Screen]::PrimaryScreen.Bounds; $i = [Drawing.Bitmap]::new($b.Width, $b.Height); try { [Drawing.Graphics]::FromImage($i).CopyFromScreen(0, 0, 0, 0, $i.Size); $i.Save("$dir\$name.png") } catch { "shot: $_" } }
foreach ($round in 1, 2) {
  "--- sign-in $round"; $client = Start-Process mstsc.exe "$dir\x.rdp" -PassThru
  foreach ($n in 1..45) { Start-Sleep 1; if ((Session) -and (Test-Path "$dir\plainkey.log") -and $n -gt 25) { break } }
  Shot "in$round"; query session
  Get-Process -IncludeUserName -ErrorAction SilentlyContinue | Where-Object UserName -like '*\plain' | ForEach-Object { "$($_.Id) $($_.ProcessName) s$($_.SessionId) window '$($_.MainWindowTitle)'" }
  Get-ChildItem $dir\*.log | ForEach-Object { "== $($_.Name)"; Get-Content $_ | Where-Object { $_ -notmatch 'alive' } }
  $id = Session; if ($id) { "--- sign-out $id"; logoff $id; foreach ($n in 1..20) { Start-Sleep 1; if (-not (Session)) { break } }; "gone after $n s" }
  Stop-Process $client -ErrorAction SilentlyContinue; Start-Sleep 3
  Get-ChildItem $dir\*.log | ForEach-Object { "== $($_.Name)"; Get-Content $_ -Tail 3 }
  "left: " + (Get-Process bun -ErrorAction SilentlyContinue).Count
}
