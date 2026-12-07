# hellosub

승인된 Google 계정으로 로그인하면 대시보드 일정과 문서 자료실을 한 세션에서 사용할 수 있습니다. 일정과 자료는 서버에 지정한 Google Sheets와 Drive 폴더에서 읽고 씁니다.

## 승인 이메일 관리

1. [승인 목록 Drive 폴더](https://drive.google.com/drive/folders/1AoiPTtZ4OEbw_DdIjH6KsjMdsASAW30t)에 Google 스프레드시트를 만듭니다. 첫 번째 탭의 A1 셀에는 `email`을 입력하고 A2부터 승인 이메일을 한 줄에 하나씩 입력합니다.
2. Gmail과 Google Workspace 계정은 이메일로 확인합니다. 다른 도메인에 Google 계정을 만든 사용자는 B열에 관리자가 확인한 Google 계정 고유 ID(`sub`)도 등록할 수 있습니다. 계정을 회수하려면 해당 행을 삭제합니다. 서버의 목록 캐시는 15초 이내에 갱신됩니다.
3. 승인 목록 시트는 관리자만 편집할 수 있게 지정하고 서버의 저장소 서비스 계정에 조회 권한을 부여합니다.

## 서버 연결

- 승인 목록 시트 ID는 `APPROVAL_SHEET_ID`로 설정합니다. 일정 저장소는 기존 Apps Script를 연결하거나 서버에 일정 시트 ID를 직접 등록하는 방식 중 하나를 선택합니다.
- 기존 일정 시트의 `프로젝트`, `하위업무` 탭을 사용합니다. 서버는 기존 A~M 열 구조의 일정·메모·이미지를 보존합니다. 새 시트를 사용하는 경우 이 두 탭을 만든 뒤 연결합니다.
- [자료실 Drive 폴더](https://drive.google.com/drive/folders/0AHvVUliaKZBmUk9PVA)에는 저장소 서비스 계정에 파일을 추가할 수 있는 권한을 부여합니다. 일정 시트는 편집 가능, 승인 목록 시트는 읽기 가능하도록 설정합니다. 사용자별 Drive OAuth 설정은 필요하지 않습니다.
- Google Cloud에서 Drive API와 Sheets API를 사용 설정합니다. Google Auth Platform에서 **웹 애플리케이션 OAuth 클라이언트**를 등록하고, 승인된 리디렉션 URI로 `<API 원본>/api/auth/callback`을 추가합니다. Google OAuth에 `openid`, `email`만 요청합니다. 외부 테스트 모드에서는 사용할 Google 계정도 테스트 사용자에 추가합니다.
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `SESSION_SECRET`, 시트 ID는 배포 환경에 설정합니다. 세션 서명 비밀키는 `openssl rand -hex 32`로 생성할 수 있습니다. Google 서비스 계정 자격 증명과 OAuth 비밀키는 운영 환경의 비밀 관리 기능으로 전달합니다. 기본 인증은 Google Application Default Credentials를 사용합니다. Cloud Run 같은 환경에서 저장소 서비스 계정으로 권한을 위임할 때는 `GOOGLE_STORAGE_SERVICE_ACCOUNT`를 설정하고, 런타임 계정에 해당 계정의 Service Account Token Creator 권한과 IAM Service Account Credentials API를 구성합니다.
- 일정 시트를 직접 연결하는 경우, 주소의 `/spreadsheets/d/`와 `/edit` 사이 값을 `DASHBOARD_SHEET_ID`에 설정합니다. 전환을 검증한 뒤 기존 공개 Apps Script의 일정 접근 경로를 비활성화하거나 권한을 제한합니다.

### 기존 Apps Script 웹 앱 주소를 유지하는 경우

1. 기존 Apps Script 프로젝트의 현재 코드를 백업하고, 그 안의 `SPREADSHEET_ID` 값을 확인합니다. 이 값은 계속 Apps Script 안에만 둘 수 있습니다.
2. `server` 디렉터리에서 `npm run --silent apps-script:bundle > hellosub-apps-script.gs`로 교체 코드를 생성합니다. 현재 프로젝트의 웹 앱 코드에 생성한 내용을 넣고, 맨 위 `SPREADSHEET_ID`에 기존 값을 유지합니다. 프로젝트 안에서는 `doGet`과 `doPost`가 한 번씩만 정의되어야 합니다.
3. 서로 다른 세션 서명 키와 일정 게이트웨이 키를 생성합니다. 게이트웨이 키를 Apps Script의 **프로젝트 설정 → 스크립트 속성**에 `HELLOSUB_GATEWAY_SECRET`으로, Node 서버 비밀 설정에는 `DASHBOARD_GATEWAY_SECRET`으로 등록합니다. 해당 Apps Script 프로젝트의 Google Sheets API를 사용 설정합니다.
4. 서버의 `DASHBOARD_APPS_SCRIPT_URL`에 기존 `https://script.google.com/macros/s/…/exec` 주소를 넣고 `DASHBOARD_SHEET_ID`는 비워 둡니다. 이 주소나 게이트웨이 키를 프런트엔드 설정에 넣지 않습니다.
5. Apps Script에서 **배포 → 배포 관리 → 기존 웹 앱 수정 → 새 버전**으로 배포합니다. 기존 배포를 수정하면 같은 `/exec` 주소를 유지할 수 있습니다. 웹 앱은 일정 시트를 수정할 권한이 있는 계정으로 실행하고, 로그인 서버가 요청할 수 있도록 웹 앱 액세스 범위를 설정합니다.

새 스크립트는 서명된 서버 요청으로만 일정을 읽거나 씁니다. 같은 시트에 연결된 과거 공개 배포가 따로 있다면 운영 전환과 함께 비활성화하세요.

## 실행 및 배포

Node.js 22 이상이 필요합니다.

```bash
cd server
npm ci
npm test
node --env-file=.env index.js
```

[환경 변수 예시](server/.env.example)를 사용해 값을 설정합니다. 로컬에서 서버가 화면과 API를 함께 제공하는 경우 `PUBLIC_ORIGIN=http://localhost:3000`으로 설정하고 리디렉션 URI는 `http://localhost:3000/api/auth/callback`으로 등록합니다.

운영에서는 Node 서버가 화면과 API를 같은 HTTPS 원본에서 제공할 수 있습니다. GitHub Pages를 계속 사용하려면 같은 사이트의 API 하위 도메인(예시 `https://api.hellosub.cloud`)에 Node 서버를 배포합니다. 서버의 `PUBLIC_ORIGIN`을 GitHub Pages의 실제 주소로, `API_ORIGIN`을 API 주소로 설정하고 [site-config.js](site-config.js)의 `apiOrigin`에도 API 주소를 설정합니다. 일정 쓰기 충돌 검사는 서버 인스턴스 한 개에서 직렬화되므로 해당 시트에 연결한 쓰기 서버는 단일 인스턴스로 운영합니다.

서버는 로그인 쿠키를 HttpOnly로 설정하고 운영 HTTPS에서 Secure 속성을 적용합니다. 저장되지 않은 일정 수정은 열린 탭에서 즉시 재시도하거나 JSON으로 백업할 수 있습니다.
