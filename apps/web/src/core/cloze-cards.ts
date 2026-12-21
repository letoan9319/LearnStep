import { z } from "zod";

export const CARD_OCCLUSION_URL_RE =
  /^\/api\/documents\/[0-9a-fA-F-]{36}\/(?:figures\/[0-9a-fA-F-]{36}|file)$/;

export const cardOcclusionMaskSchema = z.object({
  id: z.string().trim().min(1).max(40),
  x: z.number().min(0).max(95),
  y: z.number().min(0).max(95),
  w: z.number().min(3).max(100),
  h: z.number().min(3).max(100),
  label: z.string().trim().max(80).optional(),
}).strict();

export const cardOcclusionSchema = z.object({
  imageUrl: z.string().trim().regex(CARD_OCCLUSION_URL_RE, "Đường dẫn hình không hợp lệ."),
  documentName: z.string().trim().max(180).optional(),
  page: z.number().int().min(1).max(10000).nullable().optional(),
  masks: z.array(cardOcclusionMaskSchema).min(1).max(12),
}).strict();

export type CardOcclusionMask = z.infer<typeof cardOcclusionMaskSchema>;
export type CardOcclusion = z.infer<typeof cardOcclusionSchema>;

export type DocumentFigureItem = {
  id: string;
  document_id: string;
  document_name: string;
  page: number;
  caption: string;
  url: string;
};

const CLOZE_RE = /\{\{([^{}\r\n]{1,240}?)\}\}/g;

export function hasClozeSyntax(text: string): boolean {
  CLOZE_RE.lastIndex = 0;
  return CLOZE_RE.test(text);
}

/** Replace each {{answer}} or {{answer::hint}} token with a blank placeholder for recall. */
export function renderClozeFront(text: string): string {
  return text.replace(CLOZE_RE, (_, inner: string) => {
    const [, hint] = inner.split("::");
    const cleanHint = hint?.trim();
    return cleanHint ? `[... ${cleanHint} ...]` : "[...]";
  });
}

/** Reveal cloze answers cleanly on the back face, keeping bold emphasis. */
export function renderClozeBack(text: string): string {
  return text.replace(CLOZE_RE, (_, inner: string) => {
    const [answer] = inner.split("::");
    const cleanAnswer = answer.trim();
    return cleanAnswer ? `**${cleanAnswer}**` : "";
  });
}

/** Convert {{term}} or {{term::hint}} into Anki cloze syntax {{c1::term::hint}}. */
export function toAnkiCloze(text: string): string {
  let index = 0;
  return text.replace(CLOZE_RE, (_, inner: string) => {
    index += 1;
    const parts = inner.split("::");
    const answer = parts[0]?.trim() ?? "";
    const hint = parts[1]?.trim();
    if (!answer) return "";
    return hint ? `{{c${index}::${answer}::${hint}}}` : `{{c${index}::${answer}}}`;
  });
}
