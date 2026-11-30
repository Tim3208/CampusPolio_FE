# JWT Access Token 자동 재발급 및 401 오류 코드 세분화 설계·구현 기록

작성일 2026-12-01 · 브랜치 `feat/auth-token-refresh` · 상태 **로컬 구현·자동화/Storybook 검증 완료 (실서버 통합 확인 대기)**

공통 규칙은 [AGENTS.md](../../AGENTS.md), 실행 및 검증 명령은 [README.md](../../README.md), 백엔드 명세는 [api.md](../../api.md)를 따른다. 본 문서는 백엔드로부터 전달받은 JWT 인증 401 세분화(`AUTH_REQUIRED`, `ACCESS_TOKEN_EXPIRED`, `ACCESS_TOKEN_INVALID`) 및 `POST /api/auth/refresh` 자동 재발급 요구사항에 맞춘 프론트엔드 설계와 검증 기준을 정리한다.

---

## 1. 목적 및 배경

백엔드의 HttpOnly 쿠키 기반 JWT 인증 구조에서 짧은 수명의 Access Token이 만료되었을 때 사용자가 작업 흐름(초안 작성, 프로필 저장, 이메일 인증, 마이페이지 진입 등)을 잃지 않도록 공통 API 클라이언트(`src/shared/api/client.ts`)에 자동 재발급 및 1회 재시도를 도입한다. 동시에 위조 토큰·비로그인 요청·Refresh Token 만료·일시적 네트워크/서버 장애를 명확히 구분하고, SSR 환경에서 다중 사용자 간 상태가 절대 섞이지 않도록 격리한다.

### 적용 파일 범위

| 계층 | 파일 | 역할 |
|---|---|---|
| `shared/config` | `src/shared/config/auth.ts`, `src/shared/config/index.ts` | `authApiPaths.refresh`(`"/api/auth/refresh"`), 인증 오류 코드 상수(`authErrorCodes`), Refresh 제외 경로 판별 및 401 코드 헬퍼 공개 |
| `shared/api` | `src/shared/api/auth-session.ts`, `src/shared/api/index.ts` | 브라우저 전용 경량 인증 세션 이벤트 구독/발행(`subscribeAuthSession`, `notifyAuthSessionAuthenticated`, `notifyAuthSessionCleared`) |
| `shared/api` | `src/shared/api/client.ts` | `401 ACCESS_TOKEN_EXPIRED` 감지, 브라우저 전용 Single-flight `POST /api/auth/refresh`, 최대 1회 재시도, Refresh `401` 및 로그아웃 시 인증 상태 초기화 알림, 비대상 경로·SSR·`AbortSignal`·스트림 가드 |
| `shared/api` | `src/shared/api/mock-auth.ts` | `NEXT_PUBLIC_USE_MOCK_API=true` 환경의 `POST /api/auth/refresh` 세션 회전 및 `mock-expired` 테스트 픽스처 지원 (기존 `UNAUTHORIZED` 호환 유지) |
| `widgets` / `features` | `src/widgets/header/ui/app-header.tsx`, `src/widgets/mypage/ui/mypage-auth-gate.tsx`, `src/features/project/project-editor/lib/editor-error.ts`, `src/features/project/project-editor/ui/project-editor-form.tsx` | 로그인 만료/로그아웃 이벤트 즉시 반영, 마이페이지 진입 시 일시 오류(5xx/네트워크)와 401 분리, 에디터 401 코드 호환 |
| 테스트·스토리 | `tests/contract/auth-token-refresh.test.mts`, `src/widgets/header/ui/app-header.stories.tsx`, `src/widgets/header/ui/app-header.story-helpers.ts` | 10대 필수 자동화 시나리오 검증 및 공통 헤더 토큰 갱신·세션 만료 UI 스토리 검증 |

> [!NOTE]
> 루트 [api.md](../../api.md)에는 이미 `POST /api/auth/login`, `POST /api/auth/refresh`, `POST /api/auth/logout` 경로와 기본 응답 스키마(`ApiResponseLoginResponse`, `ApiResponseVoid`)가 포함되어 있으므로 확정 스키마 변경 근거 없이 `api.md`를 임의 수정하지 않는다.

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

