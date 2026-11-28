# PageDock 전반 검수 및 Luna xhigh 디자인 검수 지시서

검수일: 2026-09-08. 기준 HEAD: `c1365cfae1b581b734738303d980ec11f4791e04`.

이 문서는 검수 결과이며 수정 완료 보고가 아니다. 앱 소스는 수정하지 않았다. 기존 미추적 문서 `2026-09-07-second-ai-followup.md`는 그대로 보존했다. 이번 요청은 검수/보고이므로 commit/push 및 기능 수정은 하지 않았다.

## 결론과 범위

문서 검사, lint, 타입 검사, 전체 테스트, production build는 통과했다. 기존 질문/불변 웹 요청/가져온 답변과 새 reflection을 파일 잠금 안에서 부분 갱신하는 방향은 타당하다. Codex 실제 turn fallback도 CLI 실행 불능 판정 뒤에만 진행하는 조건을 유지한다.

그러나 테스트 통과가 초안 복구와 실제 화면 사용성을 보장하지 않는다. 아래 초안 보존과 한글 입력 문제를 우선 검토해야 한다. 검수는 현재 소스와 최근 커밋, 관련 저장/provider 경로 및 전체 자동 검사 기준이다. 모든 Research/Knowledge/Drive 기능을 수동 전수 검사한 것은 아니다.

이번 작업에서는 Electron을 새로 실행하거나 PDF 화면을 직접 보지 않았다. CURRENT_STATE의 이전 PDF 시각 확인 기록은 이전 검증 자료일 뿐 이번 실행 결과로 합산하지 않았다.

## F1 — P1: 앱 재시작 시 미저장 초안 복구가 불안정한 저장 위치

- 근거: `electron/main.cjs:83`, `:126`, `:131`에서 production 실행 때 임의의 빈 포트를 선택한다. `useSideChatRequestDrafts.ts:14`, `:21`과 `SideChatWindow.tsx:203`, `:251`은 초안을 해당 페이지 origin의 localStorage에만 보관한다. 포트가 바뀌면 다른 origin이므로 같은 Library/session/request 키라도 이전 값을 읽지 못한다.
- 영향: 팝업만 닫았다 다시 열면 되더라도, PageDock 프로세스를 완전히 종료했다 켜면 작성 중인 질문/웹 답변/모델 표기를 못 찾을 수 있다. 이미 Library에 명시적으로 저장한 질문/답변이 사라진다는 의미는 아니다.
- 증거 수준: 코드 경로 확인. 실제 패키지의 두 번 시작/포트 변경 시나리오는 이번에는 미실행.
- 재현: 격리한 동일 userData/Library로 production 앱 실행 → 합성 질문과 미저장 웹 답변 입력 → 전체 종료 → 다시 실행 → 초안 복구 확인. 고정 포트 dev 서버나 팝업 재개만으로 통과 판정하지 않는다.
- 수정 방향: 포트에 독립적인 device-local draft 저장 경계를 검토한다. origin 접근 제약을 완화하거나 고정 포트를 무조건 강제하는 식으로 해결하지 않는다. 저장 범위/기존 초안 복구/backup 제외 여부는 설계 후 처리한다.

## F2 — P1: 한글 조합 중 Enter가 질문 전송으로 처리됨

- 근거: `SideChatWindow.tsx:603`, `ChatPanel.tsx:1593`의 onKeyDown은 Enter/Shift만 검사하고 IME 조합 상태를 검사하지 않는다.
- 확인 방법: TypeScript AST에서 현재 두 파일의 실제 onKeyDown 함수를 추출하고, 전송 함수만 spy로 바꾸어 `key=Enter`, `isComposing=true`, `nativeEvent.isComposing=true`, `keyCode=229`인 합성 이벤트를 실행했다.
- 실측: 두 핸들러 모두 전송 호출 1회, preventDefault 호출. 실제 AI/웹 전송은 하지 않았다. 실제 Windows IME 타이밍은 별도 실행 검증이 필요하다.
- 영향: 한글 단어 확정용 Enter가 질문 전송과 충돌할 수 있다. 입력을 마치기 전 질문이 저장/전송되는 사용성 문제다.
- 수정 방향: 조합 중 전송 방지와 일반 Enter/Shift+Enter 동작을 함께 회귀 검사. Windows 한글 입력기로 마지막 음절 확정/줄바꿈/의도한 전송을 직접 확인한다.

## F3 — P2: 비교창을 닫으면 미저장 ‘내 이해’ 초안 소실

