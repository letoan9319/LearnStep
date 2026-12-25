"use client";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="vi">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "grid",
          placeItems: "center",
          padding: "24px",
          background: "#f7f9f5",
          color: "#3c3c3c",
          fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, sans-serif",
          lineHeight: 1.6,
        }}
      >
        <main
          role="alert"
          style={{
            width: "min(540px, 100%)",
            background: "#ffffff",
            border: "2px solid #e1e6dc",
            borderRadius: "20px",
            padding: "28px",
            display: "grid",
            gap: "14px",
          }}
        >
          <span style={{ fontSize: "12px", fontWeight: 700, color: "#626b5d" }}>
            LEARNSTEP · SỰ CỐ HỆ THỐNG
          </span>
          <h1 style={{ margin: 0, fontSize: "26px" }}>
            Không thể tải ứng dụng lúc này.
          </h1>
          <p style={{ margin: 0, color: "#626b5d" }}>
            Vui lòng thử tải lại trang. Nếu sự cố tiếp tục xảy ra, hãy kiểm tra trang trạng thái hệ thống hoặc quay lại sau ít phút.
          </p>
          {error?.digest && (
            <p style={{ margin: 0, fontSize: "13px", fontFamily: "monospace" }}>
              Mã sự cố: {error.digest}
            </p>
          )}
          <div style={{ display: "flex", flexWrap: "wrap", gap: "10px", marginTop: "6px" }}>
            <button
              type="button"
              onClick={() => reset()}
              style={{
                padding: "10px 16px",
                borderRadius: "10px",
                border: "2px solid #367c00",
                background: "#58cc02",
                color: "#253814",
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              Thử tải lại
            </button>
            <a
              href="/status"
              style={{
                padding: "10px 16px",
                borderRadius: "10px",
                border: "2px solid #cbd6c1",
                background: "#ffffff",
                color: "#3c3c3c",
                fontWeight: 700,
                textDecoration: "none",
              }}
            >
              Trạng thái hệ thống
            </a>
            <a
              href="/"
              style={{
                padding: "10px 16px",
                borderRadius: "10px",
                border: "2px solid #cbd6c1",
                background: "#ffffff",
                color: "#3c3c3c",
                fontWeight: 700,
                textDecoration: "none",
              }}
            >
              Về trang chủ
            </a>
          </div>
        </main>
      </body>
    </html>
  );
}
