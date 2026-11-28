# PageDock 2nd AI — 검토 결과와 Luna 후속 구현 지시서

작성: 2026-09-07. 이 문서는 검토·구현 지시서이며 구현 완료 보고가 아니다.

## 기준과 작업 권한

- 실제 저장소: `C:\Users\admin\Documents\임시\Annot-custom`. 상위 `임시`는 별도 git 저장소다.
- 검토 시작 HEAD: `a0d19bc Add independent side chat and web tabs`. 직전 커밋은 `3f2be6a Complete direct DeepSeek recovery workflow`.
- 로컬 `main`과 저장된 `origin/main`은 일치했다. 이번 검토에서는 원격 fetch/실시간 push 확인을 하지 않았다.
- `SideChatWindow.tsx`, `side-chat.ts`에 기존 미커밋 변경이 있었다. 검토 도중에도 변경량이 증가했다. 다른 작업이 진행 중일 수 있으므로 최신 코드를 먼저 재확인하고 이미 수정된 항목을 중복 구현하지 않는다.
- 이 문서 작성 작업에서는 앱 소스를 수정하지 않았다. 아래 결함은 읽은 코드의 정적 분석이며 실제 UI 재현 전에는 재현 완료로 표시하지 않는다.
- 문서 검사와 `tests/side-chat.test.ts`, `tests/deepseek-web-bridge.test.ts`: 2 files / 8 tests PASS. 전체 lint/typecheck/test/build나 Electron UI는 이 검토에서 다시 실행하지 않았다.
- 사용자는 기존 Luna 작업에서 검토·구현·검증·커밋·GitHub push까지 수행하도록 승인했다. 같은 작업/현재 Luna 설정을 유지한다. 신규 외부 API 구독, 개인 자료 전송, GitHub release 발행은 요청하지 않았다.
- PDF/.annot/SQLite/auth/.env/개인 대화/백업 ZIP/실행파일을 로그나 git에 넣지 않는다. 사용자 변경 보존, force push/reset/clean 금지. AGENTS 및 현재 제품 문서가 우선이다.

## 제품 판단

핵심 목표는 웹 AI를 여는 것부터 답을 저장하고 원문으로 돌아오는 것까지 한 질문의 연결을 유지하는 것이다. 현재 Codex/Claude 별도 대화와 DeepSeek/ChatGPT/Claude/Gemini 웹 탭은 이미 구현돼 있다. 공급자 수를 늘리기보다 요청 식별, 창 상태, 답변 비교를 먼저 완성한다.

사용자가 원하는 흐름:

1. PDF 선택문 또는 자유 질문으로 시작한다.
2. 독립 설명을 받을지, 기존 설명을 검토할지 선택한다.
3. 보낼 질문·원문·선택 답변을 미리 확인한다.
4. 복사 버튼으로 정확히 그 내용을 복사하고 웹 탭에서 직접 전송한다.
5. 다른 일을 하거나 앱을 다시 연 뒤에도 해당 요청을 찾아 답변을 붙여넣는다.
6. 같은 질문의 설명들을 읽고 필요한 부분을 확인한 후 정확한 PDF 위치로 돌아간다.

PageDock은 웹 전송·답변 생성·로그인 완료를 관찰하지 못한다. '복사됨', '직접 가져옴' 같은 실제로 아는 상태만 표시한다. 복사했다고 '전송 완료'로 표시하지 않는다.

## P0-1. 미리보기와 실제 복사 대상 일치

근거: `src/components/sidechat/SideChatWindow.tsx`의 `webQuestionText`는 새 `input`을 우선한다. 반면 `ensureWebTarget`은 `getWebTarget()`의 기존 질문이 있으면 새 input 저장 전에 바로 반환한다.

재현할 시나리오:

- 기존 질문 A가 있는 사이드 대화에서 새 질문 B를 입력한다.
- 웹 AI로 검토를 연다. 미리보기와 clipboard에 모두 B가 들어가야 한다.
- A의 답변을 선택한 상태에서도 새 B를 묻는다면 A의 질문/답변이 끼어들면 안 된다.

구현:

- 미리보기/질문 저장/복사/가져오기가 공통으로 쓰는 target resolver를 추출한다.
- '새 composer 질문'과 '저장된 질문 검토'를 명확한 상태로 표현한다. 과거 질문으로 묵시 fallback하지 않는다.
- 원문 없는 질문에서는 source mode를 유효한 것으로 표시하지 않는다. 선택 답변이 질문에 실제로 연결됐는지 검사한다.
- 질문을 먼저 로컬에 저장하고 얻은 sessionId/questionId로 고정한다. 미리보기의 내용이 저장 과정에서 바뀌면 갱신된 내용을 확인할 수 있게 하고 예전 미리보기와 다른 값을 조용히 복사하지 않는다.
- 새 질문 저장의 동시 클릭은 단일 작업/안정 request ID로 멱등화한다. 저장 실패 시 input과 source를 보전한다.

