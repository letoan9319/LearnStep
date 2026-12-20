import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GroupSharedResourcesModal } from "./group-shared-resources-modal";
import { SectionAssignmentsModal } from "./section-assignments-modal";
import { SectionInsightsModal } from "./section-insights-modal";

describe("Wave 3 modals", () => {
  it("renders section assignments modal with deadline status and staff controls", () => {
    const html = renderToStaticMarkup(
      <SectionAssignmentsModal
        open
        onClose={() => {}}
        section={{ id: "s-1", code: "MI1111", title: "Giải tích 1", can_manage: true }}
        canCreate
        initialAssignments={[
          {
            id: "a-1",
            section_id: "s-1",
            created_by: "u-1",
            title: "Bài tập tuần 3",
            description: "Ôn quy tắc đạo hàm",
            week_number: 3,
            due_at: "2027-01-10T10:00:00Z",
            assignment_type: "text",
            quiz_items: [],
            max_score: 10,
            created_at: "2026-12-21T00:00:00Z",
            updated_at: "2026-12-21T00:00:00Z",
            can_manage: true,
            can_delete: true,
            submission_count: 5,
            enrolled_count: 20,
            my_submission: null,
          },
        ]}
      />,
    );

    expect(html).toContain("Bài tập · MI1111");
    expect(html).toContain("Giao bài mới");
    expect(html).toContain("Bài tập tuần 3");
    expect(html).toContain("Xem bài nộp (5/20)");
  });

  it("renders anonymized lecturer class insights modal", () => {
    const html = renderToStaticMarkup(
      <SectionInsightsModal
        open
        onClose={() => {}}
        section={{ id: "s-1", code: "MI1111", title: "Giải tích 1" }}
        initialData={{
          section_id: "s-1",
          enrolled_students: 30,
          active_students_7d: 21,
          total_assignments: 2,
          avg_completion_rate: 76.5,
          avg_score: 8.1,
          assignments: [
            {
              id: "a-1",
              title: "Quiz tuần 2",
              week_number: 2,
              due_at: null,
              assignment_type: "quiz",
              max_score: 10,
              submitted_count: 24,
              late_count: 2,
              completion_rate: 80,
              avg_score: 8.3,
            },
          ],
          top_missed_questions: [
            {
              assignment_id: "a-1",
              assignment_title: "Quiz tuần 2",
              question: "Điều kiện áp dụng định lý Rolle?",
              wrong_count: 11,
              total_attempts: 24,
              miss_rate: 45.8,
            },
          ],
        }}
      />,
    );

    expect(html).toContain("Thống kê lớp ẩn danh");
    expect(html).toContain("không hiển thị tên hay bài làm cá nhân");
    expect(html).toContain("76.5%");
    expect(html).toContain("Điều kiện áp dụng định lý Rolle?");
  });

  it("renders group shared resources modal with 1-click clone action", () => {
    const html = renderToStaticMarkup(
      <GroupSharedResourcesModal
        open
        onClose={() => {}}
        groupId="g-1"
        groupName="Nhóm Giải tích"
        groupSubject="calculus"
        initialResources={[
          {
            id: "r-1",
            group_id: "g-1",
            sender_id: "u-1",
            sender_username: "minh_anh",
            kind: "flashcards",
            title: "Bộ thẻ đạo hàm",
            subject: "calculus",
            topic: "Đạo hàm",
            payload: { cards: [{ front: "Q", back: "A" }] },
            clone_count: 4,
            card_count: 1,
            note_count: 0,
            can_delete: true,
            created_at: "2026-12-21T00:00:00Z",
          },
        ]}
      />,
    );

    expect(html).toContain("Kho chia sẻ · Nhóm Giải tích");
    expect(html).toContain("Bộ thẻ đạo hàm");
    expect(html).toContain("Sao chép vào kế hoạch của tôi");
    expect(html).toContain("4 lượt sao chép");
  });
});
