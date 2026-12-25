import Link from "next/link";
import type { Metadata } from "next";
import { Brand } from "@/components/brand";
import { ThemeToggle } from "@/components/theme-provider";
import { HelpCenterClient } from "./help-center-client";
import styles from "./help.module.css";

export const metadata: Metadata = {
  title: "Trung tâm trợ giúp",
  description:
    "Câu hỏi thường gặp về tải tài liệu, trợ giảng AI, thẻ ghi nhớ, số lượt hỏi mỗi ngày và cách gửi phản hồi trên LearnStep.",
};

export default function HelpPage() {
  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <Brand />
          <nav className={styles.nav} aria-label="Điều hướng trung tâm trợ giúp">
            <Link className={styles.navLink} href="/" prefetch={false}>
              Trang chủ
            </Link>
            <Link className={styles.navLink} href="/status" prefetch={false}>
              Trạng thái hệ thống
            </Link>
            <Link className={styles.navLink} href="/terms" prefetch={false}>
              Điều khoản
            </Link>
            <Link className="button small" href="/study" prefetch={false}>
              Vào góc học tập
            </Link>
            <ThemeToggle />
          </nav>
        </div>
      </header>
      <main className={styles.content}>
        <HelpCenterClient />
      </main>
    </div>
  );
}