완료 기준: 합성 A/B fixture에서 preview 문자열과 실제 clipboard에 전달한 문자열이 일치하며 저장된 questionId도 B다. 기존 질문 A의 내용·기록은 불변이다.

## P0-2. 복사한 요청을 고정하고 그 요청에 답변 붙이기

근거: `handleSaveWebAnswer`는 저장 시점의 `promptMode`, 현재 target, provider로 promptSnapshot을 다시 만든다. `api/side-chat/perspectives`는 그 현재 문자열을 canonical question과 검증하지만, 그 문자열이 사용자가 이전에 복사한 것인지까지 보장하지 않는다. 현재 draft key도 mode/선택 answer 버전까지 구분하지 않는다.

재현할 시나리오:

- 원문+질문 모드로 복사하고 질문만 모드로 바꾼 뒤 이전 답변을 붙인다.
- 같은 질문을 DeepSeek와 Claude에 각각 복사하고 역순으로 답변을 가져온다.
- 첫 설명 R1을 포함해 복사한 후 R2가 생기거나 다른 설명을 선택한다.
- 복사한 후 창을 닫고 다시 열어 이전 요청의 답을 가져온다.

구현:

- 실제 copy 요청에 대응하는 immutable outbound request를 기존 sidechat JSON에 optional/additive로 보존한다. 별도 DB/전체 대화 복제는 필요 없다. 정확한 위치와 형식은 ADR로 먼저 고정한다.
- 최소 계약: requestId, session/question ID, provider, intent/mode, promptVersion, 선택 answer ID(있는 경우), 정확한 promptSnapshot/hash, 원문 참조, 준비/복사 시각. 복사 실패와 성공을 혼동하지 않는다.
- append/import는 requestId를 기준으로 처리한다. 현재 탭 상태가 과거 request의 provider/mode/snapshot을 바꾸지 않는다.
- 예전 데이터는 그대로 읽는다. 예전 imported perspective에 모르는 copy 시각이나 request를 만들어 붙이지 않는다.
- 기존 prompt version을 바꿀 때 예전 pending 요청과 receipt를 새 builder로 재해석하지 않는다. 버전별 검증 또는 저장 당시 canonical request 검증을 쓴다.
- 응답 입력 draft는 request별로 관리한다. request 확정 전 임시 draft가 있으면 id 전환 시 내용이 사라지지 않게 인계한다. localStorage는 Library/session 범위를 구분하고 backup 포함 여부를 UI/문서에 정확히 적는다.
- clipboard 복사는 웹 전송을 증명하지 않는다. SHA는 저장 무결성 확인값이며 외부 AI가 실제 그 입력을 받았다는 증명이 아니다.
- state/저장 정책 변경이므로 새 ADR 및 DATA_MODEL/feature 문서, legacy/v1-v2 backup 회귀를 포함한다.

완료 기준: 위 시나리오에서 import는 복사했던 요청에 연결되고 현재 다른 탭·질문·모드가 영향을 주지 않는다. 동일 request/동일 응답의 재시도는 중복을 만들지 않고 다른 응답은 보존한다.

## P0-3. 웹 view가 비교창을 가리거나 과거 탭으로 되돌리지 않기

근거:

- `electron/main.cjs:showSideChatWebProvider`는 loadURL 완료 후 view를 visible로 만들고 focus한다. 로딩 중 PageDock AI 탭으로 전환해도 늦은 완료를 무효화하는 main-process intent 검사가 보이지 않는다.
- 최초 bounds가 y=118 고정값이다. renderer의 실제 host bounds effect는 `activeWebProvider` 변경을 의존성으로 직접 사용하지 않는다. 빠른 전환과 중복 show 요청에서 올바른 크기 적용을 재현해야 한다.
- `handleSaveWebAnswer`는 웹 탭에서 comparison을 열지만 comparison 상태에 맞춰 remote native view를 숨기는 동작이 보이지 않는다. CSS z-index만으로 native view 위에 dialog가 보인다고 가정하지 않는다.
- 초기 loadURL 실패와 이후 `did-fail-load` 처리 경로가 다르다. renderer는 webFailure만 바꾸고 embedded 상태/숨기기/fallback 표시를 일관되게 갱신하지 않는다.

