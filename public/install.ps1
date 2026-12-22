# SelfCut Companion for Windows:
#
#   irm https://selfcut.alegzandr.com/install.ps1 | iex
#
# Downloads the latest release, checks it against the published checksums and
# installs it for the current user, without administrator rights. The Companion
# keeps itself up to date from there, and is removed from Settings > Apps.

# In a block of its own: `iex` runs this in the user's session, which should be
# as it was afterwards. For the same reason nothing here calls `exit`.
& {
  $ErrorActionPreference = 'Stop'
  # The progress bar of Windows PowerShell makes downloads many times slower.
  $ProgressPreference = 'SilentlyContinue'
  # Windows PowerShell on older systems does not offer TLS 1.2 by itself.
  [Net.ServicePointManager]::SecurityProtocol =
    [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $releases = 'https://github.com/Alegzandr/selfcut/releases/download'
  $api = 'https://api.github.com/repos/Alegzandr/selfcut/releases?per_page=30'
  # Windows on ARM runs it as well.
  $asset = 'selfcut-companion-windows-x64.exe'

  $folder = Join-Path ([IO.Path]::GetTempPath()) ('selfcut-' + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $folder | Out-Null
  try {
    # GitHub does not list them in the order of their versions.
    $listed = Invoke-RestMethod -UseBasicParsing -Uri $api
    $tag = $listed |
      Where-Object { -not $_.draft -and -not $_.prerelease } |
      ForEach-Object { $_.tag_name } |
      Where-Object { $_ -match '^companion-v(0|[1-9][0-9]*)(\.(0|[1-9][0-9]*)){2}$' } |
      Sort-Object -Descending { [version]$_.Substring('companion-v'.Length) } |
      Select-Object -First 1
    if (-not $tag) { throw 'There is no release of SelfCut Companion yet.' }

    Write-Host "Downloading SelfCut Companion $($tag.Substring('companion-v'.Length))..."
    $sums = Join-Path $folder 'SHA256SUMS'
    $exe = Join-Path $folder $asset
    Invoke-WebRequest -UseBasicParsing -Uri "$releases/$tag/SHA256SUMS" -OutFile $sums
    Invoke-WebRequest -UseBasicParsing -Uri "$releases/$tag/$asset" -OutFile $exe

    $line = Get-Content $sums | Where-Object { ($_ -split '\s+\*?', 2)[1] -eq $asset } |
      Select-Object -First 1
    if (-not $line) { throw "The release has no checksum for $asset." }
    $expected = ($line -split '\s+', 2)[0]
    # Not `Get-FileHash`: Windows PowerShell started from PowerShell 7 lacks it.
    $file = [IO.File]::OpenRead($exe)
    try {
      $bytes = [Security.Cryptography.SHA256]::Create().ComputeHash($file)
    }
    finally {
      $file.Dispose()
    }
    if ([BitConverter]::ToString($bytes).Replace('-', '') -ne $expected) {
      throw 'The download does not match its checksum. Nothing was installed.'
    }

    # Not `Start-Process -Wait`, which also waits for the Companion that the
    # installation starts.
    $process = Start-Process -FilePath $exe -ArgumentList 'install' -PassThru
    # Without holding on to the handle, Windows PowerShell forgets the exit code.
    $null = $process.Handle
    $process.WaitForExit()
    if ($process.ExitCode -ne 0) { throw 'SelfCut Companion could not be installed.' }
    Write-Host 'SelfCut Companion is installed and running, in the notification area.'
  }
  finally {
    Remove-Item -Recurse -Force $folder -ErrorAction SilentlyContinue
  }
}
