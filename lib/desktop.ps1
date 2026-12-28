$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$session = (Get-Process -Id $PID).SessionId
$desktop = [Environment]::GetFolderPath('DesktopDirectory')
$common = [Environment]::GetFolderPath('CommonDesktopDirectory')
$targets = @(Get-CimInstance -ClassName Win32_Process -Filter "Name='pace-forge-desktop.exe'")
$items = foreach ($app in $targets) {
    $parent = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=$($app.ParentProcessId)"
    $file = Get-Item -LiteralPath $app.ExecutablePath
    $win = Get-Process -Id $app.ProcessId
    $ports = @(Get-NetTCPConnection -State Listen -OwningProcess $app.ProcessId -ErrorAction SilentlyContinue |
        Where-Object { $_.LocalAddress -in '127.0.0.1','::1' } |
        ForEach-Object { [pscustomobject]@{host=$_.LocalAddress; port=[int]$_.LocalPort} })
    $owner = (Invoke-CimMethod -InputObject $app -MethodName GetOwnerSid).Sid
    $ok = $null -ne $parent -and $parent.ExecutablePath -eq "$env:SystemRoot\explorer.exe" -and
          $parent.SessionId -eq $session -and $app.SessionId -eq $session -and
          $parent.CreationDate -le $app.CreationDate -and $owner -eq $me
    [pscustomobject]@{
        pid = $app.ProcessId
        birth = $app.CreationDate.ToFileTimeUtc().ToString()
        desktop = ($file.DirectoryName -in @($desktop,$common))
        version = $file.VersionInfo.ProductVersion
        window = ($win.MainWindowHandle -ne 0)
        explorer = [bool]$ok
        reason = $(if (!$parent) { 'parent-exited' } elseif (!$ok) { 'not-interactive-explorer' } else { 'ok' })
        ports = $ports
    }
}
ConvertTo-Json -InputObject @($items) -Compress -Depth 5
