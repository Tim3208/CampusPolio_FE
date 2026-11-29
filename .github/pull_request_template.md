<!--
Tim3208 전용 Draft PR 템플릿 — 다른 팀원은 평소 방식대로 작업하거나 자유 형식으로 작성 가능.
Tim3208 작성 규칙:
- PR 본문 글은 반드시 Gemini 4 Neon이 작성. AGY Neon 사용 불가·타 앱 작업 시 `npm run pr:draft-prompt -- --copy`로 전달 문구를 생성해 Gemini 앱(Neon)에서 답변을 받아 `npm run pr:apply-body`로 반영.
- 문체는 `~했습니다`/`~합니다` 대신 `~함.`/`~됨.`·명사형 압축 간결체 사용.
- 해당 없는 섹션은 `해당 없음` 한 줄로 비움.
- 공개(Public) 저장소이므로 `.env.local` 값, OAuth 토큰, 세션 쿠키, 실제 학생 이메일·개인정보 기재 및 촬영 금지.
-->

## 1. 배경 및 목표 (Why)
- **PR 유형:** `[ ] 경량(문서·오타·10줄 이하)` / `[ ] 로직·API·설정` / `[ ] UI`
- **관련 이슈·설계 문서:** `#번호` / `docs/ai/...` (한 줄 요약)
- **배경:** (필요 배경 1-2줄, 간결체)

## 2. 수용 기준 및 검증 증빙 (Acceptance & Evidence)
- **검증 환경 라벨 (실제 실행 항목만 체크):**
  - `[ ]` 자동 검사 (`npx tsc --noEmit --incremental false`, `npm run lint`, `npm run test:analytics`, `npm run test:contract`, `npm run build`)
  - `[ ]` Storybook 검증 (`npm run test:storybook`, `npm run test:visual`, `npm run build-storybook`)
  - `[ ]` 로컬 Mock API (`NEXT_PUBLIC_USE_MOCK_API=true`, 실서버 동작 미검증)
  - `[ ]` 실제 백엔드 API / Google OAuth / 학교 메일 서버 확인
  - `[ ]` 실제 브라우저 반응형(PC·모바일)·키보드 조작 확인

### 수용 기준별 증빙
> 성공 경로뿐 아니라 빈 데이터·오류·중복 요청·취소 케이스 포함.

| # | 수용 기준 | 결과 | 증빙 (스크린샷·영상·스토리·로그·테스트) |
| --- | --- | --- | --- |
| 1 |  | PASS / 미확인 |  |

### 시각·동작 증빙
<!--
- UI 변경: `npm run pr:capture` + `npm run pr:evidence:upload`로 `pr-evidence` 브랜치에 올린 링크 첨부 (1440px / 390px, 기존 화면 개편 시 As-Is 포함).
- API·로직 변경: GIF 대신 요청·응답 텍스트 스니펫(토큰·이메일 등 민감값 마스킹) 및 테스트 로그 첨부.
- Public 저장소 주의: Mock/Storybook 화면 기본, 실제 학생 이메일·개인정보·토큰·쿠키 촬영 금지.
-->
해당 없음

### 흐름도 (Mermaid)
<!-- 인증·상태 전환·데이터 흐름 변경 시에만 1-2개 작성. -->
해당 없음

## 3. 핵심 변경 사항 (What)
<!-- 파일 나열 대신 사용자·화면·API 동작 변화 중심 3-5줄, 음슴체/명사형 -->
- 

## 4. 결정 사항 및 포기한 대안 (Decisions)
<!-- 사용자 최우선 검수 대상: 설계 판단과 포기한 대안, API 명세 차이 처리 근거 -->
- **결정:** 
- **포기한 대안:** 

## 5. 자동 지표 및 독립 Diff 감사 (Automated Checks & Audit)
<!-- `npm run pr:meta` 출력 표 삽입 -->

### Storybook·시각 회귀 요약 (UI 변경 시)
- **추가·갱신한 스토리:** 해당 없음
- **시각 기준(`test:visual`) 변경 여부:** 해당 없음

### 독립 Diff 감사
- **위험 경로 해당 여부:** 예 / 아니오
- **감사 주체 및 결과:** (별도 읽기 전용 세션 감사 코멘트 링크 또는 `해당 없음`)

## 6. 미확인 항목 및 되돌리는 방법 (Not Verified & Rollback)
- **미확인 항목:**
  - 
- **되돌리는 방법:**
  - `git revert -m 1 <merge-commit-sha>` (환경변수·시각 기준·API 계약 변경 포함 시 롤백 주의사항 명시)
