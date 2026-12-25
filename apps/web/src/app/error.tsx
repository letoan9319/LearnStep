"use client";

import Link from "next/link";
import { useState } from "react";
import { getLatestTraceId } from "@/core/recent-traces";
import styles from "./system-pages.module.css";

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const traceId = getLatestTraceId();
  const incidentCode = traceId || error?.digest || null;

  async function copyIncidentCode() {
    if (!incidentCode || typeof navigator === "undefined" || !navigator.clipboard) {
      return;
    }
    try {
      await navigator.clipboard.writeText(incidentCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard failures in restricted contexts.
    }
  }

  const reportHref = traceId
    ? `/study?support=bug&trace=${encodeURIComponent(traceId)}`
    : "/study?support=bug";

  return (
    <main className={styles.shell}>
      <section className={styles.card} role="alert" aria-labelledby="app-error-heading">
        <span className="eyebrow">SỰ CỐ HIỂN THỊ</span>
        <h1 id="app-error-heading">Đã xảy ra lỗi không mong muốn.</h1>
        <p>
          Dữ liệu học tập của bạn vẫn an toàn. Hãy thử tải lại trang; nếu lỗi tiếp diễn, bạn có thể gửi báo lỗi kèm mã sự cố bên dưới.
        </p>

        {incidentCode && (
          <div className={styles.traceBox}>
            <div>
              <strong>Mã sự cố: </strong>
              <span className={styles.traceCode}>{incidentCode}</span>
            </div>
            <button
              type="button"
              className="button secondary small"
              onClick={() => void copyIncidentCode()}
            >
              {copied ? "Đã sao chép" : "Sao chép mã"}
            </button>
          </div>
        )}

        <div className={styles.actions}>
          <button type="button" className="button small" onClick={() => reset()}>
            Thử tải lại
          </button>
          <Link className="button secondary small" href={reportHref} prefetch={false}>
            Báo lỗi này
          </Link>
          <Link className="button secondary small" href="/status" prefetch={false}>
            Trạng thái hệ thống
          </Link>
          <Link className="button secondary small" href="/study" prefetch={false}>
            Về góc học tập
          </Link>
        </div>
      </section>
    </main>
  );
}