- **기존 `UNAUTHORIZED` 호환 전략:** 내장 Mock(`mock-auth.ts`의 무쿠키 `401 UNAUTHORIZED`), 기존 계약 테스트(`phase1-api-contract.test.mts`), 345개 Storybook MSW 핸들러는 `code: "UNAUTHORIZED"` 또는 코드 없는 `401`을 반환한다. 오직 `status === 401 && code === "ACCESS_TOKEN_EXPIRED"`일 때만 Refresh를 수행하므로 기존 테스트와 스토리가 회귀 없이 그대로 동작한다. 또한 프로젝트 에디터 등의 401 코드 판별 헬퍼(`isUnauthorizedAuthErrorCode`)는 `UNAUTHORIZED`, `AUTH_REQUIRED`, `ACCESS_TOKEN_EXPIRED`, `ACCESS_TOKEN_INVALID` 네 코드를 모두 인증 필요 코드로 인식한다.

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
3. **인증 및 계정 수명주기 엔드포인트 자동 재발급 제외 (pathname 기준):**
   - `new URL(path, "https://campus-polio.local").pathname`에서 끝 슬래시를 정규화한 뒤 다음 경로는 query string 유무와 무관하게 자동 재발급·자동 재전송 대상에서 제외한다:
     - `/api/auth/login`
     - `/api/auth/refresh`
     - `/api/auth/logout`
     - `DELETE /api/users/me` (비가역 회원탈퇴 수명주기 요청 — 만료 상태에서 백그라운드 자동 탈퇴 재전송을 막고 사용자에게 재확인/재시도를 요구함)
   - 반면 `/api/auth/email/send`, `/api/auth/email/verify`, `/api/auth/email/resend` 및 일반 리소스 `DELETE`(예: 첨부 파일 삭제)는 로그인된 사용자의 `accessToken`을 사용하는 작업이므로 만료 시 자동 재발급 대상에 포함한다.
4. **세션 세대·멀티탭 격리(`browserAuthEpoch`, `BroadcastChannel`, Web Locks, 사용자 ID 대조) 및 진행 중 Refresh 취소:**
   - 로그인(`POST /api/auth/login`), 로그아웃(`POST /api/auth/logout`), 회원탈퇴(`DELETE /api/users/me`), 그리고 Refresh `401` 세션 만료가 발생할 때마다 현재 탭의 `browserAuthEpoch`를 증가시키고 `activeBrowserRefreshAbortController.abort()`로 진행 중인 `POST /api/auth/refresh` 요청을 취소하며, `BroadcastChannel("campuspolio:auth-session")`로 같은 출처의 다른 탭에도 세대 전환 신호(토큰·개인정보 미포함)를 즉시 전파한다.
   - 멀티탭 동시성 경합을 막기 위해 Web Locks API(`navigator.locks` 지원 브라우저)로 로그인·로그아웃·탈퇴 수명주기 요청에는 `"exclusive"` 락을, 비-읽기 재시도 직전에는 `"shared"` 락과 매크로태스크 큐 비우기(`setTimeout(..., 0)`)를 적용하여 상대 탭의 쿠키 전환과 `BroadcastChannel` 메시지가 재전송 `fetch` 이전에 반드시 반영되게 한다.
   - 탭 간 동시 Refresh 조율(`remoteRefreshTrackers`)은 단일 전역 슬롯이 아니라 발신 `tabId`별 `Map`으로 추적하여, 3개 이상 탭 중 한 탭이 `503` 등으로 실패하더라도 다른 탭에서 진행 중인 정상 Refresh 완료 신호를 놓치지 않게 한다.
   - 또한 `GET /api/users/me`, `POST /api/auth/login`, `POST /api/auth/refresh` 응답의 숫자형 사용자 ID(`data.id`)를 메모리에서 대조하여, `BroadcastChannel`을 사용할 수 없는 환경에서 다른 컨텍스트가 계정을 바꿨더라도 `refreshedActorId !== actorBeforeRefresh`이면 즉시 세대를 전환해 이전 계정의 요청이 새 계정으로 재전송되는 현상을 이중 차단한다.
   - 같은 `browserAuthEpoch` 안에서 동시에 출발한 요청 중 두 번째 `401`이 첫 Refresh `200` 완료 직후 도착하면 `completedBrowserRefreshSeq > refreshSeqAtStart`로 중복 Refresh 없이 1회만 재시도하고, 반대로 첫 Refresh가 `401`로 실패해 세대가 이미 증가한 경우에는 뒤늦게 도착한 구 세대 `401`이 중복 Refresh나 중복 만료 이벤트를 일으키지 않게 차단한다.
   - `success` 필드가 없는 비정상 HTTP 오류(예: `401 {"code":"ACCESS_TOKEN_EXPIRED"}`)에서도 최상위 `code`·`message`를 보존하고, `POST /api/auth/refresh`의 HTTP `200` 응답은 `204` 또는 명시적 `success: true` wrapper가 없으면 형식 오류(`ApiError`)로 거부한다. 내장 Mock의 Server Action 경로에서도 취소 신호(`signal.aborted`)와 세대 일치 여부를 확인한 뒤에만 브라우저 쿠키를 갱신한다.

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
     - **`MypageAuthGate` (`src/widgets/mypage/ui/mypage-auth-gate.tsx`):** 초기 사용자 확인 시 `accessToken`이 만료되어 있으면 자동 Refresh 후 정상 진입하며, SSR 단계에서 만료로 비어 있던 서버 데이터를 채우기 위해 `router.refresh()`를 함께 호출한다. 초기 확인 중 최종 `401` 또는 명시적 로그아웃(`reason === "logged-out"`) 시에는 진행 중 조회 시퀀스를 무효화하고 본문을 닫은 뒤 `/login?next=...`로 이동한다. 이미 본문이 열린 상태(`allowed`)에서 화면 내 저장 도중 Refresh `401`(`reason === "session-expired"`)이 발생하면 `ProfileSettingsForm` 등의 작성 중 입력과 오류 안내가 유실되지 않도록 본문을 유지한 채 상단에 재로그인 안내 배너(`다시 로그인하기` 링크)를 표시한다. 반면 다른 탭에서 **다른 계정으로 전환**(`authenticated` 이벤트의 `actorId`가 기존 확인된 사용자 ID와 불일치)된 경우에는 이전 계정의 SSR `children`이 재노출되거나 새 계정 쿠키로 저장되지 않도록 본문을 즉시 언마운트하고 `"로그인 계정이 변경되었습니다"` 안내 및 `"새 계정으로 불러오기"` 전환 화면을 표시한다. `5xx`/네트워크 오류 시에는 일시 오류 안내와 `"다시 시도"` 버튼을 표시한다.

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
| 계약 및 인증/Refresh 자동화 테스트 | `npm run test:contract` | **통과 (`16/16`)** — `auth-token-refresh.test.mts` 6개 통합 스위트(정상 로그인·쿠키 요청, `ACCESS_TOKEN_EXPIRED` 자동 Refresh 및 GET/JSON/`FormData`/`204` 1회 재시도, 무-`success` 401 코드 보존 및 비JSON(HTML)·배열·비불리언 `success` Refresh 200 거부·선택 필드 생략 호환, `ReadableStream` 재시도 제외, 동시 요청 Single-flight 및 지연 도착 동시 401의 중복 Refresh·중복 만료 이벤트 방지, `ACCESS_TOKEN_INVALID`·`AUTH_REQUIRED`·`UNAUTHORIZED`·무코드 401 비재발급, 에디터 4개 코드 매핑, Refresh `401` 단일 초기화 이벤트 발행 및 Refresh 네트워크/`503` 미초기화 전파, 인증 경로 쿼리/슬래시 제외·재시도 후 재차 401 중단·`AbortSignal` 개별/사전 취소·로그아웃 시 진행 중 Refresh 즉시 `abort`·동일 탭/멀티탭 `BroadcastChannel`/Web Locks/응답 사용자 ID 불일치 시 이전 계정 쓰기·탈퇴·학교 이메일 인증 전송 차단, SSR 다중 요청 격리 및 내장 Mock 세션 회전·`mock-other` 대학 인증 상태 보존·취소된 Mock 요청 쿠키 미변경) + 기존 계약 테스트 `10/10` 통과 |
| 방문 분석 단위 테스트 | `npm run test:analytics` | **통과 (`11/11`)** |
| 프로덕션 앱 빌드 | `npm run build` | **통과 (`exit 0`, Next.js 16.4.6 Turbopack)** |
| Storybook 기능·접근성(`a11y: error`) | `npm run test:storybook` | **통과 (`32개 파일 · 361/361 스토리`)** — `AppHeader`(재발급 성공·세션 만료 초기화·일시 장애 로그인 보존 포함 12개), `MypageAuthGate`(재발급 진입 및 `router.refresh()` SSR 복구·초기 Refresh 401 이동·503 복구 재시도·진입 후 세션 만료 시 입력 보존 및 배너 안내·멀티탭 타 계정 전환 시 폼 초기화·명시적 로그아웃 즉시 이동 신규 6개), `ProjectEditorForm`/`ProjectEditorPage`(세분화 인증 코드 복귀 및 파일 목록 자동 재발급 추가) 포함 전수 통과 |
| Storybook 시각 회귀 | `npm run test:visual` | **통과 (`10개 파일 · 12/12 기준 화면`)** |

