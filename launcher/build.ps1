# Rebuild with the .NET Framework included with Windows. No NuGet dependencies.
param([switch]$Stage)
$ErrorActionPreference = 'Stop'
$base = Split-Path -Parent $PSScriptRoot
$fx = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$csc = Join-Path $fx 'csc.exe'
$target = Join-Path $base 'PaceForgeRunner.exe'
if ($Stage) { $target = Join-Path $base 'PaceForgeRunner.next.exe' }
$icon = Join-Path $PSScriptRoot 'Runner.ico'
Add-Type -AssemblyName System.Drawing
$memory = [IO.MemoryStream]::new()
$bin = [IO.BinaryWriter]::new($memory)
$sizes = @(16,24,32,48,64,128,256)
$bin.Write([uint16]0)
$bin.Write([uint16]1)
$bin.Write([uint16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
$images = [System.Collections.Generic.List[byte[]]]::new()
foreach ($size in $sizes) {
    $im = [Drawing.Bitmap]::new($size,$size)
    $g = [Drawing.Graphics]::FromImage($im)
    $g.SmoothingMode = 'AntiAlias'
    $g.ScaleTransform($size/100.0, $size/100.0)
    $navy = [Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml('#10333C'))
    $mint = [Drawing.Pen]::new([Drawing.ColorTranslator]::FromHtml('#44E1BE'),[single]7)
    $g.FillEllipse($navy,1,1,98,98)
    $g.DrawEllipse($mint,14,14,72,72)
    $g.FillPolygon([Drawing.Brushes]::White,[Drawing.Point[]]@([Drawing.Point]::new(41,30),[Drawing.Point]::new(70,50),[Drawing.Point]::new(41,70)))
    $ms = [IO.MemoryStream]::new()
    $im.Save($ms,[Drawing.Imaging.ImageFormat]::Png)
    $data=$ms.ToArray()
    $images.Add($data)
    $ms.Dispose();$g.Dispose();$im.Dispose();$navy.Dispose();$mint.Dispose()
    $bin.Write([byte]($size%256));$bin.Write([byte]($size%256))
    $bin.Write([uint16]0);$bin.Write([uint16]1);$bin.Write([uint16]32)
    $bin.Write([uint32]$data.Length);$bin.Write([uint32]$offset)
    $offset += $data.Length
}
foreach($data in $images){$bin.Write([byte[]]$data)}
$bin.Flush()
[IO.File]::WriteAllBytes($icon,$memory.ToArray())
$bin.Dispose()
$memory.Dispose()
$arguments = @('/nologo','/target:winexe','/platform:x64','/optimize+','/codepage:65001',
    "/out:$target","/win32icon:$icon","/resource:$PSScriptRoot\Panel.xaml,Panel.xaml",
    "/resource:$PSScriptRoot\Decision.xaml,Decision.xaml",
    '/reference:System.Web.Extensions.dll','/reference:System.Xaml.dll',
    "/reference:$fx\WPF\PresentationFramework.dll","/reference:$fx\WPF\PresentationCore.dll",
    "/reference:$fx\WPF\WindowsBase.dll","$PSScriptRoot\Runner.cs")
& $csc @arguments
if ($LASTEXITCODE -ne 0) {throw 'Launcher compilation failed'}
Get-Item -LiteralPath $target | Select-Object FullName,Length
