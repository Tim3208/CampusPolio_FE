# JWT Access Token 자동 재발급 및 401 오류 코드 세분화 설계·구현 기록

작성일 2026-12-01 (갱신 2026-12-02) · PR `#41` (`main` 병합 완료) · 상태 **로컬 자동화/Storybook·실서버 스모크·로그인 쿠키 저장 및 만료 시 로그인 복귀 확인 완료 (무중단 Refresh 200 Network 확인 1건 잔여)**

공통 규칙은 [AGENTS.md](../../AGENTS.md), 실행 및 검증 명령은 [README.md](../../README.md), 백엔드 명세는 [api.md](../../api.md)를 따른다. 본 문서는 백엔드로부터 전달받은 JWT 인증 401 세분화(`AUTH_REQUIRED`, `ACCESS_TOKEN_EXPIRED`, `ACCESS_TOKEN_INVALID`) 및 `POST /api/auth/refresh` 자동 재발급 요구사항에 맞춘 프론트엔드 설계와 검증 기준을 정리한다.

---

## 1. 목적 및 배경

백엔드의 HttpOnly 쿠키 기반 JWT 인증 구조에서 짧은 수명의 Access Token이 만료되었을 때 사용자가 작업 흐름(초안 작성, 프로필 저장, 이메일 인증, 마이페이지 진입 등)을 잃지 않도록 공통 API 클라이언트(`src/shared/api/client.ts`)에 자동 재발급 및 1회 재시도를 도입한다. 동시에 위조 토큰·비로그인 요청·Refresh Token 만료·일시적 네트워크/서버 장애를 명확히 구분하고, SSR 환경에서 다중 사용자 간 상태가 절대 섞이지 않도록 격리한다.

### 적용 파일 범위

| 계층 | 파일 | 역할 |
|---|---|---|
| `shared/config` | `src/shared/config/auth.ts`, `src/shared/config/index.ts` | `authApiPaths.refresh`(`"/api/auth/refresh"`), 인증 오류 코드 상수(`authErrorCodes`), Refresh 제외 경로 판별 및 401 상태·코드 판별 헬퍼(`isUnauthorizedAuthErrorCode`, `isUnauthorizedStatusOrCode`) 공개 |
| `shared/api` | `src/shared/api/auth-session.ts`, `src/shared/api/index.ts` | 브라우저 전용 경량 인증 세션 이벤트 구독/발행(`subscribeAuthSession`, `notifyAuthSessionAuthenticated`, `notifyAuthSessionCleared`) 및 재발급 시퀀스 조회(`getBrowserRefreshSequence`) |
| `shared/api` | `src/shared/api/client.ts` | `401 ACCESS_TOKEN_EXPIRED` 감지, 브라우저 전용 Single-flight `POST /api/auth/refresh`, 최대 1회 재시도, Refresh `401` 및 로그아웃·탈퇴 시 인증 상태 초기화 알림, 비대상 경로·SSR·`AbortSignal`·스트림 가드 |
| `shared/api` | `src/shared/api/mock-auth.ts` | `NEXT_PUBLIC_USE_MOCK_API=true` 환경의 `POST /api/auth/refresh` 세션 회전 및 `mock-expired` 테스트 픽스처 지원 (기존 `UNAUTHORIZED` 호환 유지) |
| `widgets` / `features` | `src/widgets/header/ui/app-header.tsx`, `src/widgets/mypage/ui/mypage-auth-gate.tsx`, `src/features/project/project-editor/lib/editor-error.ts`, `src/features/project/project-editor/ui/project-editor-form.tsx` | 로그인 만료/로그아웃/계정 전환 이벤트 반영, 마이페이지 진입 시 토큰 재발급 복구 후 `router.refresh()` 및 일시 오류(5xx/네트워크)·401 분리, 에디터 401 상태·코드 호환 |
| 테스트·스토리 | `tests/contract/auth-token-refresh.test.mts`, `src/widgets/header/ui/app-header.stories.tsx`, `src/widgets/mypage/ui/mypage-auth-gate.stories.tsx`, `src/widgets/project/ui/project-editor-page.stories.tsx` | 10대 필수 자동화 시나리오 검증 및 공통 헤더·마이페이지 인증 가드·프로젝트 에디터 토큰 갱신/세션 만료 UI 스토리 검증 |

> [!NOTE]
> 루트 [api.md](../../api.md)에는 이미 `POST /api/auth/login`, `POST /api/auth/refresh`, `POST /api/auth/logout` 경로와 응답 스키마(`ApiResponseLoginResponse`, `ApiResponseVoid`)가 포함되어 있으므로 확정 스키마 변경 근거 없이 `api.md`를 임의 수정하지 않는다.

---

## 2. 세부 설계

### 2-1. 401 오류 코드 분기 규칙

공통 API 응답이 HTTP `401`일 때 응답 본문의 `code`(`ApiError.code`)에 따라 다음과 같이 분기한다.

