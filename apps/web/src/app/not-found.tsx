import Link from "next/link";
import styles from "./system-pages.module.css";

export default function NotFound() {
  return (
    <main className={styles.shell}>
      <section className={styles.card} aria-labelledby="not-found-heading">
        <span className="eyebrow">404 · KHÔNG TÌM THẤY TRANG</span>
        <h1 id="not-found-heading">Đường dẫn bạn mở không tồn tại.</h1>
        <p>
          Trang có thể đã được di chuyển, tài liệu đã bị xóa, hoặc bạn chưa có quyền truy cập mục này.
        </p>
        <div className={styles.actions}>
          <Link className="button small" href="/study" prefetch={false}>
            Về góc học tập
          </Link>
          <Link className="button secondary small" href="/help" prefetch={false}>
            Trung tâm trợ giúp
          </Link>
          <Link className="button secondary small" href="/status" prefetch={false}>
            Trạng thái hệ thống
          </Link>
          <Link className="button secondary small" href="/" prefetch={false}>
            Trang chủ
          </Link>
        </div>
      </section>
    </main>
  );
}
