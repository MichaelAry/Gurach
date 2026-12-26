param([switch] $Resume, [switch] $EnableWsl)
$ErrorActionPreference = 'Stop'

if ($EnableWsl) {
    $restart = $false
    foreach ($feature in 'Microsoft-Windows-Subsystem-Linux', 'VirtualMachinePlatform') {
        $current = Get-WindowsOptionalFeature -Online -FeatureName $feature
        if ($current.State -eq 'EnablePending') { $restart = $true }
        elseif ($current.State -ne 'Enabled') {
            $result = Enable-WindowsOptionalFeature -Online -FeatureName $feature -All -NoRestart
            $restart = $restart -or $result.RestartNeeded
        }
    }
    if ($restart) { exit 42 }
    & wsl.exe --update --web-download
    exit $LASTEXITCODE
}

$state = Join-Path $env:LOCALAPPDATA 'Gurach'
$source = if ($Resume) { Get-Content -LiteralPath "$state\source.txt" -Raw } else { $PSScriptRoot }
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$desktopPaths = @(
    "$env:LOCALAPPDATA\Programs\DockerDesktop\Docker Desktop.exe",
    "$env:ProgramFiles\Docker\Docker\Docker Desktop.exe"
)
$lock = $null
$logging = $false
$script:baseEnvKeys = @('MONGO_KEY', 'MONGO_ROOT_PASSWORD', 'MONGO_APP_PASSWORD', 'CACHE_SECRET', 'INITIAL_PASSWORD')
$script:envKeys = @('MONGO_KEY', 'MONGO_ROOT_PASSWORD', 'MONGO_APP_PASSWORD', 'MONGO_MIGRATOR_PASSWORD', 'CACHE_SECRET', 'INITIAL_PASSWORD')

function Protect-PrivatePath {
    param([string] $Path, [switch] $Container)
    $user = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $system = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
    if ($Container) {
        $acl = [Security.AccessControl.DirectorySecurity]::new()
        $inheritance = [Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit
    } else {
        $acl = [Security.AccessControl.FileSecurity]::new()
        $inheritance = [Security.AccessControl.InheritanceFlags]::None
    }
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($sid in @($user, $system)) {
        $rule = [Security.AccessControl.FileSystemAccessRule]::new($sid, [Security.AccessControl.FileSystemRights]::FullControl, $inheritance, [Security.AccessControl.PropagationFlags]::None, [Security.AccessControl.AccessControlType]::Allow)
        $acl.AddAccessRule($rule)
    }
    Set-Acl -LiteralPath $Path -AclObject $acl
}

function Get-EnvValue {
    param([string] $Path, [string] $Key)
    $line = Get-Content -LiteralPath $Path | Where-Object { $_.StartsWith("$Key=") } | Select-Object -Last 1
    if ($line) { return $line.Substring($Key.Length + 1) }
    return $null
}

function Test-EnvKey {
    param([string] $Path, [string] $Key)
    $line = Get-Content -LiteralPath $Path | Where-Object { $_.StartsWith("$Key=") } | Select-Object -Last 1
    return [bool]$line
}

function Assert-KeyringValue {
    param([string] $Value, [string] $Path)
    if ([string]::IsNullOrEmpty($Value) -or ($Value -notmatch '^[A-Za-z0-9+/]+={0,2}$') -or (($Value.Length % 4) -ne 0)) {
        throw "Invalid GURACH_FIELD_KEYRING_B64 in $Path. Restore the file from backup or move it aside before a new installation."
    }
    try {
        $decoded = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Value))
    } catch {
        throw "Invalid GURACH_FIELD_KEYRING_B64 in $Path. Restore the file from backup or move it aside before a new installation."
    }
    if (($decoded -notmatch '"active"') -or ($decoded -notmatch '"keys"')) {
        throw "Invalid GURACH_FIELD_KEYRING_B64 in $Path. Restore the file from backup or move it aside before a new installation."
    }
}

function Assert-MigratorValue {
    param([string] $Value, [string] $Path)
    if ([string]::IsNullOrEmpty($Value) -or ($Value -notmatch '^[A-Za-z0-9._~-]+$')) {
        throw "Invalid GURACH_MONGO_MIGRATOR_PASSWORD in $Path. Restore the file from backup or move it aside before a new installation."
    }
}

