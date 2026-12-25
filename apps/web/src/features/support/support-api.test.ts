import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  rpc: vi.fn(),
  publicRpc: vi.fn(),
  serviceRpc: vi.fn(),
  from: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/core/supabase-server", () => ({
  sessionClient: async () => ({
    auth: { getUser: mocks.getUser },
    rpc: mocks.rpc,
    from: mocks.from,
  }),
  publicClient: () => ({
    rpc: mocks.publicRpc,
  }),
  serviceClient: () => ({
    rpc: mocks.serviceRpc,
  }),
  storageAdmin: vi.fn(),
}));

import { DELETE, GET, PATCH, POST } from "@/app/api/[[...path]]/route";
import { GET as PUBLIC_STATUS_GET } from "@/app/api/public/status/route";

const sampleUuid = "318b12a1-0c59-45a3-bd28-5304d98b92e9";
const sampleTraceId = "4bf92f3577b34da6a3ce929d0e0e4736";

function makeRequest(
  path: string,
  options: { method?: string; body?: unknown } = {},
) {
  const method = options.method ?? (options.body !== undefined ? "POST" : "GET");
  return new NextRequest(`http://localhost:3000/api/${path}`, {
    method,
    headers: {
      origin: "http://localhost:3000",
      "content-type": "application/json",
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
}

function mockRoles(roles: string[]) {
  mocks.from.mockImplementation((table: string) => {
    if (table === "user_roles") {
      return {
        select: () => ({
          eq: async () => ({
            data: roles.map((role) => ({ role })),
            error: null,
          }),
        }),
      };
    }
    return { select: () => ({ eq: async () => ({ data: [], error: null }) }) };
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-public-key";
  delete process.env.FEATURE_FLAGS_OVERRIDE;
  delete process.env.DEPLOY_API_KEY;
  mocks.getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
  mockRoles([]);
});

afterEach(() => {
  delete process.env.FEATURE_FLAGS_OVERRIDE;
  vi.restoreAllMocks();
});

describe("Support, AI feedback, admin triage, and public status API", () => {
  it("serves sanitized public status without authentication and attaches W3C trace headers", async () => {
    mocks.publicRpc.mockResolvedValueOnce({
      data: {
        checked_at: "2026-12-25T03:00:00.000Z",
        worker_online: true,
        ocr_worker_online: true,
        flags: {
          direct_deploy_chat: true,
          question_image_ocr: true,
          r2_uploads: true,
          studio_video: true,
          system_announcements: true,
        },
        announcements: [],
      },
      error: null,
    });

    const res = await PUBLIC_STATUS_GET(makeRequest("public/status"));
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Trace-Id")).toMatch(/^[0-9a-f]{32}$/);
    const body = await res.json();
    expect(body.overall).toBe("operational");
    expect(body.services).toHaveLength(5);
  });

  it("gates support tickets and AI feedback via feature flags", async () => {
    process.env.FEATURE_FLAGS_OVERRIDE = JSON.stringify({
      "feature.support_center": false,
      "feature.ai_message_feedback": false,
      "feature.system_announcements": false,
    });

    const ticketRes = await GET(makeRequest("support/tickets"));
    expect(ticketRes.status).toBe(503);
    expect(await ticketRes.json()).toMatchObject({ code: "FEATURE_DISABLED" });

    const feedbackRes = await POST(
      makeRequest("support/ai-feedback", {
        body: { messageId: sampleUuid, rating: "helpful" },
      }),
    );
    expect(feedbackRes.status).toBe(503);

    const annRes = await GET(makeRequest("support/announcements"));
    expect(annRes.status).toBe(200);
    expect(await annRes.json()).toEqual([]);
  });

  it("creates support tickets and submits/deletes AI feedback through authenticated RPCs", async () => {
    mocks.rpc.mockResolvedValueOnce({
      data: { id: sampleUuid, status: "open", category: "bug" },
      error: null,
    });

    const createRes = await POST(
      makeRequest("support/tickets", {
        body: {
          key: "ticket-idem-1234",
          category: "bug",
          severity: "high",
          title: "Không hiển thị trích dẫn nguồn",
          description: "Bấm vào trích dẫn [1] nhưng khung nguồn không mở.",
          traceId: sampleTraceId,
          diagnostics: { viewport: "1280x720" },
        },
      }),
    );
    expect(createRes.status).toBe(201);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "app_create_support_ticket",
      expect.objectContaining({
        p_category: "bug",
        p_trace_id: sampleTraceId,
        p_idempotency_key: "ticket-idem-1234",
      }),
    );

    mocks.rpc.mockResolvedValueOnce({
      data: { id: sampleUuid, rating: "unhelpful", reason: "hallucination" },
      error: null,
    });
    const fbRes = await POST(
      makeRequest("support/ai-feedback", {
        body: {
          messageId: sampleUuid,
          rating: "unhelpful",
          reason: "hallucination",
          comment: "Sai công thức tích phân từng phần.",
          traceId: sampleTraceId,
        },
      }),
    );
    expect(fbRes.status).toBe(200);

    mocks.rpc.mockResolvedValueOnce({ data: true, error: null });
    const delRes = await DELETE(
      makeRequest(`support/ai-feedback/${sampleUuid}`, { method: "DELETE" }),
    );
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({ deleted: true });
  });

  it("enforces admin RBAC on /api/admin/support/* endpoints", async () => {
    // Regular user gets 403.
    const denied = await GET(makeRequest("admin/support/tickets"));
    expect(denied.status).toBe(403);

    // Admin can list and update support tickets, review AI feedback, and manage announcements.
    mockRoles(["admin"]);
    mocks.rpc.mockResolvedValueOnce({
      data: { counts: { open: 1, triaged: 0, in_progress: 0, resolved: 0, wont_fix: 0, total: 1 }, items: [] },
      error: null,
    });
    const listRes = await GET(makeRequest("admin/support/tickets?status=open"));
    expect(listRes.status).toBe(200);

    mocks.rpc.mockResolvedValueOnce({
      data: { id: sampleUuid, status: "resolved" },
      error: null,
    });
    const patchRes = await PATCH(
      makeRequest(`admin/support/tickets/${sampleUuid}`, {
        method: "PATCH",
        body: { status: "resolved", adminNote: "Đã sửa xong." },
      }),
    );
    expect(patchRes.status).toBe(200);

    mocks.rpc.mockResolvedValueOnce({
      data: { id: sampleUuid, title: "Bảo trì", severity: "maintenance" },
      error: null,
    });
    const createAnn = await POST(
      makeRequest("admin/support/announcements", {
        body: {
          title: "Bảo trì định kỳ",
          body: "Tạm ngưng OCR trong 15 phút.",
          severity: "maintenance",
          affectedServices: ["document_ocr"],
          isActive: true,
        },
      }),
    );
    expect(createAnn.status).toBe(201);
  });
});