| HTTP 상태 | `code` 값 | 자동 Refresh 여부 | 프론트엔드 처리 |
|---|---|---|---|
| `401` | `ACCESS_TOKEN_EXPIRED` | **실행 (브라우저·초회·대상 경로 한정)** | `POST /api/auth/refresh`(`credentials: "include"`) 호출 후 성공 시 원래 요청을 최대 1회 재시도 |
| `401` | `ACCESS_TOKEN_INVALID` | 실행 안 함 | 위조·손상된 토큰으로 간주하고 즉시 `ApiError(401)` throw |
| `401` | `AUTH_REQUIRED` | 실행 안 함 | 비로그인 요청으로 간주하고 즉시 `ApiError(401)` throw |
| `401` | `UNAUTHORIZED` 또는 코드 없음/기타 | 실행 안 함 | 기존 Mock·Storybook·레거시 401 응답과 100% 호환되도록 Refresh 없이 즉시 `ApiError(401)` throw |
| Refresh API `401` | 무관 (모든 401 본문/비JSON 포함) | 실행 안 함 (재귀 금지) | Refresh Token 만료·폐기로 판정하여 클라이언트 인증 상태 초기화 이벤트(`session-expired`) 발행 후 `ApiError(401)` throw |

- **기존 `UNAUTHORIZED` 호환 전략:** 내장 Mock(`mock-auth.ts`의 무쿠키 `401 UNAUTHORIZED`), 기존 계약 테스트(`phase1-api-contract.test.mts`), Storybook MSW 핸들러는 `code: "UNAUTHORIZED"` 또는 코드 없는 `401`을 반환한다. 오직 `status === 401 && code === "ACCESS_TOKEN_EXPIRED"`일 때만 Refresh를 수행하므로 기존 테스트와 스토리가 회귀 없이 그대로 동작한다. 또한 프로젝트 에디터 등의 401 판별 헬퍼(`isUnauthorizedStatusOrCode`)는 HTTP 상태가 `401`이거나 상태 코드 미지정 시 `UNAUTHORIZED`, `AUTH_REQUIRED`, `ACCESS_TOKEN_EXPIRED`, `ACCESS_TOKEN_INVALID` 네 코드를 인증 필요 상태로 인식하되, `5xx` 등 비-401 HTTP 상태는 인증 만료로 오분류하지 않는다.

### 2-2. Single-flight 동시 Refresh 및 무한 재시도 방지

```mermaid
sequenceDiagram
    participant CallerA as 요청 A (/api/users/me)
    participant CallerB as 요청 B (/api/projects/77)
    participant Client as apiRequest (Browser)
    participant Auth as POST /api/auth/refresh

    CallerA->>Client: 요청 전송 (만료된 accessToken)
    CallerB->>Client: 요청 전송 (만료된 accessToken)
    Client-->>CallerA: 401 ACCESS_TOKEN_EXPIRED 감지
    Client->>Auth: Single-flight Refresh 시작 (Promise 생성)
    Client-->>CallerB: 401 ACCESS_TOKEN_EXPIRED 감지 (진행 중 Promise 공유)
    Auth-->>Client: 200 OK (Set-Cookie로 새 토큰 쌍 갱신)
    Client->>CallerA: 원래 요청 A 1회 재시도 (allowRefresh=false)
    Client->>CallerB: 원래 요청 B 1회 재시도 (allowRefresh=false)
```

1. **Single-flight Promise 공유:**
   - 브라우저 환경에서만 모듈 내부 변수 `activeRefreshPromise: Promise<void> | null`을 유지한다.
   - 여러 API 요청이 동시에 `401 ACCESS_TOKEN_EXPIRED`를 받으면 첫 번째 요청만 `POST /api/auth/refresh`를 호출하고, 나머지 요청은 동일한 `activeRefreshPromise`가 완료될 때까지 대기한다.
   - `activeRefreshPromise`는 성공·실패(reject) 여부와 무관하게 `.finally()`에서 자기 자신(`activeRefreshPromise === task`)일 때 즉시 `null`로 해제하여, 일시 장애나 만료 이후 재로그인 시 이전 실패 Promise가 영구 고착되지 않게 한다.
2. **최대 1회 재시도 및 재귀 차단:**
   - 단일 HTTP/Mock 실행 함수(`executeSingleApiRequest`)와 외부 `apiRequest`를 분리한다.
   - Refresh 요청 자체와 Refresh 성공 후의 재시도 호출은 모두 `executeSingleApiRequest`를 직접 호출하므로, 재시도 응답에서 다시 `401 ACCESS_TOKEN_EXPIRED`가 반환되더라도 두 번째 Refresh나 재귀 호출이 구조적으로 발생할 수 없다.
3. **인증·탈퇴 수명주기 엔드포인트 자동 재발급 제외 (pathname·메서드 기준):**
   - `new URL(path, "https://campus-polio.local").pathname`에서 끝 슬래시를 정규화한 뒤 다음 경로는 query string 유무와 무관하게 자동 재발급 대상에서 제외한다:
     - `/api/auth/login`
     - `/api/auth/refresh`
     - `/api/auth/logout`
     - `DELETE /api/users/me` (회원 탈퇴 수명주기 동작)
   - 반면 `/api/auth/email/send`, `/api/auth/email/verify`, `/api/auth/email/resend`는 로그인된 사용자의 `accessToken`을 사용하는 학교 이메일 인증 작업이므로 만료 시 자동 재발급 대상에 포함한다.
