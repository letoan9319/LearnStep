"use client";

import { useEffect, useState } from "react";
import type { CardOcclusion } from "@/core/cloze-cards";
import type { GeneratedCard } from "@/core/self-study-ai";
import {
  cardStage, forecastCards7Days, gradeLabels, intervalLabel, MAX_CARDS_PER_PLAN, memoryStrengthLabel,
  nextFsrsReview, studyToday,
  type Grade, type StudyCard,
} from "@/core/study-cards";
import { exportCardsToAnkiCsv, safeExportSlug, triggerTextDownload } from "@/core/study-export";
import type { Subject } from "@/core/validation";
import { AiCardGenerator } from "./ai-card-generator";
import { FlashcardBoard, type FlashcardDraftEdit, type FlashcardItem } from "./flashcard-board";
import { ImageOcclusionEditor } from "./image-occlusion-editor";
import { Markdown } from "./markdown";
import { StudyModal } from "./study-modal";
import styles from "./plan-cards.module.css";

type DraftCard = GeneratedCard & { id: string; selected: boolean };
type DeckView = "all" | "due" | "draft";

const grades: Grade[] = ["again", "hard", "good"];

async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch("/api/" + path, {
    method,
    headers: method === "GET" ? undefined : { "Content-Type": "application/json" },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(15000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Không thể hoàn thành yêu cầu. Hãy thử lại.");
  return data as T;
}

const dateLabel = (day: string, today: string) => {
  if (day <= today) return "Đến hạn ôn";
  const [year, month, date] = day.split("-");
  return `Ôn ngày ${date}/${month}${year === today.slice(0, 4) ? "" : `/${year}`}`;
};

export function PlanCards({ planId, saved, reload, subject, documentIds, defaultScope, onReview: _onReview, onChanged, onQuotaChanged }: {
  planId: string;
  saved: boolean;
  reload: number;
  subject: Subject;
  documentIds: string[];
  defaultScope: string;
  onReview?: (cards: StudyCard[]) => void;
  onChanged: () => void;
  onQuotaChanged?: () => void;
}) {
  const [cards, setCards] = useState<StudyCard[]>([]);
  const [localReload, setLocalReload] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [generatorOpen, setGeneratorOpen] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [front, setFront] = useState("");
  const [back, setBack] = useState("");
  const [manualOcclusion, setManualOcclusion] = useState<CardOcclusion | null>(null);
  const [drafts, setDrafts] = useState<DraftCard[]>([]);
  const [viewMode, setViewMode] = useState<DeckView>("all");
  const [boardIndex, setBoardIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [editing, setEditing] = useState<(FlashcardDraftEdit & { id: string; target: "saved" | "draft" }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [gradingBusy, setGradingBusy] = useState(false);
  const today = studyToday();

  useEffect(() => {
    if (!saved) return;
    let active = true;
    setLoading(true);
    call<StudyCard[]>(`cards?plan=${planId}`)
      .then(data => { if (active) { setCards(data); setError(""); } })
      .catch(reason => { if (active) setError((reason as Error).message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [planId, saved, reload, localReload]);

  function switchView(nextView: DeckView) {
    if (nextView === "draft" && !drafts.length) return;
    setViewMode(nextView);
    setBoardIndex(0);
    setFlipped(false);
    setEditing(null);
    setError("");
  }

  function handleGenerated(generated: GeneratedCard[]) {
    const nextDrafts = generated.map(card => ({ ...card, id: crypto.randomUUID(), selected: true }));
    setDrafts(nextDrafts);
    setViewMode("draft");
    setBoardIndex(0);
    setFlipped(false);
    setEditing(null);
    setManualOpen(false);
    setError("");
    setNotice(`AI đã tạo ${nextDrafts.length} thẻ nháp. Lật xem công thức trên board trước khi lưu vào bộ thẻ.`);
  }

  // Rendered inside the plan form, so adding a card must not submit or nest a form.
  async function addManual() {
    if (busy || !front.trim() || !back.trim()) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const card = {
        id: crypto.randomUUID(),
        front: front.trim(),
        back: back.trim(),
        ...(manualOcclusion && manualOcclusion.masks.length > 0 ? { occlusion: manualOcclusion } : {}),
      };
      await call("cards", "POST", { plan: planId, cards: [card] });
      const created: StudyCard = {
        ...card, plan_id: planId, box: 0, due_on: today, reviews: 0, lapses: 0, last_reviewed_at: null,
        created_at: new Date().toISOString(),
      };
      const nextIndex = cards.length;
      setCards(current => [...current, created]);
      setFront("");
      setBack("");
      setManualOcclusion(null);
      setManualOpen(false);
      setViewMode("all");
      setBoardIndex(nextIndex);
      setFlipped(false);
      setNotice("Đã thêm thẻ mới vào bộ thẻ. Thẻ mới đến hạn ôn ngay hôm nay.");
      onChanged();
    } catch (reason) {
      setError((reason as Error).message);
    } finally { setBusy(false); }
  }

  async function saveDrafts() {
    const chosen = drafts.filter(item => item.selected && item.front.trim() && item.back.trim());
    if (!chosen.length || busy) return;
    const remaining = MAX_CARDS_PER_PLAN - cards.length;
    if (chosen.length > remaining) {
      setError(`Kế hoạch chỉ còn chỗ cho ${remaining} thẻ.`);
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await call("cards", "POST", {
        plan: planId,
        cards: chosen.map(item => ({ id: item.id, front: item.front.trim(), back: item.back.trim() })),
      });
      setDrafts([]);
      setViewMode("all");
      setBoardIndex(cards.length);
      setFlipped(false);
      setEditing(null);
      setLocalReload(value => value + 1);
      setNotice(`Đã lưu ${chosen.length} thẻ vào bộ thẻ. Các thẻ mới đến hạn ôn ngay hôm nay.`);
      onChanged();
    } catch (reason) {
      setError((reason as Error).message);
    } finally { setBusy(false); }
  }

  async function saveEdit() {
    if (!editing || busy || !editing.front.trim() || !editing.back.trim()) return;
    const trimmedFront = editing.front.trim();
    const trimmedBack = editing.back.trim();
    if (editing.target === "draft") {
      setDrafts(current => current.map(item => item.id === editing.id ? { ...item, front: trimmedFront, back: trimmedBack } : item));
      setEditing(null);
      setNotice("Đã cập nhật nội dung thẻ nháp.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const updated = await call<StudyCard>(`cards/${editing.id}`, "POST", { front: trimmedFront, back: trimmedBack });
      setCards(current => current.map(card => card.id === updated.id ? updated : card));
      setEditing(null);
    } catch (reason) {
      setError((reason as Error).message);
    } finally { setBusy(false); }
  }

  async function removeCard(card: StudyCard) {
    if (busy || !window.confirm("Xóa thẻ này? Lịch sử ôn của thẻ cũng sẽ mất.")) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await call(`cards/${card.id}`, "DELETE");
      setCards(current => current.filter(item => item.id !== card.id));
      setFlipped(false);
      setEditing(null);
      setBoardIndex(current => Math.max(0, current - 1));
      onChanged();
    } catch (reason) {
      setError((reason as Error).message);
    } finally { setBusy(false); }
  }

  async function gradeSavedCard(card: StudyCard, grade: Grade, activeCount: number, currentIdx: number) {
    if (gradingBusy || busy) return;
    setGradingBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await call<{
        box: number;
        due_on: string;
        difficulty?: number;
        stability?: number;
        last_interval_days?: number;
      }>(`cards/${card.id}/review`, "POST", { grade });
      setCards(current => current.map(item => item.id === card.id ? {
        ...item,
        box: result.box,
        due_on: result.due_on,
        difficulty: result.difficulty ?? item.difficulty,
        stability: result.stability ?? item.stability,
        last_interval_days: result.last_interval_days ?? item.last_interval_days,
        reviews: item.reviews + 1,
        lapses: grade === "again" ? item.lapses + 1 : item.lapses,
        last_reviewed_at: new Date().toISOString(),
      } : item));
      setFlipped(false);
      if (viewMode === "due" && result.due_on > today) {
        const nextCount = activeCount - 1;
        if (nextCount <= 0) {
          setBoardIndex(0);
          setNotice("Bạn đã ôn xong tất cả thẻ đến hạn hôm nay.");
        } else {
          setBoardIndex(Math.min(currentIdx, nextCount - 1));
        }
      } else if (activeCount > 1) {
        setBoardIndex(currentIdx < activeCount - 1 ? currentIdx + 1 : 0);
      }
      onChanged();
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setGradingBusy(false);
    }
  }

  if (!saved) {
    return <section className={styles.cards} aria-labelledby="plan-cards-heading">
      <h3 id="plan-cards-heading">Thẻ ghi nhớ</h3>
      <p className={styles.meta}>Lưu kế hoạch trước, sau đó bạn có thể tạo thẻ và ôn theo lịch.</p>
    </section>;
  }

  const due = cards.filter(card => card.due_on <= today);
  const learned = cards.filter(card => card.box >= 3).length;
  const activeMode: DeckView = viewMode === "draft" && !drafts.length ? "all" : viewMode;
  const activeSaved = activeMode === "due" ? due : cards;
  const safeSavedIndex = activeSaved.length ? Math.min(Math.max(boardIndex, 0), activeSaved.length - 1) : 0;
  const currentSaved = activeMode !== "draft" ? activeSaved[safeSavedIndex] ?? null : null;
  const safeDraftIndex = drafts.length ? Math.min(Math.max(boardIndex, 0), drafts.length - 1) : 0;
  const currentDraft = activeMode === "draft" ? drafts[safeDraftIndex] ?? null : null;
  const selectedDraftCount = drafts.filter(item => item.selected && item.front.trim() && item.back.trim()).length;
  const remainingSlots = MAX_CARDS_PER_PLAN - cards.length;

  const savedBoardItems: FlashcardItem[] = activeSaved.map(card => ({
    id: card.id,
    front: card.front,
    back: card.back,
    occlusion: card.occlusion ?? null,
    badge: cardStage(card.box),
    badgeTone: card.box === 0 ? "new" : card.box >= 3 ? "learned" : "learning",
    meta: `${dateLabel(card.due_on, today)} · ${memoryStrengthLabel(card.stability, card.box)}${card.reviews ? ` · Đã ôn ${card.reviews} lần` : ""}`,
  }));

  const draftBoardItems: FlashcardItem[] = drafts.map(item => ({
    id: item.id,
    front: item.front,
    back: item.back,
    badge: item.selected ? "Bản nháp AI" : "Bỏ qua",
    badgeTone: item.selected ? "draft" : "skipped",
    meta: item.selected ? "Sẽ lưu vào bộ thẻ" : "Không lưu thẻ này",
    selected: item.selected,
  }));

  const forecast7d = forecastCards7Days(cards, today);
  const maxForecast = Math.max(1, ...forecast7d.map(item => item.due));

  const savedGradeOptions = currentSaved
    ? grades.map((grade, idx) => ({
      grade,
      label: gradeLabels[grade],
      hint: intervalLabel(nextFsrsReview(currentSaved, grade).days),
      keyHint: String(idx + 1),
    }))
    : undefined;

  return <section className={styles.cards} aria-labelledby="plan-cards-heading">
    <header className={styles.header}>
      <div>
        <h3 id="plan-cards-heading">Thẻ ghi nhớ</h3>
        <p className={styles.meta}>{cards.length} thẻ · {due.length} đến hạn hôm nay · {learned} đã thuộc</p>
      </div>
      <div className={styles.actions}>
        <button
          type="button"
          className={styles.primary}
          disabled={busy || cards.length >= MAX_CARDS_PER_PLAN}
          onClick={() => { setError(""); setManualOpen(false); setGeneratorOpen(true); }}
        >
          Tạo thẻ bằng AI
        </button>
        <button
          type="button"
          disabled={busy || aiBusy || cards.length >= MAX_CARDS_PER_PLAN}
          onClick={() => { setError(""); setGeneratorOpen(false); setManualOpen(true); }}
        >
          Thêm thẻ thủ công
        </button>
        <button
          type="button"
          disabled={cards.length === 0}
          onClick={() => {
            const csv = exportCardsToAnkiCsv(cards, `learnstep-${subject}`);
            triggerTextDownload(`${safeExportSlug(`the-ghi-nho-${subject}`)}.csv`, csv, "text/csv;charset=utf-8");
          }}
        >
          Xuất Anki (.csv)
        </button>
      </div>
    </header>

    {cards.length > 0 && <progress value={learned} max={cards.length} aria-label={`Đã thuộc ${learned}/${cards.length} thẻ`} />}
    {cards.length > 0 && (
      <div className={styles.forecastBar} aria-label="Dự báo thẻ cần ôn 7 ngày tới">
        <span className={styles.meta}>Dự báo ôn 7 ngày tới (FSRS):</span>
        <div className={styles.forecastGrid}>
          {forecast7d.map((day, idx) => {
            const label = idx === 0 ? "Hôm nay" : day.date.slice(8) + "/" + day.date.slice(5, 7);
            const heightPct = day.due > 0 ? Math.max(16, Math.round((day.due / maxForecast) * 100)) : 4;
            return (
              <div key={day.date} className={styles.forecastCol} title={`${label}: ${day.due} thẻ`}>
                <span className={styles.forecastCount}>{day.due}</span>
                <span className={styles.forecastTrack}>
                  <span className={styles.forecastFill} data-empty={day.due === 0 || undefined} style={{ height: `${heightPct}%` }} />
                </span>
                <span className={styles.forecastLabel}>{label}</span>
              </div>
            );
          })}
        </div>
      </div>
    )}

    <StudyModal
      open={generatorOpen}
      onClose={() => setGeneratorOpen(false)}
      title="Tạo thẻ ghi nhớ bằng AI"
      subtitle={`Mỗi lần tạo sẽ đưa vào bản nháp để bạn kiểm tra công thức trước khi lưu (còn ${Math.max(0, remainingSlots)} chỗ).`}
      size="lg"
      busy={aiBusy}
    >
      <AiCardGenerator
        open={generatorOpen}
        onOpenChange={setGeneratorOpen}
        subject={subject}
        documentIds={documentIds}
        defaultScope={defaultScope}
        hasDraft={drafts.length > 0}
        embedded
        onGenerated={handleGenerated}
        onBusyChange={setAiBusy}
        onQuotaChanged={onQuotaChanged}
      />
    </StudyModal>

    <StudyModal
      open={manualOpen}
      onClose={() => { setError(""); setManualOpen(false); }}
      title="Thêm thẻ thủ công"
      subtitle="Công thức toán bọc bằng $...$ hoặc $$...$$. Thẻ mới đến hạn ôn ngay hôm nay."
      size="lg"
      busy={busy}
      footer={<>
        <button type="button" className={styles.modalBtn} disabled={busy} onClick={() => { setError(""); setManualOpen(false); }}>Hủy</button>
        <button
          type="button"
          className={styles.modalPrimary}
          onClick={() => void addManual()}
          disabled={busy || !front.trim() || !back.trim() || cards.length >= MAX_CARDS_PER_PLAN}
        >
          {busy ? "Đang thêm…" : "Thêm thẻ"}
        </button>
      </>}
    >
      <div className={styles.modalForm}>
        <div className={styles.addGrid}>
          <div className={styles.addColumn}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <label htmlFor="manual-card-front" style={{ margin: 0 }}>Mặt trước (câu hỏi / điền khuyết)</label>
              <button
                type="button"
                style={{ padding: "3px 8px", fontSize: 12 }}
                onClick={() => setFront(current => `${current}${current && !current.endsWith(" ") ? " " : ""}{{từ khóa::gợi ý}}`)}
              >
                Chèn {"{{...}}"}
              </button>
            </div>
            <textarea id="manual-card-front" value={front} maxLength={500} rows={4} placeholder="Ví dụ: Đạo hàm của $\sin x$ là {{\cos x::lượng giác}}"
              onChange={event => setFront(event.target.value)} />
            {front.trim() && <div className={styles.previewBox}>
              <span className={styles.previewLabel}>Xem trước câu hỏi</span>
              <Markdown content={front} chatMath />
            </div>}
          </div>
          <div className={styles.addColumn}>
            <label>Mặt sau (đáp án)
              <textarea value={back} maxLength={1000} rows={4} placeholder="Ví dụ: $\cos x$"
                onChange={event => setBack(event.target.value)} />
            </label>
            {back.trim() && <div className={styles.previewBox} data-back="true">
              <span className={styles.previewLabel}>Xem trước đáp án</span>
              <Markdown content={back} chatMath />
            </div>}
          </div>
        </div>
        <ImageOcclusionEditor
          documentIds={documentIds}
          value={manualOcclusion}
          onChange={setManualOcclusion}
          disabled={busy}
        />
        {error && <p className={styles.error} role="alert">{error}</p>}
      </div>
    </StudyModal>

    <div className={styles.deckBar}>
      <div className={styles.deckTabs} role="tablist" aria-label="Chế độ xem bộ thẻ">
        <button type="button" role="tab" aria-selected={activeMode === "all"}
          className={styles.deckTab} onClick={() => switchView("all")}>
          Tất cả ({cards.length})
        </button>
        <button type="button" role="tab" aria-selected={activeMode === "due"}
          className={styles.deckTab} onClick={() => switchView("due")}>
          Đến hạn ({due.length})
        </button>
        {drafts.length > 0 && <button type="button" role="tab" aria-selected={activeMode === "draft"}
          className={styles.deckTab} data-draft="true" onClick={() => switchView("draft")}>
          Bản nháp AI ({selectedDraftCount}/{drafts.length})
        </button>}
      </div>
    </div>

    {activeMode === "draft" && drafts.length > 0 && <div className={styles.draftBanner} role="region" aria-label="Xác nhận lưu thẻ nháp AI">
      <div>
        <strong>Đang xem bản nháp do AI đề xuất ({selectedDraftCount}/{drafts.length} thẻ được chọn)</strong>
        <p className={styles.meta}>
          Lật từng thẻ để kiểm tra công thức, chỉnh sửa hoặc bỏ qua thẻ chưa đạt rồi lưu vào bộ thẻ (còn chỗ {Math.max(0, remainingSlots)} thẻ).
        </p>
      </div>
      <div className={styles.actions}>
        <button type="button" className={styles.primary} disabled={busy || !selectedDraftCount} onClick={saveDrafts}>
          {busy ? "Đang lưu…" : `Lưu ${selectedDraftCount} thẻ vào bộ thẻ`}
        </button>
        <button type="button" disabled={busy} onClick={() => { setDrafts([]); switchView("all"); setNotice("Đã hủy bản nháp AI."); }}>
          Hủy bản nháp
        </button>
      </div>
    </div>}

    {error && <p className={styles.error} role="alert">{error}</p>}
    {notice && !error && <p className={styles.notice} role="status">{notice}</p>}
    {loading && <p className={styles.meta} role="status">Đang tải thẻ…</p>}

    {!loading && activeMode === "draft" && (
      <FlashcardBoard
        items={draftBoardItems}
        index={safeDraftIndex}
        onIndexChange={setBoardIndex}
        flipped={flipped}
        onFlip={setFlipped}
        deckLabel="Bảng duyệt thẻ nháp AI"
        busy={busy}
        editing={editing && currentDraft && editing.target === "draft" && editing.id === currentDraft.id
          ? { front: editing.front, back: editing.back }
          : null}
        onStartEdit={currentDraft ? () => setEditing({
          target: "draft", id: currentDraft.id, front: currentDraft.front, back: currentDraft.back,
        }) : undefined}
        onChangeEdit={next => setEditing(current => current && { ...current, ...next })}
        onSaveEdit={saveEdit}
        onCancelEdit={() => setEditing(null)}
        onToggleSelect={currentDraft ? () => setDrafts(current => current.map(item =>
          item.id === currentDraft.id ? { ...item, selected: !item.selected } : item)) : undefined}
      />
    )}

    {!loading && activeMode !== "draft" && (
      <FlashcardBoard
        items={savedBoardItems}
        index={safeSavedIndex}
        onIndexChange={setBoardIndex}
        flipped={flipped}
        onFlip={setFlipped}
        deckLabel="Bảng thẻ ghi nhớ"
        busy={busy}
        gradingBusy={gradingBusy}
        gradeOptions={savedGradeOptions}
        onGrade={currentSaved ? grade => void gradeSavedCard(currentSaved, grade, activeSaved.length, safeSavedIndex) : undefined}
        editing={editing && currentSaved && editing.target === "saved" && editing.id === currentSaved.id
          ? { front: editing.front, back: editing.back }
          : null}
        onStartEdit={currentSaved ? () => setEditing({
          target: "saved", id: currentSaved.id, front: currentSaved.front, back: currentSaved.back,
        }) : undefined}
        onChangeEdit={next => setEditing(current => current && { ...current, ...next })}
        onSaveEdit={() => void saveEdit()}
        onCancelEdit={() => setEditing(null)}
        onDelete={currentSaved ? () => void removeCard(currentSaved) : undefined}
        emptyTitle={activeMode === "due" ? "Không còn thẻ nào đến hạn hôm nay" : "Chưa có thẻ nào"}
        emptyDescription={activeMode === "due"
          ? "Bạn có thể chuyển sang mục Tất cả để lật xem toàn bộ thẻ hoặc tạo thêm thẻ mới bằng AI."
          : "Bấm Tạo thẻ bằng AI hoặc Thêm thẻ thủ công để tạo bộ thẻ lật học đầu tiên."}
        emptyAction={activeMode === "due" && cards.length > 0
          ? <button type="button" onClick={() => switchView("all")}>Xem tất cả {cards.length} thẻ</button>
          : <button type="button" className={styles.primary} onClick={() => setGeneratorOpen(true)}>Tạo thẻ bằng AI</button>}
      />
    )}

    {!loading && activeMode !== "draft" && activeSaved.length > 1 && <details className={styles.quickList}>
      <summary>Danh sách thẻ ({activeSaved.length}) · bấm để mở nhanh trên board</summary>
      <ul>
        {activeSaved.map((card, idx) => <li key={card.id}>
          <button
            type="button"
            className={styles.quickItem}
            aria-current={idx === safeSavedIndex ? "true" : undefined}
            onClick={() => { setBoardIndex(idx); setFlipped(false); setEditing(null); }}
          >
            <span className={styles.quickNum}>Thẻ {idx + 1}</span>
            <span className={styles.quickFront}><Markdown content={card.front} chatMath /></span>
            <span className={styles.badge} data-stage={card.box === 0 ? "new" : card.box >= 3 ? "learned" : "learning"}>
              {cardStage(card.box)}
            </span>
          </button>
        </li>)}
      </ul>
    </details>}
  </section>;
}
