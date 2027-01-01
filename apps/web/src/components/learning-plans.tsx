"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  completedLessons,
  contentFromTemplate,
  emptyPlanContent,
  findChapterByTopic,
  hasUnsavedDocuments,
  isValidChapterTopic,
  lessons,
  localDate,
  MAX_NOTE_LENGTH,
  MAX_PLAN_JSON_BYTES,
  MAX_PLAN_NOTES,
  MAX_SUMMARY_LENGTH,
  paceOptions,
  parseNoteSource,
  planProgress,
  planTemplates,
  recordAttempt,
  reviewStatus,
  selfStudySteps,
  sortByReview,
  sortSourcesForSubject,
  subjectChapterTopics,
  type LearningPlan,
  type PlanInput,
  type PlanTemplate,
  type SelfStudyTab,
} from "@/core/learning-plan";
import {
  extractNotesPrompt,
  noteToCardPrompt,
  parseCards,
  parseGeneratedNotes,
  parseNoteSummary,
  parsePolishedNote,
  polishNotePrompt,
  summarizeNotesPrompt,
} from "@/core/self-study-ai";
import {
  buildPrintableCheatSheetHtml,
  exportPlanToMarkdown,
  openPrintableWindow,
  safeExportSlug,
  triggerTextDownload,
} from "@/core/study-export";
import { subjects, type Subject } from "@/core/validation";
import type { CardSummary, StudyCard } from "@/core/study-cards";
import "@fontsource-variable/inter";
import { CardReview } from "./card-review";
import { CoursePath } from "./course-path";
import { DocumentMindMapModal } from "./document-mindmap-modal";
import { FeynmanModal } from "./feynman-modal";
import { Markdown } from "./markdown";
import { PlanCards } from "./plan-cards";
import { PlanPractice } from "./plan-practice";
import { PomodoroTimer } from "./pomodoro-timer";
import { StudyModal } from "./study-modal";
import { GenerationCancelled, generateWithTutor, stopGeneration } from "./tutor-generation";
import { useBackLayer } from "./back-layer";
import { BACK_LEVEL } from "@/core/back-stack";
import styles from "./learning-plans.module.css";

type Content = PlanInput["content"];
type OverviewModalKind = null | "goal" | "docs" | "assessment";
type AiNoteDraft = { id: string; text: string; selected: boolean };

export type PlanDocument = {
  id: string;
  name: string;
  status: string;
  subject?: string;
  scope?: "personal" | "knowledge" | "course";
};

const wizardSteps = ["Chủ đề", "Mục tiêu", "Tài liệu"] as const;
const selfTabs: { id: SelfStudyTab; label: string }[] = [
  { id: "overview", label: "Tổng quan" },
  { id: "cards", label: "Thẻ ghi nhớ" },
  { id: "practice", label: "Luyện tập" },
  { id: "notes", label: "Ghi chú" },
];

const buildNoteTutorPrompt = (noteText: string, topic: string, subjectName: string, hasDocs: boolean) => {
  const cleanNote = noteText.trim().replace(/\s+/g, " ").slice(0, 1200);
  const cleanTopic = topic.trim() || subjectName;
  const sourceNote = hasDocs ? "kết hợp tài liệu đã chọn" : `môn ${subjectName}`;
  return `Dựa trên ghi chú về "${cleanTopic}" (${sourceNote}), hãy giải thích rõ hơn các điểm dễ nhầm và đặt 1 câu hỏi gợi mở để tôi tự kiểm tra (không đưa đáp án cuối ngay):\n\n"${cleanNote}"`;
};

