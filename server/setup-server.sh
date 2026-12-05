#!/usr/bin/env bash
# 오라클 클라우드(Ubuntu) 무료 서버에 통화 녹음 자동화를 한 번에 설치한다.
# 사용: 저장소를 받은 뒤  cd call-automation/server && bash setup-server.sh <서버 공인 IP>
# 하는 일: Docker 설치 → 80/443 방화벽 열기 → (메모리 2GB 미만이면) 스왑 3GB → .env 생성(키 자동 발급)
#          → n8n + Caddy 실행 → x-api-key credential 등록 → 워크플로우 임포트·게시 → 결과 출력
# 비밀값은 이 서버의 server/.env 에만 저장된다. Gemini·Google·텔레그램 연결은 n8n 화면에서 직접 한다.
set -euo pipefail
cd "$(dirname "$0")"

IP="${1:-}"
if [[ -z "$IP" ]]; then
  echo "사용법: bash setup-server.sh <서버 공인 IP>   (오라클 콘솔 > 인스턴스 > Public IP)"; exit 1
fi
if ! [[ "$IP" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then echo "IP 형식이 아닙니다: $IP"; exit 1; fi
HOST="${IP//./-}.sslip.io"
step() { printf '\n\033[36m▶ %s\033[0m\n' "$1"; }

step "Docker 설치"
if ! command -v docker >/dev/null; then
  sudo apt-get update -y
  sudo apt-get install -y docker.io docker-compose-v2
  sudo systemctl enable --now docker
fi
sudo docker compose version >/dev/null

step "방화벽 80/443 열기 (오라클 Ubuntu 이미지는 기본으로 막혀 있음)"
for p in 80 443; do
  sudo iptables -C INPUT -p tcp --dport "$p" -m state --state NEW -j ACCEPT 2>/dev/null \
    || sudo iptables -I INPUT 5 -p tcp --dport "$p" -m state --state NEW -j ACCEPT
done
if command -v netfilter-persistent >/dev/null; then sudo netfilter-persistent save; fi
echo "※ 오라클 콘솔의 Security List(수신 규칙)에도 TCP 80, 443을 열어야 한다."

step "스왑 확인"
MEM_MB=$(free -m | awk '/^Mem:/{print $2}')
if [[ "$MEM_MB" -lt 2000 ]] && ! swapon --show | grep -q swapfile; then
  sudo fallocate -l 3G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
  grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
  echo "스왑 3GB 추가 (메모리 ${MEM_MB}MB)"
else
  echo "건너뜀 (메모리 ${MEM_MB}MB)"
fi

step ".env 만들기"
touch .env
getv() { grep -E "^$1=" .env | head -1 | cut -d= -f2- || true; }
setv() { if grep -qE "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else echo "$1=$2" >> .env; fi; }
KEY="$(getv N8N_WEBHOOK_API_KEY)"
[[ -z "$KEY" ]] && KEY="$(openssl rand -hex 16)"
setv SERVER_IP "$IP"; setv PUBLIC_HOST "$HOST"; setv N8N_WEBHOOK_API_KEY "$KEY"
chmod 600 .env

step "n8n + Caddy 실행"
sudo docker compose up -d
echo -n "n8n 준비 기다리는 중"
for i in $(seq 1 90); do
  if sudo docker exec n8n wget -qO- http://127.0.0.1:5678/healthz >/dev/null 2>&1; then echo " 완료"; break; fi
  echo -n "."; sleep 5
done

n8n() { sudo docker exec -u node n8n n8n "$@"; }

step "x-api-key credential 등록"
printf '[{"id":"callRecordApiKey","name":"x-api-key (통화 녹음 Webhook)","type":"httpHeaderAuth","data":{"name":"x-api-key","value":"%s"}}]' "$KEY" > /tmp/cred.json
sudo docker cp /tmp/cred.json n8n:/tmp/cred.json && rm -f /tmp/cred.json
n8n import:credentials --input=/tmp/cred.json
sudo docker exec n8n rm -f /tmp/cred.json

step "워크플로우 임포트·게시"
if n8n list:workflow 2>/dev/null | grep -q '^callRecordFlow01|'; then
  echo "이미 있음 → 건너뜀 (덮어쓰면 화면에서 연결한 credential이 풀린다)"
else
  sudo docker cp ../call_workflow.json n8n:/tmp/call_workflow.json
  n8n import:workflow --input=/tmp/call_workflow.json
  n8n publish:workflow --id=callRecordFlow01
  sudo docker compose restart n8n
fi

cat <<EOF

========================================================
 설치 완료
 ① Webhook URL : https://$HOST/webhook/call-record
 ② x-api-key   : $KEY
    (이 서버의 call-automation/server/.env 에 저장됨)
 ③ n8n 편집 화면: 내 PC에서 SSH 터널로 접속 (README "편집 화면 열기")
    처음 접속하면 관리자 계정을 만들고, 아래 노드에 credential을 연결한 뒤 켜고 Publish:
    - Gemini 통화 분석 / Gemini 대체 분석 / Gemini 자료조사 : Google Gemini API 키
    - 후속 메일 초안 : Gmail OAuth2
    - 캘린더 일정 등록 : Google Calendar OAuth2 + 내 캘린더 선택
    - 텔레그램 리포트 / 대화록 파일 / 실패 알림 : 텔레그램 봇 토큰 + 내 Chat ID
 시험: curl -X POST -H "x-api-key: $KEY" -F "file=@test.m4a" https://$HOST/webhook/call-record
========================================================
EOF
