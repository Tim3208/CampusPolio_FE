# CampusPolio Draft PR 증빙·감사·Neon 작성 도구 (`scripts/pr-evidence`, `Tim3208` 전용)

GitHub `Tim3208` 본인 작업에서 어떤 에이전트 앱(Antigravity, Claude Code, Codex 등)을 쓰든 동일한 명령어로 Draft PR 검수 패키지를 만들기 위한 도구 모음이다. 다른 팀원 작업에는 적용하지 않는다. 전체 운영 규칙은 [Draft PR 작업 안내](../../docs/ai/draft-pr-workflow.md)를 따른다.

## 명령어 요약

| 명령어 | 역할 |
| --- | --- |
| `npm run pr:meta` | PR 유형(경량/로직·API·설정/UI), 위험 경로, 테스트·스토리 변화, 관련 이슈·`docs/ai/` 문서 자동 집계 |
| `npm run pr:draft-prompt` | **Gemini 앱(Neon) 전달용 PR 작성 프롬프트** 자동 생성 (`--copy` 클립보드 자동 복사, `--open-gemini` 브라우저 열기) |
| `npm run pr:apply-body` | Gemini 앱(Neon) 답변을 클립보드(`--from-clipboard`)나 파일(`--file`)에서 읽어 Draft PR 생성·갱신 |
| `npm run pr:audit` | 도구 중립적 독립 Diff 감사 실행 (`--engine print\|claude\|codex\|auto`, `--model`, `--effort`, `--pr <번호>`) |
| `npm run pr:capture` | `playwright` 기반 단언 없는 UI 스크린샷·영상 촬영 (`1440px`, `390px`, 기본 대상 `http://127.0.0.1:3000`) |
| `npm run pr:evidence:upload` | `.pr-evidence-tmp/` 촬영물을 `pr-evidence` orphan 브랜치에 업로드하고 PR 마크다운 링크 출력 |
| `npm run pr:evidence:prune` | 종료 후 보관 기간(기본 14일) 또는 상한(30개) 초과 폴더 정리 + `--compact` 히스토리 압축 |

## Neon PR 작성 2가지 경로 (2층 구조 + 채팅 쉬운 요약)

- 모든 Draft PR 본문은 최상단 **`0. 한눈에 보기 (검수자 요약)`**(일상어·비기술 4항목)과 **`시각·동작 증빙`**을 펼치고, `1-6절 기술 상세`를 `<details>`로 접는 2층 구조를 따른다. 채팅창 최종 보고도 동일한 쉬운 요약 우선 원칙을 따른다.

1. **Antigravity에서 Gemini 4 Neon 사용 가능 시:** 현 세션이 [PR 템플릿](../../.github/pull_request_template.md)과 `npm run pr:meta`를 바탕으로 2층 구조·음슴체/명사형 간결체 PR 본문을 직접 작성한다.
2. **Antigravity 사용량 부족 또는 타 앱(Claude Code·Codex) 작업 시:**
   ```sh
   # (1) 작업 에이전트가 실행 — 전달 문구 파일 생성 + 클립보드 자동 복사 (+ 원하면 --open-gemini)
   npm run pr:draft-prompt -- --copy --notes "수용 기준/검증 메모"

   # (2) 사용자가 Gemini 앱(Neon)에 Ctrl+V -> 답변 복사

   # (3) 기존 PR 갱신 또는 새 Draft PR 생성
   npm run pr:apply-body -- --pr 34 --from-clipboard
   # 또는 새 Draft PR 생성:
   npm run pr:apply-body -- --title "feat(auth): ..." --from-clipboard
   ```

## 기타 주요 사용 예시

```sh
# 1. PR 자동 지표 + 위험 경로·테스트 변화 집계
npm run pr:meta
npm run pr:meta -- --issues 18,20 --refs docs/ai/backend-phase1-fe-plan.md

# 2. 위험 경로 독립 Diff 감사
npm run pr:audit -- --engine print --out .pr-evidence-tmp/audit-bundle.md
npm run pr:audit -- --engine claude --effort high --pr 34
npm run pr:audit -- --engine codex --effort high --pr 34

# 3. UI 증빙 촬영 (로컬 앱 Mock 또는 Storybook) 및 pr-evidence 브랜치 업로드
npm run pr:capture -- --url http://127.0.0.1:3000 --routes /,/projects --label to-be --out .pr-evidence-tmp/pr-34
npm run pr:capture -- --url http://127.0.0.1:6006 --routes /iframe.html?id=widgets-home-homepage--default --label sb --out .pr-evidence-tmp/pr-34
npm run pr:evidence:upload -- --dir .pr-evidence-tmp/pr-34 --pr 34

# 4. 오래된 증빙 수동 사전 확인 / 정리 (주간·PR 종료 시 GitHub Actions 자동 실행)
npm run pr:evidence:prune -- --dry-run
npm run pr:evidence:prune -- --retention-days 14 --max-folders 30 --compact
```

## Public 저장소 보안·자산 격리 주의

- `Tim3208/CampusPolio_FE`는 **공개(Public) 저장소**다.
- 촬영은 로컬 Mock(`NEXT_PUBLIC_USE_MOCK_API=true`) 또는 Storybook(`http://127.0.0.1:6006`) 화면을 기본으로 사용한다. 기본 모드에서 `pr:capture`는 로컬 호스트(`127.0.0.1`, `localhost`)만 허용한다.
- `.env*`, 인증 키·토큰·OAuth 시크릿·Sentry DSN·세션 쿠키·`datas/`·`tools/`·512KB 초과 텍스트 파일은 업로드를 차단한다.
- 실제 학생 이메일, 실제 계정 프로필·개인정보, 비공개 운영 데이터는 스크린샷·영상·로그에 포함하지 않는다.
- `scripts/pr-evidence/`는 단언(assert) 없는 검수·촬영 도구이며 기존 PR CI([storybook.yml](../../.github/workflows/storybook.yml))의 기능·시각 회귀 테스트를 대체하지 않는다.
