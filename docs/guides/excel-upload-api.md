# TAM 외부 엑셀 업로드 API

외부 프로그램은 거래내역과 총자산이 들어 있는 엑셀 파일을 한 번에 제출할 수 있습니다. TAM은 웹 미리보기에서 기본 선택되는 신규 거래와 기존 연결 자산을 반영하고, 두 처리의 결과를 반환합니다. 토곰이(닷츠)에 결과를 전달하는 작업은 호출 프로그램에서 진행합니다.

## 요청

`POST /api/imports/excel`에 HTTPS로 요청합니다.

| 위치 | 이름 | 규칙 |
| --- | --- | --- |
| 헤더 | `Authorization` | `Bearer <업로드 토큰>` |
| 헤더 | `Idempotency-Key` | 필수. 영문·숫자·밑줄·하이픈 16~100자. 업로드 작업마다 새 값을 만들고 재시도에는 같은 값을 사용합니다. |
| 본문 | `memberName` | 필수. 토큰에 연결된 TAM 계정에 등록된 구성원 이름과 정확히 일치해야 합니다. |
| 본문 | `file` | 필수. `.xlsx` 또는 `.xls` 파일 한 개, 최대 6 MiB |
| 본문 | `month` | 선택. 유효한 `YYYY-MM`. 생략하거나 빈 값이면 첫 접수 시점의 한국시간 기준 현재 월 |

본문은 `multipart/form-data`입니다. 워크북은 최대 20개 시트, 시트당 100열, 거래 데이터 최대 10,000행을 지원합니다. 압축된 `.xlsx`는 압축을 푼 구성 파일의 합계가 32 MiB 이하여야 합니다.

예를 들어 TAM 등록 이름이 `기석`, `승주`라면 호출 프로그램에서 `이기석`, `권승주`의 성을 제거한 후 `기석`, `승주`를 전송합니다. TAM은 입력값을 그대로 비교합니다. 정확히 일치하는 구성원이 한 명일 때만 저장하며, 일치하는 이름이 없거나 여러 명이면 `422 INVALID_MEMBER`를 반환합니다. 이전 입력 필드 `memberId`를 보내면 `400 INVALID_REQUEST`를 반환합니다.

```bash
curl --max-time 45 --request POST 'https://tam.example.com/api/imports/excel' \
  --header "Authorization: Bearer ${TAM_UPLOAD_TOKEN}" \
  --header 'Idempotency-Key: 0db4b63c-3925-4cdb-85dd-d458a22a73f5' \
  --form 'file=@transactions.xlsx' \
  --form 'memberName=기석' \
  --form 'month=2026-11'
```

## 응답과 재시도

```json
{
  "importId": "b5949ab7-35a6-4617-a215-72f0aed92813",
  "month": "2026-11",
  "transactions": {
    "status": "completed",
    "insertedCount": 28,
    "duplicateCount": 4,
    "failedCount": 1,
    "outOfMonthCount": 3,
    "errors": [{ "row": 12, "code": "INVALID_AMOUNT" }]
  },
  "assets": {
    "status": "skipped",
    "updatedCount": 0,
    "heldCount": 0,
    "reason": "NOT_CURRENT_MONTH"
  }
}
```

