# Installs connectome, which runs agents, for the person at this Windows computer. Install.cmd beside it runs it, or, once the release is
# published, one line:
#   powershell -c "irm <address>/install.ps1 | iex"
# It needs no administrator, changes no setting of Windows but this account's PATH, and puts everything into one folder, connectome in the
# profile. What an agent adds later is one entry among the programs that Windows starts when this person signs in. Run again, from a newer
# release, it installs that beside the old one, keeps the agents, and offers to move them.
#
# For whoever tests it: CONNECTOME_DIR another folder, CONNECTOME_FROM another address or folder with program.zip,
# CONNECTOME_ONLY_PROGRAM=1 no questions.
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
  $program = @{ Name = 'program.zip'; Hash = '@PROGRAM@' }
  $address = 'https://github.com/theaspirational/connectome-bundle-memory-agent-template/releases/download/@RELEASE@'
  $from = if ($env:CONNECTOME_FROM) { $env:CONNECTOME_FROM.TrimEnd('/', '\') } elseif ($PSScriptRoot -and (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'program.zip'))) { $PSScriptRoot } else { $address }
  $bun = @{ Name = 'Bun 1.5.0'; Url = 'https://github.com/oven-sh/bun/releases/download/bun-v1.5.0/bun-windows-x64.zip'; Hash = 'a0d14cdac6a3b97cb232fa0786fd371f2634241067e3e6b7f0ed73dcb3054511' }
  # The Python Software Foundation's own build, as it publishes it for programs that bring their Python along: it is not installed into Windows.
  $python = @{ Name = 'Python 3.12.10'; Url = 'https://api.nuget.org/v3-flatcontainer/python/3.12.10/python.3.12.10.nupkg'; Hash = '0eb85c2dfccccf1b17352de4c397f69194035b7d37149eacc16f1147d93de3b8' }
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
    # Windows before version 2004 answers no to this question on every processor, so it is not asked there.
    if ($os.Build -ge 19041 -and -not $kernel::IsProcessorFeaturePresent(38)) { throw 'This processor is too old: Bun needs SSE4.2, which processors have since about 2009.' } # 38: PF_SSE4_2_INSTRUCTIONS_AVAILABLE
  }

  $root = if ($env:CONNECTOME_DIR) { $env:CONNECTOME_DIR } else { Join-Path $env:USERPROFILE 'connectome' }
  $base = Join-Path $root '.program'
  $build = Join-Path $base "builds\$version"
  $bin = Join-Path $base 'bin'
  Write-Host "Connectome for Windows, $version, into $root"
  $null = New-Item -ItemType Directory -Force -Path (Join-Path $base 'builds'), $bin
  $drive = (Get-Item -LiteralPath $root).PSDrive
  if ($drive -and $drive.Free -and $drive.Free -lt 1GB) { throw "Drive $($drive.Name): has less than 1 GB free." }
  Add-Git $(if ($cpu -eq 'ARM64') { $gitArm } else { $git }) (Join-Path $base 'no-git')

  if (-not (Test-Path -LiteralPath (Join-Path $build 'build.json'))) {
    # Made in its place: the programs that Python's installer writes name it. build.json comes last, and a build without it is one that was cut.
    if (Test-Path -LiteralPath $build) { Remove-Item -LiteralPath $build -Recurse -Force }
    $zip = Join-Path $base "download-$PID.zip"
    try {
      $null = New-Item -ItemType Directory -Path $build

      Write-Host '  1/4 the program'
      if ($from -match '^https?://') { $program.Url = "$from/program.zip"; Get-Checked $program $zip; Expand-Under $zip '' $build; Remove-Item -LiteralPath $zip }
      else { $there = Join-Path $from 'program.zip'; Test-Checked $program.Name $there $program.Hash; Expand-Under $there '' $build }

      Write-Host "  2/4 $($bun.Name) (about 40 MB)"
      Get-Checked $bun $zip
      Expand-Under $zip 'bun-windows-x64/' $build
      Remove-Item -LiteralPath $zip

      Write-Host "  3/4 $($python.Name) for the agent's memory (about 15 MB)"
      Get-Checked $python $zip
      Expand-Under $zip 'tools/' (Join-Path $build 'python')
      Remove-Item -LiteralPath $zip
      $exe = Join-Path $build 'python\python.exe'
      foreach ($file in $exe, (Join-Path $build 'python\vcruntime140.dll')) {
        $signature = Get-AuthenticodeSignature -LiteralPath $file
        if ($signature.Status -ne 'Valid') { throw "$file has no valid signature ($($signature.Status))." }
      }
      # Exactly the packages of the release, by their hashes, and nothing from the network.
      $wheels = Join-Path $build 'wheels'
      & $exe -I -m pip install --quiet --disable-pip-version-check --no-warn-script-location --no-cache-dir --no-index --no-deps --require-hashes --find-links $wheels -r (Join-Path $wheels 'requirements.txt')
      if ($LASTEXITCODE -ne 0) { throw 'The memory tool could not be installed. What was said is above.' }
      Remove-Item -LiteralPath $wheels -Recurse -Force
      # The conversation's store is a native module that needs Microsoft's C++ runtime, which a freshly installed Windows does not have. Python brings it,
      # with Microsoft's signature. Beside the module Windows looks first, and nothing outside this folder changes.
      Copy-Item -LiteralPath (Join-Path $build 'python\vcruntime140.dll') -Destination (Join-Path $build 'host\node_modules\@animalabs\chronicle\vcruntime140.dll')

      $facts = Get-Content -Raw -LiteralPath (Join-Path $build 'release.json') | ConvertFrom-Json
      $facts | Add-Member -NotePropertyName from -NotePropertyValue $from
      [IO.File]::WriteAllText((Join-Path $build 'build.json'), (ConvertTo-Json $facts -Depth 5))
    } finally {
      Remove-Item -LiteralPath $zip -Force -ErrorAction SilentlyContinue
      if (-not (Test-Path -LiteralPath (Join-Path $build 'build.json'))) { Remove-Item -LiteralPath $build -Recurse -Force -ErrorAction SilentlyContinue }
    }
  }

  Write-Host '  4/4 a first start with a stand-in model (Windows looks through the new files now, which can take a minute)'
  $exe = Join-Path $build 'bun.exe'
  $ours = Join-Path $build 'connectome.mjs'
  & $exe --no-install --no-env-file "--config=$build\empty.toml" $ours check
  if ($LASTEXITCODE -ne 0) { throw 'The program was installed but does not start, so nothing was switched to it. What it said is above.' }

  # One line, read whole before it runs: an update may replace this file while it does. The path is relative, since cmd reads the file
  # in the computer's own code page and the profile's name can have any letters. 88 is `connectome uninstall` asking for what the program
  # cannot do while it runs, and 87 `connectome install` asking for the chat, which needs the terminal for itself: `(goto)` ends the batch file, so that cmd does not look for the rest of what it then deletes.
  $of = '%~dp0..\builds\' + $version
  $line = '@"' + $of + '\bun.exe" --no-install --no-env-file "--config=' + $of + '\empty.toml" "' + $of + '\connectome.mjs" %* & if not errorlevel 0 (exit /b 1) else if errorlevel 89 (exit /b 1) else if errorlevel 88 ((goto) 2>nul & rmdir /s /q "%~dp0..") else if errorlevel 87 ("%~f0" --chat) else if errorlevel 1 (exit /b 1) else (exit /b 0)'
  [IO.File]::WriteAllText((Join-Path $bin 'connectome.cmd'), "$line`r`n", [Text.Encoding]::ASCII)
  Add-ToPath $bin

  # An agent stays on the version its agent.yaml names. Kept besides: this version and the one before it. One that runs keeps its files
  # open and stays until the next time.
  $used = @{}
  $agents = @(Get-ChildItem -LiteralPath $root -Directory | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'agent.yaml') })
  foreach ($agent in $agents) {
    $found = Select-String -LiteralPath (Join-Path $agent.FullName 'agent.yaml') -Pattern '^ *"?version"?: *"?([\w.-]+)"?,? *$' | Select-Object -First 1
    if ($found) { $used[$found.Matches[0].Groups[1].Value] += @($agent.Name) }
  }
  Get-ChildItem -LiteralPath (Join-Path $base 'builds') -Directory | Where-Object { $_.Name -ne $version -and -not $used.ContainsKey($_.Name) } | Sort-Object LastWriteTime -Descending | Select-Object -Skip 1 |
    ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue }

  Write-Host 'Installed. The command is: connectome'
  $behind = @(foreach ($old in @($used.Keys | Where-Object { $_ -ne $version })) { foreach ($name in $used[$old]) { [pscustomobject]@{ Name = $name; Version = $old } } })
  if ($env:CONNECTOME_ONLY_PROGRAM) { foreach ($one in $behind) { Write-Host "$($one.Name) stays on $($one.Version). Move it with: connectome update $($one.Name)" }; return }
  $cmd = Join-Path $bin 'connectome.cmd'
  if ($agents.Count -eq 0) { & $cmd install; return }
  foreach ($one in $behind) {
    $answer = Read-Host "`n$($one.Name) is on $($one.Version). Move it to this version now? A copy of what it has is kept [Y/n]"
    if ($answer -match '^\s*(y(es)?)?\s*$') { & $cmd update $one.Name } else { Write-Host "It stays. Move it any time with: connectome update $($one.Name)" }
  }
  Write-Host "`nTalk to an agent: connectome chat <name>`nMake another, or change the settings of one: connectome install"
}

