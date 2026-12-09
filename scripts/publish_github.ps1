# 用 GitHub PAT（classic，勾 repo 权限）建仓库、推送、开 Pages
# 用法： .\scripts\publish_github.ps1 -Token ghp_xxx [-Repo christmas-tree]
param(
  [Parameter(Mandatory = $true)][string]$Token,
  [string]$Repo = 'christmas-tree'
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $root

$api = 'https://api.github.com'
$headers = @{
  Authorization        = "Bearer $Token"
  Accept               = 'application/vnd.github+json'
  'X-GitHub-Api-Version' = '2022-11-28'
  'User-Agent'         = 'xmas-publisher'
}

# 1) 当前用户
$me = Invoke-RestMethod -Uri "$api/user" -Headers $headers -TimeoutSec 30
$owner = $me.login
Write-Host "GitHub 用户：$owner" -ForegroundColor Green

# 2) 建仓库（已存在就跳过）
$body = @{ name = $Repo; private = $false; description = '圣诞树礼物：粒子 WebGL 圣诞树 + 手势 + 照片分享' } | ConvertTo-Json
try {
  Invoke-RestMethod -Uri "$api/user/repos" -Method Post -Headers $headers -Body $body -ContentType 'application/json' -TimeoutSec 60 | Out-Null
  Write-Host "仓库已创建：$owner/$Repo" -ForegroundColor Green
} catch {
  if ($_.Exception.Response.StatusCode.value__ -eq 422) {
    Write-Host "仓库已存在，继续推送：$owner/$Repo" -ForegroundColor Yellow
  } else { throw }
}

# 3) 推送（token 只放在这次 push 的 URL 里，不写进 .git/config）
$branch = (git rev-parse --abbrev-ref HEAD).Trim()
git remote remove origin 2>$null | Out-Null
git remote add origin "https://github.com/$owner/$Repo.git"
git -c http.extraheader="AUTHORIZATION: basic $([Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes("x-access-token:$Token")))" push -u origin $branch
Write-Host "已推送到 origin/$branch" -ForegroundColor Green

# 4) 打开 Pages（root 分支）
$pages = @{ source = @{ branch = $branch; path = '/' } } | ConvertTo-Json -Depth 5
try {
  Invoke-RestMethod -Uri "$api/repos/$owner/$Repo/pages" -Method Post -Headers $headers -Body $pages -ContentType 'application/json' -TimeoutSec 60 | Out-Null
  Write-Host "Pages 已开启" -ForegroundColor Green
} catch {
  Write-Host "Pages 开启失败（可能已开或需手动）：$($_.Exception.Message)" -ForegroundColor Yellow
}

"仓库：https://github.com/$owner/$Repo"
"演示：https://$owner.github.io/$Repo/"
