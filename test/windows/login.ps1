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
foreach ($k in 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\RunOnce') { "$k : $((Get-Item $k).GetValueNames() | ForEach-Object { "$_ = $((Get-Item $k).GetValue($_))" })" }
Get-ChildItem 'C:\ProgramData\Microsoft\Windows\Start Menu\Programs\Startup' -Force | ForEach-Object Name
# What the image itself starts at sign-in is not under test, and one of them waits for a person.
foreach ($k in 'Run', 'RunOnce') { Get-Item "HKLM:\Software\Microsoft\Windows\CurrentVersion\$k" | Remove-ItemProperty -Name * -ErrorAction SilentlyContinue }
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
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
function Words { $root = [Windows.Automation.AutomationElement]::RootElement
  foreach ($w in $root.FindAll('Children', [Windows.Automation.Condition]::TrueCondition)) { if ((Get-Process -Id $w.Current.ProcessId -ErrorAction SilentlyContinue).ProcessName -notin 'mstsc', 'CredentialUIBroker', 'consent') { continue }
    "window '$($w.Current.Name)' $($w.Current.ClassName)"; foreach ($e in $w.FindAll('Descendants', [Windows.Automation.Condition]::TrueCondition)) { "  $($e.Current.ControlType.ProgrammaticName) '$($e.Current.Name)'" } } }
function AsPlain($line) { $q = Start-Process cmd.exe -Credential $cred -LoadUserProfile -WorkingDirectory C:\t -ArgumentList "/d /c $line > C:\t\asplain.txt 2>&1" -Wait -PassThru -WindowStyle Hidden; "as plain: $line -> $($q.ExitCode)"; Get-Content C:\t\asplain.txt }
AsPlain 'reg query HKCU\Software\Microsoft\Windows\CurrentVersion\Run'
AsPlain 'start /b C:\t\bun.exe C:\t\p.mjs direct'; Start-Sleep 3; Get-Content C:\t\direct.log -Tail 3
AsPlain 'reg query HKLM\Software\Microsoft\Windows\CurrentVersion\Policies\Explorer /s'
Stop-Process -Name bun -ErrorAction SilentlyContinue
foreach ($round in 1, 2) {
  "--- sign-in $round"; $client = Start-Process mstsc.exe "/v:127.0.0.2 /w:1024 /h:700" -PassThru
  foreach ($n in 1..75) { Start-Sleep 1; if ((Session) -and (Test-Path "$dir\plainkey.log") -and $n -gt 25) { break } }
  query session
  Get-Process -IncludeUserName -ErrorAction SilentlyContinue | Where-Object UserName -like '*\plain' | ForEach-Object { "$($_.Id) $($_.ProcessName) s$($_.SessionId) window '$($_.MainWindowTitle)'" }
  Get-ChildItem $dir\*.log | ForEach-Object { "== $($_.Name)"; Get-Content $_ | Where-Object { $_ -notmatch 'alive' } }
  AsPlain 'reg query HKCU\Software\Microsoft\Windows\CurrentVersion\Run'; AsPlain 'reg query HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved /s'; Get-WinEvent -LogName 'Microsoft-Windows-Shell-Core/Operational' -MaxEvents 40 -ErrorAction SilentlyContinue | Where-Object Id -in 9705, 9706, 9707, 9708 | ForEach-Object { "$($_.TimeCreated.ToString('T')) $($_.Id) $($_.Message)" }
  $id = Session; if ($id) { "--- sign-out $id"; logoff $id; foreach ($n in 1..20) { Start-Sleep 1; if (-not (Session)) { break } }; "gone after $n s" }
  Stop-Process $client -ErrorAction SilentlyContinue; Start-Sleep 3
  Get-ChildItem $dir\*.log | ForEach-Object { "== $($_.Name)"; Get-Content $_ -Tail 3 }
  "left: " + (Get-Process bun -ErrorAction SilentlyContinue).Count
}
