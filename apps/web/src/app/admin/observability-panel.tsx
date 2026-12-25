"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { ObservabilityOverview, TraceEventRow } from "@/core/observability";
import styles from "./admin.module.css";

const WINDOW_OPTIONS = [1, 6, 24, 72, 168] as const;

const timeFormat = new Intl.DateTimeFormat("vi-VN", {
  dateStyle: "short",
  timeStyle: "medium",
  timeZone: "Asia/Ho_Chi_Minh",
});

function formatTime(value: string | null | undefined): string {
  if (!value) return "Chưa rõ";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "Chưa rõ";
  return timeFormat.format(parsed);
}

function severityTone(severity: string): string | undefined {
  if (severity === "critical" || severity === "error") return "danger";
  if (severity === "warn") return "warn";
  return undefined;
}

export function ObservabilityPanel({
  initialData,
  externalTraceRequest = null,
}: {
  initialData: ObservabilityOverview | null;
  externalTraceRequest?: { traceId: string; nonce: number } | null;
}) {
  const [data, setData] = useState<ObservabilityOverview | null>(initialData);
  const [hours, setHours] = useState<number>(initialData?.window_hours ?? 24);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const [traceQuery, setTraceQuery] = useState("");
  const [traceEvents, setTraceEvents] = useState<TraceEventRow[] | null>(null);
  const [traceLoading, setTraceLoading] = useState(false);
  const [traceError, setTraceError] = useState("");

  async function refreshOverview(targetHours = hours) {
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`/api/admin/observability?hours=${targetHours}`, {
        cache: "no-store",
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload || typeof payload !== "object") {
        throw new Error((payload as { error?: string } | null)?.error || "Không thể tải dữ liệu giám sát.");
      }
      setData(payload as ObservabilityOverview);
      setHours(targetHours);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Không thể tải dữ liệu giám sát.");
    } finally {
      setLoading(false);
    }
  }

  const lookupTrace = useCallback(async (rawTraceId: string) => {
    const clean = rawTraceId.trim();
    setTraceQuery(clean);
    if (clean.length < 8) {
      setTraceError("Nhập mã trace tối thiểu 8 ký tự.");
      return;
    }
    setTraceLoading(true);
    setTraceError("");
    try {
      const response = await fetch(`/api/admin/traces/${encodeURIComponent(clean)}`, {
        cache: "no-store",
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !Array.isArray(payload)) {
        throw new Error((payload as { error?: string } | null)?.error || "Không thể tra cứu trace.");
      }
      setTraceEvents(payload as TraceEventRow[]);
    } catch (reason) {
      setTraceError(reason instanceof Error ? reason.message : "Không thể tra cứu trace.");
    } finally {
      setTraceLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!externalTraceRequest?.traceId) return;
    void lookupTrace(externalTraceRequest.traceId);
    const input = document.getElementById("admin-trace-lookup");
    if (input) {
      input.scrollIntoView({ behavior: "smooth", block: "center" });
      input.focus();
    }
  }, [externalTraceRequest, lookupTrace]);

  function handleTraceSubmit(event: FormEvent) {
    event.preventDefault();
    void lookupTrace(traceQuery);
  }

  return (
    <section className={styles.section} aria-labelledby="admin-observability-heading">
      <div className={styles.sectionHeading}>
        <h2 id="admin-observability-heading">Theo dõi sức khỏe &amp; Truy vết hệ thống</h2>
        <div className={styles.toolbar}>
          <label className="sr-only" htmlFor="obs-window">
            Khung thời gian thống kê
          </label>
          <select
            id="obs-window"
            className={styles.select}
            value={hours}
            disabled={loading}
            onChange={(e) => void refreshOverview(Number(e.target.value))}
          >
            {WINDOW_OPTIONS.map((opt) => (
              <option key={opt} value={opt}>
                {opt === 168 ? "7 ngày qua" : `${opt} giờ qua`}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="button secondary small"
            disabled={loading}
            onClick={() => void refreshOverview(hours)}
          >
            {loading ? "Đang tải..." : "Làm mới"}
          </button>
        </div>
      </div>

      {error && (
        <p className={styles.panelFeedback} role="alert" data-error="true">
          {error}
        </p>
      )}

      {!data ? (
        <p className={styles.empty}>
          Chưa có dữ liệu giám sát. Áp dụng migration <code>202612230001_feature_flags_and_observability.sql</code> để kích hoạt.
        </p>
      ) : (
        <>
          <div className={styles.subSection}>
            <h3 className={styles.subHeading}>Worker Heartbeat &amp; Hàng đợi PGMQ</h3>
            <div className={styles.metricsGrid}>
              <div className={styles.metricCard}>
                <span className={styles.metricLabel}>Đang chờ (Queued)</span>
                <strong className={styles.metricValue}>{data.queue_health.queued}</strong>
              </div>
              <div className={styles.metricCard}>
                <span className={styles.metricLabel}>Đang chạy (Running)</span>
                <strong className={styles.metricValue}>{data.queue_health.running}</strong>
              </div>
              <div className={styles.metricCard}>
                <span className={styles.metricLabel}>Hoàn tất ({data.window_hours}h)</span>
                <strong className={styles.metricValue}>{data.queue_health.completed_window}</strong>
              </div>
              <div className={styles.metricCard}>
                <span className={styles.metricLabel}>Thất bại ({data.window_hours}h)</span>
                <strong className={styles.metricValue}>{data.queue_health.failed_window}</strong>
              </div>
            </div>

            {data.worker_health.length > 0 && (
              <ul className={styles.list}>
                {data.worker_health.map((worker) => {
                  const m = worker.metrics ?? {};
                  const completed = typeof m.jobs_completed === "number" ? m.jobs_completed : null;
                  const failed = typeof m.jobs_failed === "number" ? m.jobs_failed : null;
                  const flagVersion = typeof m.flag_version === "number" ? m.flag_version : null;
                  const circuitOpen = m.circuit_open === true;
                  return (
                    <li className={styles.row} key={worker.id}>
                      <div className={styles.rowMain}>
                        <div className={styles.rowTitle}>
                          <strong>{worker.id}</strong>
                          <span className={styles.badge} data-tone={worker.online ? "ok" : "warn"}>
                            {worker.online ? "Trực tuyến" : "Ngoại tuyến"}
                          </span>
                          <span className={styles.badge}>{worker.ai_provider}</span>
                          {circuitOpen && (
                            <span className={styles.badge} data-tone="danger">
                              Circuit breaker mở
                            </span>
                          )}
                        </div>
                        <p className={styles.rowMeta}>
                          Cập nhật: {formatTime(worker.last_seen)}
                          {completed !== null ? ` · Hoàn tất: ${completed}` : ""}
                          {failed !== null ? ` · Lỗi: ${failed}` : ""}
                          {flagVersion !== null ? ` · Flag v${flagVersion}` : ""}
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            {data.queue_health.by_kind.length > 0 && (
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Loại tác vụ</th>
                      <th>Chờ</th>
                      <th>Chạy</th>
                      <th>Xong</th>
                      <th>Lỗi</th>
                      <th>TB xử lý (ms)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.queue_health.by_kind.map((item) => (
                      <tr key={item.kind}>
                        <td>{item.kind}</td>
                        <td>{item.queued}</td>
                        <td>{item.running}</td>
                        <td>{item.completed}</td>
                        <td>{item.failed}</td>
                        <td>{item.avg_processing_ms}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className={styles.subSection}>
            <h3 className={styles.subHeading}>Hiệu năng Web API &amp; AI Providers</h3>
            <div className={styles.metricsGrid}>
              <div className={styles.metricCard}>
                <span className={styles.metricLabel}>Tổng request</span>
                <strong className={styles.metricValue}>{data.api_summary.total_requests}</strong>
              </div>
              <div className={styles.metricCard}>
                <span className={styles.metricLabel}>Lỗi 5xx</span>
                <strong className={styles.metricValue}>{data.api_summary.server_errors}</strong>
              </div>
              <div className={styles.metricCard}>
                <span className={styles.metricLabel}>Lỗi 4xx</span>
                <strong className={styles.metricValue}>{data.api_summary.client_errors}</strong>
              </div>
              <div className={styles.metricCard}>
                <span className={styles.metricLabel}>Tỷ lệ lỗi 5xx</span>
                <strong className={styles.metricValue}>
                  {Math.round(data.api_summary.error_rate * 1000) / 10}%
                </strong>
              </div>
              <div className={styles.metricCard}>
                <span className={styles.metricLabel}>Độ trễ TB (ms)</span>
                <strong className={styles.metricValue}>{data.api_summary.avg_duration_ms}</strong>
              </div>
              <div className={styles.metricCard}>
                <span className={styles.metricLabel}>Độ trễ P95 (ms)</span>
                <strong className={styles.metricValue}>{data.api_summary.p95_duration_ms}</strong>
              </div>
            </div>

            {data.api_summary.top_routes.length > 0 && (
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Endpoint</th>
                      <th>Request</th>
                      <th>5xx</th>
                      <th>4xx</th>
                      <th>TB (ms)</th>
                      <th>P95 (ms)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.api_summary.top_routes.map((route) => (
                      <tr key={route.metric_key}>
                        <td><span className={styles.auditCode}>{route.metric_key}</span></td>
                        <td>{route.total_count}</td>
                        <td>{route.error_count}</td>
                        <td>{route.client_error_count}</td>
                        <td>{route.avg_duration_ms}</td>
                        <td>{route.p95_duration_ms}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {data.provider_summary.length > 0 && (
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>AI Provider</th>
                      <th>Lượt gọi</th>
                      <th>Lỗi</th>
                      <th>Tỷ lệ lỗi</th>
                      <th>TB (ms)</th>
                      <th>P95 (ms)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.provider_summary.map((provider) => (
                      <tr key={provider.metric_key}>
                        <td><span className={styles.auditCode}>{provider.metric_key}</span></td>
                        <td>{provider.total_count}</td>
                        <td>{provider.error_count}</td>
                        <td>{Math.round(provider.error_rate * 1000) / 10}%</td>
                        <td>{provider.avg_duration_ms}</td>
                        <td>{provider.p95_duration_ms}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className={styles.subSection}>
            <h3 className={styles.subHeading}>Truy vết xuyên tầng (trace_id) &amp; Sự kiện gần đây</h3>
            <form className={styles.searchBar} onSubmit={handleTraceSubmit}>
              <label className="sr-only" htmlFor="admin-trace-lookup">
                Nhập mã trace_id để tra cứu chuỗi sự kiện
              </label>
              <input
                id="admin-trace-lookup"
                type="search"
                value={traceQuery}
                onChange={(e) => setTraceQuery(e.target.value)}
                placeholder="Nhập mã trace_id (W3C 32 ký tự hex)..."
                maxLength={64}
              />
              <button type="submit" className="button secondary small" disabled={traceLoading}>
                {traceLoading ? "Đang tra..." : "Tra cứu trace"}
              </button>
              {traceEvents !== null && (
                <button
                  type="button"
                  className={styles.sectionLink}
                  onClick={() => {
                    setTraceEvents(null);
                    setTraceError("");
                  }}
                >
                  Đóng kết quả
                </button>
              )}
            </form>

            {traceError && (
              <p className={styles.panelFeedback} role="alert" data-error="true">
                {traceError}
              </p>
            )}

            {traceEvents !== null && (
              <div className={styles.traceBox}>
                <strong>Kết quả trace ({traceEvents.length} sự kiện)</strong>
                {traceEvents.length === 0 ? (
                  <p className={styles.rowMeta}>Không tìm thấy sự kiện nào khớp mã trace này.</p>
                ) : (
                  <ul className={styles.traceList}>
                    {traceEvents.map((ev) => (
                      <li key={ev.id} className={styles.traceItem}>
                        <div className={styles.rowTitle}>
                          <span className={styles.badge} data-tone={severityTone(ev.severity)}>
                            {ev.severity}
                          </span>
                          <span className={styles.badge}>{ev.source}</span>
                          <strong>{ev.event_name}</strong>
                          {ev.duration_ms !== null && (
                            <span className={styles.auditCode}>{ev.duration_ms}ms</span>
                          )}
                        </div>
                        <p className={styles.rowMeta}>
                          {ev.route_or_job ? `${ev.route_or_job} · ` : ""}
                          {ev.error_type ? `${ev.error_type} · ` : ""}
                          {ev.message || "Không có ghi chú"} · {formatTime(ev.created_at)}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {data.recent_events.length > 0 ? (
              <ul className={styles.list}>
                {data.recent_events.slice(0, 30).map((ev) => (
                  <li className={styles.row} key={ev.id}>
                    <div className={styles.rowMain}>
                      <div className={styles.rowTitle}>
                        <span className={styles.badge} data-tone={severityTone(ev.severity)}>
                          {ev.severity}
                        </span>
                        <span className={styles.badge}>{ev.source}</span>
                        <strong>{ev.event_name}</strong>
                        {ev.flag_key && <span className={styles.auditCode}>{ev.flag_key}</span>}
                      </div>
                      <p className={styles.rowMeta}>
                        {ev.route_or_job ? `${ev.route_or_job} · ` : ""}
                        {ev.error_type ? `${ev.error_type} · ` : ""}
                        {ev.message}
                        {ev.trace_id && (
                          <>
                            {" · "}
                            <button
                              type="button"
                              className={styles.traceLinkButton}
                              onClick={() => void lookupTrace(ev.trace_id)}
                            >
                              trace: {ev.trace_id.slice(0, 12)}...
                            </button>
                          </>
                        )}
                      </p>
                    </div>
                    <p className={styles.rowMeta}>{formatTime(ev.created_at)}</p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className={styles.empty}>Chưa ghi nhận sự kiện lỗi hoặc cảnh báo trong khung thời gian này.</p>
            )}
          </div>
        </>
      )}
    </section>
  );
}
