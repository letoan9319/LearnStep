import { sanitizeCardMath } from "./self-study-ai";
import { subjects, type Subject } from "./validation";

export type MindMapNode = {
  id: string;
  label: string;
  summary: string;
  children: MindMapNode[];
};

export type MindMapData = {
  root: string;
  summary: string;
  branches: MindMapNode[];
};

const MAX_BRANCHES = 8;
const MAX_CHILDREN = 6;

const scopeText = (topic: string) => topic.trim().replace(/\s+/g, " ").slice(0, 200);

export function mindMapPrompt(topic: string, subject: Subject | "", withDocs: boolean): string {
  const subjectClause = subject ? `, môn ${subjects[subject]}` : "";
  const sourceClause = withDocs
    ? "dựa trên tài liệu đã chọn"
    : subject
      ? "dựa trên giáo trình của môn"
      : "dựa trên kiến thức chuẩn liên quan";

  return [
    `Sơ đồ tư duy về "${scopeText(topic)}"${subjectClause}, ${sourceClause}.`,
    "Trình bày cây kiến thức mạch lạc gồm 4 đến 6 nhánh chính, mỗi nhánh gồm 2 đến 4 ý con ngắn gọn.",
    "Quy tắc KaTeX: bọc công thức bằng $...$ cân bằng, không bọc bằng dấu `, không dùng \\$.",
    "Chỉ viết đúng mẫu sau, không thêm lời dẫn:",
    "Gốc: <tiêu đề ngắn của chủ đề>",
    "Tóm tắt: <1-2 câu khái quát cốt lõi>",
    "Nhánh 1: <tên nhánh> | <mô tả ngắn 1 câu>",
    "  - Ý 1.1: <tên ý> | <mô tả hoặc công thức ngắn>",
    "  - Ý 1.2: <tên ý> | <mô tả hoặc công thức ngắn>",
    "Nhánh 2: <tên nhánh> | <mô tả ngắn 1 câu>",
    "  - Ý 2.1: <tên ý> | <mô tả hoặc công thức ngắn>",
  ].join("\n");
}

function splitLabelSummary(raw: string): { label: string; summary: string } {
  const clean = raw.replace(/^\*+|\*+$/g, "").trim();
  const sepIndex = clean.indexOf("|");
  if (sepIndex === -1) {
    const label = sanitizeCardMath(clean).slice(0, 120);
    return { label, summary: "" };
  }
  const label = sanitizeCardMath(clean.slice(0, sepIndex).replace(/^\*+|\*+$/g, "").trim()).slice(0, 120);
  const summary = sanitizeCardMath(clean.slice(sepIndex + 1).trim()).slice(0, 320);
  return { label, summary };
}

function cleanBranchHeader(text: string): string {
  return text
    .replace(/^\**\s*Nhánh\s+\d+\s*[:.)]\s*\**\s*/i, "")
    .replace(/^#{2,3}\s+/, "")
    .trim();
}

function cleanChildText(text: string): string {
  return text
    .replace(/^\s*[-*•]\s+/, "")
    .replace(/^\**\s*(?:Ý|Mục)\s+\d+(?:\.\d+)?\s*[:.)]\s*\**\s*/i, "")
    .replace(/^\d+\.\s+/, "")
    .trim();
}

export function parseMindMap(answer: string, fallbackTopic = ""): MindMapData | null {
  const normalized = answer.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return null;

  let root = "";
  let summary = "";
  const branches: MindMapNode[] = [];
  let current: MindMapNode | null = null;

  for (const rawLine of normalized.split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const rootMatch = trimmed.match(/^\**\s*Gốc\s*\**\s*:\s*(.+)$/i);
    if (rootMatch && !root) {
      root = sanitizeCardMath(rootMatch[1].replace(/^\*+|\*+$/g, "").trim()).slice(0, 140);
      continue;
    }

    const summaryMatch = trimmed.match(/^\**\s*Tóm\s+tắt\s*\**\s*:\s*(.+)$/i);
    if (summaryMatch && !summary && branches.length === 0) {
      summary = sanitizeCardMath(summaryMatch[1].trim()).slice(0, 420);
      continue;
    }

    const isBranch = /^\**\s*Nhánh\s+\d+\s*[:.)]/i.test(trimmed) || /^##\s+/.test(trimmed);
    if (isBranch) {
      if (branches.length >= MAX_BRANCHES) {
        current = null;
        continue;
      }
      const { label, summary: branchSummary } = splitLabelSummary(cleanBranchHeader(trimmed));
      if (!label) continue;
      current = {
        id: `b-${branches.length + 1}`,
        label,
        summary: branchSummary,
        children: [],
      };
      branches.push(current);
      continue;
    }

    const isChild = /^\s*[-*•]\s+/.test(rawLine)
      || /^\s*Ý\s+\d+(?:\.\d+)?\s*[:.)]/i.test(trimmed)
      || /^###\s+/.test(trimmed);
    if (isChild && current && current.children.length < MAX_CHILDREN) {
      const cleaned = cleanChildText(trimmed.replace(/^###\s+/, ""));
      const { label, summary: childSummary } = splitLabelSummary(cleaned);
      if (!label) continue;
      current.children.push({
        id: `${current.id}-c-${current.children.length + 1}`,
        label,
        summary: childSummary,
        children: [],
      });
    }
  }

  if (branches.length < 2) return null;

  return {
    root: root || sanitizeCardMath(fallbackTopic.trim()).slice(0, 140) || "Sơ đồ tư duy",
    summary,
    branches,
  };
}

export function mindMapNodeTutorPrompt(label: string, summary: string, rootTopic: string): string {
  const cleanLabel = label.trim().slice(0, 120);
  const cleanRoot = rootTopic.trim().slice(0, 120);
  const cleanSummary = summary.trim().slice(0, 240);
  const detail = cleanSummary ? ` (ý chính: "${cleanSummary}")` : "";
  return `Trong chủ đề "${cleanRoot}", hãy giải thích sâu hơn về nhánh "${cleanLabel}"${detail} theo cách gợi mở để mình hiểu bản chất và đặt 1 câu hỏi nhỏ tự kiểm tra.`;
}

export function readMindMapPayload(payload: Record<string, unknown> | null | undefined): MindMapData | null {
  if (!payload || typeof payload !== "object") return null;
  const raw = payload.mindmap && typeof payload.mindmap === "object"
    ? (payload.mindmap as Record<string, unknown>)
    : payload;
  const root = typeof raw.root === "string" ? raw.root.trim() : "";
  const summary = typeof raw.summary === "string" ? raw.summary.trim() : "";
  const rawBranches = Array.isArray(raw.branches) ? raw.branches : [];
  if (!root || rawBranches.length < 1) return null;

  const parseNodes = (list: unknown[], depth: number): MindMapNode[] => {
    const out: MindMapNode[] = [];
    for (let i = 0; i < list.length && out.length < (depth === 0 ? MAX_BRANCHES : MAX_CHILDREN); i += 1) {
      const entry = list[i];
      if (!entry || typeof entry !== "object") continue;
      const obj = entry as Record<string, unknown>;
      const label = typeof obj.label === "string" ? obj.label.trim() : "";
      if (!label) continue;
      out.push({
        id: typeof obj.id === "string" && obj.id ? obj.id : `n-${depth}-${i}`,
        label,
        summary: typeof obj.summary === "string" ? obj.summary.trim() : "",
        children: depth === 0 && Array.isArray(obj.children) ? parseNodes(obj.children, depth + 1) : [],
      });
    }
    return out;
  };

  const branches = parseNodes(rawBranches, 0);
  if (!branches.length) return null;
  return { root, summary, branches };
}
