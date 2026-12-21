import { z } from "zod";
import { uuid } from "./validation";

export const ANNOTATION_KINDS = ["question", "note", "confused"] as const;
export type AnnotationKind = (typeof ANNOTATION_KINDS)[number];

export const annotationKindLabels: Record<AnnotationKind, string> = {
  question: "Câu hỏi",
  confused: "Chỗ khó hiểu",
  note: "Ghi chú",
};

export type DocumentAnnotation = {
  id: string;
  document_id: string;
  user_id: string;
  username: string;
  page_number: number;
  quote: string;
  content: string;
  kind: AnnotationKind;
  parent_id: string | null;
  resolved: boolean;
  created_at: string;
  can_resolve: boolean;
  can_delete: boolean;
};

export type DocumentPageAnnotationCount = {
  page_number: number;
  total: number;
  confused: number;
  unresolved: number;
};

export type DocumentAnnotationsResponse = {
  can_moderate: boolean;
  page_counts: DocumentPageAnnotationCount[];
  annotations: DocumentAnnotation[];
};

export const createAnnotationSchema = z.object({
  pageNumber: z.number().int().min(1).max(5000),
  content: z.string().trim().min(1).max(1500),
  quote: z.string().trim().max(300).optional(),
  kind: z.enum(ANNOTATION_KINDS).default("question"),
  parentId: uuid.nullable().optional(),
}).strict();

export const toggleAnnotationResolvedSchema = z.object({
  resolved: z.boolean(),
}).strict();

export function buildPageTutorPrompt(documentName: string, page: number, quote?: string): string {
  const cleanName = documentName.trim().slice(0, 120) || "tài liệu này";
  const cleanQuote = quote?.trim().replace(/\s+/g, " ").slice(0, 220);
  if (cleanQuote) {
    return `Trong tài liệu "${cleanName}" ở trang ${page}, mình đang vướng ở đoạn: "${cleanQuote}". Hãy giải thích trực quan ý chính và đặt 1 câu hỏi gợi mở để mình tự kiểm tra (chưa đưa đáp án cuối ngay).`;
  }
  return `Trong tài liệu "${cleanName}" ở trang ${page}, mình đang thấy khó hiểu. Hãy tóm tắt ý trọng tâm của trang này và gợi mở câu hỏi giúp mình tự kiểm tra.`;
}
