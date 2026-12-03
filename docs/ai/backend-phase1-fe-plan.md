# 백엔드 1차 API 변경에 맞춘 프론트엔드 구현·검증 계획

작성일 2026-11-30 · 조사 기준 `main` / `f338d1a` · 상태 **1-6단계 로컬 구현·Mock·Storybook 검증 완료 (실서버 통합 대기)**

공통 응답 처리부터 시작한다. AI 리뷰 진입 숨김은 독립적으로 적용할 수 있다. 상세·검색은 SSR 쿠키 전달만으로도 개선할 수 있다. 편집기는 전체 저장이 기존 값을 덮어쓰므로, 원본 보존과 임시 파일 URL 차단을 요청 형식 변경과 같은 단위로 배포한다.

## 1. 적용 기준과 명세 차이

이번 요청에 명시된 백엔드 1차 회신을 해당 항목의 구현 기준으로 삼는다. [저장소 규칙](../../AGENTS.md), [루트 OpenAPI](../../api.md)의 경로·참조 스키마, [API 계약 제안](api-contract-proposal.md), [리워크 TODO](backend-rework-todo.md), [팀 요구사항](backend-requirements.md)을 대조했다. 예전 문서의 제안이나 당시 서버 관측을 오늘의 계약으로 확대하지 않는다.

| 대조 지점 | 저장소에 남은 내용 | 이번 적용 |
|---|---|---|
| 인증·오류 | `GET /api/users/me`에 필수 `userId` query 표기. FE는 쿠키로 조회한다. `DELETE /api/users/me`의 204는 이미 명세에 있다. 제안서에는 별도의 만료·재발급 코드가 있다. | `accessToken` 쿠키, 보호 요청의 `401 UNAUTHORIZED`, 오류 본문의 `success: false, code, message`, 명시적 204 처리를 적용한다. 본인 식별 query를 추가하거나 다른 인증 API까지 개편하지 않는다. |
| 저장·발행 | `ProjectUpdateRequest`에 필수 목록이 없고 `ProjectPublishRequest`에 썸네일이 없다. 제안서의 PATCH 예시는 `thumbnailUrl`이다. | 두 요청 모두 `title, description, content, thumbnail, tags` 다섯 키를 보낸다. 읽기 모델의 `thumbnailUrl`과 쓰기 키 `thumbnail`을 구분한다. PATCH의 `ProjectUpdateResponse`와 publish의 `ApiResponseVoid`는 별개의 성공 형식이다. |
| 파일 | OpenAPI의 POST는 multipart `file`만 기술한다. 응답은 `ProjectFileUploadResponse { fileId, fileUrl }`. 제안서에는 과거 10분 관측과 3단계 S3 전환안이 있다. | 기존 multipart 경로에 `purpose` query를 사용한다. 이번 회신의 `fileUrl` 유효시간은 5분이다. 영구 주소 규약은 후속 계약이다. |
| 상세·검색 | 상세 응답에는 `users[], files[]`가 있고 `myRole, status, isPublic`이 없다. 검색 정렬 설명은 `POPULAR`지만 enum은 `VIEW_COUNT`다. 페이지 상한이 표기되지 않았다. | 조회 권한은 서버 응답으로 판정한다. 공개 검색은 `LATEST / VIEW_COUNT`, 제목·설명 검색, 태그 AND, 0 기반 페이지와 크기 1~50을 적용한다. |

[문서 목차](README.md)의 확정 HTML 시각 기준을 따른다. 이 작업은 계약 적용과 그에 따른 표시·조작 변경이다. 새 OpenAPI를 받으면 위 차이부터 재대조한다. 기존 제안서, 과거 검증 기록과 루트 명세는 이 계획으로 일괄 갱신하지 않는다.

## 2. 파일별 Gap

경로는 저장소 루트 기준이다. 같은 행의 파일은 한 사용자 동작에서 함께 확인해야 하는 호출자와 소비자다.

| 파일 | 현재 동작과 구현할 차이 | 단계 |
|---|---|---|
| `src/shared/api/types.ts`, `client.ts` | `ApiResponse`에 `code`가 없다. 실제 fetch는 이미 `credentials: "include"`이고 raw JSON과 wrapper를 정규화한다. 204는 JSON 헤더가 있으면 파싱 오류, 없으면 형식 오류가 된다. | 1 |
| `src/shared/api/mock-auth.ts` | 내장 Mock 응답을 fetch 전 즉시 반환해 `success:false`도 실제 HTTP 예외 경로를 거치지 않는다. 프로젝트 GET·PATCH·publish에 역할 검사가 없고 누락 필드를 기존 값으로 채운다. 파일 POST는 주소만 만들어 반환한다. 미처리 경로는 실제 fetch로 넘어갈 수 있다. | 1, 3~6 |
| `src/entities/project/api/get-project.ts`, `src/app/projects/[projectId]/page.tsx` | 상세는 `no-store`와 HTTP 404 → `notFound()` 처리가 있다. API가 요청별 headers를 받지 않아 SSR에서 OWNER·MEMBER도 쿠키 없이 조회한다. | 3 |
| `src/app/projects/new/page.tsx`, `src/app/projects/[projectId]/edit/page.tsx`, `src/entities/user/api/get-current-user.ts` | 두 라우트는 쿠키를 전달해 본인을 조회하지만 미인증이면 이메일 인증으로, 조회 예외는 모두 로그인으로 보낸다. edit 진입에서 프로젝트 소유자는 확인하지 않는다. | 3 |
| `src/entities/project/api/get-my-projects.ts`, `src/widgets/mypage/ui/mypage-projects-page.tsx` | 목록 정규화는 응답의 `role`을 보존한다. 카드 설정 버튼은 역할 확인 없이 편집으로 이동한다. 목록 조회 방식 변경 없이 버튼의 근거로 받은 역할만 사용 가능하다. | 3 |
| `src/widgets/project/ui/project-detail-page.tsx`, `src/features/project/project-review/ui/project-review-panel.tsx`, `src/entities/project/api/review-project.ts` | 상세의 자료 옆에 리뷰 패널이 항상 마운트된다. 요청은 패널 버튼에서 시작한다. 제품 진입점과 독립적으로 패널 자체를 검증할 수 있다. | 2 |
| `src/entities/project/model/types.ts`, `api/update-project.ts`, `api/publish-project.ts`, `index.ts` (뒤 세 경로는 `src/entities/project/` 아래) | PATCH 타입은 전부 선택이고 publish 타입에는 썸네일이 없다. 두 API는 인자를 그대로 전송한다. PATCH는 `data`를 요구하고 publish는 wrapper를 반환한다. 공통 쓰기 입력만 통일한다. | 4 |
| `src/features/project/project-editor/ui/project-editor-form.tsx` | edit 초기화는 제목·태그를 복원하고 빈 본문을 설명으로 대체한다. 저장 시 설명을 본문에서 매번 180자로 재생성하고, 첫 Markdown 이미지나 업로드 파일에서 썸네일을 뽑아 조건부 전송한다. create 공개 등록은 PATCH 뒤에 설명·썸네일을 뺀 publish를 보낸다. edit 제출은 PATCH로 끝난다. | 4 |
| 같은 폼, `project-editor-error-dialog.tsx` | 제목 255자, 태그 개수·중복은 처리하지만 태그당 길이와 발행 최소 본문 등을 검증하지 않는다. `ensureVerifiedUser`를 저장·업로드에도 적용하고 모든 403에 인증 버튼을 표시한다. | 3, 4 |
| `src/entities/project/api/request-project-file-upload.ts`, 편집 폼, `rich-markdown-editor.tsx` | 업로드에 purpose가 없고 편집 폼은 50 MiB, PDF/Markdown 또는 이미지 MIME·확장자를 폭넓게 허용한다. 업로드 URL을 에디터의 `insertImage`로 넘긴다. 표시 ID는 파일명과 합친 문자열이고 삭제는 로컬 배열에서만 한다. 여러 파일 중 뒤 요청이 실패하면 앞선 성공도 화면에 반영되지 않는다. | 4, 5 |
| `src/entities/project/api/`, `src/widgets/project/ui/project-detail-page.tsx` | 파일 목록 GET·삭제 DELETE 함수가 없다. 상세 자료는 이미 `project.files`를 표시한다. 별도 파일 목록 응답에는 상세 파일과 달리 `contentType, fileSize`도 있다. | 5 |
| `src/entities/project/api/search-projects.ts`, `src/app/projects/page.tsx`, `src/features/project/project-search-filter/lib/search-query.ts` | 반복 `tags`, 정렬 enum, `isLiked ?? false`, `no-store`가 구현돼 있다. 라우트는 페이지를 보정하고 grid 6/list 9를 쓰지만 쿠키를 넘기지 않는다. API 함수 자체는 호출자가 넘긴 page/size를 그대로 전송한다. | 6 |
| `src/widgets/project-collection/ui/project-card.tsx`, `project-list-item.tsx`, `project-collection-page.tsx` | 두 보기는 공통 `ProjectMeta`로 좋아요 수를 표시하지만 개인의 `isLiked`를 표현하지 않는다. 검색 의미는 서버와 Mock에서 맞추고 위젯에서 결과를 재필터링하지 않는다. | 6 |
| 편집기의 `project-editor-form.stories.tsx`, `.story-helpers.ts`, `.story-fixtures.ts` | 발행 성공이 짧은 본문·썸네일 누락·선행 PATCH를 기대한다. helper는 모든 query가 비어 있어야 성공하고 오류 본문에는 code가 없다. 50 MiB·PDF 성공과 업로드 URL의 Markdown 저장 기대값도 바뀐다. | 3~5 |
| 상세의 `project-detail-page.stories.tsx` 및 같은 이름의 helper·fixture, `project-review-panel.stories.tsx`, 모음의 카드·리스트·페이지 스토리 | 상세 통합 스토리는 리뷰 성공·빈 결과·대기·실패·재시도를 직접 실행한다. 패널 단독 스토리가 이미 있다. 검색 props 스토리만으로 SSR 쿠키 전달은 확인할 수 없다. | 2, 6 |

