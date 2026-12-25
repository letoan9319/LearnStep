import Link from "next/link";
import type { Metadata } from "next";
import { Brand } from "@/components/brand";
import { ThemeToggle } from "@/components/theme-provider";
import {
  LEARNING_CONSENT_SECTIONS,
  LEARNING_CONSENT_VERSION,
} from "@/core/learning-consent";
import styles from "./terms.module.css";

export const metadata: Metadata = {
  title: "Điều khoản sử dụng & Dữ liệu học tập",
  description:
    "Điều khoản sử dụng LearnStep và cam kết minh bạch về thu thập dữ liệu quá trình học chỉ nhằm tối ưu trải nghiệm và hiệu quả học tập.",
};

export default function TermsPage() {
  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <Brand />
          <nav className={styles.nav} aria-label="Điều hướng điều khoản sử dụng">
            <Link className={styles.navLink} href="/" prefetch={false}>
              Trang chủ
            </Link>
            <Link className={styles.navLink} href="/help" prefetch={false}>
              Trợ giúp &amp; FAQ
            </Link>
            <Link className={styles.navLink} href="/status" prefetch={false}>
              Trạng thái hệ thống
            </Link>
            <Link className="button small" href="/study" prefetch={false}>
              Vào góc học tập
            </Link>
            <ThemeToggle />
          </nav>
        </div>
      </header>

      <main className={styles.content}>
        <section className={styles.hero} aria-labelledby="terms-heading">
          <span className="eyebrow">
            ĐIỀU KHOẢN SỬ DỤNG &amp; QUYỀN RIÊNG TƯ HỌC TẬP · PHIÊN BẢN {LEARNING_CONSENT_VERSION}
          </span>
          <h1 id="terms-heading">Điều khoản sử dụng và dữ liệu cá nhân hóa học tập</h1>
          <p className={styles.meta}>
            LearnStep được xây dựng theo nguyên tắc Privacy-by-Design: dữ liệu quá trình học tập của bạn chỉ được thu thập khi bạn chủ động đồng ý và chỉ nhằm duy nhất mục đích cá nhân hóa lộ trình, giúp bạn học chắc và hiệu quả hơn.
          </p>
        </section>

        {LEARNING_CONSENT_SECTIONS.map((section) => (
          <section
            key={section.id}
            className={styles.card}
            aria-labelledby={`terms-${section.id}`}
          >
            <h2 id={`terms-${section.id}`}>{section.title}</h2>
            <ul className={styles.list}>
              {section.points.map((point) => (
                <li key={point}>{point}</li>
              ))}
            </ul>
          </section>
        ))}

        <section className={styles.card} aria-labelledby="terms-usage-rules">
          <h2 id="terms-usage-rules">4. Quy tắc sử dụng dịch vụ LearnStep</h2>
          <ul className={styles.list}>
            <li>
              Trợ giảng AI trên LearnStep hỗ trợ giải thích từng bước và đối chiếu giáo trình nhưng vẫn có thể sai sót; bạn luôn nên đối chiếu kết quả với tài liệu gốc và giảng viên.
            </li>
            <li>
              Tài liệu cá nhân do bạn tải lên chỉ thuộc quyền sở hữu của tài khoản bạn (trừ khi bạn chủ động chia sẻ vào nhóm học). Không tải lên nội dung vi phạm pháp luật hoặc dữ liệu nhạy cảm không liên quan đến học tập.
            </li>
            <li>
              Các bài kiểm tra theo tiến trình áp dụng mốc thời gian cố định nhằm phản ánh đúng năng lực nắm bài; chế độ Tự học giữ thời gian linh hoạt theo nhu cầu ôn tập riêng của bạn.
            </li>
          </ul>
          <div className={styles.actions}>
            <Link className="button small" href="/study" prefetch={false}>
              Quay lại góc học tập
            </Link>
            <Link className="button secondary small" href="/help" prefetch={false}>
              Xem Trung tâm trợ giúp
            </Link>
          </div>
        </section>
      </main>
    </div>
  );
}
