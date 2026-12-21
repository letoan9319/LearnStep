"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { findMissingPrerequisites } from "@/core/course";
import {
  buildChapterMastery,
  masteryLabels,
  mistakeAnalysisPrompt,
  mistakeTutorPrompt,
  parseMistakePatterns,
  type LearningInsights,
  type MistakeEntry,
  type MistakePattern,
} from "@/core/learning-insights";
import { confidenceLabels } from "@/core/self-study-ai";
import { subjects, type Subject } from "@/core/validation";
import { Markdown } from "./markdown";
import { StudyModal } from "./study-modal";
import { GenerationCancelled, generateWithTutor, stopGeneration } from "./tutor-generation";
import styles from "./learning-insights-panel.module.css";

const subjectIds = Object.keys(subjects) as Subject[];
const letter = (index: number) => String.fromCharCode(65 + index);
const formatTime = new Intl.DateTimeFormat("vi-VN", {
  day: "2-digit",
  month: "2-digit",
  timeZone: "Asia/Ho_Chi_Minh",
});

export function LearningInsightsPanel({
  onOpenPlans,
  onAskMistake,
  onDataLoaded,
}: {
  onOpenPlans: () => void;
  onAskMistake?: (prompt: string, subject: Subject) => void;
  onDataLoaded?: (data: LearningInsights) => void;
}) {
  const [data, setData] = useState<LearningInsights | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [activeSubject, setActiveSubject] = useState<Subject>("calculus");
  const [modalOpen, setModalOpen] = useState(false);
  const [filterSubject, setFilterSubject] = useState<Subject | "all">("all");
  const [filterSource, setFilterSource] = useState<"all" | "practice" | "course" | "cards" | "high_conf">("all");
  const [patterns, setPatterns] = useState<MistakePattern[]>([]);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState("");
  const [aiJobId, setAiJobId] = useState<string | null>(null);
  const aiCancelled = useRef(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetch("/api/insights", { signal: AbortSignal.timeout(15000) })
      .then(async response => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || "Chưa tải được dữ liệu phân tích học tập.");
        if (active) {
          const loaded = payload as LearningInsights;
          setData(loaded);
          setError("");
          onDataLoaded?.(loaded);
        }
      })
      .catch(reason => {
        if (active) setError(reason instanceof Error ? reason.message : "Chưa tải được dữ liệu.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      aiCancelled.current = true;
    };
  }, []);

  const allMistakes = useMemo<MistakeEntry[]>(() => {
    if (!data) return [];
    return [...(data.practice_mistakes ?? []), ...(data.course_mistakes ?? [])].sort(
      (a, b) =>
        (a.confidence === "high" ? 0 : 1) - (b.confidence === "high" ? 0 : 1)
        || Date.parse(b.created_at) - Date.parse(a.created_at),
    );
  }, [data]);

  const mastery = useMemo(() => {
    if (!data) return [];
    return buildChapterMastery(
      activeSubject,
      data.progress ?? [],
      allMistakes,
      data.weak_cards ?? [],
    );
  }, [activeSubject, allMistakes, data]);

  const filteredMistakes = useMemo(() => {
    if (filterSource === "cards") return [];
    return allMistakes.filter(item => {
      if (filterSubject !== "all" && item.subject !== filterSubject) return false;
      if (filterSource === "high_conf") return item.confidence === "high";
      if (filterSource !== "all" && item.source !== filterSource) return false;
      return true;
    });
  }, [allMistakes, filterSource, filterSubject]);

  const filteredWeakCards = useMemo(() => {
    if (!data) return [];
    if (filterSource === "high_conf") {
      return (data.weak_cards ?? []).filter(
        card => (filterSubject === "all" || card.subject === filterSubject) && (card.high_confidence_lapses ?? 0) > 0,
      );
    }
    if (filterSource !== "all" && filterSource !== "cards") return [];
    return (data.weak_cards ?? []).filter(card => filterSubject === "all" || card.subject === filterSubject);
  }, [data, filterSource, filterSubject]);

  async function runMistakeAnalysis() {
    if (aiBusy || filteredMistakes.length === 0) return;
    aiCancelled.current = false;
    setAiBusy(true);
    setAiError("");
    setPatterns([]);
    setAiJobId(null);
    try {
      const targetSubject = filterSubject === "all" ? "" : filterSubject;
      const answer = await generateWithTutor({
        question: mistakeAnalysisPrompt(filteredMistakes, targetSubject),
        subject: targetSubject || undefined,
        structured: true,
        onJob: id => setAiJobId(id),
        isCancelled: () => aiCancelled.current,
      });
      const parsed = parseMistakePatterns(answer.content);
      if (!parsed.length) throw new Error("AI chưa gom được mẫu lỗi đúng định dạng. Hãy thử lại.");
      setPatterns(parsed);
    } catch (reason) {
      if (!(reason instanceof GenerationCancelled) && !aiCancelled.current) {
        setAiError(reason instanceof Error ? reason.message : "Không thể phân tích lỗi sai.");
      }
    } finally {
      setAiBusy(false);
      setAiJobId(null);
    }
  }

  async function stopAnalysis() {
    const job = aiJobId;
    aiCancelled.current = true;
    setAiBusy(false);
    setAiJobId(null);
    await stopGeneration(job);
  }

  const forecastMax = Math.max(1, ...(data?.card_forecast_7d ?? []).map(day => day.due));
  const totalWeakItems = allMistakes.length + (data?.weak_cards.length ?? 0);

  return (
    <section className={styles.wrap} aria-label="Bản đồ độ thuần thục và Sổ lỗi sai">
      <div className={styles.header}>
        <div>
          <h2>Bản đồ độ thuần thục &amp; Sổ lỗi sai</h2>
          <p className={styles.meta}>
            Theo dõi mức độ nắm vững từng chương và gom tự động các câu hay nhầm từ luyện tập, thi 20 câu và thẻ ghi nhớ.
          </p>
        </div>
        <button
          type="button"
          className={styles.primary}
          disabled={loading}
          onClick={() => setModalOpen(true)}
        >
          Mở Sổ lỗi sai ({totalWeakItems})
        </button>
      </div>

      {loading && <p className={styles.meta} role="status">Đang tổng hợp tiến độ học tập…</p>}
      {error && <p className={styles.error} role="alert">{error}</p>}

      {data && (
        <>
          <div className={styles.subjectTabs} role="tablist" aria-label="Chọn môn xem độ thuần thục">
            {subjectIds.map(id => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={activeSubject === id}
                className={styles.subjectTab}
                onClick={() => setActiveSubject(id)}
              >
                {subjects[id]}
              </button>
            ))}
          </div>

          <div className={styles.heatmap}>
            {mastery.map(item => {
              const missingPrereqs =
                item.level === "weak"
                  ? findMissingPrerequisites(activeSubject, item.chapterId, data.progress ?? [])
                  : [];
              return (
                <button
                  key={item.chapterId}
                  type="button"
                  className={styles.tile}
                  data-level={item.level}
                  onClick={onOpenPlans}
                >
                  <span className={styles.tileHead}>
                    <strong>Chương {item.number}</strong>
                    <span className={styles.levelBadge} data-level={item.level}>
                      {masteryLabels[item.level]}
                    </span>
                  </span>
                  <span className={styles.tileTitle}>{item.title}</span>
                  <span className={styles.tileMeta}>
                    {item.passedLessons}/{item.totalLessons} bài
                    {item.avgBestScore !== null ? ` · TB ${item.avgBestScore}%` : ""}
                    {item.mistakeCount > 0 ? ` · ${item.mistakeCount} lỗi` : ""}
                  </span>
                  {missingPrereqs.length > 0 && (
                    <span className={styles.tileMeta}>
                      Nên ôn trước: {missingPrereqs.map(ch => `C${ch.number}`).join(", ")}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className={styles.bottomRow}>
            <div className={styles.forecastCard}>
              <div className={styles.forecastHead}>
                <strong>Dự báo ôn thẻ 7 ngày tới (FSRS)</strong>
                <span className={styles.meta}>
                  {data.card_totals.total} thẻ · Độ bền TB {data.card_totals.avg_stability} ngày
                  {data.calibration && data.calibration.total_rated > 0
                    ? ` · Tự tin chuẩn: ${
                        data.calibration.high_conf_total > 0
                          ? `${Math.round((100 * data.calibration.high_conf_right) / data.calibration.high_conf_total)}% (${data.calibration.high_conf_wrong} lỗi tự tin cao)`
                          : `${data.calibration.total_rated} câu đã đánh giá`
                      }`
                    : ""}
                </span>
              </div>
              <div className={styles.forecastGrid}>
                {data.card_forecast_7d.map((day, idx) => {
                  const label = idx === 0 ? "Nay" : day.date.slice(8) + "/" + day.date.slice(5, 7);
                  const height = day.due > 0 ? Math.max(18, Math.round((day.due / forecastMax) * 100)) : 6;
                  return (
                    <div key={day.date} className={styles.forecastCol} title={`${label}: ${day.due} thẻ`}>
                      <span className={styles.forecastCount}>{day.due}</span>
                      <span className={styles.forecastTrack}>
                        <span
                          className={styles.forecastFill}
                          data-empty={day.due === 0 || undefined}
                          style={{ height: `${height}%` }}
                        />
                      </span>
                      <span className={styles.forecastLabel}>{label}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </>
      )}

      <StudyModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title="Sổ lỗi sai tự động"
        subtitle="Tổng hợp câu làm sai từ luyện tập, thi 20 câu và các thẻ FSRS bị quên nhiều lần."
        size="xl"
        busy={aiBusy}
        footer={
          <>
            {aiBusy ? (
              <button type="button" onClick={() => void stopAnalysis()}>Dừng AI</button>
            ) : (
              <button
                type="button"
                className={styles.primary}
                disabled={filteredMistakes.length === 0}
                onClick={() => void runMistakeAnalysis()}
              >
                Phân tích mẫu nhầm lẫn bằng AI
              </button>
            )}
            <button type="button" disabled={aiBusy} onClick={() => setModalOpen(false)}>Đóng</button>
          </>
        }
      >
        <div className={styles.modalBody}>
          <div className={styles.filters}>
            <label>
              Môn học
              <select
                value={filterSubject}
                onChange={event => setFilterSubject(event.target.value as Subject | "all")}
              >
                <option value="all">Tất cả môn học</option>
                {subjectIds.map(id => (
                  <option key={id} value={id}>{subjects[id]}</option>
                ))}
              </select>
            </label>
            <label>
              Nguồn lỗi
              <select
                value={filterSource}
                onChange={event => setFilterSource(event.target.value as "all" | "practice" | "course" | "cards" | "high_conf")}
              >
                <option value="all">Tất cả nguồn</option>
                <option value="high_conf">Lỗi tự tin cao (ưu tiên)</option>
                <option value="practice">Luyện tập tự học</option>
                <option value="course">Thi 20 câu tiến trình</option>
                <option value="cards">Thẻ ghi nhớ hay quên</option>
              </select>
            </label>
          </div>

          {aiBusy && (
            <p className={styles.notice} role="status">AI đang gom nhóm các mẫu nhầm lẫn cốt lõi…</p>
          )}
          {aiError && <p className={styles.error} role="alert">{aiError}</p>}

          {patterns.length > 0 && (
            <div className={styles.patternsBox}>
              <strong>Mẫu nhầm lẫn AI phát hiện</strong>
              <ul className={styles.patternList}>
                {patterns.map((entry, idx) => (
                  <li key={idx}>
                    <div><strong>Nhầm lẫn:</strong> <Markdown content={entry.pattern} chatMath /></div>
                    <div><strong>Khắc phục:</strong> <Markdown content={entry.fix} chatMath /></div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {filteredMistakes.length > 0 && (
            <ul className={styles.mistakeList}>
              {filteredMistakes.map(entry => (
                <li key={entry.id} className={styles.mistakeItem}>
                  <div className={styles.mistakeHead}>
                    <span className={styles.sourceBadge}>
                      {entry.source === "course" ? "Thi 20 câu" : "Luyện tập"} · {subjects[entry.subject] ?? entry.subject}
                      {entry.confidence === "high"
                        ? " · Lỗi tự tin cao"
                        : entry.confidence
                          ? ` · ${confidenceLabels[entry.confidence]}`
                          : ""}
                    </span>
                    <span className={styles.meta}>{formatTime.format(new Date(entry.created_at))}</span>
                  </div>
                  <div className={styles.mistakeBody}>
                    <Markdown content={entry.question} chatMath />
                  </div>
                  <p className={styles.meta}>
                    {entry.answer === null ? "Chưa chọn" : `Bạn chọn: ${letter(entry.answer)} (${entry.options[entry.answer] ?? ""})`}
                    {" · "}
                    Đáp án đúng: {letter(entry.correct)} ({entry.options[entry.correct] ?? ""})
                  </p>
                  {entry.explanation && (
                    <div className={styles.explanation}>
                      <Markdown content={entry.explanation} chatMath />
                    </div>
                  )}
                  {onAskMistake && (
                    <div>
                      <button
                        type="button"
                        onClick={() => {
                          setModalOpen(false);
                          onAskMistake(mistakeTutorPrompt(entry), entry.subject);
                        }}
                      >
                        Hỏi trợ giảng sửa lỗi này
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}

          {filteredWeakCards.length > 0 && (
            <div className={styles.weakCardsSection}>
              <strong>Thẻ ghi nhớ cần củng cố ({filteredWeakCards.length})</strong>
              <ul className={styles.mistakeList}>
                {filteredWeakCards.map(card => (
                  <li key={card.id} className={styles.mistakeItem}>
                    <div className={styles.mistakeHead}>
                      <span className={styles.sourceBadge}>
                        Thẻ FSRS · {subjects[card.subject] ?? card.subject} · Quên {card.lapses} lần
                        {(card.high_confidence_lapses ?? 0) > 0 ? ` · ${card.high_confidence_lapses} lần tự tin cao` : ""}
                      </span>
                      <span className={styles.meta}>
                        Độ khó {card.difficulty}/10 · Độ bền ~{card.stability} ngày
                      </span>
                    </div>
                    <div className={styles.mistakeBody}><Markdown content={card.front} chatMath /></div>
                    <div className={styles.explanation}><Markdown content={card.back} chatMath /></div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {filteredMistakes.length === 0 && filteredWeakCards.length === 0 && (
            <p className={styles.meta}>Chưa ghi nhận lỗi sai nào theo bộ lọc hiện tại.</p>
          )}
        </div>
      </StudyModal>
    </section>
  );
}