- 근거: `SideChatReflectionEditor.tsx:11`의 draft는 컴포넌트 내부 state뿐이다. `SideChatComparisonDialog.tsx:48`과 `:50`은 배경 클릭/닫기를 바로 처리하고 Escape도 onClose를 호출한다. 두 부모는 comparison=null일 때 editor를 언마운트한다.
- 영향: 메모 작성 중 Escape/배경 클릭/창 닫기 후 재진입하면 저장 전 내용으로 되돌아간다. 웹 답변용 useSideChatRequestDrafts는 이 메모에 적용되지 않는다.
- 증거 수준: 소스상의 수명 주기 확인, 실제 UI 재현은 후속.
- 수정 방향: Library/session/question별 초안 보존을 부모/적합한 저장 경계로 이동하고, 명시적 저장과 기기 초안을 구분한다. 모달마다 작성을 강제하거나 자동으로 PDF/Knowledge에 저장하지 않는다. F1과 같은 재시작 문제를 새 localStorage 키로 반복하지 않는다.

## F4 — P2: 메모 저장 대기 중 재진입한 비교창의 오래된 질문 스냅샷

- 근거: `SideChatWindow.tsx:315` 이후 saveReflection은 messages/sessions를 갱신하지만 열린 comparison.question은 갱신하지 않는다. `WebAiHandoffPanel.tsx:111`도 비교 상태에 질문 객체를 복사하고, `SideChatComparisonDialog.tsx:56`은 최신 messages가 아닌 그 객체의 reflection을 초기값으로 전달한다. 서버 reflection POST에는 기준 revision 검사도 없다.
- 재현: 질문의 메모 M1 → M2 저장 요청을 지연 → 비교창 닫기/같은 질문 다시 열기 → 늦은 저장 완료. 재진입한 창은 M1을 유지할 수 있다. 그 상태에서 편집 후 저장하면 최신 M2를 알리지 않고 대체한다.
- 영향: 파일 잠금은 서로 다른 필드의 병행 저장을 지켜 주지만, 같은 메모를 오래된 화면에서 갱신하는 충돌은 막지 못한다.
- 증거 수준: 코드 추론. 응답 지연 UI 재현은 후속.
- 수정 방향: 비교 메모는 session/question ID로 최신 canonical message와 연결하되 사용 중 draft를 강제로 덮지 않는다. 저장 충돌 시 입력을 보전하고 사용자에게 최신 상태를 알린다. 서버/클라이언트 회귀 테스트를 함께 추가한다.

## D1 — P2 검증 후보: 펼친 웹 AI 조작부가 채팅 영역을 밀어냄

- 근거: `WebAiHandoffPanel.tsx:126`에서 기존 max-height/내부 overflow 제한이 없어지고 shrink-0만 남았다. 상세 두 겹, 답변 가져오기, resize-y textarea를 동시에 펼칠 수 있다. 웹 host는 `:161`의 min-h-0 flex-1이다.
- 예상: 최소 팝업 900×620 또는 125~150% 배율에서 조작부 확장으로 실제 웹 영역이 거의 없어지거나 화면 밖으로 밀릴 수 있다. 정확한 크기/겹침은 실제 실행 후 판정한다. 아직 실화면 확인한 디자인 결함으로 단정하지 않는다.
- 수정 후보: 조작부에 적절한 스크롤/높이 제한 또는 별도 가져오기 패널을 두고 읽을 공간을 보장. Electron native view의 bounds/숨김 처리가 CSS 변화와 일치해야 한다.

## 검증 결과

| 검사 | 이번 결과 |
| --- | --- |
| npm.cmd run docs:check | PASS |
| npm.cmd run lint | PASS |
| npx.cmd tsc --noEmit --incremental false | PASS |
| npm.cmd run test | 26 files / 138 tests PASS, 1 file / 1 test skipped |
| npm.cmd run build | PASS; Turbopack tracing 경고 2개 |
| git diff --check | PASS |
| 실제 두 채팅 키 핸들러 + 합성 IME 이벤트 | 조합 중 전송 호출 경로 확인 |
| 이번 Electron/PDF 시각 검사 | 미실행 |
| 이번 라이브 AI 연결/유료 turn | 미실행 |

빌드 경고는 highlight-sidecar의 넓은 동적 파일 추적과 관련 unexpected NFT 경고다. 경고를 빌드 실패로 보지는 않지만, 배포물 크기/불필요한 파일 포함 여부는 별도 확인할 사항이다.

