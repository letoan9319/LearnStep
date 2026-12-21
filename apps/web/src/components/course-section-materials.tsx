"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  groupSectionDocumentsByWeek,
  MATERIAL_TAG_PRESETS,
  normalizeTagInput,
  subjectLabel,
  WEEK_OPTIONS,
  type CourseSection,
  type SectionDocument,
} from "@/core/course-sections";
import { normalizeSearch } from "@/core/document-catalog";
import type { StudyDocument } from "@/core/types";
import { MAX_FILE_SIZE, statuses, type Subject } from "@/core/validation";
import { DocumentMindMapModal } from "./document-mindmap-modal";
import styles from "./course-section-materials.module.css";

const fileSize = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toLocaleString("vi-VN", { maximumFractionDigits: 1 })} MB`;

function parseWeekValue(raw: string): number | null {
  if (!raw || raw === "general") return null;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 20 ? parsed : null;
}

function togglePresetTag(rawTags: string, preset: string): string {
  const current = normalizeTagInput(rawTags);
  const exists = current.some((tag) => tag.toLowerCase() === preset.toLowerCase());
  const next = exists
    ? current.filter((tag) => tag.toLowerCase() !== preset.toLowerCase())
    : [...current, preset].slice(0, 8);
  return next.join(", ");
}

async function apiJson<T>(path: string, method: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api/${path}`, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(typeof data?.error === "string" ? data.error : "Không thể hoàn thành yêu cầu. Vui lòng thử lại.");
  }
  return data as T;
}

