# CampusPolio 작업 규칙

이 문서는 사람과 AI가 함께 사용하는 저장소 공통 규칙의 기준이다. 도구별 안내에는 이 규칙을 복제하지 않고 이 문서를 연결한다.

## 1. 작업 시작과 판단

1. 현재 브랜치와 작업 파일의 변경 상태를 확인한다. 기존 사용자 변경을 보존한다.
2. [README.md](README.md)에서 실행 환경과 문서 위치를 확인하고, 작업할 코드와 관련 명세를 읽는다.
3. UI/UX 작업은 [설계 문서 안내](docs/ai/README.md)에서 기준안의 확정 여부를 먼저 확인한다.
4. 요청과 기존 규칙으로 범위가 명확한 작업은 진행한다. 질문이 필요한 부분이 있어도 독립적으로 처리할 수 있는 작업은 계속한다.

다음은 선택지와 영향 범위를 설명하고 사용자에게 확인한다.

- 요청의 의미나 기능 범위가 서로 다르게 해석될 때
- API 요청·응답, 권한, 저장·공개 정책을 정해야 하는데 요청이나 확정된 계약에 답이 없을 때
- Figma와 다른 시안 중 구현 기준이 정해지지 않았을 때
- FSD 계층·slice 경계 또는 저장소 구조를 재설계해야 할 때
- 기존 사용자 변경을 덮어쓰거나 데이터를 복구하기 어렵게 만드는 작업이 필요할 때

사용자와의 대화와 작업 결과 설명은 한글로 작성한다.

## 2. 코드 배치와 구조

현재의 실용적인 FSD 구조를 유지한다. 기존 구조에서 책임을 분리할 수 있으면 그 안에서 해결하고, 과도한 파일 분할과 무관한 구조 변경을 피한다.

| 위치 | 책임 | 배치 예시 |
|---|---|---|
| `src/app` | 라우트, 레이아웃, 메타데이터, provider 연결, 라우트 단위 데이터 조회와 화면 연결 | `page.tsx`, `layout.tsx` |
| `src/widgets` | 페이지 및 큰 화면 영역의 UI 조합 | 홈, 프로젝트 상세, 마이페이지 화면 |
| `src/features` | 사용자 행동과 비즈니스 흐름 | 로그인, 프로젝트 편집, 포트폴리오 제작 |
| `src/entities` | 도메인 타입·규칙과 도메인별 API | project, portfolio, profile, user |
| `src/shared` | 도메인에 종속되지 않는 공통 UI·API 기반·설정·유틸리티 | 버튼, API client, 환경 설정 |

- `app`에서는 조회와 화면 연결을 수행하며 비즈니스 로직을 직접 구현하지 않는다.
- 화면 조합은 `widgets`, 특정 사용자 행동은 `features`, 도메인 모델과 API는 `entities`에 둔다.
- 여러 화면에서 사용된다는 이유만으로 도메인 전용 코드를 `shared`로 옮기지 않는다.
- 한 파일의 책임과 이름이 일치하도록 UI·상태·처리를 적절히 분리한다.

## 3. Import와 public API

- 애플리케이션 내부의 공통 참조에는 `@/*` alias를 사용한다. 같은 slice 안의 내부 파일은 상대 경로로 참조할 수 있다.
- 다른 slice가 사용하는 항목은 해당 slice의 `index.ts`에서 공개하고, 소비자는 그 public API를 통해 가져온다.
- 다른 slice의 내부 `ui/`, `model/`, `api/` 파일로 직접 들어가는 deep import를 만들지 않는다. 내부 전용 폴더마다 `index.ts`를 만들 필요는 없다.
- 기존 공통 모듈의 직접 import는 유지한다. 예: `@/shared/ui/button`, `@/shared/lib/utils`.
- shadcn/ui 기반 공통 UI는 `src/shared/ui`, 도메인에 종속되지 않는 유틸리티는 `src/shared/lib`에 둔다.

## 4. API 연동

API 기준 파일은 저장소 루트의 [api.md](api.md)이다. 확장자는 `.md`이지만 내용은 OpenAPI JSON이다. 링크와 경로의 대소문자도 실제 파일명에 맞춘다.