function Assert-InstallEnv {
    param([string] $Path)
    foreach ($key in $script:baseEnvKeys) {
        if ([string]::IsNullOrEmpty((Get-EnvValue -Path $Path -Key "GURACH_$key"))) {
            throw "Missing GURACH_$key in $Path. Restore the file from backup or move it aside before a new installation."
        }
    }
    if (Test-EnvKey -Path $Path -Key 'GURACH_MONGO_MIGRATOR_PASSWORD') {
        Assert-MigratorValue -Value (Get-EnvValue -Path $Path -Key 'GURACH_MONGO_MIGRATOR_PASSWORD') -Path $Path
    }
    foreach ($key in 'GURACH_WEB_PORT', 'GURACH_API_PORT') {
        $value = Get-EnvValue -Path $Path -Key $key
        if (-not [string]::IsNullOrEmpty($value)) {
            $port = 0
            if (($value -notmatch '^[0-9]+$') -or (-not [int]::TryParse($value, [ref] $port)) -or ($port -lt 1) -or ($port -gt 65535)) {
                throw "Invalid $key in $Path. Use a port number from 1 to 65535."
            }
        }
    }
    if (Test-EnvKey -Path $Path -Key 'GURACH_FIELD_KEYRING_B64') {
        Assert-KeyringValue -Value (Get-EnvValue -Path $Path -Key 'GURACH_FIELD_KEYRING_B64') -Path $Path
    }
}

function Ensure-FieldKeyring {
    param([string] $Path)
    if (Test-EnvKey -Path $Path -Key 'GURACH_FIELD_KEYRING_B64') { return }
    $text = [IO.File]::ReadAllText($Path)
    $suffix = if ($text.Length -gt 0 -and -not $text.EndsWith("`n")) { "`n" } else { '' }
    $temp = "$Path.tmp"
    [IO.File]::WriteAllText($temp, $text + $suffix + "GURACH_FIELD_KEYRING_B64=$(New-FieldKeyring)`n")
    Protect-PrivatePath -Path $temp
    Move-Item -LiteralPath $temp -Destination $Path -Force
}

function Ensure-MigratorSecret {
    param([string] $Path)
    if (Test-EnvKey -Path $Path -Key 'GURACH_MONGO_MIGRATOR_PASSWORD') { return }
    $text = [IO.File]::ReadAllText($Path)
    $suffix = if ($text.Length -gt 0 -and -not $text.EndsWith("`n")) { "`n" } else { '' }
    $temp = "$Path.tmp"
    [IO.File]::WriteAllText($temp, $text + $suffix + "GURACH_MONGO_MIGRATOR_PASSWORD=$(New-Secret)`n")
    Protect-PrivatePath -Path $temp
    Move-Item -LiteralPath $temp -Destination $Path -Force
}

function Assert-PinnedImageRef {
    param([string] $Name, [string] $Value)
    if ([string]::IsNullOrEmpty($Value) -or ($Value -notmatch '^[^\s@]+(:[^\s@]+)?@sha256:[0-9a-f]{64}$')) {
        throw "Refusing unpinned or malformed image for ${Name}: '$Value'"
    }
}

function Assert-ReleaseManifest {
    param([string] $ImagesPath, [string] $ManifestPath)
    if (!(Test-Path -LiteralPath $ManifestPath)) {
        throw 'Refusing release archive without deploy/release-manifest.json'
    }
    $manifest = Get-Content -LiteralPath $ManifestPath -Raw | ConvertFrom-Json
    foreach ($pair in @(@('GURACH_API_IMAGE', 'api'), @('GURACH_CLIENT_IMAGE', 'client'), @('GURACH_MONGO_IMAGE', 'mongodb'))) {
        $key = $pair[0]; $service = $pair[1]
        $value = Get-EnvValue -Path $ImagesPath -Key $key
        Assert-PinnedImageRef -Name $key -Value $value
        $digest = $value.Substring($value.LastIndexOf('@') + 1)
        $entry = $manifest.images.$service
        if (!$entry -or $entry.ref -ne $value -or $entry.digest -ne $digest) {
            throw "Refusing release: $service image digest differs from deploy/release-manifest.json"
        }
    }
}

