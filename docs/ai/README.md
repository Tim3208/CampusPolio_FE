# 설계 및 작업 문서 안내

이 폴더는 작업별 계획, 설계 시안, 판단 근거와 검증 결과를 관리한다. 저장소 공통 규칙은 [AGENTS.md](../../AGENTS.md), 실행 방법은 [README.md](../../README.md), API 계약은 [api.md](../../api.md)를 따른다.

## 백엔드 리워크 API 교체

[JWT Access Token 자동 재발급 설계·구현 기록](auth-token-refresh.md)은 2026-12-01 기준 백엔드 401 오류 코드 세분화(`AUTH_REQUIRED`, `ACCESS_TOKEN_EXPIRED`, `ACCESS_TOKEN_INVALID`)와 `POST /api/auth/refresh` 자동 재발급 요구사항에 맞춘 프론트엔드 설계·구현·검증 문서다. 브라우저 Single-flight 재발급, 1회 재시도, Refresh 401과 네트워크·5xx 장애 분리, 기존 화면(공통 헤더·마이페이지 가드·이메일 인증·프로젝트 에디터) UX 연동, SSR 다중 사용자 격리 원칙을 다룬다.

[백엔드 1차 변경 FE 구현·검증 계획](backend-phase1-fe-plan.md)은 2026-11-30 기준 개발 인계 및 구현·검증 기록 문서다. 1차 회신과 현재 코드의 파일별 차이, 구현 순서, Mock·Storybook·실서버별 완료 조건과 함께 1-6단계 로컬 코드·계약(5건)·Mock·Storybook(31파일 345스토리, 시각 12화면)·외부 rewrite 대용량(11MiB/100MiB) 전송 구현·검증 결과를 기록했다. 실서버 통합 검증과 영구 파일 참조·상세 권한 필드 등 후속 회신 항목은 분리해 보류한다.

[API 교체 TODO](backend-rework-todo.md)는 2026-11-10 팀 최종 정책과 수신 OpenAPI를 대조한 FE 작업 목록이다. P0~P2와 `FE 선행`·`BE 선합의`를 표시하고 2026-11-09 수신 명세 비교를 기록으로 보존한다. [유저 플로우 안내](user-flow-guide.md)에서 화면의 작업 ID 검색 방법을 확인할 수 있다.

[Claude 검수 기록](backend-rework-review.md)에 Opus 5.5 high의 P1 보완·권고 반영과 최종 재검수 PASS, 문서 검증 범위와 남은 한계를 기록했다.

[FE 역제안 API 계약안](api-contract-proposal.md)은 `BE 선합의` 항목을 프론트엔드가 먼저 정해 백엔드에 전달하는 **제안(미확정)** 문서다. 2026-11-22의 운영 서버 조회 결과와 백엔드 공개 소스로 확인한 현재 동작, 영역별 요청·응답 추천안, 팀 결정이 필요한 정책, 회신 양식을 담았다. 확정 전까지 `api.md`는 바꾸지 않고, FE는 이 안을 Mock 기준으로 삼아 화면을 먼저 구현한다.

[BE 전달 요구사항](backend-requirements.md)은 2026-11-10에 공유받은 팀 최종 정책을 기준으로 계정 복구, 대학 인증, 프로젝트·포트폴리오 권한과 파일 처리, 호출 제한을 정리한다. 화면 연동 협의 요청, 8주 고도화 계획, 추가 결정이 필요한 정책은 각각 구분했다.

## UI/UX 1차 작업