연동 전에는 다음 순서로 확인한다.

1. `paths`에서 Method, URL, query/path parameter, request body를 확인한다.
2. 응답과 오류의 스키마를 확인하고 `$ref`가 있으면 `components/schemas`까지 읽는다.
3. 기존 `entities/*/api`와 `shared/api`의 요청·정규화 방식 및 서버/브라우저 호출 위치를 확인한다.
4. 명세의 설명·스키마·실제 응답이 다르면 차이를 기록하고 필요한 계약을 확인한다. 임의의 필드나 성공 응답으로 차이를 감추지 않는다.

프론트엔드 문서 정리만으로 API 명세의 요청·응답 의미를 바꾸지 않는다. 명세 변경은 해당 변경 요청이나 백엔드와 확정한 계약을 근거로 한다.

## 5. 함수와 주석

- 새 함수에는 무엇을 하는지 알 수 있는 한글 JSDoc을 작성한다.
- 입력과 반환의 의미가 불명확하면 `@param`, `@returns`를 추가한다.
- 복잡한 상태나 선택한 구현의 이유는 짧게 설명한다. 자명한 동작을 반복하는 주석은 피한다.

```ts
/** 선택한 프로젝트의 상세 화면으로 이동한다. */
const handleProjectClick = (href: string) => {
  router.push(href);
};
```

## 6. 검증과 결과 기록

