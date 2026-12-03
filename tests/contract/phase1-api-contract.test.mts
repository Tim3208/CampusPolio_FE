import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import * as nodeModule from "node:module";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

type ResolveHookContext = {
  parentURL?: string;
};

type ResolveHookResult = {
  shortCircuit?: boolean;
  url: string;
};

type NextResolveFn = (
  specifier: string,
  context: ResolveHookContext
) => ResolveHookResult;

type LoadHookResult = {
  format: string;
  shortCircuit?: boolean;
  source: string;
};

type NextLoadFn = (url: string, context: unknown) => LoadHookResult;

type RegisterHooksFn = (hooks: {
  resolve: (
    specifier: string,
    context: ResolveHookContext,
    nextResolve: NextResolveFn
  ) => ResolveHookResult;
  load?: (
    url: string,
    context: unknown,
    nextLoad: NextLoadFn
  ) => LoadHookResult;
}) => void;

const registerModuleHooks = (
  nodeModule as unknown as { registerHooks: RegisterHooksFn }
).registerHooks;

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const srcRoot = resolve(repoRoot, "src");
const requireFromRepo = createRequire(import.meta.url);
const ts = requireFromRepo("typescript") as typeof import("typescript");

/** 확장자 없는 TS 경로를 실제 파일 또는 디렉터리 index.ts로 연결한다. */
function resolveTsCandidate(basePath: string): string | undefined {
  for (const candidate of [
    basePath,
    `${basePath}.ts`,
    `${basePath}.tsx`,
    resolve(basePath, "index.ts"),
    resolve(basePath, "index.tsx"),
  ]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return pathToFileURL(candidate).href;
    }
  }
  return undefined;
}

registerModuleHooks({
  /** 테스트 프로세스 안에서 Next `@/*` 별칭과 TS 상대 경로를 해석한다. */
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/navigation" || specifier === "next/link") {
      return nextResolve(`${specifier}.js`, context);
    }
    if (specifier.startsWith("@/")) {
      const target = resolveTsCandidate(resolve(srcRoot, specifier.slice(2)));
      if (target) {
        return { shortCircuit: true, url: target };
      }
    }
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file:")
    ) {
      const parentDir = dirname(fileURLToPath(context.parentURL));
      const target = resolveTsCandidate(resolve(parentDir, specifier));
      if (target) {
        return { shortCircuit: true, url: target };
      }
    }
    return nextResolve(specifier, context);
  },
  /** slice 공개 index.ts가 `.tsx` UI 모듈을 함께 공개해도 Node 테스트에서 읽을 수 있도록 변환한다. */
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && url.endsWith(".tsx")) {
      const rawSource = readFileSync(fileURLToPath(url), "utf8");
      const transpiled = ts.transpileModule(rawSource, {
        compilerOptions: {
          jsx: ts.JsxEmit.ReactJSX,
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
        },
        fileName: fileURLToPath(url),
      });
      return {
        format: "module",
        shortCircuit: true,
        source: transpiled.outputText,
      };
    }
    return nextLoad(url, context);
  },
});

const {
  apiRequest,
  ApiError,
  extractAccessTokenCookiePair,
  getServerAccessTokenHeaders,
} = await import("../../src/shared/api/index.ts");
const {
  findUnrestorableProjectOriginIssue,
  isProjectOwner,
  MAX_PROJECT_FILE_SIZE_BYTES,
  MAX_PROJECT_SEARCH_PAGE,
  publishProject,
  removeProjectAssetReferencesFromMarkdown,
  searchProjects,
  updateProject,
  containsEphemeralProjectAssetReference,
  isSameProjectStorageAssetUrl,
  validateProjectUploadImageFile,
  validateProjectWritePayload,
} = await import("../../src/entities/project/index.ts");
const {
  mapProjectEditorError,
  reconcileRawTextareaLineEndings,
} = await import("../../src/features/project/project-editor/index.ts");

