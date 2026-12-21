"use client";

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { mindMapNodeTutorPrompt, type MindMapData, type MindMapNode } from "@/core/mindmap";
import { Markdown } from "./markdown";
import styles from "./mindmap-viewer.module.css";

type Connector = {
  id: string;
  d: string;
  palette: number;
  active: boolean;
};

type SelectedNode = {
  node: MindMapNode;
  branchId: string | null;
  branchLabel: string | null;
  isRoot: boolean;
};

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 1.6;
const ZOOM_STEP = 0.15;

function clampZoom(value: number) {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(value * 100) / 100));
}

function buildBezier(x1: number, y1: number, x2: number, y2: number) {
  const cx = x1 + (x2 - x1) * 0.5;
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${cx.toFixed(1)} ${y1.toFixed(1)}, ${cx.toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}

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
  const [selected, setSelected] = useState<SelectedNode | null>(() =>
    data.branches[0]
      ? {
          node: data.branches[0],
          branchId: data.branches[0].id,
          branchLabel: null,
          isRoot: false,
        }
      : null,
  );
  const [checks, setChecks] = useState<Record<string, "got_it" | "fuzzy">>({});
  const [zoom, setZoom] = useState(1);
  const [connectors, setConnectors] = useState<Connector[]>([]);
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLButtonElement | null>(null);
  const branchRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const branchAnchorRefs = useRef<Record<string, HTMLElement | null>>({});
  const leafRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const connectorSigRef = useRef("");
  const sizeSigRef = useRef("");

  const fuzzyBranches = useMemo(
    () => data.branches.filter((branch) => checks[branch.id] === "fuzzy"),
    [data.branches, checks],
  );

  const activeBranch = useMemo(() => {
    if (!selected?.branchId) return null;
    return data.branches.find((branch) => branch.id === selected.branchId) ?? null;
  }, [data.branches, selected]);

  const setBranchCheck = useCallback((id: string, value: "got_it" | "fuzzy") => {
    setChecks((current) => {
      if (current[id] === value) {
        const next = { ...current };
        delete next[id];
        return next;
      }
      return { ...current, [id]: value };
    });
  }, []);

  const setAll = useCallback(
    (open: boolean) => {
      setExpanded(Object.fromEntries(data.branches.map((branch) => [branch.id, open])));
    },
    [data.branches],
  );

  const toggleBranch = useCallback((id: string) => {
    setExpanded((current) => ({ ...current, [id]: current[id] === false }));
  }, []);

  const fitToView = useCallback(() => {
    const viewport = viewportRef.current;
    const stage = stageRef.current;
    if (!viewport || !stage || stage.scrollWidth < 1) return;
    const nextZoom = clampZoom(Math.min(1, (viewport.clientWidth - 24) / stage.scrollWidth));
    setZoom(nextZoom);
  }, []);

  const measureConnectors = useCallback(() => {
    const stage = stageRef.current;
    const rootEl = rootRef.current;
    if (!stage || !rootEl) return;

    const stageRect = stage.getBoundingClientRect();
    const scale = zoom || 1;
    if (stageRect.width < 1 || stageRect.height < 1) return;

    const rel = (el: Element) => {
      const r = el.getBoundingClientRect();
      return {
        left: (r.left - stageRect.left) / scale,
        right: (r.right - stageRect.left) / scale,
        top: (r.top - stageRect.top) / scale,
        centerY: (r.top - stageRect.top + r.height / 2) / scale,
      };
    };

    const nextWidth = Math.ceil(stage.scrollWidth);
    const nextHeight = Math.ceil(stage.scrollHeight);
    const nextSizeSig = `${nextWidth}x${nextHeight}`;
    if (nextSizeSig !== sizeSigRef.current) {
      sizeSigRef.current = nextSizeSig;
      setStageSize({ width: nextWidth, height: nextHeight });
    }

    const rootBox = rel(rootEl);
    const nextConnectors: Connector[] = [];

    data.branches.forEach((branch, index) => {
      const branchEl = branchRefs.current[branch.id];
      if (!branchEl) return;
      const palette = index % 5;
      const branchBox = rel(branchEl);
      const branchActive = selected?.branchId === branch.id;

      nextConnectors.push({
        id: `root-${branch.id}`,
        d: buildBezier(rootBox.right, rootBox.centerY, branchBox.left, branchBox.centerY),
        palette,
        active: branchActive,
      });

      const isOpen = expanded[branch.id] !== false;
      if (!isOpen || branch.children.length === 0) return;

      const anchorEl = branchAnchorRefs.current[branch.id] ?? branchEl;
      const anchorBox = rel(anchorEl);

      branch.children.forEach((child) => {
        const leafEl = leafRefs.current[child.id];
        if (!leafEl) return;
        const leafBox = rel(leafEl);
        const leafActive = selected?.node.id === child.id || selected?.node.id === branch.id;
        nextConnectors.push({
          id: `${branch.id}-${child.id}`,
          d: buildBezier(anchorBox.right, anchorBox.centerY, leafBox.left, leafBox.centerY),
          palette,
          active: leafActive,
        });
      });
    });

    const sig = nextConnectors.map((c) => `${c.id}:${c.d}:${c.active ? 1 : 0}`).join("|");
    if (sig !== connectorSigRef.current) {
      connectorSigRef.current = sig;
      setConnectors(nextConnectors);
    }
  }, [data.branches, expanded, selected, zoom]);

  useLayoutEffect(() => {
    measureConnectors();
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      measureConnectors();
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, [measureConnectors]);

  const activeCheck = activeBranch ? checks[activeBranch.id] : undefined;
  const scaledWidth = stageSize.width > 0 ? Math.ceil(stageSize.width * zoom) : undefined;
  const scaledHeight = stageSize.height > 0 ? Math.ceil(stageSize.height * zoom) : undefined;

  return (
    <div className={styles.viewer} aria-label={`Sơ đồ tư duy ${data.root}`}>
      <div className={styles.toolbar}>
        <div className={styles.metaGroup}>
          <span className={styles.rootPill}>{data.branches.length} nhánh chính</span>
          {fuzzyBranches.length > 0 && (
            <span className={styles.fuzzyPill}>{fuzzyBranches.length} cần ôn lại</span>
          )}
        </div>
        <div className={styles.controls}>
          <div className={styles.zoomGroup} role="group" aria-label="Thu phóng sơ đồ">
            <button
              type="button"
              className={styles.zoomButton}
              aria-label="Thu nhỏ sơ đồ"
              disabled={zoom <= MIN_ZOOM}
              onClick={() => setZoom((z) => clampZoom(z - ZOOM_STEP))}
            >
              -
            </button>
            <span className={styles.zoomValue}>{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              className={styles.zoomButton}
              aria-label="Phóng to sơ đồ"
              disabled={zoom >= MAX_ZOOM}
              onClick={() => setZoom((z) => clampZoom(z + ZOOM_STEP))}
            >
              +
            </button>
            <button
              type="button"
              className={styles.zoomReset}
              onClick={() => setZoom(1)}
            >
              100%
            </button>
            <button
              type="button"
              className={styles.zoomReset}
              onClick={fitToView}
            >
              Vừa khung
            </button>
          </div>
          <button type="button" className={styles.controlButton} onClick={() => setAll(true)}>
            Mở tất cả
          </button>
          <button type="button" className={styles.controlButton} onClick={() => setAll(false)}>
            Thu gọn tất cả
          </button>
          {fuzzyBranches.length > 0 && onAskNode && (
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
          )}
        </div>
      </div>

      <div ref={viewportRef} className={styles.canvasViewport}>
        <div
          className={styles.stageSizer}
          style={
            scaledWidth && scaledHeight
              ? { width: scaledWidth, height: scaledHeight }
              : undefined
          }
        >
          <div
            ref={stageRef}
            className={styles.treeStage}
            style={{ transform: `scale(${zoom})` }}
          >
            <svg
              className={styles.connectorLayer}
              width={stageSize.width || 1}
              height={stageSize.height || 1}
              aria-hidden="true"
            >
              {connectors.map((connector) => (
                <path
                  key={connector.id}
                  d={connector.d}
                  className={styles.connectorPath}
                  data-palette={connector.palette}
                  data-active={connector.active || undefined}
                />
              ))}
            </svg>

            <button
              ref={rootRef}
              type="button"
              className={styles.rootNode}
              data-role="mindmap-root"
              data-selected={selected?.isRoot || undefined}
              onClick={() =>
                setSelected({
                  node: {
                    id: "__root__",
                    label: data.root,
                    summary: data.summary,
                    children: data.branches,
                  },
                  branchId: null,
                  branchLabel: null,
                  isRoot: true,
                })
              }
            >
              <span className={styles.rootTitle}>
                <Markdown content={data.root} chatMath />
              </span>
              <span className={styles.rootSubMeta}>{data.branches.length} nhánh</span>
            </button>

            <div className={styles.branchList} role="list" aria-label="Các nhánh kiến thức">
              {data.branches.map((branch, index) => {
                const palette = index % 5;
                const isOpen = expanded[branch.id] !== false;
                const isSelected = selected?.node.id === branch.id;
                const branchCheck = checks[branch.id];

                return (
                  <div key={branch.id} className={styles.branchRow} role="listitem">
                    <div className={styles.branchNodeWrap}>
                      <button
                        ref={(el) => {
                          branchRefs.current[branch.id] = el;
                        }}
                        type="button"
                        className={styles.branchNode}
                        data-palette={palette}
                        data-selected={isSelected || undefined}
                        data-check={branchCheck}
                        onClick={() =>
                          setSelected({
                            node: branch,
                            branchId: branch.id,
                            branchLabel: null,
                            isRoot: false,
                          })
                        }
                      >
                        <span className={styles.branchLabel}>
                          <Markdown content={branch.label} chatMath />
                        </span>
                        {branchCheck && (
                          <span className={styles.statusTag} data-check={branchCheck}>
                            {branchCheck === "got_it" ? "Đã nắm" : "Còn mơ hồ"}
                          </span>
                        )}
                      </button>

                      {branch.children.length > 0 && (
                        <button
                          ref={(el) => {
                            branchAnchorRefs.current[branch.id] = el;
                          }}
                          type="button"
                          className={styles.branchToggle}
                          data-palette={palette}
                          aria-expanded={isOpen}
                          aria-label={
                            isOpen
                              ? `Thu gọn ${branch.children.length} ý thuộc ${branch.label}`
                              : `Mở ${branch.children.length} ý thuộc ${branch.label}`
                          }
                          onClick={() => toggleBranch(branch.id)}
                        >
                          {isOpen ? "-" : `+${branch.children.length}`}
                        </button>
                      )}
                    </div>

                    {isOpen && branch.children.length > 0 && (
                      <div
                        className={styles.leafList}
                        role="group"
                        aria-label={`Các ý thuộc ${branch.label}`}
                      >
                        {branch.children.map((child) => {
                          const leafSelected = selected?.node.id === child.id;
                          return (
                            <button
                              key={child.id}
                              ref={(el) => {
                                leafRefs.current[child.id] = el;
                              }}
                              type="button"
                              className={styles.leafNode}
                              data-palette={palette}
                              data-selected={leafSelected || undefined}
                              onClick={() =>
                                setSelected({
                                  node: child,
                                  branchId: branch.id,
                                  branchLabel: branch.label,
                                  isRoot: false,
                                })
                              }
                            >
                              <Markdown content={child.label} chatMath />
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {selected && (
        <aside className={styles.detailCard} aria-label="Chi tiết nhánh đang chọn">
          <div className={styles.detailHeader}>
            <div className={styles.detailTitleGroup}>
              {selected.branchLabel && (
                <span className={styles.detailParent}>Nhánh: {selected.branchLabel}</span>
              )}
              <strong>
                <Markdown content={selected.node.label} chatMath />
              </strong>
            </div>

            <div className={styles.detailActions}>
              {activeBranch && (
                <div
                  className={styles.checkGroup}
                  role="group"
                  aria-label={`Tự kiểm tra nhanh nhánh ${activeBranch.label}`}
                >
                  <button
                    type="button"
                    className={styles.checkButton}
                    data-tone="got_it"
                    aria-pressed={activeCheck === "got_it"}
                    onClick={() => setBranchCheck(activeBranch.id, "got_it")}
                  >
                    Đã nắm
                  </button>
                  <button
                    type="button"
                    className={styles.checkButton}
                    data-tone="fuzzy"
                    aria-pressed={activeCheck === "fuzzy"}
                    onClick={() => setBranchCheck(activeBranch.id, "fuzzy")}
                  >
                    Còn mơ hồ
                  </button>
                </div>
              )}

              {onAskNode && (
                <button
                  type="button"
                  className={styles.askButton}
                  onClick={() =>
                    onAskNode(
                      mindMapNodeTutorPrompt(selected.node.label, selected.node.summary, data.root),
                    )
                  }
                >
                  Hỏi trợ giảng về nhánh này
                </button>
              )}
            </div>
          </div>

          <div className={styles.detailBody}>
            {selected.node.summary ? (
              <Markdown content={selected.node.summary} chatMath />
            ) : (
              <span>Chọn nhánh khác hoặc hỏi trợ giảng để đào sâu hơn về mục này.</span>
            )}
          </div>
        </aside>
      )}
    </div>
  );
}
