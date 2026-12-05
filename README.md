# 통화 녹음 비서 (n8n + Gemini)

통화가 끝나면 녹음 파일을 폰에서 공유 한 번으로 서버에 보낸다. 서버의 n8n이 Gemini로 녹음을 직접 듣고 분석해서 아래를 자동으로 만든다.

- **텔레그램 알림**: 통화 유형·상대·요약·중요 정보·할 일·준비할 것 + 전체 대화록 .txt (분석이 끝내 실패하면 실패 알림)
- **구글 캘린더 일정**: 날짜가 정해진 약속·면접·예약·마감만 (`[면접] ○○ 1차 면접` 형식, 장소 포함)
- **Gmail 후속 메일 초안**: 내가 상대에게 보내야 할 메일이 있을 때만
- **자료조사**: 면접이면 회사 조사, 장소가 정해진 식사 약속이면 근처 맛집 3곳, 모르는 개념이면 일반 조사

![워크플로우](server/통화%20녹음%20워크플로우.png)

모두 무료로 돌아간다: Oracle Cloud Always Free 서버 + Gemini API 무료 등급 + 텔레그램 봇.
**개인 통화 내용이 오가므로 한 사람당 서버 하나**를 쓴다 (서버를 같이 쓰면 결과가 서버 주인의 텔레그램·캘린더로 간다).

---

## 1. 내 서버 만들기 (Oracle Cloud 무료, PC 꺼도 24시간 동작)

