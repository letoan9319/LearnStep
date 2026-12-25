import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { FAQ_ITEMS, searchFaqItems } from "./help-center";
import { derivePublicSystemStatus } from "./public-status";
import {
  clearRecentTraces,
  collectOptInDiagnostics,
  getLatestErrorTrace,
  getLatestTraceId,
  getRecentTraces,
  recordRecentTrace,
  sanitizeTracePath,
} from "./recent-traces";

describe("help-center FAQ search", () => {
  it("contains authentic Vietnamese LearnStep FAQ items without emojis", () => {
    expect(FAQ_ITEMS.length).toBeGreaterThanOrEqual(10);
    for (const item of FAQ_ITEMS) {
      expect(item.question).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(item.answer).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });

  it("matches Vietnamese queries with and without diacritics and respects category filters", () => {
    const quotaMatches = searchFaqItems("han muc 100 luot");
    expect(quotaMatches.some((item) => item.id === "quota-ai-limits")).toBe(true);

    const socraticMatches = searchFaqItems("gợi ý Socratic", "ai_tutor");
    expect(socraticMatches.some((item) => item.id === "ai-socratic-mode")).toBe(true);

    const wrongCat = searchFaqItems("Socratic", "quota_privacy");
    expect(wrongCat.some((item) => item.id === "ai-socratic-mode")).toBe(false);
  });
});

describe("recent-traces ring buffer and PII-safe diagnostics", () => {
  beforeEach(() => {
    clearRecentTraces();
  });

  it("strips query params and UUID segments from recorded trace paths", () => {
    expect(
      sanitizeTracePath(
        "conversations/318b12a1-0c59-45a3-bd28-5304d98b92e9/messages?token=secret",
      ),
    ).toBe("/api/conversations/:id/messages");
  });

  it("caps entries to 5 and prioritizes the latest error trace for bug reports", () => {
    recordRecentTrace({
      traceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      method: "GET",
      url: "status",
      status: 200,
    });
    recordRecentTrace({
      traceId: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      method: "POST",
      url: "conversations/318b12a1-0c59-45a3-bd28-5304d98b92e9/messages",
      status: 503,
    });
    recordRecentTrace({
      traceId: "cccccccccccccccccccccccccccccccc",
      method: "GET",
      url: "flags",
      status: 200,
    });

    expect(getRecentTraces()).toHaveLength(3);
    expect(getLatestErrorTrace()?.traceId).toBe("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
    expect(getLatestTraceId()).toBe("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");

    const diag = collectOptInDiagnostics({
      pagePath: "/study",
      activeView: "study",
      flagVersion: 7,
    });
    expect(diag).toMatchObject({
      page_path: "/study",
      active_view: "study",
      flag_version: 7,
    });
    expect(JSON.stringify(diag)).not.toContain("318b12a1-0c59-45a3-bd28-5304d98b92e9");
  });
});

describe("derivePublicSystemStatus", () => {
  it("reports operational when worker is online and no incident announcements exist", () => {
    const status = derivePublicSystemStatus(
      {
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
      { directDeployConfigured: true },
    );
    expect(status.overall).toBe("operational");
    expect(status.services.every((s) => s.state === "operational")).toBe(true);
  });

  it("reflects direct-deploy fallback and maintenance announcements accurately", () => {
    const status = derivePublicSystemStatus(
      {
        checked_at: "2026-12-25T03:00:00.000Z",
        worker_online: false,
        ocr_worker_online: false,
        flags: {
          direct_deploy_chat: true,
          question_image_ocr: true,
          r2_uploads: false,
          studio_video: true,
          system_announcements: true,
        },
        announcements: [
          {
            id: "ann-1",
            title: "Bảo trì lưu trữ",
            body: "Tạm khóa tải tệp mới trong 10 phút.",
            severity: "maintenance",
            affected_services: ["storage"],
            starts_at: "2026-12-25T02:55:00.000Z",
            ends_at: null,
            created_at: "2026-12-25T02:55:00.000Z",
          },
        ],
      },
      { directDeployConfigured: true },
    );

    expect(status.overall).toBe("maintenance");
    expect(status.services.find((s) => s.key === "ai_tutor")?.state).toBe("operational");
    expect(status.services.find((s) => s.key === "document_ocr")?.state).toBe("degraded");
    expect(status.services.find((s) => s.key === "storage")?.state).toBe("maintenance");
    expect(status.announcements).toHaveLength(1);
  });
});