export function CourseSectionMaterials({
  sections,
  documents,
  personalDocuments = [],
  lockedSectionId,
  selected,
  loading,
  error,
  online,
  onChoose,
  onRefresh,
  onAskMindMap,
  onQuotaChanged,
}: {
  sections: CourseSection[];
  documents: SectionDocument[];
  personalDocuments?: StudyDocument[];
  lockedSectionId?: string;
  selected: string[];
  loading: boolean;
  error: string;
  online: boolean;
  onChoose: (id: string) => void;
  onRefresh: () => Promise<void>;
  onAskMindMap?: (documentId: string, prompt: string, subject: Subject | "") => void;
  onQuotaChanged?: () => void;
}) {
  const [sectionFilter, setSectionFilter] = useState(lockedSectionId ?? "all");
  const [weekFilter, setWeekFilter] = useState("all");
  const [tagFilter, setTagFilter] = useState("");
  const [query, setQuery] = useState("");
  const [feedback, setFeedback] = useState<{ message: string; error: boolean } | null>(null);
  const [mindMapDoc, setMindMapDoc] = useState<SectionDocument | null>(null);

  const manageableSections = useMemo(
    () => sections.filter((section) => section.can_manage && (!lockedSectionId || section.id === lockedSectionId)),
    [sections, lockedSectionId],
  );
  const canUpload = manageableSections.length > 0;

  const [uploadOpen, setUploadOpen] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [targetSectionId, setTargetSectionId] = useState(lockedSectionId ?? "");
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadName, setUploadName] = useState("");
  const [uploadWeek, setUploadWeek] = useState("general");
  const [uploadTags, setUploadTags] = useState("Slide");
  const [uploadNote, setUploadNote] = useState("");
  const [uploadPinned, setUploadPinned] = useState(false);
  const [submittingUpload, setSubmittingUpload] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [attachDocId, setAttachDocId] = useState("");
  const [attachWeek, setAttachWeek] = useState("general");
  const [attachTags, setAttachTags] = useState("");
  const [attachNote, setAttachNote] = useState("");
  const [attachPinned, setAttachPinned] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editWeek, setEditWeek] = useState("general");
  const [editTags, setEditTags] = useState("");
  const [editNote, setEditNote] = useState("");
  const [editPinned, setEditPinned] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const effectiveSectionId = lockedSectionId ?? sectionFilter;
  const activeUploadSectionId =
    targetSectionId && manageableSections.some((s) => s.id === targetSectionId)
      ? targetSectionId
      : manageableSections[0]?.id ?? "";

  const availableTags = useMemo(() => {
    const seen = new Map<string, string>();
    for (const doc of documents) {
      if (effectiveSectionId !== "all" && doc.section_id !== effectiveSectionId) continue;
      for (const tag of doc.tags ?? []) {
        const key = tag.toLowerCase();
        if (!seen.has(key)) seen.set(key, tag);
      }
    }
    return Array.from(seen.values()).sort((a, b) => a.localeCompare(b, "vi-VN"));
  }, [documents, effectiveSectionId]);

  const filteredDocuments = useMemo(() => {
    const term = normalizeSearch(query);
    return documents.filter((doc) => {
      if (effectiveSectionId !== "all" && doc.section_id !== effectiveSectionId) return false;
      if (weekFilter === "general" && doc.week_number !== null) return false;
      if (weekFilter !== "all" && weekFilter !== "general" && String(doc.week_number ?? "") !== weekFilter) return false;
      if (tagFilter && !(doc.tags ?? []).some((tag) => tag.toLowerCase() === tagFilter.toLowerCase())) return false;
      if (term) {
        const haystack = normalizeSearch(
          `${doc.name} ${doc.section_code} ${doc.section_title} ${doc.lecturer_username} ${doc.note} ${(doc.tags ?? []).join(" ")}`,
        );
        if (!haystack.includes(term)) return false;
      }
      return true;
    });
  }, [documents, effectiveSectionId, weekFilter, tagFilter, query]);

  const weekGroups = useMemo(() => groupSectionDocumentsByWeek(filteredDocuments), [filteredDocuments]);
  const readyCount = filteredDocuments.filter((doc) => doc.status === "ready").length;
  const readyPersonal = personalDocuments.filter((doc) => doc.status === "ready");

  function openEdit(doc: SectionDocument) {
    setEditingId(doc.id);
    setEditName(doc.name);
    setEditWeek(doc.week_number === null ? "general" : String(doc.week_number));
    setEditTags((doc.tags ?? []).join(", "));
    setEditNote(doc.note ?? "");
    setEditPinned(Boolean(doc.pinned));
    setFeedback(null);
  }

  async function handleDirectUpload(event: React.FormEvent) {
    event.preventDefault();
    const targetSection = manageableSections.find((item) => item.id === activeUploadSectionId);
    if (!targetSection || !uploadFile || submittingUpload) return;

    const extMatch = /\.(pdf|docx)$/i.exec(uploadFile.name.trim());
    if (!extMatch) {
      setFeedback({ error: true, message: "Chỉ hỗ trợ tệp PDF hoặc DOCX." });
      return;
    }
    if (uploadFile.size <= 0 || uploadFile.size > MAX_FILE_SIZE) {
      setFeedback({ error: true, message: "Tệp vượt quá giới hạn 20 MB." });
      return;
    }
    const ext = `.${extMatch[1].toLowerCase()}`;
    const customTrimmed = uploadName.trim();
    const finalName = customTrimmed
      ? (/\.(pdf|docx)$/i.test(customTrimmed) ? customTrimmed : `${customTrimmed}${ext}`)
      : uploadFile.name.trim();

    setSubmittingUpload(true);
    setFeedback(null);
    try {
      const intent = await apiJson<{
        document: StudyDocument;
        upload: { provider?: string; url?: string; signedUrl?: string; contentType?: string } | null;
      }>("documents/upload-intent", "POST", {
        name: finalName.slice(0, 180),
        size: uploadFile.size,
        subject: targetSection.subject,
        key: crypto.randomUUID(),
      });

      if (intent.upload) {
        const putUrl = intent.upload.url ?? intent.upload.signedUrl;
        if (!putUrl) throw new Error("Chưa nhận được liên kết tải tệp.");
        const mime =
          intent.upload.contentType ||
          (ext === ".pdf"
            ? "application/pdf"
            : "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
        const putResponse = await fetch(putUrl, {
          method: "PUT",
          headers: { "Content-Type": mime },
          body: uploadFile,
        });
        if (!putResponse.ok) {
          throw new Error(`Tải tệp lên kho lưu trữ thất bại (HTTP ${putResponse.status}).`);
        }
        await apiJson(`documents/${intent.document.id}/complete`, "POST", {
          key: crypto.randomUUID(),
        });
      }

      await apiJson(`sections/${targetSection.id}/documents`, "POST", {
        documentId: intent.document.id,
        weekNumber: parseWeekValue(uploadWeek),
        tags: normalizeTagInput(uploadTags),
        note: uploadNote.trim(),
        pinned: uploadPinned,
      });

      setUploadFile(null);
      setUploadName("");
      setUploadNote("");
      setUploadPinned(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
      setUploadOpen(false);
      setFeedback({
        error: false,
        message: online
          ? `Đã tải “${finalName}” vào học phần ${targetSection.code}.`
          : `Đã tải “${finalName}” vào học phần ${targetSection.code}. Sinh viên có thể mở xem ngay; chỉ mục tìm kiếm sẽ xử lý khi máy xử lý hoạt động.`,
      });
      await onRefresh();
    } catch (reason) {
      setFeedback({ error: true, message: reason instanceof Error ? reason.message : "Tải tài liệu thất bại." });
    } finally {
      setSubmittingUpload(false);
    }
  }

  async function handleAttachExisting(event: React.FormEvent) {
    event.preventDefault();
    const targetSection = manageableSections.find((item) => item.id === activeUploadSectionId);
    if (!targetSection || !attachDocId || submittingUpload) return;

    setSubmittingUpload(true);
    setFeedback(null);
    try {
      await apiJson(`sections/${targetSection.id}/documents`, "POST", {
        documentId: attachDocId,
        weekNumber: parseWeekValue(attachWeek),
        tags: normalizeTagInput(attachTags),
        note: attachNote.trim(),
        pinned: attachPinned,
      });
      setAttachDocId("");
      setAttachNote("");
      setAttachTags("");
      setAttachPinned(false);
      setAttachOpen(false);
      setFeedback({ error: false, message: `Đã gắn tài liệu vào học phần ${targetSection.code}.` });
      await onRefresh();
    } catch (reason) {
      setFeedback({ error: true, message: reason instanceof Error ? reason.message : "Không thể gắn tài liệu." });
    } finally {
      setSubmittingUpload(false);
    }
  }

  async function handleSaveEdit(event: React.FormEvent, doc: SectionDocument) {
    event.preventDefault();
    if (busyId || !editName.trim()) return;
    setBusyId(doc.id);
    setFeedback(null);
    try {
      await apiJson(`sections/documents/${doc.id}`, "PATCH", {
        name: editName.trim().slice(0, 180),
        weekNumber: parseWeekValue(editWeek),
        tags: normalizeTagInput(editTags),
        note: editNote.trim(),
        pinned: editPinned,
      });
      setEditingId(null);
      setFeedback({ error: false, message: "Đã cập nhật tài liệu học phần." });
      await onRefresh();
    } catch (reason) {
      setFeedback({ error: true, message: reason instanceof Error ? reason.message : "Không thể cập nhật tài liệu." });
    } finally {
      setBusyId(null);
    }
  }

  async function handleRemove(doc: SectionDocument, deleteFile: boolean) {
    if (busyId) return;
    const msg = deleteFile
      ? `Xóa vĩnh viễn tài liệu “${doc.name}” khỏi học phần và kho lưu trữ?`
      : `Gỡ “${doc.name}” khỏi học phần ${doc.section_code}? Tệp gốc vẫn còn trong Tài liệu của tôi.`;
    if (!window.confirm(msg)) return;
    setBusyId(doc.id);
    setFeedback(null);
    try {
      await apiJson(`sections/documents/${doc.id}${deleteFile ? "?deleteFile=1" : ""}`, "DELETE");
      setFeedback({
        error: false,
        message: deleteFile ? "Đã xóa tài liệu học phần." : `Đã gỡ tài liệu khỏi học phần ${doc.section_code}.`,
      });
      await onRefresh();
    } catch (reason) {
      setFeedback({ error: true, message: reason instanceof Error ? reason.message : "Không thể xóa tài liệu." });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className={styles.root}>
      <div className={styles.toolbar}>
        <div className={styles.summary} aria-live="polite">
          <span><strong>{loading ? "…" : filteredDocuments.length}</strong> tài liệu học phần</span>
          <span><strong>{loading ? "…" : readyCount}</strong> sẵn sàng hỏi đáp</span>
          <span>Đã chọn <strong>{selected.length}/5</strong></span>
        </div>
        {canUpload && (
          <div className={styles.toolbarActions}>
            <button
              type="button"
              className={styles.primaryBtn}
              onClick={() => { setUploadOpen((open) => !open); setAttachOpen(false); }}
            >
              {uploadOpen ? "Đóng tải lên" : "Tải tài liệu học phần"}
            </button>
            {readyPersonal.length > 0 && (
              <button
                type="button"
                className={styles.actionBtn}
                onClick={() => { setAttachOpen((open) => !open); setUploadOpen(false); }}
              >
                {attachOpen ? "Đóng" : "Gắn tài liệu đã có"}
              </button>
            )}
          </div>
        )}
      </div>

      {feedback && (
        <p className={styles.feedback} role={feedback.error ? "alert" : "status"} data-error={feedback.error}>
          {feedback.message}
        </p>
      )}
      {error && (
        <p className={styles.feedback} role="alert" data-error="true">
          {error}
        </p>
      )}

      {canUpload && uploadOpen && (
        <form className={styles.formCard} onSubmit={(event) => void handleDirectUpload(event)}>
          <strong>Tải trực tiếp tài liệu lên học phần</strong>
          <div className={styles.formGrid}>
            {!lockedSectionId && (
              <label>
                Học phần
                <select value={activeUploadSectionId} onChange={(event) => setTargetSectionId(event.target.value)} required>
                  {manageableSections.map((section) => (
                    <option key={section.id} value={section.id}>
                      {section.code} - {section.title}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              Tuần học
              <select value={uploadWeek} onChange={(event) => setUploadWeek(event.target.value)}>
                <option value="general">Tài liệu chung / Đề cương</option>
                {WEEK_OPTIONS.map((week) => (
                  <option key={week} value={String(week)}>Tuần {week}</option>
                ))}
              </select>
            </label>
            <label>
              Tên hiển thị (tùy chọn)
              <input
                type="text"
                maxLength={180}
                value={uploadName}
                placeholder="Để trống sẽ dùng tên tệp"
                onChange={(event) => setUploadName(event.target.value)}
              />
            </label>
          </div>
          <label>
            Chọn tệp PDF hoặc DOCX (tối đa 20 MB)
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.docx"
              required
              disabled={submittingUpload}
              onChange={(event) => setUploadFile(event.target.files?.[0] ?? null)}
            />
          </label>
          <label>
            Thẻ phân loại (ngăn cách bằng dấu phẩy, tối đa 8 thẻ)
            <input
              type="text"
              value={uploadTags}
              placeholder="Slide, Bài tập, Ôn thi..."
              onChange={(event) => setUploadTags(event.target.value)}
            />
          </label>
          <div className={styles.tagFilters} role="group" aria-label="Chọn nhanh tag">
            {MATERIAL_TAG_PRESETS.map((preset) => {
              const active = normalizeTagInput(uploadTags).some((tag) => tag.toLowerCase() === preset.toLowerCase());
              return (
                <button
                  type="button"
                  key={preset}
                  className={styles.tagPreset}
                  aria-pressed={active}
                  onClick={() => setUploadTags((current) => togglePresetTag(current, preset))}
                >
                  {preset}
                </button>
              );
            })}
          </div>
          <label>
            Ghi chú cho sinh viên (tùy chọn)
            <textarea
              maxLength={2000}
              value={uploadNote}
              placeholder="Hướng dẫn đọc trước, bài tập cần làm..."
              onChange={(event) => setUploadNote(event.target.value)}
            />
          </label>
          <label className={styles.checkRow}>
            <input type="checkbox" checked={uploadPinned} onChange={(event) => setUploadPinned(event.target.checked)} />
            Ghim tài liệu ở đầu tuần học
          </label>
          <div className={styles.actions}>
            <button type="submit" className={styles.primaryBtn} disabled={submittingUpload || !uploadFile}>
              {submittingUpload ? "Đang tải lên…" : "Tải lên học phần"}
            </button>
            <button type="button" className={styles.actionBtn} disabled={submittingUpload} onClick={() => setUploadOpen(false)}>
              Hủy
            </button>
          </div>
        </form>
      )}

      {canUpload && attachOpen && (
        <form className={styles.formCard} onSubmit={(event) => void handleAttachExisting(event)}>
          <strong>Gắn tài liệu đã tải lên vào học phần</strong>
          <div className={styles.formGrid}>
            {!lockedSectionId && (
              <label>
                Học phần
                <select value={activeUploadSectionId} onChange={(event) => setTargetSectionId(event.target.value)} required>
                  {manageableSections.map((section) => (
                    <option key={section.id} value={section.id}>
                      {section.code} - {section.title}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              Tài liệu sẵn sàng
              <select value={attachDocId} onChange={(event) => setAttachDocId(event.target.value)} required>
                <option value="">Chọn tài liệu…</option>
                {readyPersonal.map((doc) => (
                  <option key={doc.id} value={doc.id}>{doc.name}</option>
                ))}
              </select>
            </label>
            <label>
              Tuần học
              <select value={attachWeek} onChange={(event) => setAttachWeek(event.target.value)}>
                <option value="general">Tài liệu chung / Đề cương</option>
                {WEEK_OPTIONS.map((week) => (
                  <option key={week} value={String(week)}>Tuần {week}</option>
                ))}
              </select>
            </label>
          </div>
          <label>
            Thẻ phân loại (dấu phẩy)
            <input type="text" value={attachTags} placeholder="Slide, Giáo trình..." onChange={(event) => setAttachTags(event.target.value)} />
          </label>
          <label>
            Ghi chú
            <textarea maxLength={2000} value={attachNote} onChange={(event) => setAttachNote(event.target.value)} />
          </label>
          <label className={styles.checkRow}>
            <input type="checkbox" checked={attachPinned} onChange={(event) => setAttachPinned(event.target.checked)} />
            Ghim ở đầu tuần học
          </label>
          <div className={styles.actions}>
            <button type="submit" className={styles.primaryBtn} disabled={submittingUpload || !attachDocId}>
              {submittingUpload ? "Đang gắn…" : "Gắn vào học phần"}
            </button>
          </div>
        </form>
      )}

      <div className={styles.filters}>
        <input
          type="search"
          aria-label="Tìm tài liệu học phần"
          value={query}
          placeholder="Tìm tên tài liệu, tag, ghi chú..."
          onChange={(event) => setQuery(event.target.value)}
        />
        {!lockedSectionId && (
          <select aria-label="Lọc theo học phần" value={sectionFilter} onChange={(event) => setSectionFilter(event.target.value)}>
            <option value="all">Tất cả học phần</option>
            {sections.map((section) => (
              <option key={section.id} value={section.id}>
                {section.code} - {section.title}
              </option>
            ))}
          </select>
        )}
        <select aria-label="Lọc theo tuần học" value={weekFilter} onChange={(event) => setWeekFilter(event.target.value)}>
          <option value="all">Mọi tuần học</option>
          <option value="general">Tài liệu chung / Đề cương</option>
          {WEEK_OPTIONS.map((week) => (
            <option key={week} value={String(week)}>Tuần {week}</option>
          ))}
        </select>
      </div>

      {availableTags.length > 0 && (
        <div className={styles.tagFilters} role="group" aria-label="Lọc theo thẻ">
          <button type="button" className={styles.tagChip} aria-pressed={!tagFilter} onClick={() => setTagFilter("")}>
            Tất cả tag
          </button>
          {availableTags.map((tag) => (
            <button
              type="button"
              key={tag}
              className={styles.tagChip}
              aria-pressed={tagFilter.toLowerCase() === tag.toLowerCase()}
              onClick={() => setTagFilter((current) => (current.toLowerCase() === tag.toLowerCase() ? "" : tag))}
            >
              {tag}
            </button>
          ))}
        </div>
      )}

      {loading ? (
        <div className={styles.empty} role="status">Đang tải tài liệu học phần…</div>
      ) : sections.length === 0 ? (
        <div className={styles.empty}>
          Bạn chưa tham gia lớp học phần nào. Mở mục <strong>Nhóm học</strong> -&gt; <strong>Lớp học phần</strong> để tham gia bằng mã lớp do giảng viên cung cấp.
        </div>
      ) : weekGroups.length === 0 ? (
        <div className={styles.empty}>
          Chưa có tài liệu học phần nào phù hợp bộ lọc hiện tại.
        </div>
      ) : (
        <div className={styles.weekList}>
          {weekGroups.map((group) => (
            <section key={group.weekNumber ?? "general"} className={styles.weekGroup}>
              <header className={styles.weekHeader}>
                <h3>{group.label}</h3>
                <span>{group.items.length} tài liệu</span>
              </header>
              <ul className={styles.materialList}>
                {group.items.map((doc) => {
                  const chosen = selected.includes(doc.document_id);
                  const canOpen = ["ready", "queued", "processing"].includes(doc.status);
                  const isEditing = editingId === doc.id;
                  return (
                    <li key={doc.id} className={styles.materialRow}>
                      <div className={styles.materialHead}>
                        <div className={styles.materialMain}>
                          <div className={styles.titleRow}>
                            {doc.pinned && <span className={styles.pinnedBadge}>Đã ghim</span>}
                            <Link href={`/study/documents/${doc.document_id}`} prefetch={false}>{doc.name}</Link>
                          </div>
                          <p className={styles.meta}>
                            {!lockedSectionId ? `${doc.section_code} · ` : ""}
                            Giảng viên: {doc.lecturer_username} · {subjectLabel(doc.subject)} · {doc.file_type.toUpperCase()} · {fileSize(doc.size_bytes)} ·{" "}
                            <span className={`pill ${doc.status}`}>{statuses[doc.status] ?? doc.status}</span>
                          </p>
                          {(doc.tags ?? []).length > 0 && (
                            <div className={styles.tagRow}>
                              {doc.tags.map((tag) => (
                                <span key={tag} className={styles.tagBadge}>{tag}</span>
                              ))}
                            </div>
                          )}
                          {doc.note && <p className={styles.note}>{doc.note}</p>}
                        </div>
                        <div className={styles.actions}>
                          <label className={styles.choose}>
                            <input
                              type="checkbox"
                              checked={chosen}
                              disabled={doc.status !== "ready" || (!chosen && selected.length >= 5)}
                              onChange={() => onChoose(doc.document_id)}
                            />
                            <span>{chosen ? "Đã chọn" : "Hỏi đáp"}</span>
                          </label>
                          {doc.status === "ready" && (
                            <button
                              type="button"
                              className={styles.actionBtn}
                              onClick={() => setMindMapDoc(doc)}
                            >
                              Sơ đồ tư duy
                            </button>
                          )}
                          {canOpen && (
                            <a
                              className={styles.openLink}
                              href={`/api/documents/${doc.document_id}/file`}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              {doc.file_type === "pdf" ? "Mở PDF" : "Tải DOCX"}
                            </a>
                          )}
                          {doc.can_edit && (
                            <>
                              <button
                                type="button"
                                className={styles.actionBtn}
                                disabled={busyId === doc.id}
                                onClick={() => (isEditing ? setEditingId(null) : openEdit(doc))}
                              >
                                {isEditing ? "Đóng sửa" : "Chỉnh sửa"}
                              </button>
                              <button
                                type="button"
                                className={styles.dangerBtn}
                                disabled={busyId === doc.id}
                                onClick={() => void handleRemove(doc, false)}
                              >
                                Gỡ khỏi lớp
                              </button>
                              <button
                                type="button"
                                className={styles.dangerBtn}
                                disabled={busyId === doc.id}
                                onClick={() => void handleRemove(doc, true)}
                              >
                                Xóa vĩnh viễn
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      {isEditing && (
                        <form className={styles.editForm} onSubmit={(event) => void handleSaveEdit(event, doc)}>
                          <div className={styles.formGrid}>
                            <label>
                              Tên tài liệu
                              <input type="text" required maxLength={180} value={editName} onChange={(event) => setEditName(event.target.value)} />
                            </label>
                            <label>
                              Tuần học
                              <select value={editWeek} onChange={(event) => setEditWeek(event.target.value)}>
                                <option value="general">Tài liệu chung / Đề cương</option>
                                {WEEK_OPTIONS.map((week) => (
                                  <option key={week} value={String(week)}>Tuần {week}</option>
                                ))}
                              </select>
                            </label>
                          </div>
                          <label>
                            Thẻ phân loại (dấu phẩy)
                            <input type="text" value={editTags} onChange={(event) => setEditTags(event.target.value)} />
                          </label>
                          <div className={styles.tagFilters} role="group" aria-label="Chọn nhanh tag khi sửa">
                            {MATERIAL_TAG_PRESETS.map((preset) => {
                              const active = normalizeTagInput(editTags).some((tag) => tag.toLowerCase() === preset.toLowerCase());
                              return (
                                <button
                                  type="button"
                                  key={preset}
                                  className={styles.tagPreset}
                                  aria-pressed={active}
                                  onClick={() => setEditTags((current) => togglePresetTag(current, preset))}
                                >
                                  {preset}
                                </button>
                              );
                            })}
                          </div>
                          <label>
                            Ghi chú cho sinh viên
                            <textarea maxLength={2000} value={editNote} onChange={(event) => setEditNote(event.target.value)} />
                          </label>
                          <label className={styles.checkRow}>
                            <input type="checkbox" checked={editPinned} onChange={(event) => setEditPinned(event.target.checked)} />
                            Ghim ở đầu tuần học
                          </label>
                          <div className={styles.actions}>
                            <button type="submit" className={styles.primaryBtn} disabled={busyId === doc.id}>
                              {busyId === doc.id ? "Đang lưu…" : "Lưu thay đổi"}
                            </button>
                            <button type="button" className={styles.actionBtn} onClick={() => setEditingId(null)}>
                              Hủy
                            </button>
                          </div>
                        </form>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
      <DocumentMindMapModal
        open={Boolean(mindMapDoc)}
        onClose={() => setMindMapDoc(null)}
        defaultTopic={mindMapDoc ? mindMapDoc.name.replace(/\.(pdf|docx|png|jpe?g|webp)$/i, "") : ""}
        documentIds={mindMapDoc ? [mindMapDoc.document_id] : []}
        subject={mindMapDoc?.subject}
        autoGenerate
        onAskNode={
          onAskMindMap && mindMapDoc
            ? (prompt, normalizedSubject) =>
                onAskMindMap(mindMapDoc.document_id, prompt, normalizedSubject)
            : undefined
        }
        onQuotaChanged={onQuotaChanged}
      />
    </div>
  );
}