4. **세션 세대·멀티탭 격리(`browserAuthEpoch`, `BroadcastChannel`, 사용자 ID 대조) 및 진행 중 Refresh 취소:**
   - 로그인(`POST /api/auth/login`), 로그아웃(`POST /api/auth/logout`), 회원탈퇴(`DELETE /api/users/me`), 그리고 Refresh `401` 세션 만료가 발생할 때마다 현재 탭의 `browserAuthEpoch`를 증가시키고 `activeBrowserRefreshAbortController.abort()`로 진행 중인 `POST /api/auth/refresh` 요청을 취소하며, `BroadcastChannel("campuspolio:auth-session")`로 같은 출처의 다른 탭에도 세대 전환 신호(토큰·개인정보 미포함, 선택적 숫자형 `actorId`만 포함)를 즉시 전파한다.
   - 또한 `GET /api/users/me`, `POST /api/auth/login`, `POST /api/auth/refresh` 응답의 숫자형 사용자 ID(`data.id`)를 메모리에서 대조하여, `BroadcastChannel`을 사용할 수 없는 환경에서 다른 컨텍스트가 계정을 바꿨더라도 `refreshedActorId !== actorBeforeRefresh`이면 즉시 세대를 전환해 이전 계정의 요청이 새 계정으로 재전송되는 현상을 차단한다.
   - 같은 `browserAuthEpoch` 안에서 동시에 출발한 요청 중 두 번째 `401`이 첫 Refresh `200` 완료 직후 도착하면 `completedBrowserRefreshSeq > refreshSeqAtStart`로 중복 Refresh 없이 1회만 재시도하고, 반대로 첫 Refresh가 `401`로 실패해 세대가 이미 증가한 경우에는 뒤늦게 도착한 구 세대 `401`이 중복 Refresh나 중복 만료 이벤트를 일으키지 않게 차단한다.
   - `success` 필드가 없는 비정상 HTTP 오류(예: `401 {"code":"ACCESS_TOKEN_EXPIRED"}`)에서도 최상위 `code`·`message`를 보존한다. `POST /api/auth/refresh`는 `204 No Content` 및 `api.md` 스키마(`ApiResponseLoginResponse`, 모든 필드 선택적, `success`는 불리언)에 부합하는 JSON 객체 성공 응답을 허용하되, 비JSON 응답(HTML 게이트웨이 응답 등), 비불리언 `success` 필드(`{"success":"false"}`), 또는 `success: false` 응답은 오류(`ApiError`)로 거부한다. 비-401 Refresh 오류에서는 인증 오류 코드를 노출하지 않아 상위 화면이 `5xx`를 `401`로 오인하지 않게 한다.

### 2-3. Refresh 실패 분기 및 기존 화면 UX 호환 인증 상태 초기화

1. **Refresh `401` vs 네트워크/서버 `5xx` 분리:**
   - Refresh API가 **HTTP `401`**을 반환한 경우에만 Refresh Token 만료·폐기로 판정하여 `notifyAuthSessionCleared("session-expired")`를 호출하고 `refreshError`(`ApiError`, `status: 401`)를 호출자에게 전달한다. (Single-flight 내부에서 1회만 발행하므로 동시 대기 요청이 여러 개여도 초기화 이벤트는 중복 발행되지 않는다.)
   - Refresh API에서 네트워크 예외(`TypeError`, `AbortError` 등), 비정상 응답 형식 오류(`status: 200`), 또는 서버 오류(`5xx`, `429` 등 비-401 상태)가 발생하면 **인증 상태를 초기화하지 않고** 해당 `refreshError`를 그대로 throw한다. 이를 통해 호출 화면이 원래 요청의 `401`로 오인해 로그인 페이지로 잘못 이동시키는 현상을 막고, 일시적 오류 안내 및 재시도 UI를 노출한다.