### 4-2. 실서버 통합 확인 체크리스트 (Mock/단위 검증과 별도)

로컬 자동화 및 MSW/내장 Mock 테스트는 클라이언트 상태 전이와 HTTP 계약 분기를 검증하며, 실제 백엔드 서버의 HttpOnly 쿠키 속성(`Domain`, `Path`, `SameSite`, `Secure`, `Max-Age`)과 Next.js `/api/*` rewrite 경유 `Set-Cookie` 전달은 실서버 연결 환경(`NEXT_PUBLIC_USE_MOCK_API=false`)에서 별도로 확인해야 한다.

- [ ] `POST /api/auth/login` 성공 시 브라우저 DevTools Application 쿠키 목록에 `accessToken`, `refreshToken`이 `HttpOnly`로 저장되는지 확인
- [ ] `accessToken` 만료 후 보호 API 호출 시 백엔드가 HTTP `401` + `code: "ACCESS_TOKEN_EXPIRED"`를 반환하고, 이어진 `POST /api/auth/refresh` 응답의 `Set-Cookie`가 Next.js rewrite를 거쳐 브라우저 쿠키를 실제 갱신하는지 확인
- [ ] Refresh Token 만료·폐기 상태에서 `POST /api/auth/refresh`가 HTTP `401`을 반환하고 공통 헤더·보호 화면이 의도대로 비로그인 상태로 전환되는지 확인
- [ ] `POST /api/auth/logout` 호출 시 서버 Refresh Token 폐기 및 두 쿠키 삭제(`Max-Age=0`)가 정상 반영되는지 확인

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
3. **3차 독립 재검수 (`head 45bef97`, 판정: `BLOCK` → 반영 완료):**
   - **P0 (반영 완료):**
     - `POST /api/auth/refresh` 응답에서 `ApiResponseLoginResponse.data.id`(양수 사용자 ID)를 필수로 검증(`204`·무-ID `200` 거부)하고, 비-읽기 요청(`POST`·`PATCH`·`PUT`·`DELETE`)은 요청 시작 전 확인된 사용자 ID(`actorIdAtStart`)와 재발급 후 사용자 ID가 일치할 때만 재전송하도록 보강함(탈퇴 요청 시작 전 사용자 ID 스냅샷 및 SSR 초기 사용자 ID 시드 포함).
     - `MypageAuthGate`가 `authenticated` 이벤트 수신 시 이전 사용자 ID와 다른 계정(또는 미확인 주체)이면 하위 폼 트리를 즉시 폐기·재마운트하고 `router.refresh()`로 새 계정 데이터를 다시 조회하도록 수정함.
   - **P1 (함께 반영):**
     - 탭 간 `refresh-start`·`refresh-succeeded`·`refresh-failed` 조율을 추가해 동시 탭 Refresh Token 회전 경합 `401`을 복구함.
     - `MypageAuthGate` 초기 진입에서 브라우저 토큰 재발급으로 복구된 경우 `router.refresh()`를 호출해 SSR 단계에서 만료로 실패했던 마이페이지 데이터를 자동 갱신함.
     - `isUnauthorizedStatusOrCode`로 `5xx` 등 비-401 HTTP 상태에 인증 코드 문자열이 섞여도 로그인 만료로 오판하지 않게 분리함.
     - Mock 수명주기 요청에서도 `browserAuthEpoch === mockEpochAtStart` 및 최신 세대 일치 시에만 쿠키와 완료 이벤트를 반영함.
