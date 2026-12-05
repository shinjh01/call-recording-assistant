# 통화 녹음 자동화 서버 설치/실행 스크립트 (Windows 10/11)
# 사용: setup.cmd 더블클릭, 또는 PowerShell에서 .\setup.ps1
# 하는 일: WSL·Docker Desktop 설치 확인(없으면 설치) → .env 생성(x-api-key 32자 자동 발급)
#          → docker compose up -d → trycloudflare 주소 추출 → n8n에 반영
#          → x-api-key credential 등록 → call_workflow.json 임포트·게시 → 결과 출력
# 옵션: -ReimportWorkflow  이미 있는 워크플로우를 call_workflow.json으로 덮어쓴다(웹 UI에서 연결한 credential도 다시 연결해야 함)
param([switch]$ReimportWorkflow)
$ErrorActionPreference = 'Continue'
Set-Location -LiteralPath $PSScriptRoot
[Console]::OutputEncoding = [Text.Encoding]::UTF8

function Write-Step($msg) { Write-Host "`n▶ $msg" -ForegroundColor Cyan }
function Wait-Enter { try { Read-Host '엔터를 누르면 닫힙니다' | Out-Null } catch {} }
function Stop-Setup($msg) { Write-Host "`n✖ $msg" -ForegroundColor Red; Wait-Enter; exit 1 }

$dockerBin = 'C:\Program Files\Docker\Docker\resources\bin'
$dockerApp = 'C:\Program Files\Docker\Docker\Docker Desktop.exe'
if (Test-Path $dockerBin) { $env:Path = "$dockerBin;$env:Path" }

# 1) WSL 2
Write-Step 'WSL 확인'
wsl.exe --status *> $null
if ($LASTEXITCODE -ne 0) {
    Write-Host 'WSL이 없습니다. 관리자 권한으로 설치합니다 (권한 창에서 "예").'
    $p = Start-Process wsl.exe -ArgumentList '--install','--no-distribution' -Verb RunAs -Wait -PassThru
    if ($p.ExitCode -ne 0) { Stop-Setup "WSL 설치 실패 (exit $($p.ExitCode)). 관리자 PowerShell에서 'wsl --install --no-distribution' 실행 후 재부팅하세요." }
    $needReboot = $true
}

# 2) Docker Desktop
Write-Step 'Docker Desktop 확인'
if (-not (Test-Path $dockerApp)) {
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { Stop-Setup 'winget이 없습니다. https://www.docker.com/products/docker-desktop 에서 Docker Desktop을 설치한 뒤 다시 실행하세요.' }
    Write-Host 'Docker Desktop을 설치합니다 (약 600MB, 권한 창에서 "예").'
    winget install -e --id Docker.DockerDesktop --accept-package-agreements --accept-source-agreements
    if (-not (Test-Path $dockerApp)) { Stop-Setup 'Docker Desktop 설치를 확인하지 못했습니다.' }
    $needReboot = $true
}
if ($needReboot) {
    Write-Host "`n설치가 끝났습니다. PC를 재부팅한 뒤 이 스크립트를 다시 실행하세요." -ForegroundColor Yellow
    Wait-Enter; exit 0
}
$env:Path = "$dockerBin;$env:Path"

# 3) Docker 엔진 실행 대기
Write-Step 'Docker 엔진 실행 확인'
docker info *> $null
if ($LASTEXITCODE -ne 0) {
    Write-Host 'Docker Desktop을 시작합니다. 처음이면 약관 동의 창이 뜰 수 있습니다.'
    Start-Process $dockerApp
    $deadline = (Get-Date).AddMinutes(4)
    do { Start-Sleep 5; docker info *> $null } while ($LASTEXITCODE -ne 0 -and (Get-Date) -lt $deadline)
    if ($LASTEXITCODE -ne 0) { Stop-Setup 'Docker 엔진이 4분 안에 뜨지 않았습니다. Docker Desktop 창을 확인한 뒤 다시 실행하세요.' }
}

# 4) .env 준비
function Get-EnvMap { $m = [ordered]@{}; if (Test-Path .env) { Get-Content .env -Encoding UTF8 | ForEach-Object { if ($_ -match '^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$') { $m[$matches[1]] = $matches[2] } } }; $m }
function Set-EnvValue($key, $value) {
    $lines = @(); if (Test-Path .env) { $lines = @(Get-Content .env -Encoding UTF8) }
    $found = $false
    $lines = $lines | ForEach-Object { if ($_ -match "^\s*$key=") { $found = $true; "$key=$value" } else { $_ } }
    if (-not $found) { $lines = @($lines) + "$key=$value" }
    [IO.File]::WriteAllLines((Join-Path $PSScriptRoot '.env'), [string[]]$lines, (New-Object Text.UTF8Encoding $false))
}
Write-Step '.env 준비'
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
if ((Get-EnvMap)['N8N_WEBHOOK_API_KEY'] -cnotmatch '^[A-Za-z0-9]{32}$') {
    # 영문 대소문자+숫자 32자. 편향 없이 뽑으려고 248 이상 바이트는 버린다.
    $chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create(); $sb = New-Object Text.StringBuilder
    $buf = New-Object byte[] 1
    while ($sb.Length -lt 32) { $rng.GetBytes($buf); if ($buf[0] -lt 248) { [void]$sb.Append($chars[$buf[0] % 62]) } }
    Set-EnvValue 'N8N_WEBHOOK_API_KEY' $sb.ToString()
    Write-Host 'x-api-key(32자)를 새로 만들었습니다.'
}

