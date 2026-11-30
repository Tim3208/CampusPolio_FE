"use client";

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import {
  Bold,
  Code2,
  Heading2,
  ImagePlus,
  Italic,
  LinkIcon,
  List,
} from "lucide-react";

import {
  reconcileRawTextareaLineEndings,
  splitMarkdownLinesWithSeparators,
} from "../lib/raw-markdown-line-endings";

type RichMarkdownEditorProps = {
  id?: string;
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void;
  onImageButtonClick: () => void;
};

export type RichMarkdownEditorHandle = {
  insertImage: (fileName: string, fileUrl: string) => boolean;
};

/**
 * Markdown 이미지 대체 텍스트(`![alt](url)`) 구문을 깨뜨리는 대괄호·줄바꿈을 안전하게 정리한다.
 * @param value 원본 파일명 또는 대체 텍스트
 * @returns Markdown 구문에 안전한 대체 텍스트
 */
function sanitizeMarkdownImageAlt(value: string) {
  return value.replace(/[\r\n]+/g, " ").replace(/[\[\]]/g, "").trim();
}

/**
 * Markdown 링크·이미지 목적지 URL에 괄호나 공백이 포함돼 있어도 구문이 끊기지 않도록 직렬화한다.
 * @param url 원본 URL 문자열
 * @returns Markdown 목적지 표현(`url` 또는 `<url>`)
 */
function formatMarkdownUrlDestination(url: string) {
  const trimmed = url.trim();
  if (!trimmed) {
    return "";
  }

  return /[()\s<>]/.test(trimmed) ? `<${trimmed}>` : trimmed;
}

/**
 * HTML 텍스트 및 속성 값에 안전하게 삽입되도록 특수문자를 이스케이프한다.
 * @param value 이스케이프할 원본 문자열
 * @returns HTML 이스케이프된 문자열
 */
function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * contenteditable에서 브라우저가 연속 스페이스에 주입한 non-breaking space를 일반 공백으로 복원한다.
 * @param text 직렬화할 텍스트
 * @param preserveOriginalNbsp 원본 줄에 실제로 `\u00a0`가 있었는지 여부
 * @returns 공백이 보존된 문자열
 */
function normalizeEditableSpaces(text: string, preserveOriginalNbsp = false) {
  if (preserveOriginalNbsp) {
    return text;
  }

  return text.replace(/\u00a0/g, " ");
}

/**
 * Markdown 인라인 문법을 contenteditable용 HTML로 변환하되 선행·후행 공백과 URL 내부 기호(`_`, `*`, `)`)를 그대로 유지한다.
 * @param markdown Markdown 인라인 문자열
 * @returns 렌더링 가능한 HTML 문자열
 */
function renderInlineMarkdown(markdown: string) {
  const preservedTags: string[] = [];

  /** 치환된 HTML 태그를 플레이스홀더로 보호해 이후 강조(`**`, `_`) 치환이 속성을 손상시키지 않게 한다. */
  const stashTag = (tagHtml: string) => {
    const index = preservedTags.push(tagHtml) - 1;
    return `\u0000MDTAG${index}\u0000`;
  };

  const withTagsStashed = escapeHtml(markdown)
    .replace(
      /!\[([^\]]*)]\((?:&lt;((?:(?!&gt;).)+)&gt;|([^)\s]+))\)/g,
      (_full, alt: string, angleSrc: string | undefined, plainSrc: string | undefined) => {
        const src = angleSrc ?? plainSrc ?? "";
        return stashTag(
          `<img alt="${alt}" src="${src}" class="my-3 max-h-80 max-w-full rounded border border-slate-200 object-contain" />`,
        );
      },
    )
    .replace(
      /\[([^\]]+)]\((?:&lt;((?:(?!&gt;).)+)&gt;|([^)\s]+))\)/g,
      (_full, label: string, angleHref: string | undefined, plainHref: string | undefined) => {
        const href = angleHref ?? plainHref ?? "";
        return stashTag(`<a href="${href}">${label}</a>`);
      },
    );

  return withTagsStashed
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/_([^_]+)_/g, "<em>$1</em>")
    .replace(/\u0000MDTAG(\d+)\u0000/g, (_full, indexText: string) => {
      return preservedTags[Number(indexText)] ?? "";
    });
}