4. **4차 독립 재검수 (`head 3e8c687`, 판정: `BLOCK` → 반영 완료):**
   - **P0/P1 (`BLOCK` 항목 반영 완료):**
     - 다른 탭에서 계정을 전환(`A -> B`)했을 때 `MypageAuthGate`가 이전 계정의 SSR `children` prop을 그대로 재마운트하던 문제를 수정하여, 타 계정 전환 시 이전 본문을 즉시 언마운트하고 `"로그인 계정이 변경되었습니다"` 전환 안내 화면(`account-switched`)을 표시하도록 변경함.
     - 비가역 계정 수명주기 요청인 회원탈퇴(`DELETE /api/users/me`)를 자동 Refresh·자동 재전송 대상에서 제외하고, Web Locks(`navigator.locks`) `"exclusive"`/`"shared"` 조율과 매크로태스크 큐 비우기를 추가해 탭 간 로그인 쿠키 전환 시 구 계정 쓰기 재전송 경쟁 구간을 차단함.
     - 탭 간 Refresh 추적기를 단일 변수에서 `tabId`별 `Map`(`remoteRefreshTrackers`)으로 전환하여 3개 이상 탭 중 일부 탭의 `503` 실패가 다른 정상 탭의 Refresh 완료 신호 대기를 조기 해제하지 않도록 수정함.
   - **비차단 참고·후속 기록 항목 (`WARN`, 현 범위에서는 코드 변경 없이 기록 유지):**
     - `NEXT_PUBLIC_USE_MOCK_API=true` 개발용 내장 Mock에서 브라우저가 Server Action(`executeMockServerApiRequest`)을 호출하는 도중 클라이언트 `AbortSignal`이 취소되면, 브라우저 `document.cookie` 반영은 차단되지만 이미 출발한 개발 서버 프로세스 메모리의 Mock 세션 맵 회전 자체는 선반영될 수 있음(실제 프로덕션/백엔드 API 경로와는 무관한 로컬 Mock 한계).
     - SSR 직접 진입(`/projects/new`, `/projects/[projectId]/edit` 최초 요청 시 이미 `accessToken`이 만료된 경우)은 Server Component가 브라우저로 `Set-Cookie`를 전달할 수 없는 Next.js 구조상 기존대로 `/login?next=...`로 이동하며, 무중단 SSR 갱신이 필요할 경우 추후 Next.js Proxy/Middleware 계층에서 별도 과제로 다룬다.
