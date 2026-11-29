"use server"

import {
  resolveMockApiExecution,
  type SerializedMockFilePayload,
} from "./mock-auth"
import { ApiError, type ApiResponse } from "./types"

export type MockServerActionResult<TData> =
  | {
      ok: true
      response: ApiResponse<TData>
      issuedAccessToken?: string
      clearAccessToken?: boolean
    }
  | {
      ok: false
      notHandled: true
    }
  | {
      ok: false
      notHandled?: false
      status: number
      code?: string
      message: string
      response?: ApiResponse<unknown>
    }

/**
 * 브라우저의 Mock API 요청을 Next.js 서버 프로세스의 공유 Mock 저장소에서 실행한다.
 * 프로덕션 빌드에서도 ApiError의 status·code·message 및 세션 토큰 발급·폐기 지시가 직렬화 손실 없이 전달되도록 plain 객체로 반환한다.
 * @param input 요청 경로, 메서드, 직렬화 가능한 본문, 현재 브라우저 쿠키 헤더
 * @returns 실행된 Mock 응답·세션 변경 지시 또는 직렬화된 오류 정보
 */
export async function executeMockApiOnServer<TData>(input: {
  path: `/${string}`
  method?: string
  body?: Record<string, unknown> | SerializedMockFilePayload | string | null
  cookieHeader?: string
}): Promise<MockServerActionResult<TData>> {
  try {
    const execution = resolveMockApiExecution<TData>(
      input.path,
      input.method,
      input.body,
      input.cookieHeader ? { cookie: input.cookieHeader } : undefined
    )

    if (!execution) {
      return {
        notHandled: true,
        ok: false,
      }
    }

    return {
      clearAccessToken: execution.clearAccessToken,
      issuedAccessToken: execution.issuedAccessToken,
      ok: true,
      response: execution.response,
    }
  } catch (error) {
    if (error instanceof ApiError) {
      return {
        code: error.code,
        message: error.message,
        ok: false,
        response: error.response,
        status: error.status,
      }
    }

    return {
      message:
        error instanceof Error
          ? error.message
          : "Mock 요청을 처리하지 못했습니다.",
      ok: false,
      status: 500,
    }
  }
}
