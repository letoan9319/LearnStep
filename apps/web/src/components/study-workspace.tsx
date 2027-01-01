"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import Link from "next/link";
import { browserClient } from "@/core/supabase-browser";
import { MAX_FILE_SIZE, isImageFileType, mimeForFilename, statuses, subjects, type Subject } from "@/core/validation";
import type {
  AiQuota,
  Conversation,
  Message,
  MessageAttachment,
  Source,
  SourceDetail,
  StudyDocument,
  StudyStreak,
  WebSource,
  WorkerProvider,
} from "@/core/types";
import { computeLiveQuota, formatRemainingTime } from "@/core/ai-quota";
import { HELP_STAGE_STEPS, inferAssistantHelpStage } from "@/core/socratic-stage";
import { AiQuotaBar } from "./ai-quota-bar";
import { Markdown } from "./markdown";
import { resolveWebProvider, safeExternalUrl } from "@/core/web-source";
import { pastedChatMath } from "./chat-math";
import { StudyToolbar } from "./study-toolbar";
import { StudyOverview } from "./study-overview";
import { Brand } from "./brand";
import { ChatPromptBox } from "./chat-prompt-box";
import { ChatMascot } from "./chat-mascot";
import { readApproach, ThinkingProgress } from "./thinking-progress";
import { StreamingAnswer } from "./streaming-answer";
import type { CourseSection, SectionDocument } from "@/core/course-sections";
import { CourseSectionMaterials } from "./course-section-materials";
import { DocumentRepository } from "./document-repository";
import { PixelNavigationIcon } from "./sidebar-icon";
import { prepareChatImageFile, validateChatImage } from "@/core/chat-image";
import { ChatDocumentMenu } from "./chat-document-menu";
import { SelectField } from "./select-field";
import { StudySettings } from "./study-settings";
import { StudyGuideDialog, type StudyGuideMode } from "./study-guide-dialog";
import { useSessionKeeper } from "./use-session-keeper";
import type { GuideTopic } from "@/core/study-guide";
import type { UserPermissions } from "@/core/roles";
import type { AvatarId } from "@/core/pixel-packs";
import { LearningPlans } from "./learning-plans";
import { selfStudyTutorPrompt } from "@/core/learning-plan";
import { course, tutorPrompt } from "@/core/course";
import type { CardSummary } from "@/core/study-cards";
import { CommandPalette, type CommandPaletteItem } from "./command-palette";
import { AiMessageFeedbackBar } from "./ai-message-feedback";
import { SupportDialog, type SupportDialogTab } from "./support-dialog";
import { SystemAnnouncementBanner } from "./system-announcement-banner";
import type { ConversationAiFeedbackItem, SupportTicketCategory } from "@/core/support-types";
import { StudyGroups } from "./study-groups";
import { useStudyPreferences } from "./use-study-preferences";
import { shouldSendQuestion } from "@/core/study-preferences";
import { shouldShowPendingUserTurn } from "@/core/chat-formatting";
import { StudyStudio } from "./study-studio";
import { FeatureUnavailableNotice, useFeatureFlag } from "./feature-flag-provider";
import { FEATURE_FLAG_META } from "@/core/feature-flags";
import { WorkspaceApiError, workspaceApi as api } from "@/core/workspace-api";
import { BackLayerScope, useBackLayer } from "./back-layer";
import { BACK_LEVEL, keepBackDepth } from "@/core/back-stack";
import styles from "./study-workspace.module.css";
import "@fontsource-variable/google-sans-flex";
async function fileToDirectImage(file: File): Promise<{
  base64: string;
  mime: "image/png" | "image/jpeg" | "image/webp";
  name: string;
}> {
  const prepared = await prepareChatImageFile(file);
  const bytes = new Uint8Array(await prepared.arrayBuffer());
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)));
  }
  const mime =
    prepared.type === "image/jpeg" || prepared.type === "image/webp"
      ? prepared.type
      : "image/png";
  const name = (file.name || "Ảnh đính kèm").trim().slice(0, 120) || "Ảnh đính kèm";
  return { base64: btoa(chunks.join("")), mime, name };
}

type WorkerStatus = {
  online: boolean;
  localWorkerOnline?: boolean;
  directDeployAvailable?: boolean;
  provider: WorkerProvider | null;
  ocrAvailable?: boolean;
  activeChat: { id: string; conversation_id: string; temporary?: boolean } | null;
};
const location = (source: Source) =>
  source.page
    ? `Trang ${source.page}`
    : [source.section, source.paragraph ? `Đoạn ${source.paragraph}` : ""]
        .filter(Boolean)
        .join(" · ");

const ignoreReveal = () => {};

const PHONE_LAYOUT = "(max-width: 760px)";
const SIDEBAR_LAYOUT_KEY = "learnstep-sidebar-layout-v1";
const DEFAULT_LEFT_WIDTH = 224;
const MIN_LEFT_WIDTH = 180;
const MAX_LEFT_WIDTH = 380;
const DEFAULT_RIGHT_WIDTH = 340;
const MIN_RIGHT_WIDTH = 280;
const MAX_RIGHT_WIDTH = 560;

function clampSidebarWidth(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.round(Math.min(max, Math.max(min, value)));
}

function sortConversations(list: Conversation[]): Conversation[] {
  return [...list].sort((a, b) => {
    const ap = a.pinned_at ? Date.parse(a.pinned_at) : 0;
    const bp = b.pinned_at ? Date.parse(b.pinned_at) : 0;
    if (ap !== bp) return bp - ap;
    return Date.parse(b.created_at) - Date.parse(a.created_at);
  });
}

function ResizeHandle({
  side,
  value,
  min,
  max,
  defaultWidth,
  active,
  onStartResize,
  onStepWidth,
  onResetWidth,
}: {
  side: "left" | "right";
  value: number;
  min: number;
  max: number;
  defaultWidth: number;
  active: boolean;
  onStartResize: (clientX: number) => void;
  onStepWidth: (delta: number) => void;
  onResetWidth: (next: number) => void;
}) {
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={side === "left" ? "Điều chỉnh độ rộng thanh bên trái" : "Điều chỉnh độ rộng thanh bên phải"}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      className={side === "left" ? styles.resizeHandleLeft : styles.resizeHandleRight}
      data-active={active}
      onPointerDown={(event) => {
        event.preventDefault();
        onStartResize(event.clientX);
      }}
      onDoubleClick={() => onResetWidth(defaultWidth)}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          onStepWidth(side === "left" ? -16 : 16);
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          onStepWidth(side === "left" ? 16 : -16);
        }
      }}
    />
  );
}
const WIKIMEDIA_IMAGE_URL = /^https:\/\/(?:upload|thumb)\.wikimedia\.org\/wikipedia\//;
const DOCUMENT_FIGURE_URL = /^\/api\/documents\/[0-9a-f-]{36}\/figures\/[0-9a-f-]{36}$/i;
const STUDY_DOCUMENT_PAGE_URL = /^\/study\/documents\/[0-9a-f-]{36}(?:\?[a-z0-9_=&%-]*)?$/i;

function safeStudyDocumentUrl(url?: string | null): string | null {
  if (!url) return null;
  return STUDY_DOCUMENT_PAGE_URL.test(url) ? url : null;
}

function highResWikimediaUrl(url: string): string {
  if (!WIKIMEDIA_IMAGE_URL.test(url)) return url;
  return url.replace(/\/thumb\/(.+?)\/\d+px-([^/]+)$/, "/thumb/$1/1280px-$2");
}