- UI 컴포넌트를 새로 만들거나 수정할 때 같은 작업에서 해당 Storybook 스토리를 추가하거나 갱신한다. 기존 스토리가 없으면 실제 컴포넌트 옆에 `*.stories.tsx`를 만들고, 변경의 영향을 받는 기존 스토리도 함께 확인한다. Storybook은 이 파일을 자동으로 찾지만 컴포넌트만으로 스토리를 생성하지는 않는다.
- 스토리에는 변경 범위에 맞는 기본 상태와 주요 변형·상호작용·빈 데이터·오류 상태를 반영한다. 실제 제품 컴포넌트를 재사용하고 필요한 Mock과 작성 방법은 [Storybook 사용 안내](docs/ai/storybook-guide.md#새-스토리-작성-예제)를 따른다. 독립 렌더링이 어려우면 관련 상위 스토리에서 변경을 확인하고, 스토리 반영이나 검증이 불가능한 경우 이유와 남은 작업을 결과에 기록한다.
- 추가·변경한 스토리는 Storybook 화면에서 확인하고, 변경 범위에 맞는 타입·린트와 `test:storybook`을 실행한다. 기존 시각 비교 대상에 영향이 있으면 `test:visual`도 확인하고 기준 이미지 갱신은 [가이드의 절차](docs/ai/storybook-guide.md#시각-기준-비교와-갱신)를 따른다.
- 코드 변경 시 [README의 검증 명령](README.md#검증) 중 변경 범위에 맞는 검증과 작업에서 요구한 검증을 실행하고, 변경한 동작을 확인한다.
- UI 변경은 실제 화면과 관련 반응형 폭, 키보드 조작, 빈 데이터·오류 상태를 확인한다. 검증 범위는 해당 작업 계획에 맞춘다.
- 문서만 변경한 경우에는 파일·링크·명령의 존재, 코드와 설명의 일치, Markdown 구조를 점검한다.
- Mock/fixture 검증과 실제 서버 검증을 구분한다. 실행하지 못한 검증은 이유와 함께 기록한다.
- 결과에는 변경 내용, 검증 결과, 남은 제약과 사용자 판단이 필요한 사항을 적는다.

## 7. 문서 역할과 갱신

| 문서 | 역할 | 갱신할 때 |
|---|---|---|
| [AGENTS.md](AGENTS.md) | 공통 작업 규칙과 구조·연동 원칙 | 저장소 전체 규칙이 바뀔 때 |
| [CLAUDE.md](CLAUDE.md) | Claude의 공통 규칙 읽기 안내 | 연결 방식이나 도구별 안내가 바뀔 때 |
| [README.md](README.md) | 프로젝트 소개, 실행·설정·검증 방법, 문서 진입점 | 실제 실행 방법이나 설정이 바뀔 때 |
| [api.md](api.md) | 백엔드 API 계약 | 확정한 API 계약이 바뀔 때 |
| [docs/ai/README.md](docs/ai/README.md) | 작업별 설계 자료의 위치·상태·기준 선택 기록 | 자료 추가, 기준 확정, 후속 작업 인계 시 |

- 기능별 설계·동작 규칙·검증 기준은 `docs/ai/`에 작성하고 해당 목차에 연결한다.
- 계획, 시안, 구현 결과, 검증 결과를 구분한다. 시안에 있다는 이유로 구현 완료라고 기록하지 않는다.
- 문서가 코드와 다르면 현재 구현 사실과 목표/계약을 구분해 설명한다. API 계약이나 승인된 요구사항을 코드에 맞춰 자동으로 바꾸지 않는다.
- 존재하지 않는 문서를 필수 선행 자료로 안내하지 않는다. 새 도구용 지침이 필요해지면 공통 규칙을 복제하기보다 이 문서로 연결한다.

## 8. Git과 Draft PR 운영 (`Tim3208` 전용)

- **적용 범위와 흐름:** GitHub `Tim3208` 본인 작업에만 적용한다. 다른 팀원은 기존 작업 방식과 자유 형식 PR을 따른다. `Tim3208` 작업은 `main` 직접 push 대신 feature 브랜치에서 `main` 대상 Draft PR을 열고, CI·증빙·독립 Diff 감사를 거친 뒤 사용자가 `Ready for review` 전환 및 병합한다. `main` 직접 push와 병합은 사용자 요청 시에만 수행한다.
- **PR 본문 작성 (Gemini 4 Neon 전담 · 2층 구조):** 본문은 [PR 템플릿](.github/pull_request_template.md)과 `npm run pr:meta` 결과를 바탕으로 현 세션이 Gemini 4 Neon이면 음슴체/명사형 간결체(`~함.`/`~됨.`)로 직접 작성한다. 본문 최상단에는 코드·파일명·전문용어 없는 **`0. 한눈에 보기 (검수자 요약)`**(머지 판단 신호·달라진 점·동의 필요한 선택·아직 못 확인한 것)과 `시각·동작 증빙`을 펼쳐 두고, 개발자·AI 참고용 `1-6절 기술 상세`는 `<details>`로 접는다. Antigravity Neon 사용이 어렵거나 타 앱(Claude Code·Codex 등)에서 작업한 경우 `npm run pr:draft-prompt -- --copy`로 전달 문구를 생성하고 Gemini 앱(Neon) 답변을 `npm run pr:apply-body -- --from-clipboard`로 반영한다.
- **채팅 최종 보고 (비기술 요약 우선):** 작업 완료 후 사용자에게 채팅으로 결과를 보고할 때도 맨 위에 **한눈에 보기(일상어 3-4줄: 달라진 점 / 내가 확인·결정할 사항 / 아직 못 확인한 것)**를 먼저 적고, 수정 파일 링크·검증 명령·감사 상세 등 기술 내역은 그 아래 구분선 이후에 배치한다.
- **차등 증빙과 Public 저장소 보안:** 변경 유형(경량 / 로직·API·설정 / UI)에 맞는 증빙을 첨부하고, UI 스크린샷·영상은 `npm run pr:capture`와 `npm run pr:evidence:upload`로 `pr-evidence` orphan 브랜치에 올린다(종료 PR 14일/최근 30개 상한 자동 정리). 이 저장소는 공개(Public) 저장소이므로 Mock/Storybook 화면을 기본으로 촬영하며 `.env.local` 값, OAuth 토큰, 세션 쿠키, 실제 학생 이메일·개인정보는 본문·증빙에 절대 포함하지 않는다.
- **독립 Diff 감사:** `npm run pr:meta`가 위험 경로 접촉을 표시하면 `npm run pr:audit`으로 별도 읽기 전용 세션 감사를 실행해 PR 코멘트에 남긴다. 상세 절차와 위험 경로 기준은 [Draft PR 작업 안내](docs/ai/draft-pr-workflow.md)와 [PR 증빙 도구 안내](scripts/pr-evidence/README.md)를 따른다.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