2. **강제 리다이렉트 금지 및 화면별 UX 연동:**
   - `src/shared/api/client.ts` 내부에서 `window.location.href` 등으로 강제 페이지 이동을 수행하지 않는다.
   - `src/shared/api/auth-session.ts`의 경량 구독(`subscribeAuthSession`)을 통해 클라이언트 UI와 각 보호 화면이 자연스럽게 연동된다:
     - **`AppHeader` (`src/widgets/header/ui/app-header.tsx`):** `cleared`(`session-expired` / `logged-out`) 이벤트 수신 시 경로 변경 없이도 즉시 `isLoggedIn = false` 및 모바일 계정 메뉴 닫힘 상태로 전환하고, 진행 중이던 이전 `getCurrentUser` 응답이 뒤늦게 도착해 상태를 덮어쓰지 않도록 시퀀스 번호로 무효화한다. 또한 경로 이동 시 `getCurrentUser` 조회에서 `401` 미인증과 일시적 네트워크·`5xx` 장애를 구분하여, 이미 로그인된 상태에서 일시 장애가 발생해도 기존 계정 표시를 지우지 않는다.
     - **`ProjectEditor` (`editor-error.ts`, `project-editor-form.tsx`):** 작성 중인 초안 유실을 막기 위해 페이지 이동 없이 기존의 `"로그인이 필요합니다"` 대화상자(`next` 복귀 경로 유지)를 그대로 표시한다.
     - **`ProfileSettingsForm`:** 저장 중 Refresh `401` 발생 시 입력한 닉네임·소개글을 보존한 채 401 안내 문구를 표시한다.
     - **`VerifyEmailPage`:** `status === 401`일 때만 `next` 경로를 보존해 `/login`으로 이동하고, Refresh `5xx`/네트워크 오류 시에는 현재 화면을 유지하며 `"다시 불러오기"` 복구 버튼을 제공한다.
     - **`MypageAuthGate` (`src/widgets/mypage/ui/mypage-auth-gate.tsx`):** 초기 사용자 확인 시 `accessToken`이 만료되어 자동 Refresh로 복구된 경우 `router.refresh()`를 1회 호출해 하위 Server Component 데이터도 새 쿠키 기준으로 갱신한다. 초기 확인 중 최종 `401` 또는 명시적 로그아웃(`reason === "logged-out"`) 시에는 진행 중 조회 시퀀스를 무효화하고 본문을 닫은 뒤 `/login?next=...`로 이동한다. 이미 본문이 열린 상태(`allowed`)에서 화면 내 저장 도중 Refresh `401`(`reason === "session-expired"`)이 발생하면 `ProfileSettingsForm` 등의 작성 중 입력과 오류 안내가 유실되지 않도록 본문을 유지한 채 상단에 재로그인 안내 배너(`다시 로그인하기` 링크)를 표시한다. 다른 탭에서 다른 계정으로 로그인한 사실(`actorId` 불일치 또는 재조회 `user.id` 불일치)이 감지되면 이전 계정의 화면을 닫고 `"로그인 계정이 변경되었습니다"` 새로고침 안내를 표시한다. 초기 진입 중 `5xx`/네트워크 오류 시에는 일시 오류 안내와 `"다시 시도"` 버튼을 표시하며, 이미 진입 완료(`allowed`) 후 재확인에서 일시 오류가 발생하면 현재 화면을 유지한다.

### 2-4. SSR 환경 안전성 및 다중 사용자 격리

1. **서버 전역 상태 공유 원천 차단:**
   - Node.js 서버 런타임(`typeof window === "undefined"`)에서는 모듈 전역 변수를 요청 간 공유하면 서로 다른 사용자의 쿠키·인증 흐름이 섞이는 치명적 보안/정합성 문제가 발생한다.
   - 따라서 `typeof window === "undefined"`일 때는:
     - 자동 Refresh 및 `activeRefreshPromise` 접근을 완전히 비활성화한다.
     - `auth-session.ts`의 구독·알림 함수도 모두 즉시 no-op으로 반환한다.
     - `window`, `document` 등 브라우저 전용 전역 객체를 절대 참조하지 않는다.
2. **SSR 인증 가드(`projects/new`, `projects/[projectId]/edit` 등)에 대한 영향과 구조적 한계:**
   - Next.js App Router의 Server Component(`page.tsx`) 렌더링 중에는 백엔드로부터 `Set-Cookie` 응답을 받더라도 이미 스트리밍/렌더링 중인 브라우저 응답 헤더에 새 HttpOnly 쿠키를 직접 기록할 수 없다. 또한 현재 `getServerAccessTokenHeaders`는 최소 권한 원칙에 따라 `accessToken` 쿠키 쌍만 백엔드로 전달한다.
   - 따라서 사용자가 브라우저에서 15분 이상 비활성 상태여서 `accessToken` 쿠키가 만료된 채 SSR 보호 라우트(`/projects/new`, `/projects/[projectId]/edit`)에 최초 직접 진입하거나 전체 새로고침하면, SSR `getCurrentUser`가 `401`을 받아 기존과 동일하게 `/login?next=...`로 리다이렉트된다.
   - 반면 클라이언트 라우팅·화면 내 API 호출(`AppHeader`, `MypageAuthGate`, `VerifyEmailPage`, `ProjectEditorForm` 저장/발행/파일 업로드·삭제, `ProfileSettingsForm` 저장 등)에서는 브라우저가 직접 `/api/auth/refresh`의 `Set-Cookie`를 수신해 쿠키를 갱신하므로 끊김 없이 세션이 유지된다.
   - 향후 SSR 최초 진입 시점에도 무중단 토큰 갱신이 필요해지면 Server Component가 아닌 Next.js Proxy/Middleware 계층(응답 `Set-Cookie` 전달 가능 지점)에서 별도 설계해야 하며, 이번 범위에서는 백엔드 요구사항에 맞춰 클라이언트 API 요청 계층으로 한정한다.