## 3. 실행 순서와 완료 조건

각 단계는 별도 변경으로 검토할 수 있다. 2는 즉시 착수 가능하고 3·6은 1 이후 서로 독립적으로 진행한다. 4는 1·3의 오류와 접근 분기를 사용하고, 5는 3·4의 역할 확인과 파일 URL 저장 경계를 사용한다. 각 단계 안에서 관련 Mock·스토리와 제품 변경을 함께 반영한다.

### 1단계 · 공통 쿠키 요청, 오류 코드, 빈 성공 응답

- 실패 wrapper의 문자열 `code`를 타입과 `ApiError`에서 읽을 수 있도록 한다. 기존 `status`, `message`, `response` 소비자를 유지한다. 알 수 없는 코드나 JSON이 아닌 서버 오류는 HTTP 상태와 일반 안내로 처리한다. 프로젝트별 문구는 편집 feature에 둔다.
- 실제 응답이 204면 본문을 읽기 전에 기존 호출 규약에 맞는 빈 성공(`success: true`, data 없음)을 반환한다. 이 예외를 빈 200·HTML 성공 응답까지 넓히지 않는다. 기존 raw JSON, 정상 wrapper, 데이터 없는 JSON 성공 wrapper, HTTP 오류와 `success:false` 경로를 각각 회귀 확인한다.
- 내장 Mock의 이번 범위 실패에도 실제와 같은 status·code의 `ApiError`가 전달되게 한다. 다른 도메인의 기존 Mock 소비 방식까지 일괄 바꾸지 않는다. 204 파싱은 내장 Mock 조기 반환으로 건너뛰므로 MSW 또는 대체 fetch의 실제 `Response(null, {status: 204})`로 검사한다.
- 완료 기준은 401에서 로그인 필요를 표시하고, JSON 헤더 유무와 무관하게 204가 성공하며, 기존 PATCH의 필수 응답 데이터 누락과 빈 200은 오류로 남는 것이다. 탈퇴 기능 자체를 호출할 필요는 없다.

### 2단계 · 상세에서 AI 리뷰 진입 숨김

- 상세 위젯에서 패널 마운트를 빼고 자료 영역의 태블릿 2열·데스크톱 사이드바에서 빈 칸과 초점 순서를 확인한다. 패널·API·public export·패널 단독 스토리는 유지한다.
- 상세 `Normal` 및 리뷰 통합 사례를 변경한다. 상세에서 리뷰 버튼·탭 정지점이 없고 `POST .../review`가 0회임을 검증한다. 기존 리뷰 결과·대기·재시도는 단독 스토리에서 계속 확인한다. 실패 이미지 등 상세에 여전히 필요한 fixture와 handler는 보존한다.
- 완료 기준은 자료 링크·키보드 탐색·빈 자료 화면이 동작하고, 375/768/1440px에서 상세와 패널 단독 스토리가 각각 의도대로 보이는 것이다.

