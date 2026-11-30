import { useRef, useState } from "react";
import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, spyOn, userEvent, within } from "storybook/test";
import { ScenarioControls, useScenarioReset } from "../../../../../.storybook/scenario-controls";
import { RichMarkdownEditor, type RichMarkdownEditorHandle } from "./rich-markdown-editor";
import { editorImage, editorMarkdown } from "./rich-markdown-editor.story-fixtures";
import { clearEditorSelection, isEditorDocsEmbed, selectEditorContents } from "./rich-markdown-editor.story-helpers";

type EditorArgs = { initialMarkdown: string; disabled: boolean; imageName: string; imageUrl: string; onChange: (value: string) => void; onImageButtonClick: () => void };

/** 초기 Controls와 실제 Markdown을 안정된 React 상태로 제어하며 명시적 초기화에서만 새 편집기를 만든다. */
function EditorPlayground(args: EditorArgs) {
  const [value, setValue] = useState(args.initialMarkdown);
  const [lastControlValue, setLastControlValue] = useState(args.initialMarkdown);
  // Controls의 외부 변경만 동기화한다. 입력은 아래 local state로 즉시 제어하며 remount하지 않는다.
  if (lastControlValue !== args.initialMarkdown) { setLastControlValue(args.initialMarkdown); setValue(args.initialMarkdown); }
  const ref = useRef<RichMarkdownEditorHandle>(null);
  const { instanceKey, reset } = useScenarioReset();
  /** 실제 편집 DOM에서 전달된 Markdown을 상태와 관찰 출력에 반영한다. */
  function change(value: string) { setValue(value); args.onChange(value); }
  /** 이미지 선택 callback 이후 기존 imperative API로 로컬 이미지를 삽입한다. */
  function insertImage() { args.onImageButtonClick(); ref.current?.insertImage(args.imageName, args.imageUrl); }
  /** 기본 예시와 선택 영역을 복원한다. */
  function resetEditor() { clearEditorSelection(); setValue(args.initialMarkdown); reset(); }
  return <main className="mx-auto max-w-4xl p-4">
    <h1 className="text-xl font-bold">Markdown 편집기</h1>
    <ScenarioControls onReset={resetEditor} />
    <RichMarkdownEditor key={instanceKey} id="standalone-editor" ref={ref} value={value} disabled={args.disabled} onChange={change} onImageButtonClick={insertImage} />
    <h2 className="mt-4 font-bold">onChange Markdown</h2>
    <pre data-testid="markdown-output" className="whitespace-pre-wrap break-all">{value}</pre>
  </main>;
}

const meta = {
  title: "Features/Project/RichMarkdownEditor",
  component: EditorPlayground,
  args: { initialMarkdown: editorMarkdown, disabled: false, imageName: editorImage.name, imageUrl: editorImage.url, onChange: fn(), onImageButtonClick: fn() },
  argTypes: {
    initialMarkdown: { control: "text", description: "초기 Markdown. Controls 변경과 초기화에 적용하며 입력 중에는 아래 onChange 출력을 갱신한다." },
    disabled: { control: "boolean" },
    imageName: { control: "text" }, imageUrl: { control: "text", description: "이미지 버튼 callback이 ref.insertImage에 전달할 로컬 fixture URL" },
    onChange: { control: false }, onImageButtonClick: { control: false },
  },
  parameters: { layout: "fullscreen", docs: { story: { inline: false, height: "650px" }, description: { component: "Docs는 iframe별 초기 상태와 수동 조작을 제공하며 자동 play는 Canvas와 Vitest에서 실행한다. 실제 contenteditable·Selection·document.execCommand를 사용한다. Playground는 자동 조작하지 않는다. 링크만 window.prompt를 사용하며 이미지는 callback→ref.insertImage 경로다. 이미지 업로드/외부 서버 성공을 뜻하지 않는다. disabled는 사용자 입력·toolbar·ref 이미지 삽입을 막는다. 업로드가 끝나 편집 가능 상태가 반영된 뒤 ref API로 이미지를 삽입한다." } } },
  /** 선택·콜백 기록을 스토리마다 정리한다. */
  beforeEach() { clearEditorSelection(); return clearEditorSelection; },
} satisfies Meta<EditorArgs>;
export default meta;
type Story = StoryObj<EditorArgs>;

