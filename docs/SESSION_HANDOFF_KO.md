# PageDock 새 세션 인수인계

기준일: 2026-11-28, 한국 시간. PC 초기화 후 같은 프로젝트를 이어서 개발하기 위한 안내입니다. 이 문서가 포함된 커밋의 소스와 실제 검사 결과를 기준으로 삼고, 이후 변경은 Git 이력과 `CURRENT_STATE.md`에서 확인하세요.

## 처음 읽을 순서

1. 저장소 루트의 [AGENTS.md](../AGENTS.md)
2. 이 문서와 [PC 초기화 복구 안내](./PC_RESET_RECOVERY_KO.md)
3. [제품 방향](./PRODUCT_DIRECTION.md), [현재 상태](./CURRENT_STATE.md)
4. [구조](./ARCHITECTURE.md), [데이터 모델](./DATA_MODEL.md)
5. [계획](./ROADMAP.md), [변경 기록](../CHANGELOG.md), 작업과 관련된 `features/` 및 `decisions/`

이전 채팅을 복원하는 데 의존하지 말고 저장소 문서와 실제 코드를 출발점으로 사용합니다. 오래된 검토 문서의 작업 지시는 당시 제안이며, 현재 사용자의 새 요청이나 실행 권한을 대신하지 않습니다. 모델·역할·도구는 현재 세션에서 실제 이용 가능한 설정을 따르며 과거 문서의 모델 이름을 강제하지 않습니다.

## 프로젝트와 저장소

