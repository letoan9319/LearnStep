import { describe, expect, it } from "vitest";
import {
  addDays, contentFromTemplate, emptyPlanContent, findChapterByTopic, hasUnsavedDocuments, isValidChapterTopic,
  learningPlanSchema, lessons, localDate, MAX_NOTE_LENGTH, MAX_PLAN_JSON_BYTES, MAX_PLAN_NOTES, MAX_SUMMARY_LENGTH,
  parseNoteSource, planProgress, planTemplates, reviewStatus, selfStudySteps,
  selfStudyTutorPrompt, sortByReview, sortSourcesForSubject, subjectChapterTopics,
} from "./learning-plan";

describe("learning plan helpers", () => {
  it("formats local dates and adds days across month boundaries", () => {
    expect(localDate(new Date(2026, 0, 5))).toBe("2026-01-05");
    expect(addDays("2026-11-28", 5)).toBe("2026-12-03");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });

  it("labels review dates relative to today", () => {
    const today = "2026-11-27";
    expect(reviewStatus("", today)).toEqual({ tone: "none", label: "Chưa đặt ngày ôn" });
    expect(reviewStatus("2026-11-20", today)).toEqual({ tone: "overdue", label: "Quá hạn ôn từ 20/11/2026" });
    expect(reviewStatus(today, today).tone).toBe("today");
    expect(reviewStatus("2026-12-01", today)).toEqual({ tone: "upcoming", label: "Ôn ngày 01/12/2026" });
  });

  it("puts overdue and due-today plans first while keeping the rest in order", () => {
    const today = "2026-11-27";
    const plan = (id: string, review: string) => ({ id, content: { review } });
    const sorted = sortByReview([plan("a", ""), plan("b", "2026-12-01"), plan("c", today), plan("d", "2026-11-01")], today);
    expect(sorted.map(item => item.id)).toEqual(["d", "c", "a", "b"]);
  });

  it("measures guided progress by passed lessons and self study by completed steps", () => {
    const lesson = lessons.calculus[0];
    const guided = { ...emptyPlanContent, attempts: [{ lesson: 0, answer: lesson.correct, date: new Date().toISOString() }] };
    expect(planProgress("guided", guided)).toEqual({ done: 1, total: 3, label: "1/3 bài" });
    const self = { ...emptyPlanContent, summary: "Tóm tắt", cards: [{ front: "a", back: "b" }] };
    expect(planProgress("self", self)).toEqual({ done: 2, total: 5, label: "2/5 bước tự học" });
    expect(planProgress("self", self, 0).done).toBe(1);
    expect(planProgress("self", emptyPlanContent, 12).done).toBe(1);
  });

  it("builds valid plan content from every template", () => {
    for (const template of planTemplates) {
      const content = contentFromTemplate(template, "guided", "2026-11-27");
      expect(content.review).toBe(addDays("2026-11-27", template.reviewInDays));
      expect(learningPlanSchema.safeParse({ id: "318b12a1-0c59-45a3-bd28-5304d98b92e9", mode: "guided", revision: null, content }).success).toBe(true);
      expect(contentFromTemplate(template, "self", "2026-11-27").baseline).toBe("");
    }
    expect(contentFromTemplate(null, "self", "2026-11-27")).toEqual(emptyPlanContent);
  });

  it("reports self-study checklist steps with target tabs", () => {
    const steps = selfStudySteps({
      ...emptyPlanContent,
      documents: ["318b12a1-0c59-45a3-bd28-5304d98b92e9"],
      summary: "Tóm tắt",
    }, 3);
    expect(steps.map(item => [item.id, item.done, item.tab])).toEqual([
      ["documents", true, "overview"],
      ["cards", true, "cards"],
      ["notes", false, "notes"],
      ["summary", true, "notes"],
      ["assessment", false, "overview"],
    ]);
  });

  it("detects unsaved document changes regardless of order", () => {
    const a = "318b12a1-0c59-45a3-bd28-5304d98b92e9";
    const b = "2b1e0a3c-5f64-48d8-a4a1-4b27a116f18e";
    expect(hasUnsavedDocuments([a, b], [b, a])).toBe(false);
    expect(hasUnsavedDocuments([a], [a, b])).toBe(true);
    expect(hasUnsavedDocuments([a], [b])).toBe(true);
  });

  it("sorts ready sources by selected first, then matching subject, then others", () => {
    const items = [
      { id: "p1", subject: "physics" },
      { id: "c1", subject: "calculus" },
      { id: "l1", subject: "linear-algebra" },
      { id: "p2", subject: "physics" },
    ];
    expect(sortSourcesForSubject(items, ["l1"], "physics").map(item => item.id)).toEqual(["l1", "p1", "p2", "c1"]);
  });

  it("parses direct document ids and study document links with optional chunk ids", () => {
    const docId = "318b12a1-0c59-45a3-bd28-5304d98b92e9";
    const chunkId = "2b1e0a3c-5f64-48d8-a4a1-4b27a116f18e";
    const allowed = new Set([docId]);
    expect(parseNoteSource("", allowed)).toEqual({ ok: true, source: null, chunk: null });
    expect(parseNoteSource(docId, allowed)).toEqual({ ok: true, source: docId, chunk: null });
    expect(parseNoteSource(`/study/documents/${docId}?chunk=${chunkId}`, allowed)).toEqual({ ok: true, source: docId, chunk: chunkId });
    expect(parseNoteSource(`https://example.com/study/documents/${docId}`, allowed)).toEqual({ ok: true, source: docId, chunk: null });
    expect(parseNoteSource(chunkId, allowed)).toEqual({ ok: false });
    expect(parseNoteSource(`/study/documents/${docId}?chunk=invalid`, allowed)).toEqual({ ok: false });
  });

  it("builds tutor prompts for selected documents and shared library fallback", () => {
    expect(selfStudyTutorPrompt("Đạo hàm", "Giải tích", true)).toContain("tài liệu đã chọn");
    expect(selfStudyTutorPrompt("Đạo hàm", "Giải tích", false)).toContain("giáo trình môn Giải tích");
  });

  it("restricts self-study plan topics to suggested chapters of the chosen subject", () => {
    const calcChapters = subjectChapterTopics("calculus");
    const laChapters = subjectChapterTopics("linear-algebra");
    expect(calcChapters).toHaveLength(8);
    expect(findChapterByTopic("calculus", calcChapters[2].topic)?.number).toBe(3);
    expect(isValidChapterTopic("calculus", calcChapters[0].topic)).toBe(true);
    expect(isValidChapterTopic("calculus", laChapters[0].topic)).toBe(false);
    expect(isValidChapterTopic("calculus", "Tự nhập linh tinh")).toBe(false);

    const id = "318b12a1-0c59-45a3-bd28-5304d98b92e9";
    const validSelf = learningPlanSchema.safeParse({
      id, mode: "self", revision: null,
      content: { ...emptyPlanContent, subject: "calculus", topic: calcChapters[0].topic, goal: "Nắm chắc giới hạn" },
    });
    expect(validSelf.success).toBe(true);

    const customTopicSelf = learningPlanSchema.safeParse({
      id, mode: "self", revision: null,
      content: { ...emptyPlanContent, subject: "calculus", topic: "Chủ đề tự nhập", goal: "Nắm chắc giới hạn" },
    });
    expect(customTopicSelf.success).toBe(false);

    const wrongSubjectSelf = learningPlanSchema.safeParse({
      id, mode: "self", revision: null,
      content: { ...emptyPlanContent, subject: "physics", topic: calcChapters[0].topic, goal: "Học vật lý" },
    });
    expect(wrongSubjectSelf.success).toBe(false);
  });

  it("enforces expanded notes and summary limits", () => {
    expect(MAX_PLAN_NOTES).toBe(24);
    expect(MAX_NOTE_LENGTH).toBe(1200);
    expect(MAX_SUMMARY_LENGTH).toBe(2000);
    expect(MAX_PLAN_JSON_BYTES).toBe(96_000);

    const id = "318b12a1-0c59-45a3-bd28-5304d98b92e9";
    const maxNotes = Array.from({ length: MAX_PLAN_NOTES }, () => ({
      text: "a".repeat(MAX_NOTE_LENGTH),
      source: null,
      chunk: null,
    }));
    const validMax = learningPlanSchema.safeParse({
      id,
      mode: "guided",
      revision: null,
      content: {
        ...emptyPlanContent,
        topic: "Ôn tập",
        goal: "Hoàn thành",
        notes: maxNotes,
        summary: "s".repeat(MAX_SUMMARY_LENGTH),
      },
    });
    expect(validMax.success).toBe(true);

    expect(learningPlanSchema.safeParse({
      id,
      mode: "guided",
      revision: null,
      content: {
        ...emptyPlanContent,
        topic: "Ôn tập",
        goal: "Hoàn thành",
        notes: [...maxNotes, { text: "thừa", source: null, chunk: null }],
      },
    }).success).toBe(false);

    expect(learningPlanSchema.safeParse({
      id,
      mode: "guided",
      revision: null,
      content: {
        ...emptyPlanContent,
        topic: "Ôn tập",
        goal: "Hoàn thành",
        notes: [{ text: "a".repeat(MAX_NOTE_LENGTH + 1), source: null, chunk: null }],
      },
    }).success).toBe(false);

    expect(learningPlanSchema.safeParse({
      id,
      mode: "guided",
      revision: null,
      content: {
        ...emptyPlanContent,
        topic: "Ôn tập",
        goal: "Hoàn thành",
        summary: "s".repeat(MAX_SUMMARY_LENGTH + 1),
      },
    }).success).toBe(false);
  });
});