### 2-5. HttpOnly 쿠키 원칙 및 요청 재시도 안전성

1. **HttpOnly 쿠키 원칙 준수:**
   - `localStorage`, `sessionStorage`, 클라이언트 메모리 변수에 JWT 문자열을 저장하거나 디코딩하지 않는다.
   - 모든 `fetch` 호출(일반 요청, `POST /api/auth/refresh`, 재시도 요청)에 `credentials: "include"`를 유지하여 브라우저가 `Set-Cookie`로 `accessToken`·`refreshToken`을 갱신하게 한다.
2. **요청 본문(`BodyInit`) 및 응답 유형별 재시도 안전성:**
   - **JSON 객체 / 문자열 / 빈 본문:** 재시도 시 동일하게 직렬화되어 안전하게 재전송된다.
   - **`FormData` / `Blob` / `File` / `URLSearchParams` / `ArrayBuffer`:** 프로젝트 이미지 업로드(`multipart/form-data`) 등 `FormData`는 첫 `fetch` 이후에도 엔트리가 소비되지 않으므로 두 번째 `fetch`에서 새 multipart boundary와 함께 안전하게 재전송된다. `isJsonBody` 판별 시 `FormData`뿐 아니라 `Blob`, `URLSearchParams`, `ArrayBuffer`, `ArrayBufferView`, `ReadableStream`도 제외하여 비JSON 바이너리 본문이 잘못 `JSON.stringify`되지 않게 보강한다.
   - **`ReadableStream`:** 일회성 스트림 본문은 첫 전송 시 잠기거나 소비되어 재시도가 불가능하므로 `isReplayableRequestBody`에서 자동 재시도 대상에서 제외한다.
   - **`AbortSignal`:** 이미 취소된 요청(`init.signal?.aborted === true`)은 Refresh를 시작하지 않고 즉시 `AbortError`로 종료한다. 또한 공유 Refresh가 진행되는 도중 특정 요청의 `signal`만 취소된 경우, 공유 중인 `POST /api/auth/refresh` 자체는 다른 대기 요청을 위해 취소하지 않으면서 해당 취소 요청만 즉시 `AbortError`로 분리 종료하고 재시도를 생략한다.
   - **`204 No Content` 및 `{ success: false }`:** 재시도 요청에서도 기존의 `204` 빈 성공(`{ success: true }`) 및 HTTP `200` + `{ success: false }`의 `ApiError` 변환 규칙을 동일하게 유지한다.

### 2-6. Mock API 및 기존 테스트·Storybook 호환성

- `NEXT_PUBLIC_USE_MOCK_API=true`일 때 `src/shared/api/mock-auth.ts`의 `resolveMockApiExecution`에 `POST /api/auth/refresh` 처리기를 추가한다:
  - 유효한 Mock 세션 쿠키(또는 만료 시뮬레이션용 `accessToken=mock-expired`)로 호출하면 기존 동적 세션을 회전(폐기)하고 새 고유 세션 토큰(`mock-sess-...`)과 사용자 정보를 반환한다.
  - 무쿠키·로그아웃된 토큰·알 수 없는 토큰으로 호출하면 `401 AUTH_REQUIRED` `ApiError`를 던져 실제 서버의 Refresh 만료 동작을 재현한다.
- 기존 Mock의 일반 보호 API 무쿠키/폐기 토큰 응답은 기존 계약 테스트(`phase1-api-contract.test.mts`)와의 호환을 위해 `401 UNAUTHORIZED`를 유지한다.

### 2-7. 브라우저 HttpOnly 쿠키 공유 특성과 설계 범위 경계

- 브라우저는 동일 출처의 모든 탭·창이 단일 HttpOnly 쿠키 저장소를 공유한다. `BroadcastChannel`을 지원하지 않거나 탭 간 이벤트 전달이 지연되는 밀리초 단위의 극단적 경합까지 프론트엔드에서 완전 직렬화하려고 분산 락(`navigator.locks`)이나 매 쓰기 요청 사전 `GET /api/users/me` 왕복 검증을 도입하면, 모든 사용자 조작에 불필요한 네트워크 지연과 과도한 상태 복잡도가 추가된다.
- 따라서 프론트엔드는 표준적인 Single-flight Refresh, `browserAuthEpoch` 세대 취소, 경량 `BroadcastChannel` 탭 동기화, 응답 `data.id` 불일치 감지까지만 수행하며, 교차 계정 리소스 수정 차단의 최종 권한 검증은 백엔드의 리소스 소유권 인가(`403`/`404`)가 담당하는 것을 명시적 설계 경계로 둔다.

---

## 3. 테스트 및 검증 계획

