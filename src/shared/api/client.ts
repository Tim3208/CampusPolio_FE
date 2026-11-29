import { buildApiUrl, mockConfig } from "@/shared/config"

import {
  resolveMockApiExecution,
  type SerializedMockFilePayload,
} from "./mock-auth"
import { executeMockApiOnServer } from "./mock-server-action"
import { ApiError, type ApiResponse } from "./types"

export type ApiRequestInit = Omit<RequestInit, "body"> & {
  body?: BodyInit | Record<string, unknown> | null
}

/**
 * 요청 body가 JSON 직렬화 대상인지 확인한다.
 * @param body API 요청 body
 * @returns plain object 형태의 JSON body 여부
 */
function isJsonBody(
  body: ApiRequestInit["body"]
): body is Record<string, unknown> {
  return !!body && typeof body === "object" && !(body instanceof FormData)
}

/**
 * 값이 일반 객체 형태인지 확인한다.
 * @param value 검사할 값
 * @returns 일반 객체 여부
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

/**
 * JSON payload가 기존 API wrapper 형식인지 확인한다.
 * @param payload API JSON payload
 * @returns success 필드를 가진 API wrapper 여부
 */
function hasApiSuccessField<TData>(
  payload: unknown
): payload is ApiResponse<TData> {
  return isRecord(payload) && typeof payload.success === "boolean"
}

/**
 * success 필드가 없는 raw JSON 응답을 공통 API 응답 형태로 정규화한다.
 * @param payload fetch에서 파싱한 JSON payload
 * @returns 공통 API 응답 형식
 */
function normalizeApiResponse<TData>(
  payload: unknown
): ApiResponse<TData> | undefined {
  if (payload === undefined) {
    return undefined
  }

  if (hasApiSuccessField<TData>(payload)) {
    const rawRecord = payload as Record<string, unknown>
    const normalized: ApiResponse<TData> = {
      ...(payload as ApiResponse<TData>),
      success: payload.success,
    }

    if (typeof rawRecord.code === "string") {
      normalized.code = rawRecord.code
    } else {
      delete normalized.code
    }

    if (typeof rawRecord.message === "string") {
      normalized.message = rawRecord.message
    } else {
      delete normalized.message
    }

    return normalized
  }

  const message =
    isRecord(payload) && typeof payload.message === "string"
      ? payload.message
      : undefined

  return {
    success: true,
    data: payload as TData,
    message,
  }
}

/**
 * fetch 응답에서 JSON payload를 안전하게 읽는다.
 * @param response fetch 응답 객체
 * @returns 유효한 JSON 응답이면 파싱된 payload, 비JSON·빈 본문·파싱 실패면 undefined
 */
async function readJsonPayload(response: Response) {
  const contentType = response.headers.get("content-type")

  if (!contentType?.toLowerCase().includes("application/json")) {
    return undefined
  }

  const rawText = await response.text()

  if (!rawText.trim()) {
    return undefined
  }

  try {
    return JSON.parse(rawText) as unknown
  } catch {
    return undefined
  }
}

/**
 * 브라우저 Mock 요청을 Server Action에 전달할 수 있도록 FormData 본문을 직렬화한다.
 * @param body 원본 요청 body
 * @returns Server Action 전달이 가능한 직렬화 본문
 */
function serializeBodyForMockServerAction(
  body: ApiRequestInit["body"]
): Record<string, unknown> | SerializedMockFilePayload | string | null | undefined {
  if (body === undefined || body === null || typeof body === "string") {
    return body
  }

  if (typeof FormData !== "undefined" && body instanceof FormData) {
    const formFile = body.get("file")

    if (typeof File !== "undefined" && formFile instanceof File) {
      return {
        __mockSerializedFile: true,
        file: {
          name: formFile.name,
          size: formFile.size,
          type: formFile.type,
        },
      }
    }

    return {
      __mockSerializedFile: true,
      file: null,
    }
  }

  if (isJsonBody(body)) {
    return body
  }

  return null
}

