import Markdown from "react-markdown"
import remarkGfm from "remark-gfm"

import type { ProjectWritePayload } from "./types"

export const MAX_PROJECT_TITLE_LENGTH = 255
export const MAX_PROJECT_DESCRIPTION_LENGTH = 1000
export const MAX_PROJECT_CONTENT_LENGTH = 50000
export const MIN_PROJECT_PUBLISH_CONTENT_LENGTH = 30
export const MAX_PROJECT_THUMBNAIL_LENGTH = 4096
export const MAX_PROJECT_TAG_COUNT = 10
export const MAX_PROJECT_TAG_LENGTH = 10
export const MAX_PROJECT_FILE_SIZE_BYTES = 100 * 1024 * 1024
export const MAX_PROJECT_SEARCH_PAGE = 2147483647

export type ProjectWriteMode = "update" | "publish"

export type ProjectWriteField =
  | "title"
  | "description"
  | "content"
  | "thumbnail"
  | "tags"

export type ProjectWriteValidationOptions = {
  knownNonThumbnailEphemeralUrls?: ReadonlySet<string>
  deletedAssetUrls?: ReadonlySet<string>
  preservedOriginalThumbnail?: string
}

export type ProjectWriteValidationFailure = {
  ok: false
  field: ProjectWriteField
  code: string
  message: string
}

export type ProjectWriteValidationSuccess = {
  ok: true
  payload: ProjectWritePayload
}

export type ProjectWriteValidationResult =
  | ProjectWriteValidationSuccess
  | ProjectWriteValidationFailure

export type ProjectOriginIssue =
  | "thumbnail-ephemeral"
  | "thumbnail-deleted-asset"
  | "content-ephemeral"
  | "content-deleted-asset"
  | "description-ephemeral"
  | "title-ephemeral"
  | "tags-ephemeral"

export type ProjectUploadFileIssue =
  | {
      code: "FILE_SIZE_EXCEEDED"
      message: string
    }
  | {
      code: "MIME_EXTENSION_MISMATCH"
      message: string
    }
  | {
      code: "INVALID_FILE_TYPE"
      message: string
    }

type MdastNodeLike = {
  type?: string
  url?: unknown
  value?: unknown
  children?: unknown[]
}

const explicitPresignedParamNames = new Set([
  "x-amz-algorithm",
  "x-amz-credential",
  "x-amz-date",
  "x-amz-expires",
  "x-amz-security-token",
  "x-amz-signature",
  "x-amz-signedheaders",
  "x-goog-algorithm",
  "x-goog-credential",
  "x-goog-date",
  "x-goog-expires",
  "x-goog-signature",
])

const namedHtmlEntityMap: Record<string, string> = {
  amp: "&",
  apos: "'",
  colon: ":",
  equals: "=",
  gt: ">",
  lt: "<",
  quest: "?",
  quot: '"',
  semi: ";",
  sol: "/",
}

/**
 * 평문 또는 HTML 속성 값에 포함된 비이스케이프 HTML 문자 참조를 정확히 1회만 해석한다.
 * 반복 해석을 수행하지 않아 `&amp;amp;`나 `\&amp;`를 실제 `&` 구분자로 오인하지 않는다.
 * @param value 해석할 원문 문자열
 * @returns 1회 해석된 문자열
 */