1. **자동화 단위·통합 테스트 (`tests/contract/auth-token-refresh.test.mts`):**
   - 정상 로그인(`POST /api/auth/login`) 및 쿠키(`credentials: "include"`) 기반 요청 동작 유지
   - `401` + `ACCESS_TOKEN_EXPIRED` 수신 시 `POST /api/auth/refresh`(`credentials: "include"`) 호출 및 원래 요청(GET/JSON POST/`FormData` 업로드/`204` 응답) 1회 재시도 성공
   - 동시 다중 요청 `ACCESS_TOKEN_EXPIRED` 발생 시 `POST /api/auth/refresh` 단 1회 호출(Single-flight) 및 대기 요청 전원 1회 재시도 성공
   - `401` + `ACCESS_TOKEN_INVALID` 및 `401` + `AUTH_REQUIRED`, `401` + `UNAUTHORIZED`에서 자동 Refresh 미실행 확인
   - Refresh API `401` 반환 시 인증 상태 초기화 이벤트(`session-expired`) 1회 발행 및 원 요청 미재시도 확인
   - Refresh API 네트워크 오류(`TypeError`) 및 `5xx`(`502`/`503`) 반환 시 인증 상태 미초기화 및 해당 오류 전파 확인
   - `/api/auth/refresh`, `/api/auth/login`, `/api/auth/logout`(쿼리스트링 포함) 자체 401 및 재시도 요청 재차 `ACCESS_TOKEN_EXPIRED` 반환 시 무한 재시도·재귀 호출 방지 확인
   - `AbortSignal` 사전 취소·Refresh 대기 중 개별 취소 시 공유 Refresh 보존 및 취소된 요청 미재시도 확인
   - 로그아웃(`POST /api/auth/logout`) 후 인증 상태 초기화 이벤트(`logged-out`), Mock API `refresh`/`mock-expired` 회전 동작, SSR 환경(`typeof window === "undefined"`)에서 자동 Refresh 비활성화 및 다중 요청 격리 확인
2. **저장소 표준 검증:**
   - `npx tsc --noEmit --incremental false`
   - `npm run lint`
   - `npm run test:contract`
   - `npm run test:analytics`
   - `npm run build`
   - `npm run test:storybook` 및 `npm run test:visual`
3. **독립 코드·설계 검수:**
   - `codex` CLI (`gpt-6.2-sol`, `medium` reasoning effort, `--sandbox read-only`)로 전체 변경 Diff 및 위험 경로 체크리스트 독립 감사 수행 후 지적 사항 반영·재검수

---

## 4. 구현 및 검증 결과

### 4-1. 로컬 자동화·빌드·Storybook 검증 결과

Mock·단위·Storybook 환경 검증과 실제 백엔드 서버(`Set-Cookie`) 검증을 구분해 기록한다.

| 검증 항목 | 실행 명령 | 결과 |
|---|---|---|
| 타입 검사 | `npx tsc --noEmit --incremental false` | **통과 (`exit 0`)** |
| 정적 린트 | `npm run lint` | **통과 (`0 errors / 0 warnings`)** |
| 계약 및 인증/Refresh 자동화 테스트 | `npm run test:contract` | **통과 (`16/16`)** — `auth-token-refresh.test.mts` 6개 통합 스위트(정상 로그인·쿠키 요청, `ACCESS_TOKEN_EXPIRED` 자동 Refresh 및 GET/JSON/`FormData`/일반 `204` 1회 재시도, `DELETE /api/users/me` 수명주기 제외, 무-`success` 401 코드 보존 및 OpenAPI 호환 Refresh 응답 수용·비JSON HTML 200 거부, `ReadableStream` 재시도 제외, 동시 요청 Single-flight 및 지연 도착 동시 401의 중복 Refresh·중복 만료 이벤트 방지, `ACCESS_TOKEN_INVALID`·`AUTH_REQUIRED`·`UNAUTHORIZED`·무코드 401 비재발급, `isUnauthorizedStatusOrCode` 5xx 오분류 방지 및 에디터 4개 코드 매핑, Refresh `401` 단일 초기화 이벤트 발행 및 Refresh 네트워크/`503` 미초기화 전파, 인증 경로 쿼리/슬래시 제외·재시도 후 재차 401 중단·`AbortSignal` 개별/사전 취소·로그아웃 시 진행 중 Refresh 즉시 `abort`·동일 탭/멀티탭 `BroadcastChannel`/응답 사용자 ID 불일치 시 이전 계정 쓰기 재전송 차단, SSR 다중 요청 격리 및 내장 Mock 세션 회전·`mock-other` 대학 인증 상태 보존·취소된 Mock 요청 쿠키 미변경) + 기존 계약 테스트 `10/10` 통과 |
| 방문 분석 단위 테스트 | `npm run test:analytics` | **통과 (`11/11`)** |
| 프로덕션 앱 빌드 | `npm run build` | **통과 (`exit 0`, Next.js 16.4.6 Turbopack)** |
| Storybook 기능·접근성(`a11y: error`) | `npm run test:storybook` | **통과 (`32개 파일 · 362/362 스토리`)** — `AppHeader`(재발급 성공·세션 만료 초기화·일시 장애 로그인 보존 포함 12개), `MypageAuthGate`(재발급 진입 및 `router.refresh()`·초기 Refresh 401 이동·503 복구 재시도·진입 후 세션 만료 시 입력 보존 및 배너 안내·명시적 로그아웃 즉시 이동·다른 탭 계정 전환 새로고침 안내·초기 확인 중 로그인 이벤트 수신 시 이전 계정 숨김 신규 7개), `ProjectEditorForm`/`ProjectEditorPage`(세분화 인증 코드 복귀 및 파일 목록 자동 재발급 추가) 포함 전수 통과 |
| Storybook 시각 회귀 | `npm run test:visual` | **통과 (`10개 파일 · 12/12 기준 화면`)** |

