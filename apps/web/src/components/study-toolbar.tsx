"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import type { AiQuota, StudyStreak, WorkerProvider } from "@/core/types";
import type { UserPermissions } from "@/core/roles";
import type { AvatarId } from "@/core/pixel-packs";
import { AiQuotaBar } from "./ai-quota-bar";
import { PixelAvatar } from "./pixel-avatar";
import { ThemeToggle, useTheme } from "./theme-provider";
import { StreakFlame, StudyStreakCard } from "./study-streak";
import { NotificationCenter } from "./notification-center";
import { InstallAppButton } from "./install-app";
import { SidebarIcon } from "./sidebar-icon";
import { useBackLayer } from "./back-layer";
import { BACK_LEVEL } from "@/core/back-stack";
import styles from "./study-workspace.module.css";

type Panel = "streak" | "status" | "quota" | "account";

export function StudyToolbar({ username, avatar, permissions, online, localWorkerOnline, directDeployAvailable, loading, provider, quota = null, quotaError = "", streak, streakError, title, shortTitle = title, subtitle, showStreak = true, leadingAction, onSignOut, onOpenConversation, onOpenGroup, onOpenDirectThread, onOpenSettings, onOpenGuide, onOpenSearch, onOpenSupport, onStreakAction }: {
  username: string;
  avatar: AvatarId | null;
  permissions: UserPermissions;
  online: boolean;
  localWorkerOnline?: boolean;
  directDeployAvailable?: boolean;
  loading: boolean;
  provider: WorkerProvider | string | null;
  quota?: AiQuota | null;
  quotaError?: string;
  streak: StudyStreak | null;
  streakError: string;
  title: string;
  shortTitle?: string;
  subtitle: string;
  showStreak?: boolean;
  leadingAction?: ReactNode;
  onSignOut: () => Promise<void>;
  onOpenConversation: (id: string) => void;
  onOpenGroup: (id: string) => void;
  onOpenDirectThread?: (id: string) => void;
  onOpenSettings: () => void;
  onOpenGuide: (trigger: HTMLButtonElement) => void;
  onOpenSearch?: () => void;
  onOpenSupport?: (tab?: "report" | "history" | "faq") => void;
  onStreakAction?: (action: "freeze" | "recover") => Promise<void> | void;
}) {
  const [panel, setPanel] = useState<Panel | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const header = useRef<HTMLElement>(null);
  const accountButton = useRef<HTMLButtonElement>(null);
  const { theme, toggle: toggleTheme } = useTheme();
  const status = loading ? "Đang kết nối" : online ? "AI sẵn sàng" : "AI tạm dừng";

  useEffect(() => {
    if (!panel) return;
    const closeOutside = (event: Event) => {
      if (!header.current?.contains(event.target as Node)) setPanel(null);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setPanel(null);
      document.getElementById(`toolbar-${panel}`)?.focus();
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("focusin", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("focusin", closeOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [panel]);

  useBackLayer(panel !== null, BACK_LEVEL.drawer, () => setPanel(null));

  function toggle(next: Panel) {
    setPanel((current) => current === next ? null : next);
  }

  return (
    <header className={styles.topbar} ref={header}>
      {leadingAction}
      <div className={styles.pageHeading}><h1 id="study-workspace-heading" tabIndex={-1} aria-label={title}>
        <span className={styles.desktopLabel}>{title}</span><span className={styles.phoneLabel}>{shortTitle}</span>
      </h1>{subtitle && <p>{subtitle}</p>}</div>
      <div className={styles.toolbarActions}>
        {onOpenSearch && (
          <button
            type="button"
            className={styles.topSearchTrigger}
            aria-label="Tìm tài liệu hoặc phiên học (Ctrl+K)"
            title="Tìm tài liệu hoặc phiên học (Ctrl+K)"
            onClick={() => {
              setPanel(null);
              onOpenSearch();
            }}
          >
            <span className={styles.topSearchPlaceholder}>Tìm tài liệu hoặc phiên học…</span>
            <SidebarIcon name="search" className={styles.topSearchShort} />
            <kbd className={styles.topSearchShortcut} aria-hidden="true">Ctrl+K</kbd>
          </button>
        )}
        <button type="button" className={styles.statusButton} id="toolbar-status"
          title={status} aria-label={`Trạng thái trợ giảng: ${status}`} aria-expanded={panel === "status"}
          aria-controls="toolbar-status-panel" onClick={() => toggle("status")}>
          <span className={styles.statusDot} data-online={online && !loading} aria-hidden="true" />
        </button>
        <AiQuotaBar
          variant="toolbar"
          quota={quota}
          loading={loading}
          error={quotaError}
          expanded={panel === "quota"}
          controlsId="toolbar-quota-panel"
          buttonId="toolbar-quota"
          onClick={() => toggle("quota")}
        />
        {showStreak && <button type="button" className={styles.streakButton} id="toolbar-streak"
          aria-label={streak && !streakError ? `Chuỗi ${streak.current} ngày học, xem chi tiết` : "Xem chuỗi ngày học"}
          aria-expanded={panel === "streak"} aria-controls="toolbar-streak-panel"
          onClick={() => toggle("streak")}>
          <span className={styles.toolbarFlame}>{streak && !streakError && <StreakFlame days={streak.current} compact />}</span>
          <strong>{streak && !streakError ? streak.current : "…"}</strong>
          <span className={styles.streakUnit}>ngày</span>
        </button>}
        <NotificationCenter onOpenConversation={onOpenConversation} onOpenGroup={onOpenGroup} onOpenDirectThread={onOpenDirectThread} />
        <button type="button" className={styles.guideButton} aria-label="Hướng dẫn sử dụng" aria-haspopup="dialog"
          onClick={(event) => {
            setPanel(null);
            onOpenGuide(event.currentTarget);
          }}>Hướng dẫn</button>
        <ThemeToggle />
        <button ref={accountButton} type="button" className={styles.accountButton} id="toolbar-account"
          aria-label={`Tài khoản ${username}`} aria-expanded={panel === "account"}
          aria-controls="toolbar-account-panel" onClick={() => toggle("account")}>
          <PixelAvatar className={styles.avatar} avatar={avatar} username={username} />
          <span className={styles.accountName}>{username}</span>
        </button>
      </div>
      <div id="toolbar-streak-panel" className={`${styles.popover} ${styles.streakPopover}`} hidden={panel !== "streak"}>
        <StudyStreakCard data={streak} error={streakError} onStreakAction={onStreakAction} />
      </div>
      <section id="toolbar-status-panel" className={styles.popover} hidden={panel !== "status"} aria-label="Trạng thái trợ giảng">
        <strong>{status}</strong>
        <p>{loading ? "Đang kiểm tra kết nối."
          : online && localWorkerOnline === false && directDeployAvailable
            ? "Trợ giảng đang sẵn sàng. Tải tài liệu mới và tạo video tạm chờ xử lý."
            : online ? "Trợ giảng đang sẵn sàng."
              : "Hệ thống đang tạm gián đoạn. Bạn vẫn có thể xem lại hội thoại."}</p>
        <Link className="text-link" href="/status" prefetch={false}>
          Xem trang trạng thái hệ thống
        </Link>
      </section>
      <section id="toolbar-quota-panel" className={styles.popover} hidden={panel !== "quota"} aria-label="Hạn mức yêu cầu AI">
        <AiQuotaBar variant="popover" quota={quota} loading={loading} error={quotaError} />
      </section>
      <section id="toolbar-account-panel" className={`${styles.popover} ${styles.actionPanel} ${styles.accountPanel}`} hidden={panel !== "account"} aria-label="Tài khoản">
        <div className={styles.menuIdentityRow}>
          <strong className={styles.menuIdentity}>{username}</strong>
          <span
            className={styles.roleBadge}
            data-role={permissions.isAdmin ? "admin" : permissions.isLecturer ? "lecturer" : permissions.canManageKnowledge ? "content_manager" : "user"}
          >
            {permissions.roleLabel}
          </span>
        </div>
        <button type="button" className={styles.menuAction} onClick={() => {
          setPanel(null);
          onOpenSettings();
          document.getElementById("toolbar-account")?.focus();
        }}><SidebarIcon name="settings" /> Hồ sơ và cài đặt</button>
        <div className={styles.phoneMenu}>
          <button type="button" className={styles.menuAction} onClick={() => toggle("quota")}>Hạn mức AI</button>
          <button type="button" className={styles.menuAction} onClick={() => toggle("status")}>
            <span className={styles.statusDot} data-online={online && !loading} aria-hidden="true" /> {status}
          </button>
          <button type="button" className={styles.menuAction} onClick={toggleTheme}>
            {theme === "dark" ? "Chuyển sang giao diện sáng" : "Chuyển sang giao diện tối"}
          </button>
          <button type="button" className={styles.menuAction} onClick={() => {
            setPanel(null);
            if (accountButton.current) onOpenGuide(accountButton.current);
          }}>Hướng dẫn sử dụng</button>
        </div>
        <InstallAppButton className={styles.menuAction} />
        {onOpenSupport && (
          <button type="button" className={styles.menuAction} onClick={() => {
            setPanel(null);
            onOpenSupport("report");
          }}>
            Hỗ trợ &amp; Góp ý
          </button>
        )}
        <Link className={styles.menuAction} href="/help" prefetch={false}>
          Trung tâm trợ giúp
        </Link>
        <Link className={styles.menuAction} href="/status" prefetch={false}>
          Trạng thái hệ thống
        </Link>
        {(permissions.isAdmin || permissions.canManageKnowledge || permissions.canManageCourse) && (
          <>
            <hr className={styles.menuDivider} />
            <span className={styles.menuSectionLabel}>
              {permissions.isAdmin ? "Quản trị" : permissions.isLecturer ? "Giảng dạy" : "Kiểm duyệt"}
            </span>
            {permissions.isAdmin && (
              <Link className={styles.menuAction} href="/admin" prefetch={false}>
                Bảng điều khiển quản trị
              </Link>
            )}
            {permissions.canManageKnowledge && (
              <Link className={styles.menuAction} href="/admin/knowledge" prefetch={false}>
                Quản lý tài liệu chung
              </Link>
            )}
            {permissions.canManageCourse && (
              <Link className={styles.menuAction} href="/admin/course" prefetch={false}>
                Soạn lộ trình học
              </Link>
            )}
          </>
        )}
        <hr className={styles.menuDivider} />
        <button type="button" className={styles.menuAction} disabled={signingOut} onClick={async () => {
          setSigningOut(true);
          try { await onSignOut(); } finally { setSigningOut(false); }
        }}><SidebarIcon name="signout" /> {signingOut ? "Đang đăng xuất…" : "Đăng xuất"}</button>
      </section>
    </header>
  );
}