export const Playground: Story = {};
export const Empty: Story = { args: { initialMarkdown: "" } };
export const Disabled: Story = {
  args: { disabled: true },
  /** disabled 편집기와 모든 toolbar가 사용자 입력을 막는지 확인한다. */
  async play({ canvasElement, args }) { if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    const editor = canvas.getByRole("textbox", { name: "프로젝트 본문" });
    await expect(editor).toHaveAttribute("contenteditable", "false");
    await expect(editor).toHaveAttribute("aria-disabled", "true");
    for (const name of ["제목 삽입", "굵게", "기울임", "목록 삽입", "링크 삽입", "이미지 삽입", "Markdown 원문 편집"]) await expect(canvas.getByRole("button", { name })).toBeDisabled();
    await expect(args.onImageButtonClick).not.toHaveBeenCalled();
  },
};
export const TypingAndReset: Story = {
  args: { initialMarkdown: "" },
  /** 연속 입력·focus·controlled 출력과 명시적 초기화를 확인한다. */
  async play({ canvasElement }) { if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    const editor = canvas.getByRole("textbox", { name: "프로젝트 본문" });
    await userEvent.click(editor);
    await userEvent.type(editor, "실제 입력");
    await expect(editor).toHaveFocus();
    await expect(canvas.getByTestId("markdown-output")).toHaveTextContent("실제 입력");
    await userEvent.click(canvas.getByRole("button", { name: "시나리오 초기화" }));
    await expect(canvas.getByTestId("markdown-output")).toBeEmptyDOMElement();
  },
};
/** 선택한 문자열에 실제 브라우저 서식을 적용하고 DOM과 Markdown을 함께 검사한다. */
function formattingStory(button: string, selector: string, expected: string): Story {
  return { args: { initialMarkdown: "서식" }, async play({ canvasElement }) { if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    const editor = canvas.getByRole("textbox", { name: "프로젝트 본문" });
    selectEditorContents(editor);
    await userEvent.click(canvas.getByRole("button", { name: button }));
    await expect(editor.querySelector(selector)).toHaveTextContent("서식");
    await expect(canvas.getByTestId("markdown-output")).toHaveTextContent(expected);
  } };
}
export const Heading = formattingStory("제목 삽입", "h2", "## 서식");
export const Bold = formattingStory("굵게", "b,strong", "**서식**");
export const Italic = formattingStory("기울임", "i,em", "_서식_");
export const UnorderedList = formattingStory("목록 삽입", "ul li", "- 서식");
export const LinkPrompt: Story = {
  args: { initialMarkdown: "링크" },
  /** execCommand를 그대로 실행하고 URL prompt의 응답과 취소만 로컬에서 제어한다. */
  async play({ canvasElement }) { if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    const editor = canvas.getByRole("textbox", { name: "프로젝트 본문" });
    const prompt = spyOn(window, "prompt").mockReturnValue("/projects");
    try {
      selectEditorContents(editor);
      await userEvent.click(canvas.getByRole("button", { name: "링크 삽입" }));
      await expect(prompt).toHaveBeenCalledWith("연결할 URL을 입력하세요.");
      await expect(editor.querySelector("a")).toHaveAttribute("href", "/projects");
      await expect(canvas.getByTestId("markdown-output")).toHaveTextContent("[링크](/projects)");
      prompt.mockReturnValue(null);
      selectEditorContents(editor);
      await userEvent.click(canvas.getByRole("button", { name: "링크 삽입" }));
      await expect(canvas.getByTestId("markdown-output")).toHaveTextContent("[링크](/projects)");
    } finally { prompt.mockRestore(); clearEditorSelection(); }
  },
};
export const ImageCallback: Story = {
  args: { initialMarkdown: "" },
  /** 이미지 버튼 callback과 ref 삽입이 실제 img와 Markdown을 만드는지 확인한다. */
  async play({ canvasElement, args }) { if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("textbox", { name: "프로젝트 본문" }));
    await userEvent.click(canvas.getByRole("button", { name: "이미지 삽입" }));
    await expect(args.onImageButtonClick).toHaveBeenCalledTimes(1);
    await expect(args.onChange).toHaveBeenLastCalledWith(`![${editorImage.name}](${editorImage.url})`);
    await expect(canvas.getByRole("img", { name: editorImage.name })).toHaveAttribute("src", editorImage.url);
    await expect(canvas.getByTestId("markdown-output")).toHaveTextContent(`![${editorImage.name}](${editorImage.url})`);
  },
};