5. **5차 독립 재검수 (`head 2ab6ddb`, 판정: `BLOCK` → 반영 완료):**
   - **P0 (`BLOCK` 항목 반영 완료):**
     - `BroadcastChannel` 미지원·지연 환경에서도 비-읽기 요청(`POST`·`PATCH`·`PUT`·`DELETE`)을 재전송하기 직전에 공유 잠금(`shared` Web Lock) 내부에서 `GET /api/users/me`를 직접 호출해 현재 브라우저 쿠키의 실제 사용자 ID(`liveCookieActorId`)를 서버 기준으로 재검증하도록 보강함.
     - `ProjectEditorForm`에서 초기 작성자(`initialUser.id`)가 전달된 경우 초안 생성·저장·발행·파일 업로드·파일 삭제 실행 전에 `verifyActiveBrowserSessionActor(initialUser.id)`로 현재 세션 사용자 일치 여부를 검증하여, 다른 탭에서 계정이 바뀐 뒤 이전 계정의 작성 내용이 새 계정 소유로 저장되지 않도록 차단함(`ProjectEditorPage` 스토리 추가).
     - `src/app/mypage/layout.tsx`에서 SSR 시점의 사용자 ID(`initialUserId`)를 `MypageAuthGate`에 전달하고, `MypageAuthGate`가 SSR 소유자 기준 ID(`expectedOwnerIdRef`)를 덮어쓰지 않고 고정(`accountSwitchedLockedRef`)하도록 수정하여 SSR과 브라우저 `/api/users/me` 사이 계정 불일치나 계정 전환 후 경로 이동 시에도 이전 계정 SSR 본문이 절대 노출되지 않게 차단함(`MypageAuthGate` 스토리 보강).
   - **비차단 참고·후속 기록 항목 (`WARN`, 사용자 지침에 따라 코드 변경 없이 기록 유지):**
     - 멀티탭 Refresh Token 회전 경합 시 상대 탭 완료 신호 대기 시간(`REMOTE_REFRESH_WAIT_TIMEOUT_MS = 3000ms`)을 초과할 정도로 백엔드 응답이 극단적으로 지연되는 경우 세션 만료로 처리될 수 있음.
     - 로그인·로그아웃 요청 시작 시 진행 중 Refresh 차단을 위해 세대를 먼저 전환하므로, 만약 로그아웃 API 자체가 `5xx`로 실패한 직후에는 다음 `/api/users/me` 조회가 성공하기 전까지 기존 화면의 만료된 쓰기 요청이 자동 재발급 대신 `401` 안내를 표시함.
     - 프론트엔드는 계정 혼선 방지를 위해 `POST /api/auth/refresh` 성공 응답에 `success: true`와 양의 안전 정수 `data.id`가 포함될 것을 요구하므로, 백엔드 OpenAPI 스키마(`api.md`의 `ApiResponseLoginResponse` / `LoginResponse`)에서도 해당 필수성과 범위를 계속 유지해야 함.
     - 개발·테스트 전용 픽스처 쿠키 `accessToken=mock-expired`는 반복 시뮬레이션을 위해 항상 사용자 `1`의 만료 토큰으로 해석되도록 고정되어 있음(실제 동적 세션 토큰 `mock-sess-*`는 로그아웃·회전 시 폐기 목록이 정상 적용됨).
6. **6차 독립 재검수 (`head 0d60bb5`, 판정: `BLOCK` → 반영 완료):**
   - **P0 (`BLOCK` 항목 반영 완료):**
     - `src/app/mypage/layout.tsx`의 초기 상태를 `authenticated`·`unauthenticated`·`unverified` 3단계(`initialSsrAuthState`)로 분리하고, `MypageAuthGate`는 SSR 소유자가 미확정(`unauthenticated`/`unverified`)일 때 `router.refresh()`로 서버 소유자가 확정되기 전까지 기존 `children`을 절대 열지 않도록 변경함. 또한 `logged-out` 이벤트에서도 현재 `children`의 소유자 기준 ID(`expectedOwnerIdRef`)를 영구 보존함.
     - `ProjectEditorForm`의 소유자 검증과 쓰기 요청(`createProjectDraft`, `updateProject`, `publishProject`, 파일 업로드·삭제) 전체를 `runWithVerifiedBrowserSessionActor`의 단일 참조 횟수 기반 공유 잠금(`shared` Web Lock)으로 묶어 `/api/users/me` 응답과 첫 쓰기 전송 사이에 타 탭 로그인이 끼어드는 TOCTOU 구간을 제거함.
     - Web Locks API(`navigator.locks`) 미지원 환경에서는 잠금 없는 쓰기 자동 재시도를 허용하지 않도록 차단하고(읽기 전용 `GET`/`HEAD`만 허용), 지원 환경에서는 공유·배타 잠금 직렬화를 강제함.
   - **비차단 참고·후속 기록 항목 (`WARN`, 사용자 지침에 따라 코드 변경 없이 기록 유지):**
     - 두 탭이 서로의 `refresh-start` 브로드캐스트가 도달하기 전 동시에 만료 응답을 처리해 둘 다 Refresh를 보냈고 패배한 요청의 `401`이 상대 탭의 `refresh-start` 수신보다 먼저 도착하는 극단적 순서에서는 세션 만료가 전파될 수 있음.
     - `POST /api/auth/refresh` 응답의 `success: true` 및 양의 안전 정수 `data.id` 필드는 계정 대조를 위해 필수 검증하므로 백엔드 응답 계약(`ApiResponseLoginResponse`)에서 동일하게 유지되어야 함.