# 5) 컨테이너 실행
Write-Step 'docker compose up -d'
Write-Host '(처음이면 이미지 다운로드로 몇 분 걸립니다)'
docker compose up -d --quiet-pull
if ($LASTEXITCODE -ne 0) { Stop-Setup 'docker compose up 실패. 위 오류를 확인하세요.' }

# 6) 터널 주소 추출 (재시작마다 바뀜)
Write-Step 'Cloudflare 터널 주소 찾는 중'
$url = $null; $deadline = (Get-Date).AddSeconds(90)
while (-not $url -and (Get-Date) -lt $deadline) {
    Start-Sleep 3
    $log = (docker logs cloudflared 2>&1 | Out-String)
    $hits = [regex]::Matches($log, 'https://[a-z0-9-]+\.trycloudflare\.com')
    if ($hits.Count) { $url = $hits[$hits.Count - 1].Value }
}
if (-not $url) { Stop-Setup "터널 주소를 찾지 못했습니다. 'docker compose logs cloudflared'를 확인하세요." }

if ((Get-EnvMap)['WEBHOOK_URL'] -ne "$url/") {
    Set-EnvValue 'WEBHOOK_URL' "$url/"
    Write-Host 'n8n에 새 주소를 반영합니다.'
    docker compose up -d n8n *> $null
}

Write-Step '외부에서 n8n 응답 확인'
$ok = $false; $deadline = (Get-Date).AddSeconds(120)
while (-not $ok -and (Get-Date) -lt $deadline) {
    Start-Sleep 3
    $code = curl.exe -s -o NUL -w '%{http_code}' "$url/healthz"
    $ok = ($code -eq '200')
}
if (-not $ok) { Write-Host "주의: $url/healthz 가 아직 200을 주지 않습니다(마지막 $code). 잠시 뒤 브라우저로 확인하세요." -ForegroundColor Yellow }

# 7) x-api-key credential + 워크플로우 설치
$key = (Get-EnvMap)['N8N_WEBHOOK_API_KEY']
$wfId = 'callRecordFlow01'
function Invoke-N8n { docker exec -u node n8n n8n @args 2>&1 | Out-String }
function Copy-ToN8n($src, $dest) {
    docker cp $src "n8n:$dest" *> $null
    docker exec -u root n8n chmod 644 $dest *> $null
}

Write-Step 'x-api-key credential 등록'
# 키 값은 .env에만 있고, 임시 파일로 넣은 뒤 바로 지운다.
$cred = @(@{ id = 'callRecordApiKey'; name = 'x-api-key (통화 녹음 Webhook)'; type = 'httpHeaderAuth'; data = @{ name = 'x-api-key'; value = $key } })
$tmp = Join-Path $env:TEMP ("n8n-cred-" + [guid]::NewGuid() + '.json')
[IO.File]::WriteAllText($tmp, (ConvertTo-Json -InputObject $cred -Depth 5), (New-Object Text.UTF8Encoding $false))
Copy-ToN8n $tmp '/tmp/cred.json'
$out = Invoke-N8n import:credentials --input=/tmp/cred.json; $rc = $LASTEXITCODE
docker exec -u root n8n rm -f /tmp/cred.json *> $null; Remove-Item $tmp -Force
if ($rc -ne 0) { Stop-Setup "credential 등록 실패:`n$out" }

Write-Step '워크플로우 임포트'
Invoke-N8n export:workflow --id=$wfId --output=/tmp/wf-exists.json | Out-Null
$exists = ($LASTEXITCODE -eq 0)
docker exec -u root n8n rm -f /tmp/wf-exists.json *> $null
if ($exists -and -not $ReimportWorkflow) {
    Write-Host '이미 있습니다. 웹 UI에서 바꾼 내용을 지키려고 덮어쓰지 않습니다. (덮어쓰기: setup.ps1 -ReimportWorkflow)'
} else {
    Copy-ToN8n (Join-Path $PSScriptRoot 'call_workflow.json') '/tmp/call_workflow.json'
    $out = Invoke-N8n import:workflow --input=/tmp/call_workflow.json; $rc = $LASTEXITCODE
    docker exec -u root n8n rm -f /tmp/call_workflow.json *> $null
    if ($rc -ne 0) { Stop-Setup "워크플로우 임포트 실패:`n$out" }
    Write-Host '임포트했습니다.'
}

Write-Step '워크플로우 게시(Webhook 활성화)'
$out = Invoke-N8n publish:workflow --id=$wfId
if ($LASTEXITCODE -ne 0) { Stop-Setup "게시 실패:`n$out" }
# CLI로 바꾼 게시 상태는 실행 중인 n8n이 다시 읽어야 반영된다.
docker compose restart n8n *> $null
$deadline = (Get-Date).AddSeconds(120)
do { Start-Sleep 3; $code = curl.exe -s -o NUL -w '%{http_code}' "$url/healthz" } while ($code -ne '200' -and (Get-Date) -lt $deadline)

Write-Host ''
Write-Host '==================================================================' -ForegroundColor Green
Write-Host '  외부 접속 주소 (아이폰 LTE/5G에서도 접속 가능)' -ForegroundColor Green
Write-Host "  $url" -ForegroundColor Yellow
Write-Host ''
Write-Host '  아이폰 단축어 Webhook URL' -ForegroundColor Green
Write-Host "  $url/webhook/call-record" -ForegroundColor Yellow
Write-Host "  x-api-key : $key" -ForegroundColor Yellow
Write-Host ''
Write-Host "  n8n 편집기 (이 PC) : http://localhost:5678"
Write-Host '  ※ cloudflared를 재시작하면 주소가 바뀝니다. 다시 이 스크립트를 실행하세요.'
Write-Host '==================================================================' -ForegroundColor Green