/**
 * 서버가 발급한 고유 Mock 세션 토큰 또는 로그아웃 폐기 지시에 맞춰 현재 브라우저 쿠키만 갱신한다.
 * @param options 성공한 Mock 응답과 세션 쿠키 변경 지시
 */
function syncBrowserMockSessionCookie(options: {
  response: ApiResponse<unknown>
  issuedAccessToken?: string
  clearAccessToken?: boolean
}) {
  if (typeof document === "undefined" || !options.response.success) {
    return
  }

  if (options.issuedAccessToken) {
    document.cookie = `accessToken=${options.issuedAccessToken}; path=/; SameSite=Lax`
    return
  }

  if (options.clearAccessToken) {
    document.cookie = "accessToken=; path=/; max-age=0; SameSite=Lax"
  }
}

/**
 * 실행 환경에 맞춰 공유 Mock 저장소를 통해서만 Mock API 요청을 처리한다.
 * Server Action 실패 시 브라우저 로컬 저장소로 중복 재실행하지 않고 전송 오류를 호출자에게 전달한다.
 * @param path 요청 API path
 * @param init 요청 옵션
 * @returns 처리된 Mock 응답 또는 미처리 시 undefined
 */
async function resolveRuntimeMockResponse<TData>(
  path: `/${string}`,
  init: ApiRequestInit
): Promise<ApiResponse<TData> | undefined> {
  if (!mockConfig.useMockApi) {
    return undefined
  }

  if (typeof window === "undefined") {
    const execution = resolveMockApiExecution<TData>(
      path,
      init.method,
      init.body,
      init.headers
    )

    if (!execution) {
      return undefined
    }

    syncBrowserMockSessionCookie(execution)
    return execution.response
  }

  const explicitCookie = init.headers
    ? new Headers(init.headers).get("cookie")
    : null
  const cookieHeader =
    explicitCookie !== null
      ? explicitCookie
      : typeof document !== "undefined"
        ? document.cookie
        : ""

  const actionResult = await executeMockApiOnServer<TData>({
    body: serializeBodyForMockServerAction(init.body),
    cookieHeader,
    method: init.method,
    path,
  })

  if (actionResult.ok) {
    syncBrowserMockSessionCookie(actionResult)
    return actionResult.response
  }

  if (actionResult.notHandled) {
    return undefined
  }

  throw new ApiError(
    actionResult.message,
    actionResult.status,
    actionResult.response,
    actionResult.code
  )
}

/**
 * 공통 API 요청을 수행하고 mock mode, credentials, 204 빈 성공, JSON 오류 처리를 적용한다.
 * @param path `/`로 시작하는 API path
 * @param init fetch 요청 옵션과 JSON body
 * @returns 파싱된 API 응답
 */
export async function apiRequest<TData>(
  path: `/${string}`,
  init: ApiRequestInit = {}
) {
  const mockResponse = await resolveRuntimeMockResponse<TData>(path, init)

  if (mockResponse) {
    return mockResponse
  }

  const headers = new Headers(init.headers)
  const body = isJsonBody(init.body) ? JSON.stringify(init.body) : init.body

  if (isJsonBody(init.body) && !headers.has("content-type")) {
    headers.set("content-type", "application/json")
  }

  const response = await fetch(buildApiUrl(path), {
    ...init,
    body,
    credentials: "include",
    headers,
  })

  if (response.status === 204) {
    return {
      success: true,
    } as ApiResponse<TData>
  }

  const apiResponse = normalizeApiResponse<TData>(await readJsonPayload(response))

  if (!response.ok || apiResponse?.success === false) {
    const message =
      typeof apiResponse?.message === "string" && apiResponse.message.trim()
        ? apiResponse.message
        : "요청을 처리하지 못했습니다."

    throw new ApiError(
      message,
      response.status,
      apiResponse,
      apiResponse?.code
    )
  }

  if (!apiResponse) {
    throw new ApiError("서버 응답 형식이 올바르지 않습니다.", response.status)
  }

  return apiResponse
}
