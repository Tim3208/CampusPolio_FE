# Draft PR 작업 및 검수 안내 (`Tim3208` 전용)

이 문서는 `Tim3208` 본인 작업에서 에이전트가 완료한 결과를 **feature 브랜치 → Draft PR → 사용자 검수 후 병합** 흐름으로 운영하기 위한 기준을 정의한다. 다른 팀원의 기존 작업 방식에는 적용하지 않는다.

## 1. 적용 범위와 기본 원칙

- **적용 대상:** GitHub `Tim3208` 본인 작업 전용. 다른 팀원은 기존 작업 방식과 자유 형식 PR을 유지한다.
- **브랜치·병합 원칙:** `Tim3208` 작업은 `main`에 직접 push하지 않고 feature 브랜치에서 `main` 대상 Draft PR을 연다. `main` 직접 push와 PR의 `Ready for review` 전환·병합은 사용자 검수·요청 시에만 수행한다.
- **기존 CI와의 역할 분담:** 기존 [Storybook PR checks](../../.github/workflows/storybook.yml)(타입·린트·analytics 테스트·Storybook 기능/시각 회귀·정적 Storybook·Next.js 빌드)는 그대로 유지한다. [PR 증빙 도구](../../scripts/pr-evidence/README.md)는 단언(assert) 없는 검수 패키지 생성·촬영·독립 Diff 감사 보조 도구다.
- **공개(Public) 저장소 보안:** `Tim3208/CampusPolio_FE`는 공개 저장소다. `.env.local` 값, OAuth 토큰, 세션 쿠키, 실제 학생 이메일·개인정보가 포함된 화면이나 로그는 PR 본문·코멘트·`pr-evidence` 브랜치에 절대 올리지 않는다.

## 2. 표준 작업 흐름

1. **브랜치 작업 및 검증:** feature 브랜치에서 작업하고 변경 범위에 맞는 검증(`npx tsc --noEmit --incremental false`, `npm run lint`, `npm run test:analytics`, `npm run test:storybook`, `npm run test:visual`, `npm run build` 등)을 실행한다.
2. **메타·위험 경로 집계:** `npm run pr:meta`로 권장 PR 티어, 변경 규모, 위험 경로 접촉 여부, 테스트·스토리 변화를 수집한다.
3. **변경 유형별 증빙 준비:** 아래 3절 기준에 따라 필요한 스크린샷·로그·스니펫을 준비한다. UI 증빙은 `npm run pr:capture`로 촬영하고 `npm run pr:evidence:upload`로 `pr-evidence` 브랜치에 올린다.
4. **Draft PR 생성 및 본문 작성 (Gemini 4 Neon 전담 · 2층 구조):**
   - **2층 구조 원칙:** PR 최상단에는 코드·파일명·영문 약어를 배제한 **`0. 한눈에 보기 (검수자 요약)`**(머지 판단 신호·달라진 점·이번에 내린 선택·아직 못 확인한 것)과 **`시각·동작 증빙`**을 항상 펼쳐 두고, 개발자·AI 참고용 `1-6절 기술 상세`는 `<details>` 태그로 접어 둔다.
   - **채팅 최종 보고 연계:** 에이전트가 작업 완료 후 채팅창에 결과를 보고할 때도 최상단에 일상어 `한눈에 보기`(3-4줄)를 먼저 제시하고, 파일 링크·검증 명령·감사 상세는 아래 구분선 이후로 내린다.
   - **경로 A (Antigravity Gemini 4 Neon 세션):** [PR 템플릿](../../.github/pull_request_template.md)과 `npm run pr:meta` 결과를 바탕으로 음슴체/명사형 간결체(`~함.`/`~됨.`)로 직접 Draft PR 본문을 작성해 `gh pr create --draft`로 올린다.
   - **경로 B (Antigravity 사용량 부족 또는 Claude Code·Codex 등 타 앱 작업):**
     ```sh
     npm run pr:draft-prompt -- --copy --notes "수용 기준/검증 메모"
     # Gemini 앱(Neon)에 붙여넣고 답변 복사
     npm run pr:apply-body -- --title "feat(scope): 요약" --from-clipboard
     # 기존 PR 갱신 시:
     npm run pr:apply-body -- --pr <PR번호> --from-clipboard
     ```
5. **독립 Diff 감사 (위험 경로 접촉 시 필수):** `npm run pr:meta`가 위험 경로 접촉을 표시하면 `npm run pr:audit`으로 별도 읽기 전용 세션 감사를 실행해 PR 코멘트에 등록한다.
6. **사용자 검수 및 병합:** 사용자가 PR 본문, 증빙, CI 결과, 감사 코멘트를 검수한 뒤 `Ready for review` 전환 및 병합한다.