type SerializedLineEntry = {
  text: string;
  sep?: "\r\n" | "\n";
};

/**
 * Markdown 원문을 줄 단위 공백·연속 빈 줄·줄별 구분자·원본 스냅샷을 유지하는 contenteditable HTML로 변환한다.
 * @param markdown Markdown 원문 문자열
 * @returns 렌더링 가능한 HTML 문자열
 */
function markdownToHtml(markdown: string) {
  if (!markdown) {
    return "";
  }

  const lineTokens = splitMarkdownLinesWithSeparators(markdown);
  const html: string[] = [];
  let listItems: string[] = [];

  /**
   * 누적된 목록 항목들을 하나의 `<ul>` 요소로 출력한다.
   */
  function flushList() {
    if (listItems.length === 0) {
      return;
    }

    html.push(`<ul>${listItems.join("")}</ul>`);
    listItems = [];
  }

  for (const { line, sep } of lineTokens) {
    const escapedRawLine = escapeHtml(line);
    const sepAttr =
      sep === "\r\n"
        ? ' data-line-sep="crlf"'
        : sep === "\n"
          ? ' data-line-sep="lf"'
          : "";

    if (line.startsWith("- ")) {
      listItems.push(
        `<li data-raw-line="${escapedRawLine}"${sepAttr}>${renderInlineMarkdown(line.slice(2))}</li>`,
      );
      continue;
    }

    flushList();

    if (line.startsWith("## ")) {
      html.push(
        `<h2 data-raw-line="${escapedRawLine}"${sepAttr}>${renderInlineMarkdown(line.slice(3))}</h2>`,
      );
      continue;
    }

    if (line.length === 0) {
      html.push(
        `<p data-blank-line="true" data-raw-line=""${sepAttr}><br /></p>`,
      );
      continue;
    }

    html.push(
      `<p data-raw-line="${escapedRawLine}"${sepAttr}>${renderInlineMarkdown(line)}</p>`,
    );
  }

  flushList();

  return html.join("");
}

/**
 * 인라인 DOM 노드를 앞뒤 공백 손실 없이 Markdown 조각으로 직렬화한다.
 * @param node 직렬화할 인라인 DOM 노드
 * @param preserveOriginalNbsp 원본에 `\u00a0`가 있었는지 여부
 * @returns 인라인 Markdown 문자열
 */
function inlineNodeToMarkdown(
  node: Node,
  preserveOriginalNbsp = false,
): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return normalizeEditableSpaces(
      node.textContent ?? "",
      preserveOriginalNbsp,
    );
  }

  if (!(node instanceof HTMLElement)) {
    return "";
  }

  const tagName = node.tagName.toLowerCase();

  if (tagName === "br") {
    return "\n";
  }

  if (tagName === "img") {
    const safeAlt = sanitizeMarkdownImageAlt(node.getAttribute("alt") ?? "");
    const formattedSrc = formatMarkdownUrlDestination(
      node.getAttribute("src") ?? "",
    );
    return `![${safeAlt}](${formattedSrc})`;
  }

  const childMarkdown = Array.from(node.childNodes)
    .map((child) => inlineNodeToMarkdown(child, preserveOriginalNbsp))
    .join("");

  if (tagName === "strong" || tagName === "b") {
    return `**${childMarkdown}**`;
  }

  if (tagName === "em" || tagName === "i") {
    return `_${childMarkdown}_`;
  }

  if (tagName === "a") {
    const formattedHref = formatMarkdownUrlDestination(
      node.getAttribute("href") ?? "",
    );
    return `[${childMarkdown}](${formattedHref})`;
  }

  return childMarkdown;
}