7. **7차 독립 재검수 (`head 375a054`, 판정: `BLOCK` → 반영 완료):**
   - **P0/P1 (`BLOCK` 항목 및 연관 `WARN` 반영 완료):**
     - `MypageAuthGate` 및 `ProjectEditorForm` 마운트 시 `registerMountedScreenOwner(userId)`로 현재 화면 소유자를 공통 클라이언트에 고정 등록하여, 프로필 설정(`ProfileSettingsForm`) 등 하위 컴포넌트의 **첫 번째 쓰기 요청**도 `BroadcastChannel` 신호 도착 여부와 무관하게 전송 전 `/api/users/me` 실쿠키 주체 검증을 거치도록 보강함(`SilentCookieSwitchBlocksFirstProfileSave` 스토리 추가).
     - Web Locks를 `Lifecycle` 잠금과 `Refresh` 잠금의 2단계 고정 계층(`Lifecycle -> Refresh`)으로 분리하여, 로그인·로그아웃·탈퇴 실행 중에는 `POST /api/auth/refresh`가 시작될 수 없고 멀티탭 동시 `POST /api/auth/refresh`도 직렬화되도록 수정함.
     - 수명주기 요청(`login`·`logout`·`withdraw`) 대기열이 잠금 획득 전에 `browserAuthEpoch`를 올려 선행 로그인의 완료 이벤트를 누락시키던 문제를 수정하여, 잠금을 실제로 획득한 순서대로 세대 전환과 완료 이벤트를 발행하고 로그아웃 `5xx` 실패 시 이전 사용자 ID를 보존하도록 보강함.
     - `MypageAuthGate`에서 `router.refresh()` 이후에도 새 `initialSsrAuthState` 객체가 여전히 `unverified`인 경우 효과 재실행으로 일시 오류 화면(`temporary-error`)으로 전환되게 하고, Web Locks 미지원 환경에서도 유효 세션의 첫 쓰기는 정상 동작하도록 정리함.
8. **8차 독립 재검수 (`head 258a526`, 판정: `BLOCK` → 반영 완료):**
   - **P0/P1 (`BLOCK` 항목 및 연관 `WARN` 반영 완료):**
     - Web Locks 미지원 환경에서 잠금 없이 소유자 조회 후 첫 쓰기를 수행하던 우회 분기(`allowUnlockedFallback`)를 제거하여, 공유 잠금을 획득할 수 없는 비표준 환경에서는 소유자 구속 쓰기와 쓰기 자동 재시도를 모두 `401`로 차단함(모던 브라우저 Chrome·Edge·Firefox·Safari는 Web Locks 기본 지원, 미지원 환경 제약은 비차단 사항으로 기록).
     - `MypageAuthGate`에 렌더 단계 상태(`committedOwnerId`) 기반 즉시 가드(`hasRenderTimeSsrOwnerConflict`·`isSsrUnverified`)를 추가하여, 이미 `allowed`인 상태에서 타 계정 또는 `unverified` SSR props와 새 `children`이 전달되더라도 `useEffect` 실행 전 첫 렌더 프레임부터 새 본문 마운트를 즉시 차단함.
     - 이미 검증된 본문이 열린(`allowed`) 마이페이지에서 경로·props 변경에 따른 재확인 조회가 일시적인 `5xx`/네트워크 오류로 실패할 때 하위 폼을 `temporary-error`로 언마운트하지 않고 입력 중인 변경사항을 보존하도록 보강함(`AllowedGatePreservesDraftOnTransient503AndBlocksSwitchedSsrProps` 스토리 추가).
     - 쓰기 재시도 직전 `GET /api/users/me`가 `401`을 반환할 때는 쓰기 재전송만 차단하고 `session-expired` 전역 이벤트는 Refresh API `401`에서만 발행하도록 일관성을 맞춤.
9. **9차 독립 재검수 (`head 18e5d59`, 판정: `BLOCK` → 반영 완료):**
   - **P0/P1 (`BLOCK` 항목 및 연관 `WARN` 반영 완료):**
     - Next.js App Router가 `/mypage/*` 하위 라우트 이동 시 상위 `Layout`을 재실행하지 않고 기존 `initialSsrAuthState`를 유지한 채 새 하위 `children`만 전달하는 특성을 반영하여, `MypageAuthGate`에 `verifiedPathname` 상태를 도입함. 하위 경로(`pathname`)가 바뀌면 해당 경로에 대한 브라우저 소유자 재확인이 완료되기 전까지 첫 렌더부터 새 하위 본문 마운트를 보류하며, 동일 하위 경로에서의 일시 `5xx`는 기존 입력 보존을 그대로 유지함(`ChildRouteNavigationWithReusedLayoutBlocksSwitchedAccountChildren` 스토리 추가).
     - `DELETE /api/users/me`(회원탈퇴) 호출 시 배타 잠금 내부에서 전송 직전 `GET /api/users/me`로 현재 쿠키 소유자와 요청 화면 소유자를 대조해, 다른 계정 쿠키로 바뀐 상태에서는 최초 `DELETE` 요청 자체가 전송되지 않도록 차단함.
     - 호출 전 이미 취소된(`signal.aborted`) 수명주기 요청이 진행 중인 공용 Refresh를 취소하지 않도록 선행 검사하고, Refresh가 HTTP `200` + `success: false` 비정상 본문을 반환할 때는 비-401 응답에 인증 코드를 실어 보내지 않도록 일관화함.
