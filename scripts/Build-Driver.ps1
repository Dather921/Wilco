$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot
$output=Join-Path $root 'native\bin\publish'
New-Item -ItemType Directory -Force -Path $output | Out-Null
$compiler=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if(!(Test-Path $compiler)){throw 'Windows .NET Framework C# compiler is missing'}
& $compiler /nologo /target:exe /platform:x64 /r:System.Web.Extensions.dll /r:System.Windows.Forms.dll "/out:$output\WindowsDriver.exe" (Join-Path $root 'native\WindowsDriver.cs')
if($LASTEXITCODE -ne 0){throw 'Driver compilation failed'}
Write-Output 'Windows driver built.'
# The production wake engine is built separately with scripts/build-native-wake.py.

$wpf=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\WPF'
& $compiler /nologo /target:exe /platform:x64 /r:System.Web.Extensions.dll "/r:$wpf\UIAutomationClient.dll" "/r:$wpf\UIAutomationTypes.dll" "/r:$wpf\WindowsBase.dll" "/out:$output\WindowsInspect.exe" (Join-Path $root 'native\WindowsInspect.cs')
if($LASTEXITCODE -ne 0){throw 'Structured desktop driver compilation failed'}
Write-Output 'Structured desktop driver built.'
& $compiler /nologo /target:exe /platform:x64 /r:System.Windows.Forms.dll "/out:$output\InputMonitor.exe" (Join-Path $root 'native\InputMonitor.cs')
if($LASTEXITCODE -ne 0){throw 'Input monitor compilation failed'}
Write-Output 'Desktop takeover monitor built.'

& $compiler /nologo /target:exe /platform:x64 /r:System.Web.Extensions.dll "/out:$output\WindowProbe.exe" (Join-Path $root 'native\WindowProbe.cs')
if($LASTEXITCODE -ne 0){throw 'Window probe compilation failed'}
Write-Output 'Independent window responsiveness probe built.'