구현:

- 전용 Electron web-tab controller로 provider별 load single-flight와 현재 선택 generation을 관리한다. 늦은 load 완료는 이미 선택하지 않은 탭을 노출하거나 focus하지 못한다.
- view는 숨김 상태로 준비하고 현재 active provider + 유효한 host bounds + modal 없음이 확인될 때만 표시한다.
- comparison/앱 menu 등 overlay가 열리면 실제 native view 숨김과 focus 전환을 수행하고 닫을 때 현재 탭만 복원한다.
- resize/minimize/restore/DPI/host 높이 부족을 처리한다. host 최소 크기에 못 미치면 이전 큰 bounds로 계속 덮지 않는다.
- loading/embedded/load-failed/external-browser 상태를 한곳에서 관리한다. 탭별 실패가 다른 탭 상태를 바꾸지 않게 한다. 의도적 navigation cancellation을 일반 실패로 과장하지 않는다.
- embedded 실패에는 사용자 재시도/기본 브라우저 열기 경로를 명확히 제공한다. 같은 실패로 외부 창을 계속 자동 생성하지 않는다.
- 정상 웹 로그인/redirect는 사용자가 수행한다. 공식 Electron API 및 필요한 provider 공식 문서로 구현 선택을 확인한다. DOM 자동 전송/답변 수집/쿠키 읽기를 추가하지 않는다.

완료 기준: 느린 A 로딩 중 B/로컬 탭 전환, 중복 open, 저장후 비교창, 1280×720 및 짧은 창, offline→재시도 모두 실제 Electron에서 조작한다. active tab/view/focus가 일치하고 local UI가 가려지지 않는다.

## P0-4. 늦은 저장이 새 입력이나 새 대화를 지우지 않기

근거: `handleSaveWebAnswer`의 await 후 `setMessages`, `setWebResponseDraft('')`, `setWebModelLabel('')`, `setComparison`은 작업의 session/request와 현재 화면을 대조하지 않고 실행된다. input은 저장 중 수정할 수 있다. 질문 저장의 완료도 input/source를 일괄 비운다.

구현:

- 각 operation에 sessionId/requestId/provider/draft revision을 캡처한다. 해당 session cache만 갱신하고 현재 화면 반영은 별도 guard를 둔다.
- 저장된 draft revision만 제거한다. 저장 중 덧쓴 내용, 다른 provider/request의 draft는 남긴다. 필요하면 해당 입력만 잠그고 다른 탭은 사용 가능하게 한다.
- 오래된 전체 session response로 더 최신 streaming/user 메시지를 지우지 않도록 domain update나 revision을 적용한다. 무차별 배열 union으로 삭제된 내용을 되살리지 않는다.
- 이중 클릭 중복 저장, 새 대화 생성 중 중복 session, localStorage 용량 오류/저장 실패도 테스트한다. 실패를 조용히 삼켜 '보존됨'이라고 말하지 않는다.

완료 기준: A 저장 대기→B 이동/입력→A 완료 때 B 입력·창은 불변. A에서 저장 중 추가 편집한 부분도 보존. 응답 순서를 바꾼 테스트를 포함한다.

## P1. 실제로 비교하고 공부하기 편한 화면

P0를 완료한 뒤 다음을 작은 묶음으로 구현한다.

1. **작업 종류 구분**: '독립 설명'은 다른 AI 답을 제외하고 선택 원문/질문만 쓴다. '이 답변 검토'는 사용자가 고른 답을 포함하며 주장·근거·가정·불확실한 점을 짚도록 한다. 현재 builder가 답을 포함하고도 independent explanation을 요구하는 문구를 정리한다. 자유 질문+답변 검토는 PDF 없이도 유용하므로 source 필수 모드와 분리한다. prompt 버전/기존 pending 요청 호환을 함께 처리한다.
2. **웹 AI 대 웹 AI 비교**: 같은 질문의 저장된 설명 두 개를 직접 선택해 비교한다. PageDock 첫 답이 없어도 DeepSeek와 Claude 등의 설명을 볼 수 있어야 한다. 처음 두 설명을 임의의 '승자'로 고르지 않는다. 재시도한 primary 답 중 무엇을 포함했는지도 request 기록으로 정확히 표시한다.
3. **읽기 품질**: 현재 sidebar의 웹 답변은 plain text로 렌더링한다. `ChatMarkdown`으로 수식·표·코드·목록을 첫 AI와 동일하게 보여준다. 1280×720에서 긴 답변 스크롤, 작은 화면 세로 배치/한 설명 보기, 원문 확인 버튼을 검증한다.
4. **작업 표시**: 현재 질문 요약·원문 페이지·선택 provider·복사한 범위를 작게 고정한다. 다른 작업의 답을 붙이지 않도록 저장 버튼 옆에 대상을 표시한다. '웹 열림'과 '로그인/답변 준비'는 구분한다.
5. **탭 유지**: 현재 탭 목록은 DeepSeek와 active provider 위주라 이전에 열었던 provider가 탭에서 사라질 수 있다. 열린 provider 목록을 유지하고 명시적으로 닫거나 전환할 수 있게 한다. provider별 remote view를 버리거나 사이트 새 대화를 만들지 않는다.