10. **10차 독립 재검수 (`head cbd708d`, 판정: `BLOCK` → 반영 완료):**
   - **P1 (`BLOCK` 항목 및 연관 `WARN` 반영 완료):**
     - Web Locks 미지원 환경에서는 회원탈퇴(`DELETE /api/users/me`) 역시 잠금 없는 소유자 확인·삭제 분리 전송이 일어나지 않도록 `401`로 차단함.
     - `MypageAuthGate`의 인증 이벤트 구독 분기 기준을 단순 `gateState === "allowed"`가 아니라 실제 현재 경로 본문 가시 여부(`gateState === "allowed" && !isSsrUnverified && verifiedPathname === pathname`)로 정밀화하여, 하위 경로 전환 검증 도중 세션 만료나 동일 계정 인증 이벤트가 발생했을 때 확인 화면에 고착되지 않고 즉시 로그인 이동·재조회가 수행되도록 수정함.
     - `withCrossTabRefreshAuthLock`에서 `ifAvailable: true`로 선행 탭과의 Refresh 배타 잠금 경합 여부(`contended`)를 감지하여, `BroadcastChannel`이 없거나 지연된 환경에서도 선행 탭 잠금 해제 직후 `/api/users/me` 확인으로 쿠키가 이미 갱신되었다면 중복 `POST /api/auth/refresh` 호출을 생략함.
     - Refresh가 HTTP `200` + `{ success: false, code: "AUTH_REQUIRED" }` 비정상 본문을 반환할 때 `ApiError` 생성자의 `response` 인자에서도 비-401 응답의 코드 복원이 일어나지 않도록 차단함.
11. **11차 독립 재검수 (`head af4d834`, 판정: `BLOCK` → 반영 완료):**
    - **P0/P1 (`BLOCK` 항목 반영 완료):**
      - 회원탈퇴(`DELETE /api/users/me`) 요청 시 배타 잠금 대기 전 호출 시점의 소유자(`withdrawExpectedOwnerAtCall`)와 세대(`withdrawCallEpoch`)를 즉시 스냅샷으로 고정하여, 잠금 대기 도중 이전 화면 언마운트 및 타 계정 로그인이 완료되더라도 새 계정으로 탈퇴가 전송되지 않도록 원천 차단함.
      - `MypageAuthGate`가 동일 하위 경로에서 검증 완료된 `children` 스냅샷(`committedRouteSnapshot`)을 보관하도록 개선하여, 같은 설정 화면에서 SSR `/api/users/me`만 일시 실패(`unverified`)하더라도 새로 전달된 미검증 `children`은 노출하지 않으면서 기존 마운트된 폼과 사용자 입력은 언마운트 없이 그대로 보존함.
      - Refresh 배타 잠금 경합 해제 직후 확인용 `GET /api/users/me`가 `AUTH_REQUIRED` 등 `401`을 반환할 때는 아직 Refresh Token 유효성을 확인하기 전이므로 `session-expired`를 조기 발행하지 않고 `POST /api/auth/refresh`로 정상 진입하도록 수정함.
    - **비차단 참고·후속 기록 항목 (`WARN`, 사용자 지침에 따라 코드 변경 없이 기록 유지):**
      - 선행 탭이 이미 Refresh 잠금을 해제한 뒤 `BroadcastChannel` 신호보다 다른 탭의 지연된 구 `401`이 먼저 처리되는 희소 타이밍에는 후행 탭도 `POST /api/auth/refresh`를 1회 더 호출할 수 있음.
      - `POST /api/auth/refresh` 성공 판정에 `success: true` 및 양의 안전 정수 `data.id`를 요구하므로 백엔드 응답 계약(`ApiResponseLoginResponse`)에서 해당 필드가 항상 포함되는지 실서버 통합 시 함께 확인한다.
