# Tabellar's installer, for Windows 10 and 11, in PowerShell:
#
#   irm https://gnasseem.github.io/tabellar/install.ps1 | iex
#
# Node 24 comes from nodejs.org, checked against its published checksum, and
# Tabellar's latest release from GitHub, checked against its SHA256SUMS, both
# into %LOCALAPPDATA%\Programs\Tabellar, apart from anything else on the PC.
# That folder goes on your PATH (for the tabellar command), Tabellar goes in
# the Start menu and in Settings, Apps, and it starts: the window opens and
# setup goes on there. Nothing needs an administrator. `tabellar update` (or
# Settings, General) brings later releases the same way.

& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $NodeMajor = 24
  $Runtime = Join-Path $env:LOCALAPPDATA 'Programs\Tabellar'
  $App = Join-Path $Runtime 'app'
  $NodeDir = Join-Path $Runtime 'node'
  $Node = Join-Path $NodeDir 'node.exe'
  # TABELLAR_RELEASES points elsewhere for a test; it has the same shape as GitHub's.
  $Releases = if ($env:TABELLAR_RELEASES) { $env:TABELLAR_RELEASES } else { 'https://github.com/gnasseem/tabellar/releases' }

  function Fail($why) { throw "Tabellar could not be installed: $why" }
  function Get($url, $file) {
    try { Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $file } catch { Fail "$url could not be downloaded ($($_.Exception.Message))" }
  }
  function Check($file, $sums, $name) {
    $line = (Get-Content $sums) | Where-Object { $_ -match "^([0-9a-f]{64})\s+\*?$([regex]::Escape($name))$" } | Select-Object -First 1
    if (-not $line) { Fail "$name is not in its checksum list" }
    $want = ($line -split '\s+')[0]
    if ((Get-FileHash -Algorithm SHA256 $file).Hash.ToLower() -ne $want) { Fail "the download of $name does not match its checksum" }
  }

  $arch = switch ($env:PROCESSOR_ARCHITECTURE) { 'AMD64' { 'x64' } 'ARM64' { 'arm64' } default { Fail "this processor ($env:PROCESSOR_ARCHITECTURE) has no Node build" } }

  New-Item -ItemType Directory -Force -Path $Runtime | Out-Null
  $tmp = Join-Path $Runtime ('.install-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    # Tabellar's own Node, kept while it is new enough.
    $nodeOk = $false
    if (Test-Path $Node) {
      $v = & $Node -p 'process.versions.node' 2>$null
      $nodeOk = $v -and ([int]($v -split '\.')[0] -ge $NodeMajor)
    }
    if (-not $nodeOk) {
      Write-Host "Downloading Node $NodeMajor from nodejs.org..."
      $dist = "https://nodejs.org/dist/latest-v$NodeMajor.x"
      Get "$dist/SHASUMS256.txt" "$tmp\SHASUMS256.txt"
      $file = (Select-String -Path "$tmp\SHASUMS256.txt" -Pattern "node-v[0-9.]+-win-$arch\.zip" | Select-Object -First 1).Matches.Value
      if (-not $file) { Fail "nodejs.org lists no Node $NodeMajor for win-$arch" }
      Get "$dist/$file" "$tmp\$file"
      Check "$tmp\$file" "$tmp\SHASUMS256.txt" $file
      Expand-Archive -Path "$tmp\$file" -DestinationPath "$tmp\node"
      if (Test-Path $NodeDir) { Remove-Item -Recurse -Force $NodeDir }
      Move-Item (Join-Path "$tmp\node" ($file -replace '\.zip$', '')) $NodeDir
    }

    # The latest release: SHA256SUMS names it and holds its checksum.
    Get "$Releases/latest/download/SHA256SUMS" "$tmp\SHA256SUMS"
    $file = (Select-String -Path "$tmp\SHA256SUMS" -Pattern 'tabellar-[0-9][0-9.]*\.zip' | Select-Object -First 1).Matches.Value
    if (-not $file) { Fail 'the latest release lists no tabellar-<version>.zip' }
    $version = $file -replace '^tabellar-', '' -replace '\.zip$', ''
    Write-Host "Downloading Tabellar $version from GitHub..."
    Get "$Releases/download/v$version/$file" "$tmp\$file"
    Check "$tmp\$file" "$tmp\SHA256SUMS" $file
    Expand-Archive -Path "$tmp\$file" -DestinationPath "$tmp\app"
    if (-not (Test-Path "$tmp\app\package\bin\tabellar.js")) { Fail "$file does not hold Tabellar" }
    if (Test-Path $App) { Remove-Item -Recurse -Force $App }
    Move-Item "$tmp\app\package" $App
  } finally {
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
  }

  # The command, with this Node whatever else is on the PATH.
  Set-Content -Encoding Ascii -Path "$Runtime\tabellar.cmd" -Value "@echo off`r`n`"%~dp0node\node.exe`" `"%~dp0app\bin\tabellar.js`" %*"
  $path = [Environment]::GetEnvironmentVariable('Path', 'User')
  if (-not (($path -split ';') -contains $Runtime)) {
    [Environment]::SetEnvironmentVariable('Path', ((@($path -split ';') + $Runtime) | Where-Object { $_ }) -join ';', 'User')
  }
  $env:Path = "$env:Path;$Runtime"

  # The Start menu, run minimised, so its console is not in the way.
  $icon = "$App\frontend\dist\icon.ico"
  $link = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Tabellar.lnk'
  $s = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
  $s.TargetPath = $Node
  $s.Arguments = "`"$App\bin\tabellar.js`" start"
  $s.WorkingDirectory = $Runtime
  $s.WindowStyle = 7
  $s.IconLocation = $icon
  $s.Description = 'Tabellar'
  $s.Save()

  # Settings, Apps lists it, and removes it with `tabellar uninstall`.
  $key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Tabellar'
  New-Item -Path $key -Force | Out-Null
  $values = @{
    DisplayName = 'Tabellar'; DisplayVersion = $version; Publisher = 'Tabellar'; DisplayIcon = $icon
    InstallLocation = $Runtime; URLInfoAbout = 'https://gnasseem.github.io/tabellar/'
    UninstallString = "`"$Node`" `"$App\bin\tabellar.js`" uninstall"
  }
  foreach ($k in $values.Keys) { Set-ItemProperty -Path $key -Name $k -Value $values[$k] }
  Set-ItemProperty -Path $key -Name NoModify -Value 1 -Type DWord
  Set-ItemProperty -Path $key -Name NoRepair -Value 1 -Type DWord

  Write-Host 'Tabellar is in the Start menu. From a new terminal, tabellar works by name.'

  # TABELLAR_PLUS=<code>, from the page that gave a Tabellar+ code: the AI is on
  # from the first start.
  if ($env:TABELLAR_PLUS) {
    & $Node "$App\bin\tabellar.js" setup plus $env:TABELLAR_PLUS
    if ($LASTEXITCODE -ne 0) { Write-Host "Tabellar+ is not on yet. In Tabellar, open Settings, Plan, and enter $env:TABELLAR_PLUS" }
  }

  Write-Host 'Starting Tabellar...'
  & $Node "$App\bin\tabellar.js" start
}
