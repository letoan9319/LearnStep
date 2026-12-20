import { z } from "zod";
import { subjects, uuid } from "./validation";

export const sectionSubjects = {
  ...subjects,
  general: "Môn học khác",
} as const;

export const sectionSubjectSchema = z.enum([
  "calculus",
  "linear-algebra",
  "physics",
  "general",
]);
export type SectionSubject = keyof typeof sectionSubjects;

export function subjectLabel(value: string | null | undefined): string {
  if (!value) return sectionSubjects.general;
  return sectionSubjects[value as SectionSubject] ?? value;
}

export const classRoles = [
  "lecturer",
  "class_monitor",
  "vice_monitor",
  "secretary",
  "student",
] as const;
export type ClassRole = (typeof classRoles)[number];

export const assignableClassRoles = [
  "student",
  "secretary",
  "vice_monitor",
  "class_monitor",
] as const;
export type AssignableClassRole = (typeof assignableClassRoles)[number];

export const classRoleLabels: Record<ClassRole, string> = {
  lecturer: "Giảng viên",
  class_monitor: "Lớp trưởng",
  vice_monitor: "Lớp phó",
  secretary: "Thư ký",
  student: "Sinh viên",
};

export const MATERIAL_TAG_PRESETS = [
  "Slide",
  "Giáo trình",
  "Bài tập",
  "Đề cương",
  "Tài liệu tham khảo",
  "Lời giải",
  "Ôn thi",
] as const;

export const WEEK_OPTIONS = Array.from({ length: 16 }, (_, index) => index + 1);

export type CourseSection = {
  id: string;
  code: string;
  title: string;
  subject: SectionSubject;
  semester: string;
  description: string;
  lecturer_id: string;
  lecturer_username: string;
  group_id: string;
  join_code: string | null;
  join_code_enabled: boolean;
  only_staff_can_post: boolean;
  member_count: number;
  document_count: number;
  my_class_role: ClassRole | null;
  can_manage: boolean;
  created_at: string;
  updated_at: string;
};

export type SectionDocument = {
  id: string;
  section_id: string;
  section_code: string;
  section_title: string;
  section_semester: string;
  lecturer_id: string;
  lecturer_username: string;
  document_id: string;
  name: string;
  subject: SectionSubject;
  file_type: string;
  size_bytes: number;
  status: string;
  page_count: number | null;
  error: string | null;
  week_number: number | null;
  tags: string[];
  note: string;
  pinned: boolean;
  sort_order: number;
  uploaded_by: string;
  created_at: string;
  updated_at: string;
  can_edit: boolean;
};

export const createSectionSchema = z
  .object({
    code: z.string().trim().min(2).max(32),
    title: z.string().trim().min(3).max(120),
    subject: sectionSubjectSchema,
    semester: z.string().trim().max(40).default(""),
    description: z.string().trim().max(500).default(""),
    key: uuid,
  })
  .strict();

export const updateSectionSchema = z
  .object({
    code: z.string().trim().min(2).max(32),
    title: z.string().trim().min(3).max(120),
    subject: sectionSubjectSchema,
    semester: z.string().trim().max(40).default(""),
    description: z.string().trim().max(500).default(""),
    joinCodeEnabled: z.boolean(),
    onlyStaffCanPost: z.boolean(),
    regenerateCode: z.boolean().optional(),
  })
  .strict();

export const joinSectionSchema = z
  .object({
    joinCode: z.string().trim().min(6).max(16),
  })
  .strict();

export const addSectionMembersSchema = z
  .object({
    usernames: z.array(z.string().trim().min(1).max(64)).min(1).max(50),
    classRole: z.enum(assignableClassRoles).optional(),
  })
  .strict();

export const setSectionRoleSchema = z
  .object({
    classRole: z.enum(assignableClassRoles),
  })
  .strict();

export const sectionAnnouncementSchema = z
  .object({
    title: z.string().trim().min(2).max(100),
    content: z.string().trim().min(2).max(1800),
    key: uuid,
  })
  .strict();

const tagItemSchema = z.string().trim().min(1).max(32);

export const attachSectionDocSchema = z
  .object({
    documentId: uuid,
    weekNumber: z.number().int().min(1).max(20).nullable().optional(),
    tags: z.array(tagItemSchema).max(8).optional(),
    note: z.string().trim().max(2000).optional(),
    pinned: z.boolean().optional(),
  })
  .strict();

export const updateSectionDocSchema = z
  .object({
    name: z.string().trim().min(1).max(180),
    weekNumber: z.number().int().min(1).max(20).nullable().optional(),
    tags: z.array(tagItemSchema).max(8).optional(),
    note: z.string().trim().max(2000).optional(),
    pinned: z.boolean().optional(),
  })
  .strict();

export function normalizeTagInput(raw: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed || trimmed.length > 32) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
    if (result.length >= 8) break;
  }
  return result;
}

export type SectionWeekGroup = {
  weekNumber: number | null;
  label: string;
  items: SectionDocument[];
};

export function groupSectionDocumentsByWeek(docs: SectionDocument[]): SectionWeekGroup[] {
  const byWeek = new Map<number | null, SectionDocument[]>();
  for (const doc of docs) {
    const key = typeof doc.week_number === "number" ? doc.week_number : null;
    const bucket = byWeek.get(key);
    if (bucket) bucket.push(doc);
    else byWeek.set(key, [doc]);
  }

  const keys = Array.from(byWeek.keys()).sort((a, b) => {
    if (a === null) return -1;
    if (b === null) return 1;
    return a - b;
  });

  return keys.map((weekNumber) => {
    const items = (byWeek.get(weekNumber) ?? []).slice().sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
      const timeDiff = Date.parse(b.created_at) - Date.parse(a.created_at);
      if (Number.isFinite(timeDiff) && timeDiff !== 0) return timeDiff;
      return a.name.localeCompare(b.name, "vi-VN", { numeric: true });
    });
    return {
      weekNumber,
      label: weekNumber === null ? "Tài liệu chung / Đề cương" : `Tuần ${weekNumber}`,
      items,
    };
  });
}
