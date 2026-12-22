"use client";

import { useCallback, useEffect, useState } from "react";
import { formatDateTimeVi, type GroupSharedResource } from "@/core/class-features";
import { subjectLabel, type SectionSubject } from "@/core/course-sections";
import type { LearningPlan } from "@/core/learning-plan";
import { Markdown } from "./markdown";
import { StudyModal } from "./study-modal";
import styles from "./group-shared-resources-modal.module.css";

export function GroupSharedResourcesModal({
  open,
  onClose,
  groupId,
  groupName,
  groupSubject,
  initialResources,
}: {
  open: boolean;
  onClose: () => void;
  groupId: string;
  groupName: string;
  groupSubject: SectionSubject;
  initialResources?: GroupSharedResource[];
}) {
  const [resources, setResources] = useState<GroupSharedResource[]>(() => initialResources ?? []);
  const [loading, setLoading] = useState(() => initialResources === undefined);
  const [mode, setMode] = useState<"list" | "share">("list");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Share form state
  const [plans, setPlans] = useState<LearningPlan[]>([]);
  const [loadingPlans, setLoadingPlans] = useState(false);
  const [selectedPlanId, setSelectedPlanId] = useState("");
  const [shareKind, setShareKind] = useState<"flashcards" | "summary">("flashcards");
  const [shareTitle, setShareTitle] = useState("");
  const [sharing, setSharing] = useState(false);

  const loadResources = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`/api/groups/${encodeURIComponent(groupId)}/resources`, {
        cache: "no-store",
        signal: AbortSignal.timeout(12000),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error || "Không tải được kho chia sẻ.");
      setResources(Array.isArray(data) ? data : []);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Không tải được kho chia sẻ.");
    } finally {
      setLoading(false);
    }
  }, [groupId]);

  useEffect(() => {
    if (open && initialResources === undefined) void loadResources();
    if (open) {
      setMode("list");
      setError("");
      setNotice("");
    }
  }, [initialResources, loadResources, open]);

  async function openShareMode() {
    setMode("share");
    setError("");
    setNotice("");
    setLoadingPlans(true);
    try {
      const response = await fetch("/api/learning-plans", { cache: "no-store" });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error || "Không tải được danh sách kế hoạch của bạn.");
      const allPlans = Array.isArray(data) ? (data as LearningPlan[]) : [];
      setPlans(allPlans);
      if (allPlans.length > 0) {
        const current = allPlans.find((item) => item.id === selectedPlanId) ?? allPlans[0];
        setSelectedPlanId(current.id);
        setShareTitle(current.content.topic.slice(0, 140));
      } else {
        setSelectedPlanId("");
        setShareTitle("");
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Không tải được danh sách kế hoạch.");
    } finally {
      setLoadingPlans(false);
    }
  }

  async function handleShare(event: React.FormEvent) {
    event.preventDefault();
    const plan = plans.find((item) => item.id === selectedPlanId);
    if (!plan || sharing) return;
    setSharing(true);
    setError("");
    setNotice("");
    try {
      let payload: Record<string, unknown>;
      if (shareKind === "flashcards") {
        const cardsRes = await fetch(`/api/cards?plan=${encodeURIComponent(plan.id)}`, { cache: "no-store" });
        const cardsData = await cardsRes.json().catch(() => null);
        if (!cardsRes.ok) {
          throw new Error(cardsData?.error || "Không tải được danh sách thẻ ghi nhớ của kế hoạch.");
        }
        const fetchedCards = Array.isArray(cardsData) ? cardsData : [];
        const sourceCards = fetchedCards.length > 0 ? fetchedCards : (plan.content.cards ?? []);
        const validCards = sourceCards
          .filter((card): card is { front: string; back: string } => Boolean(card?.front?.trim() && card?.back?.trim()))
          .slice(0, 50)
          .map((card) => ({ front: card.front.trim().slice(0, 500), back: card.back.trim().slice(0, 1000) }));
        if (validCards.length === 0) {
          throw new Error("Kế hoạch này chưa có thẻ ghi nhớ nào để chia sẻ.");
        }
        payload = { cards: validCards };
      } else {
        const summary = plan.content.summary.trim().slice(0, 2000);
        const notes = plan.content.notes
          .filter((n) => n.text.trim())
          .slice(0, 24)
          .map((n) => ({ text: n.text.trim().slice(0, 1200) }));
        if (!summary && notes.length === 0) {
          throw new Error("Kế hoạch này chưa có tóm tắt hoặc ghi chú để chia sẻ.");
        }
        payload = { summary, notes };
      }

      const response = await fetch(`/api/groups/${encodeURIComponent(groupId)}/resources`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: shareKind,
          title: shareTitle.trim() || plan.content.topic,
          subject: plan.content.subject || groupSubject,
          topic: plan.content.topic.slice(0, 160),
          payload,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Không chia sẻ được tài nguyên.");
      setResources((current) => [data as GroupSharedResource, ...current]);
      setNotice("Đã chia sẻ vào nhóm học.");
      setMode("list");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Không chia sẻ được tài nguyên.");
    } finally {
      setSharing(false);
    }
  }

  async function handleClone(resource: GroupSharedResource) {
    if (busyId) return;
    setBusyId(resource.id);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/groups/resources/${encodeURIComponent(resource.id)}/clone`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Không sao chép được tài nguyên.");
      setResources((current) => current.map((item) => item.id === resource.id ? { ...item, clone_count: data.clone_count ?? item.clone_count + 1 } : item));
      const extra = data.cards_added > 0 ? ` (kèm ${data.cards_added} thẻ ghi nhớ FSRS)` : "";
      setNotice(`Đã sao chép "${resource.title}" vào mục Kế hoạch học tập của bạn${extra}.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Không sao chép được tài nguyên.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(resourceId: string) {
    if (busyId) return;
    setBusyId(resourceId);
    setError("");
    try {
      const response = await fetch(`/api/groups/resources/${encodeURIComponent(resourceId)}`, {
        method: "DELETE",
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Không xóa được tài nguyên.");
      setResources((current) => current.filter((item) => item.id !== resourceId));
      setNotice("Đã gỡ tài nguyên chia sẻ.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Không xóa được tài nguyên.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <StudyModal
      open={open}
      onClose={onClose}
      title={`Kho chia sẻ · ${groupName}`}
      subtitle="Chia sẻ bộ thẻ ghi nhớ hoặc tóm tắt để thành viên sao chép về kế hoạch cá nhân chỉ với 1 chạm."
      size="lg"
    >
      <div className={styles.container}>
        <div className={styles.topBar}>
          <div className={styles.actions}>
            {mode !== "list" && (
              <button type="button" className={styles.btn} onClick={() => setMode("list")}>
                Quay lại kho
              </button>
            )}
          </div>
          {mode === "list" && (
            <button type="button" className={styles.primary} onClick={() => void openShareMode()}>
              Chia sẻ từ kế hoạch của tôi
            </button>
          )}
        </div>

        {notice && <p className={styles.notice} role="status">{notice}</p>}
        {error && <p className={styles.error} role="alert">{error}</p>}

        {mode === "list" && (
          loading ? (
            <p className={styles.meta}>Đang tải tài nguyên chia sẻ…</p>
          ) : resources.length === 0 ? (
            <p className={styles.meta}>Chưa có bộ thẻ hay tóm tắt nào được chia sẻ trong nhóm này.</p>
          ) : (
            <ul className={styles.list}>
              {resources.map((item) => {
                const isExpanded = expandedId === item.id;
                return (
                  <li key={item.id} className={styles.card}>
                    <div className={styles.cardHeader}>
                      <div className={styles.cardTitle}>
                        <strong>{item.title}</strong>
                        <span className={styles.meta}>
                          {item.sender_username} · {subjectLabel(item.subject)}
                          {item.created_at ? ` · ${formatDateTimeVi(item.created_at)}` : ""}
                        </span>
                      </div>
                      <div className={styles.badges}>
                        <span className={styles.badge} data-kind={item.kind}>
                          {item.kind === "flashcards" ? `${item.card_count} thẻ` : `${item.note_count} ghi chú`}
                        </span>
                        <span className={styles.badge}>{item.clone_count} lượt sao chép</span>
                      </div>
                    </div>

                    {isExpanded && (
                      <div className={styles.preview}>
                        {item.kind === "flashcards" ? (
                          (item.payload.cards ?? []).slice(0, 6).map((card, idx) => (
                            <div key={idx} className={styles.miniCard}>
                              <strong><Markdown content={card.front} chatMath /></strong>
                              <div><Markdown content={card.back} chatMath /></div>
                            </div>
                          ))
                        ) : (
                          <>
                            {item.payload.summary && (
                              <div>
                                <strong>Tóm tắt:</strong>
                                <Markdown content={item.payload.summary} chatMath />
                              </div>
                            )}
                            {(item.payload.notes ?? []).slice(0, 6).map((note, idx) => (
                              <div key={idx} className={styles.miniCard}>
                                <Markdown content={note.text} chatMath />
                              </div>
                            ))}
                          </>
                        )}
                      </div>
                    )}

                    <div className={styles.actions}>
                      <button
                        type="button"
                        className={styles.primary}
                        disabled={busyId === item.id}
                        onClick={() => void handleClone(item)}
                      >
                        {busyId === item.id ? "Đang sao chép…" : "Sao chép vào kế hoạch của tôi"}
                      </button>
                      <button
                        type="button"
                        className={styles.btn}
                        onClick={() => setExpandedId(isExpanded ? null : item.id)}
                      >
                        {isExpanded ? "Thu gọn" : "Xem trước"}
                      </button>
                      {item.can_delete && (
                        <button
                          type="button"
                          className={styles.danger}
                          disabled={busyId === item.id}
                          onClick={() => void handleDelete(item.id)}
                        >
                          Gỡ
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )
        )}

        {mode === "share" && (
          loadingPlans ? (
            <p className={styles.meta}>Đang tải danh sách kế hoạch…</p>
          ) : plans.length === 0 ? (
            <p className={styles.meta}>Bạn chưa có kế hoạch học tập nào để chia sẻ.</p>
          ) : (
            <form className={styles.form} onSubmit={(event) => void handleShare(event)}>
              <label className={styles.field}>
                Chọn kế hoạch học tập
                <select
                  value={selectedPlanId}
                  onChange={(event) => {
                    const nextId = event.target.value;
                    setSelectedPlanId(nextId);
                    const matched = plans.find((p) => p.id === nextId);
                    if (matched) setShareTitle(matched.content.topic.slice(0, 140));
                  }}
                >
                  {plans.map((plan) => (
                    <option key={plan.id} value={plan.id}>
                      {plan.content.topic}{plan.mode === "guided" ? " (Lộ trình)" : ""}
                    </option>
                  ))}
                </select>
              </label>
              <label className={styles.field}>
                Loại tài nguyên chia sẻ
                <select value={shareKind} onChange={(event) => setShareKind(event.target.value as "flashcards" | "summary")}>
                  <option value="flashcards">Bộ thẻ ghi nhớ (tối đa 50 thẻ)</option>
                  <option value="summary">Tóm tắt &amp; ghi chú</option>
                </select>
              </label>
              <label className={styles.field}>
                Tiêu đề hiển thị trong nhóm
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={160}
                  value={shareTitle}
                  onChange={(event) => setShareTitle(event.target.value)}
                />
              </label>
              <div className={styles.actions}>
                <button type="submit" className={styles.primary} disabled={sharing || shareTitle.trim().length < 2}>
                  {sharing ? "Đang chia sẻ…" : "Chia sẻ vào nhóm"}
                </button>
              </div>
            </form>
          )
        )}
      </div>
    </StudyModal>
  );
}