function Assert-PulledImageDigest {
    param([string] $Reference)
    $digest = $Reference.Substring($Reference.LastIndexOf('@') + 1)
    $repo = $Reference.Substring(0, $Reference.LastIndexOf('@'))
    $last = $repo.Substring($repo.LastIndexOf('/') + 1)
    if ($last.Contains(':')) { $repo = $repo.Substring(0, $repo.LastIndexOf(':')) }
    $expected = $repo + '@' + $digest
    $previousPreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $digests = & $script:docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' $Reference 2>$null
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previousPreference
    }
    if ($code -ne 0 -or ($digests -notcontains $expected)) {
        throw "Refusing to deploy ${Reference}: pulled image digest does not match $expected"
    }
}

function Assert-ImagesEnv {
    param([string] $Path, [switch] $Release)
    if ($Release) {
        foreach ($key in 'GURACH_API_IMAGE', 'GURACH_CLIENT_IMAGE', 'GURACH_MONGO_IMAGE') {
            $value = Get-EnvValue -Path $Path -Key $key
            if ([string]::IsNullOrEmpty($value)) {
                throw "Missing $key in $Path."
            }
            Assert-PinnedImageRef -Name $key -Value $value
        }
    } else {
        foreach ($key in 'GURACH_NODE_IMAGE', 'GURACH_MONGO_IMAGE') {
            $value = Get-EnvValue -Path $Path -Key $key
            if ([string]::IsNullOrEmpty($value)) {
                throw "Missing $key in $Path."
            }
            Assert-PinnedImageRef -Name $key -Value $value
        }
    }
}

function Invoke-Docker {
    & $script:docker @args
    if ($LASTEXITCODE -ne 0) { throw "Docker command failed with exit code $LASTEXITCODE." }
}

function Add-Resume {
    Copy-Item -LiteralPath "$source\install.ps1" -Destination "$state\resume.ps1" -Force
    [IO.File]::WriteAllText("$state\source.txt", $source)
    Set-ItemProperty -Path $runKey -Name 'GurachInstall' -Value (
        'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "' + "$state\resume.ps1" + '" -Resume'
    )
}

function New-Secret {
    $bytes = New-Object byte[] 32
    $random = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $random.GetBytes($bytes) } finally { $random.Dispose() }
    return [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
}

function New-FieldKeyring {
    $json = '{"active":"v1","keys":{"v1":"' + (New-Secret) + '"}}'
    return [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json))
}