export const WhitespaceAndRawModePreserved: Story = {
  args: {
    initialMarkdown: "첫 줄 두 칸 줄바꿈  \n    네 칸 들여쓰기 코드\n\n\n세 줄 개행 뒤 마지막 문단",
  },
  /** 일부 줄만 편집해도 변경하지 않은 줄의 두 칸 줄바꿈·들여쓰기·연속 개행이 그대로 보존되는지 확인한다. */
  async play({ canvasElement, args }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    const lastParagraph = await canvas.findByText("세 줄 개행 뒤 마지막 문단");

    const range = document.createRange();
    range.selectNodeContents(lastParagraph);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    await userEvent.keyboard(" 추가");
    const expectedAfterRichEdit =
      "첫 줄 두 칸 줄바꿈  \n    네 칸 들여쓰기 코드\n\n\n세 줄 개행 뒤 마지막 문단 추가";
    await expect(args.onChange).toHaveBeenLastCalledWith(expectedAfterRichEdit);

    await userEvent.click(canvas.getByRole("button", { name: "Markdown 원문 편집" }));
    const rawTextbox = canvas.getByRole("textbox", { name: "프로젝트 본문" });
    await expect(rawTextbox).toHaveValue(expectedAfterRichEdit);
  },
};

export const MixedLineEndingsPreserved: Story = {
  args: {
    initialMarkdown: "첫 줄 CRLF\r\n둘째 줄 LF\n셋째 줄",
  },
  /** 혼합 줄바꿈(CRLF+LF) 원문은 무변경 포커스 해제·모드 전환 시 변형되지 않고, 원문 모드와 서식 모드 부분 편집 모두에서 미수정 줄의 구분자를 보존한다. */
  async play({ canvasElement, args }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    const editor = canvas.getByRole("textbox", { name: "프로젝트 본문" });
    await canvas.findByText("셋째 줄");

    // 무변경 포커스 후 해제 시 onChange가 불필요하게 호출되지 않는다.
    await userEvent.click(editor);
    await userEvent.click(canvas.getByRole("heading", { name: "Markdown 편집기" }));
    await expect(args.onChange).not.toHaveBeenCalled();

    // 원문 편집 모드로 전환한 뒤 마지막 줄 끝에 직접 타이핑해도 앞선 CRLF와 LF 구분자가 각각 보존된다.
    await userEvent.click(canvas.getByRole("button", { name: "Markdown 원문 편집" }));
    await expect(args.onChange).not.toHaveBeenCalled();
    const rawTextarea = canvas.getByRole("textbox", { name: "프로젝트 본문" }) as HTMLTextAreaElement;
    await userEvent.click(rawTextarea);
    rawTextarea.setSelectionRange(rawTextarea.value.length, rawTextarea.value.length);
    await userEvent.keyboard(" 원문");
    await expect(args.onChange).toHaveBeenLastCalledWith(
      "첫 줄 CRLF\r\n둘째 줄 LF\n셋째 줄 원문",
    );

    // 다시 서식 모드로 돌아가 마지막 줄에 이어서 입력해도 줄별 구분자가 그대로 유지된다.
    await userEvent.click(canvas.getByRole("button", { name: "Markdown 원문 편집" }));
    const thirdParagraph = await canvas.findByText("셋째 줄 원문");
    const range = document.createRange();
    range.selectNodeContents(thirdParagraph);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    await userEvent.keyboard(" 서식");
    await expect(args.onChange).toHaveBeenLastCalledWith(
      "첫 줄 CRLF\r\n둘째 줄 LF\n셋째 줄 원문 서식",
    );
  },
};