/**
 * 블록 요소가 빈 줄 표시용 단독 `<br>`만 담고 있는지 확인한다.
 * @param element 검사할 블록 요소
 * @returns 빈 줄 블록 여부
 */
function isBlankPlaceholderBlock(element: HTMLElement): boolean {
  if (element.childNodes.length === 0) {
    return true;
  }

  if (
    element.childNodes.length === 1 &&
    element.firstChild instanceof HTMLElement &&
    element.firstChild.tagName.toLowerCase() === "br"
  ) {
    return true;
  }

  return false;
}

/**
 * 블록 자식 노드 목록을 앞뒤 공백 손실 없이 인라인 Markdown으로 직렬화한다.
 * 브라우저가 블록 말미에 줄 높이 유지용으로 붙이는 단독 `<br>`은 불필요한 개행으로 중복 직렬화하지 않는다.
 * @param childNodes 블록 내부 자식 노드 목록
 * @param preserveOriginalNbsp 원본에 `\u00a0`가 있었는지 여부
 * @returns 직렬화된 인라인 Markdown 문자열
 */
function serializeBlockInlineChildren(
  childNodes: NodeListOf<ChildNode>,
  preserveOriginalNbsp = false,
): string {
  const nodes = Array.from(childNodes);

  if (nodes.length > 1) {
    const last = nodes[nodes.length - 1];
    const prev = nodes[nodes.length - 2];
    const isLastBr =
      last instanceof HTMLElement && last.tagName.toLowerCase() === "br";
    const isPrevBr =
      prev instanceof HTMLElement && prev.tagName.toLowerCase() === "br";

    if (isLastBr && !isPrevBr) {
      nodes.pop();
    }
  }

  return nodes
    .map((child) => inlineNodeToMarkdown(child, preserveOriginalNbsp))
    .join("");
}

/**
 * 단일 리프 블록 요소(`p`, `div`, `h2`, `li`)를 줄 단위 Markdown 문자열로 직렬화한다.
 * 초기 렌더링 이후 변경되지 않은 블록은 `data-raw-line` 원문을 그대로 복원한다.
 * @param block 직렬화할 블록 요소
 * @param ignoreBaseline 초기 기준선 계산 중인지 여부
 * @returns 해당 블록의 Markdown 줄 문자열
 */
function serializeBlockElement(
  block: HTMLElement,
  ignoreBaseline = false,
): string {
  const rawLine = block.dataset.rawLine;
  const baselineMd = block.dataset.baselineMd;
  const preserveNbsp = typeof rawLine === "string" && rawLine.includes("\u00a0");
  const tagName = block.tagName.toLowerCase();

  let currentSerialized: string;

  if (isBlankPlaceholderBlock(block)) {
    currentSerialized = tagName === "h2" ? "## " : tagName === "li" ? "- " : "";
  } else {
    const inlineContent = serializeBlockInlineChildren(
      block.childNodes,
      preserveNbsp,
    );

    if (tagName === "h2") {
      currentSerialized = `## ${inlineContent}`;
    } else if (tagName === "li") {
      currentSerialized = `- ${inlineContent}`;
    } else {
      currentSerialized = inlineContent;
    }
  }

  if (
    !ignoreBaseline &&
    rawLine !== undefined &&
    baselineMd !== undefined &&
    currentSerialized === baselineMd
  ) {
    return rawLine;
  }

  return currentSerialized;
}

/**
 * 초기 HTML 주입 직후 각 리프 블록의 기준 직렬화 값을 기록해 미수정 블록의 원문 보존에 사용한다.
 * @param root 편집기 루트 요소
 */
function stampEditorBaselines(root: HTMLElement) {
  for (const block of root.querySelectorAll<HTMLElement>("p, h2, li")) {
    if (block.querySelector("ul, ol, li, p, div, h2") === null) {
      block.dataset.baselineMd = serializeBlockElement(block, true);
    }
  }
}

/**
 * 블록 요소에 저장된 원본 줄 끝 구분자 속성을 읽는다.
 * @param block 검사할 블록 요소
 * @returns 기록된 줄바꿈 구분자 또는 미기록 시 undefined
 */
