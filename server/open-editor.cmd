@echo off
rem 오라클 서버의 n8n 편집 화면을 이 PC의 http://localhost:5678 로 연다 (SSH 터널).
rem 서버 IP는 server\.env 의 SERVER_IP, 키는 %USERPROFILE%\.ssh\oracle_n8n 을 쓴다.
rem 이 창을 닫으면 연결이 끊긴다. PC의 로컬 n8n(docker compose)이 켜져 있으면 5678 포트가 겹치니 먼저 끈다.
set SERVER_IP=
for /f "usebackq tokens=1,* delims==" %%a in ("%~dp0.env") do if "%%a"=="SERVER_IP" set SERVER_IP=%%b
if "%SERVER_IP%"=="" (
  echo server\.env 에 SERVER_IP=서버IP 를 적어 주세요.
  pause
  exit /b 1
)
set KEY=%USERPROFILE%\.ssh\oracle_n8n
echo n8n editor: http://localhost:5678  (close this window to disconnect)
start "" http://localhost:5678
ssh -i "%KEY%" -o ServerAliveInterval=30 -N -L 5678:127.0.0.1:5678 ubuntu@%SERVER_IP%
pause