> **2026-12-04 후속 변경 (PR #42 · `D-01` FE 재노출 승인):** [API 계약 제안서](api-contract-proposal.md#6-팀-결정이-필요한-정책) `D-01` 결정 갱신에 따라 상세 위젯 우측에 `ProjectReviewPanel`과 태블릿 2열 배치를 다시 연결했다. 상세 진입 시 자동 리뷰 요청 0회 원칙은 유지하며, 상세 통합 리뷰 스토리(`ReviewSuccess`·`ReviewEmpty`·`ReviewPending`·`ReviewFailure`·`ReviewRetry`)와 요청 취소·접근성·401 로그인 안내 보강을 반영했다(상세 내역은 9절 참조).

### 3단계 · SSR 조회와 OWNER 쓰기 경로

| 동작 | 비로그인 | 로그인한 타인 | MEMBER | OWNER |
|---|---|---|---|---|
| 발행 + 공개 상세 및 파일 목록 | 조회 | 조회 | 조회 | 조회 |
| DRAFT 또는 비공개 상세 및 파일 목록 | 404 | 404 | 조회 | 조회 |
| PATCH·publish·파일 POST/DELETE | 401 | 403 | 403 | 가능. publish는 대학 인증과 발행 입력 검증도 필요 |

- SSR 상세 라우트에서 요청에 들어온 `accessToken` 쿠키가 있을 때만 설정된 백엔드로 전달한다. `getProject`에는 `getMyProjects`처럼 선택적 headers를 받아 브라우저 호출도 유지한다. 비로그인 공개 접근에는 선행 로그인 조회가 필요 없다. 비공개·DRAFT의 `404 PROJECT_NOT_FOUND`는 없는 ID와 같은 화면으로 보내며 원인을 노출하지 않는다.
- new/edit 라우트에서 로그인과 대학 인증을 분리한다. 로그인한 사용자는 미인증이어도 초안을 생성하고 OWNER로 저장·파일 작업을 할 수 있다. 인증 안내는 발행 동작에 둔다. 기존 `getCurrentUser` 실패를 401과 일시 오류로 구별하고, `next` 복귀 경로와 입력 중인 초안 ID를 보존한다.
- 목록에서는 실제 `role === "OWNER"`에서만 설정 버튼을 노출한다. 직접 edit 주소도 읽을 수 있다는 이유로 쓰기를 허용하지 않는다. 편집 진입의 본인 조회 결과 `id`와 상세의 `users[].userId/role`이 일치하는 OWNER인지 확인하고, 확인할 수 없으면 변경 컨트롤을 열지 않는다. 동일 상세를 SSR에서 이미 얻었다면 widget → feature 초기값으로 넘겨 중복 조회를 피한다. 서버의 각 쓰기 응답이 최종 권한 판정이다.
- 완료 기준은 미인증 OWNER의 초안 작업, MEMBER의 읽기, 타인의 404, 쓰기 직전에 권한이 바뀐 경우의 403이 구분되는 것이다. 내 목록의 페이징·필터와 상세 필드 추가 없이 검증한다.

### 4단계 · 다섯 필드 전체 저장과 발행

| 항목 | 요청 생성 및 검증 기준 |
|---|---|
| `title` | trim 후 필수, 최대 255자. 저장·발행 공통으로 빈 값 거절 |
| `description` | 최대 1,000자. 새 글에서 현재의 자동 요약을 사용해도 된다. 기존 글의 독립 설명·빈 설명은 원본을 초기값으로 보존한다. |
| `content` | 저장·발행 모두 전송할 Markdown 원문 최대 50,000자. 발행만 공백 문자(개행·탭 포함) 제거 후 최소 30자. 검사 때문에 전송할 원문을 잘라내거나 공백을 없애지 않는다. |
| `thumbnail` | 최대 500자. 발행 본문 자체에 비어 있지 않은 저장 가능 값이 있어야 한다. 빈 초안 값과 기존 파일 값의 처리 기준은 아래 표를 따른다. |
| `tags` | 키 필수, 태그 없음은 `[]`. 정리 후 각 1~10자, 최대 10개. FE는 중복 추가를 예방하고 서버의 중복 제거도 허용한다. 조용히 자르거나 기존의 잘못된 값을 삭제하지 않는다. |

- 프로젝트 entity에 공통 쓰기 타입과 제약을 두고, 폼의 현재 상태에서 두 API가 같은 직렬화 경로로 다섯 키를 생성하게 한다. 입력 검사는 요청 직전에도 실행한다. `undefined`는 JSON에서 키가 사라지므로 빈 값 정책을 대신할 수 없다. 생성 API의 `{title, description}`는 별도다.
- 초안 생성 후 임시저장은 해당 ID로 PATCH, 새 글 공개 등록은 같은 ID로 전체 publish 한 번을 보낸다. publish가 전체 저장이므로 선행 PATCH를 제거한다. 기존 edit의 저장은 PATCH다. edit 화면이라는 이유로 재발행하거나 초안으로 간주하지 않는다. ‘비공개 저장’이 기존 발행 글의 공개 상태를 바꾼다고 표시하지 않는다.
- 검증 실패 시 입력·ID를 보존하고 이중 제출을 막는다. 생성은 성공하고 후속 요청만 실패하면 같은 ID로 명시적 재시도한다. 발행 성공 여부를 모르는 네트워크 실패에서는 자동 재전송하지 않는다. 인증 이동 전에 저장 가능한 초안은 같은 ID로 이어질 수 있도록 한다. 상세에 상태가 없는 기존 초안의 자동 발행 복원은 보류한다.

| 파일·원본 값 상황 | 이번 구현에서 허용할 저장 |
|---|---|
| 새 글 또는 다시 연 글에 출처가 확인된 영구 썸네일·본문 이미지가 있음 | 이미 저장용으로 확인된 값을 원문 그대로 보낸다. 첫 이미지를 일률적으로 뽑아 기존 대표 이미지를 덮어쓰지 않는다. 빈 본문을 기존 설명으로 채우지 않는다. |
| 썸네일이 없는 새 초안 | 다섯 키를 포함한다. 회신은 PATCH의 무썸네일 표현(`""` 또는 `null`)까지 명시하지 않았다. 기존 스키마가 문자열이므로 테스트 초안에서 먼저 `thumbnail: ""`의 수용 및 다시 조회한 빈 상태를 확인한다. 실패하면 이 경우만 계약 확인 대기로 남기고 키 생략·임의 이미지로 우회하지 않는다. |
| 방금 업로드한 5분 URL / 상세에 표시용 URL만 있고 원래 저장값을 복원할 수 없는 경우 | `fileId`와 미리보기 상태를 별도 보관한다. 임시 URL을 편집 원문에 삽입하거나 썸네일 후보로 고르지 않는다. 본문·썸네일 원본을 보존할 수 없는 기존 글은 전체 저장 전 안내하고 멈춘다. 서명 query 제거, ID 기반 주소 추정, 공백 덮어쓰기, 500자 절단은 모두 데이터 손실을 일으킬 수 있다. |
| 발행할 저장용 썸네일이 없음 | 서버 요청 전에 어떤 값이 필요한지 표시하고 입력과 초안을 유지한다. 새 업로드만 가능한 사용자에게 영구 이미지 발행이 가능하다고 안내하지 않는다. 안전한 기존 저장값이 있는 사례로 발행을 검증한다. |

완료 기준은 태그가 없는 두 요청 모두에서 실제 전송 JSON에 `tags: []`와 나머지 네 키가 있고, 제목만 수정한 기존 글의 설명·본문·썸네일·태그가 보존되는 것이다. 태그 생략은 서버에서 400, `[]`는 수용, 발행 시 썸네일 누락은 이전 PATCH에 값이 있어도 오류여야 한다.

### 5단계 · 목적별 multipart 업로드, 파일 목록과 삭제

- entity의 업로드 함수에 `CONTENT_IMAGE | THUMBNAIL | REVIEW_SOURCE`를 지원한다. 기본은 `CONTENT_IMAGE`. 의도가 정해진 UI는 `?purpose=...`를 명시하고 body는 FormData의 `file` 하나로 유지한다. 썸네일을 업로드하는 동작에만 `THUMBNAIL`을 사용한다. 일반 PDF/MD 첨부를 리뷰 소스로 자동 변환하지 않는다. 리뷰 소스 전용 입력·개수 정책은 이번에 열지 않는다.
- 이미지 input의 accept, 드롭·선택의 공통 사전검사, 크기 안내를 PNG/JPG/JPEG·최대 100MB로 맞춘다. 확장자와 제공된 MIME이 충돌하면 전송 전에 알리고 최종 판정은 서버가 한다. 100MB의 바이트 환산은 기존 제안의 104,857,600을 시험 경계로 삼고 실서버 설정과 일치하는지 기록한다. 서버의 실제 MIME·용량 오류를 UI에 연결한다.
- `GET /api/projects/{projectId}/files`로 편집 재진입 시 파일 목록을 복원하고, 응답의 숫자 `fileId`를 그대로 보관한다. 상세는 자체 `files[]`로 충분하면 같은 목록을 한 번 더 요청할 필요가 없다. OWNER가 삭제하면 `DELETE /api/projects/files/{fileId}` 성공 후 목록을 갱신하고 실패하면 항목을 유지한다. 이미 참조된 기존 파일의 본문·썸네일 정리는 영구 참조 계약과 연결되므로 자동 치환하지 않는다.
- 여러 파일은 같은 draft ID로 올리고 개별 성공을 즉시 목록에 반영한다. 중간 실패·재진입·같은 파일명·삭제 중 중복 클릭을 검사한다. 내장 Mock에도 프로젝트별 파일 목록/업로드/삭제와 부재·권한 오류를 구현해 Mock 미처리가 네트워크로 새지 않게 한다.
- 완료 기준은 요청의 query·multipart 필드·ID·상태가 일치하고, 삭제 실패 후 재시도할 수 있으며, 새 파일 URL이 PATCH/publish의 어느 필드에도 유입되지 않는 것이다. 업로드·목록 검증과 만료 후 영구 표시 검증은 구분한다.

### 6단계 · 공개 검색과 로그인별 좋아요 표시

- 공개 검색 SSR에 3단계와 같은 요청별 쿠키 전달을 적용하고 비로그인 조회 및 `no-store`를 유지한다. 반복 `tags`, 제목·설명의 대소문자 무시 검색, 두 정렬 enum을 사용한다. 최신순의 기준 날짜를 FE가 새로 정의하지 않는다.
- 라우트의 잘못된 페이지 보정과 grid 6/list 9는 유지한다. entity 경계에서도 page는 0 이상의 안전한 정수, size는 1~50 정수인지 검사해 잘못된 요청을 보내지 않는다. Mock/API 직접 호출에서는 범위 밖 요청이 빈 결과나 정상 페이지가 아닌 `400 INVALID_PAGE_REQUEST`인지 검사한다.
- 현재 Mock은 제목·설명 외에 본문·태그도 keyword에 포함하고 `isLiked`를 ID 홀짝으로 정한다. 제목·설명만 검색하고 기존 태그 `every`(AND)를 보존하며, 로그인별 고정 데이터로 좋아요 차이를 재현한다. 공용 `ProjectMeta`에서 색 외에도 접근 가능한 텍스트로 좋아요 상태를 구분한다. 좋아요 변경 API를 연결하지 않는다.
- 완료 기준은 두 태그 중 하나만 가진 결과의 제외, 대소문자가 다른 설명 검색의 적중, 본문에만 있는 검색어의 제외, 같은 카드의 사용자별 표시, 보기·정렬 전환과 빈 결과·서버 오류의 구분이다.

## 4. 사용자에게 보여 줄 오류

| HTTP / code | 처리 위치와 사용자 동작 |
|---|---|
| 401 `UNAUTHORIZED` | 보호 동작에서 로그인 안내와 복귀 경로. 자동 refresh·쓰기 재시도 없음 |
| 403 `PROJECT_FORBIDDEN` | OWNER 전용 작업이라는 안내. 인증 링크를 표시하지 않고 입력·파일 목록 보존 |
| 403 `PROJECT_PUBLISH_FORBIDDEN` | 발행에서만 학교 이메일 인증으로 안내. 같은 초안 ID 유지 |
| 404 `PROJECT_NOT_FOUND`, `NOT_FOUND` | 상세는 기존 404. 편집·파일 요청은 대상을 찾을 수 없다는 문구와 복귀/재조회 제공. 비공개 여부를 추론하지 않음 |
| 400 `PROJECT_TITLE_REQUIRED`, `PROJECT_THUMBNAIL_REQUIRED`, `PROJECT_CONTENT_TOO_SHORT`, `PROJECT_CONTENT_TOO_LONG` | 해당 입력에 제한과 수정 위치 표시. 입력 보존 |
| 400 `INVALID_REQUEST`, `INVALID_PAGE_REQUEST` | 일반 입력은 서버 message와 재입력 안내, 검색은 URL/페이지 복구 안내. 구체적인 필드 정보가 없으면 임의 필드를 지목하지 않음 |
| 400 `INVALID_FILE_TYPE`, `FILE_SIZE_EXCEEDED`, `PROJECT_REVIEW_FILE_LIMIT_EXCEEDED` | 파일 형식·용량·리뷰 파일 수 초과를 구분. 마지막 코드를 인식해도 리뷰 업로더나 임의 최대 개수를 추가하지 않음 |
| 알 수 없는 코드·5xx·네트워크 실패 | 원인에 맞는 일반 오류 및 명시적 재시도. 인증 문제로 단정하거나 성공 화면으로 이동하지 않음 |

## 5. 후속 세션의 검증과 인수 기준

변경마다 [Storybook 작성·검증 가이드](storybook-guide.md)를 적용한다. 외부 slice에서 쓰는 도메인 함수·타입은 `src/entities/project/index.ts`로 공개하고 소비자는 `@/entities/project`를 사용한다. `shared/api`는 전송·공통 오류를, entity는 계약과 검증 규칙을, feature는 편집 행동·오류 안내를, widget은 화면 조합을, app은 라우트 조회·연결을 맡는다. 새 함수에는 한글 JSDoc을 작성한다.

### 로컬 계약, Mock, Storybook

| 검증 단위 | 수행할 사례와 합격 조건 |
|---|---|
| 공통 클라이언트 | 204(헤더 없음/JSON 헤더), 200 정상 wrapper·raw JSON·빈 body·잘못된 JSON, 4xx의 code/message, 5xx 비JSON. HTTP 경로와 내장 Mock에서 같은 보호 오류 분기가 실행된다. |
| 편집 폼·오류 대화상자 | draft/publish를 각각 눌러 실제 method·path·query·다섯 키·호출 횟수 비교. 제목 255/256, 설명 1,000/1,001, 썸네일 500/501, 본문 공백 제외 29/30 및 원문 50,000/50,001, 태그 0/10/11개·각 10/11자·공백·중복을 검사. 기존 데이터 보존, 미인증 OWNER 저장, 401·서로 다른 403·404·재시도 검증. |
| 파일 | 스토리의 공통 “query 없음” assertion을 엔드포인트별 기대값으로 바꾼다. 이미지 확장자·MIME 불일치, 정확한 상한과 +1 byte, 부분 업로드, 삭제 실패/재시도, 같은 이름 다른 ID를 확인한다. `fileUrl` fixture는 미리보기 전용으로 두고 영구 저장값 fixture를 별도로 둔다. 큰 경계값은 작은 fixture와 크기 속성으로 사전검사를 시험하고, 실전송 여부는 별도로 기록한다. |
| 권한·리뷰·검색 화면 | 마이페이지 OWNER/MEMBER/역할 누락, 상세 자료 있음/없음·404·리뷰 진입 부재, 패널 단독 상태, 검색 카드·리스트의 `isLiked` true/false와 빈 목록·오류. 변경한 UI 옆 스토리와 영향받은 상위 스토리를 같이 수정한다. |
| 실제 화면 | `npm run storybook`의 Canvas와 앱 Mock 화면에서 375/768/1440px, Tab·Enter·Escape, 대화상자 닫은 뒤 초점 복귀, 긴 오류 문구를 확인한다. 내장 Mock은 앱 동작, MSW는 브라우저 요청 검증, SSR은 실행 중인 앱과 백엔드 사이의 요청 검증에 쓴다. |

[README의 검증 명령](../../README.md#검증)을 사용한다. 기준 런타임은 Node 24.22.1 / npm 10.9.9이며 의존성이 없으면 `npm ci`를 먼저 실행한다.

```sh
npx tsc --noEmit --incremental false
npm run lint
npm run test:contract
npm run test:storybook
npm run test:visual
npm run build-storybook
npm run build
```

상세 Normal과 프로젝트 모음 카드·페이지는 [시각 비교 목록](../../tests/visual/manifest.json)에 있다. 상세의 리뷰 영역 제거로 생긴 diff를 직접 검토하고 승인된 차이만 가이드의 기준 이미지 갱신 절차로 처리한다. 독립 리뷰 패널의 Failure 기준과 기존 접근성 todo를 그대로 비교한다. 과거 테스트 통과 수를 이번 결과로 전재하지 않는다.

### 실서버 통합

`NEXT_PUBLIC_USE_MOCK_API=false`와 테스트 백엔드를 지정한 앱을 사용한다. 비로그인 브라우저, 로그인한 타인, MEMBER, 인증·미인증 OWNER와 공개 발행/비공개 발행/DRAFT 테스트 프로젝트를 준비한다. 실제 운영 계정 탈퇴는 이 계획의 204 검증에 필요하지 않다.

| 순서 | 실측과 증거 |
|---|---|
| 1. 접근·SSR | 3단계 권한표를 상세와 파일 목록에 각각 적용한다. 주소 직접 진입과 새로고침에서 결과를 비교한다. 브라우저 `/api` rewrite, SSR의 요청별 쿠키 전달, 로그인 전후 공개 검색 `isLiked`를 분리해 확인한다. 프리뷰 CORS 허용은 이번 BE 회신에서 실측 완료다. FE 검증은 실제 프리뷰 주소의 쿠키·rewrite 흐름을 확인한다. |
| 2. 저장·발행 | 폐기 가능한 테스트 초안에서 PATCH와 publish 본문을 각각 기록한다. `tags` 누락 400 / `[]` 성공, 기존 값 보존, 무썸네일 PATCH의 빈 값 수용, 썸네일 없는 publish 거절, 공백 포함 길이 경계, 미인증 OWNER의 발행 403, MEMBER 쓰기 403을 확인한다. 발행 성공은 `THUMBNAIL` 업로드 응답의 `fileUrl`을 자동 반영한 뒤 수행하고, 이어서 `GET` 응답에서 30분 갱신된 썸네일 주소로 이미지가 정상 표시되는지 확인한다. |
| 3. 파일 | 테스트 이미지로 purpose별 multipart 전송·목록 복원·소유자 삭제를 확인한다. 확장자만 바꾼 일반 텍스트와 크기 상한 초과는 서버가 반환한 status/code를 기록한다. 백엔드 직접 요청과 프리뷰 경유 응답을 구분해 중계 계층의 크기 제한을 서버 오류로 오인하지 않는다. MEMBER 삭제는 거절되고 파일이 남아야 한다. |
| 4. 공개 검색 | 제목만·설명만 일치, 두 태그 모두/하나만 일치, 두 정렬, page 0/-1, size 1/50/0/51을 준비한다. UI가 차단하는 음수·초과값은 테스트 환경 API에 직접 보내 400 코드를 확인한다. 같은 결과의 좋아요 true/false가 계정 전환 뒤 섞이지 않는지 본다. |

각 실행의 커밋·환경·계정 역할·경로·기대/실제 status/code·결과(통과/실패/미실행)와 남은 사유를 기록한다. 쿠키 값, 토큰, 서명 URL 원문은 기록하지 않는다. 후속 세션은 완료한 단계만 [리워크 TODO](backend-rework-todo.md)의 해당 항목(C-03·B-03, ACCESS-01·B-06, PROJ-01~03·B-07, LIST-01, V-01~05 등)에 연결한다.

## 6. 보류 목록과 재개 조건

| 보류 항목 | 재개에 필요한 근거 |
|---|---|
| 썸네일·Markdown 영구 참조, 5분 URL 갱신, S3 직접 업로드 | 저장용 값과 표시용 URL의 구분, 기존 데이터 처리, 발급·완료·열람 계약. 그전까지 업로드 성공과 새 이미지의 영구 발행 성공을 별도로 기록 |
| 상세 `status / isPublic / myRole`, 기존 DRAFT 이어쓰기 후 발행 | 서버의 권한·상태 필드와 응답 예시. 검색 노출, URL query, 편집 모드만으로 상태를 판정하지 않음 |
| 내 프로젝트 페이징·필터, 팀원 초대·공개 전환·프로젝트 삭제 | 각 API의 요청·응답과 권한 회신. 이번 범위의 파일 삭제와 분리 |
| 포트폴리오 일괄 저장, 프로필 일괄 저장·닉네임 중복 구분, 대학 이메일 인증 만료 시각 | 각각의 응답·오류·시각 계약 |
| 회원 탈퇴 후 서버 쿠키·refresh 폐기, 30일 복구, 토큰 자동 재발급, 429 제한 | 세션 수명·복구·재시도 정책 회신. 공통 204 및 401 처리만 독립 적용 |

이 문서의 초기 작성 범위는 계획 작성과 저장소 대조였으며, 아래에 2026-11-30 개발 세션의 로컬 구현·Mock·Storybook 검증 결과를 구분해 기록한다.

## 7. 2026-11-30 로컬 구현 및 검증 기록

### 반영한 구현 범위 (1-6단계)

- **1단계 (`C-03`, `B-03`):** `ApiResponse.code` 및 `ApiError.code` 추가, `204` 빈 성공 응답 선처리(빈 200·HTML·파싱 실패는 형식 오류로 유지), SSR `accessToken` 쿠키 추출 헬퍼(`extractAccessTokenCookiePair`, `getServerAccessTokenHeaders`), 내장 Mock의 세션 해석과 도메인 처리기 위임 구조 정리(프로젝트 전용 Mock 정책은 `entities/project`에서 `registerMockProjectService`로 등록하고 `shared/api`는 세션 해석·요청 전달 담당), 로그인마다 고유 세션 토큰(`mock-sess-...`) 발급·독립 폐기, 무쿠키/폐기 세션의 대학 이메일 인증 `401 UNAUTHORIZED` 차단·본인 계정만 인증 반영, 무쿠키/폐기 세션의 포트폴리오 생성 실패 wrapper 거절 및 공개 포트폴리오 상세에서 비공개 DRAFT 프로젝트 요약 제외, 프로세스 공유 저장소·Server Action 단일 경로 연동을 통한 SSR-브라우저 Mock 파일·초안 상태 일치.
- **2단계 (`D-01` 임시 조치):** `ProjectDetailPage`와 `ProjectDetailSkeleton`에서 AI 코드 리뷰 패널 마운트 및 태블릿 2열 빈 칸 제거. `ProjectReviewPanel` 컴포넌트·API·내장 Mock 기존 응답·단독 스토리는 보존하고 `/user-flows`의 상세 리뷰 진입 상태를 임시 숨김 기준으로 갱신. (후속 2026-12-04 PR #42에서 `D-01` FE 재노출 승인으로 상세 재연결 — 9절 참조)
- **3단계 (`ACCESS-01`, `B-06`):** 상세 SSR의 조건부 `accessToken` 전달(`getProject` 선택적 `headers`), `new`/`edit` 진입에서 로그인(`401`)과 일시 오류 분리 및 대학 인증 강제 리다이렉트 해제(`requiresSchoolVerification`을 포트폴리오 생성 경로로 한정), 마이페이지 카드 `role === "OWNER"`에서만 설정 버튼 노출, 프로젝트 entity의 `isProjectOwner`(`users` 배열 누락 방어 포함) 공통 규칙으로 라우트·폼 OWNER 일치 확인 및 SSR 초기 데이터 전달(추가 `/api/*` 호출 `0`회 단언).
- **4단계 (`PROJ-01`, `PROJ-02`):** `ProjectWritePayload`(`title, description, content, thumbnail, tags`) 공통 직렬화·검증(`write-contract.ts`)을 프로젝트 entity에 단일 기준으로 두고 프로젝트 전용 Mock 처리기와 공유, 제목 입력란 원시 잘림 해제 및 trim 후 1-255자 기준 검증, 신규/수정 대표 이미지 주소 형식(`http(s)://호스트...` 또는 `/내부경로`) 검증과 기존 저장값 무변형 보존 분리, 서식 및 원문 `<textarea>` 편집(`caretAfter` 문자 오프셋 기반 반복 줄 혼합 개행 복원 포함) 모두에서 두 칸 줄바꿈·들여쓰기·연속 개행·`CRLF`/`LF` 혼합 줄바꿈 보존, 선행 PATCH 없는 단일 `publish`, 직접 선언 의존성(`react-markdown` + `remark-gfm`) 동기 파서 기반 다섯 필드 전체 임시 URL 차단(파서가 해석한 단일 URL은 엔티티 재해석·구두점 제거·세미콜론 분할 없이 원본 그대로 등록 임시 URL 일치 및 표준 `searchParams` 키 조합을 먼저 판정하고, 평문 토큰은 원문 -> 바깥 감싸기 정리 -> 연접 URL 분리 순 OR 판정으로 `filter=current;expires=3600`·`&amp;amp;expires=`·`/preview/1234` 오탐 방지 및 `;https://` 포함 쿼리 서명·느낌표 끝 등록 임시 URL 누락 차단), 발행 `403 PROJECT_PUBLISH_FORBIDDEN`에만 한정한 학교 이메일 인증 연결 및 초안 저장 후 동일 ID `edit` 복귀.
- **5단계 (`PROJ-03`, `B-07`):** `next.config.ts`에 `experimental.proxyClientMaxBodySize: "110mb"`를 설정해 외부 `/api/*` rewrite 중계에서 100MB multipart 파일 절단 방지, `requestProjectFileUpload`의 `?purpose=CONTENT_IMAGE | THUMBNAIL | REVIEW_SOURCE` 지원, PNG/JPG/JPEG·100MB(`104,857,600` bytes) 및 확장자-MIME 일치 사전검사, 초안 생성 Promise 공유·드롭/업로드 동기 잠금으로 연속 드롭 시 중복 초안 생성 방지, 상세 첨부 `files[].fileUrl` 전수 추적 및 파일 목록 `loading`/`error` 중 입력을 유지한 채 전체 저장·발행 보류, `getProjectFiles`의 로딩·오류(`401 UNAUTHORIZED` 로그인 복귀, `403 PROJECT_FORBIDDEN` OWNER 전용 안내, `404 PROJECT_NOT_FOUND` 대상 부재 안내 포함)·빈 상태 분리와 에셋 패널 상시 `파일 목록 새로고침` 버튼 제공, `deleteProjectFile` 서버 삭제와 응답 대기 중 중복 클릭 방지·타 탭 선삭제 `404` 시 입력 유지 목록 재조회 복구·실패 후 재시도.
- **6단계 (`LIST-01` 일부):** 공개 검색 SSR의 조건부 `accessToken` 전달, `searchProjects` 및 내장 Mock의 `0 <= page <= 2,147,483,647`(`int32` 상한) 및 `size 1-50` 외 요청 `400 INVALID_PAGE_REQUEST` 처리, 검색 라우트의 명시적 `errorKind`(`page-range` | `general`) 전달로 일반 장애와 페이지 범위 복구 분리, 내장 Mock 키워드(제목·설명 개별 대소문자 무시 일치, 필드 경계 결합·본문·태그 제외)·태그 AND·계정별 고정 `isLiked` 정합화, `ProjectMeta`의 색상·채움 외 접근 가능 텍스트(`aria-label` 및 `sr-only`) 구분.

### 실행한 검증 결과 (로컬 / Mock / Storybook)

실행 환경: Windows (`win32/x64`), 호스트 런타임 Node `v25.9.0` / npm `9.9.4` (저장소 기준 런타임 `.nvmrc` Node `24.22.1` / npm `10.9.9`와의 버전 차이를 기록함), Playwright Chromium `v1248` (`156.0.8078.4`).

| 검증 항목 | 명령 / 방법 | 결과 |
|---|---|---|
| 계약·경계 단위 테스트 | `npm run test:contract` | **통과 (5/5)** — slice 공개 API(`index.ts`) 경유 import, 204(헤더 유무), 비정상 200 거부, 4xx `code`/알 수 없는 `403`/삭제 `404` 목록 재조회 매핑, 비JSON 5xx, 쿠키 추출·`isProjectOwner` 배열 누락 방어, 5필드 전체 경계값(선행 공백 붙여넣기 255자 보존·불완전 `https://` 썸네일 차단 포함)·반복 줄 혼합 개행(`A\r\nA\nB`) 위치별 복원·기존 태그/썸네일 무변형 보존과 위반 안내·전 필드 임시 URL(평문/링크/참조형/단일 엔티티/괄호 포함 `inline(filename)`/중첩 및 `;https://` 쿼리 서명 조합/느낌표 끝 등록 임시 URL/연접 URL 차단, `filter=current;expires=3600`·`&amp;amp;expires=`·`\&amp;expires=`·`/preview/1234`·단독 `signature`·`expires` 통과), 100MB/+1B·MIME 불일치, `next.config.ts` `110mb` 중계 한도 및 `getCloneableBody` 11MiB 무절단 통과, 내장 Mock 무쿠키 비로그인·무쿠키 이메일 인증 `401` 차단·인증 완료 후에도 무쿠키/폐기 세션 포트폴리오 생성 거절 및 공개 포트폴리오 비공개 프로젝트 제외·내장 Mock 리뷰 기존 응답 유지·브라우저 쿠키 저장소 두 개를 모사한 세션 격리 검증(고유 토큰 발급·독립 폐기)·계정별 인증 격리·파일 `GET/POST/DELETE`(권한·404)·검색 제목/설명 경계 분리 및 `page=2147483648` `400`·좋아요 분리 |
| 기존 분석 단위 테스트 | `npm run test:analytics` | **통과 (11/11)** |
| 타입 검사 | `npx tsc --noEmit --incremental false` | **통과 (exit 0)** |
| ESLint | `npm run lint` | **통과 (exit 0, 0 errors / 0 warnings)** |
| Storybook 기능·a11y | `npm run test:storybook` | **통과 (31개 파일 · 345/345 스토리)** — 상세 자료 링크 이후 초점 이탈·임의 프로젝트 ID 리뷰 POST 0회 및 스켈레톤 단일 자료 배치, SSR 초기값 추가 `/api/*` 요청 0회 계수 및 파일 조회 실패(`401`/`403`/`404`/일시 오류)별 전용 안내·로그인 복귀·재시도, 파일 목록 미확인 중 입력 유지·전체 PATCH 보류(0회) 후 재조회 복구, 서버 두 번째 업로드 실패 부분 유지·DELETE 응답 대기 중 중복 클릭 1회 전송·삭제 `404` 후 입력 유지 목록 재조회 복구, 연속 드롭 단일 초안 ID 유지, 서식 및 원문 `<textarea>` 편집(반복 줄 혼합 개행 삭제 포함) 모두에서 공백·줄바꿈·연속 개행·혼합 `CRLF`/`LF` 보존 확인, 선행 공백 255자 제목 보존 및 불완전 대표 이미지 URL 차단, 기존 특수 태그 무변형 보존·공백 위반 안내, 알 수 없는 `403` 비인증 안내, 검색 일반 장애와 페이지 범위 복구 분리 포함 |
| 시각 회귀 비교 | `npm run test:visual` | 초기 11/12 통과, `ProjectDetailPage/Normal`의 리뷰 영역 제거 diff 직접 확인 후 해당 1건만 `test:visual:update`로 갱신 → 재실행 **12/12 통과** |
| 정적 Storybook 빌드 | `npm run build-storybook` | **통과 (`build/storybook`)** |
| 프로덕션 앱 빌드 | `npm run build` | **통과 (Next.js 16.4.3 Turbopack, `proxyClientMaxBodySize: "110mb"`, exit 0)** — 첫 실행 시 Next.js 보안 업그레이드 권고 알림 1회 출력 후 재실행 통과 |
| 실제 브라우저 반응형·Mock 재진입·외부 rewrite 대용량 전송 | 정적 Storybook + Mock 개발 서버 + 로컬 수신 백엔드 연결 외부 `/api/*` rewrite 서버 (Playwright Chromium) | **통과** — 상세·리뷰 패널 375/768/1440px 가로 넘침 0 및 768px 자료 전체 폭 확인, 긴 오류 문구 모달 Tab·Escape·초점 복귀, **무쿠키 일반 비로그인 브라우저**에서 공개 검색 좋아요 미표시·비공개 초안 404·`/projects/new` 로그인 이동·`page=2147483648` 복구 안내 확인, **로그인 쿠키 브라우저**에서 새 초안 파일 업로드·임시 저장 후 SSR `/projects/{id}/edit` 직접 재진입 및 새로고침에서 업로드 파일 복원 확인, **외부 `/api/*` rewrite 경유 실제 브라우저 multipart POST**에서 11MiB(`11,534,336`B)와 100MiB(`104,857,600`B) 이미지 본문 전체 및 종료 boundary 무절단 도달 확인 |

### 미실행 항목과 사유 (실서버 통합 분리)

- **5절 ‘실서버 통합’(1-4번 순서, `V-05`):** 미실행. 실제 테스트 백엔드(`NEXT_PUBLIC_USE_MOCK_API=false`)와 역할별 계정(비로그인, 타인, MEMBER, 미인증·인증 OWNER) 및 폐기 가능 테스트 프로젝트 준비가 필요하므로 로컬 Mock·Storybook 통과를 실서버 통과로 대체하지 않고 별도 통합 단계로 남긴다.
- **6절 보류 목록:** CDN 도입·S3 직접 업로드, 상세 `status / isPublic / myRole` 기반 기존 DRAFT 발행 복원, 내 프로젝트 페이징·팀원/공개 전환/프로젝트 삭제 등은 후속 백엔드 계약 확정 전까지 보류 상태를 유지한다.

## 8. 2026-11-30 백엔드 2·3차 회신 반영 (대표 이미지 4,096자 + 본문 Markdown 프리사인드 이미지 자동 삽입)

- **확정된 백엔드 계약 (2차·3차 회신):**
  - DB 내부에서는 S3 객체 기준으로 저장하고, 코드상 presigned URL을 전달받으며 `thumbnail` 길이 상한은 `500`자에서 **`4,096`자**로 확장되었다.
  - 대표 이미지(`thumbnail`): `POST /api/projects/{id}/files?purpose=THUMBNAIL` 응답의 S3 presigned `fileUrl`을 `thumbnail` 필드에 그대로 전송하며, 조회(`GET`) 시 서버가 30분마다 유효 주소로 갱신한다.
  - 본문 이미지(`content`): 2차 회신에서 본문 이미지 갱신 로직 보완에 착수한 뒤, 3차 회신에서 DB 내부 S3 저장 + 코드상 presigned 전달 구조 검토 완료를 회신받았다. `POST /api/projects/{id}/files?purpose=CONTENT_IMAGE` 응답의 S3 presigned `fileUrl`을 `![프로젝트 이미지](https://bucket.s3.ap-northeast-2.amazonaws.com/projects/123/image.png?X-Amz-Signature=...)` 형태로 `content` Markdown에 그대로 넣어 저장·발행한다.
  - 실서버 환경에서 만료 시점 이후 `GET /api/projects/{id}` 재조회 시 본문·대표 이미지 presigned URL이 갱신되어 정상 표시되는지는 **5절 ‘실서버 통합(`V-05`)’**에서 별도 확인한다.
- **FE 반영 범위:**
  - `write-contract.ts`: `MAX_PROJECT_THUMBNAIL_LENGTH = 4096`, 대표 이미지·본문 Markdown 모두 S3 프리사인드 URL 저장·발행 허용. 미사용 `knownEphemeralUrls` 쓰기 옵션을 정리하고, 브라우저 로컬 임시 스킴(`blob:`, `data:`), `CONTENT_IMAGE` 업로드 URL의 `thumbnail` 오기입, **이번 세션에서 삭제된 프로젝트 파일 URL(`deletedAssetUrls`)의 `content`·`thumbnail` 재유입**을 차단한다. `removeProjectAssetReferencesFromMarkdown`과 `isSameProjectStorageAssetUrl`로 파일 삭제 시 서명 차이와 무관하게 본문 Markdown/HTML 이미지 참조와 대표 이미지를 함께 정리한다.
  - `rich-markdown-editor.tsx`: `sanitizeMarkdownImageAlt`로 대괄호(`[`, `]`)·개행 포함 파일명이 Markdown 이미지 구문을 깨뜨리지 않도록 정리하고, `insertImage`가 실제 DOM 삽입 성공 여부(`boolean`)를 반환하도록 보강한다.
  - `project-editor-form.tsx`: `THUMBNAIL` 업로드 시 `thumbnail` 입력값 자동 반영, 툴바 `이미지 삽입`(`CONTENT_IMAGE`) 업로드 완료 후 `useLayoutEffect`로 편집 가능 상태 반영 직후 `richEditorRef.current.insertImage(name, fileUrl)`의 반환값을 확인해 성공·실패 안내를 구분한다(삽입 대기·파일 삭제 중 저장·발행 레이스 차단 및 삭제 시 본문·대표 이미지 참조 자동 제거 포함).
  - `editor-error.ts`·`phase1-api-contract.test.mts`·`project-editor-form.stories.tsx`: 4,096자 경계, 업로드 썸네일 즉시 발행(`ThumbnailUploadPublish`), 본문 프리사인드 이미지 대괄호 파일명 자동 삽입 및 삭제 시 본문 자동 제거(`InlineImageKnownLimitation`), 지연 업로드 완료 후 삽입(`UploadPendingKnownLimitation`), 기존 프리사인드 썸네일·본문 재저장(`EditPresignedThumbnailSaved`), 파일 목록 재조회 후 S3 프리사인드 본문 저장(`EditFilesUnverifiedSaveDeferredUntilReload`), 로컬 `blob:` 차단(`UnrestorableOriginBlocked`), 삭제 파일 URL 재유입 차단 단위 테스트 반영.

## 9. 2026-12-04 백엔드 회신 반영 (삭제 이미지 Draft 임시저장 허용 및 400 오류 매핑)

- **확정된 백엔드 계약:**
  - **DRAFT 임시저장(`PATCH /api/projects/{id}`):** 본문에 삭제된 본인 프로젝트 이미지가 남아 있어도 저장을 허용하고, 삭제된 썸네일은 `null`로 비운다. 조회(`GET`) 시에도 삭제된 썸네일은 `thumbnailUrl: null`로 응답한다.
  - **발행(`POST /api/projects/{id}/publish`):** 본문에 삭제된 이미지가 남아 있으면 `400 PROJECT_CONTENT_IMAGE_INVALID`(발행되지 않고 DRAFT 유지), 삭제된 썸네일 URL은 `400 PROJECT_THUMBNAIL_INVALID`, 빈 썸네일은 `400 PROJECT_THUMBNAIL_REQUIRED`를 반환한다.
  - **발행된 프로젝트 수정(`PATCH /api/projects/{id}`):** 본문에 삭제된 이미지가 남아 있으면 `400 PROJECT_CONTENT_IMAGE_INVALID`(기존 내용 유지), 삭제된 썸네일 URL은 `400 PROJECT_THUMBNAIL_INVALID`를 반환한다.
  - **본문 이미지 파싱(`ProjectContentResolver`):** FE 상세 뷰어(`MarkdownViewer`)가 `skipHtml`이므로 HTML `<img>` 태그는 제외하고, 기본 형식 `![설명](URL)`과 함께 캡션 포함 형식(`![설명](URL "캡션")`)·꺾쇠 감싸기(`![설명](<URL>)`) 지원을 합의했다.
- **FE 확인 및 반영 범위:**
  - 에디터·상세·내 프로젝트·홈·탐색 전 화면의 `thumbnailUrl: null` 처리를 점검해 이상 없음을 확인했다.
  - `editor-error.ts`: `PROJECT_CONTENT_IMAGE_INVALID` → `field: "content"`, `PROJECT_THUMBNAIL_INVALID` → `field: "thumbnail"` 전용 대화상자·필드 안내 매핑을 추가했다(`publish`와 `save` 문맥 구분).
  - `phase1-api-contract.test.mts`·`project-editor-form.stories.tsx`: 위 두 오류 코드의 계약 단위 테스트와 Storybook 상호작용 스토리(`PublishContentImageInvalid`, `EditThumbnailInvalid`)를 추가했다.

## 9. 2026-12-04 후속 갱신 (AI 코드 리뷰 상세 재연결 · PR #42)

- **결정 근거:** [API 계약 제안서](api-contract-proposal.md#6-팀-결정이-필요한-정책) `D-01` 및 8절 회신 표에 기록된 사용자(오너) 재노출 승인에 따라, 2단계의 임시 숨김을 해제하고 프로젝트 상세 화면에 AI 코드 리뷰 패널을 다시 연결한다. 서버 소유 검사(`S-05`)·권한(`ACCESS-01`)·리뷰 전용 첨부·결과 보관·횟수 제한 정책은 실서버 확인 및 백엔드 합의 후 후속 보강한다.
- **FE 반영 범위:**
  - `ProjectDetailPage`·`ProjectDetailSkeleton`: 우측 `<aside>`에 `<ProjectReviewPanel key={project.projectId} projectId={project.projectId} />`와 태블릿 2열(`md:grid-cols-2 lg:sticky lg:top-6 lg:grid-cols-1`) 배치를 복원하고, 진입 시 자동 요청 0회 원칙을 유지한다.
  - `reviewProject`·`ProjectReviewPanel`: 선택적 `AbortSignal` 전달, `projectId` 전환·언마운트 시 진행 중 요청 취소 및 stale 응답 차단, 동기 중복 요청 잠금(`isRequestingRef`), 오류 영역 `role="alert"` 및 `401` 인증 오류 시 `/login?next=/projects/{projectId}` 로그인 안내 링크, 리팩토링 예시 코드 `<pre tabIndex={0} role="group">` 키보드 접근성 보강.
  - Storybook·시각 기준·유저 플로우: `.storybook/test-support.ts`에서 리뷰 패널 a11y 예외 2건 제거, `ProjectReviewPanel`(`ProjectSwitchReset`, `Unauthorized`)·`ProjectDetailPage`(`KeyboardNavigation`, `ReviewSuccess`·`ReviewEmpty`·`ReviewPending`·`ReviewFailure`·`ReviewRetry`)·`ProjectDetailSkeleton` 스토리 및 `tests/visual/baselines/win32/widgets-project-projectdetailpage-normal.png` 갱신, `user-flow-data.ts`의 `DETAIL-04`·`DETAIL-05`·`COND-REVIEW` 설명과 근거 링크 현행화.
