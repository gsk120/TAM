# Windows AI 워커 실행 명령어

모든 명령은 Windows PowerShell에서 이 저장소의 루트 폴더를 연 뒤 실행합니다.

## 처음 실행할 때

Node.js 20이 필요합니다. 저장소를 처음 받았거나 의존성이 바뀌었다면 설치합니다.

```powershell
node --version
npm.cmd ci
```

Codex CLI가 없다면 설치합니다.

```powershell
npm.cmd install -g @openai/codex
```

워커를 실행할 Windows 계정에서 Codex에 로그인합니다.

```powershell
codex --version
codex login
```

워커는 기본적으로 사용자 홈의 `.codex\auth.json`을 사용합니다. `CODEX_HOME`을 따로 설정했다면 같은 PowerShell에서 로그인과 워커 실행을 진행합니다.

## 운영 워커 시작

아래 주소를 실제 운영 AP의 HTTPS 기본 주소로 바꾸고, 프롬프트가 나오면 운영 서버의 `AI_WORKER_SECRET`과 같은 값을 입력합니다. 입력은 화면에 표시되지 않습니다. 주소에 `/api` 같은 경로를 붙이지 않습니다.

```powershell
$workerSecret = Read-Host 'AI_WORKER_SECRET' -AsSecureString
$env:AI_WORKER_SECRET = [System.Net.NetworkCredential]::new('', $workerSecret).Password
Remove-Variable workerSecret

node .\pc-agent\index.mjs run https://YOUR-SERVICE.run.app
```

`AP 인증 완료`가 출력되면 운영 웹의 AI 분석 탭에서 질문을 보냅니다. 워커가 실행되는 동안 PowerShell 창을 열어 둡니다.

명령에 적은 주소가 `AI_SERVER_URL`보다 우선합니다. 주소를 생략하면 워커가 환경 변수나 `.env`의 `AI_SERVER_URL`을 사용합니다.

## 로컬 테스트 기동 절차

로컬 AP(API 서버)와 Windows 워커를 같은 PC의 별도 PowerShell 창에서 실행합니다. 아래 두 창에 같은 **로컬 테스트용** 비밀값을 입력합니다. 입력은 화면에 표시되지 않습니다.

**창 1 · 로컬 AP와 웹 시작**

```powershell
$env:AI_ENABLED = 'true'
$workerSecret = Read-Host 'AI_WORKER_SECRET' -AsSecureString
$env:AI_WORKER_SECRET = [System.Net.NetworkCredential]::new('', $workerSecret).Password
Remove-Variable workerSecret

npm.cmd run dev
```

**창 2 · 워커를 로컬 AP에 연결**

```powershell
$workerSecret = Read-Host 'AI_WORKER_SECRET' -AsSecureString
$env:AI_WORKER_SECRET = [System.Net.NetworkCredential]::new('', $workerSecret).Password
Remove-Variable workerSecret

node .\pc-agent\index.mjs run http://localhost:5173
```

명령에 적은 주소는 `AI_SERVER_URL` 환경 변수나 `.env`보다 우선합니다. 워커는 `http://localhost:5173`에 연결하고, Vite가 `/api` 요청을 로컬 Express 서버(`8080`)로 전달합니다. `AP 인증 완료`가 출력되면 브라우저에서도 `http://localhost:5173`을 열고, AI 사용 권한이 있는 로컬 테스트 계정으로 질문을 보냅니다. 로컬 AP가 사용하는 DB도 테스트용인지 확인합니다.

## 종료와 재시작

- **종료**하려면 워커 창에서 `Ctrl+C`를 누릅니다. 현재 PowerShell에서 비밀값까지 지우려면 `Remove-Item Env:AI_WORKER_SECRET`을 실행합니다.
- **다시 시작**하려면 같은 Windows 계정에서 연결할 AP 주소를 명시해 실행합니다. 새 PowerShell 창에서는 환경 변수도 다시 설정합니다.

Windows 워커에서 지원하는 명령은 `run`입니다. 예전 `pair` 절차는 폐기됐습니다. Windows에서는 실행 중인 PowerShell 창에서 로그를 확인합니다.

## Codex를 찾지 못할 때

먼저 PATH에 잡힌 설치 위치를 확인합니다.

```powershell
where.exe codex
```

`codex.exe`를 직접 지정하려면 실제 경로로 바꿔 실행합니다.

```powershell
$env:AI_CODEX_EXECUTABLE = 'C:\tools\codex.exe'
node .\pc-agent\index.mjs run https://YOUR-SERVICE.run.app
```

npm 설치본의 JS 진입 파일을 직접 지정하려면 다음 명령을 사용합니다. PATH에서 `codex.exe`를 찾으면 워커가 그 실행 파일을 우선 사용합니다.

```powershell
Remove-Item Env:AI_CODEX_EXECUTABLE -ErrorAction SilentlyContinue
$env:AI_CODEX_JS = Join-Path (npm.cmd root -g) '@openai\codex\bin\codex.js'
Test-Path $env:AI_CODEX_JS
node .\pc-agent\index.mjs run https://YOUR-SERVICE.run.app
```

로컬 테스트 중이라면 위 명령의 운영 주소를 `http://localhost:5173`으로 바꿉니다.

## 자주 나오는 오류

| 메시지 | 확인할 항목 |
|---|---|
| `AI_WORKER_SECRET` 설정 오류 | 비밀값에 공백이 없고 32자 이상인지, 서버와 동일한지 확인합니다. 실제 비밀값은 Git에 올리지 않습니다. |
| `AP 인증 또는 작업 권한 오류` | 서버 주소와 비밀값, 서버의 `AI_ENABLED` 설정 및 테스트 계정의 AI 사용 권한을 확인합니다. |
| `Codex 로그인 파일이 없습니다` | 워커를 실행하는 Windows 계정과 `CODEX_HOME` 설정을 확인하고 `codex login`을 실행합니다. |
| `Windows 자격 증명 처리 실패` | 워커가 같은 Windows 계정에서 실행 중인지, Windows PowerShell 실행 정책이 저장소의 `pc-agent\credential.ps1` 실행을 허용하는지 확인합니다. |
