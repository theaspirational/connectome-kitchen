# What an account that is no administrator may do with the Task Scheduler. Run as that account.
param([string] $dir)
$ErrorActionPreference = 'Continue'
"who: $(whoami)  admin: $(([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole('Administrators'))"
$log = "$dir\task.log"
Set-Content "$dir\job.ps1" "Add-Content '$log' ('start ' + (Get-Date -Format o) + ' session ' + (Get-Process -Id `$PID).SessionId); Start-Sleep 5; exit 7" -Encoding ASCII
$me = "$env:USERDOMAIN\$env:USERNAME"
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$dir\job.ps1`"" -WorkingDirectory $dir
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
function Try-It($name, $block) { try { $r = & $block; "ok   $name $r" } catch { "FAIL $name : $($_.Exception.Message.Trim())" } }
Try-It 'register, at any logon' { $null = Register-ScheduledTask -TaskName 'Connectome any' -Action $action -Trigger (New-ScheduledTaskTrigger -AtLogOn) -Settings $settings -ErrorAction Stop }
Try-It 'register, at my logon' { $null = Register-ScheduledTask -TaskName 'Connectome mine' -Action $action -Trigger (New-ScheduledTaskTrigger -AtLogOn -User $me) -Settings $settings -ErrorAction Stop }
Try-It 'register, at my logon, S4U (runs without a login)' { $null = Register-ScheduledTask -TaskName 'Connectome s4u' -Action $action -Trigger (New-ScheduledTaskTrigger -AtLogOn -User $me) -Settings $settings -Principal (New-ScheduledTaskPrincipal -UserId $me -LogonType S4U) -ErrorAction Stop }
Try-It 'register, no trigger' { $null = Register-ScheduledTask -TaskName 'Connectome hand' -Action $action -Settings $settings -ErrorAction Stop }
foreach ($t in 'mine', 'hand', 's4u') {
  Try-It "start $t" { Start-ScheduledTask -TaskName "Connectome $t" -ErrorAction Stop }
  Start-Sleep 3; Try-It "state $t" { (Get-ScheduledTask -TaskName "Connectome $t" -ErrorAction Stop).State }
}
foreach ($t in 'mine', 'hand', 's4u') { Try-It "info $t" { $i = Get-ScheduledTaskInfo -TaskName "Connectome $t" -ErrorAction Stop; "$($i.LastRunTime) result $($i.LastTaskResult)" } }
Get-Content $log -ErrorAction SilentlyContinue
foreach ($t in 'any', 'mine', 'hand', 's4u') { Try-It "remove $t" { Unregister-ScheduledTask -TaskName "Connectome $t" -Confirm:$false -ErrorAction Stop } }
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
Try-It 'the Run key' { if (-not (Test-Path $run)) { $null = New-Item $run -Force -ErrorAction Stop }; New-ItemProperty $run -Name ConnectomeProbe -Value 'x' -ErrorAction Stop | Out-Null; Remove-ItemProperty $run -Name ConnectomeProbe }
Try-It 'symbolic link to a folder' { New-Item -ItemType SymbolicLink -Path "$dir\link" -Target $dir -ErrorAction Stop | Out-Null }
Try-It 'junction to a folder' { New-Item -ItemType Junction -Path "$dir\junction" -Target "$env:SystemRoot" -ErrorAction Stop | Out-Null }
Try-It 'a file in the Startup folder' { $s = [Environment]::GetFolderPath('Startup'); if (-not $s) { $s = "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Startup" }; $null = New-Item -ItemType Directory -Force $s; Set-Content "$s\connectome-probe.cmd" 'rem' -ErrorAction Stop; Remove-Item "$s\connectome-probe.cmd"; $s }
