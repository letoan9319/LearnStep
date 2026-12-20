import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { CourseSection, SectionDocument } from "@/core/course-sections";
import { CourseSectionMaterials } from "./course-section-materials";

const section: CourseSection = {
  id: "sec-1",
  code: "MI1111",
  title: "Giải tích 1",
  subject: "calculus",
  semester: "2026.1",
  description: "Học phần cơ sở",
  lecturer_id: "lec-1",
  lecturer_username: "gv_minh",
  group_id: "grp-1",
  join_code: "AB12CD34",
  join_code_enabled: true,
  only_staff_can_post: false,
  member_count: 35,
  document_count: 2,
  my_class_role: "lecturer",
  can_manage: true,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
};

const docs: SectionDocument[] = [
  {
    id: "link-1",
    section_id: "sec-1",
    section_code: "MI1111",
    section_title: "Giải tích 1",
    section_semester: "2026.1",
    lecturer_id: "lec-1",
    lecturer_username: "gv_minh",
    document_id: "doc-1",
    name: "Đề cương học phần MI1111",
    subject: "calculus",
    file_type: "pdf",
    size_bytes: 512000,
    status: "queued",
    page_count: null,
    error: null,
    week_number: null,
    tags: ["Đề cương"],
    note: "Đọc trước buổi 1",
    pinned: true,
    sort_order: 0,
    uploaded_by: "lec-1",
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    can_edit: true,
  },
  {
    id: "link-2",
    section_id: "sec-1",
    section_code: "MI1111",
    section_title: "Giải tích 1",
    section_semester: "2026.1",
    lecturer_id: "lec-1",
    lecturer_username: "gv_minh",
    document_id: "doc-2",
    name: "Slide bài giảng giới hạn",
    subject: "calculus",
    file_type: "pdf",
    size_bytes: 1048576,
    status: "ready",
    page_count: 25,
    error: null,
    week_number: 1,
    tags: ["Slide", "Bài tập"],
    note: "",
    pinned: false,
    sort_order: 0,
    uploaded_by: "lec-1",
    created_at: "2026-12-02T00:00:00Z",
    updated_at: "2026-12-02T00:00:00Z",
    can_edit: true,
  },
];

describe("CourseSectionMaterials rendering", () => {
  it("renders weekly grouped materials, tags, lecturer upload and edit controls without emojis", () => {
    const html = renderToStaticMarkup(
      <CourseSectionMaterials
        sections={[section]}
        documents={docs}
        selected={["doc-2"]}
        loading={false}
        error=""
        online={false}
        onChoose={vi.fn()}
        onRefresh={async () => {}}
      />,
    );

    expect(html).toContain("Tải tài liệu học phần");
    expect(html).toContain("Tài liệu chung / Đề cương");
    expect(html).toContain("Tuần 1");
    expect(html).toContain("Đã ghim");
    expect(html).toContain("Đề cương học phần MI1111");
    expect(html).toContain("Slide bài giảng giới hạn");
    expect(html).toContain("Slide");
    expect(html).toContain("Bài tập");
    expect(html).toContain("gv_minh");
    expect(html).toContain("Chỉnh sửa");
    expect(html).toContain("Gỡ khỏi lớp");
    expect(html).toContain("Xóa vĩnh viễn");
    // Queued PDF is still immediately openable in course sections.
    expect(html).toContain('href="/api/documents/doc-1/file"');
    expect(html).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it("hides lecturer mutation controls for students", () => {
    const studentSection = { ...section, my_class_role: "student" as const, can_manage: false, join_code: null };
    const studentDocs = docs.map((doc) => ({ ...doc, can_edit: false }));
    const html = renderToStaticMarkup(
      <CourseSectionMaterials
        sections={[studentSection]}
        documents={studentDocs}
        selected={[]}
        loading={false}
        error=""
        online
        onChoose={vi.fn()}
        onRefresh={async () => {}}
      />,
    );

    expect(html).not.toContain("Tải tài liệu học phần");
    expect(html).not.toContain("Chỉnh sửa");
    expect(html).not.toContain("Gỡ khỏi lớp");
    expect(html).not.toContain("Xóa vĩnh viễn");
    expect(html).toContain('href="/api/documents/doc-1/file"');
    expect(html).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});