try {
    if ([Environment]::OSVersion.Version.Build -lt 22631 -or $env:PROCESSOR_ARCHITECTURE -ne 'AMD64') {
        throw 'The Windows installer requires Windows 11 23H2 (build 22631) or later, x64.'
    }
    New-Item -ItemType Directory -Path $state -Force | Out-Null
    Protect-PrivatePath -Path $state -Container
    $lock = [IO.File]::Open("$state\install.lock", 'OpenOrCreate', 'ReadWrite', 'None')
    Start-Transcript -Path "$state\install.log" -Append | Out-Null
    $logging = $true
    if (!$Resume -and (Test-Path -LiteralPath "$source\deploy\images.env")) {
        $staged = "$state\installer"
        New-Item -ItemType Directory -Path $staged -Force | Out-Null
        foreach ($item in 'install.ps1', 'deploy', 'docker') {
            Copy-Item -LiteralPath "$source\$item" -Destination $staged -Recurse -Force
        }
        $source = $staged
    }
    if ($Resume) { Remove-ItemProperty -Path $runKey -Name 'GurachInstall' -ErrorAction SilentlyContinue }

    $envPath = "$state\install.env"
    $envPending = "$state\install.env.pending"
    if ((Test-Path -LiteralPath $envPath) -and (Get-Item -LiteralPath $envPath).Length -ne 0) {
        Assert-InstallEnv -Path $envPath
    }

    $desktop = $desktopPaths | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if (!$desktop) {
        $computer = Get-CimInstance Win32_ComputerSystem
        if (!$computer.HypervisorPresent -and !(Get-CimInstance Win32_Processor | Where-Object VirtualizationFirmwareEnabled)) {
            throw 'Enable hardware virtualization in UEFI or nested virtualization in your VM.'
        }
        # Keep elevation limited to Windows features. Docker and Gurach run as the signed-in user.
        Add-Resume
        $enable = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -ArgumentList (
            '-NoProfile -ExecutionPolicy Bypass -File "' + "$state\resume.ps1" + '" -EnableWsl'
        )
        if ($enable.ExitCode -eq 42) {
            Write-Host 'Restart Windows and sign in again. Gurach setup will resume automatically.'
            exit 0
        }
        if ($enable.ExitCode -ne 0) { throw 'Could not enable WSL 2 Windows features.' }
        Remove-ItemProperty -Path $runKey -Name 'GurachInstall'

        $installer = "$state\Docker Desktop Installer.exe"
        Invoke-WebRequest -UseBasicParsing 'https://desktop.docker.com/win/main/amd64/Docker%20Desktop%20Installer.exe' -OutFile $installer
        $signature = Get-AuthenticodeSignature -LiteralPath $installer
        if ($signature.Status -ne 'Valid' -or
            $signature.SignerCertificate.GetNameInfo('SimpleName', $false) -notmatch '^Docker,? Inc\.?$') {
            throw 'The downloaded Docker Desktop installer has an unexpected signature.'
        }
        Add-Resume
        $install = Start-Process -FilePath $installer -Wait -PassThru -ArgumentList 'install', '--user', '--quiet', '--backend=wsl-2'
        if ($install.ExitCode -in 1641, 3010) {
            Write-Host 'Restart Windows and sign in again. Gurach setup will resume automatically.'
            exit 0
        }
        if ($install.ExitCode -ne 0) { throw "Docker Desktop installation failed ($($install.ExitCode))." }
        Remove-ItemProperty -Path $runKey -Name 'GurachInstall'
        $desktop = $desktopPaths | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    }

    if (!$desktop) { throw 'Docker Desktop executable was not found.' }
    $script:docker = Join-Path (Split-Path -Parent $desktop) 'resources\bin\docker.exe'
    if (!(Get-Process -Name 'Docker Desktop' -ErrorAction SilentlyContinue)) {
        Start-Process -FilePath $desktop
    }
    Write-Host 'Waiting for Docker Desktop. Accept the Docker terms in its window if prompted.'
    $deadline = (Get-Date).AddMinutes(8)
    do {
        $previousPreference = $ErrorActionPreference
        try {
            $ErrorActionPreference = 'Continue'
            $engine = & $docker --context desktop-linux info --format '{{.OSType}}' 2>$null
        } finally {
            $ErrorActionPreference = $previousPreference
        }
        if ($LASTEXITCODE -eq 0 -and $engine -eq 'linux') { break }
        Start-Sleep -Seconds 3
    } while ((Get-Date) -lt $deadline)
    if ($engine -ne 'linux') { throw 'Docker Desktop Linux engine did not become ready.' }
    Invoke-Docker --context desktop-linux compose version

    Remove-Item -LiteralPath $envPending -ErrorAction SilentlyContinue
    if ((Test-Path -LiteralPath $envPath) -and (Get-Item -LiteralPath $envPath).Length -eq 0) {
        $envFileExists = $false
    } else {
        $envFileExists = Test-Path -LiteralPath $envPath
    }
    if ($envFileExists) {
        Copy-Item -LiteralPath $envPath -Destination $envPending -Force
    } else {
        $secrets = foreach ($key in $script:envKeys) {
            "GURACH_${key}=$(New-Secret)"
        }
        [IO.File]::WriteAllLines($envPending, [string[]]$secrets)
    }
    Protect-PrivatePath -Path $envPending
    Ensure-FieldKeyring -Path $envPending
    Ensure-MigratorSecret -Path $envPending
    Protect-PrivatePath -Path $envPending
    Assert-InstallEnv -Path $envPending

    $payload = "$state\runtime"
    New-Item -ItemType Directory -Path "$payload\deploy", "$payload\docker\mongo" -Force | Out-Null
    foreach ($file in 'compose.yml', 'mongo-ready.js', 'setup.mjs', 'base-images.env', 'release-manifest.json', 'check-image-refs.sh') {
        $inputFile = Join-Path "$source\deploy" $file
        if (Test-Path -LiteralPath $inputFile) {
            Copy-Item -LiteralPath $inputFile -Destination "$payload\deploy\$file" -Force
        }
    }
    Copy-Item -Path "$source\docker\mongo\*" -Destination "$payload\docker\mongo" -Force

    $imagesPending = "$state\images.env.pending"
    Remove-Item -LiteralPath $imagesPending -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath "$source\deploy\images.env") {
        Copy-Item -LiteralPath "$source\deploy\images.env" -Destination $imagesPending -Force
        Protect-PrivatePath -Path $imagesPending
        Assert-ReleaseManifest -ImagesPath $imagesPending -ManifestPath "$source\deploy\release-manifest.json"
        Assert-ImagesEnv -Path $imagesPending -Release
        $imageArgs = @('--context', 'desktop-linux', 'compose', '--env-file', $imagesPending, '--env-file', $envPending, '-f', "$payload\deploy\compose.yml")
        try {
            Invoke-Docker @imageArgs pull mongodb api client
        } catch {
            Remove-Item -LiteralPath $imagesPending -ErrorAction SilentlyContinue
            throw "Could not download Gurach images. Check network access and free disk space, then run the installer again. Existing data was not changed. $($_.Exception.Message)"
        }
        foreach ($key in 'GURACH_API_IMAGE', 'GURACH_CLIENT_IMAGE', 'GURACH_MONGO_IMAGE') {
            Assert-PulledImageDigest (Get-EnvValue -Path $imagesPending -Key $key)
        }
    } else {
        $baseFile = "$source\deploy\base-images.env"
        if (!(Test-Path -LiteralPath $baseFile)) {
            throw "Missing $baseFile for a source build."
        }
        $nodeImage = Get-EnvValue -Path $baseFile -Key 'GURACH_NODE_IMAGE'
        $mongoImage = Get-EnvValue -Path $baseFile -Key 'GURACH_MONGO_IMAGE'
        Assert-PinnedImageRef -Name 'GURACH_NODE_IMAGE' -Value $nodeImage
        Assert-PinnedImageRef -Name 'GURACH_MONGO_IMAGE' -Value $mongoImage
        [IO.File]::WriteAllText($imagesPending, "GURACH_NODE_IMAGE=$nodeImage`nGURACH_MONGO_IMAGE=$mongoImage`n")
        Protect-PrivatePath -Path $imagesPending
        Assert-ImagesEnv -Path $imagesPending
        $imageArgs = @('--context', 'desktop-linux', 'compose', '--env-file', $imagesPending, '--env-file', $envPending, '-f', "$source\deploy\compose.yml", '-f', "$source\deploy\compose.build.yml")
        try {
            Invoke-Docker @imageArgs build api client
        } catch {
            Remove-Item -LiteralPath $imagesPending -ErrorAction SilentlyContinue
            throw "Could not build Gurach images. Check network access, free disk space and Docker, then run the installer again. Existing data was not changed. $($_.Exception.Message)"
        }
    }
    Move-Item -LiteralPath $imagesPending -Destination "$state\images.env" -Force
    Protect-PrivatePath -Path "$state\images.env"
    Move-Item -LiteralPath $envPending -Destination $envPath -Force
    Protect-PrivatePath -Path $envPath
    Assert-InstallEnv -Path $envPath

    $envFiles = @('--env-file', "$state\images.env", '--env-file', "$state\install.env")
    $compose = @('--context', 'desktop-linux', 'compose') + $envFiles + @('-f', "$payload\deploy\compose.yml")
    try {
        Invoke-Docker @compose up -d --wait --wait-timeout 180
    } catch {
        $previousPreference = $ErrorActionPreference
        try {
            $ErrorActionPreference = 'Continue'
            & $docker @compose logs --tail 35 mongodb setup api client 2>&1 | Tee-Object -FilePath "$state\install-error.log" | Out-Host
        } finally {
            $ErrorActionPreference = $previousPreference
        }
        if (Test-Path -LiteralPath "$state\install-error.log") {
            Protect-PrivatePath -Path "$state\install-error.log"
        }
        throw "Gurach services did not become ready. Existing data was not deleted. Check local port availability, free disk space and $state\install.log, then run the installer again. $($_.Exception.Message)"
    }

    Set-ItemProperty -Path $runKey -Name 'GurachDocker' -Value ('"' + $desktop + '"')
    $webPort = $env:GURACH_WEB_PORT
    if (!$webPort) {
        $webPort = Get-EnvValue -Path "$state\install.env" -Key 'GURACH_WEB_PORT'
        if (!$webPort) { $webPort = '3000' }
    }
    $appUrl = "http://localhost:$webPort"
    Write-Host "Gurach is ready at $appUrl"
    Write-Host "Initial account: gurach. Password: GURACH_INITIAL_PASSWORD in $state\install.env"
    Start-Process $appUrl
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    Write-Host "Setup log: $state\install.log"
    exit 1
} finally {
    Remove-Item -LiteralPath "$state\install.env.pending" -ErrorAction SilentlyContinue
    if ($logging) { Stop-Transcript | Out-Null }
    if ($lock) { $lock.Dispose() }
}
