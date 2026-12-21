"use client";

import { useState } from "react";
import { mindMapNodeTutorPrompt, type MindMapData, type MindMapNode } from "@/core/mindmap";
import { Markdown } from "./markdown";
import styles from "./mindmap-viewer.module.css";

export function MindMapViewer({
  data,
  onAskNode,
}: {
  data: MindMapData;
  onAskNode?: (prompt: string) => void;
}) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(data.branches.map((branch) => [branch.id, true])),
  );
  const [selected, setSelected] = useState<MindMapNode | null>(data.branches[0] ?? null);
  const [checks, setChecks] = useState<Record<string, "got_it" | "fuzzy">>({});

  function setBranchCheck(id: string, value: "got_it" | "fuzzy") {
    setChecks((current) => {
      if (current[id] === value) {
        const next = { ...current };
        delete next[id];
        return next;
      }
      return { ...current, [id]: value };
    });
  }

  const fuzzyBranches = data.branches.filter((branch) => checks[branch.id] === "fuzzy");

  function setAll(open: boolean) {
    setExpanded(Object.fromEntries(data.branches.map((branch) => [branch.id, open])));
  }

  function toggleBranch(id: string) {
    setExpanded((current) => ({ ...current, [id]: !current[id] }));
  }

  return (
    <div className={styles.viewer} aria-label={`Sơ đồ tư duy ${data.root}`}>
      <div className={styles.rootCard}>
        <div className={styles.rootRow}>
          <span className={styles.rootPill}>{data.branches.length} nhánh chính</span>
          <div className={styles.controls}>
            <button type="button" className={styles.controlButton} onClick={() => setAll(true)}>
              Mở tất cả
            </button>
            <button type="button" className={styles.controlButton} onClick={() => setAll(false)}>
              Thu gọn tất cả
            </button>
          </div>
        </div>
        <h3><Markdown content={data.root} chatMath /></h3>
        {data.summary && (
          <div className={styles.rootSummary}>
            <Markdown content={data.summary} chatMath />
          </div>
        )}
        {fuzzyBranches.length > 0 && onAskNode && (
          <div className={styles.controls} style={{ marginTop: 8 }}>
            <button
              type="button"
              className={styles.askButton}
              onClick={() =>
                onAskNode(
                  `Mình vừa tự kiểm tra nhanh sơ đồ tư duy "${data.root}" và còn mơ hồ ở các nhánh: ${fuzzyBranches.map((b) => b.label).join(", ")}. Hãy giúp mình củng cố từng ý ngắn gọn và đặt 1 câu hỏi kiểm tra 30 giây.`,
                )
              }
            >
              Hỏi trợ giảng {fuzzyBranches.length} nhánh còn mơ hồ
            </button>
          </div>
        )}
      </div>

      <div className={styles.tree}>
        {data.branches.map((branch) => {
          const isOpen = expanded[branch.id] !== false;
          const isSelected = selected?.id === branch.id;
          return (
            <section
              key={branch.id}
              className={styles.branchCard}
              data-selected={isSelected || undefined}
            >
              <div className={styles.branchHeader}>
                <button
                  type="button"
                  className={styles.branchTitleButton}
                  onClick={() => setSelected(branch)}
                >
                  <Markdown content={branch.label} chatMath />
                </button>
                <div className={styles.controls} role="group" aria-label={`Tự kiểm tra nhanh nhánh ${branch.label}`}>
                  <button
                    type="button"
                    className={styles.controlButton}
                    aria-pressed={checks[branch.id] === "got_it"}
                    onClick={() => setBranchCheck(branch.id, "got_it")}
                  >
                    Đã nắm
                  </button>
                  <button
                    type="button"
                    className={styles.controlButton}
                    aria-pressed={checks[branch.id] === "fuzzy"}
                    onClick={() => setBranchCheck(branch.id, "fuzzy")}
                  >
                    Còn mơ hồ
                  </button>
                </div>
                {branch.children.length > 0 && (
                  <button
                    type="button"
                    className={styles.branchToggle}
                    aria-expanded={isOpen}
                    onClick={() => toggleBranch(branch.id)}
                  >
                    {isOpen ? "Ẩn ý" : `${branch.children.length} ý`}
                  </button>
                )}
              </div>
              {branch.summary && (
                <div className={styles.branchSummary}>
                  <Markdown content={branch.summary} chatMath />
                </div>
              )}
              {isOpen && branch.children.length > 0 && (
                <div className={styles.childList} role="group" aria-label={`Các ý thuộc ${branch.label}`}>
                  {branch.children.map((child) => (
                    <button
                      key={child.id}
                      type="button"
                      className={styles.childChip}
                      data-selected={selected?.id === child.id || undefined}
                      onClick={() => setSelected(child)}
                    >
                      {child.label}
                    </button>
                  ))}
                </div>
              )}
            </section>
          );
        })}
      </div>

      {selected && (
        <aside className={styles.detailCard} aria-label="Chi tiết nhánh đang chọn">
          <div className={styles.detailHeader}>
            <strong><Markdown content={selected.label} chatMath /></strong>
            {onAskNode && (
              <button
                type="button"
                className={styles.askButton}
                onClick={() => onAskNode(mindMapNodeTutorPrompt(selected.label, selected.summary, data.root))}
              >
                Hỏi trợ giảng về nhánh này
              </button>
            )}
          </div>
          <div className={styles.detailBody}>
            {selected.summary ? (
              <Markdown content={selected.summary} chatMath />
            ) : (
              <span>Chọn nhánh khác hoặc hỏi trợ giảng để đào sâu hơn về mục này.</span>
            )}
          </div>
        </aside>
      )}
    </div>
  );
}
