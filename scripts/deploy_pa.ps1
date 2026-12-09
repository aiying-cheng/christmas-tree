# 把本地改动推到 PythonAnywhere（需要 PA 的 API token）
# 用法： .\scripts\deploy_pa.ps1 -Token <token> [-Files a,b,c]
param(
  [Parameter(Mandatory = $true)][string]$Token,
  [string]$User = 'w20070318',
  [string]$RemoteRoot = '/home/w20070318/christmas_tree',
  [string[]]$Files,
  [switch]$AllJs
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $root
$api = "https://www.pythonanywhere.com/api/v0/user/$User"
$headers = @{ Authorization = "Token $Token" }

if (-not $Files) {
  if ($AllJs) {
    $Files = @(Get-ChildItem static\js\*.js | ForEach-Object { "static/js/$($_.Name)" })
    $Files += (Get-ChildItem templates\*.html | ForEach-Object { "templates/$($_.Name)" })
  } else {
    $Files = @()
  }
}
if ($Files.Count -eq 0) { throw '没有要部署的文件（用 -Files 或 -AllJs）' }

# 先验证 token
$probe = Invoke-WebRequest -Uri "$api/cpu/" -Headers $headers -TimeoutSec 30 -UseBasicParsing
Write-Host "token ok ($($probe.StatusCode))" -ForegroundColor Green

foreach ($rel in $Files) {
  $local = Join-Path $root ($rel -replace '/', '\')
  if (-not (Test-Path $local)) { Write-Warning "跳过（找不到）：$rel"; continue }
  $uri = "$api/files/path$RemoteRoot/$rel"
  $form = @{ content = Get-Item $local }
  $r = Invoke-WebRequest -Uri $uri -Method Post -Headers $headers -Form $form -TimeoutSec 180 -UseBasicParsing
  $color = if ($r.StatusCode -eq 200) { 'Green' } else { 'Red' }
  Write-Host ("{0} -> {1}" -f $rel, $r.StatusCode) -ForegroundColor $color
}

$reload = Invoke-WebRequest -Uri "$api/webapps/$User.pythonanywhere.com/reload/" -Method Post -Headers $headers -TimeoutSec 60 -UseBasicParsing
Write-Host "reload -> $($reload.Content)" -ForegroundColor Green
