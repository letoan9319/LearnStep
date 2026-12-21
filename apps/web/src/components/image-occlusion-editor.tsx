"use client";

import { useEffect, useRef, useState } from "react";
import type { CardOcclusion, CardOcclusionMask, DocumentFigureItem } from "@/core/cloze-cards";
import styles from "./image-occlusion-editor.module.css";

export function ImageOcclusionEditor({
  documentIds,
  value,
  onChange,
  disabled = false,
}: {
  documentIds: string[];
  value: CardOcclusion | null;
  onChange: (next: CardOcclusion | null) => void;
  disabled?: boolean;
}) {
  const [figures, setFigures] = useState<DocumentFigureItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragCurrent, setDragCurrent] = useState<{ x: number; y: number } | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);

  const idsKey = documentIds.join(",");

  useEffect(() => {
    if (!idsKey) {
      setFigures([]);
      return;
    }
    let active = true;
    setLoading(true);
    setError("");
    fetch(`/api/documents/figures?ids=${encodeURIComponent(idsKey)}`, {
      signal: AbortSignal.timeout(15000),
    })
      .then(async (response) => {
        const data = await response.json().catch(() => []);
        if (!response.ok) throw new Error((data as { error?: string }).error || "Không tải được danh sách hình.");
        if (active) setFigures(Array.isArray(data) ? (data as DocumentFigureItem[]) : []);
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : "Không tải được danh sách hình.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [idsKey]);

  function toPercentPoint(clientX: number, clientY: number) {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
    const x = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
    const y = Math.max(0, Math.min(100, ((clientY - rect.top) / rect.height) * 100));
    return { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 };
  }

  function finishMask() {
    if (!value || !dragStart || !dragCurrent) {
      setDragStart(null);
      setDragCurrent(null);
      return;
    }
    const x = Math.min(dragStart.x, dragCurrent.x);
    const y = Math.min(dragStart.y, dragCurrent.y);
    const w = Math.abs(dragCurrent.x - dragStart.x);
    const h = Math.abs(dragCurrent.y - dragStart.y);
    setDragStart(null);
    setDragCurrent(null);
    if (w < 3 || h < 3 || value.masks.length >= 12) return;
    const nextMask: CardOcclusionMask = {
      id: `m-${Date.now().toString(36)}`,
      x: Math.min(95, Math.round(x * 10) / 10),
      y: Math.min(95, Math.round(y * 10) / 10),
      w: Math.min(100, Math.round(w * 10) / 10),
      h: Math.min(100, Math.round(h * 10) / 10),
      label: `Ô ${value.masks.length + 1}`,
    };
    onChange({ ...value, masks: [...value.masks, nextMask] });
  }

  function removeMask(id: string) {
    if (!value) return;
    const remaining = value.masks.filter((mask) => mask.id !== id);
    onChange(remaining.length > 0 ? { ...value, masks: remaining } : null);
  }

  function selectFigure(fig: DocumentFigureItem) {
    onChange({
      imageUrl: fig.url,
      documentName: fig.document_name,
      page: fig.page,
      masks: [],
    });
  }

  if (documentIds.length === 0) {
    return (
      <p className={styles.meta}>
        Gắn tài liệu PDF có hình minh họa vào kế hoạch để tạo thẻ che nhãn hình ảnh (Image Occlusion).
      </p>
    );
  }

  const previewRect =
    dragStart && dragCurrent
      ? {
          left: `${Math.min(dragStart.x, dragCurrent.x)}%`,
          top: `${Math.min(dragStart.y, dragCurrent.y)}%`,
          width: `${Math.abs(dragCurrent.x - dragStart.x)}%`,
          height: `${Math.abs(dragCurrent.y - dragStart.y)}%`,
        }
      : null;

  return (
    <div className={styles.wrap}>
      <div className={styles.head}>
        <strong>Che nhãn hình ảnh (Image Occlusion)</strong>
        {value && (
          <button type="button" className={styles.ghost} disabled={disabled} onClick={() => onChange(null)}>
            Bỏ hình
          </button>
        )}
      </div>
      {loading && <p className={styles.meta} role="status">Đang tải hình từ tài liệu…</p>}
      {error && <p className={styles.error} role="alert">{error}</p>}
      {!loading && figures.length === 0 && !error && (
        <p className={styles.meta}>Tài liệu đã gắn chưa có hình trích xuất nào sẵn sàng.</p>
      )}
      {figures.length > 0 && (
        <div className={styles.gallery} role="group" aria-label="Chọn hình từ tài liệu">
          {figures.map((fig) => {
            const active = value?.imageUrl === fig.url;
            return (
              <button
                key={fig.id}
                type="button"
                className={styles.thumb}
                aria-pressed={active}
                disabled={disabled}
                onClick={() => selectFigure(fig)}
              >
                <img src={fig.url} alt={fig.caption || `Trang ${fig.page}`} />
                <span>Tr.{fig.page} · {fig.document_name}</span>
              </button>
            );
          })}
        </div>
      )}
      {value && (
        <div className={styles.editor}>
          <p className={styles.meta}>
            Kéo chuột trên hình để vẽ ô che (tối đa 12 ô). Mặt trước sẽ che các ô này, mặt sau sẽ mở ra.
          </p>
          <div
            ref={stageRef}
            className={styles.stage}
            onPointerDown={(event) => {
              if (disabled || value.masks.length >= 12) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              const pt = toPercentPoint(event.clientX, event.clientY);
              setDragStart(pt);
              setDragCurrent(pt);
            }}
            onPointerMove={(event) => {
              if (!dragStart) return;
              setDragCurrent(toPercentPoint(event.clientX, event.clientY));
            }}
            onPointerUp={() => finishMask()}
            onPointerCancel={() => {
              setDragStart(null);
              setDragCurrent(null);
            }}
          >
            <img src={value.imageUrl} alt={value.documentName || "Hình minh họa"} draggable={false} />
            {value.masks.map((mask, idx) => (
              <div
                key={mask.id}
                className={styles.mask}
                style={{ left: `${mask.x}%`, top: `${mask.y}%`, width: `${mask.w}%`, height: `${mask.h}%` }}
              >
                <span>{mask.label || `Ô ${idx + 1}`}</span>
              </div>
            ))}
            {previewRect && <div className={styles.previewMask} style={previewRect} />}
          </div>
          {value.masks.length > 0 && (
            <div className={styles.maskList}>
              {value.masks.map((mask, idx) => (
                <span key={mask.id} className={styles.maskChip}>
                  {mask.label || `Ô ${idx + 1}`}
                  <button
                    type="button"
                    aria-label={`Xóa ${mask.label || `ô ${idx + 1}`}`}
                    disabled={disabled}
                    onClick={() => removeMask(mask.id)}
                  >
                    Xóa
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