## 3. 변경 유형별 3티어 차등 증빙

| PR 유형 | 판정 기준 | 필수 증빙 |
| --- | --- | --- |
| **경량** | 문서 전용 또는 위험 경로·UI 변경 없는 10줄 이하 수정 | 자동 검사 결과와 짧은 요약 |
| **로직·API·설정** | API 연동, 상태/유틸 로직, 설정·CI 변경 (UI 화면 변경 없음) | 관련 테스트 로그, 요청·응답 텍스트 스니펫(토큰·이메일 등 민감값 마스킹), 흐름 변경 시 Mermaid 1-2개 |
| **UI** | `src/app`, `src/widgets`, `src/features`, `src/shared/ui`, CSS 또는 `*.stories.tsx` 변경 | PC(`1440px`)·모바일(`390px`) To-Be 스크린샷(기존 화면 개편 시 As-Is 포함), 필요 시 전환 영상(`.webm`), Storybook·시각 기준 요약 |

- 큰 변경의 수용 기준 표에는 성공 경로뿐 아니라 **빈 데이터·오류·중복 요청·취소** 케이스를 함께 기록한다.
- PR 본문 2절의 검증 환경 라벨은 실제 실행한 항목만 체크하며, Mock/Storybook 확인과 실제 백엔드·OAuth·학교 메일 서버 확인을 명확히 구분한다.

## 4. 위험 경로와 독립 Diff 감사

다음 경로를 1개 이상 변경하면 `npm run pr:meta`가 위험 경로 접촉을 표시하며, 별도 읽기 전용 세션의 독립 Diff 감사를 수행해 PR 코멘트에 남긴다.

- **인증·로그인·학교 이메일 인증:** `src/features/auth/`, `src/entities/user/`, `src/app/login/`, `src/app/verify-email/`, `src/widgets/login/`, `src/widgets/verify-email/`
- **공통 API·환경설정·Next.js rewrite/계측:** `src/shared/api/`, `src/shared/config/`, `next.config.ts`, `src/instrumentation*`
- **백엔드 API 명세·도메인 API 연동:** `api.md`, `src/entities/*/api/`
- **방문 분석·오류 수집:** `src/shared/lib/analytics/`, `sentry.*.ts`
- **CI·Storybook 설정·패키지 의존성:** `.github/workflows/`, `.storybook/`, `package.json`, `package-lock.json`

감사 실행 명령은 도구 중립적으로 동일하다(`claude`·`codex`·`print` 지원). 상세 체크리스트는 [diff-audit-prompt.md](../../scripts/pr-evidence/diff-audit-prompt.md)에 둔다.

```sh
npm run pr:audit -- --engine auto --effort high --pr <PR번호>
# CLI 미설치 환경에서 감사 프롬프트 묶음만 생성할 때:
npm run pr:audit -- --engine print --out .pr-evidence-tmp/audit-bundle.md
```

## 5. 증빙 보관(`pr-evidence`)과 자동 정리

- 스크린샷·영상은 `main` 브랜치에 커밋하지 않고 분리 orphan 브랜치 `pr-evidence`에 `npm run pr:evidence:upload`로 올린다.
- 촬영 대상은 로컬 Mock(`NEXT_PUBLIC_USE_MOCK_API=true`) 앱(`http://127.0.0.1:3000`) 또는 Storybook(`http://127.0.0.1:6006`)을 기본으로 한다. `pr:capture`는 기본 모드에서 로컬 호스트 외 촬영을 차단한다.
- PR 종료(병합/닫힘, `Tim3208` PR 한정) 및 매주 월요일 04:00 KST에 [Prune PR Evidence](../../.github/workflows/pr-evidence-prune.yml)가 실행되어 종료 후 **14일 경과** 또는 **최근 30개 상한 초과** 폴더를 자동 삭제하고 히스토리를 단일 루트 커밋으로 압축한다.
- 로컬 수동 확인은 `npm run pr:evidence:prune -- --dry-run`을 사용한다.

## 6. 구현·검증 상태 구분

- **구현된 항목:** [PR 템플릿](../../.github/pull_request_template.md), [PR 증빙·감사 스크립트](../../scripts/pr-evidence/README.md)(`pr:meta`, `pr:draft-prompt`, `pr:apply-body`, `pr:audit`, `pr:capture`, `pr:evidence:upload`, `pr:evidence:prune`), [증빙 자동 정리 워크플로우](../../.github/workflows/pr-evidence-prune.yml), [AGENTS.md](../../AGENTS.md) 8절 규칙.
- **실행 후 원격 확인 필요 항목:** 첫 `Tim3208` Draft PR에서의 실제 `pr-evidence` 브랜치 생성·업로드와 PR 종료 시 GitHub Actions `Prune PR Evidence` 원격 실행 확인.
