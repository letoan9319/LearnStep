import Link from "next/link";
import type { Metadata } from "next";
import { Brand } from "@/components/brand";
import { ThemeToggle } from "@/components/theme-provider";
import { getPublicSystemStatus } from "@/core/public-status";
import { StatusClient } from "./status-client";
import styles from "./status.module.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Trạng thái hệ thống",
  description:
    "Theo dõi tình trạng hoạt động của Trợ giảng AI, xử lý tài liệu OCR, lưu trữ và các thông báo bảo trì của LearnStep.",
};

export default async function StatusPage() {
  const initialStatus = await getPublicSystemStatus();

  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <Brand />
          <nav className={styles.nav} aria-label="Điều hướng trạng thái hệ thống">
            <Link className={styles.navLink} href="/" prefetch={false}>
              Trang chủ
            </Link>
            <Link className={styles.navLink} href="/help" prefetch={false}>
              Trợ giúp &amp; FAQ
            </Link>
            <Link className="button small" href="/study" prefetch={false}>
              Vào góc học tập
            </Link>
            <ThemeToggle />
          </nav>
        </div>
      </header>
      <main className={styles.content}>
        <StatusClient initialStatus={initialStatus} />
      </main>
    </div>
  );
}