12. **12차 독립 재검수 (`head eaf9c08`, 판정: `BLOCK` → 반영 완료):**
    - **P1 (`BLOCK` 항목 반영 완료):**
      - 요청 진행 중 인증 세대(`browserAuthEpoch`)가 바뀐 경우 이전 세대의 성공 응답을 호출자에게 그대로 반환하지 않고, 읽기 요청(`GET`/`HEAD`)은 최신 세대 쿠키로 1회 재조회한 응답을 반환하며 상태 변경 요청은 `401`로 중단하여 이메일 인증 화면(`VerifyEmailPage`) 등에 이전 계정 데이터가 반영되지 않게 차단함.
      - 상대 탭의 `refresh-succeeded` 메시지 수신 시 해당 `tabId`의 활성 추적기 존재 여부와 시작 세대(`epochAtStart === browserAuthEpoch`) 일치를 확인하여, 계정 전환 이후 뒤늦게 도착한 이전 세션의 재발급 완료 신호를 무시함.
      - `POST /api/auth/refresh` 응답 검증을 [api.md](../../api.md) 스키마(`ApiResponseLoginResponse`, `LoginResponse.id: int64`)와 완전히 정합시켜 모든 JSON 정수형 `id`(`Number.isInteger`)와 `success`/`data`/`id` 생략 응답(`204` 포함)을 수용하고, `data.id` 생략 시 `/api/users/me` 보조 조회로 계정 일치를 확인한 뒤 원래 요청을 정상 재시도함.
    - **비차단 참고·후속 기록 항목 (`WARN`, 사용자 지침에 따라 코드 변경 없이 기록 유지):**
      - Web Locks API를 지원하지 않는 비표준 브라우저 환경에서는 교차 탭 원자성 보장을 위해 보호 화면의 소유자 구속 쓰기 및 만료 쓰기 자동 재시도가 `401`로 제한됨(일반 Chrome·Edge·Firefox·Safari는 기본 지원).
      - 마이페이지 초기 진입 시 SSR 소유자 미확정 상태에서 `router.refresh()` 호출 후 서버 응답 자체가 영구 미도달하는 극단적 장애에서는 확인 화면이 유지됨.
13. **13차 독립 재검수 (`head 4129f91`, 판정: `BLOCK` → 반영 완료):**
    - **P0/P1 (`BLOCK` 항목 및 연관 `WARN` 반영 완료):**
      - JavaScript 안전 정수 범위(`Number.MAX_SAFE_INTEGER`)를 넘는 `int64` 값에서 서로 다른 두 계정 ID가 같은 `number`로 반올림되어 동일인으로 오판될 수 있는 문제를 막기 위해, 주체 일치 증명용 ID는 양의 안전 정수(`Number.isSafeInteger(id) && id > 0`)만 인정하도록 복원함(범위 밖/누락 ID가 포함된 Refresh 응답에서도 읽기 요청 재시도는 차단하지 않음).
      - Refresh가 `204` 또는 `data.id` 생략 `200`으로 성공한 뒤 보조 조회한 `GET /api/users/me`에서 `401`이 반환된 경우를 Refresh 자체의 `401`(`didRefreshEndpointReturn401`)과 분리하여 `session-expired`가 오발행되지 않도록 수정함.
      - 요청 진행 중 인증 세대가 변경되었을 때 추가 네트워크 호출(3회 전송)이나 타 계정 응답 반환 없이 즉시 예외(비로그인 전환 시 `401`, 타 계정 전환 시 `409`)로 폐기하여 최대 1회 재시도 원칙과 계정 격리를 동시에 보장함.
      - Refresh `200` 응답에서 배열이나 문자열 `success` 등 비정상 본문을 형식 오류로 거부하도록 보강함.
14. **14차 독립 재검수 (`head 3985fcf`, 판정: `BLOCK` → 반영 완료):**
    - **P0/P1 (`BLOCK` 항목 및 문서 정합 반영 완료):**
      - `registerMountedScreenOwner` 및 `runWithVerifiedBrowserSessionActor`에 안전 정수 범위를 벗어난 숫자형 사용자 ID가 전달될 때 검증을 생략(fail-open)하지 않고 즉시 `401`로 차단(fail-closed)하도록 수정함.
      - 학교 이메일 인증 요청(`/api/auth/email/*?userId=...`)에서도 쿼리의 `userId`를 소유자 기준으로 추출·강제하여 계정 전환 후 이전 계정의 이메일·인증번호가 새 계정 세션으로 전송되거나 재시도되지 않도록 차단함.
      - Refresh가 `204` 등 무-ID 2xx로 성공한 뒤 보조 `/api/users/me`가 `401`을 반환할 때는 `status: 502`로 변환하고, 열린 마이페이지에서도 재확인 `401` 발생 시 본문을 닫지 않고 상단 만료 배너를 표시해 입력 유실을 방지함.
      - 로그인 응답에 `data.id`가 생략된 경우 보조 `/api/users/me` 조회로 사용자 ID를 보완하며, `MypageAuthGate`도 `actorId`가 없는 `authenticated` 이벤트에서는 본문을 즉시 잠그지 않고 `/api/users/me` 재조회로 동일 계정 여부를 확인하도록 보강함.
15. **15차 최종 독립 재검수:** 아래 검증 통과 후 최종 판정을 기록한다.
