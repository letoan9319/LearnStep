"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { QuizItem } from "@/core/course";
import {
  cardPrompt,
  parseCards,
  parseQuiz,
  practiceScore,
  quizPrompt,
  STUDY_DIFFICULTIES,
  studyDifficultyLabels,
  type GeneratedCard,
  type PracticeItem,
  type StudyDifficulty,
} from "@/core/self-study-ai";
import { mindMapPrompt, parseMindMap, readMindMapPayload } from "@/core/mindmap";
import { exportCardsToAnkiCsv, safeExportSlug, triggerTextDownload } from "@/core/study-export";
import type { StudioItem, StudioItemKind } from "@/core/types";
import { subjects, type Subject } from "@/core/validation";
import { FlashcardBoard, type FlashcardItem } from "./flashcard-board";
import { Markdown } from "./markdown";
import { MindMapViewer } from "./mindmap-viewer";
import { StudyModal } from "./study-modal";
import { StudioVideoPlayer } from "./studio-video-player";
import { GenerationCancelled, generateWithTutor, stopGeneration } from "./tutor-generation";
import { useBackLayer } from "./back-layer";
import { BACK_LEVEL } from "@/core/back-stack";
import styles from "./study-studio.module.css";

export const MAX_STUDIO_CARDS = 50;
export const FLASHCARD_PRESETS = [10, 20, 30, 50] as const;
const FLASHCARD_BATCH_SIZE = 50;
const BURST_PACING_MS = 5500;

function normalizeFrontKey(front: string): string {
  return front.toLowerCase().replace(/\s+/g, " ").trim();
}

async function waitForNextBatch(ms: number, isCancelled: () => boolean): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (isCancelled()) throw new GenerationCancelled("Đã dừng.");
    await new Promise((resolve) => setTimeout(resolve, Math.min(250, Math.max(0, deadline - Date.now()))));
  }
}

const VIENEU_VOICES = [
  { value: "", label: "Mặc định (VieNeu)" },
  { value: "Trúc Ly", label: "Trúc Ly" },
  { value: "Ngọc Huyền", label: "Ngọc Huyền" },
  { value: "Vĩnh", label: "Vĩnh" },
  { value: "Bình", label: "Bình" },
] as const;

const STUDIO_QUALITIES = [
  { value: "m", label: "720p (Cân bằng)" },
  { value: "h", label: "1080p (Cao)" },
  { value: "l", label: "480p (Nhanh)" },
] as const;

const STUDIO_THEMES = [
  { value: "dark", label: "Nền tối" },
  { value: "light", label: "Nền sáng" },
] as const;

type StoredQuizScore = {
  correct: number;
  total: number;
  answers: (number | null)[];
  updatedAt: string;
};

async function callStudio<T>(path: string, method: "GET" | "POST" | "DELETE" = "GET", body?: unknown): Promise<T> {
  const response = await fetch(`/api/${path}`, {
    method,
    headers: method === "GET" ? undefined : { "Content-Type": "application/json" },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(20_000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || "Không thể hoàn thành yêu cầu Studio. Hãy thử lại.");
  }
  return data as T;
}

export function formatDuration(seconds: number | null): string | null {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return null;
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function formatShortDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat("vi-VN", {
      day: "2-digit",
      month: "2-digit",
      timeZone: "Asia/Ho_Chi_Minh",
    }).format(new Date(iso));
  } catch {
    return "";
  }
}

export function readFlashcards(payload: Record<string, unknown> | null | undefined): FlashcardItem[] {
  const raw = Array.isArray(payload?.cards) ? payload.cards : [];
  const items: FlashcardItem[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i];
    if (!entry || typeof entry !== "object") continue;
    const candidate = entry as Record<string, unknown>;
    const front = typeof candidate.front === "string" ? candidate.front.trim() : "";
    const back = typeof candidate.back === "string" ? candidate.back.trim() : "";
    if (!front || !back) continue;
    items.push({
      id: typeof candidate.id === "string" && candidate.id ? candidate.id : `card-${i}`,
      front,
      back,
    });
  }
  return items;
}

export function readQuizPayload(payload: Record<string, unknown> | null | undefined): {
  items: QuizItem[];
  lastScore: StoredQuizScore | null;
} {
  const rawItems = Array.isArray(payload?.items) ? payload.items : [];
  const items: QuizItem[] = [];
  for (const entry of rawItems) {
    if (!entry || typeof entry !== "object") continue;
    const candidate = entry as Record<string, unknown>;
    const question = typeof candidate.question === "string" ? candidate.question.trim() : "";
    const options = Array.isArray(candidate.options)
      ? candidate.options.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      : [];
    const correct = typeof candidate.correct === "number" && Number.isInteger(candidate.correct) ? candidate.correct : -1;
    if (!question || options.length < 2 || correct < 0 || correct >= options.length) continue;
    items.push({
      question,
      options,
      correct,
      ...(typeof candidate.explanation === "string" && candidate.explanation ? { explanation: candidate.explanation } : {}),
    });
  }

  let lastScore: StoredQuizScore | null = null;
  const rawScore = payload?.lastScore;
  if (rawScore && typeof rawScore === "object") {
    const s = rawScore as Record<string, unknown>;
    if (typeof s.correct === "number" && typeof s.total === "number" && Array.isArray(s.answers)) {
      lastScore = {
        correct: s.correct,
        total: s.total,
        answers: s.answers.map((ans) => (typeof ans === "number" ? ans : null)),
        updatedAt: typeof s.updatedAt === "string" ? s.updatedAt : "",
      };
    }
  }
  return { items, lastScore };
}

export function buildStudioTitle(kind: StudioItemKind, topic: string): string {
  const clean = topic.trim().replace(/\s+/g, " ");
  const prefix =
    kind === "video"
      ? "Video"
      : kind === "flashcards"
        ? "Thẻ ghi nhớ"
        : kind === "mindmap"
          ? "Sơ đồ tư duy"
          : "Bài kiểm tra";
  const maxBody = 120;
  const snippet = clean.length > maxBody ? `${clean.slice(0, maxBody - 1).trimEnd()}…` : clean;
  return `${prefix}: ${snippet}`.slice(0, 180);
}

