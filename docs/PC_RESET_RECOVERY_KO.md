# PageDock PC 초기화와 복구

기준일: 2026-11-28, 한국 시간. GitHub에는 개발 소스와 인수인계 문서를 보존합니다. PDF·메모·하이라이트·프로젝트 같은 실제 앱 데이터는 별도의 Library 전체 백업으로 보존해야 합니다.

## 백업 대상

| 대상 | 보관·복구 방법 |
| --- | --- |
| 소스·테스트·프로젝트 문서 | `jjun369/Annot-custom`의 `main`을 clone |
| PDF, `.annot`, Knowledge 이미지, 대화·주석·리서치·Studio | PDF를 포함한 앱의 수동 전체 ZIP을 PC 외부에 보관 |
| 가져오기 전의 개인 메모 원본·외부 자료 | 원본 폴더도 필요한 경우 별도 백업 |
| Library 위치, 메모 가져오기 폴더, 모바일 선택·연결 폴더, NAS 목적지 | 복구 후 새 PC 경로로 다시 지정 |
| Codex·웹 AI·선택적 자료 공급자 로그인 | 새 PC에서 다시 로그인·설정 |
| `node_modules`, `.next`, `dist*`, 임시 폴더 | 소스에서 다시 설치·빌드 가능 |

Git은 `.annot/`, PDF, ZIP, `.env`, 빌드 출력 등을 제외합니다. GitHub 최신화만으로 실제 사용 데이터까지 복구되는 것은 아닙니다. Markdown 위키 내보내기와 `PageDock-Mobile.pdf`는 편의를 위한 파생본이며 전체 복원용 ZIP을 대체하지 않습니다.

## 초기화 전

1. 저장하지 않은 질문·Studio 초안·비교 메모를 앱에서 명시적으로 저장합니다. 브라우저 localStorage나 열려 있는 화면의 초안은 portable backup에 의존할 수 없습니다.
2. PageDock 설정에서 현재 Library 경로를 확인합니다. 새 기본값은 Windows 문서 폴더의 `PageDock Library`, 이전 기본값은 사용자 홈의 `Annot`입니다. 별도 지정 경로·환경 변수가 있으면 그 실제 경로가 우선합니다.
3. 앱의 백업 기능에서 **PDF를 포함한 수동 전체 ZIP**을 만듭니다. 자동 백업은 PDF를 제외하므로 초기화용 전체 백업으로 충분하지 않습니다.
4. 그 ZIP을 초기화 대상 SSD 밖의 외장 드라이브·NAS·클라우드에 복사하고 그 위치에서 파일 크기와 읽기 가능 여부를 확인합니다. 같은 SSD의 다른 폴더에만 두지 않습니다.
5. 가능하면 복사한 ZIP으로 별도 빈 테스트 Library에 복원하여 PDF, 메모, Knowledge, 프로젝트와 원문 연결을 확인합니다. 실제 Library를 테스트 대상으로 덮어쓰지 않습니다.
6. 추가 안전 사본이 필요하면 PageDock을 완전히 종료한 뒤 Library 전체를 `.annot`와 PDF를 포함해 외부 저장장치로 복사합니다. SQLite 사용 중의 파일 일부만 복사하지 않습니다.
7. 소스 저장소에서 `git status`와 원격 커밋을 확인합니다. 이번 문서가 포함된 `main`을 GitHub에서 읽을 수 있는지도 확인합니다.

Native Preview의 portable v3 전체 ZIP은 원본 PDF와 SQLite 정적 스냅샷을 포함합니다. 휴지통 폴더와 장치별 설정·자격 증명은 제외됩니다. 별도 휴지통 보존이 필요하면 앱을 종료한 뒤 Library 전체를 따로 복사하세요. v1/v2 portable ZIP은 계속 사용할 수 있으며, 가져오기는 현재 Library에 병합합니다.