export function LearningPlans({
  documents,
  onAsk,
  onAskLesson,
  reviewRequest = 0,
  onCardsChanged,
  onQuotaChanged,
  onStreakChanged,
  initialMode = "guided",
}: {
  documents: PlanDocument[];
  onAsk: (ids: string[], topic: string, subject: Subject, customQuestion?: string) => void;
  onAskLesson: (subject: Subject, lessonId: string, customPrompt?: string) => void;
  /** Incremented by the workspace to open self study and review every due card. */
  reviewRequest?: number;
  onCardsChanged?: () => void;
  onQuotaChanged?: () => void;
  onStreakChanged?: () => void;
  initialMode?: PlanInput["mode"];
}) {
  const [summary, setSummary] = useState<CardSummary | null>(null);
  const [summaryReload, setSummaryReload] = useState(0);
  const [cardReload, setCardReload] = useState(0);
  const [reviewing, setReviewing] = useState<{ cards: StudyCard[]; title: string } | null>(null);
  const [plans, setPlans] = useState<LearningPlan[]>([]);
  const [legacy, setLegacy] = useState(false);
  const [mode, setMode] = useState<PlanInput["mode"]>(initialMode);
  const [draft, setDraft] = useState<PlanInput | null>(null);
  const [step, setStep] = useState<number | null>(null);
  const [activeTab, setActiveTab] = useState<SelfStudyTab>("overview");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [reload, setReload] = useState(0);
  const [planQuery, setPlanQuery] = useState("");
  const [sourceQuery, setSourceQuery] = useState("");
  const [sameSubjectOnly, setSameSubjectOnly] = useState(false);
  const [lessonIndex, setLessonIndex] = useState(0);

  // Overview modal states (edit in local draft so Cancel never mutates saved plan state).
  const [overviewModal, setOverviewModal] = useState<OverviewModalKind>(null);
  const [overviewError, setOverviewError] = useState("");
  const [goalDraft, setGoalDraft] = useState<{
    subject: Content["subject"];
    topic: string;
    goal: string;
    schedule: string;
    review: string;
  } | null>(null);
  const [docsDraft, setDocsDraft] = useState<string[]>([]);
  const [assessmentDraft, setAssessmentDraft] = useState("");

  // Note add/edit modal + AI polish states.
  const [noteModal, setNoteModal] = useState<{ index: number | null } | null>(null);
  const [noteText, setNoteText] = useState("");
  const [noteDocId, setNoteDocId] = useState("");
  const [noteSource, setNoteSource] = useState("");
  const [notePreview, setNotePreview] = useState(false);
  const [noteError, setNoteError] = useState("");
  const [notePolishDraft, setNotePolishDraft] = useState("");
  const [noteAiJobId, setNoteAiJobId] = useState<string | null>(null);
  const [noteAiBusy, setNoteAiBusy] = useState(false);
  const noteAiCancelled = useRef(false);

  // AI extract notes modal states.
  const [aiNotesOpen, setAiNotesOpen] = useState(false);
  const [aiNoteScope, setAiNoteScope] = useState("");
  const [aiNoteCount, setAiNoteCount] = useState(3);
  const [aiUseDocs, setAiUseDocs] = useState(true);
  const [aiNoteDrafts, setAiNoteDrafts] = useState<AiNoteDraft[]>([]);
  const [aiNoteError, setAiNoteError] = useState("");
  const [aiNoteJobId, setAiNoteJobId] = useState<string | null>(null);
  const [aiNoteBusy, setAiNoteBusy] = useState(false);
  const aiNoteCancelled = useRef(false);

  // Summary modal + AI synthesis states.
  const [summaryModalOpen, setSummaryModalOpen] = useState(false);
  const [summaryDraft, setSummaryDraft] = useState("");
  const [summaryPreview, setSummaryPreview] = useState(false);
  const [summaryError, setSummaryError] = useState("");
  const [summaryAiDraft, setSummaryAiDraft] = useState("");
  const [summaryAiJobId, setSummaryAiJobId] = useState<string | null>(null);
  const [summaryAiBusy, setSummaryAiBusy] = useState(false);
  const summaryAiCancelled = useRef(false);

  // Quick flashcard-from-note modal states.
  const [cardFromNote, setCardFromNote] = useState<{ text: string } | null>(null);
  const [cardFront, setCardFront] = useState("");
  const [cardBack, setCardBack] = useState("");
  const [cardError, setCardError] = useState("");
  const [cardSaving, setCardSaving] = useState(false);
  const [cardAiBusy, setCardAiBusy] = useState(false);
  const [cardAiJobId, setCardAiJobId] = useState<string | null>(null);
  const cardAiCancelled = useRef(false);
  const [feynmanOpen, setFeynmanOpen] = useState(false);
  const [mindMapOpen, setMindMapOpen] = useState(false);
  const [exporting, setExporting] = useState(false);

  const tabRefs = useRef<Partial<Record<SelfStudyTab, HTMLButtonElement | null>>>({});
  const today = localDate();
  const savedPlan = draft ? plans.find(plan => plan.id === draft.id) ?? null : null;
  const savedContent = draft ? (savedPlan?.content ?? emptyPlanContent) : null;
  const changed = Boolean(draft && JSON.stringify(draft.content) !== JSON.stringify(savedContent));
  const dirty = Boolean(draft && changed);

  useEffect(() => () => {
    noteAiCancelled.current = true;
    aiNoteCancelled.current = true;
    summaryAiCancelled.current = true;
    cardAiCancelled.current = true;
  }, []);

  useEffect(() => {
    if (mode !== "self") return;
    let active = true;
    fetch("/api/cards/summary", { signal: AbortSignal.timeout(12000) })
      .then(response => response.ok ? response.json() : null)
      .then(data => { if (active && data) setSummary(data); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [mode, summaryReload]);

  useEffect(() => {
    if (!reviewRequest) return;
    setMode("self");
    setLegacy(false);
    void reviewAllDue();
    // reviewAllDue only reads stable setters; rerun solely when a new request arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reviewRequest]);

  async function reviewAllDue() {
    try {
      const response = await fetch("/api/cards/due", { signal: AbortSignal.timeout(12000) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Không tải được thẻ đến hạn.");
      if (!data.length) { setMessage("Hôm nay không còn thẻ nào đến hạn ôn."); return; }
      setReviewing({ cards: data, title: "Tất cả kế hoạch" });
    } catch (error) {
      setMessage((error as Error).message);
    }
  }

  function finishReview() {
    setReviewing(null);
    setSummaryReload(value => value + 1);
    setCardReload(value => value + 1);
    onCardsChanged?.();
  }

  async function fetchPlanCardsBestEffort(planId: string): Promise<StudyCard[]> {
    try {
      const response = await fetch(`/api/learning-plans/${planId}/cards`, { signal: AbortSignal.timeout(10000) });
      if (!response.ok) return [];
      const data = await response.json().catch(() => []);
      return Array.isArray(data) ? data : [];
    } catch {
      return [];
    }
  }

  async function handleExportPlan(format: "print" | "markdown") {
    if (!draft || !content || exporting) return;
    setExporting(true);
    try {
      const planCards = draft.revision !== null ? await fetchPlanCardsBestEffort(draft.id) : [];
      const exportData = {
        topic: content.topic,
        subject: content.subject,
        goal: content.goal,
        schedule: content.schedule,
        summary: content.summary,
        notes: content.notes.map((note) => ({ text: note.text, source: note.source ?? undefined })),
      };
      if (format === "markdown") {
        const md = exportPlanToMarkdown(exportData, planCards);
        triggerTextDownload(`${safeExportSlug(content.topic || "to-on-tap")}.md`, md, "text/markdown;charset=utf-8");
        setMessage("Đã tải tờ ôn tập Markdown (.md).");
      } else {
        const html = buildPrintableCheatSheetHtml(exportData, planCards);
        const opened = openPrintableWindow(html);
        if (!opened) setMessage("Trình duyệt đang chặn cửa sổ in. Hãy cho phép popup rồi thử lại.");
      }
    } finally {
      setExporting(false);
    }
  }

  const cardCounts = new Map((summary?.plans ?? []).map(item => [item.plan_id, item]));
  const dueTotal = (summary?.plans ?? []).reduce((sum, item) => sum + item.due, 0);
  const duePlans = (summary?.plans ?? []).filter(item => item.due > 0).length;
  const payload = draft ? JSON.stringify(draft) : "";
  const payloadBytes = new TextEncoder().encode(payload).byteLength;

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/learning-plans", { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]) })
      .then(async response => {
        if (!response.ok) throw new Error("Không tải được danh sách kế hoạch.");
        setPlans(await response.json());
        setReady(true);
      })
      .catch(() => { if (!controller.signal.aborted) setLoadError("Không tải được danh sách kế hoạch. Hãy thử lại."); });
    return () => controller.abort();
  }, [reload]);

  const docById = useMemo(() => new Map(documents.map(item => [item.id, item])), [documents]);
  const allowedDocIds = useMemo(() => new Set(documents.map(item => item.id)), [documents]);

  function resetModals() {
    setOverviewModal(null);
    setOverviewError("");
    setGoalDraft(null);
    setDocsDraft([]);
    setAssessmentDraft("");
    setNoteModal(null);
    setNoteText("");
    setNoteDocId("");
    setNoteSource("");
    setNotePreview(false);
    setNoteError("");
    setNotePolishDraft("");
    setAiNotesOpen(false);
    setAiNoteDrafts([]);
    setAiNoteError("");
    setSummaryModalOpen(false);
    setSummaryDraft("");
    setSummaryPreview(false);
    setSummaryError("");
    setSummaryAiDraft("");
    setCardFromNote(null);
    setCardFront("");
    setCardBack("");
    setCardError("");
  }

  function open(plan: PlanInput | null, wizardStep: number | null = null) {
    setDraft(plan);
    setStep(wizardStep);
    setActiveTab("overview");
    setLessonIndex(plan ? Math.min(completedLessons(plan.content), 2) : 0);
    setSourceQuery("");
    setSameSubjectOnly(true);
    setMessage("");
    resetModals();
  }

  function select(plan: PlanInput | null, wizardStep: number | null = null) {
    if (plan && plan.id === draft?.id) return false;
    if (dirty && step === null && !window.confirm("Bạn có thay đổi chưa lưu. Bỏ các thay đổi này?")) return false;
    open(plan, wizardStep);
    return true;
  }

  function edit<K extends keyof Content>(key: K, value: Content[K]) {
    setDraft(previous => previous && ({ ...previous, content: { ...previous.content, [key]: value } }));
  }

  function revertChanges() {
    if (!savedPlan || busy) return;
    setDraft(savedPlan);
    resetModals();
    setMessage("Đã khôi phục phiên bản đã lưu.");
  }

  async function persistContent(nextContent: Content, okMessage: string, onError?: (text: string) => void): Promise<boolean> {
    if (!draft || busy) return false;
    const nextPlan: PlanInput = { ...draft, content: nextContent };
    const serialized = JSON.stringify(nextPlan);
    const bytes = new TextEncoder().encode(serialized).byteLength;
    if (bytes > MAX_PLAN_JSON_BYTES) {
      const text = "Kế hoạch vượt giới hạn lưu 96 KB. Hãy rút ngắn ghi chú hoặc tóm tắt.";
      if (onError) onError(text); else setMessage(text);
      return false;
    }
    if (nextPlan.mode === "self" && !isValidChapterTopic(nextPlan.content.subject, nextPlan.content.topic)) {
      const text = "Hãy chọn một chương đề xuất của môn học trước khi lưu.";
      if (onError) onError(text); else setMessage(text);
      return false;
    }
    if (!nextPlan.content.topic.trim() || !nextPlan.content.goal.trim()) {
      const text = "Hãy nhập chủ đề và mục tiêu trước khi lưu kế hoạch.";
      if (onError) onError(text); else setMessage(text);
      return false;
    }
    if (draft.revision === null) {
      setDraft(nextPlan);
      setMessage(okMessage);
      return true;
    }
    setBusy(true);
    try {
      const response = await fetch("/api/learning-plans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: serialized,
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Không lưu được kế hoạch.");
      setDraft(result);
      setPlans(previous => [result, ...previous.filter(plan => plan.id !== result.id)]);
      setMessage(okMessage);
      return true;
    } catch (error) {
      const text = (error as Error).message;
      if (onError) onError(text); else setMessage(text);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function savePlan() {
    if (!draft || busy || payloadBytes > MAX_PLAN_JSON_BYTES) return;
    if (draft.mode === "self" && !isValidChapterTopic(draft.content.subject, draft.content.topic)) {
      setActiveTab("overview");
      openGoalModal();
      setOverviewError("Hãy chọn một chương đề xuất của môn học trước khi lưu.");
      return;
    }
    if (!draft.content.topic.trim() || !draft.content.goal.trim()) {
      setActiveTab("overview");
      openGoalModal();
      setOverviewError("Hãy nhập chủ đề và mục tiêu trước khi lưu kế hoạch.");
      return;
    }
    setBusy(true);
    try {
      const response = await fetch("/api/learning-plans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: payload,
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Không lưu được kế hoạch.");
      setDraft(result);
      setPlans(previous => [result, ...previous.filter(plan => plan.id !== result.id)]);
      setMessage(step === null ? "Đã lưu kế hoạch." : "");
      setStep(null);
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    await savePlan();
  }

  async function remove() {
    if (!draft || busy || draft.revision === null) return;
    if (!window.confirm(`Xóa kế hoạch "${draft.content.topic}"? Ghi chú, thẻ và lịch sử kiểm tra sẽ mất.`)) return;
    setBusy(true);
    try {
      const response = await fetch("/api/learning-plans/" + draft.id, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
      });
      if (!response.ok && response.status !== 404) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "Không xóa được kế hoạch.");
      }
      const id = draft.id;
      setPlans(previous => previous.filter(plan => plan.id !== id));
      open(null);
      setSummaryReload(value => value + 1);
      onCardsChanged?.();
      setMessage("Đã xóa kế hoạch.");
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function openGoalModal() {
    if (!draft) return;
    setOverviewError("");
    setGoalDraft({
      subject: draft.content.subject,
      topic: draft.content.topic,
      goal: draft.content.goal,
      schedule: draft.content.schedule,
      review: draft.content.review,
    });
    setOverviewModal("goal");
  }

  function openDocsModal() {
    if (!draft) return;
    setOverviewError("");
    setDocsDraft([...draft.content.documents]);
    setSourceQuery("");
    setSameSubjectOnly(true);
    setOverviewModal("docs");
  }

  function openAssessmentModal() {
    if (!draft) return;
    setOverviewError("");
    setAssessmentDraft(draft.content.assessment);
    setOverviewModal("assessment");
  }

  async function saveGoalModal() {
    if (!draft || !goalDraft) return;
    if (draft.mode === "self" && !isValidChapterTopic(goalDraft.subject, goalDraft.topic)) {
      setOverviewError("Hãy chọn một chương đề xuất của môn học.");
      return;
    }
    if (!goalDraft.topic.trim() || !goalDraft.goal.trim()) {
      setOverviewError("Hãy nhập chủ đề và mục tiêu học tập.");
      return;
    }
    const ok = await persistContent(
      {
        ...draft.content,
        subject: goalDraft.subject,
        topic: goalDraft.topic.trim(),
        goal: goalDraft.goal.trim(),
        schedule: goalDraft.schedule,
        review: goalDraft.review,
      },
      "Đã cập nhật mục tiêu và lịch học.",
      setOverviewError,
    );
    if (ok) {
      setOverviewModal(null);
      setGoalDraft(null);
    }
  }

  async function saveDocsModal() {
    if (!draft) return;
    const ok = await persistContent(
      { ...draft.content, documents: docsDraft },
      "Đã cập nhật tài liệu nguồn.",
      setOverviewError,
    );
    if (ok) setOverviewModal(null);
  }

  async function saveAssessmentModal() {
    if (!draft) return;
    const ok = await persistContent(
      { ...draft.content, assessment: assessmentDraft },
      "Đã cập nhật tự đánh giá.",
      setOverviewError,
    );
    if (ok) setOverviewModal(null);
  }

  function openAddNoteModal() {
    setNoteText("");
    setNoteDocId("");
    setNoteSource("");
    setNotePreview(false);
    setNoteError("");
    setNotePolishDraft("");
    setNoteModal({ index: null });
  }

  function openEditNoteModal(index: number) {
    const existing = draft?.content.notes[index];
    if (!existing) return;
    setNoteText(existing.text);
    setNoteDocId(existing.chunk ? "" : (existing.source ?? ""));
    setNoteSource(existing.source && existing.chunk ? `/study/documents/${existing.source}?chunk=${existing.chunk}` : "");
    setNotePreview(false);
    setNoteError("");
    setNotePolishDraft("");
    setNoteModal({ index });
  }

  async function saveNoteModal() {
    if (!draft || !noteModal) return;
    const trimmed = noteText.trim();
    if (!trimmed) {
      setNoteError("Hãy nhập nội dung ghi chú.");
      return;
    }
    if (noteModal.index === null && draft.content.notes.length >= MAX_PLAN_NOTES) {
      setNoteError(`Mỗi kế hoạch tối đa ${MAX_PLAN_NOTES} ghi chú.`);
      return;
    }
    const rawSource = noteSource.trim() || noteDocId;
    const parsed = parseNoteSource(rawSource, allowedDocIds);
    if (!parsed.ok) {
      setNoteError("Chọn tài liệu bạn có quyền đọc, dán liên kết hợp lệ hoặc để trống.");
      return;
    }
    const nextItem = {
      text: trimmed.slice(0, MAX_NOTE_LENGTH),
      source: parsed.source,
      chunk: parsed.chunk,
    };
    const nextNotes = noteModal.index === null
      ? [...draft.content.notes, nextItem]
      : draft.content.notes.map((item, idx) => (idx === noteModal.index ? nextItem : item));
    const ok = await persistContent(
      { ...draft.content, notes: nextNotes },
      noteModal.index === null ? "Đã thêm ghi chú." : "Đã cập nhật ghi chú.",
      setNoteError,
    );
    if (ok) {
      setNoteModal(null);
      setNotePolishDraft("");
    }
  }

  async function removeNote(index: number) {
    if (!draft || busy) return;
    if (!window.confirm("Bỏ ghi chú này khỏi kế hoạch?")) return;
    const nextNotes = draft.content.notes.filter((_, idx) => idx !== index);
    await persistContent({ ...draft.content, notes: nextNotes }, "Đã bỏ ghi chú.");
  }

  async function runPolishNote() {
    if (!draft || !noteText.trim() || noteAiBusy) return;
    noteAiCancelled.current = false;
    setNoteAiBusy(true);
    setNoteAiJobId(null);
    setNoteError("");
    setNotePolishDraft("");
    try {
      const attachedDoc = noteDocId && allowedDocIds.has(noteDocId) ? [noteDocId] : [];
      const docIds = attachedDoc.length ? attachedDoc : readyPlanDocuments;
      const answer = await generateWithTutor({
        question: polishNotePrompt(noteText, draft.content.subject, draft.content.topic),
        documentIds: docIds,
        subject: docIds.length ? undefined : draft.content.subject,
        structured: true,
        onJob: jobId => setNoteAiJobId(jobId),
        isCancelled: () => noteAiCancelled.current,
      });
      const polished = parsePolishedNote(answer.content);
      if (!polished) throw new Error("AI chưa trả về bản chuốt hợp lệ. Hãy thử lại.");
      setNotePolishDraft(polished);
    } catch (reason) {
      if (!(reason instanceof GenerationCancelled) && !noteAiCancelled.current) {
        setNoteError((reason as Error).message);
      }
    } finally {
      onQuotaChanged?.();
      setNoteAiBusy(false);
      setNoteAiJobId(null);
    }
  }

  async function stopPolishNote() {
    const jobId = noteAiJobId;
    noteAiCancelled.current = true;
    setNoteAiBusy(false);
    setNoteAiJobId(null);
    await stopGeneration(jobId);
  }

  function openAiNotesModal() {
    if (!draft) return;
    const remaining = Math.max(0, MAX_PLAN_NOTES - draft.content.notes.length);
    setAiNoteScope(draft.content.topic);
    setAiNoteCount(Math.max(1, Math.min(3, remaining || 3)));
    setAiUseDocs(readyPlanDocuments.length > 0);
    setAiNoteDrafts([]);
    setAiNoteError("");
    setAiNotesOpen(true);
  }

  async function runExtractNotes() {
    if (!draft || !aiNoteScope.trim() || aiNoteBusy) return;
    const remaining = Math.max(0, MAX_PLAN_NOTES - draft.content.notes.length);
    const requested = Math.max(1, Math.min(aiNoteCount, remaining));
    if (requested === 0) {
      setAiNoteError(`Kế hoạch đã đủ ${MAX_PLAN_NOTES} ghi chú.`);
      return;
    }
    aiNoteCancelled.current = false;
    setAiNoteBusy(true);
    setAiNoteJobId(null);
    setAiNoteError("");
    setAiNoteDrafts([]);
    try {
      const docIds = aiUseDocs ? readyPlanDocuments : [];
      const answer = await generateWithTutor({
        question: extractNotesPrompt(
          aiNoteScope,
          draft.content.subject,
          requested,
          docIds.length > 0,
          draft.content.notes.map(item => item.text),
        ),
        documentIds: docIds,
        subject: docIds.length ? undefined : draft.content.subject,
        structured: true,
        onJob: jobId => setAiNoteJobId(jobId),
        isCancelled: () => aiNoteCancelled.current,
      });
      const parsed = parseGeneratedNotes(answer.content, requested);
      if (!parsed.length) throw new Error("AI chưa trả về ghi chú đúng định dạng. Hãy thử lại hoặc thu hẹp chủ đề.");
      setAiNoteDrafts(parsed.map(text => ({ id: crypto.randomUUID(), text, selected: true })));
    } catch (reason) {
      if (!(reason instanceof GenerationCancelled) && !aiNoteCancelled.current) {
        setAiNoteError((reason as Error).message);
      }
    } finally {
      onQuotaChanged?.();
      setAiNoteBusy(false);
      setAiNoteJobId(null);
    }
  }

  async function stopExtractNotes() {
    const jobId = aiNoteJobId;
    aiNoteCancelled.current = true;
    setAiNoteBusy(false);
    setAiNoteJobId(null);
    await stopGeneration(jobId);
  }

  async function saveExtractedNotes() {
    if (!draft) return;
    const remaining = MAX_PLAN_NOTES - draft.content.notes.length;
    const chosen = aiNoteDrafts
      .filter(item => item.selected && item.text.trim())
      .slice(0, Math.max(0, remaining));
    if (!chosen.length) {
      setAiNoteError("Hãy chọn ít nhất 1 ghi chú hợp lệ.");
      return;
    }
    const defaultSource = aiUseDocs && readyPlanDocuments.length === 1 ? readyPlanDocuments[0] : null;
    const added = chosen.map(item => ({
      text: item.text.trim().slice(0, MAX_NOTE_LENGTH),
      source: defaultSource,
      chunk: null,
    }));
    const ok = await persistContent(
      { ...draft.content, notes: [...draft.content.notes, ...added] },
      `Đã thêm ${added.length} ghi chú từ gợi ý AI.`,
      setAiNoteError,
    );
    if (ok) {
      setAiNotesOpen(false);
      setAiNoteDrafts([]);
    }
  }

  function openSummaryModal(autoSynthesize = false) {
    if (!draft) return;
    setSummaryDraft(draft.content.summary);
    setSummaryPreview(false);
    setSummaryError("");
    setSummaryAiDraft("");
    setSummaryModalOpen(true);
    if (autoSynthesize && draft.content.notes.length > 0) {
      void runSummarizeNotes(draft.content);
    }
  }

  async function runSummarizeNotes(currentContent?: Content) {
    const active = currentContent ?? draft?.content;
    if (!active || !active.notes.length || summaryAiBusy) return;
    summaryAiCancelled.current = false;
    setSummaryAiBusy(true);
    setSummaryAiJobId(null);
    setSummaryError("");
    setSummaryAiDraft("");
    try {
      const answer = await generateWithTutor({
        question: summarizeNotesPrompt(
          active.topic,
          active.subject,
          active.notes.map(item => item.text),
        ),
        documentIds: readyPlanDocuments,
        subject: readyPlanDocuments.length ? undefined : active.subject,
        structured: true,
        onJob: jobId => setSummaryAiJobId(jobId),
        isCancelled: () => summaryAiCancelled.current,
      });
      const synthesized = parseNoteSummary(answer.content);
      if (!synthesized) throw new Error("AI chưa trả về bản tóm tắt hợp lệ. Hãy thử lại.");
      setSummaryAiDraft(synthesized);
    } catch (reason) {
      if (!(reason instanceof GenerationCancelled) && !summaryAiCancelled.current) {
        setSummaryError((reason as Error).message);
      }
    } finally {
      onQuotaChanged?.();
      setSummaryAiBusy(false);
      setSummaryAiJobId(null);
    }
  }

  async function stopSummarizeNotes() {
    const jobId = summaryAiJobId;
    summaryAiCancelled.current = true;
    setSummaryAiBusy(false);
    setSummaryAiJobId(null);
    await stopGeneration(jobId);
  }

  async function saveSummaryModal() {
    if (!draft) return;
    const ok = await persistContent(
      { ...draft.content, summary: summaryDraft.slice(0, MAX_SUMMARY_LENGTH) },
      "Đã lưu tóm tắt trọng tâm.",
      setSummaryError,
    );
    if (ok) {
      setSummaryModalOpen(false);
      setSummaryAiDraft("");
    }
  }

  function openCardFromNote(noteContent: string) {
    if (!draft) return;
    const firstLine = noteContent.split("\n")[0]?.replace(/^[-*#\s]+/, "").trim().slice(0, 120) ?? "";
    setCardFromNote({ text: noteContent });
    setCardFront(firstLine ? `Trình bày ý chính và công thức về: ${firstLine}` : `Ôn lại ghi chú về ${draft.content.topic}`);
    setCardBack(noteContent.slice(0, 1000));
    setCardError("");
  }

  async function draftCardWithAi() {
    if (!draft || !cardFromNote || cardAiBusy) return;
    cardAiCancelled.current = false;
    setCardAiBusy(true);
    setCardAiJobId(null);
    setCardError("");
    try {
      const answer = await generateWithTutor({
        question: noteToCardPrompt(cardFromNote.text, draft.content.subject, draft.content.topic),
        subject: draft.content.subject,
        documentIds: [],
        structured: true,
        onJob: jobId => setCardAiJobId(jobId),
        isCancelled: () => cardAiCancelled.current,
      });
      const parsed = parseCards(answer.content, 1);
      if (!parsed.length) throw new Error("AI chưa tạo được thẻ đúng định dạng. Bạn có thể chỉnh thủ công.");
      setCardFront(parsed[0].front);
      setCardBack(parsed[0].back);
    } catch (reason) {
      if (!(reason instanceof GenerationCancelled) && !cardAiCancelled.current) {
        setCardError((reason as Error).message);
      }
    } finally {
      onQuotaChanged?.();
      setCardAiBusy(false);
      setCardAiJobId(null);
    }
  }

  async function stopCardAi() {
    const jobId = cardAiJobId;
    cardAiCancelled.current = true;
    setCardAiBusy(false);
    setCardAiJobId(null);
    await stopGeneration(jobId);
  }

  async function saveCardFromNote() {
    if (!draft || draft.revision === null || cardSaving || !cardFront.trim() || !cardBack.trim()) return;
    setCardSaving(true);
    setCardError("");
    try {
      const response = await fetch("/api/cards", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          plan: draft.id,
          cards: [{ id: crypto.randomUUID(), front: cardFront.trim().slice(0, 500), back: cardBack.trim().slice(0, 1000) }],
        }),
        signal: AbortSignal.timeout(15000),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Không lưu được thẻ ghi nhớ.");
      setCardFromNote(null);
      setCardReload(value => value + 1);
      setSummaryReload(value => value + 1);
      onCardsChanged?.();
      setMessage("Đã tạo thẻ ôn từ ghi chú.");
    } catch (error) {
      setCardError((error as Error).message);
    } finally {
      setCardSaving(false);
    }
  }

  function switchTab(next: SelfStudyTab) {
    setActiveTab(next);
  }

  function onTabKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    let target: number | null = null;
    if (event.key === "ArrowRight") target = (index + 1) % selfTabs.length;
    else if (event.key === "ArrowLeft") target = (index - 1 + selfTabs.length) % selfTabs.length;
    else if (event.key === "Home") target = 0;
    else if (event.key === "End") target = selfTabs.length - 1;
    if (target === null) return;
    event.preventDefault();
    const tab = selfTabs[target].id;
    setActiveTab(tab);
    tabRefs.current[tab]?.focus();
  }

  const content = draft?.content;
  const course = content ? lessons[content.subject] : null;
  const lesson = course?.[lessonIndex];
  const progress = content ? completedLessons(content) : 0;
  const attempt = content?.attempts.find(item => item.lesson === lessonIndex);
  const update = (value: PlanInput["mode"]) => {
    if (value !== mode && select(null)) { setMode(value); setLegacy(false); }
  };

  const allModePlans = sortByReview(plans.filter(plan => plan.mode === mode), today);
  const normalizedPlanQuery = planQuery.trim().toLocaleLowerCase("vi-VN");
  const visiblePlans = normalizedPlanQuery
    ? allModePlans.filter(plan =>
      `${plan.content.topic} ${subjects[plan.content.subject]}`.toLocaleLowerCase("vi-VN").includes(normalizedPlanQuery))
    : allModePlans;
  const readySources = documents.filter(item => item.status === "ready");
  // Only saved document choices are sent to the tutor, so generation matches what the plan stores.
  const readyPlanDocuments = (savedContent?.documents ?? []).filter(id => readySources.some(item => item.id === id));
  const unsavedDocuments = Boolean(
    draft && draft.revision !== null && content && savedContent
    && hasUnsavedDocuments(content.documents, savedContent.documents),
  );

  function renderSourcePicker(selectedIds: string[], onChange: (ids: string[]) => void, subjectValue: Content["subject"]) {
    const sorted = sortSourcesForSubject(readySources, selectedIds, subjectValue);
    const visible = sorted.filter(item => {
      if (sameSubjectOnly && item.subject && item.subject !== subjectValue && !selectedIds.includes(item.id)) {
        return false;
      }
      const query = sourceQuery.trim().toLocaleLowerCase("vi-VN");
      if (!query) return true;
      const subjectName = item.subject ? (subjects[item.subject as Subject] ?? item.subject) : "";
      return `${item.name} ${subjectName}`.toLocaleLowerCase("vi-VN").includes(query);
    });
    return <>
      <div className={styles.sourceControls}>
        <label className={styles.sourceSearch}>Tìm tài liệu
          <input type="search" value={sourceQuery} placeholder="Tên tài liệu hoặc môn học..."
            onChange={event => setSourceQuery(event.target.value)} />
        </label>
        <label className={styles.inlineToggle}>
          <input type="checkbox" checked={sameSubjectOnly} onChange={event => setSameSubjectOnly(event.target.checked)} />
          <span>Chỉ hiện môn {subjects[subjectValue]}</span>
        </label>
      </div>
      <p className={styles.meta}>
        Đã chọn {selectedIds.length}/5 tài liệu
        {selectedIds.length === 0 ? ` · Chưa chọn sẽ tự tra giáo trình chung môn ${subjects[subjectValue]}.` : ""}
      </p>
      <div className={styles.sources}>
        {visible.map(item => {
          const subjectLabel = item.subject ? (subjects[item.subject as Subject] ?? item.subject) : "";
          const scopeLabel = item.scope === "knowledge" ? "Kho chung" : item.scope === "course" ? "Học phần" : item.scope === "personal" ? "Cá nhân" : "";
          return <label className={styles.check} key={item.id}>
            <input type="checkbox" checked={selectedIds.includes(item.id)}
              disabled={!selectedIds.includes(item.id) && selectedIds.length >= 5}
              onChange={event => onChange(event.target.checked ? [...selectedIds, item.id] : selectedIds.filter(id => id !== item.id))} />
            <span className={styles.sourceItem}>
              <a href={"/study/documents/" + item.id} target="_blank" rel="noreferrer">{item.name}</a>
              {(subjectLabel || scopeLabel) && <span className={styles.sourceMeta}>
                {[subjectLabel, scopeLabel].filter(Boolean).join(" · ")}
              </span>}
            </span>
          </label>;
        })}
        {visible.length === 0 && <p className={styles.meta}>{readySources.length ? "Không tìm thấy tài liệu phù hợp." : "Chưa có tài liệu sẵn sàng."}</p>}
      </div>
    </>;
  }

  const createPlan = (template: PlanTemplate | null = null) =>
    select({ id: crypto.randomUUID(), mode, revision: null, content: contentFromTemplate(template, mode, today) }, 0);
  const chapterOptions = content ? subjectChapterTopics(content.subject) : [];
  const selectedChapter = content ? findChapterByTopic(content.subject, content.topic) : null;
  const stepValid = content
    ? [
      mode === "self" ? isValidChapterTopic(content.subject, content.topic) : content.topic.trim() !== "",
      content.goal.trim() !== "",
      true,
    ]
    : [];

  const activeCounts = draft ? cardCounts.get(draft.id) : undefined;
  const activeReview = content ? reviewStatus(content.review, today) : null;
  const activePlanned = draft && content
    ? planProgress(draft.mode, content, draft.mode === "self" ? activeCounts?.total ?? 0 : undefined)
    : null;
  const checklist = content && draft?.mode === "self" ? selfStudySteps(content, activeCounts?.total ?? 0) : [];
  const noteSourceOptions = content
    ? sortSourcesForSubject(readySources, content.documents, content.subject)
    : readySources;

  const scheduleFields = content && <>
    <label>Mục tiêu <textarea required maxLength={400} value={content.goal} onChange={event => edit("goal", event.target.value)} /></label>
    {mode === "guided" && <label>Kiến thức ban đầu <textarea maxLength={300} value={content.baseline}
      onChange={event => edit("baseline", event.target.value)} /></label>}
    <label>Nhịp học hoặc thời gian dự kiến <input maxLength={300} value={content.schedule}
      onChange={event => edit("schedule", event.target.value)} /></label>
    <div className={styles.chips} role="group" aria-label="Chọn nhanh nhịp học">
      {paceOptions.map(pace => <button type="button" key={pace} aria-pressed={content.schedule === pace}
        onClick={() => edit("schedule", pace)}>{pace}</button>)}
    </div>
    <label>Ngày ôn lại <input type="date" min={draft?.revision === null ? today : undefined} value={content.review}
      onChange={event => edit("review", event.target.value)} /></label>
  </>;

  function changeSubject(nextSubject: Content["subject"]) {
    setDraft(previous => {
      if (!previous) return previous;
      const nextTopic = previous.mode === "self"
        ? (step !== null ? "" : subjectChapterTopics(nextSubject)[0].topic)
        : previous.content.topic;
      return { ...previous, content: { ...previous.content, subject: nextSubject, topic: nextTopic } };
    });
    setLessonIndex(0);
  }

  const subjectFields = content && <>
    <label>Môn học <select value={content.subject} disabled={content.attempts.length > 0}
      onChange={event => changeSubject(event.target.value as Content["subject"])}>
      {Object.entries(subjects).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
    </select></label>
    {mode === "self" ? (
      <div className={styles.chapterPicker}>
        <label>Chương muốn học
          <select required value={selectedChapter ? selectedChapter.topic : ""}
            onChange={event => edit("topic", event.target.value)}>
            {!selectedChapter && <option value="" disabled>Chọn một chương môn {subjects[content.subject]}...</option>}
            {chapterOptions.map(chapter => <option key={chapter.id} value={chapter.topic}>{chapter.topic}</option>)}
          </select>
        </label>
        {!selectedChapter && content.topic.trim() && (
          <p className={styles.meta}>Chủ đề cũ "{content.topic}" không nằm trong danh sách chương chuẩn. Hãy chọn một chương đề xuất ở trên.</p>
        )}
        {selectedChapter && <details className={styles.chapterDetail}>
          <summary>Xem {selectedChapter.lessons.length} bài trong chương</summary>
          <p className={styles.meta}>{selectedChapter.summary}</p>
          <ul>{selectedChapter.lessons.map((item, index) => <li key={item.id}>
            {selectedChapter.number}.{index + 1} {item.title}
          </li>)}</ul>
        </details>}
      </div>
    ) : (
      <label>Chủ đề <input required maxLength={120} value={content.topic} onChange={event => edit("topic", event.target.value)} /></label>
    )}
  </>;

  const unsavedDocNotice = unsavedDocuments && (
    <div className={styles.syncNotice} role="status">
      <span>Danh sách tài liệu đã thay đổi nhưng chưa lưu. Lưu kế hoạch để AI dùng tài liệu mới.</span>
      <button type="button" className={styles.primary} disabled={busy || payloadBytes > MAX_PLAN_JSON_BYTES} onClick={savePlan}>
        {busy ? "Đang lưu..." : "Lưu kế hoạch"}
      </button>
    </div>
  );

  const remainingNoteSlots = content ? Math.max(0, MAX_PLAN_NOTES - content.notes.length) : 0;
  const selectedAiDraftCount = aiNoteDrafts.filter(item => item.selected && item.text.trim()).length;
  const wizardOpen = Boolean(draft && content && step !== null);
  useBackLayer(Boolean(draft) && step === null && (mode === "self" || legacy), BACK_LEVEL.page, () => {
    if (!busy) select(null);
  });
  const goalChapterOptions = goalDraft ? subjectChapterTopics(goalDraft.subject) : [];
  const goalSelectedChapter = goalDraft ? findChapterByTopic(goalDraft.subject, goalDraft.topic) : null;

  return <section className={styles.plans} aria-label="Kế hoạch học tập">
    <nav className={styles.modes} aria-label="Phương thức học">
      <button disabled={busy} aria-pressed={mode === "guided"} onClick={() => update("guided")}>Học theo tiến trình</button>
      <button disabled={busy} aria-pressed={mode === "self"} onClick={() => update("self")}>Tự học</button>
    </nav>
    {mode === "guided" && !legacy && <>
      <CoursePath onAsk={onAskLesson} onQuotaChanged={onQuotaChanged} onCardsChanged={onCardsChanged} />
      {allModePlans.length > 0 && <p className={styles.legacy}>
        <button type="button" onClick={() => setLegacy(true)}>Xem {allModePlans.length} kế hoạch theo tiến trình đã tạo trước đây</button>
      </p>}
    </>}
    {mode === "guided" && legacy && <p className={styles.legacy}>
      <button type="button" disabled={busy} onClick={() => { if (select(null)) setLegacy(false); }}>Quay lại lộ trình môn học</button>
    </p>}
    {(mode === "self" || legacy) && !ready && <div className={styles.state} role="status">
      <p>{loadError || "Đang tải kế hoạch học tập…"}</p>
      {loadError && <button onClick={() => { setLoadError(""); setReload(value => value + 1); }}>Thử lại</button>}
    </div>}
    {mode === "self" && (!draft || wizardOpen) && dueTotal > 0 && <section className={styles.dueBanner} aria-labelledby="due-heading">
      <div>
        <h2 id="due-heading">Ôn hôm nay</h2>
        <p>{dueTotal} thẻ đến hạn trong {duePlans} kế hoạch.</p>
      </div>
      <button type="button" className={styles.primary} disabled={busy} onClick={reviewAllDue}>Ôn {dueTotal} thẻ</button>
    </section>}
    {reviewing && <CardReview cards={reviewing.cards} title={reviewing.title} onClose={finishReview} />}
    {(mode === "self" || legacy) && ready && <div className={styles.workspace}>
      {(!draft || wizardOpen) && <section className={styles.saved} aria-labelledby="saved-plans-heading">
        <header className={styles.planIntro}>
          <div>
            <h2 id="saved-plans-heading">{allModePlans.length ? "Kế hoạch của bạn" : "Tạo kế hoạch đầu tiên"}</h2>
            <p>{allModePlans.length ? "Các kế hoạch được xếp theo ngày ôn." : "Chọn một chương, đặt mục tiêu và ôn theo nhịp của bạn."}</p>
            <button className={styles.primary} disabled={busy} onClick={() => createPlan()}>Tạo kế hoạch</button>
          </div>
        </header>
        {allModePlans.length > 3 && <label className={styles.planFilter}>
          <span className="sr-only">Tìm kế hoạch</span>
          <input type="search" value={planQuery} placeholder="Tìm kế hoạch..."
            onChange={event => setPlanQuery(event.target.value)} />
        </label>}
        {visiblePlans.length > 0 && <ul>{visiblePlans.map(plan => {
          const status = reviewStatus(plan.content.review, today);
          const counts = cardCounts.get(plan.id);
          const planned = planProgress(plan.mode, plan.content, plan.mode === "self" ? counts?.total ?? 0 : undefined);
          return <li key={plan.id}><button className={styles.card} disabled={busy}
            onClick={() => select(plan)}>
            <span className={styles.savedTopic}><strong>{plan.content.topic}</strong>{subjects[plan.content.subject]}</span>
            <span className={styles.savedProgress}>{planned.label}
              <progress value={planned.done} max={planned.total} aria-label={`Tiến độ ${planned.label}`} />
            </span>
            {counts?.due ? <span className={styles.review} data-tone="today">{counts.due} thẻ đến hạn</span>
              : <span className={styles.review} data-tone={status.tone}>{status.label}</span>}
          </button></li>;
        })}</ul>}
        {allModePlans.length > 0 && visiblePlans.length === 0 && <p className={styles.meta}>Không tìm thấy kế hoạch phù hợp.</p>}
      </section>}
      <div className={styles.detail}>
        {message && <p className={styles.message} role="status">{message}</p>}
        {(!draft || wizardOpen) && <details className={styles.fold} open={allModePlans.length === 0}>
          <summary>Bắt đầu từ mẫu</summary>
          <div className={styles.templates}>
            {planTemplates.map(template => <button type="button" key={template.id} disabled={busy} onClick={() => createPlan(template)}>
              <strong>{template.title}</strong><span>{template.description}</span><span className={styles.meta}>{template.schedule}</span>
            </button>)}
          </div>
        </details>}
        {draft && step === null && <button type="button" className={styles.back} disabled={busy}
          onClick={() => select(null)}>Về danh sách kế hoạch</button>}

        <StudyModal
          open={wizardOpen}
          onClose={() => { if (!busy) select(null); }}
          title="Tạo kế hoạch học tập"
          subtitle={step !== null ? `Bước ${step + 1}/${wizardSteps.length}: ${wizardSteps[step]}` : undefined}
          size="lg"
          busy={busy}
          closeLabel="Hủy"
          footer={draft && content && step !== null && (
            <div className={styles.modalFooterRow}>
              <button type="button" disabled={busy} onClick={() => select(null)}>Hủy</button>
              {step > 0 && <button type="button" disabled={busy} onClick={() => setStep(step - 1)}>Quay lại</button>}
              <button
                type="button"
                className={styles.primary}
                disabled={busy || !stepValid[step] || payloadBytes > MAX_PLAN_JSON_BYTES}
                onClick={() => {
                  if (step < wizardSteps.length - 1) {
                    if (stepValid[step]) setStep(step + 1);
                  } else {
                    void savePlan();
                  }
                }}
              >
                {step < wizardSteps.length - 1 ? "Tiếp tục" : busy ? "Đang tạo…" : "Tạo kế hoạch"}
              </button>
            </div>
          )}
        >
          {draft && content && step !== null && (
            <form className={styles.wizard} onSubmit={event => {
              event.preventDefault();
              if (step < wizardSteps.length - 1) {
                if (stepValid[step]) setStep(step + 1);
              } else {
                void savePlan();
              }
            }}>
              <ol className={styles.steps} aria-label="Các bước tạo kế hoạch">
                {wizardSteps.map((label, index) => (
                  <li key={label} aria-current={index === step ? "step" : undefined} data-done={index < step ? "true" : undefined}>
                    <span>{index + 1}</span>{label}
                  </li>
                ))}
              </ol>
              <fieldset disabled={busy}>
                <legend>{wizardSteps[step]}</legend>
                {step === 0 && subjectFields}
                {step === 1 && scheduleFields}
                {step === 2 && <>
                  <p className={styles.meta}>Có thể bỏ qua và thêm tài liệu sau.</p>
                  {renderSourcePicker(content.documents, ids => edit("documents", ids), content.subject)}
                </>}
              </fieldset>
              {payloadBytes > MAX_PLAN_JSON_BYTES && <p className={styles.alertBox} role="alert">Kế hoạch vượt giới hạn lưu 96 KB. Hãy rút ngắn nội dung.</p>}
            </form>
          )}
        </StudyModal>

        {draft && content && step === null && mode === "self" && <div className={styles.planShell} key={draft.id}>
          <header className={styles.planHeader}>
            <div className={styles.planHeaderMain}>
              <div className={styles.planTitleRow}>
                <h2>{content.topic.trim() || "Kế hoạch tự học"}</h2>
                <span className={styles.subjectBadge}>{subjects[content.subject]}</span>
                {activeReview && <span className={styles.review} data-tone={activeReview.tone}>{activeReview.label}</span>}
              </div>
              {activePlanned && <div className={styles.headerProgress}>
                <progress value={activePlanned.done} max={activePlanned.total} aria-label={`Tiến độ ${activePlanned.label}`} />
                <span className={styles.meta}>
                  {activePlanned.label}
                  {activeCounts ? ` · ${activeCounts.due ? `${activeCounts.due} thẻ đến hạn` : `${activeCounts.learned}/${activeCounts.total} thẻ đã thuộc`}` : ""}
                </span>
              </div>}
            </div>
            <div className={styles.headerActions}>
              <PomodoroTimer
                planId={draft.revision !== null ? draft.id : null}
                subject={content.subject}
                topic={content.topic}
                onLogged={onStreakChanged}
              />
              <button type="button" disabled={busy} onClick={() => setMindMapOpen(true)}>
                Sơ đồ tư duy
              </button>
              <button type="button" disabled={busy} onClick={() => setFeynmanOpen(true)}>
                Giảng lại (Feynman)
              </button>
              <button type="button" disabled={busy}
                onClick={() => onAsk(content.documents, content.topic, content.subject)}>
                Hỏi trợ giảng
              </button>
            </div>
          </header>

          {dirty && <div className={styles.unsavedBar} role="status">
            <span>Kế hoạch có thay đổi chưa lưu.</span>
            <div className={styles.unsavedActions}>
              {savedPlan && <button type="button" disabled={busy} onClick={revertChanges}>Hoàn tác</button>}
              <button type="button" className={styles.primary} disabled={busy || payloadBytes > MAX_PLAN_JSON_BYTES} onClick={savePlan}>
                {busy ? "Đang lưu…" : "Lưu thay đổi"}
              </button>
            </div>
          </div>}

          {payloadBytes > MAX_PLAN_JSON_BYTES && <p className={styles.alertBox} role="alert">Kế hoạch vượt giới hạn lưu 96 KB. Hãy rút ngắn ghi chú hoặc tóm tắt.</p>}

          <div className={styles.planTabs} role="tablist" aria-label="Các mục trong kế hoạch tự học">
            {selfTabs.map((tab, index) => {
              let badge = "";
              if (tab.id === "overview" && content.documents.length > 0) badge = `${content.documents.length}/5`;
              else if (tab.id === "cards" && activeCounts) badge = activeCounts.due ? `${activeCounts.due} đến hạn` : String(activeCounts.total);
              else if (tab.id === "notes" && content.notes.length > 0) badge = String(content.notes.length);
              return <button key={tab.id} ref={element => { tabRefs.current[tab.id] = element; }}
                type="button" role="tab" id={`self-tab-${tab.id}`} aria-controls={`self-panel-${tab.id}`}
                aria-selected={activeTab === tab.id} tabIndex={activeTab === tab.id ? 0 : -1}
                className={styles.planTab} onClick={() => switchTab(tab.id)} onKeyDown={event => onTabKeyDown(event, index)}>
                <span>{tab.label}</span>
                {badge && <span className={styles.tabBadge} data-urgent={tab.id === "cards" && Boolean(activeCounts?.due) || undefined}>{badge}</span>}
              </button>;
            })}
          </div>

          <div id="self-panel-overview" role="tabpanel" aria-labelledby="self-tab-overview" hidden={activeTab !== "overview"}
            className={styles.tabPanel}>
            <details className={styles.fold} open>
              <summary>Các bước tự học<span>{checklist.every(item => item.done)
                ? "Đã hoàn thành tất cả các bước" : "Tiếp theo · " + checklist.find(item => !item.done)?.label}</span></summary>
              <ul className={styles.checklist}>
                {checklist.map(item => <li key={item.id}>
                  <button type="button" className={styles.stepButton} data-done={item.done || undefined}
                    onClick={() => {
                      switchTab(item.tab);
                      if (item.id === "documents") openDocsModal();
                      else if (item.id === "assessment") openAssessmentModal();
                    }}>
                    <span className={styles.stepState}>{item.done ? "Xong" : "Chưa"}</span>
                    <span>{item.label}</span>
                  </button>
                </li>)}
              </ul>
            </details>

            <div className={styles.overviewGrid}>
              <article className={styles.overviewCard}>
                <div className={styles.overviewCardBody}>
                  <h3>Mục tiêu &amp; lịch học</h3>
                  <p>{content.goal || "Chưa đặt mục tiêu học tập."}</p>
                  <p className={styles.meta}>
                    {[content.schedule || "Chưa đặt nhịp học", activeReview?.label].filter(Boolean).join(" · ")}
                  </p>
                </div>
                <div className={styles.actions}>
                  <button type="button" disabled={busy} onClick={openGoalModal}>Chỉnh sửa</button>
                </div>
              </article>

              <article className={styles.overviewCard}>
                <div className={styles.overviewCardBody}>
                  <h3>Tài liệu nguồn ({content.documents.length}/5)</h3>
                  <p>
                    {content.documents.length
                      ? content.documents.map(id => docById.get(id)?.name ?? "Tài liệu không còn khả dụng").join(", ")
                      : `Tự động tìm trong kho chung môn ${subjects[content.subject]}.`}
                  </p>
                </div>
                <div className={styles.actions}>
                  <button type="button" disabled={busy} onClick={openDocsModal}>Chọn tài liệu</button>
                </div>
              </article>

              <article className={styles.overviewCard}>
                <div className={styles.overviewCardBody}>
                  <h3>Tự đánh giá</h3>
                  <p>{content.assessment.trim() || "Ghi lại những phần đã nắm vững và phần cần ôn thêm."}</p>
                </div>
                <div className={styles.actions}>
                  <button type="button" disabled={busy} onClick={openAssessmentModal}>Cập nhật đánh giá</button>
                </div>
              </article>
            </div>
          </div>

          <div id="self-panel-cards" role="tabpanel" aria-labelledby="self-tab-cards" hidden={activeTab !== "cards"}
            className={styles.tabPanel}>
            {unsavedDocNotice}
            <PlanCards
              key={draft.id}
              planId={draft.id}
              saved={draft.revision !== null}
              reload={cardReload}
              subject={content.subject}
              documentIds={readyPlanDocuments}
              defaultScope={content.topic}
              onReview={cards => setReviewing({ cards, title: content.topic || "Kế hoạch" })}
              onChanged={() => { setSummaryReload(value => value + 1); onCardsChanged?.(); }}
              onQuotaChanged={onQuotaChanged}
            />
          </div>

          <div id="self-panel-practice" role="tabpanel" aria-labelledby="self-tab-practice" hidden={activeTab !== "practice"}
            className={styles.tabPanel}>
            {unsavedDocNotice}
            <PlanPractice
              key={draft.id}
              planId={draft.id}
              saved={draft.revision !== null}
              subject={content.subject}
              documentIds={readyPlanDocuments}
              defaultScope={content.topic}
              onCardsAdded={() => { setCardReload(value => value + 1); setSummaryReload(value => value + 1); onCardsChanged?.(); }}
              onQuotaChanged={onQuotaChanged}
            />
          </div>

          <div id="self-panel-notes" role="tabpanel" aria-labelledby="self-tab-notes" hidden={activeTab !== "notes"}
            className={styles.tabPanel}>
            <section className={styles.notesSection} aria-labelledby="notes-heading">
              <div className={styles.notesHeader}>
                <div>
                  <h3 id="notes-heading">Ghi chú ({content.notes.length}/{MAX_PLAN_NOTES})</h3>
                  <p className={styles.meta}>Hỗ trợ Markdown, công thức KaTeX ($...$) và tối đa {MAX_NOTE_LENGTH} ký tự mỗi ghi chú.</p>
                </div>
                <div className={styles.actions}>
                  <button type="button" disabled={busy || exporting} onClick={() => void handleExportPlan("print")}>
                    In tờ ôn tập (A4)
                  </button>
                  <button type="button" disabled={busy || exporting} onClick={() => void handleExportPlan("markdown")}>
                    Tải Markdown (.md)
                  </button>
                  <button type="button" disabled={busy || content.notes.length >= MAX_PLAN_NOTES} onClick={openAiNotesModal}>
                    AI gợi ý ghi chú
                  </button>
                  <button type="button" className={styles.primary} disabled={busy || content.notes.length >= MAX_PLAN_NOTES} onClick={openAddNoteModal}>
                    Thêm ghi chú
                  </button>
                </div>
              </div>

              {content.notes.length > 0 ? <ul className={styles.noteList}>
                {content.notes.map((item, index) => {
                  const linkedDoc = item.source ? docById.get(item.source) : null;
                  const noteAskDocs = item.source && allowedDocIds.has(item.source) ? [item.source] : content.documents;
                  return <li key={index} className={styles.noteItem}>
                    <div className={styles.noteBody}><Markdown content={item.text} chatMath /></div>
                    <div className={styles.noteFooter}>
                      {item.source ? (
                        <a
                          className={styles.noteSourceLink}
                          href={"/study/documents/" + item.source + (item.chunk ? "?chunk=" + item.chunk : "")}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {linkedDoc ? `Nguồn: ${linkedDoc.name}` : "Mở nguồn"}
                        </a>
                      ) : <span />}
                      <div className={styles.noteActions}>
                        <button type="button" disabled={busy} onClick={() => openEditNoteModal(index)}>Sửa</button>
                        <button type="button" disabled={busy} onClick={() => openCardFromNote(item.text)}>Tạo thẻ ôn</button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onAsk(
                            noteAskDocs,
                            content.topic,
                            content.subject,
                            buildNoteTutorPrompt(item.text, content.topic, subjects[content.subject], noteAskDocs.length > 0),
                          )}
                        >
                          Hỏi trợ giảng
                        </button>
                        <button type="button" disabled={busy} onClick={() => void removeNote(index)}>Bỏ</button>
                      </div>
                    </div>
                  </li>;
                })}
              </ul> : <p className={styles.meta}>Chưa có ghi chú nào. Bấm "Thêm ghi chú" hoặc "AI gợi ý ghi chú" để bắt đầu.</p>}
            </section>

            <section className={styles.notesSection} aria-labelledby="summary-heading">
              <div className={styles.notesHeader}>
                <div>
                  <h3 id="summary-heading">Tóm tắt trọng tâm</h3>
                  <p className={styles.meta}>{content.summary.length}/{MAX_SUMMARY_LENGTH} ký tự · Hệ thống lại công thức và lưu ý quan trọng.</p>
                </div>
                <div className={styles.actions}>
                  <button type="button" disabled={busy || content.notes.length === 0} onClick={() => openSummaryModal(true)}>
                    Tổng hợp bằng AI
                  </button>
                  <button type="button" disabled={busy} onClick={() => openSummaryModal(false)}>
                    Chỉnh sửa tóm tắt
                  </button>
                </div>
              </div>
              <div className={styles.summaryPreview}>
                {content.summary.trim()
                  ? <Markdown content={content.summary} chatMath />
                  : <p className={styles.meta}>Chưa có tóm tắt trọng tâm cho kế hoạch này.</p>}
              </div>
            </section>
          </div>

          <StudyModal
            open={overviewModal === "goal"}
            onClose={() => setOverviewModal(null)}
            title="Chỉnh sửa mục tiêu & lịch học"
            size="lg"
            busy={busy}
            footer={goalDraft && (
              <div className={styles.modalFooterRow}>
                {draft.revision !== null && (
                  <button type="button" className={styles.danger} disabled={busy} onClick={() => { setOverviewModal(null); void remove(); }}>
                    Xóa kế hoạch
                  </button>
                )}
                <button type="button" disabled={busy} onClick={() => setOverviewModal(null)}>Hủy</button>
                <button type="button" className={styles.primary} disabled={busy} onClick={() => void saveGoalModal()}>
                  {busy ? "Đang lưu…" : "Lưu thay đổi"}
                </button>
              </div>
            )}
          >
            {goalDraft && (
              <div className={styles.modalForm}>
                <label>Môn học
                  <select
                    value={goalDraft.subject}
                    disabled={content.attempts.length > 0 || busy}
                    onChange={event => {
                      const nextSubject = event.target.value as Content["subject"];
                      const nextTopic = draft.mode === "self" ? subjectChapterTopics(nextSubject)[0].topic : goalDraft.topic;
                      setGoalDraft(current => current && { ...current, subject: nextSubject, topic: nextTopic });
                    }}
                  >
                    {Object.entries(subjects).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
                  </select>
                </label>
                {draft.mode === "self" ? (
                  <label>Chương muốn học
                    <select
                      value={goalSelectedChapter ? goalSelectedChapter.topic : ""}
                      onChange={event => setGoalDraft(current => current && { ...current, topic: event.target.value })}
                    >
                      {!goalSelectedChapter && <option value="" disabled>Chọn một chương môn {subjects[goalDraft.subject]}...</option>}
                      {goalChapterOptions.map(chapter => <option key={chapter.id} value={chapter.topic}>{chapter.topic}</option>)}
                    </select>
                  </label>
                ) : (
                  <label>Chủ đề
                    <input maxLength={120} value={goalDraft.topic} onChange={event => setGoalDraft(current => current && { ...current, topic: event.target.value })} />
                  </label>
                )}
                <label>Mục tiêu
                  <textarea maxLength={400} rows={3} value={goalDraft.goal} onChange={event => setGoalDraft(current => current && { ...current, goal: event.target.value })} />
                </label>
                <label>Nhịp học hoặc thời gian dự kiến
                  <input maxLength={300} value={goalDraft.schedule} onChange={event => setGoalDraft(current => current && { ...current, schedule: event.target.value })} />
                </label>
                <div className={styles.chips} role="group" aria-label="Chọn nhanh nhịp học">
                  {paceOptions.map(pace => (
                    <button type="button" key={pace} aria-pressed={goalDraft.schedule === pace}
                      onClick={() => setGoalDraft(current => current && { ...current, schedule: pace })}>
                      {pace}
                    </button>
                  ))}
                </div>
                <label>Ngày ôn lại
                  <input type="date" value={goalDraft.review} onChange={event => setGoalDraft(current => current && { ...current, review: event.target.value })} />
                </label>
                {overviewError && <p className={styles.alertBox} role="alert">{overviewError}</p>}
              </div>
            )}
          </StudyModal>

          <StudyModal
            open={overviewModal === "docs"}
            onClose={() => setOverviewModal(null)}
            title="Chọn tài liệu nguồn"
            subtitle="Tối đa 5 tài liệu đã sẵn sàng cho mỗi kế hoạch."
            size="lg"
            busy={busy}
            footer={
              <div className={styles.modalFooterRow}>
                <button type="button" disabled={busy} onClick={() => setOverviewModal(null)}>Hủy</button>
                <button type="button" className={styles.primary} disabled={busy} onClick={() => void saveDocsModal()}>
                  {busy ? "Đang lưu…" : "Lưu tài liệu"}
                </button>
              </div>
            }
          >
            <div className={styles.modalForm}>
              {renderSourcePicker(docsDraft, setDocsDraft, content.subject)}
              {overviewError && <p className={styles.alertBox} role="alert">{overviewError}</p>}
            </div>
          </StudyModal>

          <StudyModal
            open={overviewModal === "assessment"}
            onClose={() => setOverviewModal(null)}
            title="Cập nhật tự đánh giá"
            size="md"
            busy={busy}
            footer={
              <div className={styles.modalFooterRow}>
                <button type="button" disabled={busy} onClick={() => setOverviewModal(null)}>Hủy</button>
                <button type="button" className={styles.primary} disabled={busy} onClick={() => void saveAssessmentModal()}>
                  {busy ? "Đang lưu…" : "Lưu đánh giá"}
                </button>
              </div>
            }
          >
            <div className={styles.modalForm}>
              <label>Nội dung đã nắm vững và phần cần ôn thêm
                <textarea maxLength={400} rows={5} value={assessmentDraft}
                  placeholder="Ví dụ: Đã nhớ công thức đạo hàm cơ bản, cần luyện thêm bài quy tắc dây chuyền..."
                  onChange={event => setAssessmentDraft(event.target.value)} />
              </label>
              <span className={styles.meta}>{assessmentDraft.length}/400 ký tự</span>
              {overviewError && <p className={styles.alertBox} role="alert">{overviewError}</p>}
            </div>
          </StudyModal>

          <StudyModal
            open={noteModal !== null}
            onClose={() => setNoteModal(null)}
            title={noteModal?.index === null ? "Thêm ghi chú mới" : "Chỉnh sửa ghi chú"}
            subtitle={`Tối đa ${MAX_NOTE_LENGTH} ký tự · Hỗ trợ Markdown và công thức KaTeX ($...$, $$...$$).`}
            size="lg"
            busy={busy || noteAiBusy}
            footer={
              <div className={styles.modalFooterRow}>
                {noteAiBusy ? (
                  <button type="button" onClick={() => void stopPolishNote()}>Dừng AI</button>
                ) : (
                  <button type="button" disabled={busy || !noteText.trim()} onClick={() => void runPolishNote()}>
                    Chuốt bằng AI
                  </button>
                )}
                <button type="button" disabled={busy || noteAiBusy} onClick={() => setNotePreview(value => !value)}>
                  {notePreview ? "Quay lại soạn" : "Xem trước"}
                </button>
                <button type="button" disabled={busy || noteAiBusy} onClick={() => setNoteModal(null)}>Hủy</button>
                <button type="button" className={styles.primary} disabled={busy || noteAiBusy || !noteText.trim()} onClick={() => void saveNoteModal()}>
                  {busy ? "Đang lưu…" : "Lưu ghi chú"}
                </button>
              </div>
            }
          >
            <div className={styles.modalForm}>
              {notePreview ? (
                <div className={styles.summaryPreview}>
                  {noteText.trim()
                    ? <Markdown content={noteText} chatMath />
                    : <p className={styles.meta}>Chưa có nội dung để xem trước.</p>}
                </div>
              ) : (
                <label>Nội dung ghi chú
                  <textarea
                    maxLength={MAX_NOTE_LENGTH}
                    rows={6}
                    disabled={busy || noteAiBusy}
                    value={noteText}
                    placeholder="Ghi lại định lý, công thức quan trọng hoặc lưu ý khi làm bài..."
                    onChange={event => setNoteText(event.target.value)}
                  />
                </label>
              )}
              <span className={styles.meta}>{noteText.length}/{MAX_NOTE_LENGTH} ký tự</span>

              {noteAiBusy && <p className={styles.modalNotice} role="status">AI đang chuốt lại cấu trúc và công thức KaTeX…</p>}

              {notePolishDraft && (
                <div className={styles.aiReviewBox} role="region" aria-label="Bản chuốt đề xuất từ AI">
                  <strong>Bản chuốt đề xuất (chưa ghi đè bản gốc)</strong>
                  <div className={styles.aiReviewContent}>
                    <Markdown content={notePolishDraft} chatMath />
                  </div>
                  <div className={styles.actions}>
                    <button
                      type="button"
                      className={styles.primary}
                      onClick={() => { setNoteText(notePolishDraft); setNotePolishDraft(""); }}
                    >
                      Áp dụng bản chuốt
                    </button>
                    <button type="button" onClick={() => setNotePolishDraft("")}>Bỏ qua</button>
                  </div>
                </div>
              )}

              <div className={styles.noteSourceGrid}>
                <label>Gắn nhanh tài liệu (tùy chọn)
                  <select value={noteDocId} disabled={busy || noteAiBusy} onChange={event => { setNoteDocId(event.target.value); if (event.target.value) setNoteSource(""); }}>
                    <option value="">Không gắn tài liệu</option>
                    {noteSourceOptions.map(item => <option key={item.id} value={item.id}>
                      {content.documents.includes(item.id) ? "[Trong kế hoạch] " : ""}{item.name}
                    </option>)}
                  </select>
                </label>
                <label>Hoặc dán liên kết đoạn trích dẫn (tùy chọn)
                  <input value={noteSource} disabled={busy || noteAiBusy} placeholder="/study/documents/...?chunk=..."
                    onChange={event => { setNoteSource(event.target.value); if (event.target.value.trim()) setNoteDocId(""); }} />
                </label>
              </div>
              {noteError && <p className={styles.alertBox} role="alert">{noteError}</p>}
            </div>
          </StudyModal>

          <StudyModal
            open={aiNotesOpen}
            onClose={() => setAiNotesOpen(false)}
            title="AI gợi ý ghi chú trọng tâm"
            subtitle={`Còn trống ${remainingNoteSlots}/${MAX_PLAN_NOTES} ghi chú. Duyệt hoặc chỉnh sửa trước khi thêm vào kế hoạch.`}
            size="lg"
            busy={busy || aiNoteBusy}
            footer={
              <div className={styles.modalFooterRow}>
                {aiNoteBusy && <button type="button" onClick={() => void stopExtractNotes()}>Dừng AI</button>}
                <button type="button" disabled={busy || aiNoteBusy} onClick={() => setAiNotesOpen(false)}>Đóng</button>
                {aiNoteDrafts.length > 0 && (
                  <button
                    type="button"
                    className={styles.primary}
                    disabled={busy || aiNoteBusy || selectedAiDraftCount === 0}
                    onClick={() => void saveExtractedNotes()}
                  >
                    {busy ? "Đang thêm…" : `Thêm ${Math.min(selectedAiDraftCount, remainingNoteSlots)} ghi chú đã chọn`}
                  </button>
                )}
              </div>
            }
          >
            <div className={styles.modalForm}>
              <div className={styles.aiControlsRow}>
                <label>Chủ đề hoặc mục cần trích xuất
                  <input
                    maxLength={200}
                    disabled={busy || aiNoteBusy}
                    value={aiNoteScope}
                    placeholder="Ví dụ: Quy tắc đạo hàm và các dạng bất định"
                    onChange={event => setAiNoteScope(event.target.value)}
                  />
                </label>
                <label>Số ghi chú
                  <select
                    value={aiNoteCount}
                    disabled={busy || aiNoteBusy}
                    onChange={event => setAiNoteCount(Number(event.target.value))}
                  >
                    {[3, 4, 5].map(num => (
                      <option key={num} value={num} disabled={num > remainingNoteSlots}>
                        {num} ghi chú
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {readyPlanDocuments.length > 0 && (
                <label className={styles.inlineToggle}>
                  <input
                    type="checkbox"
                    checked={aiUseDocs}
                    disabled={busy || aiNoteBusy}
                    onChange={event => setAiUseDocs(event.target.checked)}
                  />
                  <span>Bám sát {readyPlanDocuments.length} tài liệu đã lưu trong kế hoạch</span>
                </label>
              )}
              <div className={styles.actions}>
                <button
                  type="button"
                  className={styles.primary}
                  disabled={busy || aiNoteBusy || !aiNoteScope.trim() || remainingNoteSlots === 0}
                  onClick={() => void runExtractNotes()}
                >
                  {aiNoteDrafts.length > 0 ? "Tạo lại gợi ý" : "Tạo gợi ý ghi chú"}
                </button>
              </div>
              {aiNoteBusy && <p className={styles.modalNotice} role="status">AI đang tổng hợp ghi chú trọng tâm…</p>}
              {aiNoteError && <p className={styles.alertBox} role="alert">{aiNoteError}</p>}

              {aiNoteDrafts.length > 0 && (
                <ul className={styles.aiDraftList}>
                  {aiNoteDrafts.map((item, idx) => (
                    <li key={item.id} className={styles.aiDraftItem} data-off={!item.selected || undefined}>
                      <label className={styles.inlineToggle}>
                        <input
                          type="checkbox"
                          checked={item.selected}
                          onChange={event => setAiNoteDrafts(current => current.map(entry =>
                            entry.id === item.id ? { ...entry, selected: event.target.checked } : entry))}
                        />
                        <span>Ghi chú đề xuất {idx + 1}</span>
                      </label>
                      <textarea
                        maxLength={MAX_NOTE_LENGTH}
                        rows={4}
                        value={item.text}
                        onChange={event => setAiNoteDrafts(current => current.map(entry =>
                          entry.id === item.id ? { ...entry, text: event.target.value } : entry))}
                      />
                      <details className={styles.aiDraftPreview}>
                        <summary>Xem trước Markdown / KaTeX</summary>
                        <div className={styles.aiReviewContent}>
                          <Markdown content={item.text} chatMath />
                        </div>
                      </details>
                      {item.text.trim() && (
                        <div className={styles.actions}>
                          <button
                            type="button"
                            onClick={() => {
                              setAiNotesOpen(false);
                              onAsk(
                                readyPlanDocuments,
                                content.topic,
                                content.subject,
                                buildNoteTutorPrompt(item.text, content.topic, subjects[content.subject], readyPlanDocuments.length > 0),
                              );
                            }}
                          >
                            Tự kiểm tra 30s về ghi chú này
                          </button>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </StudyModal>

          <StudyModal
            open={summaryModalOpen}
            onClose={() => setSummaryModalOpen(false)}
            title="Tóm tắt trọng tâm"
            subtitle={`Tối đa ${MAX_SUMMARY_LENGTH} ký tự · Hỗ trợ Markdown và công thức KaTeX ($...$, $$...$$).`}
            size="lg"
            busy={busy || summaryAiBusy}
            footer={
              <div className={styles.modalFooterRow}>
                {summaryAiBusy ? (
                  <button type="button" onClick={() => void stopSummarizeNotes()}>Dừng AI</button>
                ) : (
                  <button type="button" disabled={busy || content.notes.length === 0} onClick={() => void runSummarizeNotes()}>
                    Tổng hợp bằng AI
                  </button>
                )}
                <button type="button" disabled={busy || summaryAiBusy} onClick={() => setSummaryPreview(value => !value)}>
                  {summaryPreview ? "Quay lại soạn" : "Xem trước"}
                </button>
                <button type="button" disabled={busy || summaryAiBusy} onClick={() => setSummaryModalOpen(false)}>Hủy</button>
                <button type="button" className={styles.primary} disabled={busy || summaryAiBusy} onClick={() => void saveSummaryModal()}>
                  {busy ? "Đang lưu…" : "Lưu tóm tắt"}
                </button>
              </div>
            }
          >
            <div className={styles.modalForm}>
              {summaryPreview ? (
                <div className={styles.summaryPreview}>
                  {summaryDraft.trim()
                    ? <Markdown content={summaryDraft} chatMath />
                    : <p className={styles.meta}>Chưa có nội dung tóm tắt để xem trước.</p>}
                </div>
              ) : (
                <label>Nội dung tóm tắt
                  <textarea
                    maxLength={MAX_SUMMARY_LENGTH}
                    rows={8}
                    disabled={busy || summaryAiBusy}
                    value={summaryDraft}
                    placeholder="Hệ thống lại các khái niệm, công thức cốt lõi và lỗi thường gặp..."
                    onChange={event => setSummaryDraft(event.target.value)}
                  />
                </label>
              )}
              <span className={styles.meta}>{summaryDraft.length}/{MAX_SUMMARY_LENGTH} ký tự</span>

              {summaryAiBusy && <p className={styles.modalNotice} role="status">AI đang tổng hợp từ {content.notes.length} ghi chú…</p>}

              {summaryAiDraft && (
                <div className={styles.aiReviewBox} role="region" aria-label="Bản tóm tắt đề xuất từ AI">
                  <strong>Bản tóm tắt đề xuất (chưa ghi đè bản hiện tại)</strong>
                  <div className={styles.aiReviewContent}>
                    <Markdown content={summaryAiDraft} chatMath />
                  </div>
                  <div className={styles.actions}>
                    <button
                      type="button"
                      className={styles.primary}
                      onClick={() => { setSummaryDraft(summaryAiDraft); setSummaryAiDraft(""); }}
                    >
                      Áp dụng bản tóm tắt
                    </button>
                    <button type="button" onClick={() => setSummaryAiDraft("")}>Bỏ qua</button>
                  </div>
                </div>
              )}

              {summaryError && <p className={styles.alertBox} role="alert">{summaryError}</p>}
            </div>
          </StudyModal>

          <StudyModal
            open={cardFromNote !== null}
            onClose={() => setCardFromNote(null)}
            title="Tạo thẻ ôn từ ghi chú"
            subtitle="Bạn có thể chỉnh trực tiếp hoặc nhờ AI rút gọn thành câu hỏi - đáp án."
            size="md"
            busy={cardSaving || cardAiBusy}
            footer={
              <div className={styles.modalFooterRow}>
                {cardAiBusy ? (
                  <button type="button" onClick={() => void stopCardAi()}>Dừng AI</button>
                ) : (
                  <button type="button" disabled={cardSaving || !cardFromNote} onClick={() => void draftCardWithAi()}>
                    Soạn thẻ bằng AI
                  </button>
                )}
                <button type="button" disabled={cardSaving || cardAiBusy} onClick={() => setCardFromNote(null)}>Hủy</button>
                <button
                  type="button"
                  className={styles.primary}
                  disabled={cardSaving || cardAiBusy || draft.revision === null || !cardFront.trim() || !cardBack.trim()}
                  onClick={() => void saveCardFromNote()}
                >
                  {cardSaving ? "Đang lưu…" : "Lưu thẻ ôn"}
                </button>
              </div>
            }
          >
            <div className={styles.modalForm}>
              {draft.revision === null && (
                <p className={styles.modalNotice}>Hãy lưu kế hoạch trước khi thêm thẻ vào bộ thẻ.</p>
              )}
              <label>Mặt trước (câu hỏi)
                <textarea maxLength={500} rows={3} disabled={cardSaving || cardAiBusy} value={cardFront}
                  onChange={event => setCardFront(event.target.value)} />
              </label>
              <label>Mặt sau (đáp án)
                <textarea maxLength={1000} rows={4} disabled={cardSaving || cardAiBusy} value={cardBack}
                  onChange={event => setCardBack(event.target.value)} />
              </label>
              {cardAiBusy && <p className={styles.modalNotice} role="status">AI đang soạn thẻ ghi nhớ…</p>}
              {cardError && <p className={styles.alertBox} role="alert">{cardError}</p>}
            </div>
          </StudyModal>

          <FeynmanModal
            open={feynmanOpen}
            onClose={() => setFeynmanOpen(false)}
            topic={content.topic}
            subject={content.subject}
            documentIds={readyPlanDocuments}
            onAskTutor={(prompt) => onAsk(content.documents, content.topic, content.subject, prompt)}
          />

          <DocumentMindMapModal
            open={mindMapOpen}
            onClose={() => setMindMapOpen(false)}
            defaultTopic={content.topic.trim() || subjects[content.subject]}
            documentIds={readyPlanDocuments}
            subject={content.subject}
            onAskNode={(prompt) => onAsk(content.documents, content.topic, content.subject, prompt)}
            onQuotaChanged={onQuotaChanged}
          />
        </div>}

        {draft && content && lesson && step === null && mode === "guided" && <form onSubmit={save}>
          <fieldset disabled={busy}>
            <legend>Mục tiêu và lịch học</legend>
            {subjectFields}
            {scheduleFields}
          </fieldset>
          <fieldset disabled={busy}>
            <legend>Tài liệu nguồn</legend>
            {renderSourcePicker(content.documents, ids => edit("documents", ids), content.subject)}
            <button type="button" onClick={() => onAsk(content.documents, lesson.title, content.subject)}>
              Hỏi trợ giảng theo nội dung này
            </button>
          </fieldset>
          <fieldset disabled={busy}>
            <legend>Bài học theo thứ tự</legend>
            <p>Đã đạt {progress}/3 bài. Trả lời đúng để mở bài tiếp theo.</p>
            <nav aria-label="Bài học">{course?.map((item, index) => <button type="button" key={item.title}
              aria-pressed={index === lessonIndex} disabled={index > progress}
              onClick={() => setLessonIndex(index)}>{item.title}</button>)}</nav>
            <p>{lesson.explanation}</p><p>{lesson.practice}</p><strong>{lesson.question}</strong>
            <div>{lesson.options.map((answer, index) => <button type="button" key={answer}
              onClick={() => edit("attempts", recordAttempt(content, lessonIndex, index))}>{answer}</button>)}</div>
            {attempt && <p role="status">{attempt.answer === lesson.correct ? "Trả lời đúng." : "Chưa đúng. Đọc lại phần giải thích và thử lại."}</p>}
            <details><summary>Lịch sử tự kiểm tra</summary><ol>{content.attempts.map((item, index) =>
              <li key={index}>{course?.[item.lesson].title} · {item.answer === course?.[item.lesson].correct ? "Đúng" : "Cần ôn"} · {new Date(item.date).toLocaleString("vi-VN")}</li>)}</ol></details>
          </fieldset>
          <fieldset disabled={busy}>
            <legend>Đánh giá và điều chỉnh</legend>
            <label>Mức đạt mục tiêu và nội dung cần ôn <textarea maxLength={400} value={content.assessment}
              onChange={event => edit("assessment", event.target.value)} /></label>
          </fieldset>
          {payloadBytes > MAX_PLAN_JSON_BYTES && <p role="alert">Kế hoạch vượt giới hạn lưu 96 KB. Hãy rút ngắn ghi chú, tóm tắt hoặc thẻ ghi nhớ.</p>}
          <div className={styles.actions}>
            <button className={styles.primary} disabled={busy || payloadBytes > MAX_PLAN_JSON_BYTES} type="submit">{busy ? "Đang lưu…" : "Lưu kế hoạch"}</button>
            {draft.revision !== null && <button type="button" className={styles.danger} disabled={busy} onClick={remove}>Xóa kế hoạch</button>}
          </div>
        </form>}
      </div>
    </div>}
  </section>;
}
