"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import type { StudyDocument } from "@/core/types";
import { catalogSearch, documentReaderHref } from "@/core/document-catalog";
import { isImageFileType, statuses, subjects, type Subject } from "@/core/validation";
import { SelectField } from "./select-field";
import { DocumentListRow } from "./document-list-row";
import { DocumentMindMapModal } from "./document-mindmap-modal";
import styles from "./document-repository.module.css";

type DocumentAction = "retry" | "delete" | "complete";
const documentStates = ["ready", "queued", "processing", "failed", "uploading", "deleting"];
const dateFormat = new Intl.DateTimeFormat("vi-VN", { dateStyle: "medium", timeZone: "Asia/Ho_Chi_Minh" });
const subjectName = (value: string) => subjects[value as keyof typeof subjects] ?? value;
const fileSize = (bytes: number) => bytes < 1024 * 1024
  ? `${Math.max(1, Math.round(bytes / 1024))} KB`
  : `${(bytes / 1024 / 1024).toLocaleString("vi-VN", { maximumFractionDigits: 1 })} MB`;

export function DocumentRepository({ documents, selected, loading, error, online, uploading, mode = "personal",
  onChoose, onUpload, onAction, onRefresh, onAskMindMap, onQuotaChanged }: {
  documents: StudyDocument[];
  selected: string[];
  loading: boolean;
  error: string;
  online: boolean;
  uploading: boolean;
  mode?: "personal" | "knowledge";
  onChoose: (id: string) => void;
  onUpload: (file: File, subject: string) => Promise<void>;
  onAction: (id: string, action: DocumentAction) => Promise<void>;
  onRefresh: () => Promise<void>;
  onAskMindMap?: (documentId: string, prompt: string, subject: Subject | "") => void;
  onQuotaChanged?: () => void;
}) {
  const [query, setQuery] = useState("");
  const [subject, setSubject] = useState("all");
  const [status, setStatus] = useState("all");
  const [sort, setSort] = useState("newest");
  const [uploadSubject, setUploadSubject] = useState("calculus");
  const [actionId, setActionId] = useState<string | null>(null);
  const [mindMapDoc, setMindMapDoc] = useState<StudyDocument | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const processing = documents.filter((doc) => ["uploading", "queued", "processing"].includes(doc.status)).length;
  const ready = documents.filter(doc => doc.status === "ready").length;
  const search = catalogSearch(query, mode === "knowledge");
  const filtered = documents.filter(doc => (subject === "all" || doc.subject === subject)
    && (status === "all" || doc.status === status)
    && search.matches(doc, subjectName(doc.subject))).sort((a, b) => {
    if (sort === "name") return a.name.localeCompare(b.name, "vi-VN", { numeric: true });
    return (sort === "oldest" ? 1 : -1) * (Date.parse(a.created_at) - Date.parse(b.created_at))
      || a.name.localeCompare(b.name, "vi-VN");
  });
  const filteredActive = Boolean(query || subject !== "all" || status !== "all");
  const uploadDisabled = uploading || documents.length >= 20;

  function resetFilters() {
    setQuery("");
    setSubject("all");
    setStatus("all");
  }
  async function act(doc: StudyDocument, action: DocumentAction) {
    if (actionId) return;
    if (action === "delete" && !window.confirm(`Xóa tài liệu “${doc.name}” và dữ liệu liên quan?`)) return;
    setActionId(doc.id);
    try { await onAction(doc.id, action); } finally { setActionId(null); }
  }

  return (
    <div className={styles.repository}>
      <div className={styles.intro}>
        <div className={styles.summary}>
          <div aria-live="polite">
            <span><strong>{loading ? "…" : ready}</strong> sẵn sàng</span>
            {mode === "personal" && <span><strong>{loading ? "…" : processing}</strong> đang xử lý</span>}
          </div>
        </div>
        {mode === "personal" && <div className={styles.upload}>
          <div className={styles.uploadControls}>
            <SelectField label="Môn học của tài liệu tải lên" value={uploadSubject} onChange={setUploadSubject}
              disabled={uploading} compact options={Object.entries(subjects).map(([value, label]) => ({ value, label }))} />
            <input className="sr-only" ref={fileInput} type="file" accept=".pdf,.docx" aria-label="Chọn PDF hoặc DOCX để tải lên"
              disabled={uploadDisabled} onChange={(event) => {
                const input = event.currentTarget;
                const file = input.files?.[0];
                if (file) void onUpload(file, uploadSubject).finally(() => { input.value = ""; });
              }} />
            <button className={styles.uploadButton} disabled={uploadDisabled} onClick={() => fileInput.current?.click()}>
              {uploading ? "Đang tải…" : "Tải tài liệu lên"}
            </button>
          </div>
          <small>{documents.length >= 20 ? "Đã đạt giới hạn 20 tài liệu. Xóa bớt để tải thêm."
            : !online ? "PDF, DOCX · Tối đa 20 MB · Tài liệu tải lên sẽ chờ xử lý"
              : "PDF, DOCX · Tối đa 20 MB mỗi tệp"}</small>
        </div>}
      </div>
      <div className={styles.filters}>
        <label className={styles.search}><span className="sr-only">Tìm trong kho tài liệu</span>
          <input type="search" value={query} placeholder={mode === "knowledge" ? "Tên, môn học hoặc khoảng trang…" : "Tìm tên tài liệu hoặc môn học…"} onChange={(event) => setQuery(event.target.value)} />
        </label>
        <SelectField label="Lọc môn học" value={subject} onChange={setSubject} compact
          options={[{ value: "all", label: "Tất cả môn học" }, ...Object.entries(subjects).map(([value, label]) => ({ value, label }))]} />
        <SelectField label="Lọc trạng thái" value={status} onChange={setStatus} compact
          options={[{ value: "all", label: "Mọi trạng thái" }, ...documentStates.map((value) => ({ value, label: statuses[value] }))]} />
        <SelectField label="Sắp xếp tài liệu" value={sort} onChange={setSort} compact
          options={[{ value: "newest", label: "Mới nhất" }, { value: "oldest", label: "Cũ nhất" }, { value: "name", label: "Theo tên A–Z" }]} />
      </div>
      {error && <div className={styles.error} role="alert"><span>Chưa thể cập nhật kho tài liệu. {documents.length > 0 ? "Đang hiển thị dữ liệu lần tải trước." : error}</span>
        <button onClick={() => void onRefresh()} disabled={loading}>Thử lại</button></div>}
      <div className={styles.results}>
        <p role="status">{loading ? "Đang tải tài liệu…" : `${filtered.length}/${documents.length} tài liệu`}
          <span>Đã chọn {selected.length}/5 để hỏi đáp</span></p>
        {filteredActive && <button onClick={resetFilters}>Xóa bộ lọc</button>}
      </div>
      <div className={styles.listViewport} aria-busy={loading}>
        {loading ? <div className={styles.empty}><p>Đang tải kho tài liệu của bạn…</p></div>
          : error && documents.length === 0 ? <div className={styles.empty}><h3>Kho tài liệu chưa tải được</h3><p>Thử tải lại để xem tài liệu hiện có.</p></div>
            : filtered.length === 0 ? <div className={styles.empty}>
              <h3>{documents.length ? "Chưa tìm thấy tài liệu phù hợp" : mode === "knowledge" ? "Chưa có tài liệu chung" : "Giáo trình của bạn sẽ ở đây"}</h3>
              <p>{documents.length ? "Thử một tên khác hoặc bỏ bớt bộ lọc."
                : mode === "knowledge" ? "Tài liệu được công bố sẽ xuất hiện tại đây. Tài liệu cá nhân nằm ở tab Tài liệu của tôi."
                  : "Chọn môn học rồi tải PDF hoặc DOCX lên. Tài liệu đã xử lý sẽ xuất hiện trong kho để đọc lại và hỏi đáp."}</p>
              {documents.length > 0 && <button onClick={resetFilters}>Xem tất cả tài liệu</button>}
            </div> : <ul className={styles.list} aria-label="Danh sách tài liệu">{filtered.map((doc) => {
              const href = documentReaderHref(doc.id, search.page);
              const chosen = selected.includes(doc.id);
              const date = new Date(doc.created_at);
              return <DocumentListRow key={doc.id} type={doc.file_type} selected={chosen}
                actions={<>
                  <label className={styles.choose}>
                    <input type="checkbox" checked={chosen} aria-label={`Chọn ${doc.name} để hỏi đáp`}
                      disabled={doc.status !== "ready" || (!chosen && selected.length >= 5)} onChange={() => onChoose(doc.id)} />
                    <span>{chosen ? "Đã chọn" : "Hỏi đáp"}</span>
                  </label>
                  {doc.status === "ready" && (
                    <button
                      type="button"
                      className={styles.openFile}
                      onClick={() => setMindMapDoc(doc)}
                    >
                      Sơ đồ tư duy<span className="sr-only">: {doc.name}</span>
                    </button>
                  )}
                  {doc.status === "ready" && <a className={styles.openFile} href={`/api/documents/${doc.id}/file${search.page ? "?page=" + search.page : ""}`} target="_blank" rel="noopener noreferrer">
                    {doc.file_type === "pdf" ? (search.page ? `Mở trang ${search.page}` : "Mở PDF") : isImageFileType(doc.file_type) ? "Xem ảnh" : "Tải DOCX"}<span className="sr-only">: {doc.name} (mở trong tab mới)</span>
                  </a>}
                  {mode === "personal" && doc.status === "failed" && <button disabled={!online || actionId !== null} onClick={() => void act(doc, "retry")}>Thử xử lý lại</button>}
                  {mode === "personal" && doc.status === "uploading" && <button disabled={!online || actionId !== null} onClick={() => void act(doc, "complete")}>Xác nhận tải</button>}
                  {mode === "personal" && doc.status === "deleting" && doc.error && <button disabled={actionId !== null} onClick={() => void act(doc, "delete")}>Thử xóa lại</button>}
                  {mode === "personal" && !doc.managed && doc.status !== "deleting" && <button className={styles.delete} disabled={actionId !== null} onClick={() => void act(doc, "delete")}>
                    {actionId === doc.id ? "Đang gửi…" : "Xóa"}<span className="sr-only"> {doc.name}</span></button>}
                </>}>
                <h3 title={doc.name}><Link href={href} prefetch={false}>{doc.name}</Link></h3>
                <p className={styles.metadata}>
                  <span>{subjectName(doc.subject)}</span><span>{fileSize(doc.size_bytes)}</span>
                  {doc.page_count && <span>{doc.page_count} trang</span>}
                  <time dateTime={doc.created_at}>{Number.isNaN(date.getTime()) ? "Chưa xác định ngày" : dateFormat.format(date)}</time>
                  <span className={`pill ${doc.status}`}>{statuses[doc.status] ?? doc.status}</span>
                </p>
                {doc.description && <p className={styles.description} title={doc.description}>{doc.description}</p>}
                {doc.error && <p className={styles.rowError}>{doc.error}</p>}
              </DocumentListRow>;
            })}</ul>}
      </div>
      <DocumentMindMapModal
        open={Boolean(mindMapDoc)}
        onClose={() => setMindMapDoc(null)}
        defaultTopic={mindMapDoc ? mindMapDoc.name.replace(/\.(pdf|docx|png|jpe?g|webp)$/i, "") : ""}
        documentIds={mindMapDoc ? [mindMapDoc.id] : []}
        subject={mindMapDoc?.subject}
        autoGenerate
        onAskNode={
          onAskMindMap && mindMapDoc
            ? (prompt, normalizedSubject) => onAskMindMap(mindMapDoc.id, prompt, normalizedSubject)
            : undefined
        }
        onQuotaChanged={onQuotaChanged}
      />
    </div>
  );
}