### 1-1. 오라클 가입·인스턴스 생성
1. [Oracle Cloud Free Tier](https://www.oracle.com/cloud/free/) 가입 (본인 명의 카드 인증, 무료 범위만 쓰면 과금 없음). 홈 리전은 가까운 곳(서울·춘천·도쿄 등).
2. 내 PC에서 SSH 키 만들기 (PowerShell):
   ```powershell
   ssh-keygen -t ed25519 -f $env:USERPROFILE\.ssh\oracle_n8n -C n8n-server
   ```
   `oracle_n8n`(개인 키)은 **잃어버리면 서버에 못 들어간다 → 백업**. 절대 남에게 주거나 깃에 올리지 않는다.
3. 콘솔 → Compute → Instances → **Create instance**
   - Image: **Ubuntu** (22.04/24.04)
   - Shape: **VM.Standard.A1.Flex**(ARM, 넉넉함) — 자리가 없으면 **VM.Standard.E2.1.Micro**(1GB, 스크립트가 스왑을 붙여 줌)
   - SSH keys: `oracle_n8n.pub` 내용 붙여 넣기
4. 생성 후 **Public IP**를 메모. 재시작해도 안 바뀌게 하려면 VNIC → IP administration에서 **Reserved public IP**로 바꾼다.
5. 인스턴스의 Subnet → **Security List** → Ingress Rules에 **TCP 80, 443** (Source `0.0.0.0/0`) 추가.

### 1-2. 서버에 설치 (한 번에)
```powershell
ssh -i $env:USERPROFILE\.ssh\oracle_n8n ubuntu@<서버IP>
```
서버에 들어간 뒤:
```bash
git clone <이 저장소 주소>
cd <저장소 폴더>/server
bash setup-server.sh <서버IP>
```
끝나면 **① Webhook URL ② x-api-key ③ 연결할 노드 목록**이 나온다. 키는 서버의 `server/.env`에 저장된다.

### 1-3. 편집 화면 열기 (내 PC)
- 내 PC의 `server\.env`에 `SERVER_IP=<서버IP>` 한 줄을 적고 `server\open-editor.cmd` 더블클릭 → http://localhost:5678
- 편집 화면은 외부에 열리지 않고 SSH 터널로만 들어간다. 처음 들어가면 관리자 계정을 만든다.

### 1-4. 내 계정 연결 (편집 화면에서 직접, 키·토큰은 채팅·코드에 붙이지 않기)
아래 "웹 UI에서 직접 연결할 것" 표대로 credential을 연결하고, 노드를 켜고(노드 선택 후 `D`) 오른쪽 위 **Publish**.
- 텔레그램: 폰에서 @BotFather → `/newbot` → 토큰을 n8n Telegram credential에 넣기. **봇 링크(t.me/봇아이디)로 봇을 열어 `/start`** 를 누른 뒤, @userinfobot(파란 인증 표시)에서 내 **Id** 숫자를 받아 텔레그램 노드 3개의 Chat ID에 넣는다.

## 2. 폰 설정

### 아이폰 (단축어)
1. 단축어 앱 → 새 단축어 → **URL 콘텐츠 가져오기**
   - URL: `https://<서버IP를 -로>.sslip.io/webhook/call-record`, 방법 **POST**
   - 헤더: `x-api-key` = 설치 때 나온 키
   - 본문: **파일** → 단축어 입력
2. 단축어 설정에서 **공유 시트에 표시** 켜기 (입력: 파일·미디어)
3. 통화 녹음(메모 앱 등)에서 **녹음 파일 자체**를 공유 → 이 단축어 선택. (메모 전체를 공유하면 빈 파일이 간다)

### 갤럭시 (안드로이드)
갤럭시는 기본 통화 녹음이 된다. 보내는 앱만 다르다.
1. Play 스토어에서 **HTTP Shortcuts** 설치 → 새 단축키(Regular Shortcut)
   - Method **POST**, URL 위와 같음
   - Request Headers: `x-api-key` = 키
   - Request Body: **File** (또는 Form Data에 파일 필드 이름 `file`)
2. 단축키 설정에서 **공유 메뉴에 표시(Accept files from share)** 켜기
3. 전화 앱 → 녹음 파일 → 공유 → HTTP Shortcuts → 만든 단축키

보내면 바로 `{"message":"Workflow was started"}`가 오고, 1~3분 뒤 텔레그램으로 결과가 온다.

---

## (예비) PC에서 돌리기

아래는 PC 한 대로 돌리는 방식이다. PC가 켜져 있어야 하고, 재부팅하면 터널 주소가 바뀐다. Windows 10/11.

## 처음 설치
1. 이 `call-automation` 폴더를 통째로 복사한다. 다른 사람에게 줄 때는 `.env`를 빼고 준다.
2. `setup.cmd`를 더블클릭한다.
   - WSL·Docker Desktop이 없으면 설치한다. 권한 창에서 **예**를 누른다. 설치 후 **재부팅**하고 `setup.cmd`를 다시 실행한다.
   - Docker Desktop이 처음 뜨면 약관 동의 창이 나올 수 있다. 로그인은 필요 없다.
3. 스크립트가 알아서 한다: `x-api-key`(32자) 발급 → 컨테이너 실행 → 터널 주소 반영 → Webhook 인증 credential 등록 → `call_workflow.json` 임포트·게시.
4. 마지막 화면의 **Webhook URL**과 **x-api-key**를 아이폰 단축어에 넣는다.

## 웹 UI에서 직접 연결할 것 (http://localhost:5678)
처음 접속하면 관리자 계정을 만든다. 워크플로우 **통화 녹음 업무 자동화**를 열고 아래 5개 노드에 credential을 연결한 뒤, 노드를 **활성화**하고(노드 선택 후 `D`) 오른쪽 위 **Publish**를 누른다. 노드는 credential 없이 게시할 수 없어서 꺼진 상태로 들어와 있다.

| 노드 | 연결할 credential |
|---|---|
| Gemini 통화 분석 | Google Gemini(PaLM) API — [Google AI Studio](https://aistudio.google.com/apikey)에서 받은 API 키 |
| Gemini 대체 분석 | 위와 같은 credential |
| Gemini 자료조사 | 위와 같은 credential |
| 후속 메일 초안 | Gmail OAuth2 |
| 텔레그램 리포트 / 대화록 파일 / 실패 알림 | Telegram API — @BotFather에서 받은 봇 토큰. **Chat ID**는 @userinfobot의 Id (봇에 먼저 /start 해야 함). 생성 시 `TELEGRAM_CHAT_ID` 환경변수로 넣거나 노드에서 입력 |
| 캘린더 일정 등록 | Google Calendar OAuth2 + **Calendar** 목록에서 내 캘린더 선택 |

Gmail·Calendar OAuth2는 Google Cloud 콘솔에서 OAuth 클라이언트(웹 애플리케이션)를 만들어 Client ID/Secret을 넣는다. 승인된 리디렉션 URI는 credential 창에 표시되는 주소를 쓴다(`http://localhost:5678/rest/oauth2-credential/callback`). Gmail API와 Google Calendar API를 사용 설정해야 한다.
- OAuth 앱이 **테스트** 상태면 **대상 → 테스트 사용자**에 내 Gmail을 추가해야 한다(안 하면 403 access_denied).
- 테스트 상태의 Google 로그인은 **7일마다 만료**된다. 메일·캘린더가 실패하면 n8n credential 창에서 다시 Sign in with Google.

## 모델
- 통화 분석: `gemini-3.5-flash` (최대 3번 시도). 계속 실패(503 과부하 등)하면 **Gemini 대체 분석** 노드가 `gemini-3.5-flash-lite`로 대신 분석한다. 리포트 첫 줄에 어떤 모델이 분석했는지 나온다. `gemini-2.5-flash`는 신규 사용자에게 막혀 있다.
- 대체 분석 노드도 Gemini credential이 필요하다(통화 분석과 같은 것).
- 자료조사: `gemini-3.5-flash-lite` + Google 검색. 무료 한도(429)에 자주 걸리며, 실패해도 리포트는 저장된다. 자료조사 개선은 나중에.
- 분석은 녹음 주인을 "나"로 보고, 후속 메일은 "나"가 보낼 메일만 만든다.

## 아이폰 단축어 설정
- **URL**: `https://<터널주소>/webhook/call-record`, 방법 **POST**
- **헤더**: `x-api-key` = `.env`의 `N8N_WEBHOOK_API_KEY`
- **본문**: `양식(Form)`으로 키 `file`에 녹음 파일을 넣거나, `파일`로 녹음 파일 자체를 보낸다. 둘 다 받는다.
- 응답은 바로 `{"message":"Workflow was started"}`가 온다. 분석은 서버에서 이어서 진행된다.

## 시험
```powershell
curl.exe -X POST -H "x-api-key: <키>" -F "file=@test.m4a" https://<터널주소>/webhook/call-record
```
키가 없거나 틀리면 403, 맞으면 200. 실행 기록은 n8n 웹 UI의 **Executions**에서 본다.

## 워크플로우 수정
- `workflow/build_workflow.js`를 고친 뒤 `node workflow/build_workflow.js`로 `call_workflow.json`을 다시 만든다.
- 운영 중인 서버에 반영할 때는 덮어쓰지 말고 `n8n export:workflow` → 바뀐 노드의 parameters만 교체 → `n8n import:workflow` → `n8n publish:workflow` → n8n 재시작. 이렇게 해야 화면에서 연결한 credential이 유지된다.
- 이미 임포트된 워크플로우는 `setup.cmd`가 덮어쓰지 않는다. 덮어쓰려면 `.\setup.ps1 -ReimportWorkflow` (웹 UI에서 연결한 credential과 활성화를 다시 해야 한다).

## 알아둘 것
- `trycloudflare.com` 주소는 cloudflared가 재시작될 때마다 바뀐다(PC 재부팅 포함). `setup.cmd`를 다시 실행하고 아이폰 단축어 URL도 바꾼다.
- n8n 데이터는 Docker 볼륨 `call-automation_n8n_data`에 남는다. 끄기: 이 폴더에서 `docker compose down`
