import katex from "katex";
import { toAnkiCloze } from "./cloze-cards";
import { subjects, type Subject } from "./validation";

export type ExportPlanData = {
  topic: string;
  subject: Subject;
  goal?: string;
  schedule?: string;
  summary?: string;
  notes?: Array<{ text: string; source?: string }>;
};

export type ExportCardData = {
  front: string;
  back: string;
};

function escapeCsvCell(value: string): string {
  const clean = value.replace(/\r\n?/g, "\n").trim();
  if (/[",\n]/.test(clean)) {
    return `"${clean.replace(/"/g, '""')}"`;
  }
  return clean;
}

export function exportCardsToAnkiCsv(cards: ExportCardData[], tag = "learnstep"): string {
  const safeTag = tag.replace(/\s+/g, "-").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 60) || "learnstep";
  const rows = ["Front,Back,Tags"];
  for (const card of cards) {
    const front = toAnkiCloze(card.front.trim());
    const back = toAnkiCloze(card.back.trim());
    if (!front || !back) continue;
    rows.push(`${escapeCsvCell(front)},${escapeCsvCell(back)},${escapeCsvCell(safeTag)}`);
  }
  return `\uFEFF${rows.join("\n")}\n`;
}

export function exportPlanToMarkdown(plan: ExportPlanData, cards: ExportCardData[] = []): string {
  const lines: string[] = [];
  const topic = plan.topic.trim() || "Tờ ôn tập LearnStep";
  lines.push(`# ${topic}`);
  lines.push("");
  lines.push(`- **Môn học:** ${subjects[plan.subject]}`);
  if (plan.goal?.trim()) lines.push(`- **Mục tiêu:** ${plan.goal.trim()}`);
  if (plan.schedule?.trim()) lines.push(`- **Lịch học:** ${plan.schedule.trim()}`);
  lines.push("");

  if (plan.summary?.trim()) {
    lines.push("## Tóm tắt trọng tâm");
    lines.push("");
    lines.push(plan.summary.trim());
    lines.push("");
  }

  const notes = plan.notes ?? [];
  if (notes.length > 0) {
    lines.push("## Ghi chú");
    lines.push("");
    notes.forEach((note, idx) => {
      lines.push(`${idx + 1}. ${note.text.trim()}`);
      if (note.source?.trim()) {
        lines.push(`   - Nguồn: \`${note.source.trim()}\``);
      }
    });
    lines.push("");
  }

  if (cards.length > 0) {
    lines.push("## Thẻ ghi nhớ");
    lines.push("");
    lines.push("| Câu hỏi | Đáp án |");
    lines.push("| --- | --- |");
    for (const card of cards) {
      const front = card.front.replace(/\|/g, "&#124;").replace(/\r?\n/g, " ").trim();
      const back = card.back.replace(/\|/g, "&#124;").replace(/\r?\n/g, " ").trim();
      if (!front || !back) continue;
      lines.push(`| ${front} | ${back} |`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderTextWithKatex(raw: string): string {
  const source = raw.replace(/\r\n?/g, "\n");
  const placeholders: string[] = [];

  const withDisplay = source.replace(/\$\$([\s\S]+?)\$\$/g, (_, expr: string) => {
    const html = katex.renderToString(expr.trim(), { displayMode: true, throwOnError: false, strict: "ignore" });
    const key = `\u0000TEX_${placeholders.length}\u0000`;
    placeholders.push(`<div class="math-block">${html}</div>`);
    return key;
  });

  const withInline = withDisplay.replace(/(?<!\\)\$([^$\n]+?)(?<!\\)\$/g, (_, expr: string) => {
    const html = katex.renderToString(expr.trim(), { displayMode: false, throwOnError: false, strict: "ignore" });
    const key = `\u0000TEX_${placeholders.length}\u0000`;
    placeholders.push(html);
    return key;
  });

  const escaped = escapeHtml(withInline).replace(/\n/g, "<br>");
  return escaped.replace(/\u0000TEX_(\d+)\u0000/g, (_, idx) => placeholders[Number(idx)] ?? "");
}

export function buildPrintableCheatSheetHtml(plan: ExportPlanData, cards: ExportCardData[] = []): string {
  const title = plan.topic.trim() || "Tờ ôn tập LearnStep";
  const subjectLabel = subjects[plan.subject];
  const notes = plan.notes ?? [];

  const summaryHtml = plan.summary?.trim()
    ? `<section class="block"><h2>Tóm tắt trọng tâm</h2><div class="prose">${renderTextWithKatex(plan.summary.trim())}</div></section>`
    : "";

  const notesHtml = notes.length > 0
    ? `<section class="block"><h2>Ghi chú (${notes.length})</h2><ol class="notes">${notes.map((note) =>
      `<li><div class="prose">${renderTextWithKatex(note.text.trim())}</div>${note.source?.trim() ? `<div class="source">Nguồn: ${escapeHtml(note.source.trim())}</div>` : ""}</li>`,
    ).join("")}</ol></section>`
    : "";

  const cardsHtml = cards.length > 0
    ? `<section class="block"><h2>Thẻ ghi nhớ (${cards.length})</h2><table><thead><tr><th>Mặt trước (câu hỏi)</th><th>Mặt sau (đáp án)</th></tr></thead><tbody>${cards.map((card) =>
      `<tr><td>${renderTextWithKatex(card.front.trim())}</td><td>${renderTextWithKatex(card.back.trim())}</td></tr>`,
    ).join("")}</tbody></table></section>`
    : "";

  return `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)} - LearnStep</title>
<style>
  @page { size: A4; margin: 16mm; }
  * { box-sizing: border-box; }
  body { font-family: "Inter", "Segoe UI", Arial, sans-serif; color: #16181a; margin: 0; font-size: 12px; line-height: 1.5; }
  .sheet { max-width: 186mm; margin: 0 auto; }
  header { border-bottom: 2px solid #2c6e49; padding-bottom: 8px; margin-bottom: 14px; }
  header h1 { margin: 0 0 4px; font-size: 20px; }
  .meta { color: #525866; font-size: 11px; display: flex; flex-wrap: wrap; gap: 12px; }
  .block { margin-bottom: 14px; break-inside: avoid-page; }
  .block h2 { margin: 0 0 6px; font-size: 14px; color: #2c6e49; border-bottom: 1px solid #d7e2db; padding-bottom: 3px; }
  .notes { margin: 0; padding-left: 18px; }
  .notes li { margin-bottom: 6px; }
  .source { color: #64748b; font-size: 10px; margin-top: 2px; }
  table { width: 100%; border-collapse: collapse; font-size: 11px; }
  th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; vertical-align: top; }
  th { background: #f1f5f9; font-weight: 700; }
  .math-block { margin: 6px 0; text-align: center; }
  .katex-mathml { display: none; }
  .print-bar { display: flex; gap: 8px; justify-content: flex-end; margin-bottom: 12px; }
  .print-bar button { padding: 6px 12px; border: 1px solid #2c6e49; border-radius: 6px; background: #2c6e49; color: #fff; font-weight: 600; cursor: pointer; }
  @media print { .print-bar { display: none; } }
</style>
</head>
<body>
<div class="sheet">
  <div class="print-bar"><button type="button" onclick="window.print()">In / Lưu PDF</button></div>
  <header>
    <h1>${escapeHtml(title)}</h1>
    <div class="meta">
      <span>Môn: ${escapeHtml(subjectLabel)}</span>
      ${plan.goal?.trim() ? `<span>Mục tiêu: ${escapeHtml(plan.goal.trim())}</span>` : ""}
      ${plan.schedule?.trim() ? `<span>Lịch: ${escapeHtml(plan.schedule.trim())}</span>` : ""}
    </div>
  </header>
  ${summaryHtml}
  ${notesHtml}
  ${cardsHtml}
  ${!summaryHtml && !notesHtml && !cardsHtml ? "<p>Chưa có nội dung ghi chú hoặc thẻ ghi nhớ trong kế hoạch này.</p>" : ""}
</div>
</body>
</html>`;
}

export function safeExportSlug(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "learnstep";
}

export function triggerTextDownload(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function openPrintableWindow(html: string): boolean {
  const popup = window.open("", "_blank", "noopener,noreferrer,width=920,height=720");
  if (!popup) return false;
  popup.document.open();
  popup.document.write(html);
  popup.document.close();
  setTimeout(() => {
    try {
      popup.focus();
      popup.print();
    } catch {
      // Ignore browser print block errors; popup stays open with manual button.
    }
  }, 250);
  return true;
}
