"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { mindMapPrompt, parseMindMap, type MindMapData } from "@/core/mindmap";
import type { Subject } from "@/core/validation";
import { MindMapViewer } from "./mindmap-viewer";
import { StudyModal } from "./study-modal";
import { GenerationCancelled, generateWithTutor, stopGeneration } from "./tutor-generation";
import styles from "./document-mindmap-modal.module.css";

function normalizeSubject(raw?: string | null): Subject | "" {
  if (raw === "calculus" || raw === "linear-algebra" || raw === "physics") {
    return raw;
  }
  return "";
}

function buildMindMapTitle(topic: string): string {
  const clean = topic.trim().replace(/\s+/g, " ");
  return `Sơ đồ tư duy: ${clean}`.slice(0, 120);
}

export function DocumentMindMapModal({
  open,
  onClose,
  defaultTopic,
  documentIds,
  subject,
  subtitle,
  autoGenerate = false,
  onAskNode,
  onQuotaChanged,
}: {
  open: boolean;
  onClose: () => void;
  defaultTopic: string;
  documentIds: string[];
  subject?: Subject | "" | string;
  subtitle?: string;
  autoGenerate?: boolean;
  onAskNode?: (prompt: string, subject: Subject | "") => void;
  onQuotaChanged?: () => void;
}) {
  const normalizedSubject = normalizeSubject(subject);
  const docsKey = documentIds.join(",");
  const targetKey = useMemo(
    () => `${docsKey}|${defaultTopic.trim()}|${normalizedSubject}`,
    [docsKey, defaultTopic, normalizedSubject],
  );

  const [topic, setTopic] = useState(defaultTopic);
  const [mindMap, setMindMap] = useState<MindMapData | null>(null);
  const [mapVersion, setMapVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState("");
  const [savedNotice, setSavedNotice] = useState("");

  const mountedRef = useRef(true);
  const cancelledRef = useRef(false);
  const activeJobRef = useRef<string | null>(null);
  const lastTargetKeyRef = useRef(targetKey);
  const lastAutoKeyRef = useRef("");

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelledRef.current = true;
    };
  }, []);

  useEffect(() => {
    if (lastTargetKeyRef.current !== targetKey) {
      lastTargetKeyRef.current = targetKey;
      setTopic(defaultTopic);
      setMindMap(null);
      setError("");
      setSavedNotice("");
    }
  }, [targetKey, defaultTopic]);

  useEffect(() => {
    if (!busy) {
      setElapsed(0);
      return;
    }
    const startedAt = Date.now();
    const timer = setInterval(() => {
      setElapsed(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    }, 1000);
    return () => clearInterval(timer);
  }, [busy]);

  const generate = useCallback(
    async (topicOverride?: string) => {
      const cleanTopic = (topicOverride ?? topic).trim();
      if (!cleanTopic) {
        setError("Hãy nhập chủ đề hoặc tên chương để dựng sơ đồ tư duy.");
        return;
      }
      cancelledRef.current = false;
      activeJobRef.current = null;
      setBusy(true);
      setRetrying(false);
      setError("");
      setSavedNotice("");

      try {
        const withDocs = documentIds.length > 0;
        const prompt = mindMapPrompt(cleanTopic, normalizedSubject, withDocs);
        const answer = await generateWithTutor({
          question: prompt,
          documentIds,
          subject: withDocs ? undefined : normalizedSubject || undefined,
          structured: true,
          onJob: (jobId) => {
            activeJobRef.current = jobId;
          },
          onStatus: (status) => {
            if (mountedRef.current) setRetrying(status === "interrupted");
          },
          isCancelled: () => cancelledRef.current,
        });

        const parsed = parseMindMap(answer.content, cleanTopic);
        if (!parsed) {
          throw new Error("AI chưa trả về sơ đồ tư duy đúng định dạng. Hãy thử lại hoặc thu hẹp chủ đề.");
        }
        if (!mountedRef.current || cancelledRef.current) return;

        setMindMap(parsed);
        setMapVersion((value) => value + 1);

        // Best-effort save into Studio history so users can reopen this mind map later.
        void fetch("/api/studio/items", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversationId: null,
            kind: "mindmap",
            title: buildMindMapTitle(cleanTopic),
            topic: cleanTopic,
            subject: normalizedSubject || null,
            payload: { mindmap: parsed },
            sourceCount: documentIds.length,
            key: crypto.randomUUID(),
          }),
          signal: AbortSignal.timeout(15_000),
        })
          .then((response) => {
            if (response.ok && mountedRef.current) {
              setSavedNotice("Đã lưu vào Studio.");
            }
          })
          .catch(() => undefined);
      } catch (cause) {
        if (cause instanceof GenerationCancelled || cancelledRef.current) return;
        if (mountedRef.current) {
          setError(
            cause instanceof Error ? cause.message : "Chưa dựng được sơ đồ tư duy. Vui lòng thử lại.",
          );
        }
      } finally {
        activeJobRef.current = null;
        if (mountedRef.current) {
          setBusy(false);
          setRetrying(false);
        }
        onQuotaChanged?.();
      }
    },
    [documentIds, normalizedSubject, onQuotaChanged, topic],
  );

  useEffect(() => {
    if (!open || !autoGenerate || busy || mindMap) return;
    if (lastAutoKeyRef.current === targetKey) return;
    if (!defaultTopic.trim()) return;
    lastAutoKeyRef.current = targetKey;
    void generate(defaultTopic);
  }, [open, autoGenerate, busy, mindMap, targetKey, defaultTopic, generate]);

  async function handleStop() {
    const jobId = activeJobRef.current;
    cancelledRef.current = true;
    setBusy(false);
    setRetrying(false);
    activeJobRef.current = null;
    await stopGeneration(jobId);
  }

  function handleClose() {
    if (busy) return;
    onClose();
  }

  const resolvedSubtitle =
    subtitle ??
    (documentIds.length > 0
      ? `Dựa trên ${documentIds.length} tài liệu đã chọn. Bấm vào từng nhánh để xem chi tiết hoặc hỏi trợ giảng.`
      : "Sơ đồ dạng cây gồm chủ đề gốc, nhánh chính và các ý con có thể thu gọn.");

  return (
    <StudyModal
      open={open}
      onClose={handleClose}
      title={`Sơ đồ tư duy: ${topic.trim() || defaultTopic || "Tài liệu"}`}
      subtitle={resolvedSubtitle}
      size="xl"
      busy={busy}
    >
      <div className={styles.container}>
        <form
          className={styles.controlBar}
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy) void generate();
          }}
        >
          <label className={styles.topicField}>
            <span className="sr-only">Chủ đề sơ đồ tư duy</span>
            <input
              type="text"
              maxLength={200}
              value={topic}
              disabled={busy}
              placeholder="Nhập chủ đề hoặc tên chương cần vẽ sơ đồ..."
              onChange={(event) => setTopic(event.target.value)}
            />
          </label>
          <div className={styles.barActions}>
            {busy ? (
              <button
                type="button"
                className={styles.stopButton}
                onClick={() => void handleStop()}
              >
                Dừng AI
              </button>
            ) : (
              <button
                type="submit"
                className={styles.generateButton}
                disabled={!topic.trim()}
              >
                {mindMap ? "Tạo lại" : "Tạo sơ đồ"}
              </button>
            )}
          </div>
        </form>

        {busy && (
          <p className={styles.status} role="status">
            {retrying
              ? `Kết nối tạm gián đoạn, đang thử lại (${elapsed}s)…`
              : `Đang dựng sơ đồ tư duy… ${elapsed}s`}
          </p>
        )}

        {savedNotice && !busy && <p className={styles.savedNote}>{savedNotice}</p>}
        {error && <p className={styles.error} role="alert">{error}</p>}

        {mindMap ? (
          <MindMapViewer
            key={mapVersion}
            data={mindMap}
            onAskNode={
              onAskNode
                ? (prompt) => {
                    onAskNode(prompt, normalizedSubject);
                    onClose();
                  }
                : undefined
            }
          />
        ) : !busy ? (
          <div className={styles.placeholder}>
            <h3>Chưa có sơ đồ tư duy</h3>
            <p>
              Nhấn Tạo sơ đồ để AI tổng hợp kiến thức thành cây các nhánh chính, ý con và công thức trọng tâm.
            </p>
          </div>
        ) : null}
      </div>
    </StudyModal>
  );
}