function readBlockLineSeparator(block: HTMLElement): "\r\n" | "\n" | undefined {
  if (block.dataset.lineSep === "crlf") {
    return "\r\n";
  }

  if (block.dataset.lineSep === "lf") {
    return "\n";
  }

  return undefined;
}

/**
 * 컨테이너 내부의 블록(`ul`, `ol`, `li`, `p`, `div`, `h2`)과 최상위 인라인 노드를 재귀 순회하여
 * 브라우저 `execCommand`가 `<p><ul><li>...</li></ul></p>` 같은 중첩 블록을 만들더라도 줄별 구분자와 함께 수집한다.
 * @param container 순회할 부모 요소
 * @param entries 누적할 줄·구분자 배열
 * @param inheritedSep 상위 블록에서 물려받은 줄바꿈 구분자
 */
function collectMarkdownLines(
  container: HTMLElement,
  entries: SerializedLineEntry[],
  inheritedSep?: "\r\n" | "\n",
) {
  let pendingInlineBuffer = "";

  /**
   * 블록 바깥에 직접 놓인 인라인 노드 묶음을 한 줄로 밀어 넣는다.
   * @param explicitSep 명시적 줄바꿈 구분자
   */
  function flushInlineBuffer(explicitSep?: "\r\n" | "\n") {
    if (pendingInlineBuffer.length > 0) {
      entries.push({
        sep: explicitSep ?? inheritedSep,
        text: pendingInlineBuffer,
      });
      pendingInlineBuffer = "";
    }
  }

  for (const child of Array.from(container.childNodes)) {
    if (child instanceof HTMLElement) {
      const tagName = child.tagName.toLowerCase();

      if (tagName === "ul" || tagName === "ol") {
        flushInlineBuffer();
        collectMarkdownLines(child, entries, inheritedSep);
        continue;
      }

      if (
        tagName === "p" ||
        tagName === "div" ||
        tagName === "h2" ||
        tagName === "li"
      ) {
        flushInlineBuffer();
        const blockSep = readBlockLineSeparator(child) ?? inheritedSep;

        if (child.querySelector("ul, ol, li, p, div, h2") !== null) {
          collectMarkdownLines(child, entries, blockSep);
        } else {
          entries.push({
            sep: blockSep,
            text: serializeBlockElement(child),
          });
        }
        continue;
      }

      if (tagName === "br") {
        entries.push({
          sep: "\n",
          text: pendingInlineBuffer,
        });
        pendingInlineBuffer = "";
        continue;
      }
    }

    pendingInlineBuffer += inlineNodeToMarkdown(child);
  }

  flushInlineBuffer();
}

/**
 * contenteditable DOM을 줄 끝 공백·들여쓰기·연속 개행·줄별 혼합 구분자(`CRLF`/`LF`) 손실 없이 Markdown 문자열로 변환한다.
 * @param element 편집기 루트 요소
 * @returns 직렬화된 Markdown 원문
 */
function editorToMarkdown(element: HTMLElement): string {
  if (element.childNodes.length === 0) {
    return "";
  }

  const entries: SerializedLineEntry[] = [];
  collectMarkdownLines(element, entries);

  if (
    entries.length === 1 &&
    entries[0]?.text === "" &&
    element.textContent === ""
  ) {
    const onlyChild = element.firstChild;
    if (
      onlyChild instanceof HTMLElement &&
      onlyChild.dataset.blankLine !== "true" &&
      isBlankPlaceholderBlock(onlyChild)
    ) {
      return "";
    }
  }

  let output = "";

  for (let index = 0; index < entries.length; index += 1) {
    const current = entries[index];
    output += current.text;

    if (index + 1 < entries.length) {
      output += current.sep ?? "\n";
    }
  }

  return output;
}

/**
 * 브라우저 selection을 지정한 range로 복원한다.
 * @param range 복원할 range
 */