| 항목 | 현재 기준 |
| --- | --- |
| 제품 | PageDock, Windows 10/11 x64 전용 로컬 PDF 공부·기술 리서치 도구 |
| 원본 프로젝트 | Apache-2.0 Annot를 기반으로 한 파생 작업. `LICENSE`, `NOTICE` 유지 |
| 소스 저장소 | [jjun369/Annot-custom](https://github.com/jjun369/Annot-custom), 기본 작업 브랜치 `main` |
| 공개 설치 파일 저장소 | [jjun369/PageDock-Releases](https://github.com/jjun369/PageDock-Releases) |
| 앱 버전 | `package.json`의 0.14.0. Native Preview 로컬 빌드이며 공개 배포는 별도 |
| 실행 환경 | Node.js 24 이상, npm, Windows x64 |
| 데이터 형식 | Research SQLite schema 1, 자동/레거시 portable backup v2 및 v1 가져오기, 전체 Library snapshot v3, Knowledge JSON format 2 및 v1 호환 읽기 |

과거 개발 폴더 이름은 `Annot-custom`입니다. 새 PC에서는 어느 로컬 개발 폴더에 clone해도 됩니다. Git 명령은 반드시 이 저장소 안에서 실행합니다.

## 제품의 중심 흐름

PDF 읽기 → 중요한 문장·이해 필요 표시 → 필요한 경우 그 원문에 대해 AI 질문 → 메모·복습 카드 또는 업무 후속 → 정확한 원문으로 복귀하는 흐름이 중심입니다. AI 없이도 읽기·표시·메모·검색·이어읽기가 동작해야 합니다.

- **Library / Reader**: 안정적인 문서 등록, 마지막 읽은 위치, 하이라이트, 미해결 기록, 기본·빈칸 카드, 영역 기록, Finding/Verify/Discuss/Try, Evidence Brief.
- **Research**: 프로젝트별 문서 연결, SQLite/FTS5 검색, 공개 논문·특허 자료, 사용자가 고른 자료에 대한 근거 연결 분석.
- **Knowledge**: 변경하지 않는 원본 메모, 검토 대기함, 사용자가 승인하는 AI 제안, 수정 이력이 있는 개인 위키, 명시적으로 고른 로컬 이미지 메모.
- **Sources / Studio**: 기존 자료 재사용, 메모·클립 수집, 편집 가능한 저장 초안, 선택한 자료만 사용한 제안. Studio 초안은 검증된 원문이나 자동 승인된 Knowledge가 아님.
- **Side chat / 웹 AI 비교**: Reader 대화와 분리된 질문·답변, 고정된 요청 미리보기, 사용자가 직접 복사·전송·붙여넣는 웹 답변 비교.
- **Mobile / NAS**: 읽기 전용 모바일 PDF와 수동·자동 ZIP 사본. 실제 Library의 양방향 동기화가 아님.

## 최근 저장한 구현

초기화 전 기준 GitHub의 기존 HEAD는 `547d54e`였습니다. 그 뒤 로컬에서 진행한 Knowledge 출처 선택기 개선과 관련 문서·테스트·미추적 검토 문서를 이번 백업에 함께 보존합니다.

직접 메모의 기본값은 `일반 메모`이며 `생각·아이디어`, `직접 관찰·실험`, `자료에서 읽은 내용`, `전해 들은 내용`, `경험·노하우`를 선택할 수 있습니다. AI 답변은 전용 `AI 답변` 출처를 유지합니다. 같은 표시를 Knowledge, Library 기록 검색, Sources/Studio, 모바일 출력에서 공유합니다.

`src/lib/knowledge-provenance.ts`가 공통 선택 항목과 표시 문구를 담당합니다. 기존 네 출처 ID는 그대로 읽고 세 수동 ID만 추가했습니다. Knowledge format 2와 기존 백업 형식을 유지하며 읽는 것만으로 과거 노트를 다시 쓰지 않습니다. 상세 계약은 [Knowledge 출처 기능](./features/KNOWLEDGE_PROVENANCE.md)과 [ADR 0017](./decisions/0017-provenance-gated-knowledge-promotion.md)을 따릅니다.

Native Preview 0.12.1 adds full portable v3 backups with a `VACUUM INTO` SQLite snapshot and original PDFs, plus verified single-Markdown export for explicitly selected Knowledge notes. v3 restore targets a separate empty folder and saves that path for the next app launch; v1/v2 remain merge imports and automatic ZIPs remain v2.

Native Preview 0.12.2 adds the independent PDF selection-to-SideChat WebView2 handoff. The selected source remains a local draft until the user sends the question. A packaged smoke helper checks initial popup launch and repeated handoff/focus with synthetic data.

## 코드 위치

| 위치 | 역할 |
| --- | --- |
| `electron/` | Windows 데스크톱 창, 격리된 웹 뷰, 로컬 서버·업데이트·설정 연동 |
| `src/app/` 및 `src/app/api/` | Next.js 화면과 로컬 API |
| `src/components/workspace/` | Reader·주석·채팅 UI |
| `src/components/knowledge/`, `src/app/knowledge/` | Knowledge 수집·검토·위키 UI |
| `src/components/sidechat/` | 독립 사이드채팅·웹 답변 비교 |
| `src/lib/annot-sessions.ts` | Library 및 세션의 기존 호환 경계 |
| `src/lib/research-db.ts` | 문서·프로젝트·리서치·FTS |
| `src/lib/knowledge-store.ts`, `knowledge-provenance.ts` | Knowledge 영속화·출처 계약 |
| `src/lib/record-retrieval.ts`, `knowledge-retrieval.ts` | 저장 기록의 제한된 검색·원문 복귀 |
| `src/lib/sources-studio.ts` | Sources·Studio 저장과 원본 연결 |
| `src/lib/mobile-bridge.ts`, `mobile-knowledge.ts` | 파생 모바일 출력 |
| `tests/`, `scripts/` | Vitest 회귀 검사, 문서·아이콘 등 개발 도구 |

## 반드시 지킬 설계

- `documentId`와 SHA-256이 문서 식별의 기준입니다. 경로·파일명은 바뀔 수 있으며 충돌을 추측으로 해결하지 않습니다.
- 실제 PDF와 `.annot`의 기존 JSON을 보존합니다. 데이터 변경에는 검증한 마이그레이션·복구 경로가 필요합니다.
- `.annot/knowledge-store.json`, revision trash, knowledge assets, annotations, sessions, Sources/Studio, Research 데이터는 사용자의 Library에 있습니다. 설치 폴더와 Git 소스에 저장하지 않습니다.
- 원본 메모와 사용자 승인 경계를 유지합니다. 출처 표시는 진실·신뢰도 점수가 아니며 오래됐다는 이유만으로 지식을 폐기하지 않습니다.
- AI는 명시적으로 고른 제한된 자료만 사용합니다. 검색 결과 상한·누락·실제 전송 내용을 드러내고, 전송 전에 원본 스냅샷을 다시 확인합니다.
- 계정 토큰·개인 문서·회사 자료·메일 주소를 Git, 로그, fixture에 넣지 않습니다. Windows 암호화 자격증명은 새 PC에서 다시 연결합니다.
- 지원 대상은 Windows 10/11 x64입니다. macOS 관련 옛 문서는 과거 기록입니다.
- 라이브 Library는 로컬 디스크에 둡니다. NAS·동기화 폴더는 검증한 수동 사본과 파생 결과의 목적지로만 사용합니다.

## 재개할 때 우선 확인할 과제

새 기능을 바로 추가하기보다 사용자가 원하는 다음 작업을 확인하고 아래 기록의 문제가 현재 코드에도 남아 있는지 재현합니다.

- [2026-09-08 검수](./ux-review/2026-09-08-general-review.md): 앱 전체 재시작·포트 변경 후 미저장 사이드채팅 초안, 한글 조합 Enter 처리, 비교창의 미저장 이해 메모, 늦은 저장과 오래된 질문 스냅샷. 이 항목들은 검수 당시 관찰·추론이며 이번 백업에서 수정 완료로 처리하지 않았습니다.
- 같은 검수의 작은 창·확대 배율·웹 조작부 높이 문제는 실제 Electron 화면에서 확인할 후보입니다.
- 실행 중인 기본 AI 채팅의 종료·이동 시 서버/provider까지 이어지는 취소 계약은 미완료입니다.
- Native Preview v3 full restore and single-Markdown export were added in 0.12.1; see [CURRENT_STATE.md](./CURRENT_STATE.md) and [ADR 0034](./decisions/0034-full-library-snapshot-restore.md) for the format and restore boundary.
- 설치 파일 코드 서명, 광범위한 Turbopack 파일 추적 경고 축소, 실제 사용자 공부 흐름 검증이 남아 있습니다.
- [2026-09-07 검토](./ux-review/2026-09-07-second-ai-followup.md)의 제안은 이후 구현과 대조해야 합니다. 오래된 목록 전체를 새 미구현 작업으로 간주하지 않습니다.

상세 우선순위와 보류 범위는 [ROADMAP.md](./ROADMAP.md)를 따릅니다. 웹 AI API 도입·벡터 검색·동기화·타 플랫폼 확대는 별도 제품 결정입니다.

## 실행과 검사

```powershell
git status --short --branch
npm ci
npm run dev:desktop
```

일반 변경 후 기본 검사는 다음과 같습니다. 변경 범위에 맞는 테스트·빌드도 포함합니다.

```powershell
npm run docs:check
npm run lint
npx tsc --noEmit --incremental false
npm test
npm run build
```

`npm run verify:release`는 위 검사와 아이콘 생성을 묶습니다. `npm run build:desktop`은 로컬 NSIS 설치 파일을 만듭니다. 코드 push만으로 설치 파일이 생기지는 않습니다. `v*` 태그 push는 공개 release workflow를 실행하므로 단순 백업에서는 태그를 만들거나 push하지 않습니다.

검사 결과, 과거 패키지 검증, 이번에 다시 확인하지 않은 화면·설치 파일의 범위는 [CURRENT_STATE.md](./CURRENT_STATE.md)의 날짜별 기록에서 구분합니다. 과거 EXE와 새 소스가 같다고 가정하지 않습니다.

## 새 Codex 세션에 전달할 문장

> 이 저장소는 PageDock입니다. AGENTS.md와 docs/SESSION_HANDOFF_KO.md를 먼저 읽고, PRODUCT_DIRECTION, CURRENT_STATE, ARCHITECTURE, DATA_MODEL, ROADMAP을 확인하세요. 기존 문서와 코드를 기준으로 현재 상태를 파악하고, 사용자 PDF·.annot·계정 정보는 건드리지 마세요. PC 초기화 후 재개하는 작업이니 먼저 git 상태와 개발 환경을 확인하고 제가 요청하는 다음 작업을 이어가 주세요.