모바일 연결 폴더의 `Backups/Manual`에는 PDF 포함 수동 백업을 만들 수 있습니다. `Backups/Auto` 및 NAS의 `PageDock-Backups/Auto`는 PDF 없는 자동 백업입니다. 폴더가 존재한다는 사실만으로 마지막 변경까지 백업됐다고 판단하지 않습니다.

운영 설정은 일반적으로 `%APPDATA%\PageDock` 아래에 있으며 Library 경로와 가져오기·모바일·NAS 설정이 있을 수 있습니다. 이전 Library 설정은 `%USERPROFILE%\.annot\config.json`에서도 읽습니다. 장치 암호화된 자격증명과 웹 로그인은 폴더를 복사해도 새 Windows에서 그대로 사용할 수 있다고 가정하지 않습니다. 이 폴더 전체나 `.codex` 인증 폴더를 Git에 올리지 않습니다.

## 새 PC에서 소스 복구

Windows 10/11 x64에 Git과 Node.js 24 이상을 설치하고 기존 GitHub 계정으로 비공개 저장소 접근을 준비합니다. 다음 명령은 원하는 개발 상위 폴더에서 실행합니다.

```powershell
git clone https://github.com/jjun369/Annot-custom.git
Set-Location Annot-custom
git switch main
git pull --ff-only
git status --short --branch
npm ci
npm run docs:check
npm run dev:desktop
```

PowerShell이 npm 스크립트 실행 정책으로 막으면 같은 명령의 `npm`을 `npm.cmd`, `npx`를 `npx.cmd`로 실행할 수 있습니다. 새 경로는 과거 개발 폴더와 달라도 됩니다. 이전 컴퓨터의 `node_modules`나 `.next`를 가져올 필요는 없습니다.

[새 세션 인수인계](./SESSION_HANDOFF_KO.md)를 읽고 검사를 진행합니다. 이전에 만든 설치 파일은 새 clone의 최신 소스를 포함하지 않을 수 있습니다. 최신 소스로 사용할 로컬 설치 파일이 필요하면 검사를 통과한 뒤 `npm run build:desktop`으로 만듭니다.

## 새 PC에서 앱 데이터 복구

1. 새 Windows 로컬 디스크에 새 빈 Library 폴더를 만듭니다. NAS 공유나 양방향 동기화 루트를 실제 Library로 사용하지 않습니다.
2. Native Preview Settings에서 `복구 ZIP 가져오기`를 누르고 외부에 보관한 ZIP을 고릅니다. v3는 manifest, 파일 해시와 SQLite 무결성을 확인한 뒤 선택한 빈 폴더에 복원하며, 기존 Library 폴더는 보존합니다. v1/v2는 현재 Library에 병합합니다.
3. v3 복원이 끝나면 Settings가 새 폴더를 Library 경로로 저장합니다. PageDock을 완전히 종료하고 다시 실행해야 새 Library가 열립니다.
4. PDF, 하이라이트·메모·원문 이동, Knowledge·수정 이력·이미지 메모, 프로젝트, Studio와 저장 대화를 확인합니다.
5. Codex 및 웹 AI에 다시 로그인하고, 필요한 장치별 경로를 새 PC에 맞게 설정합니다. 이후 새 전체 복구 ZIP을 한 번 더 만듭니다.

자동 백업은 PDF 없는 v2이며, Research DB를 정규화한 JSON으로 보관합니다. 수동 v3만 `VACUUM INTO`로 만든 SQLite 정적 스냅샷을 포함합니다. 어느 형식도 로그인 토큰을 포함하지 않습니다. v3 restore는 기존 폴더와 병합하지 않으므로 같은 Library에 남아 있는 사용 데이터를 덮어쓰지 않습니다.

## 이번 소스 백업의 범위

GitHub에는 현재 소스·문서·테스트와 새 세션 안내를 보존합니다. 개인 Library의 로컬 폴더 사본이나 ZIP이 별도로 준비되어도 외부 저장장치 복사, 실제 복원, 로그인 이전은 각각 완료 확인이 필요합니다. 기존 로컬 설치 파일을 공개 배포하는 작업도 포함하지 않습니다.