function restoreSelection(range: Range | null) {
  if (!range) {
    return;
  }

  const selection = window.getSelection();

  selection?.removeAllRanges();
  selection?.addRange(range);
}

/**
 * 서식 도구와 원문 보존 직렬화(및 원문 직접 편집 전환)를 지원하는 Markdown 편집기를 렌더링한다.
 * @param props Markdown 값과 변경 핸들러
 * @returns 공백·개행·줄별 구분자를 보존하는 Markdown 편집기
 */
export const RichMarkdownEditor = forwardRef<
  RichMarkdownEditorHandle,
  RichMarkdownEditorProps
>(function RichMarkdownEditor(
  { disabled = false, id, onChange, onImageButtonClick, value },
  ref,
) {
  const editorRef = useRef<HTMLDivElement | null>(null);
  const rawTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const lastSelectionRef = useRef<Range | null>(null);
  const isDirtySinceSyncRef = useRef(false);
  const [isRawMode, setIsRawMode] = useState(false);

  useEffect(() => {
    if (isRawMode) {
      isDirtySinceSyncRef.current = false;
      return;
    }

    const editor = editorRef.current;

    if (!editor || document.activeElement === editor) {
      return;
    }

    if (editorToMarkdown(editor) !== value) {
      editor.innerHTML = markdownToHtml(value);
      stampEditorBaselines(editor);
    }

    isDirtySinceSyncRef.current = false;
  }, [isRawMode, value]);

  /**
   * 현재 편집기 selection을 저장한다.
   */
  function saveSelection() {
    if (isRawMode) {
      return;
    }

    const selection = window.getSelection();

    if (!selection || selection.rangeCount === 0) {
      return;
    }

    const range = selection.getRangeAt(0);

    if (editorRef.current?.contains(range.commonAncestorContainer)) {
      lastSelectionRef.current = range.cloneRange();
    }
  }

  /**
   * 실제 편집 입력이 일어난 편집기 DOM을 원문 공백·줄바꿈 보존 규칙에 따라 Markdown 상태로 반영한다.
   */
  function commitEditorChange() {
    const editor = editorRef.current;

    if (!editor) {
      return;
    }

    isDirtySinceSyncRef.current = true;
    saveSelection();
    const nextMarkdown = editorToMarkdown(editor);
    isDirtySinceSyncRef.current = false;

    if (nextMarkdown !== value) {
      onChange(nextMarkdown);
    }
  }

  /**
   * 포커스 해제 시 실제 DOM 편집이 있었던 경우에만 변경 사항을 반영한다.
   */
  function handleEditorBlur() {
    saveSelection();

    if (isDirtySinceSyncRef.current) {
      commitEditorChange();
    }
  }

  /**
   * contenteditable 명령을 실행하고 Markdown 상태를 갱신한다.
   * @param command document.execCommand 명령
   * @param commandValue 명령에 전달할 값
   */
  function runCommand(command: string, commandValue?: string) {
    if (disabled || isRawMode) {
      return;
    }

    editorRef.current?.focus();
    restoreSelection(lastSelectionRef.current);
    document.execCommand(command, false, commandValue);
    commitEditorChange();
  }

  /**
   * 현재 선택 영역을 h2 또는 일반 문단으로 전환한다.
   */
  function toggleHeading() {
    const selection = window.getSelection();
    const anchor = selection?.anchorNode;
    const element =
      anchor instanceof HTMLElement ? anchor : anchor?.parentElement ?? null;
    const heading = element?.closest("h2");

    runCommand("formatBlock", heading ? "p" : "h2");
  }

  /**
   * 링크 URL을 입력받아 선택 영역에 링크를 적용한다.
   */
  function createLink() {
    if (disabled || isRawMode) {
      return;
    }

    const url = window.prompt("연결할 URL을 입력하세요.");

    if (!url) {
      return;
    }

    runCommand("createLink", url);
  }

  /**
   * 이미지 선택 전 현재 커서 위치를 저장한다.
   */
  function handleImageButtonClick() {
    saveSelection();
    onImageButtonClick();
  }

  /**
   * 서식 편집 보기와 원문 Markdown 직접 편집 보기를 전환한다.
   * 서식 편집 중 실제 변경이 없었던 경우 기존 원문 문자열을 그대로 보존한다.
   */
  function toggleRawMode() {
    if (disabled) {
      return;
    }

    if (!isRawMode && isDirtySinceSyncRef.current && editorRef.current) {
      commitEditorChange();
    }

    setIsRawMode((current) => !current);
  }

  /**
   * 외부에서 업로드한 이미지 URL을 현재 커서 위치에 삽입한다.
   * @param fileName 이미지 파일 이름
   * @param fileUrl 이미지 URL
   * @returns 실제 편집기 본문에 이미지가 삽입되었으면 true
   */
  function insertImage(fileName: string, fileUrl: string): boolean {
    if (disabled || !fileUrl.trim()) {
      return false;
    }

    const safeAlt = sanitizeMarkdownImageAlt(fileName) || "프로젝트 이미지";

    if (isRawMode) {
      const textarea = rawTextareaRef.current;
      const snippet = `![${safeAlt}](${formatMarkdownUrlDestination(fileUrl)})`;

      if (!textarea) {
        const appended = value ? `${value}\n${snippet}` : snippet;
        onChange(appended);
        return true;
      }

      const domValue = textarea.value;
      const start = textarea.selectionStart ?? domValue.length;
      const end = textarea.selectionEnd ?? domValue.length;
      const nextDomValue = `${domValue.slice(0, start)}${snippet}${domValue.slice(end)}`;
      onChange(
        reconcileRawTextareaLineEndings(
          value,
          nextDomValue,
          start + snippet.length,
        ),
      );
      return true;
    }

    const editor = editorRef.current;
    if (!editor?.isContentEditable) return false;
    editor.focus();
    const savedRange = lastSelectionRef.current;
    const range =
      savedRange && editor.contains(savedRange.commonAncestorContainer)
        ? savedRange
        : document.createRange();
    if (range !== savedRange) {
      range.selectNodeContents(editor);
      range.collapse(false);
    }
    restoreSelection(range);
    const existingImages = new Set(editor.querySelectorAll("img"));
    document.execCommand("insertImage", false, fileUrl);

    // 같은 URL을 본문 중간에 다시 넣어도 기존 이미지의 이름·스타일을 바꾸지 않는다.
    const image = Array.from(editor.querySelectorAll("img")).find(
      (candidate) => !existingImages.has(candidate),
    );

    if (!image) {
      return false;
    }

    image.setAttribute("alt", safeAlt);
    image.classList.add(
      "my-3",
      "max-h-80",
      "max-w-full",
      "rounded",
      "border",
      "border-slate-200",
      "object-contain",
    );
    commitEditorChange();
    return true;
  }

  useImperativeHandle(ref, () => ({ insertImage }));

  return (
    <div className="mt-3">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md bg-slate-100 p-1">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            title="제목"
            onClick={toggleHeading}
            className="inline-flex size-8 items-center justify-center rounded text-slate-700 hover:bg-white hover:text-main-10 disabled:opacity-40"
            disabled={disabled || isRawMode}
          >
            <Heading2 className="size-4" aria-hidden="true" />
            <span className="sr-only">제목 삽입</span>
          </button>
          <button
            type="button"
            title="굵게"
            onClick={() => runCommand("bold")}
            className="inline-flex size-8 items-center justify-center rounded text-slate-700 hover:bg-white hover:text-main-10 disabled:opacity-40"
            disabled={disabled || isRawMode}
          >
            <Bold className="size-4" aria-hidden="true" />
            <span className="sr-only">굵게</span>
          </button>
          <button
            type="button"
            title="기울임"
            onClick={() => runCommand("italic")}
            className="inline-flex size-8 items-center justify-center rounded text-slate-700 hover:bg-white hover:text-main-10 disabled:opacity-40"
            disabled={disabled || isRawMode}
          >
            <Italic className="size-4" aria-hidden="true" />
            <span className="sr-only">기울임</span>
          </button>
          <button
            type="button"
            title="목록"
            onClick={() => runCommand("insertUnorderedList")}
            className="inline-flex size-8 items-center justify-center rounded text-slate-700 hover:bg-white hover:text-main-10 disabled:opacity-40"
            disabled={disabled || isRawMode}
          >
            <List className="size-4" aria-hidden="true" />
            <span className="sr-only">목록 삽입</span>
          </button>
          <button
            type="button"
            title="링크"
            onClick={createLink}
            className="inline-flex size-8 items-center justify-center rounded text-slate-700 hover:bg-white hover:text-main-10 disabled:opacity-40"
            disabled={disabled || isRawMode}
          >
            <LinkIcon className="size-4" aria-hidden="true" />
            <span className="sr-only">링크 삽입</span>
          </button>
          <button
            type="button"
            title="이미지"
            onClick={handleImageButtonClick}
            className="inline-flex size-8 items-center justify-center rounded text-slate-700 hover:bg-white hover:text-main-10 disabled:opacity-40"
            disabled={disabled}
          >
            <ImagePlus className="size-4" aria-hidden="true" />
            <span className="sr-only">이미지 삽입</span>
          </button>
        </div>

        <button
          type="button"
          onClick={toggleRawMode}
          aria-pressed={isRawMode}
          disabled={disabled}
          className="inline-flex h-8 items-center gap-1.5 rounded border border-slate-300 bg-white px-2.5 text-xs font-bold text-slate-800 transition hover:border-main-20 hover:text-main-10 disabled:opacity-40"
        >
          <Code2 className="size-3.5" aria-hidden="true" />
          Markdown 원문 편집
        </button>
      </div>

      {isRawMode ? (
        <textarea
          id={id}
          ref={rawTextareaRef}
          aria-label="프로젝트 본문"
          disabled={disabled}
          value={value.replace(/\r\n/g, "\n")}
          onChange={(event) => {
            const caretAfter =
              typeof event.currentTarget.selectionEnd === "number"
                ? event.currentTarget.selectionEnd
                : undefined;
            const nextValue = reconcileRawTextareaLineEndings(
              value,
              event.currentTarget.value,
              caretAfter,
            );
            if (nextValue !== value) {
              onChange(nextValue);
            }
          }}
          placeholder="Markdown 원문을 그대로 편집합니다. 공백·들여쓰기·줄바꿈이 원문 그대로 유지됩니다."
          className="min-h-72 w-full border border-slate-400 bg-white px-4 py-4 font-mono text-sm leading-7 text-slate-950 outline-none transition placeholder:text-slate-500 focus:border-main-10 focus:ring-2 focus:ring-main-20 disabled:bg-slate-50"
        />
      ) : (
        <div
          id={id}
          ref={editorRef}
          role="textbox"
          aria-label="프로젝트 본문"
          aria-multiline="true"
          aria-disabled={disabled}
          contentEditable={!disabled}
          suppressContentEditableWarning
          onInput={commitEditorChange}
          onKeyUp={saveSelection}
          onMouseUp={saveSelection}
          onBlur={handleEditorBlur}
          className="min-h-72 w-full overflow-y-auto whitespace-pre-wrap border border-slate-400 bg-white px-4 py-4 text-base leading-8 text-slate-950 outline-none transition empty:before:text-slate-500 empty:before:content-[attr(data-placeholder)] focus:border-main-10 focus:ring-2 focus:ring-main-20 [&_a]:font-semibold [&_a]:text-main-10 [&_h2]:mb-3 [&_h2]:mt-5 [&_h2]:text-2xl [&_h2]:font-extrabold [&_li]:ml-5 [&_li]:list-disc [&_p]:mb-3"
          data-placeholder="프로젝트 소개를 작성하세요. 굵게, 제목, 목록 버튼을 사용할 수 있습니다."
        />
      )}
    </div>
  );
});