나중에 검토할 것: 비교 후 '내가 이해한 내용'을 사용자가 직접 기록하는 동선. 새 지식 저장소·자동 Knowledge 승격·자동 하이라이트 해결은 이번 묶음에 추가하지 않는다. API 연동/웹 자동화/새 공급자 대량 추가/전체 UI 재편도 제외한다.

## 코드 분리와 검증 계획

- `SideChatWindow.tsx`는 이미 상태와 UI를 많이 담당한다. 신규 로직은 `useSideChatWebRequests`, `useSideChatDrafts`, `WebAiHandoffPanel`, `SideChatComparisonDialog` 같은 적절한 작은 경계로 분리한다. 이름 자체보다 공통 request contract가 중요하다.
- Electron 쪽은 `main.cjs`에서 새 controller 모듈을 호출하도록 하되 IPC/partition/close lifecycle을 일관되게 관리한다.
- target resolver, versioned prompt, request binding, retry, 새 질문 A/B는 작은 deterministic tests.
- /questions→copy 준비→/perspectives→세션 reload는 실제 route + 합성 temp Library integration tests.
- 오래된 assistant-owned DeepSeek, direct-user DeepSeek, sidechat perspective 세 저장 방식을 계속 읽고 원문에 복귀할 수 있어야 한다.
- 기존 portable backup export/import 경로로 request/perspective/source/서로 독립인 session을 roundtrip 검증한다. 단순 임의 ZIP 직렬화 테스트만으로 backup 호환을 주장하지 않는다.
- Electron UI: tab 로딩 경합, modal와 native view, clipboard payload, 응답 draft, 비교 수식, 원문 rect 복귀, 재시작을 합성 fixture로 검증한다. 실제 유료 turn/개인 PDF/웹 실제 전송은 하지 않는다.
- 완료 후 `npm.cmd run docs:check`, `npm.cmd run lint`, `npx.cmd tsc --noEmit --incremental false`, `npm.cmd run test`, `npm.cmd run build`.
- desktop 변경을 검증할 필요가 있으면 별도 출력 경로에 smoke artifact를 한 번 만들고 실제 사용한 경로를 보고한다. 실행 중 기존 dist를 덮거나 이전 exe를 새 버전으로 안내하지 않는다.

## Luna에서 실행할 순서와 GitHub 백업

1. 현재 status/HEAD/미커밋 변경을 확인하고 이미 진행 중인 수정부터 마무리한다. 이 문서는 움직이는 working tree를 검토했으므로 항목마다 아직 존재하는지 재확인한다.
2. P0-1 target 일치 → P0-2 요청 고정 → P0-4 비동기 입력 보존 → P0-3 Electron 표시/연결을 순서대로 고친다. 결함 재현 후 회귀 테스트를 먼저 고정한다.
3. P0 검증을 통과하면 P1의 실제 비교 화면을 구현한다. 의미 없는 helper test/대규모 rewrite를 피한다.
4. ADR/feature/CURRENT_STATE/ROADMAP/CHANGELOG를 실제 구현에 맞게 갱신한다. 완료 수/미검증/제한을 실측으로 쓴다.
5. 검토된 소스/문서/테스트만 경로를 지정해 stage하고 의미 있는 커밋으로 나눈다. 기존 `jjun369/Annot-custom` remote를 자격증명 출력 없이 확인한 뒤 push한다. 원격 변경은 사용자 변경을 보전하며 통합하고 force push는 하지 않는다.
6. 최종 보고: 사용 흐름 전후, 수정 파일, 테스트/실제 화면 evidence, 남은 문제, commit hash, branch와 push 성공/실패. push 성공은 실제 원격 결과로 확인하며 코드를 push한 것을 개인 Library 백업으로 부르지 않는다.

검토와 구현은 기존 Luna 작업에서 계속 수행한다. Astra 추가 검토를 기다리지 않아도 된다. 사용자에게 반복 승인 질문 없이 승인된 범위를 완수한다.
