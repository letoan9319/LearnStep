import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({
  setUserRoleAction: vi.fn(),
  deleteGroupAction: vi.fn(),
}));

import { AdminConsole } from "./admin-console";
import type {
  AdminGroupRow,
  AdminOverview,
  AdminUserRow,
  FeatureFlagAdminItem,
  ObservabilityOverview,
} from "./types";

const overview: AdminOverview = {
  counts: {
    users: 24,
    profiles: 22,
    admins: 2,
    lecturers: 1,
    content_managers: 3,
    ready_documents: 45,
    published_documents: 12,
    study_groups: 6,
    active_jobs: 1,
  },
  recent_audit: [
    {
      id: "audit-1",
      actor_id: "admin-1",
      actor_username: "truong_admin",
      action: "grant_role",
      target_id: "user-2",
      detail: { role: "content_manager", target_username: "minh_cm" },
      created_at: "2026-11-26T00:00:00.000Z",
    },
  ],
};

const users: AdminUserRow[] = [
  {
    user_id: "admin-1",
    username: "truong_admin",
    roles: ["admin"],
    created_at: "2026-10-01T00:00:00.000Z",
  },
  {
    user_id: "user-2",
    username: "minh_cm",
    roles: ["content_manager"],
    created_at: "2026-10-05T00:00:00.000Z",
  },
  {
    user_id: "user-3",
    username: "lan_learner",
    roles: [],
    created_at: "2026-10-10T00:00:00.000Z",
  },
];

const groups: AdminGroupRow[] = [
  {
    id: "group-1",
    name: "Ôn thi Giải tích 1",
    subject: "calculus",
    description: "Cùng trao đổi bài tập chương tích phân.",
    owner_id: "user-3",
    owner_username: "lan_learner",
    member_count: 8,
    message_count: 42,
    created_at: "2026-10-15T00:00:00.000Z",
  },
];

