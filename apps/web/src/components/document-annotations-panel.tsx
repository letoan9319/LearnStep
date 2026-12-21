"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ANNOTATION_KINDS,
  annotationKindLabels,
  buildPageTutorPrompt,
  type AnnotationKind,
  type DocumentAnnotation,
  type DocumentAnnotationsResponse,
} from "@/core/document-annotations";
import styles from "./document-annotations-panel.module.css";

const formatShort = new Intl.DateTimeFormat("vi-VN", {
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Asia/Ho_Chi_Minh",
});

export function DocumentAnnotationsPanel({
  documentId,
  documentName,
  activePage,
  onSelectPage,
  initialData,
}: {
  documentId: string;
  documentName: string;
  activePage: number;
  onSelectPage: (page: number) => void;
  initialData?: DocumentAnnotationsResponse;
}) {
  const [data, setData] = useState<DocumentAnnotationsResponse | null>(initialData ?? null);
  const [loading, setLoading] = useState(initialData === undefined);
  const [error, setError] = useState("");
  const [filterPageOnly, setFilterPageOnly] = useState(false);
  const [filterKind, setFilterKind] = useState<AnnotationKind | "all">("all");
  const [pageInput, setPageInput] = useState(String(activePage));
  const [kind, setKind] = useState<AnnotationKind>("question");
  const [quote, setQuote] = useState("");
  const [content, setContent] = useState("");
  const [replyTo, setReplyTo] = useState<DocumentAnnotation | null>(null);
  const [replyText, setReplyText] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setPageInput(String(activePage));
  }, [activePage]);

  useEffect(() => {
    if (initialData !== undefined) return;
    let active = true;
    setLoading(true);
    setError("");
    fetch(`/api/documents/${encodeURIComponent(documentId)}/annotations`, {
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    })
      .then(async (response) => {
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error((result as { error?: string }).error || "Chưa tải được thảo luận theo trang.");
        if (active) setData(result as DocumentAnnotationsResponse);
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : "Chưa tải được thảo luận.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [documentId, initialData]);

  async function refresh() {
    const response = await fetch(`/api/documents/${encodeURIComponent(documentId)}/annotations`, {
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
    const result = await response.json().catch(() => ({}));
    if (response.ok) setData(result as DocumentAnnotationsResponse);
  }

  async function submitNew(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = content.trim();
    const pageNum = Math.max(1, Math.min(5000, Math.round(Number(pageInput) || activePage || 1)));
    if (busy || !trimmed) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/documents/${encodeURIComponent(documentId)}/annotations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pageNumber: pageNum,
          content: trimmed,
          quote: quote.trim() || undefined,
          kind,
        }),
        signal: AbortSignal.timeout(15000),
      });
      const created = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error((created as { error?: string }).error || "Không gửi được ghi chú.");
      setContent("");
      setQuote("");
      onSelectPage(pageNum);
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Không gửi được ghi chú.");
    } finally {
      setBusy(false);
    }
  }

  async function submitReply(parent: DocumentAnnotation) {
    const trimmed = replyText.trim();
    if (busy || !trimmed) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/documents/${encodeURIComponent(documentId)}/annotations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pageNumber: parent.page_number,
          content: trimmed,
          kind: "note",
          parentId: parent.id,
        }),
        signal: AbortSignal.timeout(15000),
      });
      const created = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error((created as { error?: string }).error || "Không gửi được phản hồi.");
      setReplyText("");
      setReplyTo(null);
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Không gửi được phản hồi.");
    } finally {
      setBusy(false);
    }
  }

  async function toggleResolved(note: DocumentAnnotation) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/documents/annotations/${encodeURIComponent(note.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resolved: !note.resolved }),
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error((result as { error?: string }).error || "Không cập nhật được trạng thái.");
      }
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Không cập nhật được trạng thái.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(note: DocumentAnnotation) {
    if (busy || !window.confirm("Xóa thảo luận này?")) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/documents/annotations/${encodeURIComponent(note.id)}`, {
        method: "DELETE",
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error((result as { error?: string }).error || "Không xóa được thảo luận.");
      }
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Không xóa được thảo luận.");
    } finally {
      setBusy(false);
    }
  }

  const { roots, repliesByParent } = useMemo(() => {
    const all = data?.annotations ?? [];
    const replies = new Map<string, DocumentAnnotation[]>();
    const top: DocumentAnnotation[] = [];
    for (const item of all) {
      if (item.parent_id) {
        const list = replies.get(item.parent_id) ?? [];
        list.push(item);
        replies.set(item.parent_id, list);
      } else {
        top.push(item);
      }
    }
    const filtered = top.filter((item) => {
      if (filterPageOnly && item.page_number !== activePage) return false;
      if (filterKind !== "all" && item.kind !== filterKind) return false;
      return true;
    });
    return { roots: filtered, repliesByParent: replies };
  }, [activePage, data, filterKind, filterPageOnly]);

  const askHref = `/study?doc=${encodeURIComponent(documentId)}&prompt=${encodeURIComponent(buildPageTutorPrompt(documentName, activePage))}`;

  return (
    <aside className={styles.panel} aria-label="Thảo luận và ghi chú theo trang">
      <header className={styles.head}>
        <div>
          <h2>Thảo luận theo trang</h2>
          <p className={styles.meta}>Gắn câu hỏi, chỗ khó hiểu hoặc ghi chú trực tiếp vào số trang PDF.</p>
        </div>
        <Link className={styles.askLink} href={askHref}>
          Hỏi trợ giảng về trang {activePage}
        </Link>
      </header>

      {(data?.page_counts.length ?? 0) > 0 && (
        <div className={styles.pageChips} role="group" aria-label="Chuyển nhanh trang có thảo luận">
          <button
            type="button"
            className={styles.pageChip}
            aria-pressed={!filterPageOnly}
            onClick={() => setFilterPageOnly(false)}
          >
            Tất cả
          </button>
          {data?.page_counts.map((pc) => (
            <button
              key={pc.page_number}
              type="button"
              className={styles.pageChip}
              data-confused={pc.confused > 0 || undefined}
              aria-pressed={filterPageOnly && activePage === pc.page_number}
              onClick={() => {
                onSelectPage(pc.page_number);
                setFilterPageOnly(true);
              }}
            >
              Tr.{pc.page_number} ({pc.total}{pc.confused > 0 ? ` · ${pc.confused} khó` : ""})
            </button>
          ))}
        </div>
      )}

      <div className={styles.filterRow}>
        <label className={styles.meta}>
          Loại
          <select value={filterKind} onChange={(event) => setFilterKind(event.target.value as AnnotationKind | "all")}>
            <option value="all">Tất cả loại</option>
            {ANNOTATION_KINDS.map((entry) => (
              <option key={entry} value={entry}>{annotationKindLabels[entry]}</option>
            ))}
          </select>
        </label>
      </div>

      <form className={styles.form} onSubmit={submitNew}>
        <div className={styles.formRow}>
          <label>
            Trang
            <input
              type="number"
              min={1}
              max={5000}
              value={pageInput}
              onChange={(event) => setPageInput(event.target.value)}
            />
          </label>
          <label>
            Phân loại
            <select value={kind} onChange={(event) => setKind(event.target.value as AnnotationKind)}>
              {ANNOTATION_KINDS.map((entry) => (
                <option key={entry} value={entry}>{annotationKindLabels[entry]}</option>
              ))}
            </select>
          </label>
        </div>
        <label>
          Trích dẫn ngắn (tùy chọn)
          <input
            maxLength={300}
            value={quote}
            placeholder="Dán câu hoặc công thức bạn đang thắc mắc…"
            onChange={(event) => setQuote(event.target.value)}
          />
        </label>
        <label>
          Nội dung
          <textarea
            rows={2}
            maxLength={1500}
            value={content}
            placeholder="Ghi câu hỏi, nhận xét hoặc đánh dấu chỗ khó hiểu…"
            onChange={(event) => setContent(event.target.value)}
          />
        </label>
        <button type="submit" className={styles.primary} disabled={busy || !content.trim()}>
          {busy ? "Đang gửi…" : "Gắn vào trang"}
        </button>
      </form>

      {error && <p className={styles.error} role="alert">{error}</p>}
      {loading && <p className={styles.meta} role="status">Đang tải thảo luận…</p>}

      {!loading && roots.length === 0 && !error && (
        <p className={styles.meta}>Chưa có thảo luận nào cho bộ lọc hiện tại.</p>
      )}

      {roots.length > 0 && (
        <ul className={styles.list}>
          {roots.map((note) => {
            const replies = repliesByParent.get(note.id) ?? [];
            const noteAskHref = `/study?doc=${encodeURIComponent(documentId)}&prompt=${encodeURIComponent(
              buildPageTutorPrompt(documentName, note.page_number, note.quote || note.content),
            )}`;
            return (
              <li key={note.id} className={styles.item} data-kind={note.kind} data-resolved={note.resolved || undefined}>
                <div className={styles.itemHead}>
                  <button
                    type="button"
                    className={styles.pageTag}
                    onClick={() => onSelectPage(note.page_number)}
                  >
                    Trang {note.page_number}
                  </button>
                  <span className={styles.kindTag} data-kind={note.kind}>{annotationKindLabels[note.kind]}</span>
                  {note.resolved && <span className={styles.resolvedTag}>Đã giải đáp</span>}
                </div>
                {note.quote && <blockquote className={styles.quote}>{note.quote}</blockquote>}
                <p className={styles.text}>{note.content}</p>
                <div className={styles.itemFoot}>
                  <span className={styles.meta}>
                    {note.username} · {formatShort.format(new Date(note.created_at))}
                  </span>
                  <div className={styles.itemActions}>
                    <button
                      type="button"
                      className={styles.ghostBtn}
                      onClick={() => {
                        setReplyTo(replyTo?.id === note.id ? null : note);
                        setReplyText("");
                      }}
                    >
                      Trả lời
                    </button>
                    <Link className={styles.ghostBtn} href={noteAskHref}>Hỏi AI</Link>
                    {note.can_resolve && (
                      <button type="button" className={styles.ghostBtn} disabled={busy} onClick={() => void toggleResolved(note)}>
                        {note.resolved ? "Mở lại" : "Đã giải đáp"}
                      </button>
                    )}
                    {note.can_delete && (
                      <button type="button" className={styles.dangerBtn} disabled={busy} onClick={() => void remove(note)}>
                        Xóa
                      </button>
                    )}
                  </div>
                </div>

                {replies.length > 0 && (
                  <ul className={styles.replies}>
                    {replies.map((reply) => (
                      <li key={reply.id} className={styles.replyItem}>
                        <p className={styles.text}>{reply.content}</p>
                        <div className={styles.itemFoot}>
                          <span className={styles.meta}>
                            {reply.username} · {formatShort.format(new Date(reply.created_at))}
                          </span>
                          {reply.can_delete && (
                            <button type="button" className={styles.dangerBtn} disabled={busy} onClick={() => void remove(reply)}>
                              Xóa
                            </button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}

                {replyTo?.id === note.id && (
                  <div className={styles.replyBox}>
                    <textarea
                      rows={2}
                      maxLength={1500}
                      value={replyText}
                      placeholder="Viết phản hồi…"
                      onChange={(event) => setReplyText(event.target.value)}
                    />
                    <div className={styles.itemActions}>
                      <button type="button" className={styles.primary} disabled={busy || !replyText.trim()} onClick={() => void submitReply(note)}>
                        Gửi phản hồi
                      </button>
                      <button type="button" className={styles.ghostBtn} onClick={() => setReplyTo(null)}>Hủy</button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}
