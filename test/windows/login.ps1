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
$null = New-Item -ItemType Directory -Force "$dir\bin"; Copy-Item $Bun "$dir\bin\bun.exe"; $node = (Get-Command node).Source; $env:Path = "$dir\bin;$env:Path"
Copy-Item (Join-Path $PSScriptRoot '*.mjs') $dir
$serve = Start-Process $node "$dir\service.mjs $dir\packs $dir\w\agent serve" -PassThru -NoNewWindow
foreach ($k in 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\RunOnce') { "$k : $((Get-Item $k).GetValueNames() | ForEach-Object { "$_ = $((Get-Item $k).GetValue($_))" })" }
Get-ChildItem 'C:\ProgramData\Microsoft\Windows\Start Menu\Programs\Startup' -Force | ForEach-Object Name
# What the image itself starts at sign-in is not under test, and one of them waits for a person.
foreach ($k in 'Run', 'RunOnce') { Get-Item "HKLM:\Software\Microsoft\Windows\CurrentVersion\$k" | Remove-ItemProperty -Name * -ErrorAction SilentlyContinue }
$cred = [pscredential]::new("$env:COMPUTERNAME\plain", (ConvertTo-SecureString $pass -AsPlainText -Force))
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
function AsPlain($line, $seconds = 120) {
  Remove-Item C:\t\asplain.txt -ErrorAction SilentlyContinue
  $q = Start-Process cmd.exe -Credential $cred -LoadUserProfile -WorkingDirectory C:\t -ArgumentList "/d /c `"set PATH=C:\t\bin;%PATH%&& $line`" > C:\t\asplain.txt 2>&1" -PassThru -WindowStyle Hidden
  foreach ($n in 1..($seconds * 2)) { if ($q.HasExited) { break }; Start-Sleep -Milliseconds 500 }
  "as plain: $line"; Get-Content C:\t\asplain.txt -Encoding utf8 }
function Agents { @(Get-CimInstance Win32_Process -Filter "Name='bun.exe'" | ForEach-Object { "$($_.ProcessId) session $($_.SessionId) " + $(if ($_.CommandLine -match 'supervise') { 'supervisor' } else { 'host' }) }) -join ', ' }
AsPlain 'whoami /groups | findstr /i "Label Admin"'
AsPlain "`"$node`" C:\t\service.mjs C:\t\packs C:\t\w\agent make" 300
"after its stop: [$(Agents)]"
foreach ($round in 1, 2) {
  "--- sign-in $round"; $client = Start-Process mstsc.exe "/v:127.0.0.2 /w:1024 /h:700" -PassThru
  foreach ($n in 1..120) { Start-Sleep 1; if ((Agents) -match 'host') { break } }
  "after $n s: [$(Agents)]"; query session
  if (-not (Agents)) {
    AsPlain 'reg query HKCU\Software\Microsoft\Windows\CurrentVersion\Run'; AsPlain 'reg query HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved /s'
    Get-WinEvent -LogName 'Microsoft-Windows-Shell-Core/Operational' -MaxEvents 60 -ErrorAction SilentlyContinue | Where-Object Id -in 9705, 9706, 9707, 9708 | ForEach-Object { "$($_.TimeCreated.ToString('T')) $($_.Id) $($_.Message)" }
  }
  Get-Process bun -ErrorAction SilentlyContinue | Where-Object MainWindowHandle -ne 0 | ForEach-Object { "a window of $($_.Id)" }
  AsPlain "`"$node`" C:\t\service.mjs C:\t\packs C:\t\w\agent say in$round"
  $id = Session; "--- sign-out $id"; if ($id) { logoff $id; foreach ($n in 1..30) { Start-Sleep 1; if (-not (Session) -and -not (Agents)) { break } }; "after $n s: [$(Agents)]" }
  Stop-Process $client -ErrorAction SilentlyContinue; Start-Sleep 3
}
Get-Content C:\t\w\agent\logs\agent.log | Select-String '\[service\]' | ForEach-Object Line
Stop-Process $serve -ErrorAction SilentlyContinue
exit 0