test("1단계 공통 apiRequest: 204, 정상/비정상 200, code 포함 4xx, 비JSON 5xx를 구분한다", async () => {
  const originalFetch = globalThis.fetch;

  try {
    /** 헤더 없는 204 빈 성공 응답을 모사한다. */
    globalThis.fetch = async () => new Response(null, { status: 204 });
    const noHeader204 = await apiRequest("/api/users/me", { method: "DELETE" });
    assert.deepEqual(noHeader204, { success: true });

    /** JSON content-type 헤더만 있는 204 응답을 모사한다. */
    globalThis.fetch = async () =>
      new Response(null, {
        status: 204,
        headers: { "content-type": "application/json" },
      });
    const jsonHeader204 = await apiRequest("/api/users/me", { method: "DELETE" });
    assert.deepEqual(jsonHeader204, { success: true });

    /** 정상 ApiResponse wrapper 응답을 모사한다. */
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ success: true, data: { projectId: 77 } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    const normalWrapper = await apiRequest<{ projectId: number }>("/api/projects/77");
    assert.deepEqual(normalWrapper, { success: true, data: { projectId: 77 } });

    /** success 키가 없는 raw JSON 응답을 모사한다. */
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ projectId: 88 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    const rawJson = await apiRequest<{ projectId: number }>("/api/projects/88");
    assert.deepEqual(rawJson, {
      success: true,
      data: { projectId: 88 },
      message: undefined,
    });

    /** data 필드가 없는 200 성공 wrapper 응답을 모사한다. */
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    const publishOk = await publishProject(77, {
      title: "발행 제목",
      description: "설명",
      content: "가".repeat(30),
      thumbnail: "https://cdn.example.com/cover.png",
      tags: [],
    });
    assert.deepEqual(publishOk, { success: true });

    await assert.rejects(
      () =>
        updateProject(77, {
          title: "저장 제목",
          description: "",
          content: "",
          thumbnail: "",
          tags: [],
        }),
      /프로젝트 저장 응답이 비어 있습니다/
    );

    for (const bad200 of [
      new Response("", { status: 200, headers: { "content-type": "application/json" } }),
      new Response("{broken", { status: 200, headers: { "content-type": "application/json" } }),
      new Response("<html>ok</html>", { status: 200, headers: { "content-type": "text/html" } }),
    ]) {
      /** 비정상 200 본문 응답을 반환해 파싱 거부를 확인한다. */
      globalThis.fetch = async () => bad200;
      await assert.rejects(
        () => apiRequest("/api/projects/1"),
        (error: unknown) =>
          error instanceof ApiError &&
          error.status === 200 &&
          error.message === "서버 응답 형식이 올바르지 않습니다."
      );
    }

    /** code가 포함된 401 오류 응답을 모사한다. */
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          success: false,
          code: "UNAUTHORIZED",
          message: "인증이 필요합니다.",
        }),
        { status: 401, headers: { "content-type": "application/json" } }
      );
    await assert.rejects(
      () => apiRequest("/api/users/me"),
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 401 &&
        error.code === "UNAUTHORIZED" &&
        error.message === "인증이 필요합니다."
    );

    /** 비JSON 502 게이트웨이 오류 응답을 모사한다. */
    globalThis.fetch = async () =>
      new Response("Bad Gateway", {
        status: 502,
        headers: { "content-type": "text/plain" },
      });
    await assert.rejects(
      () => apiRequest("/api/projects/1"),
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 502 &&
        error.code === undefined &&
        error.message === "요청을 처리하지 못했습니다."
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("3·6단계 SSR 쿠키 추출 및 OWNER 도메인 규칙: accessToken만 추출하고 배열 누락을 방어한다", () => {
  assert.equal(extractAccessTokenCookiePair(null), undefined);
  assert.equal(extractAccessTokenCookiePair("_ga=GA1.1.123; theme=light"), undefined);
  assert.equal(extractAccessTokenCookiePair("accessToken=   ; _ga=1"), undefined);
  assert.equal(
    extractAccessTokenCookiePair("_ga=1; accessToken=jwt.token.value; refreshToken=rt"),
    "accessToken=jwt.token.value"
  );
  assert.equal(getServerAccessTokenHeaders("accessToken=jwt.token.value"), undefined);

  assert.equal(
    isProjectOwner({ users: [{ userId: 808, role: "OWNER" }] }, 808),
    true
  );
  assert.equal(
    isProjectOwner({ users: [{ userId: 808, role: "MEMBER" }] }, 808),
    false
  );
  assert.equal(isProjectOwner({ users: null }, 808), false);
  assert.equal(isProjectOwner({}, 808), false);
  assert.equal(isProjectOwner(null, 808), false);
});

test("4·5·6단계 다섯 필드 경계값, 전 필드 임시 URL 차단, 기존 값 무변형 보존, 오류·페이지 상한을 검증한다", async () => {
  const validBase = {
    title: "가".repeat(255),
    description: "설".repeat(1000),
    content: `${"본".repeat(29)}\n\t 가`,
    thumbnail: "https://ex.co/" + "a".repeat(486),
    tags: Array.from({ length: 10 }, (_, index) => `태그번호${index}끝`),
  };
  assert.equal(validBase.thumbnail.length, 500);

  const okPublish = validateProjectWritePayload(validBase, "publish");
  assert.equal(okPublish.ok, true);
  if (okPublish.ok) {
    assert.equal(okPublish.payload.content, validBase.content);
    assert.deepEqual(Object.keys(okPublish.payload).sort(), [
      "content",
      "description",
      "tags",
      "thumbnail",
      "title",
    ]);
  }

  // 기존 유효 태그(#기호·중복 포함)와 썸네일은 조용히 변형·삭제하지 않는다.
  const legacyPreserved = validateProjectWritePayload(
    {
      ...validBase,
      tags: ["#design", "UX", "design"],
    },
    "update"
  );
  assert.equal(legacyPreserved.ok, true);
  if (legacyPreserved.ok) {
    assert.deepEqual(legacyPreserved.payload.tags, ["#design", "UX", "design"]);
    assert.equal(legacyPreserved.payload.thumbnail, validBase.thumbnail);
  }

  // 앞뒤 공백이 있는 계약 위반 기존 태그·썸네일은 조용히 trim하지 않고 해당 필드로 안내한다.
  const whitespaceTag = validateProjectWritePayload(
    { ...validBase, tags: [" planning "] },
    "update"
  );
  assert.equal(whitespaceTag.ok, false);
  if (!whitespaceTag.ok) assert.equal(whitespaceTag.field, "tags");

  const whitespaceThumb = validateProjectWritePayload(
    { ...validBase, thumbnail: " https://ex.co/cover.png " },
    "update"
  );
  assert.equal(whitespaceThumb.ok, false);
  if (!whitespaceThumb.ok) assert.equal(whitespaceThumb.field, "thumbnail");

  assert.equal(
    validateProjectWritePayload({ ...validBase, title: "가".repeat(256) }, "update").ok,
    false
  );
  const padded255Title = validateProjectWritePayload(
    { ...validBase, title: `   ${"가".repeat(255)}  ` },
    "update"
  );
  assert.equal(padded255Title.ok, true);
  if (padded255Title.ok) {
    assert.equal(padded255Title.payload.title, "가".repeat(255));
  }
  for (const invalidThumbnail of [
    "https://",
    "http://",
    "javascript:alert(1)",
    "//cdn.example.com/a.png",
    "/",
    "not-a-valid-url",
  ]) {
    const badThumbUpdate = validateProjectWritePayload(
      { ...validBase, thumbnail: invalidThumbnail },
      "update"
    );
    assert.equal(badThumbUpdate.ok, false);
    if (!badThumbUpdate.ok) assert.equal(badThumbUpdate.field, "thumbnail");
    const badThumbPublish = validateProjectWritePayload(
      { ...validBase, thumbnail: invalidThumbnail },
      "publish"
    );
    assert.equal(badThumbPublish.ok, false);
    if (!badThumbPublish.ok) assert.equal(badThumbPublish.field, "thumbnail");
  }
  assert.equal(
    validateProjectWritePayload({ ...validBase, thumbnail: "/storybook/project-fixture.svg" }, "publish").ok,
    true
  );

  // 원문 편집 혼합 개행 복원: 같은 줄 내용이 반복될 때도 실제 편집 오프셋 기준으로 미수정 줄 구분자를 정확히 유지한다.
  assert.equal(
    reconcileRawTextareaLineEndings("A\r\nA\nB", "A\nB", 0),
    "A\nB"
  );
  assert.equal(
    reconcileRawTextareaLineEndings("A\r\nA\nB", "A\nB", 2),
    "A\r\nB"
  );
  assert.equal(
    reconcileRawTextareaLineEndings("첫 줄\r\n둘째 줄\n셋째 줄", "첫 줄\n둘째 수정\n셋째 줄", 9),
    "첫 줄\r\n둘째 수정\n셋째 줄"
  );
  assert.equal(
    validateProjectWritePayload({ ...validBase, description: "설".repeat(1001) }, "update").ok,
    false
  );
  assert.equal(
    validateProjectWritePayload({ ...validBase, thumbnail: "https://ex.co/" + "a".repeat(4082) }, "update").ok,
    true
  );
  assert.equal(
    validateProjectWritePayload({ ...validBase, thumbnail: "https://ex.co/" + "a".repeat(4083) }, "update").ok,
    false
  );

  const shortPublish = validateProjectWritePayload(
    { ...validBase, content: `${"가".repeat(29)} \n\t ` },
    "publish"
  );
  assert.equal(shortPublish.ok, false);
  if (!shortPublish.ok) assert.equal(shortPublish.code, "PROJECT_CONTENT_TOO_SHORT");

  assert.equal(
    validateProjectWritePayload({ ...validBase, content: "가".repeat(50000) }, "update").ok,
    true
  );
  const tooLong = validateProjectWritePayload(
    { ...validBase, content: "가".repeat(50001) },
    "update"
  );
  assert.equal(tooLong.ok, false);
  if (!tooLong.ok) assert.equal(tooLong.code, "PROJECT_CONTENT_TOO_LONG");

  const zeroTags = validateProjectWritePayload({ ...validBase, tags: [] }, "update");
  assert.equal(zeroTags.ok, true);
  if (zeroTags.ok) assert.deepEqual(zeroTags.payload.tags, []);

  assert.equal(
    validateProjectWritePayload(
      { ...validBase, tags: Array.from({ length: 11 }, (_, i) => `t${i}`) },
      "update"
    ).ok,
    false
  );
  assert.equal(
    validateProjectWritePayload({ ...validBase, tags: ["가".repeat(11)] }, "update").ok,
    false
  );

  // 무썸네일 초안 PATCH 허용, 무썸네일 publish 거절
  assert.equal(
    validateProjectWritePayload({ ...validBase, thumbnail: "" }, "update").ok,
    true
  );
  const noThumbPublish = validateProjectWritePayload(
    { ...validBase, thumbnail: "" },
    "publish"
  );
  assert.equal(noThumbPublish.ok, false);
  if (!noThumbPublish.ok) assert.equal(noThumbPublish.code, "PROJECT_THUMBNAIL_REQUIRED");

  // 대표 이미지(`thumbnail`)는 백엔드가 S3 경로로 저장·30분마다 갱신(최대 4,096자)하므로 프리사인드 URL 저장·발행을 허용하고,
  // 서버가 저장할 수 없는 로컬 스킴(`blob:`, `data:`)만 차단한다.
  // 본문(`content`)·설명·제목·태그는 본문 이미지 갱신 계약 확정 전까지 서명·임시 URL 유입을 계속 차단한다.
  const signedUrl =
    "https://bucket.s3.amazonaws.com/a.png?part=1&X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=1800&X-Amz-Signature=1";
  const longPresignedThumbnailUrl =
    `https://bucket.s3.ap-northeast-2.amazonaws.com/projects/4808/thumb.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=1800&X-Amz-Security-Token=${"t".repeat(700)}&X-Amz-Signature=${"s".repeat(64)}`;
  const ampEncodedSignedUrl = signedUrl.replaceAll("&", "&amp;");
  const numEncodedSignedUrl = signedUrl.replaceAll("&", "&#38;");
  const hexEncodedSignedUrl = signedUrl.replaceAll("&", "&#x26;");
  const knownOnlyUrl = "https://files.internal.example/temp-preview/901?part=1&token=ephemeral";
  const ampEncodedKnownOnlyUrl = knownOnlyUrl.replaceAll("&", "&amp;");
  const knownPrefixUrl = "https://files.internal.example/preview/123";
  const knownBangUrl = "https://files.internal.example/preview/bang!";
  const parenDispositionSignedUrl =
    "https://bucket.s3.amazonaws.com/a.png?response-content-disposition=inline(filename)&X-Amz-Signature=mock";
  const nestedRedirectComboUrl =
    "https://cdn.example.com/file.png?signature=abc&redirect=https://app.example.com/next&expires=123";
  const semiHttpsComboUrl =
    "https://cdn.example.com/file.png?signature=abc&next=x;https://app.example.com/cb&expires=123";
  const knownSet = new Set([knownOnlyUrl, knownPrefixUrl, knownBangUrl, signedUrl, longPresignedThumbnailUrl]);

  for (const allowedThumbnail of [signedUrl, longPresignedThumbnailUrl]) {
    const thumbUpdate = validateProjectWritePayload(
      { ...validBase, thumbnail: allowedThumbnail },
      "update"
    );
    assert.equal(thumbUpdate.ok, true);
    const thumbPublish = validateProjectWritePayload(
      { ...validBase, thumbnail: allowedThumbnail },
      "publish"
    );
    assert.equal(thumbPublish.ok, true);
    if (thumbPublish.ok) {
      assert.equal(thumbPublish.payload.thumbnail, allowedThumbnail);
    }
  }

  // 비-대표 이미지(CONTENT_IMAGE 등)로 업로드된 임시 URL은 대표 이미지 필드에 붙여넣어도 차단된다.
  const contentOnlyUploadUrl =
    "https://bucket.s3.ap-northeast-2.amazonaws.com/projects/4808/body-only.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=1800&X-Amz-Signature=bodyonly";
  const nonThumbSet = new Set([contentOnlyUploadUrl]);
  assert.equal(
    validateProjectWritePayload(
      { ...validBase, thumbnail: contentOnlyUploadUrl },
      "update",
      { knownNonThumbnailEphemeralUrls: nonThumbSet }
    ).ok,
    false
  );
  assert.equal(
    validateProjectWritePayload(
      { ...validBase, thumbnail: contentOnlyUploadUrl },
      "publish",
      { knownNonThumbnailEphemeralUrls: nonThumbSet }
    ).ok,
    false
  );

  // 같은 S3 객체라도 발급 시각·서명이 다른 프리사인드 URL 쌍은 동일 스토리지 파일로 식별한다.
  assert.equal(
    isSameProjectStorageAssetUrl(
      "https://bucket.s3.ap-northeast-2.amazonaws.com/projects/4808/thumb.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Date=20261130T090000Z&X-Amz-Signature=sigA",
      "https://bucket.s3.ap-northeast-2.amazonaws.com/projects/4808/thumb.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Date=20261130T092500Z&X-Amz-Signature=sigB"
    ),
    true
  );
  assert.equal(
    isSameProjectStorageAssetUrl(
      "https://bucket.s3.ap-northeast-2.amazonaws.com/projects/4808/thumb.png?X-Amz-Signature=sigA",
      "https://bucket.s3.ap-northeast-2.amazonaws.com/projects/4808/other.png?X-Amz-Signature=sigA"
    ),
    false
  );
  assert.equal(
    isSameProjectStorageAssetUrl(
      "https://bucket.s3.ap-northeast-2.amazonaws.com/projects/4808/preview.png?uploaded=900&X-Amz-Signature=sigA",
      "https://bucket.s3.ap-northeast-2.amazonaws.com/projects/4808/preview.png?uploaded=903&X-Amz-Signature=sigB"
    ),
    false
  );

  // 파일 삭제 시 본문 Markdown(인라인·꺾쇠·참조형)과 HTML `<img src>`에서 동일 스토리지 객체 참조만 제거하고
  // 펜스 코드 블록·인라인 코드 예시, `data-src`, 다른 내용·미삭제 이미지는 원문 그대로 보존한다.
  const keptS3ImageUrl =
    "https://bucket.s3.ap-northeast-2.amazonaws.com/projects/4808/keep.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=keepSig";
  const deletedS3ImageSigA =
    "https://bucket.s3.ap-northeast-2.amazonaws.com/projects/4808/delete_me_file.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=sigOld";
  const deletedS3ImageSigB =
    "https://bucket.s3.ap-northeast-2.amazonaws.com/projects/4808/delete_me_file.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=sigNew";
  const fencedCodeExample = `\`\`\`md\n![코드예시](${deletedS3ImageSigA})\n\`\`\``;
  const inlineCodeExample = `인라인 예시 \`![코드](${deletedS3ImageSigA})\` 유지`;
  const dataSrcOtherImg = `<img data-src="${deletedS3ImageSigA}" src="${keptS3ImageUrl}" alt="다른 이미지" />`;
  const markdownBeforeDelete = [
    "# 프로젝트 소개",
    "",
    `![삭제 대상](${deletedS3ImageSigA})`,
    `![꺾쇠 삭제](<${deletedS3ImageSigA}>)`,
    "![참조 삭제][del-ref]",
    "",
    `![유지 대상](${keptS3ImageUrl})`,
    "",
    `<img src="${deletedS3ImageSigA}" alt="HTML 삭제 대상" />`,
    dataSrcOtherImg,
    inlineCodeExample,
    fencedCodeExample,
    "",
    `[del-ref]: ${deletedS3ImageSigA}`,
    "마무리 설명입니다.",
  ].join("\n");
  const cleanedAfterDelete = removeProjectAssetReferencesFromMarkdown(
    markdownBeforeDelete,
    deletedS3ImageSigB
  );
  assert.equal(cleanedAfterDelete.includes("![삭제 대상]"), false);
  assert.equal(cleanedAfterDelete.includes("![꺾쇠 삭제]"), false);
  assert.equal(cleanedAfterDelete.includes("![참조 삭제][del-ref]"), false);
  assert.equal(cleanedAfterDelete.includes("[del-ref]:"), false);
  assert.equal(cleanedAfterDelete.includes("HTML 삭제 대상"), false);
  assert.equal(cleanedAfterDelete.includes(`![유지 대상](${keptS3ImageUrl})`), true);
  assert.equal(cleanedAfterDelete.includes(dataSrcOtherImg), true);
  assert.equal(cleanedAfterDelete.includes(inlineCodeExample), true);
  assert.equal(cleanedAfterDelete.includes(fencedCodeExample), true);
  assert.equal(cleanedAfterDelete.includes("마무리 설명입니다."), true);

  // 이미 삭제된 파일 URL을 본문이나 대표 이미지에 수동 재유입하면 경고 감지와 저장·발행 차단이 모두 동작한다.
  const deletedSet = new Set([deletedS3ImageSigB]);
  assert.equal(
    findUnrestorableProjectOriginIssue({
      ...validBase,
      content: `본문에 재유입 ![삭제됨](${deletedS3ImageSigA})`,
      deletedAssetUrls: deletedSet,
    }),
    "content-deleted-asset"
  );
  assert.equal(
    findUnrestorableProjectOriginIssue({
      ...validBase,
      thumbnail: deletedS3ImageSigA,
      deletedAssetUrls: deletedSet,
    }),
    "thumbnail-deleted-asset"
  );
  assert.equal(
    validateProjectWritePayload(
      { ...validBase, content: `본문에 재유입 ![삭제됨](${deletedS3ImageSigA}) 충분히 긴 본문입니다.` },
      "update",
      { deletedAssetUrls: deletedSet }
    ).ok,
    false
  );
  assert.equal(
    validateProjectWritePayload(
      { ...validBase, content: `본문에 재유입 ![삭제됨](${deletedS3ImageSigA}) 충분히 긴 본문입니다.` },
      "publish",
      { deletedAssetUrls: deletedSet }
    ).ok,
    false
  );
  assert.equal(
    validateProjectWritePayload(
      { ...validBase, thumbnail: deletedS3ImageSigA },
      "update",
      { deletedAssetUrls: deletedSet }
    ).ok,
    false
  );
  assert.equal(
    validateProjectWritePayload(
      { ...validBase, thumbnail: deletedS3ImageSigA },
      "publish",
      { deletedAssetUrls: deletedSet }
    ).ok,
    false
  );

  // 본문(`content`) Markdown에 백엔드가 반환한 S3 프리사인드 이미지 URL을 그대로 넣어 저장·발행할 수 있다.
  const presignedMarkdownContent = [
    "# 프로젝트 소개",
    "",
    "프로젝트 설명입니다.",
    "",
    `![프로젝트 이미지](${signedUrl})`,
  ].join("\n");
  const contentPresignedUpdate = validateProjectWritePayload(
    { ...validBase, content: presignedMarkdownContent },
    "update"
  );
  assert.equal(contentPresignedUpdate.ok, true);
  const contentPresignedPublish = validateProjectWritePayload(
    { ...validBase, content: presignedMarkdownContent },
    "publish"
  );
  assert.equal(contentPresignedPublish.ok, true);
  if (contentPresignedPublish.ok) {
    assert.equal(contentPresignedPublish.payload.content, presignedMarkdownContent);
  }

  // 서버가 저장·재조회할 수 없는 브라우저 로컬 임시 스킴(`blob:`, `data:`)은 다섯 필드 전체에서 차단된다.
  for (const badPayload of [
    { ...validBase, thumbnail: "blob:https://campuspolio.example/abc-123" },
    { ...validBase, thumbnail: "data:image/png;base64,iVBORw0KGgo=" },
    { ...validBase, content: "본문 이미지 ![로컬](blob:https://campuspolio.example/abc-123) 포함" },
    { ...validBase, content: "본문 데이터 ![데이터](data:image/png;base64,iVBORw0KGgo=) 포함" },
    { ...validBase, content: '<img src="blob:https://campuspolio.example/html-img" />' },
    { ...validBase, description: "요약 blob:https://campuspolio.example/desc 포함" },
    { ...validBase, title: "제목 data:image/png;base64,iVBORw0KGgo=" },
    { ...validBase, tags: ["blob:null/1"] },
  ]) {
    assert.equal(validateProjectWritePayload(badPayload, "update").ok, false);
    assert.equal(validateProjectWritePayload(badPayload, "publish").ok, false);
  }

  // 보조 유틸 `containsEphemeralProjectAssetReference`의 서명 URL 정밀 탐지·오탐 방지 회귀 검증을 유지한다.
  for (const signedSample of [
    `본문 평문 주소 ${signedUrl} 포함`,
    `괄호 쿼리 평문 ${parenDispositionSignedUrl} 포함`,
    `중첩 URL 쿼리 평문 ${nestedRedirectComboUrl} 포함`,
    `[괄호 링크](${parenDispositionSignedUrl}) 포함`,
    `[중첩 링크](${nestedRedirectComboUrl}) 포함`,
    `[세미콜론 쿼리 링크](${semiHttpsComboUrl}) 포함`,
    `![느낌표 등록 주소](${knownBangUrl}) 포함`,
    `[엔티티 링크](${ampEncodedSignedUrl}) 포함`,
    `[숫자 엔티티](${numEncodedSignedUrl}) 포함`,
    `[16진 엔티티](${hexEncodedSignedUrl}) 포함`,
    `[알려진 엔티티](${ampEncodedKnownOnlyUrl}) 포함`,
    `![참조][ref1]\n\n[ref1]: ${ampEncodedSignedUrl}`,
    `https://docs.example.com/a;${signedUrl}`,
    `https://docs.example.com/a?v=1;${signedUrl}`,
    `https://docs.example.com/a#sec;${ampEncodedSignedUrl}`,
  ]) {
    assert.equal(containsEphemeralProjectAssetReference(signedSample, knownSet), true);
  }

  // 일반 외부 문서 주소의 단독 signature/expires 쿼리, 세미콜론 파라미터 값(`filter=current;expires=3600`), 이중/이스케이프 엔티티(`&amp;amp;expires=`, `\&amp;expires=`), 상위 접두가 겹치는 별개 주소(`/preview/1234`)는 오탐하지 않고 원문을 그대로 유지한다.
  const benignDocContent =
    "기술 문서 참고 [서명 알고리즘](https://docs.example.com/guide?signature=rsa-pss) 및 [만료 정책](https://docs.example.com/cache?expires=3600) 및 [세미콜론 필터](https://docs.example.com/items?filter=current;expires=3600&signature=1) 및 [이중 엔티티](https://docs.example.com/items?signature=1&amp;amp;expires=3600) 및 [이스케이프 엔티티](https://docs.example.com/items?signature=1\\&amp;expires=3600) 및 [별개 정식 주소](https://files.internal.example/preview/1234)";
  const benignPlainDescription =
    "평문 안내 https://docs.example.com/guide?signature=rsa-pss 그리고 https://docs.example.com/cache?expires=3600 및 https://docs.example.com/items?filter=current;expires=3600&signature=1 및 https://docs.example.com/items?signature=1&amp;amp;expires=3600 및 https://a.example.com?signature=1;https://b.example.com?expires=2 및 https://files.internal.example/preview/1234";
  assert.equal(containsEphemeralProjectAssetReference(benignDocContent, knownSet), false);
  assert.equal(containsEphemeralProjectAssetReference(benignPlainDescription, knownSet), false);
  const benignUpdateOk = validateProjectWritePayload(
    { ...validBase, description: benignPlainDescription, content: benignDocContent },
    "update"
  );
  assert.equal(benignUpdateOk.ok, true);
  const benignOk = validateProjectWritePayload(
    { ...validBase, description: benignPlainDescription, content: benignDocContent },
    "publish"
  );
  assert.equal(benignOk.ok, true);
  if (benignOk.ok) {
    assert.equal(benignOk.payload.content, benignDocContent);
    assert.equal(benignOk.payload.description, benignPlainDescription);
  }

  // 브라우저 로컬 임시 스킴(`blob:`, `data:`)이 포함된 요청은 PATCH와 publish 모두에서 거절된다.
  for (const blockedContent of [
    "![임시](blob:https://campuspolio.example/local-1)",
    "![임시](data:image/png;base64,iVBORw0KGgo=)",
  ]) {
    await assert.rejects(
      () => updateProject(77, { ...validBase, content: blockedContent }),
      (error: unknown) => error instanceof ApiError && error.status === 400
    );
    await assert.rejects(
      () => publishProject(77, { ...validBase, content: blockedContent }),
      (error: unknown) => error instanceof ApiError && error.status === 400
    );
  }
  const originalFetchForBoundary = globalThis.fetch;
  try {
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ success: true, data: { projectId: 77 } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    const splitUrlsPatchOk = await updateProject(77, {
      ...validBase,
      description: benignPlainDescription,
      content: benignDocContent,
    });
    assert.equal(splitUrlsPatchOk.projectId, 77);
    const splitUrlsPublishOk = await publishProject(77, {
      ...validBase,
      description: benignPlainDescription,
      content: benignDocContent,
    });
    assert.equal(splitUrlsPublishOk.success, true);

    const presignedContentPatchOk = await updateProject(77, {
      ...validBase,
      content: presignedMarkdownContent,
      thumbnail: longPresignedThumbnailUrl,
    });
    assert.equal(presignedContentPatchOk.projectId, 77);
    const presignedContentPublishOk = await publishProject(77, {
      ...validBase,
      content: presignedMarkdownContent,
      thumbnail: longPresignedThumbnailUrl,
    });
    assert.equal(presignedContentPublishOk.success, true);
  } finally {
    globalThis.fetch = originalFetchForBoundary;
  }

  // 파일 사전검사 경계
  const okPng = new File(["ok"], "valid.png", { type: "image/png" });
  Object.defineProperty(okPng, "size", { value: 104_857_600 });
  assert.equal(validateProjectUploadImageFile(okPng), null);

  const overPng = new File(["over"], "over.png", { type: "image/png" });
  Object.defineProperty(overPng, "size", { value: 104_857_601 });
  assert.equal(validateProjectUploadImageFile(overPng)?.code, "FILE_SIZE_EXCEEDED");

  const mismatch = new File(["txt"], "fake.png", { type: "text/plain" });
  assert.equal(validateProjectUploadImageFile(mismatch)?.code, "MIME_EXTENSION_MISMATCH");

  // 4절 오류 매핑 구분 검증 (알 수 없는 403은 이메일 인증으로 보내지 않는다)
  assert.equal(
    mapProjectEditorError(
      new ApiError("권한 없음", 403, { success: false, code: "PROJECT_FORBIDDEN" }),
      "publish"
    ).dialog.action,
    "close"
  );
  assert.equal(
    mapProjectEditorError(
      new ApiError("인증 필요", 403, { success: false, code: "PROJECT_PUBLISH_FORBIDDEN" }),
      "publish"
    ).dialog.action,
    "verify-email"
  );
  assert.equal(
    mapProjectEditorError(
      new ApiError("알 수 없는 거부", 403, { success: false }),
      "publish"
    ).dialog.action,
    "close"
  );
  assert.equal(
    mapProjectEditorError(
      new ApiError("알 수 없는 코드", 403, { success: false, code: "GATEWAY_DENIED" }),
      "publish"
    ).dialog.action,
    "close"
  );
  assert.equal(
    mapProjectEditorError(
      new ApiError("초과", 400, { success: false, code: "PROJECT_REVIEW_FILE_LIMIT_EXCEEDED" }),
      "upload"
    ).dialog.title,
    "리뷰 파일 개수를 초과했습니다"
  );
  const contentImagePublishError = mapProjectEditorError(
    new ApiError("삭제된 본문 이미지", 400, {
      success: false,
      code: "PROJECT_CONTENT_IMAGE_INVALID",
    }),
    "publish"
  );
  assert.equal(contentImagePublishError.field, "content");
  assert.equal(contentImagePublishError.dialog.action, "close");
  assert.equal(contentImagePublishError.dialog.title, "본문 이미지를 확인해주세요");
  assert.match(contentImagePublishError.dialog.description, /초안은 그대로 유지/);

  const contentImageSaveError = mapProjectEditorError(
    new ApiError("삭제된 본문 이미지", 400, {
      success: false,
      code: "PROJECT_CONTENT_IMAGE_INVALID",
    }),
    "save"
  );
  assert.equal(contentImageSaveError.field, "content");
  assert.equal(contentImageSaveError.dialog.title, "본문 이미지를 확인해주세요");
  assert.match(contentImageSaveError.dialog.description, /기존 저장 내용은 유지/);

  const thumbnailPublishError = mapProjectEditorError(
    new ApiError("삭제된 썸네일", 400, {
      success: false,
      code: "PROJECT_THUMBNAIL_INVALID",
    }),
    "publish"
  );
  assert.equal(thumbnailPublishError.field, "thumbnail");
  assert.equal(thumbnailPublishError.dialog.action, "close");
  assert.equal(thumbnailPublishError.dialog.title, "대표 이미지를 확인해주세요");
  assert.match(thumbnailPublishError.dialog.description, /공개 등록하지 않았습니다/);

  const thumbnailSaveError = mapProjectEditorError(
    new ApiError("삭제된 썸네일", 400, {
      success: false,
      code: "PROJECT_THUMBNAIL_INVALID",
    }),
    "save"
  );
  assert.equal(thumbnailSaveError.field, "thumbnail");
  assert.equal(thumbnailSaveError.dialog.title, "대표 이미지를 확인해주세요");
  assert.match(thumbnailSaveError.dialog.description, /새 대표 이미지를 업로드/);
  assert.deepEqual(
    mapProjectEditorError(
      new ApiError("이미 삭제됨", 404, { success: false, code: "NOT_FOUND" }),
      "delete"
    ).dialog,
    {
      action: "reload-files",
      actionLabel: "파일 목록 다시 불러오기",
      description:
        "이미 삭제되었거나 찾을 수 없는 파일입니다. 작성 중인 입력은 그대로 유지한 채 파일 목록을 다시 불러와 최신 상태로 맞출 수 있습니다.",
      title: "대상을 찾을 수 없습니다",
    }
  );

  // 공개 검색 entity 경계 검사 (int32 상한 2147483647 포함)
  assert.equal(MAX_PROJECT_SEARCH_PAGE, 2147483647);
  await assert.rejects(() => searchProjects({ page: -1 }), { code: "INVALID_PAGE_REQUEST" });
  await assert.rejects(() => searchProjects({ page: 2147483648 }), {
    code: "INVALID_PAGE_REQUEST",
  });
  await assert.rejects(() => searchProjects({ size: 0 }), { code: "INVALID_PAGE_REQUEST" });
  await assert.rejects(() => searchProjects({ size: 51 }), { code: "INVALID_PAGE_REQUEST" });
});

test("5단계 Next.js 외부 rewrite 중계 용량 한도: 100MB 이상 multipart 본문이 절단되지 않도록 설정된다", async () => {
  const nextConfigText = readFileSync(resolve(repoRoot, "next.config.ts"), "utf8");
  const match = /proxyClientMaxBodySize:\s*["']([^"']+)["']/.exec(nextConfigText);
  assert.ok(match, "next.config.ts에 experimental.proxyClientMaxBodySize 설정이 있어야 합니다.");

  const bytesLib = requireFromRepo("next/dist/compiled/bytes") as {
    parse: (value: string) => number;
  };
  const configuredLimitBytes = bytesLib.parse(match[1]);
  assert.ok(
    configuredLimitBytes >= MAX_PROJECT_FILE_SIZE_BYTES + 5 * 1024 * 1024,
    `proxyClientMaxBodySize(${configuredLimitBytes})는 100MB 파일과 multipart 오버헤드를 수용해야 합니다.`
  );

  const { getCloneableBody } = requireFromRepo(
    "next/dist/server/body-streams"
  ) as {
    getCloneableBody: (
      readable: Readable,
      sizeLimit?: number
    ) => { cloneBodyStream: () => Readable };
  };

  const totalBytes = 11 * 1024 * 1024;
  const oneMegabyteChunk = Buffer.alloc(1024 * 1024, 0x61);
  let emitted = 0;

  const sourceStream = new Readable({
    /** 11MiB 바이트 스트림을 1MiB 청크 단위로 공급한다. */
    read() {
      if (emitted >= totalBytes) {
        this.push(null);
        return;
      }
      emitted += oneMegabyteChunk.length;
      this.push(oneMegabyteChunk);
    },
  });

  const cloneable = getCloneableBody(sourceStream, configuredLimitBytes);
  const cloned = cloneable.cloneBodyStream();
  let forwardedBytes = 0;

  for await (const chunk of cloned) {
    forwardedBytes += (chunk as Buffer).length;
  }

  assert.equal(forwardedBytes, totalBytes);
});

test("내장 Mock 격리 프로세스: 무쿠키 비로그인, 권한 행렬, 전체 저장·발행, 파일 API(조회·업로드·삭제), 검색 int32 상한을 검증한다", () => {
  const inlineScript = `
    import assert from "node:assert/strict";
    import { existsSync, statSync } from "node:fs";
    import { registerHooks } from "node:module";
    import { dirname, resolve } from "node:path";
    import { fileURLToPath, pathToFileURL } from "node:url";

    const srcRoot = ${JSON.stringify(srcRoot)};

    /**
     * 확장자가 생략된 TypeScript 모듈 경로를 실제 파일 URL로 해석한다.
     * @param base 확인할 기준 파일 경로
     * @returns 해석된 file URL 문자열 또는 undefined
     */
    function resolveTs(base) {
      for (const c of [base, base + ".ts", base + ".tsx", resolve(base, "index.ts"), resolve(base, "index.tsx")]) {
        if (existsSync(c) && statSync(c).isFile()) return pathToFileURL(c).href;
      }
    }

    registerHooks({
      /**
       * 격리 하위 프로세스에서 @/* 별칭과 상대 TS import를 연결한다.
       */
      resolve(spec, ctx, next) {
        if (spec.startsWith("@/")) {
          const hit = resolveTs(resolve(srcRoot, spec.slice(2)));
          if (hit) return { shortCircuit: true, url: hit };
        }
        if ((spec.startsWith("./") || spec.startsWith("../")) && ctx.parentURL?.startsWith("file:")) {
          const hit = resolveTs(resolve(dirname(fileURLToPath(ctx.parentURL)), spec));
          if (hit) return { shortCircuit: true, url: hit };
        }
        return next(spec, ctx);
      },
    });

    await import(${JSON.stringify(pathToFileURL(resolve(srcRoot, "entities/project/index.ts")).href)});
    const { createPortfolio } = await import(${JSON.stringify(pathToFileURL(resolve(srcRoot, "entities/portfolio/index.ts")).href)});
    const { apiRequest, ApiError } = await import(${JSON.stringify(pathToFileURL(resolve(srcRoot, "shared/api/index.ts")).href)});

    // 1. 무쿠키 비로그인 요청은 기본 계정으로 오인되지 않고 비공개 초안 404·보호 API 401을 반환한다.
    await assert.rejects(
      () => apiRequest("/api/projects/12"),
      (e) => e instanceof ApiError && e.status === 404 && e.code === "PROJECT_NOT_FOUND"
    );
    await assert.rejects(
      () => apiRequest("/api/projects", { method: "POST", body: { title: "무쿠키 초안", description: "" } }),
      (e) => e instanceof ApiError && e.status === 401 && e.code === "UNAUTHORIZED"
    );
    const noCookieSearch = await apiRequest("/api/projects?size=10");
    assert.equal(noCookieSearch.data.content.every((p) => p.isLiked === false), true);

    // 2. 타인 vs MEMBER vs OWNER 접근 권한 행렬
    await assert.rejects(
      () => apiRequest("/api/projects/11", { headers: { cookie: "accessToken=mock-unverified" } }),
      (e) => e instanceof ApiError && e.status === 404 && e.code === "PROJECT_NOT_FOUND"
    );
    const memberDraft = await apiRequest("/api/projects/12", { headers: { cookie: "accessToken=mock-unverified" } });
    assert.equal(memberDraft.success, true);

    await assert.rejects(
      () => apiRequest("/api/projects/12", {
        method: "PATCH",
        headers: { cookie: "accessToken=mock-unverified" },
        body: { title: "수정", description: "", content: "", thumbnail: "", tags: [] },
      }),
      (e) => e instanceof ApiError && e.status === 403 && e.code === "PROJECT_FORBIDDEN"
    );

    // 3. 태그 생략 400, 빈 배열 수용, 기존 #태그 무변형 보존, 미인증 OWNER publish 403, 무썸네일 publish 400
    await assert.rejects(
      () => apiRequest("/api/projects/2", {
        method: "PATCH",
        headers: { cookie: "accessToken=mock-unverified" },
        body: { title: "제목", description: "", content: "", thumbnail: "https://cdn.example.com/a.png" },
      }),
      (e) => e instanceof ApiError && e.status === 400 && e.code === "INVALID_REQUEST"
    );

    const patchOk = await apiRequest("/api/projects/2", {
      method: "PATCH",
      headers: { cookie: "accessToken=mock-unverified" },
      body: { title: "제목", description: "설명", content: "가".repeat(35), thumbnail: "https://cdn.example.com/a.png", tags: ["#design", "UX", "design"] },
    });
    assert.equal(patchOk.success, true);
    const reloadedAfterPatch = await apiRequest("/api/projects/2", {
      headers: { cookie: "accessToken=mock-unverified" },
    });
    assert.deepEqual(reloadedAfterPatch.data.tags, ["#design", "UX", "design"]);

    await assert.rejects(
      () => apiRequest("/api/projects/2/publish", {
        method: "POST",
        headers: { cookie: "accessToken=mock-unverified" },
        body: { title: "제목", description: "설명", content: "가".repeat(35), thumbnail: "https://cdn.example.com/a.png", tags: [] },
      }),
      (e) => e instanceof ApiError && e.status === 403 && e.code === "PROJECT_PUBLISH_FORBIDDEN"
    );

    await assert.rejects(
      () => apiRequest("/api/projects/2/publish", {
        method: "POST",
        headers: { cookie: "accessToken=mock-verified" },
        body: { title: "제목", description: "설명", content: "가".repeat(35), thumbnail: "", tags: [] },
      }),
      (e) => e instanceof ApiError && e.status === 400 && e.code === "PROJECT_THUMBNAIL_REQUIRED"
    );

    // 4. 내장 Mock 파일 API 실제 호출 (목록 조회 · 목적별 업로드 · 비소유자 403 · 부재 404 · 삭제 후 재조회)
    const initialProject1Files = await apiRequest("/api/projects/1/files");
    assert.equal(initialProject1Files.data.length, 2);

    const contentForm = new FormData();
    contentForm.append("file", new File(["png-binary"], "diagram.png", { type: "image/png" }));
    const uploadedContent = await apiRequest("/api/projects/2/files?purpose=CONTENT_IMAGE", {
      method: "POST",
      headers: { cookie: "accessToken=mock-unverified" },
      body: contentForm,
    });
    assert.equal(typeof uploadedContent.data.fileId, "number");
    assert.match(uploadedContent.data.fileUrl, /X-Amz-Signature=/);

    const thumbForm = new FormData();
    thumbForm.append("file", new File(["jpg-binary"], "cover.jpg", { type: "image/jpeg" }));
    const uploadedThumb = await apiRequest("/api/projects/2/files?purpose=THUMBNAIL", {
      method: "POST",
      headers: { cookie: "accessToken=mock-unverified" },
      body: thumbForm,
    });
    assert.notEqual(uploadedThumb.data.fileId, uploadedContent.data.fileId);

    const project2Files = await apiRequest("/api/projects/2/files", {
      headers: { cookie: "accessToken=mock-unverified" },
    });
    assert.deepEqual(
      project2Files.data.map((f) => f.originalName),
      ["diagram.png", "cover.jpg"]
    );

    await assert.rejects(
      () => apiRequest("/api/projects/2/files?purpose=CONTENT_IMAGE", {
        method: "POST",
        headers: { cookie: "accessToken=mock-other" },
        body: contentForm,
      }),
      (e) => e instanceof ApiError && e.status === 403 && e.code === "PROJECT_FORBIDDEN"
    );

    await assert.rejects(
      () => apiRequest("/api/projects/9999/files?purpose=CONTENT_IMAGE", {
        method: "POST",
        headers: { cookie: "accessToken=mock-unverified" },
        body: contentForm,
      }),
      (e) => e instanceof ApiError && e.status === 404 && e.code === "PROJECT_NOT_FOUND"
    );

    await assert.rejects(
      () => apiRequest("/api/projects/files/" + uploadedContent.data.fileId, {
        method: "DELETE",
        headers: { cookie: "accessToken=mock-member" },
      }),
      (e) => e instanceof ApiError && e.status === 403 && e.code === "PROJECT_FORBIDDEN"
    );

    const deleteOk = await apiRequest("/api/projects/files/" + uploadedContent.data.fileId, {
      method: "DELETE",
      headers: { cookie: "accessToken=mock-unverified" },
    });
    assert.equal(deleteOk.success, true);

    const project2FilesAfterDelete = await apiRequest("/api/projects/2/files", {
      headers: { cookie: "accessToken=mock-unverified" },
    });
    assert.deepEqual(project2FilesAfterDelete.data.map((f) => f.originalName), ["cover.jpg"]);

    await assert.rejects(
      () => apiRequest("/api/projects/files/" + uploadedContent.data.fileId, {
        method: "DELETE",
        headers: { cookie: "accessToken=mock-unverified" },
      }),
      (e) => e instanceof ApiError && e.status === 404 && e.code === "NOT_FOUND"
    );

    // 5. 공개 검색: 대소문자 무시 설명 적중, 본문 전용 제외, 제목·설명 경계 횡단 제외, 두 태그 AND, 계정별 isLiked, int32 상한 400
    const descHit = await apiRequest("/api/projects?keyword=voice%20ux");
    assert.equal(descHit.data.content.length, 1);
    assert.equal(descHit.data.content[0].projectId, 8);

    const bodyOnlyMiss = await apiRequest("/api/projects?keyword=" + encodeURIComponent("친환경 소재"));
    assert.equal(bodyOnlyMiss.data.content.length, 0);

    // 프로젝트 1 제목("미래 지능형 건축")과 설명("탄소 배출을...")을 가로질러 합친 검색어는 일치하지 않아야 한다.
    const crossFieldBoundaryMiss = await apiRequest("/api/projects?keyword=" + encodeURIComponent("건축 탄소"));
    assert.equal(crossFieldBoundaryMiss.data.content.length, 0);

    const tagAnd = await apiRequest("/api/projects?tags=" + encodeURIComponent("건축학") + "&tags=" + encodeURIComponent("공학"));
    assert.deepEqual(tagAnd.data.content.map((p) => p.projectId), [6]);

    const user1Search = await apiRequest("/api/projects?size=10", { headers: { cookie: "accessToken=mock-verified" } });
    const user2Search = await apiRequest("/api/projects?size=10", { headers: { cookie: "accessToken=mock-other" } });
    assert.equal(noCookieSearch.data.content.find((p) => p.projectId === 1).isLiked, false);
    assert.equal(user1Search.data.content.find((p) => p.projectId === 1).isLiked, true);
    assert.equal(user2Search.data.content.find((p) => p.projectId === 1).isLiked, false);

    await assert.rejects(
      () => apiRequest("/api/projects?page=-1"),
      (e) => e instanceof ApiError && e.status === 400 && e.code === "INVALID_PAGE_REQUEST"
    );
    await assert.rejects(
      () => apiRequest("/api/projects?page=2147483648"),
      (e) => e instanceof ApiError && e.status === 400 && e.code === "INVALID_PAGE_REQUEST"
    );
    await assert.rejects(
      () => apiRequest("/api/projects?size=51"),
      (e) => e instanceof ApiError && e.status === 400 && e.code === "INVALID_PAGE_REQUEST"
    );

    // 6. 무쿠키 요청은 학교 이메일 인증 상태를 절대 변경할 수 없으며 401 UNAUTHORIZED로 거절된다.
    await assert.rejects(
      () => apiRequest("/api/auth/email/send?userId=1", {
        method: "POST",
        body: { email: "user@syu.ac.kr" },
      }),
      (e) => e instanceof ApiError && e.status === 401 && e.code === "UNAUTHORIZED"
    );
    await assert.rejects(
      () => apiRequest("/api/auth/email/verify?userId=1", {
        method: "POST",
        body: { email: "user@syu.ac.kr", code: "123456" },
      }),
      (e) => e instanceof ApiError && e.status === 401 && e.code === "UNAUTHORIZED"
    );
    const afterAnonymousVerifyAttempt = await apiRequest("/api/users/me", {
      headers: { cookie: "accessToken=mock-session" },
    });
    assert.equal(afterAnonymousVerifyAttempt.data.id, 1);
    assert.equal(afterAnonymousVerifyAttempt.data.universityVerified, false);

    // 7. Mock 직접 호출도 entity 등록 처리기를 통해 브라우저 로컬 임시 스킴(blob/data)은 차단하고,
    // 백엔드 확정 계약대로 S3 프리사인드 본문 이미지·대표 이미지와 일반 URL은 통과시킨다.
    for (const badLocalContent of [
      "![로컬](blob:https://campuspolio.example/local-temp)",
      "![데이터](data:image/png;base64,iVBORw0KGgo=)",
    ]) {
      await assert.rejects(
        () => apiRequest("/api/projects/2", {
          method: "PATCH",
          headers: { cookie: "accessToken=mock-unverified" },
          body: {
            title: "제목",
            description: "요약",
            content: badLocalContent,
            thumbnail: "https://cdn.example.com/a.png",
            tags: [],
          },
        }),
        (e) => e instanceof ApiError && e.status === 400 && e.code === "INVALID_REQUEST"
      );
    }
    const presignedMockPatch = await apiRequest("/api/projects/2", {
      method: "PATCH",
      headers: { cookie: "accessToken=mock-unverified" },
      body: {
        title: "제목",
        description: "참고 https://a.example.com?signature=1 및 https://b.example.com?expires=2",
        content: "# 프로젝트 소개\\n\\n프로젝트 설명입니다.\\n\\n![프로젝트 이미지](https://bucket.s3.ap-northeast-2.amazonaws.com/projects/123/image.png?X-Amz-Signature=mock)",
        thumbnail: "https://campuspolio-storage-2026.s3.ap-northeast-2.amazonaws.com/projects/2/thumb.png?X-Amz-Signature=mock",
        tags: [],
      },
    });
    assert.equal(presignedMockPatch.success, true);

    // 8. 브라우저 쿠키 저장소 두 개(A, B)가 각각 일반 로그인할 때 고유 세션 토큰이 발급되며, A 로그아웃·재로그인이 B나 폐기된 옛 토큰에 영향을 주지 않는다.
    const jars = { a: "", b: "" };
    let activeJar = "a";
    globalThis.window = {};
    globalThis.document = {
      get cookie() {
        return jars[activeJar];
      },
      set cookie(rawCookie) {
        jars[activeJar] = rawCookie.startsWith("accessToken=;")
          ? ""
          : rawCookie.split(";")[0];
      },
    };

    activeJar = "a";
    await apiRequest("/api/auth/login", { method: "POST", body: { idToken: "token-a" } });
    const firstTokenA = jars.a;
    assert.equal(firstTokenA.startsWith("accessToken=mock-sess-"), true);

    activeJar = "b";
    await apiRequest("/api/auth/login", { method: "POST", body: { idToken: "token-b" } });
    const firstTokenB = jars.b;
    assert.equal(firstTokenB.startsWith("accessToken=mock-sess-"), true);
    assert.notEqual(firstTokenA, firstTokenB);

    activeJar = "a";
    await apiRequest("/api/auth/logout", { method: "POST" });
    assert.equal(jars.a, "");

    // A가 로그아웃해도 B의 세션은 정상 유지된다.
    activeJar = "b";
    const meInB = await apiRequest("/api/users/me");
    assert.equal(meInB.data.id, 1);

    // A가 다시 로그인해도 새로 발급된 토큰만 유효하며, 이전에 폐기된 firstTokenA는 살아나지 않는다.
    activeJar = "a";
    await apiRequest("/api/auth/login", { method: "POST", body: { idToken: "token-a-relogin" } });
    assert.notEqual(jars.a, firstTokenA);
    await assert.rejects(
      () => apiRequest("/api/users/me", { headers: { cookie: firstTokenA } }),
      (e) => e instanceof ApiError && e.status === 401 && e.code === "UNAUTHORIZED"
    );

    delete globalThis.window;
    delete globalThis.document;

    // 9. 서로 다른 계정 간 학교 이메일 인증 격리 확인
    const otherVerifyRes = await apiRequest("/api/auth/email/verify?userId=2", {
      method: "POST",
      headers: { cookie: "accessToken=mock-other-unverified" },
      body: { email: "other@syu.ac.kr", code: "123456" },
    });
    assert.equal(otherVerifyRes.success, true);

    const otherAfterVerify = await apiRequest("/api/users/me", {
      headers: { cookie: "accessToken=mock-other-unverified" },
    });
    assert.equal(otherAfterVerify.data.id, 2);
    assert.equal(otherAfterVerify.data.universityVerified, true);

    const user1StillUnverified = await apiRequest("/api/users/me", {
      headers: { cookie: "accessToken=mock-unverified" },
    });
    assert.equal(user1StillUnverified.data.id, 1);
    assert.equal(user1StillUnverified.data.universityVerified, false);

    // 로그인된 계정 1이 타인(userId=2) 명의로 인증 요청하면 403 FORBIDDEN으로 차단된다.
    await assert.rejects(
      () => apiRequest("/api/auth/email/verify?userId=2", {
        method: "POST",
        headers: { cookie: "accessToken=mock-unverified" },
        body: { email: "other@syu.ac.kr", code: "123456" },
      }),
      (e) => e instanceof ApiError && e.status === 403 && e.code === "FORBIDDEN"
    );

    // 사용자 1 본인이 인증을 완료했을 때만 사용자 1의 인증 상태가 true로 바뀐다.
    const selfVerifyRes = await apiRequest("/api/auth/email/verify?userId=1", {
      method: "POST",
      headers: { cookie: "accessToken=mock-unverified" },
      body: { email: "user@syu.ac.kr", code: "123456" },
    });
    assert.equal(selfVerifyRes.success, true);

    const user1NowVerified = await apiRequest("/api/users/me", {
      headers: { cookie: "accessToken=mock-unverified" },
    });
    assert.equal(user1NowVerified.data.universityVerified, true);

    // 10. 기본 계정(ID 1)이 대학 이메일 인증을 완료한 뒤에도 무쿠키 또는 폐기된 세션의 포트폴리오 생성은 기존 실패 wrapper로 거절되며,
    //     공개 포트폴리오 상세 응답에는 비공개 DRAFT(ID 2)가 제외되고 공개 발행 프로젝트(ID 4)만 포함된다.
    const anonPortfolioRes = await apiRequest("/api/portfolios", {
      method: "POST",
      body: { title: "무쿠키 포트폴리오" },
    });
    assert.equal(anonPortfolioRes.success, false);
    await assert.rejects(
      () => createPortfolio({ title: "무쿠키 포트폴리오 엔티티" }),
      (e) => e instanceof ApiError
    );

    const revokedPortfolioRes = await apiRequest("/api/portfolios", {
      method: "POST",
      headers: { cookie: firstTokenA },
      body: { title: "폐기 세션 포트폴리오" },
    });
    assert.equal(revokedPortfolioRes.success, false);
    const verifiedPortfolioCreate = await apiRequest("/api/portfolios", {
      method: "POST",
      headers: { cookie: "accessToken=mock-unverified" },
      body: { title: "인증 세션 포트폴리오" },
    });
    assert.equal(verifiedPortfolioCreate.success, true);

    const publicPortfolioDetail = await apiRequest("/api/portfolios/ai-projects");
    assert.equal(publicPortfolioDetail.success, true);
    assert.deepEqual(
      publicPortfolioDetail.data.projects.map((p) => p.projectId),
      [4]
    );

    // 11. 내장 Mock 리뷰 API는 미확정 권한 제한을 추가하지 않고 기존 동작(존재 시 리뷰 반환, 부재 시 404)을 유지한다.
    const reviewRes = await apiRequest("/api/projects/1/review", { method: "POST" });
    assert.equal(reviewRes.success, true);
    assert.equal(Array.isArray(reviewRes.data.categories), true);
    await assert.rejects(
      () => apiRequest("/api/projects/9999/review", { method: "POST" }),
      (e) => e instanceof ApiError && e.status === 404
    );
  `;

  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "--eval", inlineScript],
    {
      env: {
        ...process.env,
        NEXT_PUBLIC_USE_MOCK_API: "true",
        NEXT_PUBLIC_MOCK_AUTH_STATE: "unverified",
      },
      encoding: "utf8",
      timeout: 15000,
      windowsHide: true,
    }
  );
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});
