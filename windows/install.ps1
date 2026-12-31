# Installs connectome, which runs agents, for the person at this Windows computer:
#   powershell -c "irm <address>/install.ps1 | iex"
# It needs no administrator, changes no setting of Windows but this account's PATH, starts no service, and puts everything
# into one folder, connectome in the profile. Run again, it installs the newest version beside the old one and keeps the agents.
#
# For whoever tests it: CONNECTOME_DIR another folder, CONNECTOME_FROM another address or a folder with these files,
# CONNECTOME_ONLY_PROGRAM=1 no questions afterwards.
#
# ASCII only, and Windows PowerShell 5.1 reads it. It never says `exit`: with iex that would close the person's own window.

function Install-Connectome {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue' # 5.1 downloads many times slower while it draws its bar
  Set-StrictMode -Version 2
  # Started from PowerShell 7, 5.1 inherits its module folders and then lacks its own commands.
  if ($PSVersionTable.PSVersion.Major -lt 6) { $env:PSModulePath = "$env:ProgramFiles\WindowsPowerShell\Modules;$env:SystemRoot\System32\WindowsPowerShell\v1.0\Modules" }
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $version = '@VERSION@'
  $from = if ($env:CONNECTOME_FROM) { $env:CONNECTOME_FROM.TrimEnd('/', '\') } else { '@FROM@' }
  # Our own files, each with its SHA-256.
  $files = [ordered]@{
@FILES@
  }
  $bun = @{ Name = 'Bun 1.5.0'; Url = 'https://github.com/oven-sh/bun/releases/download/bun-v1.5.0/bun-windows-x64.zip'; Hash = 'a0d14cdac6a3b97cb232fa0786fd371f2634241067e3e6b7f0ed73dcb3054511' }
  # Microsoft's C++ runtime as PyPI's msvc-runtime package carries it: files with Microsoft's own signature, which is checked below.
  $runtime = @{ Name = 'the Microsoft C++ runtime'; Url = '@RUNTIME_URL@'; Hash = '89f70d1a37bb64164cdb09d02dd82d6b1400e1310be2995b4ed5a9f23efe2222' }

  $git = @{ Name = 'Git for Windows 2.56.1'; Url = 'https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/Git-2.56.1.2-64-bit.exe'; Hash = '4666c08263a3d9e2b2631cc27a4b4b4fac67ce9815470b8fe10219dc09bd8b1f' }
  $gitArm = @{ Name = $git.Name; Url = $git.Url.Replace('64-bit', 'arm64'); Hash = '5ff5bb442ad5cfead030b4a3e490dc7e7d74b83f3a6b1ed85c8e66529c36cbff' }

  # ---- this computer ----
  $os = [Environment]::OSVersion.Version
  if ($os.Major -lt 10 -or $os.Build -lt 17763) { throw "This needs Windows 10 version 1809 (build 17763) or newer. This is build $($os.Build)." }
  # A 32-bit PowerShell on a 64-bit Windows says x86 here and names the real one in the other variable.
  $cpu = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
  if ($cpu -eq 'ARM64') { if ($os.Build -lt 22000) { throw 'On an ARM processor this needs Windows 11, which runs x64 programs.' } }
  elseif ($cpu -ne 'AMD64') { throw 'This needs a 64-bit Windows.' }
  else {
    $kernel = Add-Type -PassThru -Namespace Connectome -Name Cpu -MemberDefinition '[DllImport("kernel32.dll")] public static extern bool IsProcessorFeaturePresent(uint feature);'
    if (-not $kernel::IsProcessorFeaturePresent(38)) { throw 'This processor is too old: Bun needs SSE4.2, which processors have since about 2009.' } # 38: PF_SSE4_2_INSTRUCTIONS_AVAILABLE
  }

  $root = if ($env:CONNECTOME_DIR) { $env:CONNECTOME_DIR } else { Join-Path $env:USERPROFILE 'connectome' }
  $program = Join-Path $root '.program'
  $build = Join-Path $program "builds\$version"
  $bin = Join-Path $program 'bin'
  Write-Host "Connectome for Windows, $version, into $root"
  $null = New-Item -ItemType Directory -Force -Path (Join-Path $program 'builds'), $bin
  $drive = (Get-Item -LiteralPath $root).PSDrive
  if ($drive -and $drive.Free -and $drive.Free -lt 1GB) { throw "Drive $($drive.Name): has less than 1 GB free." }
  Add-Git $(if ($cpu -eq 'ARM64') { $gitArm } else { $git }) (Join-Path $program 'no-git')

  if (-not (Test-Path -LiteralPath (Join-Path $build 'build.json'))) {
    $new = Join-Path $program ".new-$PID"
    try {
      $null = New-Item -ItemType Directory -Path (Join-Path $new 'app'), (Join-Path $new 'codex')

      Write-Host '  1/4 the program'
      foreach ($name in $files.Keys) {
        $to = Join-Path $new $name.Replace('/', '\')
        if ($from -match '^https?://') { Get-Checked @{ Name = $name; Url = "$from/$name"; Hash = $files[$name] } $to }
        else { Copy-Item -LiteralPath (Join-Path $from $name.Replace('/', '\')) -Destination $to; Test-Checked $name $to $files[$name] }
      }

      Write-Host "  2/4 $($bun.Name) (about 40 MB)"
      $zip = Join-Path $new 'bun.zip'
      Get-Checked $bun $zip
      Expand-One $zip 'bun-windows-x64/bun.exe' (Join-Path $new 'bun.exe')
      Remove-Item -LiteralPath $zip
      [IO.File]::WriteAllText((Join-Path $new 'empty.toml'), '')

      Write-Host '  3/4 the Connectome Host and its packages from npm'
      Push-Location -LiteralPath (Join-Path $new 'app')
      $cache = $env:BUN_INSTALL_CACHE_DIR
      try {
        $env:BUN_INSTALL_CACHE_DIR = Join-Path $new 'cache'
        # Exactly what bun.lock names, by its hashes. No package's own script runs.
        & (Join-Path $new 'bun.exe') --no-env-file install --frozen-lockfile --ignore-scripts --production --no-progress --silent
        if ($LASTEXITCODE -ne 0) { throw 'The packages could not be downloaded. Check the network and run the same line again.' }
      } finally { $env:BUN_INSTALL_CACHE_DIR = $cache; Pop-Location }
      Remove-Item -LiteralPath (Join-Path $new 'cache') -Recurse -Force -ErrorAction SilentlyContinue

      # The conversation's store is a native module that needs the C++ runtime. Most computers have it; a freshly installed Windows does not.
      if (-not (Test-Path -LiteralPath "$env:SystemRoot\System32\vcruntime140.dll") -or $cpu -eq 'ARM64') {
        Write-Host "      $($runtime.Name), which this Windows does not have (2 MB)"
        $zip = Join-Path $new 'runtime.zip'
        Get-Checked $runtime $zip
        # Beside the module, where Windows looks first: nothing outside this folder changes.
        $dll = Join-Path $new 'app\node_modules\@animalabs\chronicle\vcruntime140.dll'
        Expand-One $zip 'msvc_runtime-14.51.36231.data/data/Scripts/vcruntime140.dll' $dll
        Remove-Item -LiteralPath $zip
        $signature = Get-AuthenticodeSignature -LiteralPath $dll
        if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation') { throw "vcruntime140.dll is not signed by Microsoft ($($signature.Status))." }
      }

      [IO.File]::WriteAllText((Join-Path $new 'build.json'), (ConvertTo-Json @{ version = $version; from = $from }))
      Move-WhenFree $new $build
    } finally { if (Test-Path -LiteralPath $new) { Remove-Item -LiteralPath $new -Recurse -Force -ErrorAction SilentlyContinue } }
  }

  Write-Host '  4/4 a first start with a stand-in model (Windows looks through the new files now, which can take a minute)'
  $exe = Join-Path $build 'bun.exe'
  $ours = Join-Path $build 'connectome.mjs'
  & $exe --no-install --no-env-file "--config=$build\empty.toml" $ours check
  if ($LASTEXITCODE -ne 0) { throw 'The program was installed but does not start, so nothing was switched to it. What it said is above.' }

  # One line, read whole before it runs: an update may replace this file while it does. The path is relative, since cmd reads the file
  # in the computer's own code page and the profile's name can have any letters. 88 is `connectome uninstall` asking for what the program
  # cannot do while it runs: `(goto)` ends the batch file, so that cmd does not look for the rest of what it then deletes.
  $of = '%~dp0..\builds\' + $version
  $line = '@"' + $of + '\bun.exe" --no-install --no-env-file "--config=' + $of + '\empty.toml" "' + $of + '\connectome.mjs" %* & if not errorlevel 0 (exit /b 1) else if errorlevel 89 (exit /b 1) else if errorlevel 88 ((goto) 2>nul & rmdir /s /q "%~dp0..") else if errorlevel 1 (exit /b 1) else (exit /b 0)'
  [IO.File]::WriteAllText((Join-Path $bin 'connectome.cmd'), "$line`r`n", [Text.Encoding]::ASCII)
  Add-ToPath $bin

  # An agent stays on the version its agent.yaml names. Kept besides: this version and the one before it. One that runs keeps its files
  # open and stays until the next time.
  $used = @{}
  $agents = @(Get-ChildItem -LiteralPath $root -Directory | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'agent.yaml') })
  foreach ($agent in $agents) {
    $found = Select-String -LiteralPath (Join-Path $agent.FullName 'agent.yaml') -Pattern '^version: *"?([\w.-]+)"? *$' | Select-Object -First 1
    if ($found) { $used[$found.Matches[0].Groups[1].Value] += @($agent.Name) }
  }
  Get-ChildItem -LiteralPath (Join-Path $program 'builds') -Directory | Where-Object { $_.Name -ne $version -and -not $used.ContainsKey($_.Name) } | Sort-Object LastWriteTime -Descending | Select-Object -Skip 1 |
    ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue }

  Write-Host "Installed. The command is: connectome"
  foreach ($old in @($used.Keys | Where-Object { $_ -ne $version })) {
    foreach ($name in $used[$old]) { Write-Host "$name stays on $old. Move it with: connectome update $name" }
  }
  if ($env:CONNECTOME_ONLY_PROGRAM) { return }
  $cmd = Join-Path $bin 'connectome.cmd'
  if ($agents.Count -eq 0) {
    & $cmd install
    if ($LASTEXITCODE -eq 0) { Write-Host "`nOpening its chat. Next time: connectome chat`n"; & $cmd chat }
  } else { Write-Host 'Talk to an agent: connectome chat <name>' }
}

# Offers Git where there is none. A no is kept, so that the question comes once, and without Git everything but what needs it works.
function Add-Git([hashtable] $setup, [string] $declined) {
  if (Find-Git) { return }
  if ($env:CONNECTOME_ONLY_PROGRAM -or (Test-Path -LiteralPath $declined)) { return }
  Write-Host "`nThis computer has no Git. With it the agent can work with code and keep the history of files."
  $answer = ''
  try { $answer = Read-Host "Install $($setup.Name) for this account? It is about 65 MB and needs no administrator [Y/n]" } catch { $answer = 'n' } # nobody to ask
  if ($answer -notmatch '^\s*(y(es)?)?\s*$') {
    [IO.File]::WriteAllText($declined, '')
    Write-Host "Going on without Git. You can install it any time from https://git-scm.com`n"
    return
  }
  $exe = Join-Path ([IO.Path]::GetTempPath()) "connectome-git-$PID.exe"
  try {
    Write-Host '  downloading Git'
    Get-Checked $setup $exe
    Write-Host '  installing Git'
    # Its own installer, with its own defaults and no windows. Run by an ordinary account, it installs into that account's profile.
    $ran = Start-Process -FilePath $exe -ArgumentList '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /NOCANCEL /SP- /CURRENTUSER' -Wait -PassThru
    $found = Find-Git
    if ($ran.ExitCode -ne 0 -or -not $found) { throw "its installer ended with $($ran.ExitCode)" }
    if (($env:Path -split ';') -notcontains $found) { $env:Path = "$env:Path;$found" } # new windows have it from the registry
    Write-Host "  $(& (Join-Path $found 'git.exe') --version) is installed`n"
  } catch {
    Write-Host "  Git could not be installed: $($_.Exception.Message). Going on without it. You can install it any time from https://git-scm.com`n" -ForegroundColor Yellow
  } finally { Remove-Item -LiteralPath $exe -Force -ErrorAction SilentlyContinue }
}

# The folder with git.exe, or nothing.
function Find-Git {
  $on = Get-Command git.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($on) { return Split-Path -Parent $on.Source }
  foreach ($key in 'HKCU:\Software\GitForWindows', 'HKLM:\Software\GitForWindows') {
    $at = Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue
    if ($at -and $at.PSObject.Properties['InstallPath']) {
      $dir = Join-Path $at.InstallPath 'cmd'
      if (Test-Path -LiteralPath (Join-Path $dir 'git.exe')) { return $dir }
    }
  }
}

function Test-Checked([string] $name, [string] $file, [string] $hash) {
  $got = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
  if ($got -ne $hash) { throw "$name is not the file this installer was made for (SHA-256 $got). Nothing was installed." }
}

function Get-Checked([hashtable] $what, [string] $to) {
  for ($try = 1; ; $try++) {
    try { Invoke-WebRequest -UseBasicParsing -Uri $what.Url -OutFile $to; break }
    catch { if ($try -ge 3) { throw "Could not download $($what.Name) from $($what.Url): $($_.Exception.Message)" }; Start-Sleep -Seconds (2 * $try) }
  }
  Test-Checked $what.Name $to $what.Hash
}

function Expand-One([string] $zip, [string] $entry, [string] $to) {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $archive = [IO.Compression.ZipFile]::OpenRead($zip)
  try {
    $found = $archive.GetEntry($entry)
    if (-not $found) { throw "$zip has no $entry" }
    [IO.Compression.ZipFileExtensions]::ExtractToFile($found, $to)
  } finally { $archive.Dispose() }
}

# An antivirus holds new files open for a moment, and Windows does not rename a folder with an open file in it.
function Move-WhenFree([string] $from, [string] $to) {
  if (Test-Path -LiteralPath $to) { Remove-Item -LiteralPath $to -Recurse -Force } # a build without build.json: an install that was cut
  for ($left = 60; ; $left--) {
    try { [IO.Directory]::Move($from, $to); return } catch { if ($left -eq 0) { throw }; Start-Sleep -Milliseconds 500 }
  }
}

function Add-ToPath([string] $dir) {
  # Through the registry: SetEnvironmentVariable would write %USERPROFILE% and the like out for good.
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
  try {
    $path = [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
    if (($path -split ';') -notcontains $dir) {
      $key.SetValue('Path', (@($path.TrimEnd(';'), $dir) | Where-Object { $_ }) -join ';', 'ExpandString')
      # Setting any variable this way tells the desktop that the environment changed, so that new windows see it.
      [Environment]::SetEnvironmentVariable('CONNECTOME_REFRESH', $null, 'User')
    }
  } finally { $key.Close() }
  if (($env:Path -split ';') -notcontains $dir) { $env:Path = "$env:Path;$dir" }
}

try { Install-Connectome } catch {
  Write-Host "`nNot installed: $($_.Exception.Message)" -ForegroundColor Red
  # Heard by `powershell -c`, and does not close a window where the line was pasted.
  if ($env:CONNECTOME_ONLY_PROGRAM) { throw }
}