function KindIcon({ kind }: { kind: StudioItemKind }) {
  if (kind === "video") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="5" width="14" height="14" rx="2.5" />
        <path d="m17 10 4-2.5v9L17 14Z" />
      </svg>
    );
  }
  if (kind === "flashcards") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
        <rect x="4" y="6" width="14" height="13" rx="2.5" />
        <path d="M8 3h10a2 2 0 0 1 2 2v11" />
      </svg>
    );
  }
  if (kind === "mindmap") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="6" cy="12" r="2.2" />
        <circle cx="18" cy="6" r="2.2" />
        <circle cx="18" cy="12" r="2.2" />
        <circle cx="18" cy="18" r="2.2" />
        <path d="M8.2 12H15.8M11 12c2 0 1.8-6 4.8-6M11 12c2 0 1.8 6 4.8 6" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="M9.5 9.2a2.5 2.5 0 0 1 4.6 1.3c0 1.4-2.1 1.9-2.1 3" />
      <circle cx="12" cy="17" r="0.8" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function StudyStudio({
  conversationId,
  temporary,
  selectedDocuments,
  chatSubject,
  defaultTopic,
  workerOnline,
  localWorkerOnline,
  onQuotaChanged,
  onCollapse,
  onAskNode,
  initialItems,
  initialDrawer = null,
  initialViewerItem = null,
}: {
  conversationId: string | null;
  temporary: boolean;
  selectedDocuments: string[];
  chatSubject: Subject | "";
  defaultTopic: string;
  workerOnline: boolean;
  localWorkerOnline?: boolean;
  quotaBlocked: boolean;
  onQuotaChanged: () => void;
  onCollapse: () => void;
  onAskNode?: (prompt: string, subject: Subject | "") => void;
  initialItems?: StudioItem[];
  initialDrawer?: StudioItemKind | null;
  initialViewerItem?: StudioItem | null;
}) {
  const effectiveLocalOnline = localWorkerOnline ?? workerOnline;
  const [items, setItems] = useState<StudioItem[]>(() => initialItems ?? []);
  const [loading, setLoading] = useState(() => initialItems === undefined);
  const [listError, setListError] = useState("");
  const [activeDrawer, setActiveDrawer] = useState<StudioItemKind | null>(initialDrawer);
  const [topic, setTopic] = useState(defaultTopic);
  const [topicTouched, setTopicTouched] = useState(false);
  const [subject, setSubject] = useState<Subject | "">(chatSubject);
  const [quality, setQuality] = useState<"l" | "m" | "h">("m");
  const [videoTheme, setVideoTheme] = useState<"dark" | "light">("dark");
  const [voice, setVoice] = useState("");
  const [cardCountInput, setCardCountInput] = useState("10");
  const [quizCount, setQuizCount] = useState(5);
  const [difficulty, setDifficulty] = useState<StudyDifficulty>("medium");
  const [drawerError, setDrawerError] = useState("");
  const [submittingVideo, setSubmittingVideo] = useState(false);
  const [runningTutor, setRunningTutor] = useState<{
    kind: "flashcards" | "quiz" | "mindmap";
    startedAt: number;
    jobId: string | null;
    drafted: number;
    completedCount: number;
    targetCount: number;
    retrying: boolean;
  } | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyItemId, setBusyItemId] = useState<string | null>(null);

  const [viewerItem, setViewerItem] = useState<StudioItem | null>(initialViewerItem);
  useBackLayer(viewerItem !== null, BACK_LEVEL.dialog, () => setViewerItem(null));
  const [cardIndex, setCardIndex] = useState(0);
  const [cardFlipped, setCardFlipped] = useState(false);
  const [quizAnswers, setQuizAnswers] = useState<(number | null)[]>(() => {
    if (initialViewerItem?.kind === "quiz") {
      const { items: qItems, lastScore } = readQuizPayload(initialViewerItem.payload);
      if (lastScore && lastScore.answers.length === qItems.length) return lastScore.answers;
      return qItems.map(() => null);
    }
    return [];
  });
  const [quizSubmitted, setQuizSubmitted] = useState(() => {
    if (initialViewerItem?.kind === "quiz") {
      const { items: qItems, lastScore } = readQuizPayload(initialViewerItem.payload);
      return Boolean(lastScore && lastScore.answers.length === qItems.length);
    }
    return false;
  });
  const [savingQuiz, setSavingQuiz] = useState(false);
  const [videoSelfCheck, setVideoSelfCheck] = useState<"got_it" | "fuzzy" | null>(null);

  const tutorCancelled = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      tutorCancelled.current = true;
    };
  }, []);

  useEffect(() => {
    setSubject(chatSubject);
  }, [chatSubject]);

  useEffect(() => {
    if (!topicTouched) setTopic(defaultTopic);
  }, [defaultTopic, topicTouched]);

  useEffect(() => {
    setTopicTouched(false);
    setConfirmDeleteId(null);
  }, [conversationId, temporary]);

  useEffect(() => {
    if (!runningTutor) return;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [runningTutor]);

  const queryPath = !temporary && conversationId ? `studio?conversation=${conversationId}` : "studio";

  const loadItems = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const next = await callStudio<StudioItem[]>(queryPath);
      if (!mounted.current) return;
      setItems(next);
      setListError("");
    } catch (reason) {
      if (!mounted.current) return;
      if (!quiet) {
        setListError(reason instanceof Error ? reason.message : "Không thể tải danh sách Studio.");
      }
    } finally {
      if (mounted.current && !quiet) setLoading(false);
    }
  }, [queryPath]);

  useEffect(() => {
    void loadItems(false);
  }, [loadItems]);

  const hasActiveVideo = items.some(
    (item) => item.kind === "video" && (item.status === "queued" || item.status === "running"),
  );

  useEffect(() => {
    if (!hasActiveVideo) return;
    const timer = setInterval(() => {
      void loadItems(true);
    }, 4000);
    return () => clearInterval(timer);
  }, [hasActiveVideo, loadItems]);

  useEffect(() => {
    if (!viewerItem) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setViewerItem(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [viewerItem]);

  function openDrawer(kind: StudioItemKind) {
    if (runningTutor || submittingVideo) return;
    setDrawerError("");
    if (activeDrawer === kind) {
      setActiveDrawer(null);
      return;
    }
    if (!topic.trim() && defaultTopic) {
      setTopic(defaultTopic);
      setTopicTouched(false);
    }
    setActiveDrawer(kind);
  }

  function openViewer(item: StudioItem) {
    if (item.status !== "ready") return;
    setViewerItem(item);
    setCardIndex(0);
    setCardFlipped(false);
    setVideoSelfCheck(null);
    if (item.kind === "quiz") {
      const { items: quizItems, lastScore } = readQuizPayload(item.payload);
      if (lastScore && lastScore.answers.length === quizItems.length) {
        setQuizAnswers(lastScore.answers);
        setQuizSubmitted(true);
      } else {
        setQuizAnswers(quizItems.map(() => null));
        setQuizSubmitted(false);
      }
    }
  }

  async function handleGenerateVideo() {
    const cleanTopic = topic.trim();
    if (!cleanTopic || submittingVideo || hasActiveVideo || !effectiveLocalOnline) return;
    setSubmittingVideo(true);
    setDrawerError("");
    try {
      const created = await callStudio<StudioItem>("studio/video", "POST", {
        conversationId: !temporary && conversationId ? conversationId : null,
        topic: cleanTopic,
        title: buildStudioTitle("video", cleanTopic),
        subject: subject || null,
        documentIds: selectedDocuments,
        quality,
        theme: videoTheme,
        voice: voice || null,
        key: crypto.randomUUID(),
      });
      if (!mounted.current) return;
      setItems((current) => [created, ...current.filter((item) => item.id !== created.id)]);
      setActiveDrawer(null);
    } catch (reason) {
      if (!mounted.current) return;
      setDrawerError(reason instanceof Error ? reason.message : "Không thể xếp hàng tạo video.");
    } finally {
      onQuotaChanged();
      if (mounted.current) setSubmittingVideo(false);
    }
  }

  function resolveCardTarget(): number {
    const parsed = Number(cardCountInput);
    if (!Number.isFinite(parsed) || parsed < 1) return 10;
    return Math.min(MAX_STUDIO_CARDS, Math.max(1, Math.round(parsed)));
  }

  async function handleGenerateTutor(kind: "flashcards" | "quiz" | "mindmap") {
    const cleanTopic = topic.trim();
    if (!cleanTopic || runningTutor || !workerOnline) return;
    const target = kind === "flashcards" ? resolveCardTarget() : kind === "quiz" ? quizCount : 1;
    if (kind === "flashcards") setCardCountInput(String(target));
    const startedAt = Date.now();
    tutorCancelled.current = false;
    setDrawerError("");
    setNowMs(startedAt);
    setRunningTutor({
      kind,
      startedAt,
      jobId: null,
      drafted: 0,
      completedCount: 0,
      targetCount: target,
      retrying: false,
    });
    try {
      const withDocuments = selectedDocuments.length > 0;
      if (kind === "flashcards") {
        const collected: GeneratedCard[] = [];
        const seenFronts = new Set<string>();
        const maxRounds = 2;

        for (let round = 0; round < maxRounds && collected.length < target; round += 1) {
          if (round > 0) {
            setRunningTutor((current) => current && {
              ...current,
              jobId: null,
              drafted: 0,
              completedCount: collected.length,
              retrying: false,
            });
            await waitForNextBatch(BURST_PACING_MS, () => tutorCancelled.current);
          }

          const needed = target - collected.length;
          const batchGoal = Math.min(FLASHCARD_BATCH_SIZE, needed);
          const question = cardPrompt(
            cleanTopic,
            subject,
            batchGoal,
            withDocuments,
            collected.map((item) => item.front),
            difficulty,
          );
          const answer = await generateWithTutor({
            question,
            documentIds: selectedDocuments,
            subject: withDocuments || !subject ? undefined : subject,
            structured: true,
            onJob: (jobId) => setRunningTutor((current) => current && { ...current, jobId }),
            onPartial: (content) => setRunningTutor((current) => {
              if (!current) return current;
              const partials = parseCards(content, needed);
              let fresh = 0;
              for (const entry of partials) {
                if (!seenFronts.has(normalizeFrontKey(entry.front))) fresh += 1;
              }
              return { ...current, drafted: Math.min(needed, fresh) };
            }),
            onStatus: (status) => setRunningTutor((current) => current && {
              ...current,
              retrying: status === "interrupted",
            }),
            isCancelled: () => tutorCancelled.current,
          });

          const batchCards = parseCards(answer.content, needed);
          let addedThisRound = 0;
          for (const card of batchCards) {
            const key = normalizeFrontKey(card.front);
            if (!key || seenFronts.has(key)) continue;
            seenFronts.add(key);
            collected.push(card);
            addedThisRound += 1;
            if (collected.length >= target) break;
          }

          if (addedThisRound === 0 || collected.length === 0) break;
        }

        if (!collected.length) {
          throw new Error("AI chưa trả về thẻ ghi nhớ hợp lệ. Hãy thử diễn đạt cụ thể hơn.");
        }

        const saved = await callStudio<StudioItem>("studio/items", "POST", {
          conversationId: !temporary && conversationId ? conversationId : null,
          kind: "flashcards",
          title: buildStudioTitle("flashcards", cleanTopic),
          topic: cleanTopic,
          subject: subject || null,
          payload: {
            difficulty,
            cards: collected.slice(0, target).map((card) => ({
              id: crypto.randomUUID(),
              front: card.front,
              back: card.back,
            })),
          },
          sourceCount: selectedDocuments.length,
          key: crypto.randomUUID(),
        });
        if (!mounted.current) return;
        setItems((current) => [saved, ...current.filter((item) => item.id !== saved.id)]);
        setActiveDrawer(null);
        openViewer(saved);
      } else if (kind === "mindmap") {
        const question = mindMapPrompt(cleanTopic, subject, withDocuments);
        const answer = await generateWithTutor({
          question,
          documentIds: selectedDocuments,
          subject: withDocuments || !subject ? undefined : subject,
          structured: true,
          onJob: (jobId) => setRunningTutor((current) => current && { ...current, jobId }),
          onStatus: (status) => setRunningTutor((current) => current && {
            ...current,
            retrying: status === "interrupted",
          }),
          isCancelled: () => tutorCancelled.current,
        });
        const parsed = parseMindMap(answer.content, cleanTopic);
        if (!parsed) {
          throw new Error("AI chưa trả về sơ đồ tư duy đúng định dạng. Hãy thử diễn đạt cụ thể hơn.");
        }
        const saved = await callStudio<StudioItem>("studio/items", "POST", {
          conversationId: !temporary && conversationId ? conversationId : null,
          kind: "mindmap",
          title: buildStudioTitle("mindmap", cleanTopic),
          topic: cleanTopic,
          subject: subject || null,
          payload: { mindmap: parsed },
          sourceCount: selectedDocuments.length,
          key: crypto.randomUUID(),
        });
        if (!mounted.current) return;
        setItems((current) => [saved, ...current.filter((item) => item.id !== saved.id)]);
        setActiveDrawer(null);
        openViewer(saved);
      } else {
        const question = quizPrompt(cleanTopic, subject, target, withDocuments, difficulty);
        const answer = await generateWithTutor({
          question,
          documentIds: selectedDocuments,
          subject: withDocuments || !subject ? undefined : subject,
          structured: true,
          onJob: (jobId) => setRunningTutor((current) => current && { ...current, jobId }),
          onPartial: (content) => setRunningTutor((current) => current && {
            ...current,
            drafted: parseQuiz(content, target).length,
          }),
          onStatus: (status) => setRunningTutor((current) => current && {
            ...current,
            retrying: status === "interrupted",
          }),
          isCancelled: () => tutorCancelled.current,
        });
        const parsed = parseQuiz(answer.content, target);
        if (!parsed.length) {
          throw new Error("AI chưa trả về bài kiểm tra đúng định dạng. Hãy thử diễn đạt cụ thể hơn.");
        }
        const saved = await callStudio<StudioItem>("studio/items", "POST", {
          conversationId: !temporary && conversationId ? conversationId : null,
          kind: "quiz",
          title: buildStudioTitle("quiz", cleanTopic),
          topic: cleanTopic,
          subject: subject || null,
          payload: { difficulty, items: parsed, lastScore: null },
          sourceCount: selectedDocuments.length,
          key: crypto.randomUUID(),
        });
        if (!mounted.current) return;
        setItems((current) => [saved, ...current.filter((item) => item.id !== saved.id)]);
        setActiveDrawer(null);
        openViewer(saved);
      }
    } catch (reason) {
      if (!(reason instanceof GenerationCancelled) && !tutorCancelled.current && mounted.current) {
        setDrawerError(reason instanceof Error ? reason.message : "Không thể tạo nội dung Studio.");
      }
    } finally {
      onQuotaChanged();
      if (mounted.current) setRunningTutor(null);
    }
  }

  async function handleStopTutor() {
    const jobId = runningTutor?.jobId ?? null;
    tutorCancelled.current = true;
    setRunningTutor(null);
    setDrawerError("Đã dừng tạo nội dung.");
    await stopGeneration(jobId);
  }

  async function handleStopVideo(itemId: string) {
    if (busyItemId) return;
    setBusyItemId(itemId);
    setListError("");
    try {
      const updated = await callStudio<StudioItem>(`studio/${itemId}/stop`, "POST", {});
      if (!mounted.current) return;
      setItems((current) => current.map((entry) => (entry.id === itemId ? updated : entry)));
    } catch (reason) {
      if (mounted.current) {
        setListError(reason instanceof Error ? reason.message : "Không thể dừng tạo video.");
      }
    } finally {
      if (mounted.current) setBusyItemId(null);
    }
  }

  async function handleDeleteItem(itemId: string) {
    if (busyItemId) return;
    setBusyItemId(itemId);
    setListError("");
    try {
      await callStudio<{ deleted: boolean }>(`studio/${itemId}`, "DELETE", {});
      if (!mounted.current) return;
      setItems((current) => current.filter((entry) => entry.id !== itemId));
      setConfirmDeleteId(null);
      if (viewerItem?.id === itemId) setViewerItem(null);
    } catch (reason) {
      if (mounted.current) {
        setListError(reason instanceof Error ? reason.message : "Không thể xóa mục Studio.");
      }
    } finally {
      if (mounted.current) setBusyItemId(null);
    }
  }

  async function handleSubmitQuiz(item: StudioItem, quizItems: QuizItem[]) {
    if (savingQuiz || !quizItems.length) return;
    setSavingQuiz(true);
    const practiceItems: PracticeItem[] = quizItems.map((entry, idx) => ({
      ...entry,
      answer: quizAnswers[idx] ?? null,
    }));
    const score = practiceScore(practiceItems);
    const lastScore: StoredQuizScore = {
      correct: score.correct,
      total: score.total,
      answers: practiceItems.map((entry) => entry.answer),
      updatedAt: new Date().toISOString(),
    };
    setQuizSubmitted(true);
    try {
      const updated = await callStudio<StudioItem>(`studio/${item.id}/update`, "POST", {
        payload: { items: quizItems, lastScore },
      });
      if (!mounted.current) return;
      setItems((current) => current.map((entry) => (entry.id === item.id ? updated : entry)));
      setViewerItem(updated);
    } catch {
      // Keep local grading feedback visible even if saving progress fails.
    } finally {
      if (mounted.current) setSavingQuiz(false);
    }
  }

  const tutorElapsed = runningTutor ? Math.max(0, Math.round((nowMs - runningTutor.startedAt) / 1000)) : 0;

  return (
    <div className={styles.panel}>
      <header className={styles.header}>
        <div className={styles.headerTitle}>
          <h2>Studio</h2>
        </div>
        <button
          type="button"
          className={styles.collapseButton}
          aria-label="Thu gọn Studio"
          title="Thu gọn Studio"
          onClick={onCollapse}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="4" width="18" height="16" rx="3" />
            <path d="M15 4v16" />
          </svg>
        </button>
      </header>

      <div className={styles.scrollBody}>
        <div className={styles.tileGrid} role="group" aria-label="Công cụ tạo nội dung học tập">
          <button
            type="button"
            className={styles.tile}
            aria-expanded={activeDrawer === "video"}
            onClick={() => openDrawer("video")}
          >
            <span className={styles.tileBadge} data-kind="video">
              <KindIcon kind="video" />
            </span>
            <span className={styles.tileText}>
              <strong>Video giải thích</strong>
              <span>{effectiveLocalOnline ? "Video minh họa kèm giọng đọc" : "Tạm chưa khả dụng"}</span>
            </span>
          </button>

          <button
            type="button"
            className={styles.tile}
            aria-expanded={activeDrawer === "mindmap"}
            onClick={() => openDrawer("mindmap")}
          >
            <span className={styles.tileBadge} data-kind="mindmap">
              <KindIcon kind="mindmap" />
            </span>
            <span className={styles.tileText}>
              <strong>Sơ đồ tư duy</strong>
              <span>Cây kiến thức tương tác</span>
            </span>
          </button>

          <button
            type="button"
            className={styles.tile}
            aria-expanded={activeDrawer === "flashcards"}
            onClick={() => openDrawer("flashcards")}
          >
            <span className={styles.tileBadge} data-kind="flashcards">
              <KindIcon kind="flashcards" />
            </span>
            <span className={styles.tileText}>
              <strong>Thẻ ghi nhớ</strong>
              <span>Ôn công thức &amp; khái niệm</span>
            </span>
          </button>

          <button
            type="button"
            className={styles.tile}
            aria-expanded={activeDrawer === "quiz"}
            onClick={() => openDrawer("quiz")}
          >
            <span className={styles.tileBadge} data-kind="quiz">
              <KindIcon kind="quiz" />
            </span>
            <span className={styles.tileText}>
              <strong>Bài kiểm tra</strong>
              <span>Trắc nghiệm tự đánh giá</span>
            </span>
          </button>
        </div>

        <StudyModal
          open={Boolean(activeDrawer)}
          onClose={() => { setDrawerError(""); setActiveDrawer(null); }}
          title={
            activeDrawer === "video"
              ? "Tạo Video giải thích"
              : activeDrawer === "flashcards"
                ? "Tạo Thẻ ghi nhớ"
                : activeDrawer === "mindmap"
                  ? "Tạo Sơ đồ tư duy"
                  : "Tạo Bài kiểm tra"
          }
          subtitle={temporary ? "Đang ở chat tạm thời: nội dung Studio sẽ được lưu vào danh sách chung của bạn." : undefined}
          size="md"
          busy={submittingVideo || Boolean(runningTutor)}
          footer={activeDrawer && (
            <div className={styles.drawerActions}>
              {runningTutor ? (
                <button type="button" className={styles.dangerButton} onClick={() => void handleStopTutor()}>
                  Dừng
                </button>
              ) : activeDrawer === "video" ? (
                <button
                  type="button"
                  className={styles.primaryButton}
                  disabled={!topic.trim() || !effectiveLocalOnline || submittingVideo || hasActiveVideo}
                  onClick={() => void handleGenerateVideo()}
                >
                  {submittingVideo ? "Đang xếp hàng…" : "Tạo video"}
                </button>
              ) : (
                <button
                  type="button"
                  className={styles.primaryButton}
                  disabled={!topic.trim() || !workerOnline}
                  onClick={() => void handleGenerateTutor(activeDrawer)}
                >
                  {activeDrawer === "flashcards"
                    ? "Tạo thẻ ghi nhớ"
                    : activeDrawer === "mindmap"
                      ? "Tạo sơ đồ tư duy"
                      : "Tạo bài kiểm tra"}
                </button>
              )}
            </div>
          )}
        >
          {activeDrawer && (
            <section className={styles.modalDrawer} aria-label="Cấu hình tạo nội dung">
              <label className={styles.field}>
                Chủ đề hoặc câu hỏi
                <textarea
                  value={topic}
                  maxLength={500}
                  rows={3}
                  disabled={submittingVideo || Boolean(runningTutor)}
                  placeholder="Ví dụ: Ý nghĩa hình học của đạo hàm tại một điểm"
                  onChange={(event) => {
                    setTopic(event.target.value);
                    setTopicTouched(true);
                  }}
                />
              </label>

              <div className={styles.fieldRow}>
                <label className={styles.field}>
                  Môn học
                  <select
                    value={subject}
                    disabled={submittingVideo || Boolean(runningTutor)}
                    onChange={(event) => setSubject(event.target.value as Subject | "")}
                  >
                    <option value="">Tất cả môn học</option>
                    {Object.entries(subjects).map(([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ))}
                  </select>
                </label>

                {activeDrawer === "video" ? (
                  <label className={styles.field}>
                    Chất lượng video
                    <select
                      value={quality}
                      disabled={submittingVideo}
                      onChange={(event) => setQuality(event.target.value as "l" | "m" | "h")}
                    >
                      {STUDIO_QUALITIES.map((opt) => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                  </label>
                ) : activeDrawer === "flashcards" ? (
                  <div className={styles.field}>
                    <label className={styles.field}>
                      Số lượng thẻ (tối đa {MAX_STUDIO_CARDS})
                      <input
                        type="number"
                        min={1}
                        max={MAX_STUDIO_CARDS}
                        value={cardCountInput}
                        disabled={Boolean(runningTutor)}
                        onChange={(event) => {
                          const raw = event.target.value;
                          if (raw === "") {
                            setCardCountInput("");
                            return;
                          }
                          const num = Number(raw);
                          if (Number.isFinite(num)) {
                            setCardCountInput(String(Math.min(MAX_STUDIO_CARDS, Math.max(0, Math.round(num)))));
                          }
                        }}
                        onBlur={() => setCardCountInput(String(resolveCardTarget()))}
                      />
                    </label>
                    <div className={styles.presetRow} role="group" aria-label="Chọn nhanh số lượng thẻ">
                      {FLASHCARD_PRESETS.map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          className={styles.presetButton}
                          aria-pressed={resolveCardTarget() === preset}
                          disabled={Boolean(runningTutor)}
                          onClick={() => setCardCountInput(String(preset))}
                        >
                          {preset}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : activeDrawer === "quiz" ? (
                  <label className={styles.field}>
                    Số câu hỏi
                    <select
                      value={quizCount}
                      disabled={Boolean(runningTutor)}
                      onChange={(event) => setQuizCount(Number(event.target.value))}
                    >
                      {[5, 10, 15, 20].map((num) => (
                        <option key={num} value={num}>
                          {num} câu
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
              </div>

              {activeDrawer === "video" ? (
                <div className={styles.fieldRow}>
                  <label className={styles.field}>
                    Giao diện video
                    <select
                      value={videoTheme}
                      disabled={submittingVideo}
                      onChange={(event) => setVideoTheme(event.target.value as "dark" | "light")}
                    >
                      {STUDIO_THEMES.map((opt) => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                  </label>
                  <label className={styles.field}>
                    Giọng đọc
                    <select
                      value={voice}
                      disabled={submittingVideo}
                      onChange={(event) => setVoice(event.target.value)}
                    >
                      {VIENEU_VOICES.map((item) => (
                        <option key={item.value || "default"} value={item.value}>{item.label}</option>
                      ))}
                    </select>
                  </label>
                </div>
              ) : activeDrawer !== "mindmap" ? (
                <div className={styles.field}>
                  <span>Mức độ</span>
                  <div className={styles.presetRow} role="group" aria-label="Mức độ nội dung">
                    {STUDY_DIFFICULTIES.map((level) => (
                      <button
                        key={level}
                        type="button"
                        className={styles.presetButton}
                        aria-pressed={difficulty === level}
                        disabled={Boolean(runningTutor)}
                        onClick={() => setDifficulty(level)}
                      >
                        {studyDifficultyLabels[level]}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <p className={styles.drawerNote}>
                  AI sẽ sắp xếp chủ đề thành 4–6 nhánh kiến thức có thể mở rộng, xem công thức và hỏi trợ giảng trực tiếp từng nhánh.
                </p>
              )}

              {activeDrawer === "video" && !effectiveLocalOnline && (
                <p className={styles.drawerError}>
                  Tính năng tạo video hiện tạm chưa khả dụng. Vui lòng thử lại sau.
                </p>
              )}
              {activeDrawer !== "video" && !workerOnline && (
                <p className={styles.drawerError}>
                  Trợ giảng hiện chưa sẵn sàng. Vui lòng thử lại sau.
                </p>
              )}
              {activeDrawer === "video" && hasActiveVideo && (
                <p className={styles.drawerNote}>
                  Bạn đang có một video đang xử lý bên dưới. Đợi hoàn tất hoặc bấm Dừng để tạo video mới.
                </p>
              )}

              {runningTutor && (
                <p className={styles.drawerStatus} role="status">
                  {runningTutor.retrying
                    ? `Kết nối tạm gián đoạn, đang thử lại (${tutorElapsed}s)…`
                    : runningTutor.kind === "flashcards"
                      ? `Đang tạo thẻ ghi nhớ… ${Math.min(runningTutor.targetCount, runningTutor.completedCount + runningTutor.drafted)}/${runningTutor.targetCount} thẻ · ${tutorElapsed}s`
                      : runningTutor.kind === "mindmap"
                        ? `Đang dựng sơ đồ tư duy… ${tutorElapsed}s`
                        : `Đang tạo bài kiểm tra… ${tutorElapsed}s${runningTutor.drafted > 0 ? ` (${runningTutor.drafted})` : ""}`}
                </p>
              )}

              {drawerError && <p className={styles.drawerError} role="alert">{drawerError}</p>}
            </section>
          )}
        </StudyModal>

        <section className={styles.listSection} aria-label="Danh sách nội dung Studio">
          <div className={styles.listHeading}>
            <h3>Nội dung đã tạo</h3>
            <span>{items.length} mục</span>
          </div>

          {listError && <p className={styles.drawerError} role="alert">{listError}</p>}

          {loading ? (
            <div className={styles.emptyState}>
              <p>Đang tải nội dung Studio…</p>
            </div>
          ) : items.length === 0 ? (
            <div className={styles.emptyState}>
              <p>
                Chưa có nội dung nào. Chọn Video giải thích, Thẻ ghi nhớ hoặc Bài kiểm tra phía trên để tạo từ cuộc trò chuyện này.
              </p>
            </div>
          ) : (
            <ul className={styles.artifactList}>
              {items.map((item) => {
                const isVideoRunning = item.kind === "video" && (item.status === "queued" || item.status === "running");
                const isReady = item.status === "ready";
                const cardCountMeta = item.kind === "flashcards" ? readFlashcards(item.payload).length : 0;
                const mindMapMeta = item.kind === "mindmap" ? readMindMapPayload(item.payload) : null;
                const quizMeta = item.kind === "quiz" ? readQuizPayload(item.payload) : null;
                const videoDuration = item.kind === "video" ? formatDuration(item.duration_seconds) : null;
                const metaParts: string[] = [];
                if (item.kind === "video") {
                  if (videoDuration) metaParts.push(videoDuration);
                  metaParts.push("Video giải thích");
                } else if (item.kind === "flashcards") {
                  metaParts.push(`${cardCountMeta} thẻ`);
                  metaParts.push("Thẻ ghi nhớ");
                } else if (item.kind === "mindmap") {
                  metaParts.push(`${mindMapMeta?.branches.length ?? 0} nhánh`);
                  metaParts.push("Sơ đồ tư duy");
                } else if (quizMeta) {
                  metaParts.push(`${quizMeta.items.length} câu`);
                  if (quizMeta.lastScore) {
                    metaParts.push(`${quizMeta.lastScore.correct}/${quizMeta.lastScore.total} đúng`);
                  } else {
                    metaParts.push("Bài kiểm tra");
                  }
                }
                if (item.source_count > 0) metaParts.push(`${item.source_count} nguồn`);
                const shortDate = formatShortDate(item.created_at);
                if (shortDate) metaParts.push(shortDate);

                return (
                  <li key={item.id} className={styles.artifactRow}>
                    <button
                      type="button"
                      className={styles.artifactOpen}
                      disabled={!isReady}
                      onClick={() => openViewer(item)}
                    >
                      <span className={styles.tileBadge} data-kind={item.kind}>
                        <KindIcon kind={item.kind} />
                      </span>
                      <span className={styles.artifactBody}>
                        <strong>{item.title}</strong>
                        <span className={styles.artifactMeta}>{metaParts.join(" · ")}</span>
                        {isVideoRunning && (
                          <span className={styles.artifactProgress}>
                            <span className={styles.progressPulse} aria-hidden="true" />
                            <span>{item.progress_message || "Đang xử lý video…"}</span>
                          </span>
                        )}
                        {item.status === "failed" && (
                          <span className={styles.artifactError}>
                            {item.error || "Không thể tạo nội dung này."}
                          </span>
                        )}
                      </span>
                    </button>

                    <div className={styles.artifactControls}>
                      {isVideoRunning ? (
                        <button
                          type="button"
                          className={styles.iconButton}
                          disabled={busyItemId === item.id}
                          aria-label={`Dừng tạo ${item.title}`}
                          onClick={() => void handleStopVideo(item.id)}
                        >
                          Dừng
                        </button>
                      ) : confirmDeleteId === item.id ? (
                        <>
                          <button
                            type="button"
                            className={styles.iconButton}
                            disabled={busyItemId === item.id}
                            onClick={() => void handleDeleteItem(item.id)}
                          >
                            Xóa
                          </button>
                          <button
                            type="button"
                            className={styles.iconButton}
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            Hủy
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className={styles.iconButton}
                          aria-label={`Xóa ${item.title}`}
                          title="Xóa"
                          onClick={() => setConfirmDeleteId(item.id)}
                        >
                          <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M4 7h16" />
                            <path d="M10 11v6M14 11v6" />
                            <path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12" />
                            <path d="M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3" />
                          </svg>
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      {viewerItem && (
        <div
          className={styles.modalBackdrop}
          role="dialog"
          aria-modal="true"
          aria-labelledby="studio-viewer-title"
          onClick={(event) => {
            if (event.target === event.currentTarget) setViewerItem(null);
          }}
        >
          <div
            className={styles.modalDialog}
            data-wide={viewerItem.kind === "mindmap" || undefined}
          >
            <header className={styles.modalHeader}>
              <div className={styles.modalTitleGroup}>
                <span className={styles.tileBadge} data-kind={viewerItem.kind}>
                  <KindIcon kind={viewerItem.kind} />
                </span>
                <h2 id="studio-viewer-title">{viewerItem.title}</h2>
              </div>
              <div className={styles.modalHeaderActions}>
                {viewerItem.kind === "video" && (
                  <a
                    className={styles.secondaryButton}
                    href={`/api/studio/${viewerItem.id}/video?download=1`}
                  >
                    Tải MP4
                  </a>
                )}
                {viewerItem.kind === "flashcards" && (
                  <button
                    type="button"
                    className={styles.secondaryButton}
                    onClick={() => {
                      const cards = readFlashcards(viewerItem.payload);
                      if (!cards.length) return;
                      const csv = exportCardsToAnkiCsv(cards, `learnstep-${viewerItem.subject || "studio"}`);
                      triggerTextDownload(`${safeExportSlug(viewerItem.title)}.csv`, csv, "text/csv;charset=utf-8");
                    }}
                  >
                    Xuất Anki (.csv)
                  </button>
                )}
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={() => setViewerItem(null)}
                >
                  Đóng
                </button>
              </div>
            </header>

            <div className={styles.modalBody}>
              {viewerItem.kind === "video" && (
                <div className={styles.videoFrame}>
                  <StudioVideoPlayer
                    src={`/api/studio/${viewerItem.id}/video`}
                    title={viewerItem.title}
                    initialDuration={viewerItem.duration_seconds}
                  />
                  <p className={styles.videoMeta}>
                    Chủ đề: {viewerItem.topic}
                    {formatDuration(viewerItem.duration_seconds) ? ` · Thời lượng ${formatDuration(viewerItem.duration_seconds)}` : ""}
                  </p>
                  <div
                    role="region"
                    aria-label="Tự kiểm tra nhanh 30 giây sau khi xem video"
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      marginTop: 10,
                      padding: "10px 12px",
                      border: "1px solid var(--line)",
                      borderRadius: 12,
                      background: "var(--surface-alt)",
                    }}
                  >
                    <span style={{ fontSize: 13 }}>
                      <strong>Tự kiểm tra 30 giây:</strong> Bạn đã nắm ý chính video này chưa?
                    </span>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                      <button
                        type="button"
                        className={styles.secondaryButton}
                        aria-pressed={videoSelfCheck === "got_it"}
                        onClick={() => setVideoSelfCheck("got_it")}
                      >
                        Đã hiểu rõ
                      </button>
                      <button
                        type="button"
                        className={styles.secondaryButton}
                        aria-pressed={videoSelfCheck === "fuzzy"}
                        onClick={() => {
                          setVideoSelfCheck("fuzzy");
                          if (onAskNode) {
                            const itemSubject = viewerItem.subject && viewerItem.subject in subjects
                              ? (viewerItem.subject as Subject)
                              : "";
                            onAskNode(
                              `Mình vừa xem video "${viewerItem.title}" (${viewerItem.topic}) nhưng còn hơi mơ hồ. Hãy đặt cho mình 1 câu hỏi kiểm tra nhanh 30 giây kèm gợi ý tư duy (đừng đưa đáp án ngay).`,
                              itemSubject,
                            );
                            setViewerItem(null);
                          }
                        }}
                      >
                        Còn mơ hồ · Hỏi trợ giảng
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {viewerItem.kind === "flashcards" && (
                <FlashcardBoard
                  items={readFlashcards(viewerItem.payload)}
                  index={cardIndex}
                  onIndexChange={setCardIndex}
                  flipped={cardFlipped}
                  onFlip={setCardFlipped}
                  deckLabel={viewerItem.title}
                />
              )}

              {viewerItem.kind === "mindmap" && (() => {
                const mapData = readMindMapPayload(viewerItem.payload);
                if (!mapData) {
                  return <p className={styles.drawerNote}>Không đọc được dữ liệu sơ đồ tư duy này.</p>;
                }
                const itemSubject = viewerItem.subject && viewerItem.subject in subjects
                  ? (viewerItem.subject as Subject)
                  : "";
                return (
                  <MindMapViewer
                    data={mapData}
                    onAskNode={onAskNode ? (prompt) => {
                      onAskNode(prompt, itemSubject);
                      setViewerItem(null);
                    } : undefined}
                  />
                );
              })()}

              {viewerItem.kind === "quiz" && (() => {
                const { items: quizItems } = readQuizPayload(viewerItem.payload);
                const practiceItems: PracticeItem[] = quizItems.map((entry, idx) => ({
                  ...entry,
                  answer: quizAnswers[idx] ?? null,
                }));
                const score = practiceScore(practiceItems);
                return (
                  <div className={styles.quizRunner}>
                    {quizItems.map((qItem, qIdx) => {
                      const chosen = quizAnswers[qIdx] ?? null;
                      return (
                        <article key={`${viewerItem.id}-q-${qIdx}`} className={styles.quizQuestion}>
                          <div className={styles.quizQuestionTitle}>
                            <span>Câu {qIdx + 1}.</span>
                            <Markdown content={qItem.question} chatMath />
                          </div>
                          <div className={styles.quizOptions}>
                            {qItem.options.map((opt, oIdx) => {
                              const isCorrectOption = oIdx === qItem.correct;
                              const isChosenOption = chosen === oIdx;
                              const state = quizSubmitted
                                ? isCorrectOption
                                  ? "correct"
                                  : isChosenOption
                                    ? "wrong"
                                    : undefined
                                : undefined;
                              return (
                                <label key={oIdx} className={styles.quizOption} data-state={state}>
                                  <input
                                    type="radio"
                                    name={`studio-quiz-${viewerItem.id}-${qIdx}`}
                                    checked={isChosenOption}
                                    disabled={quizSubmitted}
                                    onChange={() => {
                                      setQuizAnswers((current) => {
                                        const next = [...current];
                                        next[qIdx] = oIdx;
                                        return next;
                                      });
                                    }}
                                  />
                                  <span>{String.fromCharCode(65 + oIdx)}.</span>
                                  <Markdown content={opt} chatMath />
                                  {quizSubmitted && isCorrectOption && (
                                    <span className={styles.quizOptionBadge} data-tone="correct">
                                      Đáp án đúng
                                    </span>
                                  )}
                                  {quizSubmitted && isChosenOption && !isCorrectOption && (
                                    <span className={styles.quizOptionBadge} data-tone="wrong">
                                      Bạn chọn
                                    </span>
                                  )}
                                </label>
                              );
                            })}
                          </div>
                          {quizSubmitted && (
                            <div
                              className={styles.quizExplanation}
                              data-correct={chosen === qItem.correct}
                            >
                              <p className={styles.quizAnswerStatus}>
                                {chosen === qItem.correct
                                  ? `Đúng · Đáp án đúng: ${String.fromCharCode(65 + qItem.correct)}.`
                                  : `${chosen === null ? "Chưa trả lời" : `Chưa đúng · Bạn chọn ${String.fromCharCode(65 + chosen)}`} · Đáp án đúng: ${String.fromCharCode(65 + qItem.correct)}.`}
                              </p>
                              <div className={styles.quizAnswerText}>
                                <strong>{String.fromCharCode(65 + qItem.correct)}.</strong>{" "}
                                <Markdown content={qItem.options[qItem.correct] ?? ""} chatMath />
                              </div>
                              {qItem.explanation && (
                                <Markdown content={qItem.explanation} chatMath />
                              )}
                            </div>
                          )}
                        </article>
                      );
                    })}

                    <div className={styles.quizFooter}>
                      {quizSubmitted ? (
                        <>
                          <span className={styles.quizScore}>
                            Kết quả: {score.correct}/{score.total} câu đúng
                          </span>
                          <button
                            type="button"
                            className={styles.secondaryButton}
                            onClick={() => {
                              setQuizAnswers(quizItems.map(() => null));
                              setQuizSubmitted(false);
                            }}
                          >
                            Làm lại
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className={styles.primaryButton}
                          disabled={savingQuiz || quizItems.length === 0}
                          onClick={() => void handleSubmitQuiz(viewerItem, quizItems)}
                        >
                          {savingQuiz ? "Đang chấm…" : "Nộp bài"}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })()}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
