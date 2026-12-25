import { recordRecentTrace } from "./recent-traces";

export class WorkspaceApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly payload?: unknown,
    readonly traceId?: string | null,
  ) {
    super(message);
  }
}

export function canSafelyRetryRequest(method: string, data?: unknown): boolean {
  if (method.toUpperCase() === "GET") return true;
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const key = (data as { key?: unknown }).key;
    if (typeof key === "string" && key.trim().length > 0) return true;
  }
  return false;
}

export async function workspaceApi<T>(
  url: string,
  method = "GET",
  data?: unknown,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<T> {
  const options: RequestInit = {
    method,
    headers: { "Content-Type": "application/json" },
    body: data !== undefined ? JSON.stringify(data) : undefined,
  };
  let response: Response;
  try {
    response = await fetchImpl(`/api/${url}`, options);
  } catch (error) {
    if (!canSafelyRetryRequest(method, data)) {
      throw error;
    }
    response = await fetchImpl(`/api/${url}`, options);
  }
  const traceId = response.headers.get("X-Trace-Id");
  recordRecentTrace({
    traceId,
    method,
    url,
    status: response.status,
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new WorkspaceApiError(
      response.status,
      (result as { error?: string }).error || "Không thể kết nối. Vui lòng thử lại.",
      result,
      traceId,
    );
  }
  return result as T;
}
