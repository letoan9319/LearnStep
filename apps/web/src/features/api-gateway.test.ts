import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  rpc: vi.fn(),
  serviceRpc: vi.fn(),
  from: vi.fn(),
  admin: vi.fn(),
  signFile: vi.fn(),
  storageBucket: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/core/supabase-server", () => ({
  sessionClient: async () => ({
    auth: { getUser: mocks.getUser },
    rpc: mocks.rpc,
    from: mocks.from,
    storage: { from: mocks.storageBucket },
  }),
  serviceClient: () => ({
    rpc: mocks.serviceRpc,
  }),
  storageAdmin: mocks.admin,
}));

import { GET, PATCH, POST } from "@/app/api/[[...path]]/route";
import { telemetry } from "@/core/observability/telemetry";

const id = "318b12a1-0c59-45a3-bd28-5304d98b92e9";
const validTraceId = "4bf92f3577b34da6a3ce929d0e0e4736";
const validTraceparent = `00-${validTraceId}-00f067aa0ba902b7-01`;

function makeRequest(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {},
) {
  const method = options.method ?? (options.body !== undefined ? "POST" : "GET");
  return new NextRequest(`http://localhost:3000/api/${path}`, {
    method,
    headers: {
      origin: "http://localhost:3000",
      "content-type": "application/json",
      ...options.headers,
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
    return {
      select: () => ({
        eq: () => ({
          in: () => ({
            limit: () => ({
              maybeSingle: async () => ({ data: null, error: null }),
            }),
          }),
        }),
      }),
    };
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-public-key";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only";
  delete process.env.DEPLOY_API_KEY;
  delete process.env.FEATURE_FLAGS_OVERRIDE;
  delete process.env.R2_ACCOUNT_ID;
  delete process.env.R2_BUCKET;
  delete process.env.R2_ACCESS_KEY_ID;
  delete process.env.R2_SECRET_ACCESS_KEY;
  mocks.getUser.mockResolvedValue({ data: { user: { id: "owner-1" } } });
  mocks.storageBucket.mockReturnValue({ createSignedUrl: mocks.signFile });
  mockRoles([]);
});

afterEach(() => {
  delete process.env.FEATURE_FLAGS_OVERRIDE;
  delete process.env.DEPLOY_API_KEY;
  delete process.env.R2_ACCOUNT_ID;
  delete process.env.R2_BUCKET;
  delete process.env.R2_ACCESS_KEY_ID;
  delete process.env.R2_SECRET_ACCESS_KEY;
  vi.restoreAllMocks();
});

describe("API Gateway tracing, feature flags, and admin observability", () => {
  it("propagates W3C traceparent and X-Trace-Id on 200, 400, 401, and 500 responses", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: { current: 1 }, error: null });
    const okRes = await GET(
      makeRequest("streak", { headers: { traceparent: validTraceparent } }),
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("X-Trace-Id")).toBe(validTraceId);
    expect(okRes.headers.get("traceparent")).toMatch(new RegExp(`^00-${validTraceId}-[0-9a-f]{16}-01$`));

    const badRes = await GET(makeRequest("course?subject=invalid"));
    expect(badRes.status).toBe(400);
    expect(badRes.headers.get("X-Trace-Id")).toMatch(/^[0-9a-f]{32}$/);

    mocks.getUser.mockResolvedValueOnce({ data: { user: null } });
    const unauthRes = await GET(makeRequest("streak"));
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get("X-Trace-Id")).toMatch(/^[0-9a-f]{32}$/);

    const eventSpy = vi.spyOn(telemetry, "recordEvent");
    mocks.rpc.mockRejectedValueOnce(new Error("boom secret db message"));
    const errRes = await GET(
      makeRequest("streak", { headers: { traceparent: validTraceparent } }),
    );
    expect(errRes.status).toBe(500);
    expect(errRes.headers.get("X-Trace-Id")).toBe(validTraceId);
    const errJson = await errRes.json();
    expect(JSON.stringify(errJson)).not.toContain("secret db message");
    expect(eventSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        trace_id: validTraceId,
        source: "web_api",
        severity: "error",
        event_name: "api.request.error",
        status_code: 500,
        route_or_job: "GET /api/streak",
        error_type: "Error",
      }),
    );
  });

  it("blocks disabled features with 503 FEATURE_DISABLED via env override", async () => {
    process.env.FEATURE_FLAGS_OVERRIDE = JSON.stringify({
      "feature.study_studio": false,
      "ops.studio_video": false,
      "feature.study_groups": false,
      "feature.direct_messages": false,
      "feature.course_sections": false,
      "feature.document_annotations": false,
      "feature.course_diagnostic": false,
      "feature.learning_insights": false,
      "ops.question_image_ocr": false,
      "ops.chat_web_search": false,
      "ops.r2_uploads": false,
      "ops.course_ai_exam": false,
    });
    process.env.R2_ACCOUNT_ID = "acct";
    process.env.R2_BUCKET = "bucket";
    process.env.R2_ACCESS_KEY_ID = "key";
    process.env.R2_SECRET_ACCESS_KEY = "secret";

    const checks = [
      GET(makeRequest("studio")),
      GET(makeRequest("groups")),
      GET(makeRequest("direct")),
      GET(makeRequest("sections")),
      GET(makeRequest(`documents/${id}/annotations`)),
      POST(makeRequest("course/diagnostic/complete", { body: { subject: "calculus", passedLessons: [], score: 0 } })),
      GET(makeRequest("insights")),
      GET(makeRequest("focus")),
      POST(makeRequest(`conversations/${id}/messages`, { body: { key: id, question: "Tìm trên web", documentIds: [], mode: "search" } })),
      POST(makeRequest("documents/upload-intent", { body: { name: "note.pdf", size: 100, subject: "calculus", key: id } })),
      POST(makeRequest("documents/upload-intent", { body: { name: "Ảnh câu hỏi - bai1.png", size: 100, subject: "calculus", key: id } })),
      POST(makeRequest("course/lessons/calculus.c1.l1/quiz", { body: {} })),
    ];

    for (const promise of checks) {
      const res = await promise;
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body.code).toBe("FEATURE_DISABLED");
    }

    // Re-enable studio to verify ops.studio_video specifically blocks video creation.
    process.env.FEATURE_FLAGS_OVERRIDE = JSON.stringify({
      "feature.study_studio": true,
      "ops.studio_video": false,
    });
    const videoRes = await POST(
      makeRequest("studio/video", { body: { topic: "Đạo hàm", key: id } }),
    );
    expect(videoRes.status).toBe(503);
    expect((await videoRes.json()).code).toBe("FEATURE_DISABLED");
  });

  it("falls back to worker queue when ops.direct_deploy_chat kill-switch is off", async () => {
    process.env.DEPLOY_API_KEY = "deploy-key";
    process.env.FEATURE_FLAGS_OVERRIDE = JSON.stringify({
      "ops.direct_deploy_chat": false,
    });

    mocks.rpc
      .mockResolvedValueOnce({ data: false, error: null })
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: false, error: null });
    const statusRes = await GET(makeRequest("status"));
    expect(statusRes.status).toBe(200);
    expect(await statusRes.json()).toMatchObject({
      online: false,
      directDeployAvailable: false,
      provider: null,
    });

    mocks.rpc.mockResolvedValueOnce({ data: { id, status: "queued" }, error: null });
    const chatRes = await POST(
      makeRequest(`conversations/${id}/messages`, {
        body: { key: id, question: "Giải thích đạo hàm", documentIds: [] },
      }),
    );
    expect(chatRes.status).toBe(202);
    expect(mocks.rpc).toHaveBeenLastCalledWith("app_send_message", {
      p_conversation: id,
      p_question: "Giải thích đạo hàm",
      p_documents: [],
      p_key: id,
      p_mode: "library",
    });
  });

  it("serves GET /api/flags for authenticated users and exposes admin flag & observability APIs", async () => {
    process.env.FEATURE_FLAGS_OVERRIDE = JSON.stringify({ "feature.study_groups": false });
    const flagsRes = await GET(makeRequest("flags"));
    expect(flagsRes.status).toBe(200);
    const flagsBody = await flagsRes.json();
    expect(flagsBody.flags["feature.study_groups"]).toBe(false);
    expect(flagsBody.reasons["feature.study_groups"]).toBe("ENV_OVERRIDE");
    expect(flagsBody.flags["feature.study_studio"]).toBe(true);

    // Non-admin is blocked from admin flag & observability endpoints.
    mockRoles(["lecturer"]);
    expect((await GET(makeRequest("admin/flags"))).status).toBe(403);
    expect(
      (await PATCH(makeRequest("admin/flags/feature.study_studio", { method: "PATCH", body: { enabled: false } }))).status,
    ).toBe(403);
    expect((await GET(makeRequest("admin/observability"))).status).toBe(403);
    expect((await GET(makeRequest(`admin/traces/${validTraceId}`))).status).toBe(403);

    // Admin succeeds with validation and exact RPC args.
    mockRoles(["admin"]);
    mocks.rpc.mockResolvedValueOnce({ data: [{ key: "feature.study_studio", enabled: true }], error: null });
    expect((await GET(makeRequest("admin/flags"))).status).toBe(200);
    expect(mocks.rpc).toHaveBeenLastCalledWith("app_admin_list_feature_flags");

    expect(
      (await PATCH(makeRequest("admin/flags/invalid.key", { method: "PATCH", body: { enabled: false } }))).status,
    ).toBe(400);

    mocks.rpc.mockResolvedValueOnce({ data: { key: "feature.study_studio", enabled: false, version: 2 }, error: null });
    const patchRes = await PATCH(
      makeRequest("admin/flags/feature.study_studio", {
        method: "PATCH",
        body: { enabled: false, rolloutPercentage: 50, resetTrip: true },
      }),
    );
    expect(patchRes.status).toBe(200);
    expect(mocks.rpc).toHaveBeenLastCalledWith("app_admin_update_feature_flag", {
      p_key: "feature.study_studio",
      p_enabled: false,
      p_rollout_percentage: 50,
      p_allowed_roles: null,
      p_allow_user_ids: null,
      p_deny_user_ids: null,
      p_auto_kill_enabled: null,
      p_auto_kill_threshold: null,
      p_auto_kill_min_samples: null,
      p_auto_kill_window_minutes: null,
      p_expires_at: null,
      p_clear_expires_at: false,
      p_reset_trip: true,
    });

    mocks.rpc.mockResolvedValueOnce({ data: { window_hours: 12 }, error: null });
    expect((await GET(makeRequest("admin/observability?hours=12"))).status).toBe(200);
    expect(mocks.rpc).toHaveBeenLastCalledWith("app_admin_observability_overview", { p_hours: 12 });
    expect((await GET(makeRequest("admin/observability?hours=999"))).status).toBe(400);

    mocks.rpc.mockResolvedValueOnce({ data: [], error: null });
    expect((await GET(makeRequest(`admin/traces/${validTraceId}`))).status).toBe(200);
    expect(mocks.rpc).toHaveBeenLastCalledWith("app_admin_trace_lookup", { p_trace_id: validTraceId });
    expect((await GET(makeRequest("admin/traces/short"))).status).toBe(400);
  });
});
