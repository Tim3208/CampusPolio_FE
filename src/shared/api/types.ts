export type ApiResponse<TData = unknown> = {
  success: boolean
  data?: TData
  code?: string
  message?: string
}

export class ApiError<TData = unknown> extends Error {
  public readonly status: number
  public readonly response?: ApiResponse<TData>
  public readonly code?: string

  constructor(
    message: string,
    status: number,
    response?: ApiResponse<TData>,
    code?: string
  ) {
    super(message)
    this.name = "ApiError"
    this.status = status
    this.response = response
    this.code =
      typeof code === "string"
        ? code
        : typeof response?.code === "string"
          ? response.code
          : undefined
  }
}