### 4-2. 실서버 통합 확인 체크리스트 (Mock/단위 검증과 별도)

로컬 자동화 및 MSW/내장 Mock 테스트는 클라이언트 상태 전이와 HTTP 계약 분기를 검증하며, 실제 백엔드 서버(`https://api.campuspolio.cloud`)의 HttpOnly 쿠키 속성(`Path=/; Secure; HttpOnly; SameSite=None`)과 Next.js `/api/*` rewrite 경유 `Set-Cookie` 전달은 실서버 연결 환경(`NEXT_PUBLIC_USE_MOCK_API=false`, 허용 출처 `http://localhost:3000` / `https://campus-polio.vercel.app`)에서 검증한다.

- [x] `POST /api/auth/login` 성공 시 브라우저 DevTools Application 쿠키 목록에 `accessToken`, `refreshToken`이 `HttpOnly`로 저장되는지 확인 *(2026-12-01 사용자 DevTools 직접 확인 완료)*
- [x] 비로그인(`401 AUTH_REQUIRED`), 위조 토큰(`401 ACCESS_TOKEN_INVALID`), 무쿠키·위조 Refresh(`401 UNAUTHORIZED`) 응답 및 자동 Refresh 미호출·`/login?next=...` 이동 확인 *(2026-12-01 `http://localhost:3000` Next.js 프로덕션 프록시·Chromium 스모크 완료)*
- [x] `POST /api/auth/logout` 호출 시 `Set-Cookie`(`Path=/; Max-Age=0; Secure; HttpOnly; SameSite=None`)가 Next.js rewrite를 거쳐 실제 Chromium 브라우저의 `accessToken`·`refreshToken` 두 쿠키를 삭제하는지 확인 *(2026-12-01 Chromium 스모크 완료; 실제 로그인 세션 로그아웃 후 서버 Refresh Token 폐기는 별도 확인 가능)*
- [x] 15분 이상 경과 후 마이페이지 진입 시 로그인 페이지(`/login?next=...`)로 이동하고, 재로그인 후 원래 마이페이지 경로로 복귀하는 흐름 확인 *(2026-12-02 사용자 실서버 직접 확인 완료)*
- [ ] 유효한 `refreshToken`이 유지된 상태에서 `accessToken`만 만료되었을 때, DevTools Network 탭에서 보호 API `401 ACCESS_TOKEN_EXPIRED` -> `POST /api/auth/refresh` `200`(`Set-Cookie` 쿠키 갱신) -> 원 요청 1회 재시도로 로그인 이동 없이 무중단 유지되는지 확인 *(2026-12-02 15분 경과 테스트에서 로그인 화면으로 이동함이 관찰되었으므로, 당시 `refreshToken` 동반 만료·미전송 여부 또는 백엔드 실제 `401` 코드·`/api/auth/refresh` 응답 상태는 Network 탭으로 추가 확인 필요)*

> [!NOTE]
> 실서버 CORS 허용 출처는 `http://localhost:3000`과 `https://campus-polio.vercel.app`으로 확인되었다(다른 로컬 포트나 미등록 도메인의 `POST` 요청은 `403 Invalid CORS request` 반환). 로컬 실서버 점검 시 반드시 `http://localhost:3000`을 사용한다.

### 4-3. 독립 코드·설계 검수 기록 (`codex` CLI — `gpt-6.2-sol`, `medium`)

