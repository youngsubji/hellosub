# hellosub
hellosub_Domain

## 자료관리

대시보드 상단의 **자료관리** 메뉴에서 문서 자료실을 새 탭으로 엽니다. 목록은 지정된 공유 Drive 폴더의 바로 아래 항목을 표시합니다. 하위 폴더는 **열기**로 Google Drive에서 탐색할 수 있습니다. 자료실에서 파일을 추가하면 파일, 카테고리, 설명이 같은 Drive 폴더에 저장됩니다. 자료실에서 카테고리를 지정한 적이 없는 파일은 **기타**로 표시됩니다.

### Google Drive 연결

1. Google Cloud 프로젝트에서 **Google Drive API**를 사용 설정합니다.
2. Google Auth Platform에서 동의 화면과 사용자 대상을 설정합니다. 외부 앱을 테스트 모드로 사용하는 경우 연결할 Google 계정을 테스트 사용자에 추가합니다. 조직에서만 쓸 때는 조직 정책에 맞춰 내부 앱을 구성합니다.
3. **웹 애플리케이션** 유형의 OAuth 클라이언트 ID를 만들고 **승인된 JavaScript 원본**에 사이트의 실제 원본을 추가합니다. 배포 원본 예시는 `https://hellosub.cloud`이고, 아래 로컬 실행 원본은 `http://localhost:3000`입니다. 경로는 입력하지 않습니다.
4. 자료실의 **연결 설정**에 클라이언트 ID를 입력합니다. 같은 배포 사이트의 모든 사용자에게 기본 ID를 제공하려면 [documents/index.html](documents/index.html)의 `google-drive-client-id` 메타 태그에 공개 클라이언트 ID를 넣어 배포합니다.
5. **Google Drive 연결**을 누르고 [보관 폴더](https://drive.google.com/drive/folders/0AHvVUliaKZBmUk9PVA)에 접근 가능한 Google 계정으로 로그인합니다. 파일을 추가하려면 해당 폴더에 파일을 추가할 권한이 필요합니다.

기존 공유 파일을 표시하고 같은 폴더에 업로드하기 위해 Google Drive 전체 OAuth 범위를 요청합니다. Google의 앱 유형과 사용자 대상에 따라 해당 범위의 심사나 조직 관리자 승인이 필요할 수 있습니다. 대시보드의 **자료관리**로 열면 해당 대시보드 탭이 열려 있는 동안 유효한 연결을 재사용합니다. 대시보드 탭을 닫고 새로 열거나 자료실에서 **연결 종료**를 선택하면 계정을 다시 선택해야 합니다. 토큰이 만료되면 **Google Drive 연결**을 누르세요. 같은 대시보드가 열려 있으면 기존 계정을 Google에 전달해 계정 선택을 건너뛸 수 있도록 합니다. 아직 OAuth 설정을 하지 않았다면 **Drive 폴더 열기**를 통해 Google Drive에서 직접 파일을 관리할 수 있습니다.

### 로컬 실행

저장소 루트에서 `python3 -m http.server 3000`을 실행하고 브라우저에서 `http://localhost:3000`을 엽니다.
