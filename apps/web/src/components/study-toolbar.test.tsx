import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { resolveUserPermissions } from "@/core/roles";
import type { AiQuota } from "@/core/types";
import { StudyOverview } from "./study-overview";
import { StudyToolbar } from "./study-toolbar";

const noop = () => {};
const noopAsync = async () => {};

function renderToolbar(roles: string[], quota: AiQuota | null = null) {
  return renderToStaticMarkup(
    <StudyToolbar
      username="minh_anh"
      avatar={null}
      permissions={resolveUserPermissions(roles)}
      online
      loading={false}
      provider="deploy_with_ollama_fallback"
      quota={quota}
      streak={null}
      streakError=""
      title="Tổng quan"
      subtitle=""
      onSignOut={noopAsync}
      onOpenConversation={noop}
      onOpenGroup={noop}
      onOpenSettings={noop}
      onOpenGuide={noop}
    />,
  );
}

describe("StudyToolbar role gating", () => {
  it("hides all admin navigation for regular learners", () => {
    const html = renderToolbar([]);
    expect(html).toContain("Người học");
    expect(html).not.toContain('href="/admin"');
    expect(html).not.toContain('href="/admin/knowledge"');
    expect(html).not.toContain("Bảng điều khiển quản trị");
    expect(html).not.toContain("Quản lý tài liệu chung");
  });

  it("shows knowledge and course management for lecturers without admin console", () => {
    const html = renderToolbar(["lecturer"]);
    expect(html).toContain("Giảng viên");
    expect(html).toContain("Giảng dạy");
    expect(html).toContain('href="/admin/knowledge"');
    expect(html).toContain('href="/admin/course"');
    expect(html).toContain("Soạn lộ trình học");
    expect(html).not.toContain('href="/admin"');
    expect(html).not.toContain("Bảng điều khiển quản trị");
  });

  it("shows knowledge and course management for content managers without admin console", () => {
    const html = renderToolbar(["content_manager"]);
    expect(html).toContain("Quản lý tài liệu");
    expect(html).toContain('href="/admin/knowledge"');
    expect(html).toContain("Quản lý tài liệu chung");
    expect(html).toContain('href="/admin/course"');
    expect(html).toContain("Soạn lộ trình học");
    expect(html).not.toContain('href="/admin"');
    expect(html).not.toContain("Bảng điều khiển quản trị");
  });

  it("shows both admin console and knowledge management for admins", () => {
    const html = renderToolbar(["admin"]);
    expect(html).toContain("Quản trị viên");
    expect(html).toContain('href="/admin"');
    expect(html).toContain("Bảng điều khiển quản trị");
    expect(html).toContain('href="/admin/knowledge"');
    expect(html).toContain("Quản lý tài liệu chung");
  });

  it("renders status dot without label text and shows only 5h and daily quota details", () => {
    const sampleQuota: AiQuota = {
      exempt: false,
      limited: false,
      blocked_by: null,
      retry_after_seconds: 0,
      timezone: "Asia/Ho_Chi_Minh",
      burst: { used: 0, limit: 1, remaining: 1, window_seconds: 5, reset_at: null },
      window_5h: { used: 2, limit: 50, remaining: 48, window_seconds: 18000, reset_at: "2026-12-16T15:00:00Z" },
      daily: { used: 4, limit: 100, remaining: 96, reset_at: "2026-12-16T17:00:00Z" },
    };
    const html = renderToolbar([], sampleQuota);
    const statusButton = html.match(/<button[^>]*id="toolbar-status"[^>]*>[\s\S]*?<\/button>/)?.[0] ?? "";
    expect(statusButton).toContain('title="AI sẵn sàng"');
    expect(statusButton).toContain('aria-label="Trạng thái trợ giảng: AI sẵn sàng"');
    expect(statusButton).not.toContain("AI sẵn sàng<");
    expect(statusButton).not.toContain(">AI<");

    expect(html).toContain("Chu kỳ 5 giờ");
    expect(html).toContain("Hôm nay (giờ Việt Nam)");
    expect(html).not.toContain("Nhịp gửi (1 lượt / 5 giây)");

    const withLeading = renderToStaticMarkup(
      <StudyToolbar
        username="minh_anh"
        avatar={null}
        permissions={resolveUserPermissions([])}
        online
        loading={false}
        provider="deploy_with_ollama_fallback"
        quota={null}
        streak={null}
        streakError=""
        title="Trợ giảng LearnStep"
        subtitle=""
        leadingAction={<button type="button" aria-label="Mở thanh bên trái">Expand</button>}
        onSignOut={noopAsync}
        onOpenConversation={noop}
        onOpenGroup={noop}
        onOpenSettings={noop}
        onOpenGuide={noop}
      />,
    );
    expect(withLeading).toContain('aria-label="Mở thanh bên trái"');

    const hybridServerless = renderToStaticMarkup(
      <StudyToolbar
        username="minh_anh"
        avatar={null}
        permissions={resolveUserPermissions([])}
        online
        localWorkerOnline={false}
        directDeployAvailable
        loading={false}
        provider="deploy"
        quota={null}
        streak={null}
        streakError=""
        title="Trợ giảng LearnStep"
        subtitle=""
        onSignOut={noopAsync}
        onOpenConversation={noop}
        onOpenGroup={noop}
        onOpenSettings={noop}
        onOpenGuide={noop}
      />,
    );
    expect(hybridServerless).toContain("Trợ giảng đang sẵn sàng. Tải tài liệu mới và tạo video tạm chờ xử lý.");
    expect(hybridServerless).not.toContain("API Deploy");
    expect(hybridServerless).not.toContain("Ollama");
  });

  it("renders unified search bar in StudyToolbar and omits duplicate search box in StudyOverview", () => {
    const toolbarHtml = renderToStaticMarkup(
      <StudyToolbar
        username="minh_anh"
        avatar={null}
        permissions={resolveUserPermissions([])}
        online
        loading={false}
        provider="deploy"
        quota={null}
        streak={null}
        streakError=""
        title="Tổng quan"
        subtitle=""
        onSignOut={noopAsync}
        onOpenConversation={noop}
        onOpenGroup={noop}
        onOpenSettings={noop}
        onOpenGuide={noop}
        onOpenSearch={noop}
      />,
    );
    expect(toolbarHtml).toContain("Tìm tài liệu hoặc phiên học…");
    expect(toolbarHtml).toContain("Ctrl+K");
    expect(toolbarHtml).not.toContain(">Tìm nhanh<");
    expect(toolbarHtml).not.toMatch(/\p{Extended_Pictographic}/u);

    const overviewHtml = renderToStaticMarkup(
      <StudyOverview
        username="minh_anh"
        documents={[]}
        conversations={[]}
        streak={null}
        streakError=""
        loading={false}
        unavailable={false}
        onNewConversation={noop}
        onLibrary={noop}
        onPersonalLibrary={noop}
        onHistory={noop}
        onPlans={noop}
        onConversation={noop}
      />,
    );
    expect(overviewHtml).not.toContain("Tìm tài liệu hoặc phiên học");
    expect(overviewHtml).toContain("Phiên học gần đây");
    expect(overviewHtml).toContain("Tài liệu của tôi");
    expect(overviewHtml).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});