1. **1차 독립 검수 (`head 30179a26`, 판정: `BLOCK`):**
   - **P0 (반영 완료):** 요청 대기 중 다른 계정으로 로그인(`browserAuthEpoch` 변경)했을 때 이전 세대 요청이 새 계정 세션으로 재전송되거나 지연 `401`이 새 세션에서 Refresh를 시작하던 문제를 `browserAuthEpoch !== requestEpochAtStart` 전·후 이중 검사로 차단함.
   - **P1 (반영 완료):**
     - 로그아웃·로그인·회원탈퇴 시작 시 진행 중인 `POST /api/auth/refresh`에 전용 `AbortController`를 연결해 네트워크 요청 자체를 즉시 취소함.
     - 동시에 전송된 요청 중 두 번째 `401`이 첫 Refresh 완료 직후 도착할 때 `completedBrowserRefreshSeq > refreshSeqAtStart`로 감지해 중복 Refresh 없이 1회만 재시도하도록 보강함.
     - `MypageAuthGate`가 `session-expired`에서도 보호 본문을 즉시 닫고 로그인으로 이동하며, 조회 시퀀스(`verifyRequestId`)로 늦은 응답 역전을 차단함.
     - `success` 필드가 없는 비-2xx 오류 JSON에서도 최상위 `code`·`message`를 보존하고, `POST /api/auth/refresh`의 `200 {}` 응답을 형식 오류로 거부함.
     - `AppHeader`가 경로 조회 중 `5xx`/네트워크 일시 장애를 만났을 때 기존 로그인 표시를 지우지 않도록 `401`과 일시 오류를 분리함.
   - **P2 (반영 완료):**
     - `mock-auth.ts` 세션 회전 시 `forceVerified`(`mock-other` 등 대학 인증 상태)를 새 세션 토큰에 보존함.
     - `MypageAuthGate` 스토리 카운터를 매 실행 초기화하고 `503` 복구 시 두 번째 Refresh 실행까지 단언함.
     - `ProjectEditorForm` 및 `ProjectEditorPage` 스토리에 신규 인증 코드(`AUTH_REQUIRED`, `ACCESS_TOKEN_EXPIRED`) 복귀·자동 재발급 케이스를 추가함.
2. **2차 독립 재검수 (`head a6eddf62`, 판정: `BLOCK`):**
   - **P0 (반영 완료):** 다른 탭에서 계정을 전환했을 때 첫 탭의 지연된 요청이 새 계정 쿠키로 재전송될 수 있던 문제를 `BroadcastChannel("campuspolio:auth-session")` 멀티탭 세대 동기화와 `POST /api/auth/refresh`·`GET /api/users/me` 응답의 숫자형 사용자 ID(`data.id`) 불일치 검증으로 이중 차단함.
   - **P1 (반영 완료):**
     - 마이페이지 진입 후(`allowed`) 화면 내 저장 도중 Refresh `401`(`session-expired`) 발생 시 `MypageAuthGate`가 하위 폼(`ProfileSettingsForm` 등)을 언마운트하지 않고 상단 재로그인 안내 배너만 노출하도록 수정해 작성 중 입력 유실을 방지함(초기 진입 `401` 및 명시적 `logged-out`은 즉시 닫고 로그인 이동).
     - Refresh `401` 발생 시에도 `browserAuthEpoch`를 즉시 증가시켜 같은 만료 세대의 지연 `401`이 중복 Refresh나 중복 `session-expired` 이벤트를 일으키지 않게 함.
     - `MypageAuthGate`에서 `authenticated` 이벤트 수신 시 비허용 상태면 재조회를 시작하고, 조회 `401` 시 `checking` 전환 후 리다이렉트하도록 정리함.
     - 브라우저 Mock Server Action 경로에서 `signal.aborted` 및 요청 전후 `browserAuthEpoch` 일치를 확인한 뒤에만 쿠키를 반영하도록 보강함.
3. **과잉 방어 제거(방향 A 경량화 리팩터링, `head 3c71557` -> `80947df`) 및 최종 독립 재검수:**
   - 다중 라운드 검수 중 추가되었던 `navigator.locks` 2계층 분산 락, 쓰기 요청 사전 `GET /api/users/me` 왕복 검증, 마운트 소유권 레지스트리, `mypage/layout.tsx` 강제 동적 전환 등을 사용자 승인 하에 제거하고 2-7절의 설계 경계로 명확화함.
   - 경량화 직후 검수(`head 3c71557`)에서 확인된 실제 로컬 경합 4건(`MypageAuthGate` 초기 확인 중 타 탭 로그인 시 이전 계정 본문 노출 방지, 로그인 진행 중 후속 요청 `401`의 자동 Refresh 차단 및 로그인 완료 이벤트 보장, `POST /api/auth/refresh` 직접 호출 `401`의 `session-expired` 발행, 비불리언 `success` 필드 거부 및 `ApiResponseLoginResponse` 스키마 명칭 정합성)을 `80947df`에 반영함.
   - **최종 재검수(`head 80947df`) 참고 기록 (과잉 방어 방지를 위해 코드 미반영·문서 기록 유지):**
     - 로그아웃 요청 완료 전 밀리초 단위로 다른 로그인 요청이 중첩 시작된 뒤 후행 로그인만 실패하는 극단적 동시 조작 경합 시 `logged-out` 알림이 생략될 수 있음.
     - 첫 Refresh가 `503`/네트워크 일시 오류로 실패해 Single-flight Promise가 해제된 직후 지연 도착한 다른 요청의 `401`은 새 Refresh를 시도함(진행 중 Promise만 공유하고 일시 장애 후 복구를 허용하는 의도된 동작).
     - 내장 Mock Server Action 도중 취소 시 서버 메모리 토큰이 먼저 회전되는 점, `LoginResponse.data` 내부 필드 타입 변형 시 수용 가능성, `MypageAuthGate` 초기 일시 오류 상태에서 타 탭 로그인 알림 수신 시 안전을 위해 새로고침 안내로 전환되는 점은 비차단 참고 사항으로 남김.
