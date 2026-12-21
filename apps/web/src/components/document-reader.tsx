"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { DocumentDetail } from "@/core/types";
import { sectionSubjects } from "@/core/course-sections";
import { isImageFileType, statuses } from "@/core/validation";
import { Brand } from "./brand";
import { DocumentAnnotationsPanel } from "./document-annotations-panel";
import { DocumentMindMapModal } from "./document-mindmap-modal";
import { ThemeToggle } from "./theme-provider";
import { Markdown } from "./markdown";
import { useSessionKeeper } from "./use-session-keeper";
import styles from "./document-reader.module.css";

export function DocumentReader({ id, chunk, conversation, page }: { id: string; chunk?: string; conversation?: string; page?: number }) {
  useSessionKeeper();
  const router = useRouter();
  const [document, setDocument] = useState<DocumentDetail | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [ocrText, setOcrText] = useState("");
  const [ocrError, setOcrError] = useState("");
  const [ocrLoading, setOcrLoading] = useState(false);
  const [ocrExpanded, setOcrExpanded] = useState(false);
  const [activePage, setActivePage] = useState<number>(page ?? 1);
  const [mindMapOpen, setMindMapOpen] = useState(false);
  useEffect(() => {
    if (page && page > 0) setActivePage(page);
  }, [page]);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setDocument(null);
    setOcrText("");
    setOcrError("");
    setOcrExpanded(false);
    void (async () => {
      try {
        const response = await fetch(`/api/documents/${id}${chunk ? `?chunk=${chunk}` : ""}`, { signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Không thể mở tài liệu.");
        if (!controller.signal.aborted) setDocument(data);
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Không thể mở tài liệu.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [id, chunk, attempt]);

  const back = conversation ? `/study?conversation=${conversation}` : `/study?library=${document?.scope ?? "knowledge"}`;
  const excerpt = document?.excerpt;
  const localPage = chunk ? excerpt?.page ?? activePage : activePage;
  const isImage = isImageFileType(document?.file_type);
  const fileUrl = "/api/documents/" + (document?.id ?? id) + "/file" + (!isImage && localPage ? "?page=" + localPage : "");
  const formattedSize = document
    ? document.size_bytes < 1024 * 1024
      ? `${Math.max(1, Math.round(document.size_bytes / 1024))} KB`
      : `${(document.size_bytes / 1024 / 1024).toLocaleString("vi-VN", { maximumFractionDigits: 2 })} MB`
    : "";
  async function toggleOcr() {
    if (ocrText) {
      setOcrExpanded((value) => !value);
      return;
    }
    setOcrLoading(true);
    setOcrError("");
    try {
      const response = await fetch(`/api/documents/${id}/ocr`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Không thể tải nội dung OCR.");
      setOcrText(data.text || "");
      setOcrExpanded(true);
    } catch (cause) {
      setOcrError(cause instanceof Error ? cause.message : "Không thể tải nội dung OCR.");
    } finally {
      setOcrLoading(false);
    }
  }
  return <main className={styles.reader}>
    <header><Brand workspace /><ThemeToggle /></header>
    <div className={styles.inner}>
      <Link className={styles.back} href={back}>{conversation ? "Trở lại hội thoại" : "Về kho tài liệu"}</Link>
      {loading ? <section className={styles.state} role="status">Đang mở tài liệu…</section>
        : error ? <section className={styles.state} role="alert"><h1>Tài liệu chưa khả dụng</h1><p>{error}</p>
          <p>Tài liệu có thể đã được xóa, ngừng công bố hoặc bạn chưa có quyền truy cập.</p>
          <button onClick={() => setAttempt((value) => value + 1)}>Thử lại</button></section>
          : document && (() => {
            const fileAvailable =
              document.status === "ready" ||
              (document.scope === "course" && ["queued", "processing"].includes(document.status));
            return <>
            <article className={styles.document}>
              <div className={styles.tags}><span>{document.scope === "knowledge" ? "TÀI LIỆU CHUNG" : document.scope === "course" ? "TÀI LIỆU HỌC PHẦN" : "TÀI LIỆU CỦA TÔI"}</span>
                <span className={`pill ${document.status}`}>{statuses[document.status] ?? document.status}</span></div>
              <h1>{document.name}</h1>
              <p className={styles.metadata}>{sectionSubjects[document.subject as keyof typeof sectionSubjects] ?? document.subject}
                <span> · {document.file_type.toUpperCase()} · {formattedSize}{document.page_count ? ` · ${document.page_count} trang` : ""}</span></p>
              {document.description && <p>{document.description}</p>}
              {(fileAvailable || document.status === "ready") && (
                <div className={styles.docActions}>
                  {fileAvailable && <a className={styles.openFile} href={fileUrl}
                    target="_blank" rel="noopener noreferrer">{document.file_type === "pdf" ? `Mở PDF${localPage ? " tại trang " + localPage : " gốc"}` : isImage ? "Mở ảnh gốc" : "Tải tệp DOCX"}
                    <span className="sr-only"> (mở trong tab mới)</span></a>}
                  {document.status === "ready" && (
                    <button
                      type="button"
                      className={styles.mindMapButton}
                      onClick={() => setMindMapOpen(true)}
                    >
                      Sơ đồ tư duy
                    </button>
                  )}
                </div>
              )}
              {document.error && <p className="inline-error">{document.error}</p>}
            </article>
            {document.status === "ready" && isImage && (
              <figure className={styles.imageFrame}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img className={styles.imagePreview} src={fileUrl} alt={document.name} />
              </figure>
            )}
            {chunk && !document.requested_chunk_available && <p role="status">Trích dẫn không còn ở phiên bản hiện tại. Bạn vẫn có thể mở tài liệu gốc để đối chiếu.</p>}
            {fileAvailable && document.file_type === "pdf" ? (
              <div className={styles.pdfLayout}>
                <iframe className={styles.pdf} src={fileUrl} title={document.name} />
                <DocumentAnnotationsPanel
                  documentId={document.id}
                  documentName={document.name}
                  activePage={localPage || 1}
                  onSelectPage={setActivePage}
                />
              </div>
            ) : (
              document.status === "ready" && (
                <div className={styles.annotationStandalone}>
                  <DocumentAnnotationsPanel
                    documentId={document.id}
                    documentName={document.name}
                    activePage={localPage || 1}
                    onSelectPage={setActivePage}
                  />
                </div>
              )
            )}
            {document.status === "ready" && document.can_view_ocr && <section className={styles.ocr} aria-label="Nội dung OCR">
              {chunk && excerpt?.content && <div className={styles.excerpt}><Markdown content={excerpt.content} /></div>}
              <button className={styles.ocrToggle} onClick={() => void toggleOcr()} aria-expanded={ocrExpanded} disabled={ocrLoading}>
                {ocrLoading ? "Đang tải nội dung…" : ocrExpanded ? "Thu gọn nội dung OCR" : "Xem toàn bộ nội dung OCR"}
              </button>
              {ocrError && <p className="inline-error" role="alert">{ocrError}</p>}
              {ocrExpanded && ocrText && <div className={styles.ocrContent}><Markdown content={ocrText} /></div>}
              {ocrExpanded && !ocrText && !ocrLoading && !ocrError && <p>Chưa có nội dung OCR cho tài liệu này.</p>}
            </section>}
            {document.status === "ready" && (
              <DocumentMindMapModal
                open={mindMapOpen}
                onClose={() => setMindMapOpen(false)}
                defaultTopic={document.name.replace(/\.(pdf|docx|png|jpe?g|webp)$/i, "")}
                documentIds={[document.id]}
                subject={document.subject}
                autoGenerate
                onAskNode={(prompt) => {
                  const params = new URLSearchParams({
                    doc: document.id,
                    prompt: prompt.slice(0, 580),
                  });
                  router.push(`/study?${params.toString()}`);
                }}
              />
            )}
          </>;
          })()}
    </div>
  </main>;
}
