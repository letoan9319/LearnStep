import { describe, expect, it } from "vitest";
import {
  classRoleLabels,
  createSectionSchema,
  groupSectionDocumentsByWeek,
  joinSectionSchema,
  normalizeTagInput,
  subjectLabel,
  type SectionDocument,
} from "./course-sections";

function makeDoc(overrides: Partial<SectionDocument>): SectionDocument {
  return {
    id: "link-1",
    section_id: "sec-1",
    section_code: "MI1111",
    section_title: "Giải tích 1",
    section_semester: "2026.1",
    lecturer_id: "lec-1",
    lecturer_username: "gv_toan",
    document_id: "doc-1",
    name: "Bài giảng",
    subject: "calculus",
    file_type: "pdf",
    size_bytes: 2048,
    status: "ready",
    page_count: 10,
    error: null,
    week_number: null,
    tags: [],
    note: "",
    pinned: false,
    sort_order: 0,
    uploaded_by: "lec-1",
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    can_edit: false,
    ...overrides,
  };
}

describe("course sections helpers", () => {
  it("normalizes, deduplicates, and caps material tags at 8 entries", () => {
    expect(
      normalizeTagInput(" Slide, slide , Giáo trình , , Bài tập , Ôn thi , Tag5, Tag6, Tag7, Tag8, Tag9, Tag10 "),
    ).toEqual(["Slide", "Giáo trình", "Bài tập", "Ôn thi", "Tag5", "Tag6", "Tag7", "Tag8"]);
    expect(normalizeTagInput("  ")).toEqual([]);
  });

  it("groups materials by week with general first and pinned items at the top of each week", () => {
    const groups = groupSectionDocumentsByWeek([
      makeDoc({ id: "w2", name: "Slide tuần 2", week_number: 2, created_at: "2026-12-02T00:00:00Z" }),
      makeDoc({ id: "w1-a", name: "Bài tập tuần 1", week_number: 1, created_at: "2026-12-05T00:00:00Z" }),
      makeDoc({ id: "w1-pin", name: "Slide tuần 1", week_number: 1, pinned: true, created_at: "2026-12-01T00:00:00Z" }),
      makeDoc({ id: "gen", name: "Đề cương môn học", week_number: null, created_at: "2026-11-30T00:00:00Z" }),
    ]);

    expect(groups.map((g) => g.label)).toEqual(["Tài liệu chung / Đề cương", "Tuần 1", "Tuần 2"]);
    expect(groups[1].items.map((item) => item.id)).toEqual(["w1-pin", "w1-a"]);
  });

  it("validates section creation and join schemas and resolves labels including general", () => {
    const sampleRequestId = "00000000-0000-4000-8000-000000000001";
    const validCreate = createSectionSchema.safeParse({
      code: "IT3011",
      title: "Cấu trúc dữ liệu và giải thuật",
      subject: "general",
      semester: "2026.1",
      description: "Lớp sáng thứ 3",
      key: sampleRequestId,
    });
    expect(validCreate.success).toBe(true);
    expect(joinSectionSchema.safeParse({ joinCode: "AB12CD34" }).success).toBe(true);
    expect(joinSectionSchema.safeParse({ joinCode: "123" }).success).toBe(false);
    expect(subjectLabel("general")).toBe("Môn học khác");
    expect(classRoleLabels.class_monitor).toBe("Lớp trưởng");
    expect(classRoleLabels.vice_monitor).toBe("Lớp phó");
  });
});