export function StudyWorkspace({
  userId,
  username,
  permissions,
  initialAvatar,
  initialConversationId = null,
  initialLibrary = null,
  initialWelcome = false,
  initialDocId = null,
  initialPrompt = null,
  initialSupportTab = null,
  initialSupportCategory = "bug",
  initialSupportTrace = null,
}: {
  userId: string;
  username: string;
  initialAvatar: AvatarId | null;
  permissions: UserPermissions;
  initialConversationId?: string | null;
  initialLibrary?: "knowledge" | "documents" | null;
  initialWelcome?: boolean;
  initialDocId?: string | null;
  initialPrompt?: string | null;
  initialSupportTab?: SupportDialogTab | null;
  initialSupportCategory?: SupportTicketCategory;
  initialSupportTrace?: string | null;
}) {
  useSessionKeeper();
  const studioEnabled = useFeatureFlag("feature.study_studio");
  const groupsEnabled = useFeatureFlag("feature.study_groups");
  const directEnabled = useFeatureFlag("feature.direct_messages");
  const sectionsEnabled = useFeatureFlag("feature.course_sections");
  const ocrEnabled = useFeatureFlag("ops.question_image_ocr");
  const supportCenterEnabled = useFeatureFlag("feature.support_center");
  const aiFeedbackEnabled = useFeatureFlag("feature.ai_message_feedback");
  const communityAvailable = groupsEnabled || directEnabled || sectionsEnabled;
  const [supportModal, setSupportModal] = useState<{
    open: boolean;
    tab: SupportDialogTab;
    category: SupportTicketCategory;
    traceId: string | null;
  }>(() => ({
    open: Boolean(initialSupportTab),
    tab: initialSupportTab ?? "report",
    category: initialSupportCategory,
    traceId: initialSupportTrace,
  }));
  const [aiFeedbackMap, setAiFeedbackMap] = useState<
    Record<string, ConversationAiFeedbackItem>
  >({});
  const [guide, setGuide] = useState<StudyGuideMode | null>(initialWelcome ? "welcome" : null);
  const guideReturnFocus = useRef<HTMLElement | null>(null);
  const [avatar, setAvatar] = useState(initialAvatar);
  const { preferences, updatePreferences, storageAvailable } = useStudyPreferences();
  const [documents, setDocuments] = useState<StudyDocument[]>([]);
  const [knowledge, setKnowledge] = useState<StudyDocument[]>([]);
  const [knowledgeError, setKnowledgeError] = useState("");
  const currentKnowledge = useRef(knowledge);
  currentKnowledge.current = knowledge;
  const [sections, setSections] = useState<CourseSection[]>([]);
  const [sectionDocuments, setSectionDocuments] = useState<SectionDocument[]>([]);
  const [sectionError, setSectionError] = useState("");
  const currentSectionDocs = useRef(sectionDocuments);
  currentSectionDocs.current = sectionDocuments;
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(initialConversationId);
  const [temporary, setTemporary] = useState(false);
  const [docked, setDocked] = useState(Boolean(initialConversationId));
  const [stopping, setStopping] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const composer = useRef<HTMLFormElement>(null);
  const composerTop = useRef<number | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [pendingUserTurn, setPendingUserTurn] = useState<{
    conversationId: string;
    baseMessageCount: number;
    content: string;
    imageUrl: string | null;
    imageName: string;
    documents: Array<{ id: string; name: string; file_type: string }>;
  } | null>(null);
  const [selected, setSelected] = useState<string[]>(() => (initialDocId ? [initialDocId] : []));
  const [worker, setWorker] = useState<WorkerStatus>({
    online: false,
    provider: null,
    activeChat: null,
  });
  const [question, setQuestion] = useState(() => initialPrompt ?? "");
  const [questionImage, setQuestionImage] = useState<{ file: File; key: string; prepared?: File; documentId?: string } | null>(null);
  const [questionImagePreview, setQuestionImagePreview] = useState<string | null>(null);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [readingImage, setReadingImage] = useState(false);
  const [chatSubject, setChatSubject] = useState<Subject | "">("");
  const [failedImages, setFailedImages] = useState<Record<string, true>>({});
  const [previewImage, setPreviewImage] = useState<WebSource | null>(null);
  const [previewFallback, setPreviewFallback] = useState(false);
  const previewReturnFocus = useRef<HTMLElement | null>(null);
  const previewCloseButton = useRef<HTMLButtonElement>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [dataError, setDataError] = useState("");
  const [view, setView] = useState<"overview" | "study" | "library" | "groups" | "settings" | "plans">(
    initialConversationId || initialDocId || initialPrompt ? "study" : initialLibrary ? "library" : "overview",
  );
  const [plansOpened, setPlansOpened] = useState(false);
  const [dueCards, setDueCards] = useState<number | null>(null);
  const [dueReload, setDueReload] = useState(0);
  const [reviewRequest, setReviewRequest] = useState(0);
  const [groupToOpen, setGroupToOpen] = useState<string | null>(null);
  const [directThreadToOpen, setDirectThreadToOpen] = useState<string | null>(null);
  const [historyQuery, setHistoryQuery] = useState("");
  const [copiedMessage, setCopiedMessage] = useState<string | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [streak, setStreak] = useState<StudyStreak | null>(null);
  const [streakError, setStreakError] = useState("");
  const [quota, setQuota] = useState<AiQuota | null>(null);
  const [quotaError, setQuotaError] = useState("");
  const [quotaNow, setQuotaNow] = useState(() => Date.now());
  const [uploading, setUploading] = useState(false);
  const [source, setSource] = useState<SourceDetail | null>(null);
  const [sourceBusy, setSourceBusy] = useState(false);
  const [tab, setTab] = useState<"chat" | "documents" | "sources" | "studio">(
    initialLibrary && !initialConversationId ? "documents" : "chat",
  );
  const [libraryView, setLibraryView] = useState<"knowledge" | "course" | "documents">(initialLibrary ?? "knowledge");
  const [conversationMenu, setConversationMenu] = useState<{ item: Conversation; top: number; left: number } | null>(null);
  const [renamingConversation, setRenamingConversation] = useState<{ id: string; value: string } | null>(null);
  const renameCancelled = useRef(false);
  const [updatingConversationId, setUpdatingConversationId] = useState<string | null>(null);
  const [rightPanel, setRightPanel] = useState<"studio" | "sources" | null>(
    () => (studioEnabled ? "studio" : null),
  );
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyClose = useRef<HTMLButtonElement>(null);
  const historyReturnFocus = useRef<HTMLElement | null>(null);
  const [leftWidth, setLeftWidth] = useState(DEFAULT_LEFT_WIDTH);
  const [rightWidth, setRightWidth] = useState(DEFAULT_RIGHT_WIDTH);
  const [resizingSide, setResizingSide] = useState<"left" | "right" | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const shellRef = useRef<HTMLElement>(null);
  const sidebarLayoutReady = useRef(false);
  const resizeCleanup = useRef<(() => void) | null>(null);
  const sourcesOpen = rightPanel === "sources";
  const studioOpen = rightPanel === "studio";
  const rightPanelOpen = rightPanel !== null;

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(SIDEBAR_LAYOUT_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<{ leftCollapsed: unknown; leftWidth: unknown; rightWidth: unknown }>;
        if (typeof parsed.leftCollapsed === "boolean") setLeftCollapsed(parsed.leftCollapsed);
        if (typeof parsed.leftWidth === "number") setLeftWidth(clampSidebarWidth(parsed.leftWidth, MIN_LEFT_WIDTH, MAX_LEFT_WIDTH));
        if (typeof parsed.rightWidth === "number") setRightWidth(clampSidebarWidth(parsed.rightWidth, MIN_RIGHT_WIDTH, MAX_RIGHT_WIDTH));
      }
    } catch {
      // Ignore storage access errors in restricted contexts.
    }
    sidebarLayoutReady.current = true;
    return () => {
      resizeCleanup.current?.();
    };
  }, []);

  useEffect(() => {
    if (!sidebarLayoutReady.current) return;
    try {
      window.localStorage.setItem(
        SIDEBAR_LAYOUT_KEY,
        JSON.stringify({ leftCollapsed, leftWidth, rightWidth }),
      );
    } catch {
      // Ignore storage write errors.
    }
  }, [leftCollapsed, leftWidth, rightWidth]);

  function startSidebarResize(side: "left" | "right", startX: number) {
    resizeCleanup.current?.();
    const shell = shellRef.current;
    const effectiveZoom = shell && shell.offsetWidth > 0
      ? shell.getBoundingClientRect().width / shell.offsetWidth
      : 1;
    const safeZoom = effectiveZoom > 0.1 ? effectiveZoom : 1;
    const originWidth = side === "left" ? leftWidth : rightWidth;
    setResizingSide(side);

    const onMove = (event: PointerEvent) => {
      const delta = (event.clientX - startX) / safeZoom;
      if (side === "left") {
        setLeftWidth(clampSidebarWidth(originWidth + delta, MIN_LEFT_WIDTH, MAX_LEFT_WIDTH));
      } else {
        setRightWidth(clampSidebarWidth(originWidth - delta, MIN_RIGHT_WIDTH, MAX_RIGHT_WIDTH));
      }
    };
    const cleanup = () => {
      setResizingSide(null);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", cleanup);
      window.removeEventListener("pointercancel", cleanup);
      resizeCleanup.current = null;
    };
    resizeCleanup.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", cleanup);
    window.addEventListener("pointercancel", cleanup);
  }
  const questionInput = useRef<HTMLTextAreaElement>(null);
  const chatScroll = useRef<HTMLDivElement>(null);
  const followConversation = useRef(true);
  const sourceHeading = useRef<HTMLHeadingElement>(null);
  const restoreChatFocus = useRef(false);
  const currentConversation = useRef(conversationId);
  currentConversation.current = conversationId;
  const requestIdentity = useRef<{ fingerprint: string; key: string } | null>(
    null,
  );
  const sourceRequest = useRef(0);
  const refreshRequest = useRef(0);
  const refreshInFlight = useRef<number | null>(null);
  const conversationEpoch = useRef(0);
  const sending = useRef(false);

  const refreshQuota = useCallback(async () => {
    try {
      const next = await api<AiQuota>("quota");
      setQuota(next);
      setQuotaNow(Date.now());
      setQuotaError("");
    } catch (reason) {
      setQuotaError(reason instanceof Error ? reason.message : "Không thể tải hạn mức AI.");
    }
  }, []);

  const handleStreakAction = useCallback(async (action: "freeze" | "recover") => {
    try {
      const response = await fetch(`/api/streak/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
        signal: AbortSignal.timeout(15000),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        setNotice((payload as { error?: string }).error || "Không cập nhật được chuỗi ngày học.");
        return;
      }
      setStreak(payload as StudyStreak);
      setStreakError("");
      setNotice(action === "freeze" ? "Đã dùng khiên bảo vệ chuỗi ngày học." : "Đã khôi phục ngày học hôm qua.");
    } catch {
      setNotice("Không cập nhật được chuỗi ngày học. Hãy thử lại.");
    }
  }, []);

  const refresh = useCallback(async (active?: { documents: boolean; chat: boolean }) => {
    if (active && refreshInFlight.current !== null) return;
    const requestId = ++refreshRequest.current;
    refreshInFlight.current = requestId;
    try {
      const [docs, convs, health, history, streakResult, knowledgeResult, quotaResult, sectionsResult, sectionDocsResult] = await Promise.allSettled([
        !active || active.documents ? api<StudyDocument[]>("documents") : null,
        !active ? api<Conversation[]>("conversations") : null,
        api<WorkerStatus>("status"),
        conversationId && (!active || active.chat) ? api<Message[]>(`conversations/${conversationId}/messages`) : null,
        !active ? api<StudyStreak>("streak") : null,
        !active ? api<StudyDocument[]>("knowledge") : null,
        !active ? api<AiQuota>("quota") : null,
        !active || active.documents ? api<CourseSection[]>("sections") : null,
        !active || active.documents ? api<SectionDocument[]>("sections/documents") : null,
      ]);
      if (currentConversation.current !== conversationId || requestId !== refreshRequest.current) return;
      const errorMessage = (reason: unknown) => reason instanceof Error ? reason.message : "Không thể cập nhật dữ liệu.";
      if (sectionsResult.status === "fulfilled" && sectionsResult.value) {
        setSections(sectionsResult.value);
      }
      if (sectionDocsResult.status === "fulfilled" && sectionDocsResult.value) {
        setSectionDocuments(sectionDocsResult.value);
        setSectionError("");
      } else if (sectionDocsResult.status === "rejected" && !active) {
        setSectionError(errorMessage(sectionDocsResult.reason));
      }
      if (docs.status === "fulfilled" && docs.value) {
        const readyDocuments = docs.value;
        const shared = knowledgeResult.status === "fulfilled" && knowledgeResult.value
          ? knowledgeResult.value : currentKnowledge.current;
        const courseDocs = sectionDocsResult.status === "fulfilled" && sectionDocsResult.value
          ? sectionDocsResult.value : currentSectionDocs.current;
        setDocuments(readyDocuments);
        setDataError("");
        setSelected(previous => previous.filter(id =>
          [...readyDocuments, ...shared].some(doc => doc.id === id && doc.status === "ready")
          || courseDocs.some(doc => doc.document_id === id && doc.status === "ready")));
      } else if (docs.status === "rejected") {
        setDataError(errorMessage(docs.reason));
      }
      if (convs.status === "fulfilled" && convs.value) setConversations(convs.value);
      if (health.status === "fulfilled") setWorker(health.value);
      else setWorker({ online: false, localWorkerOnline: false, directDeployAvailable: false, provider: null, activeChat: null });
      if (history.status === "fulfilled" && history.value) {
        setMessages(history.value);
        if (history.value.length) setDocked(true);
      }
      if (streakResult.status === "fulfilled" && streakResult.value) {
        setStreak(streakResult.value);
        setStreakError("");
      } else if (streakResult.status === "rejected") {
        setStreakError(errorMessage(streakResult.reason));
      }
      if (knowledgeResult.status === "fulfilled" && knowledgeResult.value) {
        setKnowledge(knowledgeResult.value);
        setKnowledgeError("");
      } else if (knowledgeResult.status === "rejected") {
        setKnowledgeError(errorMessage(knowledgeResult.reason));
      }
      if (quotaResult.status === "fulfilled" && quotaResult.value) {
        setQuota(quotaResult.value);
        setQuotaNow(Date.now());
        setQuotaError("");
      } else if (quotaResult.status === "rejected") {
        setQuotaError(errorMessage(quotaResult.reason));
      }
      const failure = [health, history, convs].find(result => result.status === "rejected");
      if (failure?.status === "rejected" && !active) setNotice(errorMessage(failure.reason));
      setLoading(false);
    } finally {
      if (refreshInFlight.current === requestId) refreshInFlight.current = null;
    }
  }, [conversationId]);
  const latestRefresh = useRef(refresh);
  latestRefresh.current = refresh;

  useLayoutEffect(() => {
    const form = composer.current;
    const previousTop = composerTop.current;
    composerTop.current = null;
    if (!form || previousTop === null || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const distance = previousTop - form.getBoundingClientRect().top;
    if (distance) form.animate(
      [{ transform: `translateY(${distance}px)` }, { transform: "translateY(0)" }],
      { duration: 250, easing: "cubic-bezier(.2,.75,.25,1)" },
    );
  }, [docked]);

  useEffect(() => {
    if (!temporary || !conversationId) return;
    const discardOnClose = (event: PageTransitionEvent) => {
      if (!event.persisted) {
        void fetch(`/api/conversations/${conversationId}`, {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          keepalive: true,
        }).catch(() => {});
      }
    };
    window.addEventListener("pagehide", discardOnClose);
    return () => window.removeEventListener("pagehide", discardOnClose);
  }, [temporary, conversationId]);

  const liveQuota = computeLiveQuota(quota, quotaNow);
  const quotaBlocked = Boolean(liveQuota && !liveQuota.exempt && liveQuota.limited);
  const pendingDocuments = uploading || documents.some(doc => ["queued", "processing", "deleting"].includes(doc.status));
  const activeChatHere = worker.activeChat?.conversation_id === conversationId ? worker.activeChat : null;
  const pendingChat = busy || Boolean(worker.activeChat) ||
    messages.some(message => ["queued", "generating"].includes(message.status));
  const showPendingUserTurn = shouldShowPendingUserTurn(pendingUserTurn, conversationId, messages);

  useEffect(() => {
    const onQuotaChanged = () => { void refreshQuota(); };
    window.addEventListener("learnstep:quota-changed", onQuotaChanged);
    return () => window.removeEventListener("learnstep:quota-changed", onQuotaChanged);
  }, [refreshQuota]);

  useEffect(() => {
    if (!quota || quota.exempt || !quota.burst.reset_at) return;
    const resetAtMs = Date.parse(quota.burst.reset_at);
    if (Number.isNaN(resetAtMs) || resetAtMs <= Date.now()) return;
    const tick = window.setInterval(() => {
      const now = Date.now();
      setQuotaNow(now);
      if (now >= resetAtMs) {
        window.clearInterval(tick);
        void refreshQuota();
      }
    }, 1000);
    return () => window.clearInterval(tick);
  }, [quota, refreshQuota]);

  useEffect(() => {
    if (!conversationId || !aiFeedbackEnabled) {
      setAiFeedbackMap({});
      return;
    }
    let cancelled = false;
    void api<ConversationAiFeedbackItem[]>(
      `support/ai-feedback?conversationId=${encodeURIComponent(conversationId)}`,
    )
      .then((rows) => {
        if (cancelled || !Array.isArray(rows)) return;
        const map: Record<string, ConversationAiFeedbackItem> = {};
        for (const row of rows) {
          map[row.message_id] = row;
        }
        setAiFeedbackMap(map);
      })
      .catch(() => {
        // Ignore non-critical AI feedback fetch failures.
      });
    return () => {
      cancelled = true;
    };
  }, [conversationId, aiFeedbackEnabled]);

  useEffect(() => {
    void refresh();
    const onVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    const timer = setInterval(onVisible, 15000);
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  useEffect(() => {
    if (!pendingDocuments && !pendingChat) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        void refresh({ documents: pendingDocuments, chat: pendingChat });
      }
    }, pendingChat ? 500 : 2000);
    return () => clearInterval(timer);
  }, [refresh, pendingDocuments, pendingChat]);
  const followStream = useCallback(() => {
    const container = chatScroll.current;
    if (container?.clientHeight && preferences.autoScroll && followConversation.current) {
      container.scrollTop = container.scrollHeight;
    }
  }, [preferences.autoScroll]);
  useEffect(() => {
    const container = chatScroll.current;
    if (!container || !container.clientHeight || !preferences.autoScroll || !followConversation.current) return;
    container.scrollTo({ top: container.scrollHeight,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }, [messages.length, showPendingUserTurn, tab, sourcesOpen, view, preferences.autoScroll]);
  useEffect(() => {
    if (sourcesOpen && view === "study") sourceHeading.current?.focus({ preventScroll: true });
    else if (restoreChatFocus.current) {
      document.getElementById("show-sources")?.focus({ preventScroll: true });
      restoreChatFocus.current = false;
    }
  }, [sourcesOpen, view]);
  useEffect(() => {
    const input = questionInput.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 104)}px`;
  }, [question, tab, sourcesOpen, view]);
  useEffect(() => () => {
    if (copyTimer.current) clearTimeout(copyTimer.current);
  }, []);

  const closePreviewImage = useCallback(() => {
    setPreviewImage(null);
    setPreviewFallback(false);
    const opener = previewReturnFocus.current;
    previewReturnFocus.current = null;
    requestAnimationFrame(() => {
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    });
  }, []);

  useEffect(() => {
    if (!previewImage) return;
    previewCloseButton.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closePreviewImage();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [previewImage, closePreviewImage]);

  useEffect(() => {
    if (!conversationMenu) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setConversationMenu(null);
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target?.closest("[data-conversation-menu='true']")
        || target?.closest("[data-conversation-menu-trigger='true']")
      ) {
        return;
      }
      setConversationMenu(null);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [conversationMenu]);

  useEffect(() => {
    if (leftCollapsed) setConversationMenu(null);
  }, [leftCollapsed]);

  useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, []);

  useEffect(() => {
    if (!questionImage?.file || typeof URL.createObjectURL !== "function") {
      setQuestionImagePreview(null);
      return;
    }
    const url = URL.createObjectURL(questionImage.file);
    setQuestionImagePreview(url);
    return () => {
      URL.revokeObjectURL?.(url);
    };
  }, [questionImage]);

  function changeChatSubject(subject: Subject | "") {
    setChatSubject(subject);
    if (subject) {
      const matching = new Set([...documents, ...knowledge].filter(doc => doc.subject === subject).map(doc => doc.id));
      setSelected(previous => previous.filter(id => matching.has(id)));
    }
  }

  function choose(id: string) {
    const document = [...documents, ...knowledge].find(doc => doc.id === id);
    if (!selected.includes(id) && chatSubject && document?.subject !== chatSubject) {
      setNotice("Tài liệu này thuộc môn khác. Hãy đổi môn học trong phần chat để chọn.");
      return;
    }
    setSelected((previous) => {
      if (previous.includes(id)) return previous.filter((item) => item !== id);
      if (previous.length >= 5) {
        setNotice("Mỗi câu hỏi sử dụng tối đa 5 tài liệu.");
        return previous;
      }
      return [...previous, id];
    });
  }
  async function uploadPrivateDocument(file: File, subject: string, key = crypto.randomUUID()) {
    const result = await api<{
      document: StudyDocument;
      upload:
        | { provider: "r2"; url: string; contentType: string }
        | { provider?: "supabase"; path: string; token: string }
        | null;
    }>("documents/upload-intent", "POST", {
      name: file.name,
      size: file.size,
      subject,
      key,
    });
    if (result.upload) {
      let uploadFailed = false;
      if (result.upload.provider === "r2" && "url" in result.upload) {
        try {
          const response = await fetch(result.upload.url, {
            method: "PUT",
            headers: { "Content-Type": result.upload.contentType },
            body: file,
          });
          uploadFailed = !response.ok;
        } catch {
          uploadFailed = true;
        }
      } else if ("path" in result.upload) {
        const contentType = mimeForFilename(file.name) ?? file.type;
        const { error } = await browserClient()
          .storage.from("documents")
          .uploadToSignedUrl(result.upload.path, result.upload.token, file, {
            contentType,
          });
        uploadFailed = Boolean(error);
      }
      // A lost upload response may still have committed the object. The API verifies it.
      try {
        await api(`documents/${result.document.id}/complete`, "POST", {
          key: crypto.randomUUID(),
        });
      } catch (completeError) {
        if (uploadFailed)
          throw new Error(
            "Tải file thất bại. Xóa bản tải dở trong danh sách rồi thử lại.",
          );
        throw completeError;
      }
    }
    return result.document.id;
  }

  async function prepareQuestionImage(image: NonNullable<typeof questionImage>, isCurrent: () => boolean) {
    if (!image.documentId) {
      if (!worker.ocrAvailable) throw new Error("Worker OCR đang tạm dừng. Hãy thử lại khi máy đọc ảnh hoạt động.");
      if (documents.length >= 20) throw new Error("Kho cá nhân đã đủ 20 tệp. Hãy xóa bớt tài liệu trước khi gửi ảnh.");
      image.prepared ??= await prepareChatImageFile(image.file);
      if (!isCurrent()) return;
      image.documentId = await uploadPrivateDocument(image.prepared, chatSubject || "calculus", image.key);
    }
    const id = image.documentId;
    const deadline = Date.now() + 120_000;
    while (isCurrent() && Date.now() < deadline) {
      const doc = await api<StudyDocument>(`documents/${id}`);
      if (doc.status === "ready") return id;
      if (doc.status === "failed" || doc.status === "deleting" || doc.status === "deleted") {
        image.documentId = undefined;
        image.key = crypto.randomUUID();
        throw new Error(doc.error || "Worker không đọc được ảnh. Hãy kiểm tra cấu hình OCR hoặc thử ảnh rõ hơn.");
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 1500));
    }
    if (isCurrent()) throw new Error("Ảnh vẫn đang được xử lý. Hãy bấm Gửi lại để tiếp tục chờ.");
  }

  async function upload(file: File, subject: string) {
    if (
      file.size === 0 ||
      file.size > MAX_FILE_SIZE ||
      !/\.(pdf|docx)$/i.test(file.name)
    ) {
      setNotice("Chọn PDF hoặc DOCX, dung lượng tối đa 20 MB.");
      return;
    }
    setUploading(true);
    setNotice("");
    try {
      await uploadPrivateDocument(file, subject);
      const localOnline = worker.localWorkerOnline ?? worker.online;
      setNotice(
        localOnline
          ? "Đã nhận tài liệu. Bạn có thể theo dõi tiến trình trong thư viện."
          : "Đã tải tài liệu lên. Tài liệu sẽ tự động được xử lý khi hệ thống sẵn sàng.",
      );
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      setUploading(false);
      await refresh();
    }
  }
  async function documentAction(
    id: string,
    action: "retry" | "delete" | "complete",
  ) {
    setNotice("");
    try {
      await api(
        `documents/${id}${action === "delete" ? "" : `/${action}`}`,
        action === "delete" ? "DELETE" : "POST",
        { key: crypto.randomUUID() },
      );
      await refresh();
    } catch (error) {
      setNotice((error as Error).message);
    }
  }
  async function send(event: React.FormEvent) {
    event.preventDefault();
    if (!worker.online || (!question.trim() && !questionImage) || sending.current || worker.activeChat) return;
    if (quotaBlocked && liveQuota) {
      const waitText = formatRemainingTime(liveQuota.retry_after_seconds);
      setNotice(
        liveQuota.blocked_by === "daily"
          ? `Bạn đã dùng hết 100 lượt AI trong hôm nay. Làm mới lúc 00:00 giờ Việt Nam (sau ${waitText}).`
          : liveQuota.blocked_by === "window_5h"
            ? `Bạn đã dùng hết 50 lượt AI trong 5 giờ gần nhất. Vui lòng đợi ${waitText}.`
            : `Bạn đang gửi quá nhanh (tối đa 1 yêu cầu mỗi 5 giây). Vui lòng đợi ${waitText}.`,
      );
      return;
    }

    const epoch = conversationEpoch.current;
    const wasDocked = docked;
    const submittedDraft = question;
    const submittedImage = questionImage;
    const sendImageDirect = Boolean(
      submittedImage && (worker.directDeployAvailable || worker.localWorkerOnline === false),
    );
    if (submittedImage && !sendImageDirect && selected.length >= 5) {
      setNotice("Hãy bỏ chọn một tài liệu để dành chỗ cho ảnh.");
      return;
    }
    let documentIds = selected;
    let directImage: { base64: string; mime: "image/png" | "image/jpeg" | "image/webp"; name: string } | undefined;
    let pendingImageUrl: string | null = null;
    const isCurrent = () => conversationEpoch.current === epoch;
    sending.current = true;
    setBusy(true);
    setNotice("");
    setQuestion("");
    if (submittedImage) setQuestionImage(null);
    try {
      if (submittedImage) {
        if (typeof URL.createObjectURL === "function") {
          pendingImageUrl = URL.createObjectURL(submittedImage.file);
        }
        setReadingImage(true);
        if (sendImageDirect) {
          directImage = await fileToDirectImage(submittedImage.file);
          if (!isCurrent()) return;
        } else {
          const imageId = await prepareQuestionImage(submittedImage, isCurrent);
          if (!isCurrent() || !imageId) return;
          documentIds = [...selected.filter((id) => id !== imageId), imageId];
        }
        setReadingImage(false);
      }
      const text = submittedDraft.trim() || "Đọc đề trong ảnh và hướng dẫn mình cách làm từng bước.";
      const isNewConversation = !currentConversation.current;
      const baseMessageCount = isNewConversation ? 0 : messages.length;
      let id = currentConversation.current;
      if (!id) {
        const conversation = await api<{ id: string }>("conversations", "POST", { key: crypto.randomUUID(), temporary });
        id = conversation.id;
        if (isCurrent()) {
          currentConversation.current = id;
          setConversationId(id);
        }
      }
      const docMap = new Map([...documents, ...knowledge].map((doc) => [doc.id, doc]));
      const pendingDocs = documentIds
        .map((docId) => docMap.get(docId))
        .filter((doc): doc is StudyDocument => Boolean(doc))
        .map((doc) => ({ id: doc.id, name: doc.name, file_type: doc.file_type }));
      if (isCurrent()) {
        if (!wasDocked) composerTop.current = composer.current?.getBoundingClientRect().top ?? null;
        setDocked(true);
        followConversation.current = true;
        setPendingUserTurn({
          conversationId: id,
          baseMessageCount,
          content: text,
          imageUrl: pendingImageUrl,
          imageName: submittedImage?.file.name || "Ảnh đính kèm",
          documents: pendingDocs,
        });
      }
      const fingerprint = JSON.stringify([id, text, documentIds, chatSubject]);
      const key = isCurrent() && requestIdentity.current?.fingerprint === fingerprint
        ? requestIdentity.current.key : crypto.randomUUID();
      if (isCurrent()) requestIdentity.current = { fingerprint, key };
      if (!isCurrent()) {
        if (temporary) await api(`conversations/${id}`, "DELETE");
        return;
      }
      const job = await api<{ id: string; status: string }>(`conversations/${id}/messages`, "POST", {
        question: text,
        documentIds,
        key,
        subject: chatSubject || undefined,
        ...(directImage ? { image: directImage } : {}),
      });
      void refreshQuota();
      if (isCurrent()) {
        ++refreshRequest.current;
        followConversation.current = true;
        if (["queued", "running"].includes(job.status)) {
          setWorker(current => ({ ...current, activeChat: { id: job.id, conversation_id: id, temporary } }));
        }
        requestIdentity.current = null;
      }
      await latestRefresh.current();
    } catch (error) {
      if (error instanceof WorkspaceApiError && error.status === 429) {
        if (error.payload && typeof error.payload === "object" && "quota" in error.payload && error.payload.quota) {
          setQuota(error.payload.quota as AiQuota);
          setQuotaNow(Date.now());
          setQuotaError("");
        } else {
          void refreshQuota();
        }
      }
      if (isCurrent()) {
        setNotice((error as Error).message);
        setQuestion((current) => (current === "" ? submittedDraft : current));
        if (submittedImage) setQuestionImage((current) => current ?? submittedImage);
        if (!wasDocked && messages.length === 0) setDocked(false);
      }
    } finally {
      if (isCurrent()) setPendingUserTurn(null);
      if (pendingImageUrl) URL.revokeObjectURL(pendingImageUrl);
      sending.current = false;
      setReadingImage(false);
      setBusy(false);
    }
  }
  async function stopChat(jobId: string) {
    if (stopping) return;
    setStopping(true);
    setNotice("");
    try {
      ++refreshRequest.current;
      await api(`jobs/${jobId}/stop`, "POST");
      await latestRefresh.current();
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      setStopping(false);
    }
  }

  async function deleteHistory(conversation?: Conversation) {
    if (deleting) return;
    const scope = conversation ? `cuộc trò chuyện “${conversation.title}”` : "toàn bộ lịch sử trợ giảng";
    if (!window.confirm(`Xóa ${scope}? Bạn sẽ không thể khôi phục nội dung đã xóa.`)) return;
    setDeleting(true);
    try {
      ++refreshRequest.current;
      await api(conversation ? `conversations/${conversation.id}` : "conversations", "DELETE");
      const selectedId = currentConversation.current;
      if (selectedId && !temporary && (!conversation || selectedId === conversation.id)) openConversation(null);
      setConversations(items => conversation ? items.filter(item => item.id !== conversation.id) : []);
      if (conversation && renamingConversation?.id === conversation.id) setRenamingConversation(null);
      setConversationMenu(null);
      void latestRefresh.current();
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      setDeleting(false);
    }
  }

  async function updateConversation(
    item: Conversation,
    patch: { title?: string; pinned?: boolean; unread?: boolean },
  ) {
    if (updatingConversationId) return;
    setUpdatingConversationId(item.id);
    setNotice("");
    try {
      const updated = await api<Conversation>(`conversations/${item.id}`, "PATCH", patch);
      setConversations((prev) => sortConversations(prev.map((c) => (c.id === item.id ? updated : c))));
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      setUpdatingConversationId(null);
    }
  }

  function openConversationMenu(item: Conversation, trigger: HTMLButtonElement) {
    if (conversationMenu?.item.id === item.id) {
      setConversationMenu(null);
      return;
    }
    const rect = trigger.getBoundingClientRect();
    const menuWidth = 216;
    const menuHeight = 176;
    const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
    const vh = typeof window !== "undefined" ? window.innerHeight : 720;
    const left = Math.min(Math.max(8, rect.right + 6), Math.max(8, vw - menuWidth - 8));
    const top = Math.min(Math.max(8, rect.top - 4), Math.max(8, vh - menuHeight - 8));
    setConversationMenu({ item, top, left });
  }

  async function openSource(item: Source) {
    const requestId = ++sourceRequest.current;
    setSourceBusy(true);
    setSource(null);
    setRightPanel("sources");
    setTab("sources");
    try {
      const result = await api<SourceDetail>(`sources/${item.id}`);
      if (requestId === sourceRequest.current) setSource(result);
    } catch (error) {
      if (requestId === sourceRequest.current) setNotice((error as Error).message);
    } finally {
      if (requestId === sourceRequest.current) setSourceBusy(false);
    }
  }
  function openConversation(id: string | null, nextTemporary = false) {
    const previousId = currentConversation.current;
    if (temporary && previousId && previousId !== id) {
      void api(`conversations/${previousId}`, "DELETE").then(() => latestRefresh.current()).catch(() => {});
    }
    setHistoryOpen(false);
    setTemporary(nextTemporary);
    setDocked(Boolean(id));
    ++conversationEpoch.current;
    ++refreshRequest.current;
    setView("study");
    if (id && id === currentConversation.current) void refresh();
    ++sourceRequest.current;
    followConversation.current = true;
    currentConversation.current = id;
    setConversationId(id);
    setMessages([]);
    setPendingUserTurn(null);
    setSource(null);
    setSourceBusy(false);
    setRightPanel((current) => (current === "sources" ? "studio" : current));
    setTab("chat");
    setQuestion("");
    setQuestionImage(null);
    setShowScrollToBottom(false);
    setPreviewImage(null);
    setConversationMenu(null);
    requestIdentity.current = null;
    if (id && !nextTemporary && conversations.find((item) => item.id === id)?.unread) {
      setConversations((prev) => prev.map((item) => (item.id === id ? { ...item, unread: false } : item)));
      void api(`conversations/${id}`, "PATCH", { unread: false }).catch(() => {});
    }
  }
  const allSources = messages
    .filter((message) => message.status === "completed")
    .flatMap((message) => message.message_sources);
  const allWebSources = messages.filter(message => message.status === "completed")
    .flatMap(message => (message.web_sources ?? []).map(source => ({ ...source, id: `${message.id}-${source.label}` })));
  const lastUserQuestion = [...messages].reverse().find((message) => message.role === "user")?.content ?? "";
  const activeConversationTitle = (!temporary && conversations.find((item) => item.id === conversationId)?.title) || "";
  const studioDefaultTopic = (
    lastUserQuestion
    || (activeConversationTitle && activeConversationTitle !== "Phiên học mới" ? activeConversationTitle : "")
    || question
  ).trim().slice(0, 500);

  function showLibrary(section: "knowledge" | "course" | "documents") {
    setView("library");
    setLibraryView(section);
    setTab("documents");
    setRightPanel((current) => (current === "sources" ? null : current));
  }
  function openHistoryDrawer() {
    historyReturnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setHistoryOpen(true);
  }
  function closeHistoryDrawer() {
    setConversationMenu(null);
    setHistoryOpen(false);
    historyReturnFocus.current?.focus({ preventScroll: true });
  }
  useEffect(() => {
    if (!historyOpen) return;
    historyClose.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) closeHistoryDrawer();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [historyOpen]);
  useBackLayer(view !== "overview", BACK_LEVEL.view, () => setView("overview"));
  useBackLayer(view === "study" && (tab === "sources" || tab === "studio"), BACK_LEVEL.panel, closeSources);
  useBackLayer(historyOpen, BACK_LEVEL.drawer, closeHistoryDrawer);
  useBackLayer(previewImage !== null, BACK_LEVEL.dialog, closePreviewImage);
  function focusSidebarHistory() {
    if (window.matchMedia(PHONE_LAYOUT).matches) {
      openHistoryDrawer();
      return;
    }
    setLeftCollapsed(false);
    setView("study");
    setTab("chat");
    requestAnimationFrame(() => {
      document.getElementById("sidebar-history-search")?.focus();
    });
  }
  function showPlans() {
    setPlansOpened(true);
    setView("plans");
  }
  function reviewDueCards() {
    showPlans();
    setReviewRequest(value => value + 1);
  }
  useEffect(() => {
    if (view !== "overview") return;
    let active = true;
    fetch("/api/cards/summary", { signal: AbortSignal.timeout(12000) })
      .then(response => response.ok ? response.json() : null)
      .then((data: CardSummary | null) => {
        if (active) setDueCards(data ? data.plans.reduce((sum, item) => sum + item.due, 0) : null);
      })
      .catch(() => { if (active) setDueCards(null); });
    return () => { active = false; };
  }, [view, dueReload]);
  function goToStudy() {
    setView("study");
    setTab("chat");
    setRightPanel((current) => (current === "sources" ? "studio" : current));
  }
  function openGuide(trigger: HTMLButtonElement) {
    guideReturnFocus.current = trigger;
    setGuide("guide");
  }
  function finishWelcome(next: StudyGuideMode | null) {
    const url = new URL(window.location.href);
    url.searchParams.delete("welcome");
    window.history.replaceState(keepBackDepth(), "", url);
    setGuide(next);
  }
  function closeGuide(navigating = false) {
    if (guide === "welcome") finishWelcome(null);
    else setGuide(null);
    const opener = navigating ? null : guideReturnFocus.current;
    guideReturnFocus.current = null;
    requestAnimationFrame(() => {
      (opener?.isConnected ? opener : document.getElementById("study-workspace-heading"))?.focus({ preventScroll: true });
    });
  }
  function navigateFromGuide(topic: GuideTopic) {
    switch (topic) {
      case "study": goToStudy(); break;
      case "library": showLibrary("knowledge"); break;
      case "history": focusSidebarHistory(); break;
      case "plans": showPlans(); break;
      default: setView(topic);
    }
    closeGuide(true);
  }
  function openGroup(id: string) {
    setDirectThreadToOpen(null);
    setGroupToOpen(id);
    setView("groups");
  }
  function openDirectThread(id: string) {
    setGroupToOpen(null);
    setDirectThreadToOpen(id);
    setView("groups");
  }
  async function copyMessage(message: Message) {
    try {
      await navigator.clipboard.writeText(message.content);
      setCopiedMessage(message.id);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopiedMessage(null), 2000);
    } catch {
      setNotice("Trình duyệt chưa cho phép sao chép. Bạn có thể bôi đen nội dung để sao chép.");
    }
  }
  function closeSources() {
    restoreChatFocus.current = true;
    setRightPanel(null);
    setTab("chat");
  }
  async function signOut() {
    const { error } = await browserClient().auth.signOut();
    if (error) {
      setNotice("Không thể đăng xuất. Vui lòng kiểm tra kết nối và thử lại.");
      return;
    }
    window.location.replace("/auth");
  }

  return (
    <main
      ref={shellRef}
      className={styles.shell}
      data-answer-font-size={preferences.answerFontSize}
      data-view={view}
      data-left-collapsed={leftCollapsed}
      data-history-open={historyOpen}
      data-resizing={Boolean(resizingSide)}
      style={{
        "--left-sidebar-width": `${leftWidth}px`,
        "--right-sidebar-width": `${rightWidth}px`,
      } as CSSProperties}
    >
      <aside className={styles.appNavigation} aria-label="Điều hướng ứng dụng">
        <div className={styles.navigationBrand}>
          <Brand workspace onWorkspaceHome={() => setView("overview")} />
          <button
            type="button"
            className={styles.sidebarCollapseButton}
            aria-label="Thu gọn thanh bên trái"
            title="Thu gọn thanh bên trái"
            onClick={() => setLeftCollapsed(true)}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="4" width="18" height="16" rx="3" />
              <path d="M9 4v16" />
            </svg>
          </button>
        </div>
        <nav aria-label="Điều hướng góc học tập">
          <div className={styles.navigationLinks}>
            <button className={styles.newChatButton} onClick={() => openConversation(null)}>
              <PixelNavigationIcon name="new" className={styles.navigationIcon} /><span>Trò chuyện mới</span>
            </button>
            {([["overview", "Tổng quan"], ["study", "Chat với AI"], ["plans", "Kế hoạch"], ["documents", "Kho tài liệu"], ["groups", "Nhóm học"]] as const).map(([key, label]) => (
              <button key={key} aria-current={(view === key || (view === "library" && key === "documents")) ? "page" : undefined}
                data-destination={key}
                onClick={() => {
                  if (key === "overview") setView("overview");
                  else if (key === "study") goToStudy();
                  else if (key === "plans") showPlans();
                  else if (key === "groups") setView("groups");
                  else showLibrary("knowledge");
                }} title={label}><PixelNavigationIcon name={key} className={styles.navigationIcon} /><span>{label}</span></button>
            ))}
          </div>
          {historyOpen && <div className={styles.historyBackdrop} onClick={closeHistoryDrawer} />}
          <section id="conversation-history" className={styles.sidebarRecent} aria-label="Hội thoại gần đây">
            <div className={styles.historyHeader}>
              <strong>Phiên học</strong>
              <button ref={historyClose} type="button" aria-label="Đóng danh sách phiên học" onClick={closeHistoryDrawer}>Đóng</button>
            </div>
            <button type="button" className={styles.historyNew} onClick={() => openConversation(null)}>
              <PixelNavigationIcon name="new" className={styles.navigationIcon} /><span>Trò chuyện mới</span>
            </button>
            <h2>Gần đây</h2>
            <label className="sr-only" htmlFor="sidebar-history-search">Tìm trong tên phiên học</label>
            <div className={styles.sidebarSearch}>
              <PixelNavigationIcon name="search" className={styles.navigationIcon} />
              <input id="sidebar-history-search" type="search" placeholder="Tìm phiên học…" value={historyQuery}
                onChange={(event) => setHistoryQuery(event.target.value)} />
            </div>
            <div className={styles.sidebarSessions} onScroll={() => { if (conversationMenu) setConversationMenu(null); }}>
              {loading ? <p>Đang tải…</p> : sortConversations(
                conversations.filter((item) => item.title.toLocaleLowerCase("vi-VN").includes(historyQuery.trim().toLocaleLowerCase("vi-VN"))),
              ).map((item) => (
                renamingConversation?.id === item.id ? (
                  <form
                    key={item.id}
                    className={styles.recentRenameForm}
                    onSubmit={(event) => {
                      event.preventDefault();
                      const nextTitle = renamingConversation.value.trim();
                      setRenamingConversation(null);
                      if (nextTitle && nextTitle !== item.title) {
                        void updateConversation(item, { title: nextTitle });
                      }
                    }}
                  >
                    <input
                      type="text"
                      className={styles.recentRenameInput}
                      maxLength={120}
                      autoFocus
                      aria-label={`Đổi tên phiên ${item.title}`}
                      value={renamingConversation.value}
                      onChange={(event) => setRenamingConversation({ id: item.id, value: event.target.value })}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") {
                          event.preventDefault();
                          renameCancelled.current = true;
                          setRenamingConversation(null);
                        }
                      }}
                      onBlur={() => {
                        if (renameCancelled.current) {
                          renameCancelled.current = false;
                          return;
                        }
                        const nextTitle = renamingConversation.value.trim();
                        setRenamingConversation(null);
                        if (nextTitle && nextTitle !== item.title) {
                          void updateConversation(item, { title: nextTitle });
                        }
                      }}
                    />
                  </form>
                ) : (
                  <div
                    key={item.id}
                    className={styles.recentRow}
                    data-active={view === "study" && item.id === conversationId ? "true" : undefined}
                    data-unread={item.unread ? "true" : undefined}
                    data-menu-open={conversationMenu?.item.id === item.id ? "true" : undefined}
                  >
                    <button
                      type="button"
                      className={styles.recentConversation}
                      title={item.title}
                      aria-current={view === "study" && item.id === conversationId ? "true" : undefined}
                      onClick={() => openConversation(item.id)}
                    >
                      {item.pinned_at && (
                        <svg className={styles.recentPinIcon} viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M12 17v5" />
                          <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
                        </svg>
                      )}
                      {item.unread && <span className={styles.recentUnreadDot} aria-label="Chưa đọc" />}
                      <span className={styles.recentTitle}>{item.title}</span>
                    </button>
                    <button
                      type="button"
                      className={styles.recentMoreButton}
                      data-conversation-menu-trigger="true"
                      aria-label={`Tùy chọn cho ${item.title}`}
                      aria-haspopup="menu"
                      aria-expanded={conversationMenu?.item.id === item.id}
                      onClick={(event) => openConversationMenu(item, event.currentTarget)}
                    >
                      <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
                        <circle cx="12" cy="5" r="1.7" />
                        <circle cx="12" cy="12" r="1.7" />
                        <circle cx="12" cy="19" r="1.7" />
                      </svg>
                    </button>
                  </div>
                )
              ))}
              {!loading && conversations.length === 0 && <p>Phiên học mới sẽ xuất hiện ở đây.</p>}
            </div>
          </section>
          <button className={styles.navigationSettings} aria-current={view === "settings" ? "page" : undefined}
            onClick={() => setView("settings")} title="Cài đặt">
            <PixelNavigationIcon name="settings" className={styles.navigationIcon} /><span>Cài đặt</span>
          </button>
        </nav>
        {!leftCollapsed && (
          <ResizeHandle
            side="left"
            value={leftWidth}
            min={MIN_LEFT_WIDTH}
            max={MAX_LEFT_WIDTH}
            defaultWidth={DEFAULT_LEFT_WIDTH}
            active={resizingSide === "left"}
            onStartResize={(clientX) => startSidebarResize("left", clientX)}
            onStepWidth={(delta) => setLeftWidth((w) => clampSidebarWidth(w + delta, MIN_LEFT_WIDTH, MAX_LEFT_WIDTH))}
            onResetWidth={setLeftWidth}
          />
        )}
      </aside>
      <div className={styles.mainColumn} data-view={view}>
        <StudyToolbar username={username} avatar={avatar} permissions={permissions}
          online={worker.online}
          localWorkerOnline={worker.localWorkerOnline}
          directDeployAvailable={worker.directDeployAvailable}
          loading={loading} provider={worker.provider}
          quota={liveQuota} quotaError={quotaError}
          streak={streak} streakError={streakError} onSignOut={signOut} onStreakAction={handleStreakAction}
          onOpenConversation={openConversation} onOpenGroup={openGroup} onOpenDirectThread={openDirectThread} onOpenSettings={() => setView("settings")} onOpenGuide={openGuide} onOpenSearch={() => setPaletteOpen(true)}
          onOpenSupport={(tab = "report") => setSupportModal({ open: true, tab, category: "bug", traceId: null })}
          showStreak={view !== "overview"}
          leadingAction={<>
            <button type="button" className={styles.historyTrigger} aria-label="Mở danh sách phiên học"
              aria-expanded={historyOpen} aria-controls="conversation-history" onClick={openHistoryDrawer}>
              <PixelNavigationIcon name="history" className={styles.navigationIcon} />
            </button>
            {leftCollapsed && <button
              type="button"
              className={styles.sidebarExpandButton}
              aria-label="Mở thanh bên trái"
              title="Mở thanh bên trái"
              onClick={() => setLeftCollapsed(false)}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="4" width="18" height="16" rx="3" />
                <path d="M9 4v16" />
              </svg>
            </button>}
          </>}
          shortTitle={view === "plans" ? "Kế hoạch" : view === "groups" ? "Nhóm học" : view === "study" ? "Trợ giảng" : undefined}
          title={view === "plans" ? "Kế hoạch học tập" : view === "groups" ? "Nhóm học tập" : view === "settings" ? "Cài đặt" : view === "overview" ? "Tổng quan" : view === "study" ? "Trợ giảng LearnStep" : "Kho tài liệu"}
          subtitle={view === "plans" ? "Đặt mục tiêu, chọn tài liệu và theo dõi tiến độ của bạn." : view === "groups" ? "Thảo luận cùng người học cùng môn." : view === "settings" ? "Tùy chỉnh góc học tập theo cách của bạn." : view === "overview" ? "" : view === "study" ? "Đặt câu hỏi, đọc lời giải và đối chiếu với nguồn." : "Tài liệu học tập được lưu cho bạn."} />
        <SystemAnnouncementBanner mode="study" />
        {notice && (
          <div className={styles.notice} role="status">
            <span>{notice}</span>
            <button onClick={() => setNotice("")}>Đóng</button>
          </div>
        )}
        {view === "overview" && <StudyOverview username={username} documents={documents} conversations={conversations}
          streak={streak} streakError={streakError} quota={liveQuota} quotaError={quotaError} loading={loading} unavailable={Boolean(dataError)}
          onStreakAction={handleStreakAction}
          onNewConversation={() => openConversation(null)} onLibrary={() => showLibrary("knowledge")}
          onPersonalLibrary={() => showLibrary("documents")} onHistory={focusSidebarHistory}
          onPlans={showPlans} onConversation={openConversation} dueCards={dueCards} onReview={reviewDueCards}
          onAskMistake={(prompt, subject) => {
            openConversation(null);
            setSelected([]);
            setChatSubject(subject);
            setQuestion(prompt);
          }} />}
        {view === "settings" && <StudySettings preferences={preferences} onChange={updatePreferences} storageAvailable={storageAvailable}
          username={username} avatar={avatar} permissions={permissions} onAvatarChange={setAvatar}
          onOpenSupport={(tab = "report") => setSupportModal({ open: true, tab, category: "bug", traceId: null })} />}
        {view === "groups" && (
          communityAvailable ? (
            <StudyGroups
              userId={userId}
              username={username}
              permissions={permissions}
              sections={sections}
              sectionDocuments={sectionDocuments}
              personalDocuments={documents}
              selectedDocuments={selected}
              online={worker.localWorkerOnline ?? worker.online}
              onChooseDocument={choose}
              onSectionsChanged={() => void refresh()}
              initialGroupId={groupToOpen}
              onSelectGroup={setGroupToOpen}
              initialDirectThreadId={directThreadToOpen}
              onSelectDirectThread={setDirectThreadToOpen}
            />
          ) : (
            <FeatureUnavailableNotice flag="feature.study_groups" />
          )
        )}
        {plansOpened && <div className="learning-plans-panel" hidden={view !== "plans"}>
          <BackLayerScope visible={view === "plans"}><LearningPlans documents={Array.from(new Map([
            ...documents,
            ...knowledge,
            ...sectionDocuments.map((doc) => ({
              id: doc.document_id,
              name: doc.name,
              status: doc.status,
              subject: doc.subject,
              scope: "course" as const,
            })),
          ].map(doc => [doc.id, doc])).values())}
            onAsk={(ids, topic, subject, customQuestion) => {
              openConversation(null);
              const availableDocs = [
                ...documents,
                ...knowledge,
                ...sectionDocuments.map((doc) => ({ id: doc.document_id, status: doc.status })),
              ];
              const readyIds = ids.filter((id) =>
                availableDocs.some((doc) => doc.id === id && doc.status === "ready"),
              );
              setSelected(readyIds);
              setChatSubject(readyIds.length ? "" : subject);
              const prompt = customQuestion?.trim()
                ? customQuestion.trim().slice(0, 1900)
                : selfStudyTutorPrompt(topic, subjects[subject], readyIds.length > 0);
              setQuestion(prompt);
            }}
            reviewRequest={reviewRequest}
            onCardsChanged={() => setDueReload(value => value + 1)}
            onQuotaChanged={() => void refreshQuota()}
            onStreakChanged={() => void refresh()}
            onAskLesson={(subject, lessonId, customPrompt) => {
              openConversation(null);
              setSelected([]);
              setChatSubject(subject);
              setQuestion(customPrompt || tutorPrompt(lessonId));
            }} /></BackLayerScope>
        </div>}
        <div
          className={styles.contentGrid}
          hidden={view !== "study" && view !== "library"}
          data-view={view}
          data-panel={tab}
          data-sources-open={sourcesOpen}
          data-studio-open={view === "study" && studioOpen}
          data-right-open={view === "study" && rightPanelOpen}
        >
          <aside id="panel-documents" className={styles.library} aria-label="Thư viện học tập">
            <div className={styles.libraryHeading}>
              <h2>Tất cả tài liệu</h2>
              <span className={styles.counter}>
                {libraryView === "documents"
                  ? `${documents.length} tệp cá nhân`
                  : libraryView === "course"
                    ? `${sectionDocuments.length} tài liệu học phần`
                    : `${knowledge.length} tài liệu chung`}
              </span>
              {view === "library" && <button className={styles.quietButton} onClick={goToStudy}>Vào học{selected.length > 0 ? ` · ${selected.length} tài liệu` : ""}</button>}
            </div>
            <nav className={styles.libraryNav} aria-label="Các khu vực kho tài liệu">
              <button aria-pressed={libraryView === "knowledge"} aria-controls="library-knowledge"
                onClick={() => setLibraryView("knowledge")}>Tài liệu chung</button>
              {sectionsEnabled && (
                <button aria-pressed={libraryView === "course"} aria-controls="library-course"
                  onClick={() => setLibraryView("course")}>Tài liệu học phần</button>
              )}
              <button aria-pressed={libraryView === "documents"} aria-controls="library-documents"
                onClick={() => setLibraryView("documents")}>Tài liệu của tôi</button>
            </nav>
            <section id="library-knowledge" className={styles.librarySection} hidden={libraryView !== "knowledge"} aria-label="Tài liệu chung">
              <DocumentRepository mode="knowledge" documents={knowledge} selected={selected} loading={loading}
                error={knowledgeError} online={worker.localWorkerOnline ?? worker.online} uploading={uploading}
                onChoose={choose} onUpload={upload} onAction={documentAction} onRefresh={refresh}
                onQuotaChanged={() => void refreshQuota()}
                onAskMindMap={(docId, prompt, docSubject) => {
                  openConversation(null);
                  setSelected([docId]);
                  setChatSubject(docId ? "" : docSubject);
                  setQuestion(prompt.slice(0, 1900));
                  requestAnimationFrame(() => questionInput.current?.focus());
                }} />
            </section>
            <section id="library-course" className={styles.librarySection} hidden={libraryView !== "course"} aria-label="Tài liệu học phần">
              {sectionsEnabled ? (
                <CourseSectionMaterials
                  sections={sections}
                  documents={sectionDocuments}
                  personalDocuments={documents}
                  selected={selected}
                  loading={loading}
                  error={sectionError}
                  online={worker.localWorkerOnline ?? worker.online}
                  onChoose={choose}
                  onRefresh={() => refresh()}
                  onQuotaChanged={() => void refreshQuota()}
                  onAskMindMap={(docId, prompt, docSubject) => {
                    openConversation(null);
                    setSelected([docId]);
                    setChatSubject(docId ? "" : docSubject);
                    setQuestion(prompt.slice(0, 1900));
                    requestAnimationFrame(() => questionInput.current?.focus());
                  }}
                />
              ) : (
                <FeatureUnavailableNotice flag="feature.course_sections" />
              )}
            </section>
            <section id="library-documents" className={styles.librarySection} hidden={libraryView !== "documents"} aria-label="Tài liệu">
              <DocumentRepository documents={documents} selected={selected} loading={loading} error={dataError}
                online={worker.localWorkerOnline ?? worker.online} uploading={uploading} onChoose={choose} onUpload={upload}
                onAction={documentAction} onRefresh={refresh}
                onQuotaChanged={() => void refreshQuota()}
                onAskMindMap={(docId, prompt, docSubject) => {
                  openConversation(null);
                  setSelected([docId]);
                  setChatSubject(docId ? "" : docSubject);
                  setQuestion(prompt.slice(0, 1900));
                  requestAnimationFrame(() => questionInput.current?.focus());
                }} />
            </section>
          </aside>
          <section id="panel-chat" data-docked={docked} className={styles.chatPanel} aria-label="Hội thoại học tập">
            <div className={styles.chatHeading}>
              <div className={styles.sessionTitle}>
                <h2>{temporary ? "Chat tạm thời" : conversations.find((item) => item.id === conversationId)?.title || "Phiên học mới"}</h2>
                {temporary && <p>Cuộc trò chuyện này sẽ mất khi bạn tải lại hoặc đóng tab.</p>}
              </div>
              <div className={styles.chatHeadingActions}>
                <button className={styles.quietButton} type="button" aria-label="Phiên học mới"
                  onClick={() => openConversation(null)}>
                  <PixelNavigationIcon name="new" className={styles.chatActionIcon} /> Mới
                </button>
                {!conversationId && <button className={styles.quietButton} type="button" aria-pressed={temporary}
                  onClick={() => openConversation(null, !temporary)}>
                  <PixelNavigationIcon name="temporary" className={styles.chatActionIcon} /> Chat tạm thời
                </button>}
                {studioEnabled && (
                  <button
                    id="toggle-studio"
                    className={styles.quietButton}
                    type="button"
                    aria-controls="panel-studio"
                    aria-expanded={studioOpen}
                    onClick={() => {
                      const compactViewport = typeof window !== "undefined"
                        && typeof window.matchMedia === "function"
                        && window.matchMedia("(max-width: 1100px)").matches;
                      if (studioOpen && (!compactViewport || tab === "studio")) {
                        setRightPanel(null);
                        setTab("chat");
                      } else {
                        setRightPanel("studio");
                        setTab("studio");
                      }
                    }}
                  >
                    <svg className={styles.chatActionIcon} viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="3" y="4" width="18" height="16" rx="3" />
                      <path d="M15 4v16" />
                    </svg>
                    Studio
                  </button>
                )}
                <button id="show-sources" className={styles.quietButton} type="button"
                  aria-controls="panel-sources" aria-expanded={sourcesOpen}
                  onClick={() => {
                    if (sourcesOpen) closeSources();
                    else { setRightPanel("sources"); setTab("sources"); }
                  }}>
                  <PixelNavigationIcon name="sources" className={styles.chatActionIcon} />
                  Nguồn <span className={styles.sourceCount}>{allSources.length + allWebSources.length}</span>
                </button>
              </div>
            </div>
            {worker.activeChat && worker.activeChat.conversation_id !== conversationId && (
              <div className={styles.activeJob} role="status">
                <span>{worker.activeChat.temporary ? "Một câu hỏi đang được xử lý trong chat tạm." : "Một câu hỏi đang được xử lý ở phiên khác."}</span>
                {!worker.activeChat.temporary && <button onClick={() => openConversation(worker.activeChat!.conversation_id)}>Mở phiên đó</button>}
                <button disabled={stopping} onClick={() => void stopChat(worker.activeChat!.id)}>Dừng</button>
              </div>
            )}
            <div className={styles.chatScrollWrap}>
              <div
                className={styles.chatScroll}
                ref={chatScroll}
                data-empty={messages.length === 0 && !showPendingUserTurn}
                key={conversationId ?? "new"}
                aria-live="polite"
                aria-relevant="additions text"
                onScroll={(event) => {
                  const container = event.currentTarget;
                  const distanceFromBottom = container.scrollHeight - container.clientHeight - container.scrollTop;
                  followConversation.current = distanceFromBottom < 72;
                  setShowScrollToBottom(messages.length > 0 && distanceFromBottom > 180);
                }}
              >
                {!docked && (
                  <div className={styles.welcome}>
                    <h2>Bạn muốn học gì hôm nay?</h2>
                  </div>
                )}
                {messages.map((message, index) => {
                  const failedTurn = message.role === "assistant" && ["failed", "interrupted"].includes(message.status);
                  const retrySource = failedTurn
                    ? messages.slice(0, index).reverse().find((item) => item.role === "user")
                    : undefined;
                  return (
                    <article className={styles.message} data-role={message.role} key={message.id}>
                      <div className={styles.messageLabel}>
                        <strong>{message.role === "user" ? "Bạn" : "LearnStep"}</strong>
                        <span>
                          {message.status !== "completed" ? statuses[message.status] : ""}
                        </span>
                      </div>
                      {message.role === "assistant" &&
                        (message.thinking_started_at ||
                          message.thinking_content ||
                          message.status === "generating" ||
                          (message.status === "completed" && (index === messages.length - 1 || readApproach(message.content)))) && (
                          <ThinkingProgress
                            status={message.status}
                            started={Boolean(message.thinking_started_at)}
                            duration={message.thinking_ms}
                            thinking={message.thinking_content}
                            content={message.content}
                            provider={message.generation_provider}
                          />
                        )}
                      {message.role === "assistant" ? (
                        <StreamingAnswer
                          content={message.content}
                          status={message.status}
                          sources={message.status === "completed" ? message.message_sources : undefined}
                          webSources={message.status === "completed" ? message.web_sources : undefined}
                          onOpenSource={(item) => void openSource(item)}
                          onReveal={index === messages.length - 1 ? followStream : ignoreReveal}
                        />
                      ) : (
                        <>
                          {Array.isArray(message.attachments) && message.attachments.length > 0 && (() => {
                            const imageAtts = message.attachments.filter((att): att is Extract<MessageAttachment, { kind: "image" }> => att.kind === "image");
                            const fileAtts = message.attachments.filter((att): att is Extract<MessageAttachment, { kind: "document" }> => att.kind === "document");
                            return (
                              <div className={styles.userAttachments}>
                                {imageAtts.length > 0 && conversationId && (
                                  <div className={styles.userAttachmentImages}>
                                    {imageAtts.map((att, attIdx) => {
                                      const imgUrl = `/api/conversations/${conversationId}/messages/${message.id}/image`;
                                      return (
                                        <button
                                          key={`${message.id}-img-${attIdx}`}
                                          type="button"
                                          className={styles.userAttachmentImageBtn}
                                          aria-label={`Phóng to ${att.name}`}
                                          onClick={(event) => {
                                            previewReturnFocus.current = event.currentTarget;
                                            setPreviewFallback(false);
                                            setPreviewImage({
                                              label: "Ảnh đính kèm",
                                              title: att.name,
                                              url: "",
                                              thumbnail: imgUrl,
                                              kind: "image",
                                            });
                                          }}
                                        >
                                          {/* eslint-disable-next-line @next/next/no-img-element */}
                                          <img src={imgUrl} alt={att.name} loading="lazy" />
                                        </button>
                                      );
                                    })}
                                  </div>
                                )}
                                {fileAtts.length > 0 && (
                                  <div className={styles.userAttachmentFiles} aria-label="Tài liệu đính kèm câu hỏi">
                                    {fileAtts.map((att) =>
                                      isImageFileType(att.file_type) ? (
                                        <button
                                          key={att.id}
                                          type="button"
                                          className={styles.userAttachmentImageBtn}
                                          aria-label={`Phóng to ${att.name}`}
                                          onClick={(event) => {
                                            previewReturnFocus.current = event.currentTarget;
                                            setPreviewFallback(false);
                                            setPreviewImage({
                                              label: "Ảnh đính kèm",
                                              title: att.name,
                                              url: "",
                                              thumbnail: `/api/documents/${att.id}/file`,
                                              kind: "image",
                                            });
                                          }}
                                        >
                                          {/* eslint-disable-next-line @next/next/no-img-element */}
                                          <img src={`/api/documents/${att.id}/file`} alt={att.name} loading="lazy" />
                                        </button>
                                      ) : (
                                        <Link
                                          key={att.id}
                                          className={styles.userAttachmentFile}
                                          href={`/study/documents/${att.id}${conversationId && !temporary ? `?conversation=${conversationId}` : ""}`}
                                          prefetch={false}
                                        >
                                          <span className={styles.userAttachmentBadge}>{att.file_type.toUpperCase()}</span>
                                          <span>{att.name}</span>
                                        </Link>
                                      ),
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })()}
                          <Markdown content={message.content} chatMath />
                        </>
                      )}
                      {!message.content && message.status === "queued" && (
                        <p className={styles.emptyText}>Câu hỏi đã vào hàng đợi…</p>
                      )}
                      {message.status === "completed" &&
                        (() => {
                          const visibleImages = (message.web_sources ?? []).filter(
                            (item) =>
                              item.kind === "image" &&
                              Boolean(item.thumbnail) &&
                              (WIKIMEDIA_IMAGE_URL.test(item.thumbnail ?? "") || DOCUMENT_FIGURE_URL.test(item.thumbnail ?? "")) &&
                              !failedImages[item.thumbnail!],
                          );
                          if (!visibleImages.length) return null;
                          return (
                            <div className={styles.chatImages} aria-label="Ảnh minh họa học tập">
                              {visibleImages.map((item) => {
                                const thumbUrl = item.thumbnail!;
                                const isDocFigure = DOCUMENT_FIGURE_URL.test(thumbUrl);
                                const internalUrl = safeStudyDocumentUrl(item.url);
                                const safeUrl = safeExternalUrl(item.url);
                                const safeLicenseUrl = item.license_url ? safeExternalUrl(item.license_url) : null;
                                return (
                                  <figure key={`${item.label}-${thumbUrl}`}>
                                    <button
                                      type="button"
                                      className={styles.chatImageButton}
                                      aria-label={`Phóng to ảnh minh họa: ${item.title}`}
                                      onClick={(event) => {
                                        previewReturnFocus.current = event.currentTarget;
                                        setPreviewFallback(false);
                                        setPreviewImage(item);
                                      }}
                                    >
                                      {/* eslint-disable-next-line @next/next/no-img-element */}
                                      <img
                                        src={thumbUrl}
                                        alt={item.title}
                                        loading="lazy"
                                        referrerPolicy={isDocFigure ? undefined : "no-referrer"}
                                        onError={() => {
                                          setFailedImages((previous) => (previous[thumbUrl] ? previous : { ...previous, [thumbUrl]: true }));
                                        }}
                                      />
                                    </button>
                                    <figcaption>
                                      {internalUrl ? (
                                        <Link href={internalUrl} prefetch={false}>[{item.label}] {item.title}</Link>
                                      ) : safeUrl ? (
                                        <a href={safeUrl} target="_blank" rel="noopener noreferrer">[{item.label}] {item.title}</a>
                                      ) : (
                                        <span>[{item.label}] {item.title}</span>
                                      )}
                                      {(item.creator || item.license_name) && (
                                        <small>
                                          {item.creator}
                                          {item.creator && item.license_name ? " · " : ""}
                                          {item.license_name &&
                                            (safeLicenseUrl ? (
                                              <a href={safeLicenseUrl} target="_blank" rel="noopener noreferrer">
                                                {item.license_name}
                                              </a>
                                            ) : (
                                              item.license_name
                                            ))}
                                        </small>
                                      )}
                                    </figcaption>
                                  </figure>
                                );
                              })}
                            </div>
                          );
                        })()}
                      {message.status === "completed" &&
                        (() => {
                          const docSources = message.message_sources;
                          const textWebSources = (message.web_sources ?? []).filter((item) => item.kind !== "image");
                          const totalSources = docSources.length + textWebSources.length;
                          if (!totalSources) return null;
                          const previewBadges = Array.from(
                            new Set([
                              ...docSources.map((item) => item.document_name.replace(/\.(pdf|docx)$/i, "")),
                              ...textWebSources.map((item) => resolveWebProvider(item)),
                            ]),
                          );
                          return (
                            <details className={styles.sourcesFooter}>
                              <summary className={styles.sourcesSummary}>
                                <span className={styles.sourcesSummaryTitle}>Nguồn trích dẫn ({totalSources})</span>
                                <span className={styles.sourcesSummaryBadges}>
                                  {previewBadges.slice(0, 3).map((badge) => (
                                    <span key={badge} className={styles.sourceOriginBadge}>{badge}</span>
                                  ))}
                                  {previewBadges.length > 3 && (
                                    <span className={styles.sourceOriginBadge}>+{previewBadges.length - 3}</span>
                                  )}
                                </span>
                                <svg className={styles.sourcesChevron} viewBox="0 0 24 24" aria-hidden="true">
                                  <path d="m9.5 6 6 6-6 6" />
                                </svg>
                              </summary>
                              <div className={styles.citations}>
                                {docSources.map((item) => (
                                  <Link
                                    key={item.id}
                                    data-authority="curriculum"
                                    href={`/study/documents/${item.document_id}?${new URLSearchParams({
                                      chunk: item.chunk_id ?? "00000000-0000-0000-0000-000000000000",
                                      ...(conversationId && !temporary ? { conversation: conversationId } : {}),
                                    })}`}
                                    prefetch={false}
                                  >
                                    <strong>[{item.label}]</strong> {item.document_name} · {location(item)}
                                  </Link>
                                ))}
                                {textWebSources.map((item) => {
                                  const safeUrl = safeExternalUrl(item.url);
                                  const provider = resolveWebProvider(item);
                                  return safeUrl ? (
                                    <a key={item.label} data-authority="web" href={safeUrl} target="_blank" rel="noopener noreferrer">
                                      <strong>[{item.label}]</strong> {item.title} · {provider}
                                    </a>
                                  ) : (
                                    <span key={item.label} data-authority="web">
                                      <strong>[{item.label}]</strong> {item.title} · {provider}
                                    </span>
                                  );
                                })}
                              </div>
                            </details>
                          );
                        })()}
                      {failedTurn && (
                        <div className={styles.failedBanner}>
                          <p className="inline-error">Lần trả lời này chưa hoàn tất. Bạn có thể gửi lại câu hỏi sau khi kiểm tra kết nối AI.</p>
                          {retrySource?.content && (
                            <button
                              type="button"
                              className={styles.retryQuestionBtn}
                              onClick={() => {
                                setQuestion(retrySource.content);
                                requestAnimationFrame(() => {
                                  questionInput.current?.focus();
                                  questionInput.current?.setSelectionRange(retrySource.content.length, retrySource.content.length);
                                });
                              }}
                            >
                              Thử lại câu hỏi
                            </button>
                          )}
                        </div>
                      )}
                      {message.content && (
                        <div className={styles.messageTools}>
                          <button type="button" onClick={() => void copyMessage(message)}>
                            {copiedMessage === message.id ? "Đã sao chép" : "Sao chép"}
                          </button>
                          {message.role === "user" && (
                            <button
                              type="button"
                              onClick={() => {
                                setQuestion(message.content);
                                questionInput.current?.focus();
                              }}
                            >
                              Dùng lại câu hỏi
                            </button>
                          )}
                        </div>
                      )}
                      {aiFeedbackEnabled &&
                        message.role === "assistant" &&
                        message.status === "completed" &&
                        Boolean(message.content) && (
                          <AiMessageFeedbackBar
                            messageId={message.id}
                            value={aiFeedbackMap[message.id] ?? null}
                            onSaved={(item) =>
                              setAiFeedbackMap((prev) => ({
                                ...prev,
                                [item.message_id]: item,
                              }))
                            }
                            onRemoved={(msgId) =>
                              setAiFeedbackMap((prev) => {
                                const next = { ...prev };
                                delete next[msgId];
                                return next;
                              })
                            }
                          />
                        )}
                      {message.role === "assistant" &&
                        message.status === "completed" &&
                        index === messages.length - 1 &&
                        (() => {
                          const mappedHistory = messages.slice(0, index).map((item) => ({
                            id: item.id,
                            role: item.role,
                            content: item.content,
                            sequence: item.sequence,
                            status: item.status,
                            has_image: Boolean(item.attachments?.some((att) => att.kind === "image")),
                          }));
                          let triggerIdx = -1;
                          for (let k = mappedHistory.length - 1; k >= 0; k -= 1) {
                            if (mappedHistory[k].role === "user") {
                              triggerIdx = k;
                              break;
                            }
                          }
                          if (triggerIdx < 0) return null;
                          const activeStage = inferAssistantHelpStage(
                            mappedHistory.slice(0, triggerIdx),
                            mappedHistory[triggerIdx],
                            message.content,
                          );
                          if (!activeStage) return null;
                          const fillPrompt = (draft: string) => {
                            setQuestion(draft);
                            requestAnimationFrame(() => {
                              questionInput.current?.focus();
                              questionInput.current?.setSelectionRange(draft.length, draft.length);
                            });
                          };
                          return (
                            <div className={styles.socraticLadder} role="region" aria-label="Thang gợi ý Socratic">
                              <div className={styles.socraticStages} aria-label={`Đang ở mức ${activeStage}`}>
                                {HELP_STAGE_STEPS.map((step) => (
                                  <span
                                    key={step.level}
                                    className={styles.socraticStage}
                                    data-active={step.level === activeStage || undefined}
                                    title={step.description}
                                  >
                                    {step.level} · {step.label}
                                  </span>
                                ))}
                              </div>
                              <div className={styles.socraticActions}>
                                <button
                                  type="button"
                                  className={styles.socraticChip}
                                  onClick={() => fillPrompt("Tôi thử hướng này: ")}
                                >
                                  Tôi thử hướng này...
                                </button>
                                <button
                                  type="button"
                                  className={styles.socraticChip}
                                  onClick={() => fillPrompt("Gợi ý thêm 1 bước nữa cho phần đang làm nhé.")}
                                >
                                  Gợi ý thêm 1 bước
                                </button>
                                <button
                                  type="button"
                                  className={styles.socraticChip}
                                  onClick={() => fillPrompt("Cho mình 1 ví dụ tương tự đổi số để tự áp dụng lại cho bài gốc.")}
                                >
                                  Ví dụ tương tự đổi số
                                </button>
                              </div>
                            </div>
                          );
                        })()}
                    </article>
                  );
                })}
                {showPendingUserTurn && pendingUserTurn && (
                  <>
                    <article className={styles.message} data-role="user">
                      <div className={styles.messageLabel}>
                        <strong>Bạn</strong>
                      </div>
                      {(pendingUserTurn.imageUrl || pendingUserTurn.documents.length > 0) && (
                        <div className={styles.userAttachments}>
                          {pendingUserTurn.imageUrl && (
                            <div className={styles.userAttachmentImages}>
                              <div className={styles.userAttachmentImageBtn}>
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img src={pendingUserTurn.imageUrl} alt={pendingUserTurn.imageName} />
                              </div>
                            </div>
                          )}
                          {pendingUserTurn.documents.length > 0 && (
                            <div className={styles.userAttachmentFiles} aria-label="Tài liệu đính kèm câu hỏi">
                              {pendingUserTurn.documents.map((doc) => (
                                <span key={doc.id} className={styles.userAttachmentFile}>
                                  <span className={styles.userAttachmentBadge}>{doc.file_type.toUpperCase()}</span>
                                  <span>{doc.name}</span>
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                      <Markdown content={pendingUserTurn.content} chatMath />
                    </article>
                    <article className={styles.message} data-role="assistant">
                      <div className={styles.messageLabel}>
                        <strong>LearnStep</strong>
                      </div>
                      <ThinkingProgress status="generating" started duration={null} thinking={null} content="" />
                    </article>
                  </>
                )}
              </div>
              {showScrollToBottom && (
                <button
                  type="button"
                  className={styles.scrollBottomButton}
                  aria-label="Cuộn xuống tin nhắn mới nhất"
                  onClick={() => {
                    followConversation.current = true;
                    setShowScrollToBottom(false);
                    chatScroll.current?.scrollTo({
                      top: chatScroll.current.scrollHeight,
                      behavior: "smooth",
                    });
                  }}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 5v14" />
                    <path d="m19 12-7 7-7-7" />
                  </svg>
                  Cuộn xuống mới nhất
                </button>
              )}
            </div>
            <form ref={composer} className={styles.composer} data-typing-area onSubmit={send}>
              <label className="sr-only" htmlFor="question">Câu hỏi của bạn</label>
              <ChatMascot docked={docked} sending={busy} />
              <ChatPromptBox inactive={activeChatHere ? stopping
                : !worker.online || busy || Boolean(worker.activeChat) || quotaBlocked || (!question.trim() && !questionImage)}
                label={activeChatHere ? (stopping ? "Đang dừng…" : "Dừng")
                  : readingImage ? "Đang đọc ảnh…" : busy ? "Đang gửi…" : "Gửi"}
                onStop={activeChatHere ? () => void stopChat(activeChatHere.id) : undefined}
                tools={<>
                  <ChatDocumentMenu selected={selected.length} canUpload={!uploading && documents.length < 20}
                    onChoose={() => showLibrary("knowledge")} onUpload={file => upload(file, chatSubject || "calculus")} />
                <SelectField label="Môn học" value={chatSubject} compact disabled={busy}
                  options={[{ value: "", label: "Tất cả môn học" }, ...Object.entries(subjects).map(([value, label]) => ({ value, label }))]}
                  onChange={value => changeChatSubject(value as Subject | "")} />
                </>}>
                <textarea id="question" ref={questionInput} value={question} onChange={(event) => setQuestion(event.target.value)}
                  placeholder={selected.length ? "Đặt câu hỏi từ tài liệu đã chọn…" : "Đặt câu hỏi, dán ảnh đề bài hoặc yêu cầu vẽ đồ thị…"}
                  maxLength={2000} rows={1} aria-describedby="composer-hint" onPaste={(event) => {
                    const field = event.currentTarget;
                    const math = pastedChatMath(event.clipboardData.getData("text/latex"), event.clipboardData.getData("text/plain"));
                    if (math !== null) {
                      event.preventDefault();
                      const { selectionStart, selectionEnd, maxLength, value } = field;
                      if (value.length - (selectionEnd - selectionStart) + math.length > maxLength) {
                        setNotice("Công thức và câu hỏi vượt quá 2.000 ký tự. Hãy rút ngắn rồi dán lại.");
                        return;
                      }
                      field.setRangeText(math, selectionStart, selectionEnd, "end");
                      setQuestion(field.value);
                      return;
                    }
                    const file = Array.from(event.clipboardData.files).find((item) => item.type.startsWith("image/"));
                    if (!file) return;
                    event.preventDefault();
                    if (sending.current) return;
                    if (!ocrEnabled) {
                      setNotice(FEATURE_FLAG_META["ops.question_image_ocr"].disabledMessage);
                      return;
                    }
                    if (temporary && !worker.directDeployAvailable) {
                      setNotice("Không thể đính kèm ảnh trong chế độ chat tạm thời lúc này.");
                      return;
                    }
                    try {
                      validateChatImage(file);
                      setQuestionImage({ file, key: crypto.randomUUID() });
                      setNotice("");
                    } catch (error) {
                      setNotice((error as Error).message);
                    }
                  }} onKeyDown={(event) => {
                    if (shouldSendQuestion({ key: event.key, shiftKey: event.shiftKey, ctrlKey: event.ctrlKey,
                      metaKey: event.metaKey, isComposing: event.nativeEvent.isComposing }, preferences.sendWithEnter)) {
                      event.preventDefault();
                      event.currentTarget.form?.requestSubmit();
                    }
                  }} />
                {questionImage && (
                  <div className={styles.questionAttachment}>
                    {questionImagePreview && (
                      <button
                        type="button"
                        className={styles.questionThumbBtn}
                        aria-label="Phóng to ảnh đề bài đính kèm"
                        onClick={(event) => {
                          previewReturnFocus.current = event.currentTarget;
                          setPreviewFallback(false);
                          setPreviewImage({
                            label: "Ảnh đính kèm",
                            title: questionImage.file.name || "Ảnh đề bài",
                            url: "",
                            thumbnail: questionImagePreview,
                            kind: "image",
                          });
                        }}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          className={styles.questionThumb}
                          src={questionImagePreview}
                          alt={questionImage.file.name || "Ảnh đề bài"}
                        />
                      </button>
                    )}
                    <div className={styles.questionAttachmentMeta}>
                      <strong>{questionImage.file.name || "Ảnh từ clipboard"}</strong>
                      <small>{Math.max(1, Math.round(questionImage.file.size / 1024))} KB</small>
                    </div>
                    <button
                      type="button"
                      className={styles.removeAttachmentBtn}
                      disabled={busy}
                      onClick={() => setQuestionImage(null)}
                    >
                      Bỏ ảnh
                    </button>
                  </div>
                )}
              </ChatPromptBox>
              <div className={styles.composerFooter} id="composer-hint">
                <span>{loading ? "Đang kết nối…" : !worker.online
                  ? "AI tạm dừng · Bạn có thể xem lại hội thoại."
                  : worker.activeChat ? "Đang có câu hỏi chờ xử lý."
                    : quotaBlocked && liveQuota
                      ? `Đang tạm giới hạn · thử lại sau ${formatRemainingTime(liveQuota.retry_after_seconds)}.`
                      : selected.length ? "Ưu tiên tài liệu đã chọn và tự động mở rộng khi cần."
                        : chatSubject ? `Tự động kết hợp học liệu môn ${subjects[chatSubject]} với nguồn mở và hình minh họa.`
                          : "Tự động kết hợp học liệu chung với nguồn mở và hình minh họa."}</span>
                <span>{question.length}/2000</span>
              </div>
              <AiQuotaBar variant="inline" quota={liveQuota} loading={loading} error={quotaError} nowMs={quotaNow} />
            </form>
            {!docked && <div className={styles.examples} aria-label="Gợi ý câu hỏi">
              {[
                ["Giải thích một khái niệm", "Giải thích giúp mình khái niệm "],
                ["Giúp mình ôn công thức", "Giúp mình ôn các công thức về "],
                ["Hướng dẫn mình giải bài tập", "Hướng dẫn từng bước để mình tự giải bài tập sau: "],
              ].map(([label, text]) => (
                <button type="button" key={label} onClick={() => {
                  setQuestion(text);
                  requestAnimationFrame(() => {
                    questionInput.current?.focus();
                    questionInput.current?.setSelectionRange(text.length, text.length);
                  });
                }}>{label}</button>
              ))}
            </div>}
          </section>
          <aside
            id="panel-studio"
            className={styles.studioPanel}
            hidden={view !== "study" || !studioOpen}
            aria-label="Studio học tập"
          >
            {view === "study" && studioOpen && (
              <>
                <ResizeHandle
                  side="right"
                  value={rightWidth}
                  min={MIN_RIGHT_WIDTH}
                  max={MAX_RIGHT_WIDTH}
                  defaultWidth={DEFAULT_RIGHT_WIDTH}
                  active={resizingSide === "right"}
                  onStartResize={(clientX) => startSidebarResize("right", clientX)}
                  onStepWidth={(delta) => setRightWidth((w) => clampSidebarWidth(w + delta, MIN_RIGHT_WIDTH, MAX_RIGHT_WIDTH))}
                  onResetWidth={setRightWidth}
                />
                {studioEnabled ? (
                  <StudyStudio
                    conversationId={conversationId}
                    temporary={temporary}
                    selectedDocuments={selected}
                    chatSubject={chatSubject}
                    defaultTopic={studioDefaultTopic}
                    workerOnline={worker.online}
                    localWorkerOnline={worker.localWorkerOnline ?? worker.online}
                    quotaBlocked={quotaBlocked}
                    onQuotaChanged={() => void refreshQuota()}
                    onAskNode={(prompt, nodeSubject) => {
                      setView("study");
                      setTab("chat");
                      setSelected([]);
                      setChatSubject(nodeSubject);
                      setQuestion(prompt.slice(0, 1900));
                      requestAnimationFrame(() => questionInput.current?.focus());
                    }}
                    onCollapse={() => {
                      setRightPanel(null);
                      setTab("chat");
                    }}
                  />
                ) : (
                  <FeatureUnavailableNotice flag="feature.study_studio" />
                )}
              </>
            )}
          </aside>
          <aside id="panel-sources" className={styles.sourcePanel} aria-label="Nguồn tham khảo"
            onKeyDown={(event) => { if (event.key === "Escape") closeSources(); }}>
            {view === "study" && sourcesOpen && (
              <ResizeHandle
                side="right"
                value={rightWidth}
                min={MIN_RIGHT_WIDTH}
                max={MAX_RIGHT_WIDTH}
                defaultWidth={DEFAULT_RIGHT_WIDTH}
                active={resizingSide === "right"}
                onStartResize={(clientX) => startSidebarResize("right", clientX)}
                onStepWidth={(delta) => setRightWidth((w) => clampSidebarWidth(w + delta, MIN_RIGHT_WIDTH, MAX_RIGHT_WIDTH))}
                onResetWidth={setRightWidth}
              />
            )}
            <div className={styles.sourceHeading}>
              <h2 ref={sourceHeading} tabIndex={-1}>Nguồn tham khảo</h2>
              <button
                type="button"
                className={styles.sidebarCollapseButton}
                aria-label="Thu gọn nguồn tham khảo"
                title="Thu gọn nguồn tham khảo"
                onClick={closeSources}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="4" width="18" height="16" rx="3" />
                  <path d="M15 4v16" />
                </svg>
              </button>
            </div>
            <div className={styles.sourceScroll}>
              {sourceBusy ? <p className={styles.emptyText} role="status">Đang mở nguồn…</p>
                : source ? <article className={styles.sourceDetail} key={source.id}>
                  <span className="pill">[{source.label}]</span>
                  <h3>{source.document_name}</h3><p className={styles.sourceLocation}>{location(source)}</p>
                  {source.available ? <>
                    {permissions.isAdmin && source.content && <p className={styles.sourceExcerpt}>{source.content}</p>}
                    {source.url && <a className={styles.pdfLink} href={source.url} target="_blank" rel="noopener noreferrer">
                      {isImageFileType(source.document_name.split(".").pop()) ? "Mở ảnh gốc" : /\.docx$/i.test(source.document_name) ? "Tải DOCX" : "Mở trang PDF gốc"}
                    </a>}
                  </> : <p className={styles.emptyText}>Tài liệu đã bị xóa hoặc nguồn không còn khả dụng.</p>}
                </article>
                  : <div className={styles.emptyLibrary}><h3>Đối chiếu lời giải</h3><p>Chọn trích dẫn bên dưới câu trả lời để mở tài liệu gốc.</p></div>}
              {(allSources.length > 0 || allWebSources.length > 0) && <div className={styles.sourceList}>
                <h3>Trong phiên học này</h3>
                {allSources.map((item) => <button key={item.id} aria-pressed={source?.id === item.id} onClick={() => void openSource(item)}>
                  <span>[{item.label}]</span><strong>{item.document_name}</strong><small>{location(item)}</small>
                </button>)}
                {allWebSources.map(item => { const safeUrl = safeExternalUrl(item.url); const provider = resolveWebProvider(item); return safeUrl ? <a className={styles.pdfLink} key={item.id} href={safeUrl}
                  target="_blank" rel="noopener noreferrer">[{item.label}] {item.title} · {provider}</a> : null; })}
              </div>}
            </div>
          </aside>
        </div>
      </div>
      {guide && <StudyGuideDialog mode={guide} onClose={() => closeGuide()}
        onOpenFullGuide={() => finishWelcome("guide")} onNavigate={navigateFromGuide}
        onOpenSupport={() => setSupportModal({ open: true, tab: "report", category: "bug", traceId: null })} />}
      <SupportDialog
        open={supportModal.open}
        initialTab={supportModal.tab}
        initialCategory={supportModal.category}
        initialTraceId={supportModal.traceId}
        activeView={view}
        supportCenterEnabled={supportCenterEnabled}
        onClose={() => setSupportModal((prev) => ({ ...prev, open: false }))}
      />
      {paletteOpen && (
        <CommandPalette
          open={paletteOpen}
          onClose={() => setPaletteOpen(false)}
          items={([
            {
              id: "act-new-chat",
              group: "Thao tác nhanh",
              label: "Phiên chat mới",
              subtitle: "Bắt đầu cuộc trò chuyện mới với trợ giảng",
              badge: "Chat",
              onSelect: () => openConversation(null),
            },
            {
              id: "act-plans",
              group: "Thao tác nhanh",
              label: "Kế hoạch học tập",
              subtitle: "Lộ trình, thẻ ghi nhớ FSRS, Pomodoro, Feynman",
              badge: "Mục",
              onSelect: showPlans,
            },
            {
              id: "act-library",
              group: "Thao tác nhanh",
              label: "Kho tài liệu chung",
              subtitle: "Giáo trình và tài liệu tham khảo",
              badge: "Mục",
              onSelect: () => showLibrary("knowledge"),
            },
            {
              id: "act-personal-docs",
              group: "Thao tác nhanh",
              label: "Tài liệu cá nhân",
              subtitle: "Tài liệu bạn đã tải lên",
              badge: "Mục",
              onSelect: () => showLibrary("documents"),
            },
            ...(communityAvailable
              ? [
                  {
                    id: "act-groups",
                    group: "Thao tác nhanh",
                    label: "Nhóm học & lớp học phần",
                    subtitle: "Thảo luận nhóm và nhắn tin riêng",
                    badge: "Mục",
                    onSelect: () => setView("groups"),
                  },
                ]
              : []),
            {
              id: "act-settings",
              group: "Thao tác nhanh",
              label: "Cài đặt",
              subtitle: "Tùy chỉnh giao diện và tài khoản",
              badge: "Mục",
              onSelect: () => setView("settings"),
            },
            {
              id: "act-support-bug",
              group: "Hỗ trợ & Trạng thái",
              label: "Báo lỗi kỹ thuật / Góp ý",
              subtitle: "Gửi phản hồi kèm mã truy vết tự động (trace_id)",
              badge: "Hỗ trợ",
              onSelect: () =>
                setSupportModal({ open: true, tab: "report", category: "bug", traceId: null }),
            },
            {
              id: "act-support-faq",
              group: "Hỗ trợ & Trạng thái",
              label: "Câu hỏi thường gặp (FAQ nhanh)",
              subtitle: "Tìm hướng dẫn về tài liệu, Socratic, FSRS và hạn mức",
              badge: "FAQ",
              onSelect: () =>
                setSupportModal({ open: true, tab: "faq", category: "bug", traceId: null }),
            },
            {
              id: "act-system-status",
              group: "Hỗ trợ & Trạng thái",
              label: "Mở trang Trạng thái hệ thống",
              subtitle: "Kiểm tra tình trạng Trợ giảng AI, OCR, Lưu trữ và bảo trì",
              badge: "Trạng thái",
              onSelect: () => {
                window.location.assign("/status");
              },
            },
            ...conversations.map((conv) => ({
              id: `conv-${conv.id}`,
              group: "Hội thoại gần đây",
              label: conv.title,
              subtitle: conv.pinned_at ? "Đã ghim" : "Hội thoại",
              badge: "Chat",
              onSelect: () => openConversation(conv.id),
            })),
            ...Array.from(
              new Map([...documents, ...knowledge].map((doc) => [doc.id, doc])).values(),
            ).map((doc) => ({
              id: `doc-${doc.id}`,
              group: "Tài liệu",
              label: doc.name,
              subtitle: doc.subject && doc.subject in subjects ? subjects[doc.subject as Subject] : "Tài liệu",
              badge: doc.file_type.toUpperCase(),
              onSelect: () => {
                choose(doc.id);
                setView("study");
                setTab("chat");
              },
            })),
            ...(sectionsEnabled
              ? sections.slice(0, 8).map((sec) => ({
                  id: `sec-${sec.id}`,
                  group: "Lớp học phần",
                  label: `${sec.code} · ${sec.title}`,
                  subtitle: sec.semester || "Lớp học phần",
                  badge: "Lớp",
                  onSelect: () => {
                    setView("groups");
                    if (sec.group_id) setGroupToOpen(sec.group_id);
                  },
                }))
              : []),
            ...(Object.keys(course) as Subject[]).flatMap((subj) =>
              course[subj].flatMap((chapter) =>
                chapter.lessons.map((lesson) => ({
                  id: `lesson-${lesson.id}`,
                  group: "Bài học lộ trình",
                  label: `${chapter.number}. ${lesson.title}`,
                  subtitle: `${subjects[subj]} · ${chapter.title}`,
                  badge: "Bài",
                  onSelect: () => {
                    openConversation(null);
                    setSelected([]);
                    setChatSubject(subj);
                    setQuestion(tutorPrompt(lesson.id));
                  },
                })),
              ),
            ),
          ] satisfies CommandPaletteItem[])}
        />
      )}
      {previewImage && (() => {
        const internalUrl = safeStudyDocumentUrl(previewImage.url);
        const safeUrl = safeExternalUrl(previewImage.url);
        const safeLicenseUrl = previewImage.license_url ? safeExternalUrl(previewImage.license_url) : null;
        const isLocalBlob = Boolean(previewImage.thumbnail?.startsWith("blob:"));
        const isDocFigure = Boolean(previewImage.thumbnail && DOCUMENT_FIGURE_URL.test(previewImage.thumbnail));
        return (
          <div
            className={styles.lightboxBackdrop}
            role="dialog"
            aria-modal="true"
            aria-labelledby="chat-image-preview-title"
            onClick={(event) => {
              if (event.target === event.currentTarget) closePreviewImage();
            }}
          >
            <div className={styles.lightboxDialog}>
              <header className={styles.lightboxHeader}>
                <h2 id="chat-image-preview-title">[{previewImage.label}] {previewImage.title}</h2>
                <button
                  ref={previewCloseButton}
                  type="button"
                  className={styles.quietButton}
                  onClick={closePreviewImage}
                >
                  Đóng
                </button>
              </header>
              <div className={styles.lightboxStage}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={previewFallback || !previewImage.thumbnail ? previewImage.thumbnail : highResWikimediaUrl(previewImage.thumbnail)}
                  alt={previewImage.title}
                  referrerPolicy={isDocFigure || isLocalBlob ? undefined : "no-referrer"}
                  onError={() => {
                    if (previewImage.thumbnail && !isLocalBlob) {
                      const hdUrl = highResWikimediaUrl(previewImage.thumbnail);
                      if (!previewFallback && hdUrl !== previewImage.thumbnail) {
                        setPreviewFallback(true);
                        return;
                      }
                      const failedUrl = previewImage.thumbnail;
                      setFailedImages((previous) => (previous[failedUrl] ? previous : { ...previous, [failedUrl]: true }));
                    }
                    closePreviewImage();
                  }}
                />
              </div>
              <footer className={styles.lightboxMeta}>
                <div className={styles.lightboxCredit}>
                  {previewImage.creator && <span>{previewImage.creator}</span>}
                  {previewImage.creator && previewImage.license_name && <span aria-hidden="true">·</span>}
                  {previewImage.license_name && (safeLicenseUrl ? (
                    <a href={safeLicenseUrl} target="_blank" rel="noopener noreferrer">{previewImage.license_name}</a>
                  ) : (
                    <span>{previewImage.license_name}</span>
                  ))}
                </div>
                {internalUrl ? (
                  <Link className={styles.pdfLink} href={internalUrl} prefetch={false} onClick={closePreviewImage}>
                    Mở trang giáo trình
                  </Link>
                ) : safeUrl ? (
                  <a className={styles.pdfLink} href={safeUrl} target="_blank" rel="noopener noreferrer">
                    Mở nguồn gốc
                  </a>
                ) : null}
              </footer>
            </div>
          </div>
        );
      })()}
      {conversationMenu && (
        <div
          className={styles.recentMenu}
          data-conversation-menu="true"
          role="menu"
          aria-label={`Thao tác cho ${conversationMenu.item.title}`}
          style={{ top: conversationMenu.top, left: conversationMenu.left }}
        >
          <button
            type="button"
            role="menuitem"
            className={styles.recentMenuItem}
            disabled={updatingConversationId === conversationMenu.item.id}
            onClick={() => {
              const target = conversationMenu.item;
              setConversationMenu(null);
              void updateConversation(target, { pinned: !target.pinned_at });
            }}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 17v5" />
              <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
            </svg>
            <span>{conversationMenu.item.pinned_at ? "Bỏ ghim" : "Ghim"}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className={styles.recentMenuItem}
            disabled={updatingConversationId === conversationMenu.item.id}
            onClick={() => {
              const target = conversationMenu.item;
              renameCancelled.current = false;
              setConversationMenu(null);
              setRenamingConversation({ id: target.id, value: target.title });
            }}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 20h9" />
              <path d="M16.376 3.622a1 1 0 0 1 3.002 3.002L7.368 18.635a2 2 0 0 1-.855.506l-2.872.838a.5.5 0 0 1-.62-.62l.838-2.872a2 2 0 0 1 .506-.854z" />
            </svg>
            <span>Đổi tên</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className={styles.recentMenuItem}
            disabled={updatingConversationId === conversationMenu.item.id}
            onClick={() => {
              const target = conversationMenu.item;
              setConversationMenu(null);
              void updateConversation(target, { unread: !target.unread });
            }}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h7" />
              <circle cx="19" cy="5" r="2.5" fill="currentColor" stroke="none" />
            </svg>
            <span>{conversationMenu.item.unread ? "Đánh dấu là đã đọc" : "Đánh dấu là chưa đọc"}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className={styles.recentMenuItemDanger}
            disabled={deleting}
            onClick={() => {
              const target = conversationMenu.item;
              setConversationMenu(null);
              void deleteHistory(target);
            }}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 6h18" />
              <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
              <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
              <line x1="10" x2="10" y1="11" y2="17" />
              <line x1="14" x2="14" y1="11" y2="17" />
            </svg>
            <span>Xoá</span>
          </button>
        </div>
      )}
    </main>
  );
}