describe("AdminConsole rendering", () => {
  it("renders system metrics, role controls, group moderation, and audit entries cleanly", () => {
    const html = renderToStaticMarkup(
      <AdminConsole
        currentUserId="admin-1"
        search=""
        overview={overview}
        users={users}
        groups={groups}
      />,
    );

    expect(html).toContain("Tổng quan hệ thống");
    expect(html).toContain('href="/admin/knowledge"');
    expect(html).toContain("Quản lý phân quyền người dùng");
    expect(html).toContain("truong_admin");
    expect(html).toContain("minh_cm");
    expect(html).toContain("lan_learner");
    expect(html).toContain("Quản trị viên");
    expect(html).toContain("Giảng viên");
    expect(html).toContain("Cấp giảng viên");
    expect(html).toContain("Thu hồi quản trị");
    expect(html).toContain("Cấp quản trị viên");
    expect(html).toContain("Kiểm duyệt nhóm học");
    expect(html).toContain("Ôn thi Giải tích 1");
    expect(html).toContain("Giải tích");
    expect(html).toContain("Nhật ký quản trị gần đây");
    expect(html).toContain("Cấp vai trò");
    expect(html).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it("renders feature flags kill-switch controls, observability metrics, and cross-tier trace events", () => {
    const sampleFlags: FeatureFlagAdminItem[] = [
      {
        id: "flag-1",
        key: "ops.direct_deploy_chat",
        name: "Direct Deploy Chat",
        description: "Gọi trực tiếp Deploy.com khi worker offline.",
        category: "ops_kill_switch",
        enabled: true,
        rollout_percentage: 100,
        allowed_roles: [],
        allow_user_ids: [],
        deny_user_ids: [],
        owner: "ai-platform",
        expires_at: null,
        auto_kill_enabled: true,
        auto_kill_threshold: 0.5,
        auto_kill_min_samples: 5,
        auto_kill_window_minutes: 5,
        tripped_at: "2026-12-23T04:00:00.000Z",
        tripped_reason: "Auto kill-switch: 4/6 server errors (66.7%) in 5m window",
        version: 3,
        last_evaluated_at: "2026-12-23T04:00:00.000Z",
        updated_by: null,
        created_at: "2026-12-23T00:00:00.000Z",
        updated_at: "2026-12-23T04:00:00.000Z",
        eval_count_24h: 120,
        request_count_24h: 6,
        server_error_count_24h: 4,
        client_error_count_24h: 2,
        error_rate_24h: 0.6667,
        is_stale: false,
      },
    ];

    const sampleObservability: ObservabilityOverview = {
      window_hours: 24,
      worker_health: [
        {
          id: "learnstep-mineru",
          ai_provider: "deploy",
          chat_fallback_enabled: true,
          last_seen: "2026-12-23T04:10:00.000Z",
          online: true,
          metrics: { jobs_completed: 42, jobs_failed: 1, flag_version: 3, circuit_open: false },
        },
      ],
      queue_health: {
        queued: 2,
        running: 1,
        completed_window: 40,
        failed_window: 1,
        by_kind: [
          { kind: "chat", queued: 2, running: 1, completed: 40, failed: 1, avg_processing_ms: 850 },
        ],
      },
      api_summary: {
        total_requests: 300,
        server_errors: 4,
        client_errors: 12,
        error_rate: 0.0133,
        avg_duration_ms: 95,
        max_duration_ms: 1400,
        p95_duration_ms: 420,
        top_routes: [
          {
            metric_key: "POST /api/conversations/:id/messages",
            total_count: 100,
            error_count: 4,
            client_error_count: 5,
            avg_duration_ms: 210,
            max_duration_ms: 1400,
            p95_duration_ms: 600,
          },
        ],
      },
      provider_summary: [
        {
          metric_key: "deploy_direct_chat",
          total_count: 6,
          error_count: 4,
          error_rate: 0.6667,
          avg_duration_ms: 1100,
          max_duration_ms: 3000,
          p95_duration_ms: 2800,
        },
      ],
      flag_summary: {
        total: 13,
        enabled: 12,
        disabled: 0,
        tripped: 1,
        stale: 0,
        evaluations_window: 120,
      },
      recent_events: [
        {
          id: 1,
          trace_id: "4bf92f3577b34da6a3ce929d0e0e4736",
          span_id: "00f067aa0ba902b7",
          parent_span_id: "",
          source: "feature_flag",
          severity: "critical",
          event_name: "feature_flag.auto_kill_tripped",
          flag_key: "ops.direct_deploy_chat",
          route_or_job: null,
          status_code: null,
          duration_ms: null,
          user_id: null,
          error_type: null,
          message: "Auto kill-switch tripped",
          attributes: {},
          created_at: "2026-12-23T04:00:00.000Z",
        },
      ],
    };

    const html = renderToStaticMarkup(
      <AdminConsole
        currentUserId="admin-1"
        search=""
        overview={{
          ...overview,
          feature_flags: { total: 13, enabled: 12, tripped: 1 },
          recent_audit: [
            {
              id: "audit-2",
              actor_id: "00000000-0000-0000-0000-000000000000",
              actor_username: null,
              action: "trip_feature_flag",
              target_id: "flag-1",
              detail: { flag_key: "ops.direct_deploy_chat" },
              created_at: "2026-12-23T04:00:00.000Z",
            },
          ],
        }}
        users={users}
        groups={groups}
        featureFlags={sampleFlags}
        observability={sampleObservability}
      />,
    );

    expect(html).toContain("Quản trị Feature Flags");
    expect(html).toContain("ops.direct_deploy_chat");
    expect(html).toContain("Tự động ngắt");
    expect(html).toContain("Khôi phục Kill-Switch");
    expect(html).toContain("Theo dõi sức khỏe");
    expect(html).toContain("learnstep-mineru");
    expect(html).toContain("deploy_direct_chat");
    expect(html).toContain("feature_flag.auto_kill_tripped");
    expect(html).toContain("Tự động ngắt feature flag");
    expect(html).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it("renders support triage queue, AI feedback curation, and announcements cleanly", () => {
    const html = renderToStaticMarkup(
      <AdminConsole
        currentUserId="admin-1"
        search=""
        overview={{
          ...overview,
          support: {
            open_tickets: 1,
            in_progress_tickets: 0,
            pending_ai_feedback: 1,
            active_announcements: 1,
          },
        }}
        users={users}
        groups={groups}
        supportTickets={{
          counts: { open: 1, triaged: 0, in_progress: 0, resolved: 0, wont_fix: 0, total: 1 },
          items: [
            {
              id: "ticket-1",
              user_id: "user-3",
              reporter_username: "lan_learner",
              category: "bug",
              severity: "high",
              status: "open",
              title: "Lỗi mở trích dẫn PDF",
              description: "Bấm vào trích dẫn [1] nhưng không cuộn đúng trang.",
              expected_behavior: "Mở đúng trang 12 của giáo trình",
              steps_to_reproduce: "1. Mở chat\n2. Bấm [1]",
              page_path: "/study",
              trace_id: "4bf92f3577b34da6a3ce929d0e0e4736",
              diagnostics: { viewport: "1440x900" },
              admin_note: null,
              resolved_by: null,
              resolved_by_username: null,
              resolved_at: null,
              created_at: "2026-12-25T03:00:00.000Z",
              updated_at: "2026-12-25T03:00:00.000Z",
            },
          ],
        }}
        aiFeedback={{
          window_days: 14,
          totals: {
            total: 10,
            helpful: 9,
            unhelpful: 1,
            pending_review: 1,
            helpful_rate: 0.9,
          },
          reasons: [{ reason: "spoiled_socratic", count: 1 }],
          items: [
            {
              id: "fb-1",
              user_id: "user-3",
              reporter_username: "lan_learner",
              conversation_id: "conv-1",
              message_id: "msg-1",
              rating: "unhelpful",
              reason: "spoiled_socratic",
              comment: "Đưa thẳng đáp án ở bước đầu.",
              generation_provider: "deploy",
              trace_id: "4bf92f3577b34da6a3ce929d0e0e4736",
              review_status: "pending",
              reviewed_at: null,
              answer_preview: "Đáp án cuối cùng là 2x.",
              created_at: "2026-12-25T03:05:00.000Z",
              updated_at: "2026-12-25T03:05:00.000Z",
            },
          ],
        }}
        announcements={[
          {
            id: "ann-1",
            title: "Bảo trì OCR tối nay",
            body: "Hệ thống OCR tạm ngưng 15 phút.",
            severity: "maintenance",
            affected_services: ["document_ocr"],
            is_active: true,
            starts_at: "2026-12-25T03:00:00.000Z",
            ends_at: null,
            created_at: "2026-12-25T03:00:00.000Z",
          },
        ]}
      />,
    );

    expect(html).toContain("Hỗ trợ người dùng, Đánh giá AI");
    expect(html).toContain("Lỗi mở trích dẫn PDF");
    expect(html).toContain("Tra cứu trace: 4bf92f3577b3...");
    expect(html).toContain("Lộ đáp án thay vì gợi ý Socratic");
    expect(html).toContain("Bảo trì OCR tối nay");
    expect(html).toContain("Phiếu hỗ trợ chờ xử lý");
    expect(html).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});
