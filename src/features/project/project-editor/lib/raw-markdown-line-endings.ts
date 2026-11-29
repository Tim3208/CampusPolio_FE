export type MarkdownLineToken = {
  line: string
  sep: "\r\n" | "\n" | ""
}

/**
 * 혼합 줄바꿈(`CRLF`와 `LF` 혼재 포함) 원문을 줄별 문자열과 개별 줄 끝 구분자로 분리한다.
 * @param markdown 원본 Markdown 문자열
 * @returns 줄 내용과 해당 줄 뒤의 원본 줄바꿈 구분자 목록
 */
export function splitMarkdownLinesWithSeparators(
  markdown: string
): MarkdownLineToken[] {
  if (!markdown) {
    return []
  }

  const tokens: MarkdownLineToken[] = []
  let cursor = 0

  while (cursor <= markdown.length) {
    const lfIndex = markdown.indexOf("\n", cursor)

    if (lfIndex === -1) {
      tokens.push({ line: markdown.slice(cursor), sep: "" })
      break
    }

    const isCrlf = lfIndex > cursor && markdown[lfIndex - 1] === "\r"
    const lineEnd = isCrlf ? lfIndex - 1 : lfIndex
    tokens.push({
      line: markdown.slice(cursor, lineEnd),
      sep: isCrlf ? "\r\n" : "\n",
    })
    cursor = lfIndex + 1

    if (cursor === markdown.length) {
      tokens.push({ line: "", sep: "" })
      break
    }
  }

  return tokens
}

/**
 * 브라우저 `<textarea>`가 `\r\n`을 `\n`으로 정규화하더라도 실제 편집 위치(`caretAfter`)를 기준으로
 * 변경되지 않은 앞·뒤 구간의 원본 줄바꿈 구분자(`CRLF`/`LF`)를 복원한다.
 * @param previousValue 직전 저장 상태의 원본 Markdown 문자열
 * @param nextTextareaValue `<textarea>`에서 전달된 최신 문자열
 * @param caretAfter 편집 직후 `<textarea>`의 `selectionEnd` 문자 오프셋
 * @returns 미수정 구간의 `CRLF`/`LF` 구분자가 복원된 Markdown 문자열
 */
export function reconcileRawTextareaLineEndings(
  previousValue: string,
  nextTextareaValue: string,
  caretAfter?: number | null
): string {
  const nextNorm = nextTextareaValue.replace(/\r\n/g, "\n")

  if (!previousValue.includes("\r\n")) {
    return nextNorm
  }

  let prevNorm = ""
  const prevNewlineSeps = new Map<number, "\r\n" | "\n">()

  for (let index = 0; index < previousValue.length; index += 1) {
    const ch = previousValue[index]
    if (ch === "\r" && previousValue[index + 1] === "\n") {
      prevNewlineSeps.set(prevNorm.length, "\r\n")
      prevNorm += "\n"
      index += 1
    } else if (ch === "\n") {
      prevNewlineSeps.set(prevNorm.length, "\n")
      prevNorm += "\n"
    } else {
      prevNorm += ch
    }
  }

  if (nextNorm === prevNorm) {
    return previousValue
  }

  const prevLen = prevNorm.length
  const nextLen = nextNorm.length
  const minLen = Math.min(prevLen, nextLen)

  let maxPrefix = 0
  while (
    maxPrefix < minLen &&
    prevNorm.charCodeAt(maxPrefix) === nextNorm.charCodeAt(maxPrefix)
  ) {
    maxPrefix += 1
  }

  let maxSuffix = 0
  while (
    maxSuffix < minLen &&
    prevNorm.charCodeAt(prevLen - 1 - maxSuffix) ===
      nextNorm.charCodeAt(nextLen - 1 - maxSuffix)
  ) {
    maxSuffix += 1
  }

  let headLen: number
  let tailLen: number

  if (typeof caretAfter === "number" && Number.isFinite(caretAfter)) {
    const clampedCaret = Math.max(0, Math.min(nextLen, caretAfter))
    tailLen = Math.min(maxSuffix, Math.max(0, nextLen - clampedCaret), prevLen)
    headLen = Math.min(
      maxPrefix,
      prevLen - tailLen,
      nextLen - tailLen,
      clampedCaret
    )
  } else {
    headLen = maxPrefix
    tailLen = Math.min(maxSuffix, prevLen - headLen, nextLen - headLen)
  }

  let output = ""

  for (let index = 0; index < nextLen; index += 1) {
    const ch = nextNorm[index]
    if (ch !== "\n") {
      output += ch
      continue
    }

    let sep: "\r\n" | "\n" = "\n"
    if (index < headLen) {
      sep = prevNewlineSeps.get(index) ?? "\n"
    } else if (index >= nextLen - tailLen) {
      const mappedPrevOffset = prevLen - (nextLen - index)
      sep = prevNewlineSeps.get(mappedPrevOffset) ?? "\n"
    }

    output += sep
  }

  return output
}