function decodeHtmlEntitiesSinglePass(value: string): string {
  if (!value.includes("&")) {
    return value
  }

  return value.replace(
    /(?<!\\)&(?:#(\d{1,7})|#x([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,31}));/g,
    (full, dec, hex, named) => {
      if (typeof dec === "string") {
        const codePoint = Number.parseInt(dec, 10)
        return codePoint > 0 && codePoint <= 0x10ffff
          ? String.fromCodePoint(codePoint)
          : full
      }

      if (typeof hex === "string") {
        const codePoint = Number.parseInt(hex, 16)
        return codePoint > 0 && codePoint <= 0x10ffff
          ? String.fromCodePoint(codePoint)
          : full
      }

      if (typeof named === "string") {
        const mapped = namedHtmlEntityMap[named.toLowerCase()]
        return mapped ?? full
      }

      return full
    }
  )
}

/**
 * 이미 해석된 단일 URL 문자열을 알려진 임시 URL 집합과 동일 기준으로 비교할 수 있도록 정규화한다.
 * 추가 엔티티 해석이나 끝 구두점 제거를 수행하지 않는다.
 * @param singleUrl 정규화할 단일 URL 문자열
 * @returns 비교용 정규화 문자열
 */
function normalizeComparableUrl(singleUrl: string): string {
  const trimmed = singleUrl.trim()

  if (!trimmed) {
    return ""
  }

  try {
    return new URL(trimmed, "https://campus-polio.local").href
  } catch {
    return trimmed
  }
}

/**
 * URL 쿼리 키 집합이 클라우드 임시 서명 URL(Presigned URL) 조합에 해당하는지 판별한다.
 * 일반 문서 주소의 단독 `signature`나 단독 `expires` 하나만으로는 오탐하지 않는다.
 * @param lowerParamNames 소문자로 정규화된 쿼리 파라미터 이름 집합
 * @returns 임시 서명 URL 조합이면 true
 */
function hasPresignedQueryCombination(
  lowerParamNames: ReadonlySet<string>
): boolean {
  for (const key of lowerParamNames) {
    if (explicitPresignedParamNames.has(key)) {
      return true
    }
  }

  if (lowerParamNames.has("awsaccesskeyid")) {
    return true
  }

  if (lowerParamNames.has("signature") && lowerParamNames.has("expires")) {
    return true
  }

  if (
    lowerParamNames.has("sig") &&
    (lowerParamNames.has("se") ||
      lowerParamNames.has("sp") ||
      lowerParamNames.has("sv"))
  ) {
    return true
  }

  return false
}

/**
 * 조회된 사용자 ID가 프로젝트 상세 참여자 목록의 OWNER와 일치하는지 안전하게 확인한다.
 * @param project 프로젝트 상세 응답 객체 (`users` 배열 누락 방어 포함)
 * @param userId 현재 로그인 사용자 ID
 * @returns 확인된 OWNER이면 true, 배열 누락이나 불일치 시 false
 */
export function isProjectOwner(
  project:
    | {
        users?: ReadonlyArray<{
          userId?: number
          role?: string
        }> | null
      }
    | null
    | undefined,
  userId: number | null | undefined
): boolean {
  if (typeof userId !== "number" || !Number.isFinite(userId)) {
    return false
  }

  if (!project || !Array.isArray(project.users)) {
    return false
  }

  return project.users.some(
    (member) =>
      Boolean(member) &&
      member.userId === userId &&
      member.role === "OWNER"
  )
}

/**
 * 신규 태그 입력 문자열에서 앞뒤 공백과 선행 `#` 기호를 제거한다.
 * @param value 사용자가 새로 입력한 태그 문자열
 * @returns 정리된 신규 태그 문자열
 */
export function normalizeProjectTag(value: string) {
  return value.trim().replace(/^#+/, "").trim()
}

/**
 * 원문을 변형하지 않고 개행·탭을 포함한 모든 공백 문자를 제외한 길이를 계산한다.
 * @param value 검사할 Markdown 원문
 * @returns 공백 제외 문자 수
 */
export function countNonWhitespaceCharacters(value: string) {
  return value.replace(/\s+/g, "").length
}

/**
 * 단일 URL의 표준 쿼리 파라미터(`&` 구분 `searchParams`) 키 집합만으로 서명 URL 조합인지 판정한다.
 * 쿼리 값 내부의 `;` 문자는 별도 파라미터 구분자로 취급하지 않는다.
 * @param singleUrl 검사할 단일 URL 문자열
 * @returns 임시 서명 URL 쿼리 조합이면 true
 */
function hasPresignedQueryInSingleUrl(singleUrl: string): boolean {
  try {
    const parsed = new URL(singleUrl, "https://campus-polio.local")

    if (!parsed.search || parsed.search === "?") {
      return false
    }

    const paramKeys = new Set<string>()
    for (const key of parsed.searchParams.keys()) {
      paramKeys.add(key.toLowerCase())
    }

    return hasPresignedQueryCombination(paramKeys)
  } catch {
    const hashCutIndex = singleUrl.indexOf("#")
    const withoutHash =
      hashCutIndex >= 0 ? singleUrl.slice(0, hashCutIndex) : singleUrl
    const queryStartIndex = withoutHash.indexOf("?")

    if (queryStartIndex < 0) {
      return false
    }

    const rawQuery = withoutHash.slice(queryStartIndex + 1)
    const fallbackKeys = new Set<string>()

    for (const pair of rawQuery.split("&")) {
      const eqIndex = pair.indexOf("=")
      if (eqIndex <= 0) {
        continue
      }
      const rawKey = pair.slice(0, eqIndex).trim()
      if (!rawKey) {
        continue
      }
      try {
        fallbackKeys.add(decodeURIComponent(rawKey).toLowerCase())
      } catch {
        fallbackKeys.add(rawKey.toLowerCase())
      }
    }

    return hasPresignedQueryCombination(fallbackKeys)
  }
}

/**
 * 단일 URL이 등록된 임시 URL 집합의 항목과 전체 주소 기준으로 일치하는지 비교한다.
 * 추가 엔티티 해석이나 부분 문자열 일치는 사용하지 않는다.
 * @param singleUrl 비교할 단일 URL 문자열
 * @param knownEphemeralUrls 등록된 임시 URL 집합
 * @returns 전체 주소가 일치하면 true
 */
function matchesKnownEphemeralUrlExact(
  singleUrl: string,
  knownEphemeralUrls?: ReadonlySet<string>
): boolean {
  if (!knownEphemeralUrls || knownEphemeralUrls.size === 0) {
    return false
  }

  const trimmed = singleUrl.trim()
  if (!trimmed) {
    return false
  }

  if (knownEphemeralUrls.has(trimmed)) {
    return true
  }

  const candidateHref = normalizeComparableUrl(trimmed)
  if (!candidateHref) {
    return false
  }

  for (const knownUrl of knownEphemeralUrls) {
    const trimmedKnown = knownUrl.trim()
    if (!trimmedKnown) {
      continue
    }

    if (candidateHref === normalizeComparableUrl(trimmedKnown)) {
      return true
    }
  }

  return false
}

/**
 * 경계가 확정된 단일 URL 전체에 대해 등록된 임시 URL 일치 및 서명 쿼리 조합을 검사한다.
 * @param singleUrl 경계가 확정된 단일 URL 문자열
 * @param knownEphemeralUrls 업로드·파일 목록 응답에서 확인된 임시 URL 집합
 * @returns 임시 자산 URL이면 true
 */
function evaluateSingleWholeUrl(
  singleUrl: string,
  knownEphemeralUrls?: ReadonlySet<string>
): boolean {
  const trimmed = singleUrl.trim()

  if (!trimmed || /\s/.test(trimmed)) {
    return false
  }

  if (matchesKnownEphemeralUrlExact(trimmed, knownEphemeralUrls)) {
    return true
  }

  const lower = trimmed.toLowerCase()

  if (lower.startsWith("blob:") || lower.startsWith("data:")) {
    return true
  }

  return hasPresignedQueryInSingleUrl(trimmed)
}

const wrapperBracketPairs: ReadonlyArray<readonly [string, string]> = [
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
]

/**
 * 토큰이 균형 잡힌 바깥 괄호 쌍으로 감싸여 있으면 가장 바깥 한 겹만 벗긴 문자열을 반환한다.
 * @param token 검사할 토큰 문자열
 * @returns 한 겹 벗겨진 문자열 또는 해당 없으면 null
 */
function unwrapSingleBalancedOuterPair(token: string): string | null {
  if (token.length < 2) {
    return null
  }

  for (const [openChar, closeChar] of wrapperBracketPairs) {
    if (token.startsWith(openChar) && token.endsWith(closeChar)) {
      const inner = token.slice(1, -1)
      let depth = 0
      let balanced = true

      for (const ch of inner) {
        if (ch === openChar) {
          depth += 1
        } else if (ch === closeChar) {
          depth -= 1
          if (depth < 0) {
            balanced = false
            break
          }
        }
      }

      if (balanced && depth === 0) {
        return inner.trim()
      }
    }
  }

  return null
}

/**
 * 토큰 끝에 여는 괄호보다 많은 닫는 괄호가 붙어 있으면 마지막 불균형 닫는 괄호 한 글자만 제거한다.
 * `inline(filename)`처럼 균형 잡힌 내부 괄호는 보존한다.
 * @param token 검사할 토큰 문자열
 * @returns 한 글자 정리된 문자열 또는 해당 없으면 null
 */
function stripSingleUnmatchedTrailingBracket(token: string): string | null {
  for (const [openChar, closeChar] of wrapperBracketPairs) {
    if (!token.endsWith(closeChar)) {
      continue
    }

    let openCount = 0
    let closeCount = 0
    for (const ch of token) {
      if (ch === openChar) openCount += 1
      else if (ch === closeChar) closeCount += 1
    }

    if (closeCount > openCount) {
      return token.slice(0, -1)
    }
  }

  return null
}

const concatenatedPlainUrlDelimiterRegex =
  /(?<=[;,|])(?=(?:https?:\/\/|blob:|data:|\/\/))/i

/**
 * 평문에서 공백으로 분리된 원시 토큰을 단계적으로 검사한다.
 * 먼저 구두점 제거 전 원시 토큰과 바깥 감싸기 정리본을 단일 URL로 검사하고,
 * 통과한 경우에만 구분자(`;`, `,`, `|`)로 이어 붙은 별개 URL 조각을 보조 검사한다.
 * @param rawToken 평문에서 분리된 원시 토큰
 * @param knownEphemeralUrls 업로드·파일 목록 응답에서 확인된 임시 URL 집합
 * @returns 임시 자산 URL이 포함되어 있으면 true
 */
function evaluatePlainTextUrlToken(
  rawToken: string,
  knownEphemeralUrls?: ReadonlySet<string>
): boolean {
  let current = rawToken.trim()
  if (!current || /\s/.test(current)) {
    return false
  }

  if (evaluateSingleWholeUrl(current, knownEphemeralUrls)) {
    return true
  }

  let deepestCleaned = current

  for (let step = 0; step < 24 && current.length > 0; step += 1) {
    let next: string | null = null

    if (/^[;,|([{}]/u.test(current)) {
      next = current.slice(1).trim()
    } else {
      const unwrapped = unwrapSingleBalancedOuterPair(current)
      if (unwrapped !== null) {
        next = unwrapped
      } else {
        const strippedBracket = stripSingleUnmatchedTrailingBracket(current)
        if (strippedBracket !== null) {
          next = strippedBracket.trim()
        } else if (/[.,;:!?]$/u.test(current)) {
          next = current.slice(0, -1).trim()
        }
      }
    }

    if (!next || next === current) {
      break
    }

    current = next
    deepestCleaned = current

    if (evaluateSingleWholeUrl(current, knownEphemeralUrls)) {
      return true
    }
  }

  if (concatenatedPlainUrlDelimiterRegex.test(deepestCleaned)) {
    const separatedPieces = deepestCleaned.split(
      concatenatedPlainUrlDelimiterRegex
    )

    for (const rawPiece of separatedPieces) {
      const piece = rawPiece.replace(/[;,|]+$/u, "").trim()
      if (!piece || piece === rawToken.trim()) {
        continue
      }

      if (evaluatePlainTextUrlToken(piece, knownEphemeralUrls)) {
        return true
      }
    }
  }

  return false
}

/**
 * 평문 문자열에서 공백·인용부호·불완전 링크 표기 기준으로 URL 후보 토큰을 나눈다.
 * @param plainText 검사할 평문 문자열
 * @returns 분리된 원시 토큰 배열
 */
function splitPlainTextUrlTokens(plainText: string): string[] {
  const tokens: string[] = []

  for (const chunk of plainText.split(/[\s"'<>`]+/)) {
    if (!chunk) {
      continue
    }

    for (const part of chunk.split(/\]\(/g)) {
      if (part) {
        tokens.push(part)
      }
    }
  }

  return tokens
}

/**
 * URL 문자열이 5분 유효 서명 URL 또는 세션 내 임시 미리보기 URL인지 판별한다.
 * @param value 검사할 이미지/파일 URL 문자열
 * @param knownEphemeralUrls 업로드·파일 목록 응답에서 확인된 임시 URL 집합
 * @returns 영구 저장할 수 없는 임시 URL이면 true
 */
export function isEphemeralProjectAssetUrl(
  value: string,
  knownEphemeralUrls?: ReadonlySet<string>
): boolean {
  const rawTrimmed = value.trim()

  if (!rawTrimmed) {
    return false
  }

  if (evaluateSingleWholeUrl(rawTrimmed, knownEphemeralUrls)) {
    return true
  }

  const singleDecoded = decodeHtmlEntitiesSinglePass(rawTrimmed)
  if (
    singleDecoded !== rawTrimmed &&
    evaluateSingleWholeUrl(singleDecoded, knownEphemeralUrls)
  ) {
    return true
  }

  for (const token of splitPlainTextUrlTokens(singleDecoded)) {
    if (evaluatePlainTextUrlToken(token, knownEphemeralUrls)) {
      return true
    }
  }

  return false
}

/**
 * 상세 `MarkdownViewer`와 동일한 `react-markdown` + `remark-gfm` 동기 파이프라인으로
 * 링크·이미지·참조 정의의 해석된 단일 URL과 원시 HTML 속성 URL을 수집한다.
 * @param markdown 검사할 Markdown 문자열
 * @returns 파서가 해석한 실제 단일 URL 배열
 */
export function extractMarkdownImageUrls(markdown: string): string[] {
  const urls: string[] = []
  const htmlSnippets: string[] = []

  try {
    /** Markdown AST(mdast)를 순회하며 외부 참조 URL과 원시 HTML 노드를 수집한다. */
    const captureMdastUrlsPlugin = () => (tree: MdastNodeLike) => {
      /** AST 노드를 재귀 방문한다. */
      function visit(node: MdastNodeLike) {
        if (typeof node.url === "string" && node.url.trim()) {
          urls.push(node.url.trim())
        }

        if (node.type === "html" && typeof node.value === "string") {
          htmlSnippets.push(node.value)
        }

        if (Array.isArray(node.children)) {
          for (const child of node.children) {
            if (child && typeof child === "object") {
              visit(child as MdastNodeLike)
            }
          }
        }
      }

      visit(tree)
    }

    Markdown({
      allowedElements: [],
      children: markdown,
      remarkPlugins: [remarkGfm, captureMdastUrlsPlugin],
    })
  } catch {
    htmlSnippets.push(markdown)
  }

  const htmlAttrPattern = /\b(?:src|href)=["']([^"']+)["']/gi
  const htmlSource = htmlSnippets.length > 0 ? htmlSnippets.join("\n") : markdown

  for (const match of htmlSource.matchAll(htmlAttrPattern)) {
    const rawAttr = match[1]?.trim() ?? ""
    if (rawAttr) {
      urls.push(decodeHtmlEntitiesSinglePass(rawAttr))
    }
  }

  return urls
}

/**
 * 임의 텍스트(Markdown 링크·이미지·참조 정의·단일 엔티티·괄호/중첩 쿼리 URL·연접 URL·평문 포함) 안에
 * 임시 자산 URL이 포함되어 있는지 검사한다. 검사 과정에서 저장할 원문은 변경하지 않는다.
 * @param text 검사할 필드 문자열
 * @param knownEphemeralUrls 업로드·파일 목록 응답에서 확인된 임시 URL 집합
 * @returns 임시 URL 또는 서명 미리보기 참조가 포함되어 있으면 true
 */
export function containsEphemeralProjectAssetReference(
  text: string,
  knownEphemeralUrls?: ReadonlySet<string>
): boolean {
  const trimmed = text.trim()

  if (!trimmed) {
    return false
  }

  // 1. Markdown/HTML 파서가 경계와 문자 참조를 1회 해석한 단일 URL을 재해석·분할 없이 그대로 먼저 검사한다.
  for (const parsedUrl of extractMarkdownImageUrls(text)) {
    if (evaluateSingleWholeUrl(parsedUrl, knownEphemeralUrls)) {
      return true
    }
  }

  // 2. 원문 전체가 등록된 임시 URL과 정확히 일치하는 경우를 먼저 확인한다.
  if (evaluateSingleWholeUrl(trimmed, knownEphemeralUrls)) {
    return true
  }

  // 3. 평문 토큰 스캔은 비이스케이프 HTML 엔티티를 정확히 1회만 해석한 뒤 단계별로 검사한다.
  const singleDecodedText = decodeHtmlEntitiesSinglePass(text)

  if (
    /\bblob:(?:https?:\/\/|null\/)[^\s"'<>)\]]+/i.test(singleDecodedText) ||
    /\bdata:(?:image|application|video|audio|text)\/[a-z0-9.+-]+(?:;[a-z0-9=+-]+)*,/i.test(
      singleDecodedText
    )
  ) {
    return true
  }

  for (const token of splitPlainTextUrlTokens(singleDecodedText)) {
    if (evaluatePlainTextUrlToken(token, knownEphemeralUrls)) {
      return true
    }
  }

  return false
}

/**
 * 새로 입력하거나 수정한 대표 이미지 주소가 허용된 영구 참조 URL(`http(s)://호스트...` 또는 `/내부경로`) 형식인지 확인한다.
 * `https://`처럼 호스트가 없는 불완전 문자열이나 비허용 스킴은 거절한다.
 * @param value 검사할 대표 이미지 문자열
 * @returns 유효한 이미지 주소 형식이면 true
 */
export function isValidProjectThumbnailReference(value: string): boolean {
  if (!value || /\s/.test(value)) {
    return false
  }

  if (value.startsWith("/")) {
    return !value.startsWith("//") && value.length > 1
  }

  try {
    const parsed = new URL(value)
    return (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      parsed.hostname.length > 0
    )
  } catch {
    return false
  }
}

const signatureOnlyParamNames = new Set([
  ...explicitPresignedParamNames,
  "awsaccesskeyid",
  "signature",
  "expires",
  "sig",
  "se",
  "sp",
  "sv",
])

/**
 * 프리사인드 서명 URL에서 서명·만료 전용 쿼리 파라미터만 제외하고
 * `origin + pathname + 정렬된 비-서명 쿼리` 식별 문자열을 만든다.
 * @param singleUrl 정규화할 프리사인드 URL
 * @returns 동일 객체 비교용 정규화 식별자
 */
function toPresignedObjectIdentity(singleUrl: string): string | null {
  try {
    const parsed = new URL(singleUrl, "https://campus-polio.local")
    const nonSignatureParams: Array<[string, string]> = []

    for (const [key, val] of parsed.searchParams.entries()) {
      if (!signatureOnlyParamNames.has(key.toLowerCase())) {
        nonSignatureParams.push([key, val])
      }
    }

    nonSignatureParams.sort(([aKey, aVal], [bKey, bVal]) =>
      aKey === bKey ? aVal.localeCompare(bVal) : aKey.localeCompare(bKey)
    )

    const normalizedSearch = new URLSearchParams(nonSignatureParams).toString()
    return `${parsed.origin}${parsed.pathname}${normalizedSearch ? `?${normalizedSearch}` : ""}`
  } catch {
    return null
  }
}

/**
 * Markdown 본문에서 삭제된 파일과 동일한 스토리지 객체 URL을 참조하는 이미지 구문
 * (`![alt](url)`, `![alt](<url>)`, 참조형 `![alt][ref]` + `[ref]: url`, HTML `<img src="...">`)을 제거한다.
 * 펜스 코드 블록·인라인 코드 예시, `data-src` 등 다른 속성, 다른 본문 텍스트와 미삭제 이미지는 원문 그대로 보존한다.
 * @param markdown 현재 본문 Markdown 문자열
 * @param targetAssetUrl 삭제된 파일의 URL
 * @returns 삭제된 이미지 참조가 제거된 Markdown 문자열
 */
export function removeProjectAssetReferencesFromMarkdown(
  markdown: string,
  targetAssetUrl: string
): string {
  const trimmedTarget = targetAssetUrl.trim()

  if (!markdown || !trimmedTarget) {
    return markdown
  }

  const protectedSegments: string[] = []
  /** 코드 블록과 인라인 코드 구간을 플레이스홀더로 보호해 예시 문법이 삭제되지 않게 한다. */
  const protectSegment = (segment: string) => {
    const index = protectedSegments.push(segment) - 1
    return `\u0000CODEPROT${index}\u0000`
  }

  // 1) 펜스 코드 블록(```...``` / ~~~...~~~)과 인라인 코드(`...`)를 먼저 보호한다.
  let next = markdown.replace(
    /(^|\r?\n)([ \t]*(`{3,}|~{3,})[^\r\n]*\r?\n[\s\S]*?(?:\r?\n[ \t]*\3[ \t]*(?=\r?\n|$)|$))/g,
    (full) => protectSegment(full)
  )
  next = next.replace(/(`+)([^`]|(?!\1)`)*?\1/g, (full) => protectSegment(full))

  // 2) 참조형 링크·이미지 정의(`[ref]: url` 또는 `[ref]: <url>`) 중 삭제 대상과 일치하는 정의를 제거하고 라벨을 수집한다.
  const removedRefLabels = new Set<string>()
  next = next.replace(
    /(^|\r?\n)[ \t]*\[([^\]]+)]:[ \t]*(?:<([^>\r\n]+)>|([^\s\r\n]+))([ \t]+(?:"[^"]*"|'[^']*'))?[ \t]*(?=\r?\n|$)/g,
    (
      full,
      leadingBreak: string,
      label: string,
      angleUrl: string | undefined,
      plainUrl: string | undefined
    ) => {
      const destUrl = decodeHtmlEntitiesSinglePass((angleUrl ?? plainUrl ?? "").trim())
      if (isSameProjectStorageAssetUrl(destUrl, trimmedTarget)) {
        removedRefLabels.add(label.trim().toLowerCase())
        return leadingBreak
      }
      return full
    }
  )

  if (removedRefLabels.size > 0) {
    next = next.replace(
      /!\[([^\]]*)]\[([^\]]*)]/g,
      (full, alt: string, ref: string) => {
        const key = (ref.trim() || alt.trim()).toLowerCase()
        return removedRefLabels.has(key) ? "" : full
      }
    )
    next = next.replace(/!\[([^\]]+)](?![(\[])/g, (full, ref: string) => {
      return removedRefLabels.has(ref.trim().toLowerCase()) ? "" : full
    })
  }

  // 3) 인라인 Markdown 이미지(`![alt](<url>)`, `![alt](url)`)에서 삭제 대상만 제거한다.
  next = next.replace(
    /!\[[^\]]*]\((?:<([^>\r\n]+)>|([^)\s]+))(?:\s+(?:"[^"]*"|'[^']*'))?\)/g,
    (full, angleUrl: string | undefined, plainUrl: string | undefined) => {
      const destUrl = decodeHtmlEntitiesSinglePass((angleUrl ?? plainUrl ?? "").trim())
      return isSameProjectStorageAssetUrl(destUrl, trimmedTarget) ? "" : full
    }
  )

  // 4) HTML `<img>` 태그의 실제 `src` 속성만 검사한다(`data-src` 등 접두 속성은 무시).
  next = next.replace(
    /<img\b(?:[^>"']|"[^"]*"|'[^']*')*?\s+src=(?:"([^"]+)"|'([^']+)')(?:[^>"']|"[^"]*"|'[^']*')*\/?>/gi,
    (full, doubleQuotedSrc: string | undefined, singleQuotedSrc: string | undefined) => {
      const decodedSrc = decodeHtmlEntitiesSinglePass(
        (doubleQuotedSrc ?? singleQuotedSrc ?? "").trim()
      )
      return isSameProjectStorageAssetUrl(decodedSrc, trimmedTarget) ? "" : full
    }
  )

  // 5) 보호한 코드 블록과 인라인 코드를 원문 그대로 복원한다.
  return next.replace(/\u0000CODEPROT(\d+)\u0000/g, (_full, indexText: string) => {
    return protectedSegments[Number(indexText)] ?? ""
  })
}

/**
 * 주어진 문자열에 현재 세션에서 이미 서버 삭제된 파일 URL 참조가 남아 있는지 검사한다.
 * @param value 검사할 URL 또는 Markdown 본문
 * @param deletedAssetUrls 현재 세션에서 삭제 완료된 파일 URL 집합
 * @returns 삭제된 파일 참조가 포함되면 true
 */
function containsDeletedAssetReference(
  value: string,
  deletedAssetUrls?: ReadonlySet<string>
): boolean {
  if (!deletedAssetUrls || deletedAssetUrls.size === 0) {
    return false
  }

  const trimmed = value.trim()

  if (!trimmed) {
    return false
  }

  const candidates = new Set<string>([trimmed, decodeHtmlEntitiesSinglePass(trimmed)])
  for (const parsedUrl of extractMarkdownImageUrls(value)) {
    candidates.add(parsedUrl)
  }

  for (const candidate of candidates) {
    for (const deletedUrl of deletedAssetUrls) {
      if (isSameProjectStorageAssetUrl(candidate, deletedUrl)) {
        return true
      }
    }
  }

  return false
}

/**
 * 두 URL이 동일한 파일 객체를 가리키는지 판별한다.
 * 둘 다 클라우드 프리사인드 서명 URL(`X-Amz-*` 등)인 경우 서명·만료 전용 query 차이만
 * 무시하고 `origin + pathname + 비-서명 query` 일치로 동일 스토리지 객체를 식별한다.
 * @param firstUrl 비교할 첫 번째 URL
 * @param secondUrl 비교할 두 번째 URL
 * @returns 동일 파일 주소로 볼 수 있으면 true
 */
export function isSameProjectStorageAssetUrl(
  firstUrl: string,
  secondUrl: string
): boolean {
  const firstTrimmed = firstUrl.trim()
  const secondTrimmed = secondUrl.trim()

  if (!firstTrimmed || !secondTrimmed) {
    return false
  }

  if (normalizeComparableUrl(firstTrimmed) === normalizeComparableUrl(secondTrimmed)) {
    return true
  }

  if (
    !hasPresignedQueryInSingleUrl(firstTrimmed) ||
    !hasPresignedQueryInSingleUrl(secondTrimmed)
  ) {
    return false
  }

  const firstIdentity = toPresignedObjectIdentity(firstTrimmed)
  const secondIdentity = toPresignedObjectIdentity(secondTrimmed)

  return Boolean(firstIdentity && firstIdentity === secondIdentity)
}

/**
 * 대표 이미지 값이 `CONTENT_IMAGE` 등 비-대표 이미지 업로드로 발급된 임시 URL과 일치하는지 판별한다.
 * @param value 검사할 대표 이미지 URL
 * @param knownNonThumbnailEphemeralUrls 비-대표 이미지 업로드로 확인된 URL 집합
 * @returns 비-대표 이미지 임시 URL과 일치하면 true
 */
function matchesKnownNonThumbnailEphemeralUrl(
  value: string,
  knownNonThumbnailEphemeralUrls?: ReadonlySet<string>
): boolean {
  if (!knownNonThumbnailEphemeralUrls || knownNonThumbnailEphemeralUrls.size === 0) {
    return false
  }

  const trimmed = value.trim()

  if (!trimmed) {
    return false
  }

  const candidates = [trimmed]
  const singleDecoded = decodeHtmlEntitiesSinglePass(trimmed)
  if (singleDecoded !== trimmed) {
    candidates.push(singleDecoded)
  }

  for (const candidate of candidates) {
    for (const knownUrl of knownNonThumbnailEphemeralUrls) {
      if (isSameProjectStorageAssetUrl(candidate, knownUrl)) {
        return true
      }
    }
  }

  return false
}

/**
 * 문자열에 서버가 저장·재조회할 수 없는 브라우저 로컬 임시 URL(`blob:` 또는 `data:`)이
 * 포함되어 있는지 판별한다. Markdown 이미지·링크 AST URL과 평문/HTML 속성을 함께 검사한다.
 * @param value 검사할 URL 또는 Markdown 텍스트
 * @returns 브라우저 로컬 임시 스킴이 포함되면 true
 */
function containsLocalTransientUrl(value: string): boolean {
  const trimmed = value.trim()

  if (!trimmed) {
    return false
  }

  for (const parsedUrl of extractMarkdownImageUrls(value)) {
    if (/^(?:blob|data):/i.test(parsedUrl.trim())) {
      return true
    }
  }

  const singleDecoded = decodeHtmlEntitiesSinglePass(trimmed)

  return (
    /^(?:blob|data):/i.test(singleDecoded) ||
    /\bblob:(?:https?:\/\/|null\/)[^\s"'<>)\]]+/i.test(singleDecoded) ||
    /\bdata:(?:image|application|video|audio|text)\/[a-z0-9.+-]+(?:;[a-z0-9=+-]+)*,/i.test(
      singleDecoded
    )
  )
}

/**
 * 쓰기 대상 필드들에 저장할 수 없는 로컬 임시 URL(`blob:`, `data:`),
 * 비-대표 이미지 업로드 URL의 대표 이미지 유입, 또는 이미 삭제된 파일 URL 재유입이 있는지 검사한다.
 * 백엔드 최종 계약에 따라 대표 이미지(`thumbnail`, 최대 4,096자)와 본문 이미지(`content` Markdown)
 * 모두 서버가 발급한 S3 프리사인드 URL 전송을 허용한다.
 * @param input 제목, 설명, 본문, 썸네일, 태그 및 비-대표 이미지·삭제 파일 추적 집합
 * @returns 발견된 저장 불가 사유 또는 null
 */
export function findUnrestorableProjectOriginIssue(input: {
  title?: string
  description?: string
  content: string
  thumbnail: string
  tags?: ReadonlyArray<string>
  knownNonThumbnailEphemeralUrls?: ReadonlySet<string>
  deletedAssetUrls?: ReadonlySet<string>
}): ProjectOriginIssue | null {
  const {
    content,
    deletedAssetUrls,
    description,
    knownNonThumbnailEphemeralUrls,
    tags,
    thumbnail,
    title,
  } = input

  if (
    containsLocalTransientUrl(thumbnail) ||
    matchesKnownNonThumbnailEphemeralUrl(thumbnail, knownNonThumbnailEphemeralUrls)
  ) {
    return "thumbnail-ephemeral"
  }

  if (containsDeletedAssetReference(thumbnail, deletedAssetUrls)) {
    return "thumbnail-deleted-asset"
  }

  if (containsLocalTransientUrl(content)) {
    return "content-ephemeral"
  }

  if (containsDeletedAssetReference(content, deletedAssetUrls)) {
    return "content-deleted-asset"
  }

  if (typeof description === "string" && containsLocalTransientUrl(description)) {
    return "description-ephemeral"
  }

  if (typeof title === "string" && containsLocalTransientUrl(title)) {
    return "title-ephemeral"
  }

  if (
    Array.isArray(tags) &&
    tags.some((tag) => typeof tag === "string" && containsLocalTransientUrl(tag))
  ) {
    return "tags-ephemeral"
  }

  return null
}

/**
 * 기존 태그·썸네일·본문 값을 조용히 변형·삭제하지 않고 다섯 키 전체 plain JSON 객체를 생성한다.
 * @param input 검증을 통과한 현재 쓰기 상태
 * @returns 다섯 필드가 모두 채워진 직렬화 객체
 */
export function serializeProjectWritePayload(
  input: ProjectWritePayload
): ProjectWritePayload {
  return {
    title: input.title.trim(),
    description: input.description,
    content: input.content,
    thumbnail: input.thumbnail,
    tags: [...input.tags],
  }
}

/**
 * 프로젝트 전체 저장(PATCH) 또는 발행(publish) 요청 직전 다섯 필드의 계약과 임시 URL 유입을 검사한다.
 * @param input 검사할 쓰기 입력
 * @param mode 저장(`update`) 또는 발행(`publish`)
 * @param options 알려진 임시 URL 집합 옵션
 * @returns 검증 통과 직렬화 객체 또는 필드별 오류 정보
 */
export function validateProjectWritePayload(
  input: ProjectWritePayload,
  mode: ProjectWriteMode,
  options: ProjectWriteValidationOptions = {}
): ProjectWriteValidationResult {
  const rawTitle = typeof input.title === "string" ? input.title : ""
  const trimmedTitle = rawTitle.trim()

  if (!trimmedTitle) {
    return {
      ok: false,
      field: "title",
      code: "PROJECT_TITLE_REQUIRED",
      message:
        mode === "publish"
          ? "공개 등록하려면 프로젝트 제목을 입력해주세요."
          : "저장하려면 프로젝트 제목을 입력해주세요.",
    }
  }

  if (trimmedTitle.length > MAX_PROJECT_TITLE_LENGTH) {
    return {
      ok: false,
      field: "title",
      code: "INVALID_REQUEST",
      message: `프로젝트 제목은 최대 ${MAX_PROJECT_TITLE_LENGTH}자까지 입력할 수 있습니다.`,
    }
  }

  if (containsLocalTransientUrl(rawTitle)) {
    return {
      ok: false,
      field: "title",
      code: "INVALID_REQUEST",
      message:
        "프로젝트 제목에 브라우저 임시 주소(blob/data)를 포함할 수 없습니다.",
    }
  }

  if (
    typeof input.description !== "string" ||
    input.description.length > MAX_PROJECT_DESCRIPTION_LENGTH
  ) {
    return {
      ok: false,
      field: "description",
      code: "INVALID_REQUEST",
      message: `프로젝트 요약 설명은 최대 ${MAX_PROJECT_DESCRIPTION_LENGTH.toLocaleString("ko-KR")}자까지 입력할 수 있습니다.`,
    }
  }

  if (containsLocalTransientUrl(input.description)) {
    return {
      ok: false,
      field: "description",
      code: "INVALID_REQUEST",
      message:
        "프로젝트 요약 설명에 브라우저 임시 주소(blob/data)가 포함되어 있어 저장을 중단합니다.",
    }
  }

  if (typeof input.content !== "string") {
    return {
      ok: false,
      field: "content",
      code: "INVALID_REQUEST",
      message: "프로젝트 본문 형식이 올바르지 않습니다.",
    }
  }

  if (input.content.length > MAX_PROJECT_CONTENT_LENGTH) {
    return {
      ok: false,
      field: "content",
      code: "PROJECT_CONTENT_TOO_LONG",
      message: `프로젝트 본문은 최대 ${MAX_PROJECT_CONTENT_LENGTH.toLocaleString("ko-KR")}자까지 입력할 수 있습니다.`,
    }
  }

  if (containsLocalTransientUrl(input.content)) {
    return {
      ok: false,
      field: "content",
      code: "INVALID_REQUEST",
      message:
        "본문에 브라우저 임시 주소(blob/data)가 포함되어 있어 저장을 중단합니다. 이미지 삽입 버튼으로 파일을 업로드해주세요.",
    }
  }

  if (containsDeletedAssetReference(input.content, options.deletedAssetUrls)) {
    return {
      ok: false,
      field: "content",
      code: "INVALID_REQUEST",
      message:
        "본문에 이미 삭제된 프로젝트 파일 주소가 포함되어 있습니다. 해당 이미지 참조를 제거한 뒤 저장해주세요.",
    }
  }

  if (
    mode === "publish" &&
    countNonWhitespaceCharacters(input.content) <
      MIN_PROJECT_PUBLISH_CONTENT_LENGTH
  ) {
    return {
      ok: false,
      field: "content",
      code: "PROJECT_CONTENT_TOO_SHORT",
      message: `공개 등록하려면 본문을 공백 제외 최소 ${MIN_PROJECT_PUBLISH_CONTENT_LENGTH}자 이상 작성해주세요.`,
    }
  }

  if (typeof input.thumbnail !== "string") {
    return {
      ok: false,
      field: "thumbnail",
      code: "INVALID_REQUEST",
      message: "대표 이미지 형식이 올바르지 않습니다.",
    }
  }

  if (containsLocalTransientUrl(input.thumbnail)) {
    return {
      ok: false,
      field: "thumbnail",
      code: "INVALID_REQUEST",
      message:
        "대표 이미지에 브라우저 임시 주소(blob/data)는 저장할 수 없습니다. 대표 이미지 파일을 업로드하거나 유효한 이미지 주소를 입력해주세요.",
    }
  }

  if (
    matchesKnownNonThumbnailEphemeralUrl(
      input.thumbnail,
      options.knownNonThumbnailEphemeralUrls
    )
  ) {
    return {
      ok: false,
      field: "thumbnail",
      code: "INVALID_REQUEST",
      message:
        "본문·첨부용으로 업로드한 임시 파일 주소는 대표 이미지로 저장할 수 없습니다. 대표 이미지 파일 업로드를 사용하거나 유효한 대표 이미지 주소를 입력해주세요.",
    }
  }

  if (containsDeletedAssetReference(input.thumbnail, options.deletedAssetUrls)) {
    return {
      ok: false,
      field: "thumbnail",
      code: "INVALID_REQUEST",
      message:
        "이미 삭제된 파일 주소는 대표 이미지로 저장할 수 없습니다. 새 대표 이미지를 업로드하거나 다른 주소를 입력해주세요.",
    }
  }

  const trimmedThumbnail = input.thumbnail.trim()

  if (input.thumbnail.length > 0 && trimmedThumbnail.length === 0) {
    if (mode === "publish") {
      return {
        ok: false,
        field: "thumbnail",
        code: "PROJECT_THUMBNAIL_REQUIRED",
        message:
          "공개 등록하려면 대표 이미지 주소가 필요합니다. 대표 이미지 파일을 업로드하거나 이미지 주소를 입력해주세요.",
      }
    }

    return {
      ok: false,
      field: "thumbnail",
      code: "INVALID_REQUEST",
      message:
        "대표 이미지 주소에 공백만 입력할 수 없습니다. 주소를 비우거나 올바른 이미지 주소를 입력해주세요.",
    }
  }

  if (input.thumbnail !== trimmedThumbnail) {
    return {
      ok: false,
      field: "thumbnail",
      code: "INVALID_REQUEST",
      message:
        "대표 이미지 주소 앞뒤에 공백이 포함되어 있습니다. 기존 값을 임의로 변형하지 않으니 공백을 직접 정리한 뒤 저장해주세요.",
    }
  }

  if (input.thumbnail.length > MAX_PROJECT_THUMBNAIL_LENGTH) {
    return {
      ok: false,
      field: "thumbnail",
      code: "INVALID_REQUEST",
      message: `대표 이미지 주소는 잘라내지 않으며 최대 ${MAX_PROJECT_THUMBNAIL_LENGTH.toLocaleString("ko-KR")}자 이하여야 합니다.`,
    }
  }

  if (mode === "publish" && input.thumbnail.length === 0) {
    return {
      ok: false,
      field: "thumbnail",
      code: "PROJECT_THUMBNAIL_REQUIRED",
      message:
        "공개 등록하려면 대표 이미지 주소가 필요합니다. 대표 이미지 파일을 업로드하거나 이미지 주소를 입력해주세요.",
    }
  }

  if (
    input.thumbnail.length > 0 &&
    input.thumbnail !== options.preservedOriginalThumbnail &&
    !isValidProjectThumbnailReference(input.thumbnail)
  ) {
    return {
      ok: false,
      field: "thumbnail",
      code: "INVALID_REQUEST",
      message:
        "대표 이미지 주소 형식이 올바르지 않습니다. 호스트가 포함된 http(s) 주소 또는 내부 경로(/...)를 입력해주세요.",
    }
  }

  if (!Array.isArray(input.tags)) {
    return {
      ok: false,
      field: "tags",
      code: "INVALID_REQUEST",
      message: "태그 목록 형식이 올바르지 않습니다.",
    }
  }

  if (input.tags.length > MAX_PROJECT_TAG_COUNT) {
    return {
      ok: false,
      field: "tags",
      code: "INVALID_REQUEST",
      message: `태그는 최대 ${MAX_PROJECT_TAG_COUNT}개까지 저장할 수 있습니다. 초과된 태그를 직접 정리해주세요.`,
    }
  }

  for (const rawTag of input.tags) {
    if (typeof rawTag !== "string") {
      return {
        ok: false,
        field: "tags",
        code: "INVALID_REQUEST",
        message: "태그 항목 형식이 올바르지 않습니다.",
      }
    }

    if (containsLocalTransientUrl(rawTag)) {
      return {
        ok: false,
        field: "tags",
        code: "INVALID_REQUEST",
        message: "태그에 브라우저 임시 주소(blob/data)를 포함할 수 없습니다.",
      }
    }

    if (rawTag !== rawTag.trim()) {
      return {
        ok: false,
        field: "tags",
        code: "INVALID_REQUEST",
        message:
          "앞뒤 공백이 포함된 태그가 있습니다. 기존 태그를 임의로 변형하지 않으니 해당 태그를 삭제하고 다시 입력해주세요.",
      }
    }

    const cleanedTag = normalizeProjectTag(rawTag)

    if (
      rawTag.length < 1 ||
      rawTag.length > MAX_PROJECT_TAG_LENGTH ||
      cleanedTag.length < 1
    ) {
      return {
        ok: false,
        field: "tags",
        code: "INVALID_REQUEST",
        message: `각 태그는 1~${MAX_PROJECT_TAG_LENGTH}자여야 합니다. 조건을 벗어난 태그를 수정하거나 삭제해주세요.`,
      }
    }
  }

  return {
    ok: true,
    payload: serializeProjectWritePayload(input),
  }
}

/**
 * 업로드 전 이미지 파일의 확장자·MIME 일치 여부와 100MB 용량 상한을 사전검사한다.
 * @param file 사용자가 선택하거나 드롭한 파일(또는 직렬화된 파일 메타 정보)
 * @returns 발견된 사전검사 문제 또는 통과 시 null
 */
export function validateProjectUploadImageFile(
  file: Pick<File, "name" | "size" | "type">
): ProjectUploadFileIssue | null {
  const lowerName = file.name.toLowerCase()
  const isPngExtension = lowerName.endsWith(".png")
  const isJpegExtension =
    lowerName.endsWith(".jpg") || lowerName.endsWith(".jpeg")

  if (!isPngExtension && !isJpegExtension) {
    return {
      code: "INVALID_FILE_TYPE",
      message: `${file.name}은 지원하지 않는 파일 형식입니다. PNG, JPG, JPEG 이미지만 업로드할 수 있습니다.`,
    }
  }

  const providedMime = file.type.trim().toLowerCase()

  if (providedMime) {
    const expectedMime = isPngExtension ? "image/png" : "image/jpeg"

    if (providedMime !== expectedMime) {
      return {
        code: "MIME_EXTENSION_MISMATCH",
        message: `${file.name}의 파일 확장자와 제공된 형식(${file.type})이 일치하지 않습니다.`,
      }
    }
  }

  if (file.size > MAX_PROJECT_FILE_SIZE_BYTES) {
    return {
      code: "FILE_SIZE_EXCEEDED",
      message: `${file.name}은 최대 100MB를 초과했습니다.`,
    }
  }

  return null
}