# Offers Git where there is none. A no is kept, so that the question comes once, and without Git everything but what needs it works.
function Add-Git([hashtable] $setup, [string] $declined) {
  if (Find-Git) { return }
  if ($env:CONNECTOME_ONLY_PROGRAM -or (Test-Path -LiteralPath $declined)) { return }
  Write-Host "`nThis computer has no Git. Bundle Memory, the agent's notes with their history, is kept with it, and the agent can work with code."
  Write-Host "Without Git an agent remembers by summaries alone."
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

# What is under $top in the zip, into $to.
function Expand-Under([string] $zip, [string] $top, [string] $to) {
  Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
  $root = [IO.Path]::GetFullPath($to).TrimEnd('\') + '\'
  $archive = [IO.Compression.ZipFile]::OpenRead($zip)
  try {
    $made = @{}; $some = $false
    foreach ($entry in $archive.Entries) {
      if (-not $entry.FullName.StartsWith($top) -or $entry.FullName.EndsWith('/')) { continue }
      $file = [IO.Path]::GetFullPath((Join-Path $root ([Uri]::UnescapeDataString($entry.FullName.Substring($top.Length)))))
      if (-not $file.StartsWith($root)) { throw "$zip has a file outside its own folder." }
      $dir = [IO.Path]::GetDirectoryName($file)
      if (-not $made.ContainsKey($dir)) { $null = [IO.Directory]::CreateDirectory($dir); $made[$dir] = 1 }
      [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $file); $some = $true
    }
    if (-not $some) { throw "$zip has nothing under $top" }
  } finally { $archive.Dispose() }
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
