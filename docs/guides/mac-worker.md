# macOS 가계부 AI 워커 수동 운영

워커는 AP의 `/api/ai/pc/*`로 작업을 받고, 계정·대화별 폴더에서 Codex CLI를 실행합니다. AP는 Windows와 macOS 워커를 같은 공용 ID로 취급하므로 한 AP에 운영 워커 한 대만 활성화하세요. Windows 워커의 작업과 결과 전송이 끝난 뒤 Mac으로 전환합니다.

## 처음 설정하기

1. Intel 또는 Apple Silicon Mac에서 Node.js 22.13 이상 22.x와 실행 가능한 Codex CLI를 준비합니다. `node --version`과 `codex --version`으로 확인합니다. 저장소 루트에서 `./pc-agent/worker-mac.sh paths`를 실행하면 설정 없이 기본 경로가 나옵니다.
2. 저장소 루트에서 전용 설정 파일을 준비합니다. 기존 파일이 있다면 내용을 유지하며 편집합니다.

   ```sh
   umask 077
   mkdir -p worker.local
   chmod 700 worker.local
   touch worker.local/worker.env
   chmod 600 worker.local/worker.env
   ```

   ```dotenv
   AI_SERVER_URL=https://your-ap.example
   AI_WORKER_SECRET=replace-with-the-authorized-worker-secret
   # PATH로 Codex를 찾을 수 없으면 실행 가능한 파일을 지정합니다.
   # AI_CODEX_EXECUTABLE="/absolute/path/to/codex"
   ```

   실운영 AP와 동일한 워커 비밀값을 넣습니다. 로컬 모의 검증에는 루프백 주소, 합성 비밀값과 모의 CLI를 사용합니다. `AI_CODEX_EXECUTABLE`의 상대 경로는 프로젝트 루트 기준입니다. Node 경로는 필요한 경우 `AI_WORKER_NODE`로 지정합니다. 기존 macOS의 `AI_WORKER_CONFIG`와 `AI_WORKER_STATE_DIR` 재정의는 프로젝트 고정 경로로 대체되었습니다.
3. `paths`를 다시 실행해 AP별 로그인 폴더와 Keychain 서비스·계정 이름을 확인합니다. Keychain Access의 로그인 Keychain에 해당 서비스와 계정으로 암호 항목을 추가합니다. 키는 예를 들어 `openssl rand -hex 32`로 만든 64자리 16진수입니다. 키 자체를 설정 파일이나 명령 인자에 넣지 마세요. 이전 상태를 가져온다면 기존 Keychain 키를 사용합니다.
4. 출력된 전용 로그인 폴더를 만들어 그 폴더에서만 파일 방식으로 Codex에 로그인합니다. 아래 두 절대경로는 본인의 `paths` 출력과 Codex 경로로 바꿉니다.

   ```sh
   umask 077
   mkdir -p "/absolute/worker/login"
   chmod 700 "/absolute/worker/login"
   CODEX_HOME="/absolute/worker/login" "/absolute/path/to/codex" \
     -c 'cli_auth_credentials_store="file"' login
   chmod 600 "/absolute/worker/login/auth.json"
   ```

   워커는 기동 시 전용 로그인 파일을 암호화하고, 암호화가 성공하면 평문 원본을 지웁니다. 재로그인이 필요하면 워커를 종료한 뒤 같은 전용 폴더에서 로그인합니다. 개인비서의 인증 파일과 폴더를 링크하거나 복사하지 않습니다. 실제 무인 CLI 사용 허용 여부와 Keychain 접근 승인은 운영 전에 확인합니다.

`worker.local/`에는 설정, 로컬 인스턴스 기록, AP별 암호화 데이터, 로그, 세션이 있습니다. 저장소의 `*.local` 제외 패턴을 사용합니다. 이 폴더에 이미 추적되는 파일이 없는지 운영자가 확인하고, 동기화 및 백업 대상도 점검하세요. 실행 중 인증과 Codex 세션에는 금융정보가 포함될 수 있으며 디렉터리 권한으로 보호됩니다. 저장장치 암호화와 백업 접근 권한은 별도로 관리합니다.

## 기존 macOS 상태를 옮기기

