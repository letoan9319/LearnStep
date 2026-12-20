import type { Message } from "@/core/types";
import type { Subject } from "@/core/validation";

export class GenerationCancelled extends Error {}

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const MAX_TRANSIENT_POLL_ERRORS = 3;
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function isTransientPollError(error: unknown) {
  if (!(error instanceof HttpError)) return true;
  return error.status >= 500 || error.status === 429;
}

async function call<T>(path: string, method = "GET", body?: unknown, timeoutMs = 20000): Promise<T> {
  const response = await fetch("/api/" + path, {
    method,
    headers: method === "GET" ? undefined : { "Content-Type": "application/json" },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new HttpError(response.status, data.error || "Không thể hoàn thành yêu cầu. Hãy thử lại.");
  return data as T;
}

/**
 * Ask the tutor through a temporary conversation and wait for the finished answer.
 * Reuses the normal chat pipeline, so retrieval, citations, worker availability and rate limits all apply.
 * The temporary conversation is deleted afterwards and never appears in history.
 */
export async function generateWithTutor({ question, documentIds = [], subject, structured = false, onPartial, onStatus, onJob, isCancelled, timeoutMs = 10 * 60_000 }: {
  question: string;
  documentIds?: string[];
  subject?: Subject;
  structured?: boolean;
  onPartial?: (content: string) => void;
  onStatus?: (status: Message["status"]) => void;
  onJob?: (jobId: string) => void;
  isCancelled?: () => boolean;
  timeoutMs?: number;
}): Promise<Message> {
  if (isCancelled?.()) throw new GenerationCancelled("Đã dừng.");
  const conversation = (await call<{ id: string }>("conversations", "POST", { key: crypto.randomUUID(), temporary: true })).id;
  let jobId: string | null = null;
  try {
    if (isCancelled?.()) throw new GenerationCancelled("Đã dừng.");
    let job: { id: string; status?: string };
    try {
      job = await call<{ id: string; status?: string }>(
        `conversations/${conversation}/messages`,
        "POST",
        {
          question,
          documentIds,
          key: crypto.randomUUID(),
          ...(subject ? { subject } : {}),
          ...(structured ? { structured: true } : {}),
        },
        95000,
      );
    } finally {
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("learnstep:quota-changed"));
      }
    }
    jobId = job.id;
    onJob?.(job.id);
    if (isCancelled?.()) throw new GenerationCancelled("Đã dừng.");
    const deadline = Date.now() + timeoutMs;
    let pollFailures = 0;
    let firstPoll = true;
    for (;;) {
      if (!(firstPoll && job.status === "completed")) {
        await wait(2500);
      }
      firstPoll = false;
      if (isCancelled?.()) throw new GenerationCancelled("Đã dừng.");
      let messages: Message[];
      try {
        messages = await call<Message[]>(`conversations/${conversation}/messages`);
        pollFailures = 0;
      } catch (reason) {
        if (isCancelled?.()) throw new GenerationCancelled("Đã dừng.");
        pollFailures += 1;
        if (!isTransientPollError(reason) || pollFailures > MAX_TRANSIENT_POLL_ERRORS) throw reason;
        continue;
      }
      const answer = [...messages].reverse().find(item => item.role === "assistant");
      if (answer) {
        onStatus?.(answer.status);
        onPartial?.(answer.content);
      }
      if (answer?.status === "completed") return answer;
      if (answer && ["failed", "stopped"].includes(answer.status)) {
        const status = await call<{ error: string | null }>(`jobs/${job.id}`).catch(() => ({ error: null }));
        throw new Error(status.error || "AI chưa tạo được nội dung. Hãy thử lại.");
      }
      if (Date.now() > deadline) throw new Error("AI phản hồi quá lâu. Hãy kiểm tra máy xử lý rồi thử lại.");
    }
  } finally {
    if (isCancelled?.() && jobId) {
      void stopGeneration(jobId);
    }
    void call(`conversations/${conversation}`, "DELETE").catch(() => undefined);
  }
}

export async function stopGeneration(jobId: string | null) {
  if (jobId) await call(`jobs/${jobId}/stop`, "POST").catch(() => undefined);
}