- 정상 처리는 `200`입니다. `failedCount`는 유효성 검사에서 제외된 거래 수입니다. `errors`는 최대 50개의 원본 행 번호와 오류 코드(`INVALID_DATE`, `INVALID_TEXT`, `INVALID_AMOUNT`)를 반환합니다. 거래 저장 오류가 발생하면 그 단계의 신규 거래와 결과 기록을 함께 롤백합니다.
- 총자산 상태는 `completed`, `skipped`, `failed` 중 하나입니다. 생략 사유는 `NOT_CURRENT_MONTH`, `NO_TRANSACTIONS_FOR_MONTH`, `NO_AUTO_SELECTED_ASSETS`, `MEMBER_NO_LONGER_AVAILABLE` 중 하나입니다. 확인이 필요한 자산은 `heldCount`에 포함합니다. 총자산 시트를 분석할 수 없으면 `failed`, `reason: INVALID_ASSET_SHEET`, `retryable: false`를 반환하며 거래 결과는 유지합니다.
- 거래는 저장됐고 총자산 저장만 일시적으로 실패하면 `503`에도 `importId`, `month`, 두 처리 결과를 포함합니다. 이때 총자산 상태는 `failed`, 사유는 `ASSET_SAVE_FAILED`, `retryable`은 `true`입니다.
- 응답이 끊기거나 시간이 초과되면, 또는 `429`·`503`·게이트웨이 `504`를 받으면 같은 파일·구성원 이름·대상 월 입력과 같은 키로 재시도합니다. 파일명 변경은 확장자와 내용이 같으면 허용됩니다. `Retry-After`가 있으면 따르고, 없으면 지수 백오프로 최대 3회 재시도하는 것을 권장합니다. 파싱 시간 제한은 10초이며, 호출 타임아웃은 45초를 시작값으로 잡습니다.
- 같은 계정의 동일 키는 최초로 확정된 대상 월과 완료된 저장 결과를 유지합니다. 같은 키로 입력을 바꾸면 `409`입니다. 거래와 자산은 각각 완료된 단계부터 재사용하며, 키는 자동 만료되지 않습니다. 동기 응답이므로 상태 조회 호출은 필요하지 않습니다.
- 이전 `memberId` 계약으로 호출한 이력이 있다면 그 결과를 확인하고, `memberName`으로 새 업로드를 시작할 때는 새 키를 발급합니다.
- 호출 프로그램에서 결과를 저장한 뒤 토곰이에게 요약을 전달합니다. 전달 오류가 나면 저장한 응답으로 전달을 재시도합니다.

| HTTP | 오류 코드 |
| --- | --- |
| `400` | `INVALID_REQUEST`, `INVALID_MONTH`, `INVALID_IDEMPOTENCY_KEY` |
| `401` | `UNAUTHORIZED` |
| `409` | `IDEMPOTENCY_KEY_CONFLICT` |
| `413` | `FILE_LIMIT_EXCEEDED` |
| `415` | `UNSUPPORTED_FILE_TYPE` |
| `422` | `INVALID_WORKBOOK`, `INVALID_MEMBER`, `FILE_PARSE_TIMEOUT` |
| `429` | `RATE_LIMITED` |
| `503` | `IMPORT_TEMPORARILY_UNAVAILABLE` |

## 배포, 토큰 발급 및 롤백

1. 승인된 테스트 환경의 TAM DB에 [별도 SQL](../../server/sql/001-excel-upload.sql)을 적용합니다. SQL은 업로드 전용 토큰 및 요청 결과 테이블을 생성합니다. 적용 계정과 TAM 서버의 DB 계정이 동일한 테이블 소유자이거나, 서버 계정에 필요한 SQL 접근 권한과 RLS 정책이 있는지 확인합니다. 업로드 데이터는 기존 TAM 계정별 테이블에 저장됩니다.
2. TAM을 배포하고, 테스트 계정에 아래 명령으로 업로드 토큰을 발급합니다. `DATABASE_URL`은 작업 대상 환경으로 설정합니다. 발급 결과로 나온 토큰은 외부 프로그램의 비밀값 설정에 저장합니다. 토큰 목록에는 해시와 사용 여부가 표시됩니다.
3. 합성 파일로 거래와 기존 연결 자산의 결과, 재호출, 웹의 거래 및 총자산 가져오기를 점검합니다. 운영 DB에 SQL을 적용하고 운영 Cloud Run에 배포하기 전에는 각각 승인을 받습니다.
4. 연동을 중단하려면 아래 폐기 명령으로 토큰을 비활성화합니다. 코드 롤백이 필요하면 Cloud Run 트래픽을 이전 리비전으로 되돌립니다. 이미 저장한 거래·자산과 재시도용 요청 기록은 보존합니다.

TAM 웹 세션으로 조회하는 기존 `GET /api/db` 응답에서 `userInfo.id`와 `familyMembers[].name`을 확인할 수 있습니다. 전자는 토큰 발급 명령에, 후자는 업로드 요청에 사용합니다.

```bash
node server/excel-upload-operator.js issue '<user_id>'
node server/excel-upload-operator.js list '<user_id>'
node server/excel-upload-operator.js revoke '<user_id>' '<token_hash>'
```