1. 이전 워커를 이전 터미널에서 정상 종료합니다. 오래된 잠금이 있다면 워커와 Codex 자식이 종료됐는지 확인하고 잠금만 별도 이름으로 보관합니다. 새 워커 역시 실행 중이면 종료합니다.
2. 새 `worker.env`에 **같은 AP 주소**를 설정합니다. `paths`에 나오는 이전 상태 폴더와 새 상태 폴더를 확인합니다. 새 상태 경로가 이미 존재하면 작업을 중단하고 두 폴더를 먼저 검토하세요. 암호화된 파일이나 세션을 합치거나 덮어쓰면 복구할 수 없을 수 있습니다.
3. 원본을 그대로 두고 새 `worker.local/state/` 아래 별도의 비어 있는 준비 폴더에 이전 AP 폴더를 권한을 보존해 복사합니다. 기존 잠금은 복사하지 않습니다. 암호화 캐시·대기 결과·세션과 복구 기록을 함께 확인한 뒤, 준비 폴더를 아직 존재하지 않는 새 AP 상태 경로로 옮깁니다. 사용자 지정 이전 경로를 썼다면 그 경로에서 같은 절차를 진행합니다.
4. 기존 Keychain 항목을 사용해 새 상태를 확인합니다. 정상 확인 전까지 원본과 기존 키를 보존합니다. 기본 이전 경로에 잠금이 남아 있거나 새 경로 없이 기본 이전 상태가 발견되면 `run`은 이전 절차를 안내하고 멈춥니다. Windows 상태는 이전 대상이 아닙니다.

## 수동 명령

| 작업 | 명령 |
|---|---|
| 시작 | `./pc-agent/worker-mac.sh run` |
| 정상 종료 | 다른 터미널에서 `./pc-agent/worker-mac.sh stop` 또는 실행 중 터미널에서 Ctrl+C |
| 상태 확인 | `./pc-agent/worker-mac.sh status` |
| 최근 로그 | `./pc-agent/worker-mac.sh logs` |
| 설정·저장 경로 및 Keychain 항목 | `./pc-agent/worker-mac.sh paths` |

시작은 포그라운드 방식이므로 터미널 세션을 유지합니다. `status`, `stop`, `logs`는 AP나 `worker.env`를 읽지 않고 프로젝트의 인스턴스 기록을 사용합니다. 상태의 마지막 AP 성공 시각은 최대 약 30초 간격으로 반영되며 최근 API 오류도 표시합니다. 실시간 로그는 `paths`의 파일을 `tail -F`로 확인합니다. 워커 로그는 약 1MiB에서 회전하며 직전 파일 `worker.log.1` 하나를 보관합니다.

## 장애 복구

- 429, 일시적 5xx, 연결 장애에서는 최대 60초 간격으로 재시도합니다. 재시작하면 이미 저장된 결과를 새 Codex CLI 확인이나 새 작업 수령에 앞서 제출합니다. AP가 완료를 확인하거나 현재 실행의 만료·대체를 명시한 경우에만 결과 파일을 정리합니다.
- 세션 충돌이나 분류할 수 없는 409에서는 암호화 결과를 보존하고 종료합니다. 상태 폴더를 보존한 뒤 로그와 웹의 해당 작업을 확인합니다. 이유가 해결되기 전까지 재시작해도 같은 결과를 재전송하며 새 작업을 받지 않습니다. 401/403도 인증·작업 권한 확인이 필요합니다.
- 결과 저장에 실패하면 결과를 메모리에 유지하고 새 작업을 받지 않습니다. 1초, 3초, 10초 간격으로 재시도한 뒤 분당 최대 한 번 저장을 시도합니다. 디스크 여유와 권한을 복구할 때까지 프로세스를 유지하세요. 정상 종료 요청 시 저장을 한 번 더 시도합니다. **저장 전에 강제 종료하거나 종료 전 마지막 저장도 실패하면 메모리의 결과를 복구할 수 없습니다.**
- 강제 종료 후 `worker.local/instance.lock`이 남을 수 있습니다. `status`는 워커 PID와 시작 시각을 비교합니다. 마지막 Codex 그룹 번호만으로 프로세스의 소유권을 판단하지 마세요. 워커와 자식이 종료됐음을 확인한 뒤에만 잠금 폴더를 다른 이름으로 옮깁니다. AP별 인증·결과·작업 폴더는 보존합니다. Windows의 기존 잠금은 기존 AP 상태 폴더에 있습니다.
- 배정 응답이 유실됐거나 분석 도중 종료됐으면 AP에 실행 중 작업이 남을 수 있습니다. 웹에서 연결 이상이 표시된 뒤 해당 질문을 재시도합니다. 잠자기 중에는 서버 lease가 만료될 수 있으며 재부팅 뒤에는 수동으로 다시 시작해야 합니다.