Reflection 테스트는 현재 저장/길이 제한/다른 필드와 동시 저장/backup ZIP에 필드 포함 여부를 검사한다. 새 reflection 자체의 실제 import roundtrip, renderer의 닫기/재진입/늦은 저장, production origin 변경은 커버하지 않는다. 기존 다른 데이터의 backup roundtrip 통과를 이 새 필드의 전체 검증으로 확대 해석하지 않는다.

## 별도 Luna xhigh 작업용 요청

아래는 전달 준비된 지시서다. 이 작업에서 list_projects와 fork_thread가 도구 이용 불가를 반환했으므로 별도 Luna 작업이 생성/배정된 상태가 아니다.

> 모델 Luna (`gpt-5.6-luna`), reasoning `xhigh`의 별도 디자인 검수 작업으로 진행하세요. 이번 요청은 검수와 보고이며, 앱 코드 수정/commit/push 권한은 포함하지 않습니다. 이전 대화에 있던 구현/push 지시를 이번 검수 작업에 그대로 재실행하지 마세요.
>
> 실제 저장소는 `C:\Users\admin\Documents\임시\Annot-custom`입니다. 상위 임시는 별도 git 저장소이므로 git 작업하지 마세요. status/HEAD/AGENTS 및 현재 제품 문서를 먼저 확인하고, 본 문서 F1~F4는 기능 검수 결과, D1은 화면 검증 후보로 취급하세요. 기존 사용자 변경/PDF/.annot/SQLite/계정/.env/백업은 손대거나 로그/캡처에 노출하지 마세요.
>
> 목표는 PageDock을 20~30분 논문 읽기 도구로 쓸 때 보이는 디자인/배치/조작상의 결함을 실제 화면에서 찾아 근거와 함께 보고하는 것입니다. 코드만 읽고 화면을 봤다고 주장하지 마세요. 제공되는 computer-use 또는 browser 스킬이 작업에 해당하면 먼저 전체 지침을 읽고 사용하세요.
>
> 최신 코드와 일치하는 Windows Electron 앱을 분리한 userData/합성 Library로 실행하세요. 문서상 최근 패키지 경로는 `dist-sidechat-ideas-luna-final\win-unpacked\PageDock.exe`이나 현재 HEAD와 일치하는지 검증해야 합니다. 필요하면 독립 임시 출력 경로에 검사용 빌드를 만들고 기존 실행파일은 덮지 마세요. 외부 AI 실제 전송/로그인 없이 합성 PDF와 답변을 이용하세요.
>
> 검사 화면: Library 빈 상태/문서 목록/계속 읽기, Reader paged·scroll·검색·선택 action bar·기록 drawer·영역 editor, 기본 AI 채팅, 독립 사이드채팅, 웹 AI 접힌/펼친 상태, 단일 설명/두 설명 비교/내 이해 입력, Settings 연결 실패·초안 저장 실패 안내. Research/Knowledge는 주요 레이아웃과 동선만 확인하며 개편 설계로 범위를 넓히지 마세요.
>
> 1280×720, Reader 최소 크기, 사이드챗 900×620, 가능하면 Windows 125~150% 배율에서 글자 잘림/버튼 겹침/너비/스크롤/대비/활성 탭/툴팁/빈 상태/긴 제목·수식·표를 확인하세요. 키보드 Tab/Shift+Tab/Escape/한글 입력도 포함합니다. 펼친 요청 상세+미리보기+답변 입력과 textarea 크기 변경에서 웹 AI 실제 읽을 공간이 남는지 특히 봐주세요. native WebContentsView가 dialog/메모를 가리지 않는지도 실제 실행으로 확인하세요.
>
> PDF는 반드시 페이지1/페이지2의 글자가 시각적으로 읽히는지 직접 확인하세요. 앱 EXIT0/canvas 노드 존재만으로 PASS라고 하지 말고, 확대·스크롤·원문 source chip 이동·재시작 후 화면을 확인하세요. 개인 논문 대신 합성 2페이지 PDF를 쓰고 증거 캡처에는 합성 내용만 포함하세요.
>
> 각 결함은 우선순위, 화면·창 크기, 재현 단계, 기대/실제, 합성 스크린샷 경로, 관련 컴포넌트, 최소 수정 제안으로 보고하세요. 실제 결함/취향 제안/미검증 후보를 분리하고 정상인 항목을 억지로 문제로 만들지 마세요. 마지막에 중요한 결함 5개 이내와 검사 범위/미검증을 요약하세요. 검수 결과와 증거 파일 작성 외에는 수정하지 말고 사용자의 후속 구현 요청을 기다리세요.