export const DuplicateLinesMixedLineEndingsDeleted: Story = {
  args: {
    initialMarkdown: "A\r\nA\nB",
  },
  /** 같은 내용의 줄이 반복되는 혼합 개행(`A\\r\\nA\\nB`)에서 첫 줄 삭제 시 `A\\nB`, 둘째 줄 삭제 시 `A\\r\\nB`로 미수정 줄의 개행 구분자를 정확히 보존한다. */
  async play({ canvasElement, args }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);

    await userEvent.click(canvas.getByRole("button", { name: "Markdown 원문 편집" }));
    const firstTextarea = canvas.getByRole("textbox", { name: "프로젝트 본문" }) as HTMLTextAreaElement;
    await userEvent.click(firstTextarea);
    firstTextarea.setSelectionRange(0, 2);
    await userEvent.keyboard("{Backspace}");
    await expect(args.onChange).toHaveBeenLastCalledWith("A\nB");

    await userEvent.click(canvas.getByRole("button", { name: "시나리오 초기화" }));
    await userEvent.click(canvas.getByRole("button", { name: "Markdown 원문 편집" }));
    const secondTextarea = canvas.getByRole("textbox", { name: "프로젝트 본문" }) as HTMLTextAreaElement;
    await userEvent.click(secondTextarea);
    secondTextarea.setSelectionRange(2, 4);
    await userEvent.keyboard("{Backspace}");
    await expect(args.onChange).toHaveBeenLastCalledWith("A\r\nB");
  },
};

export const PresignedImageSpecialCharsPreserved: Story = {
  args: {
    initialMarkdown:
      "설명 ![언더스코어](https://bucket.s3.ap-northeast-2.amazonaws.com/projects/42/my_file_name.png?X-Amz-Signature=sig_1_a)\n![괄호](<https://bucket.s3.ap-northeast-2.amazonaws.com/projects/42/결과)최종.png?X-Amz-Signature=sig2>) 끝",
  },
  /** 언더스코어 다중 포함 URL과 괄호 포함 꺾쇠 URL이 재편집 시 <em> 치환이나 구문 끊김 없이 보존되는지 검증한다. */
  async play({ args, canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    const editor = canvas.getByRole("textbox", { name: "프로젝트 본문" });
    const underscoreImg = within(editor).getByRole("img", { name: "언더스코어" });
    const parenImg = within(editor).getByRole("img", { name: "괄호" });

    await expect(underscoreImg).toHaveAttribute(
      "src",
      "https://bucket.s3.ap-northeast-2.amazonaws.com/projects/42/my_file_name.png?X-Amz-Signature=sig_1_a",
    );
    await expect(parenImg).toHaveAttribute(
      "src",
      "https://bucket.s3.ap-northeast-2.amazonaws.com/projects/42/결과)최종.png?X-Amz-Signature=sig2",
    );

    const endText = await within(editor).findByText(/끝/);
    const range = document.createRange();
    range.selectNodeContents(endText);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    await userEvent.keyboard("!");
    await expect(args.onChange).toHaveBeenLastCalledWith(
      "설명 ![언더스코어](https://bucket.s3.ap-northeast-2.amazonaws.com/projects/42/my_file_name.png?X-Amz-Signature=sig_1_a)\n![괄호](<https://bucket.s3.ap-northeast-2.amazonaws.com/projects/42/결과)최종.png?X-Amz-Signature=sig2>) 끝!",
    );

    const firstParagraph = await within(editor).findByText(/설명/);
    const firstRange = document.createRange();
    firstRange.selectNodeContents(firstParagraph);
    firstRange.collapse(false);
    selection?.removeAllRanges();
    selection?.addRange(firstRange);

    await userEvent.keyboard(" 확인");
    await expect(args.onChange).toHaveBeenLastCalledWith(
      "설명 ![언더스코어](https://bucket.s3.ap-northeast-2.amazonaws.com/projects/42/my_file_name.png?X-Amz-Signature=sig_1_a) 확인\n![괄호](<https://bucket.s3.ap-northeast-2.amazonaws.com/projects/42/결과)최종.png?X-Amz-Signature=sig2>) 끝!",
    );
  },
};