목표는 ‘홈 → 프로젝트 탐색 → 상세 열람’을 데스크톱과 모바일에서 일관되게 사용하는 것이다. 공통 스타일·헤더와 마이페이지 모바일 틀을 포함하며, 상세 범위와 완료 기준은 [GitHub 이슈 #18](https://github.com/Tim3208/CampusPolio_FE/issues/18)에 기록되어 있다.

### 디자인 기준 선택 상태

**확정 — 2026-10-04 사용자 결정.** 최종 HTML 디자인을 색·타이포그래피·간격·상태·반응형 배치의 우선 기준으로 채택했다. 스케치의 주석은 화면 흐름과 동작을 보완한다. 홈·탐색·상세·공통 헤더·마이페이지 틀에 적용하며, 기존 API·인증·프로필·편집기·포트폴리오 계약을 보존한다. 구현 및 개발 검증 기록은 2026-10-05 KST이며 개발 제출 시점의 독립 QA는 아직 실행 전이다.

| 자료 | 역할 | 현재 상태 |
|---|---|---|
| [uiux-phase1-sketch.html](uiux-phase1-sketch.html) | 화면 흐름·정보 순서·상태별 배치를 보여주는 스케치 | 확정된 흐름·동작 보조 기준 |
| [uiux-phase1-design.html](uiux-phase1-design.html) | 색상·글꼴·컴포넌트·화면 상태를 구체화한 시안 | 확정된 시각 우선 기준 |
| [uiux-phase1-design-spec.md](uiux-phase1-design-spec.md) | 시안의 토큰·컴포넌트·반응형·판단 근거 | 확정 설계와 현재 구현·제약 기록 |
| [Campus Polio Figma](https://www.figma.com/design/hWgpBU1pri3aJg9JkVoE6L/Campus-Polio?node-id=0-1) | 기존 화면 디자인과 일부 플로우 | HTML 시안과 대조할 기존 자료 |
| [이슈 #18의 작업 계획](https://github.com/Tim3208/CampusPolio_FE/issues/18) | 1차 범위·작업 순서·완료 기준 | 범위 참조; 시각 우선순위는 최종 HTML |

기준안 선택과 별개로, 공통 토큰·라이브러리·코드 배치는 2026-10-04에 사용자가 결정했다. 승인 당시 원문은 [디자인 명세 8절](uiux-phase1-design-spec.md#8-공통-구현-사항-결정)에 기록되어 있다. 8절의 미적용·미구현·남은 일은 당시 상태이고, 현재 적용·구현·개발 확인은 [디자인 명세 12절](uiux-phase1-design-spec.md#12-구현-변경-이력)과 [구현 기록](uiux-phase1-implementation.md)의 2026-10-05 이력에서 확인한다. `--ring`, 승인된 새 Button 크기, Sheet/Dropdown/Skeleton, Markdown SSR 및 대상 화면에 반영했다. 전역 primary·기존 Button 크기·dark 값·기존 프로필 controls/색은 보존했다. 홈 하단 picsum studio-desk 예시 사진은 사용자가 임시 사용을 선택했다. DEV-04는 사용자 결정에 따라 shared MarkdownImage의 초기·이후 실패 처리를 수리하고 상세에서 shared MarkdownViewer를 SSR 소비하도록 복원했다. 위젯의 중복 본문 렌더러·이미지 조각은 제거하고 대표 이미지 처리는 보존했다. 7절 승인 배치 표와 8절 사용자 결정 기록은 원본 텍스트와 2026-10-04 승인일을 복원·보존하며 2026-10-05 변경 이력은 별도로 기록한다. 이전 DEV-03 관찰·FAIL·errata는 역사 근거다.

기존 Figma의 주요 대조 노드:

- [홈 75:349](https://www.figma.com/design/hWgpBU1pri3aJg9JkVoE6L/Campus-Polio?node-id=75-349)
- [프로젝트 탐색 75:976](https://www.figma.com/design/hWgpBU1pri3aJg9JkVoE6L/Campus-Polio?node-id=75-976)
- [프로젝트 상세 75:802](https://www.figma.com/design/hWgpBU1pri3aJg9JkVoE6L/Campus-Polio?node-id=75-802)
- [마이페이지 75:1219](https://www.figma.com/design/hWgpBU1pri3aJg9JkVoE6L/Campus-Polio?node-id=75-1219)

[구현·개발 검증 기록](uiux-phase1-implementation.md)에 파일 대응, 실제 검증 결과, 의도적인 차이와 미해결 항목을 기록했다. 이 UI/UX 개발 기록의 작성 시점에는 독립 QA와 실제 backend/OAuth 검증을 완료로 표시하지 않았다. 이후 상태는 해당 run의 QA·검수 증거를 확인한다. 작성·수정·포트폴리오 제작 화면의 시각 재설계와 지원 본문 제작은 이번 범위에 포함하지 않는다.

### 자료 해석

- HTML 시안은 제품 코드와 별도의 설계 자료다. 예시 프로젝트·인명·이미지·수치·링크를 실제 데이터나 구현 완료의 근거로 사용하지 않는다.
- 시안의 상태 표현과 동작은 실제 화면에서 구현하고 검증해야 한다. 저장·공개·권한 등 API 계약은 시안만으로 결정하지 않는다.
- 기존 FSD 안에서 화면을 구현하고, 자료의 차이를 발견하면 선택한 기준과 이유를 남긴다.

## Sentry 클라이언트 오류 수집

[설정·검증 기록](sentry-client-monitoring.md): 이슈 #20의 클라이언트 오류 수집 설정과 검증 상태를 기록한다. 실제 브라우저 오류 2건의 전송과 Sentry 대시보드 표시를 확인했다.

## Google Analytics 방문 분석

[Google Analytics 설정 안내](google-analytics.md): GA4 웹 스트림 생성, 환경 설정, 중복 조회 방지, 유입·이동 경로·이탈률 보고서와 전송 범위를 기록한다. 운영 스트림 `G-4K84FLPG3F`의 설정과 Vercel Production 환경변수를 확인했으며, 코드 검증과 실제 배포 수신 확인을 구분해 기록한다.

## 배포 의존성 보안 업데이트

[의존성 업데이트 검증 기록](security-dependency-update.md)은 이슈 #22의 Next.js 및 이미지 처리 의존성 변경, 보안 경고 비교, 화면·Sentry 회귀 검증 범위와 남은 제약을 기록한다.

## 보조 디자인 스킬

[design-taste-frontend](../../.claude/skills/design-taste-frontend/SKILL.md)는 로컬에 추가된 보조 스킬이다. 관련 작업에 한해 적용 범위를 읽고 사용한다. 스킬은 사용자에게 확인할 디자인 기준안을 선택하는 근거를 대신하지 않는다. 원문과 [라이선스](../../.claude/skills/design-taste-frontend/LICENSE)를 함께 유지한다. 이 두 링크의 파일은 원본 작업 폴더의 로컬 자료이며 이번 엔진 candidate 스냅샷에는 포함되지 않았다. 학교 이메일 인증 검증의 필수 선행 자료로 사용하지 않는다.

## 문서 추가 및 갱신

- 새 작업 문서에는 목적, 대상 화면/파일, 선택한 기준, 완료 조건, 검증 결과 또는 미검증 항목을 적는다.
- 새 자료를 추가하면 이 목차에 링크와 상태를 기록한다.
- 계획·시안·구현 결과를 구분하고, 실제 완료 여부는 코드와 검증 결과로 확인한다.
- 공통 작업 규칙은 이 폴더에 복제하지 않고 [AGENTS.md](../../AGENTS.md)로 연결한다.

## 전체 유저 플로우

[로컬 작업 통합 검증](local-integration-verification.md)은 PR #25에서 기존 Storybook 커밋과 후속 유저 플로우·학교 인증·미리보기 작업을 최신 main 보안/Sentry 변경과 함께 검증한 결과다. 과거 각 작업의 검증 기록과 최종 원격 PR 상태를 구분한다.

[유저 플로우 검토 화면 안내](user-flow-guide.md)는 기존 기획·현재 코드·API 계약을 대조한 사용자 행동 목록의 범위, 구현 상태 판단과 예외·조건·새 제안의 구분을 기록한다. 개발 서버의 `/user-flows`에서 탭·아코디언으로 확인하며 서버 연결 없이 목록을 검토할 수 있다. 기획된 목표와 구현된 프론트 동작, 실제 서버 검증을 구분한다. Storybook의 `Widgets/UserFlows/UserFlowPage/Playground`에서도 전체 목록을 확인할 수 있다.

[서버 없이 유저 플로우 보기](user-flow-standalone.md)는 브라우저에서 바로 열 수 있는 단일 HTML과 최신 화면으로 다시 만드는 방법을 안내한다. HTML은 생성 시점의 스냅샷이며 원본 수정이 자동 반영되지 않는다.

## Storybook

[Storybook 사용 안내](storybook-guide.md)는 2026-10-27 당시 28개 파일·273개 기능 상태, 별도12개 시각 기준, Node24.22.1/npm10.9.9 설치·실행·Controls/reset·Docs·기준 갱신과 환경 격리를 제공한다. 과거57개·DEV-06 도입 원문은 별도 이력으로 보존했다. 최종 독립 QA·검수·전달 상태는 해당 run 증거와 Wiki에서 확인한다. Storybook 추가는 위의 확정 시안·과거 승인 및 구현 이력을 변경하지 않는다.

[Storybook UI 조작과 검증 확장 계획](storybook-adoption-plan.md)은 2026-10-26 현재 기반 분석과 Playground·대상 컴포넌트·접근성·반응형·CI·시각 회귀의 적용 순서 및 완료 조건을 정리한다. 당시 확장 제안 원문이며 후속 구현과 개발 확인을 별도 추가했다. 같은 날의 기존 Chromium 테스트 9개 파일·57개 통과 기록은 그대로 보존한다.

[Storybook 확장 개발 확인](storybook-extension-verification.md)은 DEV-13의 실제 명령·시각·화면·effective 접근성180/93·계약 차이·기본 빌드 실패 및 대체 결과를 기록한다. PR workflow 작성과 로컬 검증, 원격 CI 실제 실행을 구분한다. 이 개발 확인 시점의 후속 독립 QA·DEV13 Claude·Wiki·finish·문서 동기화·원본 전달은 미리 완료로 표시하지 않으며 이후 상태는 실제 run 증거를 따른다. 과거 UIUX/Storybook QA, SKIPPED_QUOTA/WAITING_QUOTA/BLOCKED를 이번 결과로 소급 변경하지 않는다.

[Storybook QA 수리 1차 개발 확인](storybook-qa-recovery-01-verification.md)은 QA attempt-01의 14 PASS/4 FAIL(입력 echo·폼 이미지·좁은 선택 제목의 3주제), DEV-14 수리와 추가 동일 URL 이미지 alt 회귀, 최종 273 기능/12 시각 비교 및 실패·재시도 근거를 연결한다. DEV-14 실제 Claude 개발 PASS와 DEV-15 문서 작성, 이후 개발자들과 다른 새 담당자의 QA-01~21 전체 재실행·Wiki 검수·finish·동기화·원본 전달은 별도 상태다. DEV-13 및 과거 도입·quota 이력은 보존한다.


[포트폴리오 미리보기 접근성 개선](portfolio-preview-accessibility.md)은 기존 요약 미리보기의 키보드·화면 읽기·모바일 동작과 검증 상태를 기록한다.


## 학교 이메일 인증 상태와 복구

[학교 이메일 인증 기록](school-email-verification.md)은 동작별 진행 표시·중복 요청 차단·사용자 GET 복구·입력/상태 접근성·28개 인증 스토리·API 차이를 기록한다. 2026-11-02 자체 정상 설치에서 전체 29파일·297/297 기능, 접근성 실행 설정 error218/todo79, 타입·전체 린트·정적 Storybook·기본 Turbopack build와 개발/HTTP 정적 인증66화면을 확인했다. 기존 미리보기의 모바일/낮은 높이 24조합과 비동기 초점 재관찰은 [미리보기 기록](portfolio-preview-accessibility.md)에 이어 적었다. 과거 검사·실패·미검증은 보존하며 실제 서버 성공과 최종 독립 QA·Claude 문서/Wiki 검수·finish·동기화·원본 전달은 별도다.

## Draft PR 작업 및 검수 체계 (`Tim3208` 전용)

[Draft PR 작업 안내](draft-pr-workflow.md)는 `Tim3208` 본인 작업을 feature 브랜치 → Draft PR → 사용자 검수 후 병합 흐름으로 운영하기 위한 기준이다. 3티어 차등 증빙(경량/로직·API·설정/UI), Gemini 4 Neon 본문 전담과 음슴체 간결체, Public 저장소 보안 기준, 위험 경로 독립 Diff 감사, `pr-evidence` 브랜치 보관·자동 정리(14일/30개)를 정의한다. 실행 명령과 옵션은 [PR 증빙 도구 안내](../../scripts/pr-evidence/README.md), 자동 정리 워크플로우는 [pr-evidence-prune.yml](../../.github/workflows/pr-evidence-prune.yml)에 둔다. 첫 Draft PR에서의 원격 `pr-evidence` 생성과 PR 종료 시 Actions 원격 정리는 적용 후 확인 대상이다.
