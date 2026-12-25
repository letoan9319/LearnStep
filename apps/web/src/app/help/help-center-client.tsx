"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import {
  FAQ_CATEGORIES,
  searchFaqItems,
  type FaqCategoryId,
} from "@/core/help-center";
import styles from "./help.module.css";

const categoryLabelMap = new Map<string, string>(
  FAQ_CATEGORIES.map((item) => [item.id, item.label]),
);

export function HelpCenterClient() {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<FaqCategoryId>("all");
  const [votes, setVotes] = useState<Record<string, "yes" | "no">>({});

  const results = useMemo(
    () => searchFaqItems(query, category),
    [query, category],
  );

  return (
    <>
      <section className={styles.hero} aria-labelledby="help-center-title">
        <span className="eyebrow">TRUNG TÂM TRỢ GIÚP &amp; CÂU HỎI THƯỜNG GẶP</span>
        <h1 id="help-center-title">Bạn đang cần hỗ trợ điều gì?</h1>
        <p>
          Tìm nhanh hướng dẫn sử dụng tài liệu, chế độ Socratic, hạn mức AI, quyền riêng tư và cách xử lý khi gặp lỗi trên LearnStep.
        </p>
        <div className={styles.searchRow}>
          <label className="sr-only" htmlFor="faq-search-input">
            Tìm kiếm câu hỏi thường gặp
          </label>
          <input
            id="faq-search-input"
            type="search"
            className={styles.searchInput}
            placeholder="Nhập từ khóa (ví dụ: hạn mức, OCR, Socratic, FSRS, báo lỗi)..."
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            maxLength={120}
          />
          {query && (
            <button
              type="button"
              className="button secondary small"
              onClick={() => setQuery("")}
            >
              Xóa từ khóa
            </button>
          )}
        </div>
        <div className={styles.categories} role="tablist" aria-label="Lọc câu hỏi theo chủ đề">
          {FAQ_CATEGORIES.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={category === item.id}
              className={styles.categoryTab}
              data-active={category === item.id}
              onClick={() => setCategory(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </section>

      <section aria-label="Danh sách câu hỏi thường gặp">
        {results.length === 0 ? (
          <div className={styles.emptyCard}>
            <strong>Không tìm thấy câu hỏi phù hợp với “{query}”.</strong>
            <p>
              Hãy thử từ khóa ngắn hơn, chuyển về “Tất cả chủ đề”, hoặc gửi trực tiếp phản hồi và báo lỗi cho đội ngũ LearnStep.
            </p>
            <div className={styles.ctaActions}>
              <button
                type="button"
                className="button secondary small"
                onClick={() => {
                  setQuery("");
                  setCategory("all");
                }}
              >
                Xem toàn bộ FAQ
              </button>
              <Link className="button small" href="/study?support=bug" prefetch={false}>
                Gửi báo lỗi / Góp ý
              </Link>
            </div>
          </div>
        ) : (
          <div className={styles.faqList}>
            {results.map((item, idx) => {
              const vote = votes[item.id];
              return (
                <details
                  key={item.id}
                  className={styles.faqItem}
                  open={Boolean(query.trim()) || idx === 0}
                >
                  <summary className={styles.faqSummary}>
                    <span>{item.question}</span>
                    <span className={styles.faqCategoryBadge}>
                      {categoryLabelMap.get(item.category) ?? item.category}
                    </span>
                  </summary>
                  <div className={styles.faqBody}>
                    <p>{item.answer}</p>
                    <div className={styles.faqFooter}>
                      <div className={styles.helpfulRow}>
                        <span>Thông tin này có hữu ích không?</span>
                        <button
                          type="button"
                          className={styles.helpfulBtn}
                          data-selected={vote === "yes"}
                          onClick={() =>
                            setVotes((prev) => ({ ...prev, [item.id]: "yes" }))
                          }
                        >
                          Có
                        </button>
                        <button
                          type="button"
                          className={styles.helpfulBtn}
                          data-selected={vote === "no"}
                          onClick={() =>
                            setVotes((prev) => ({ ...prev, [item.id]: "no" }))
                          }
                        >
                          Chưa giải quyết được
                        </button>
                        {vote === "yes" && <span>Cảm ơn phản hồi của bạn.</span>}
                        {vote === "no" && (
                          <Link className="text-link" href="/study?support=bug" prefetch={false}>
                            Gửi báo lỗi chi tiết
                          </Link>
                        )}
                      </div>
                      {item.actionHref && item.actionLabel && (
                        <Link
                          className="text-link"
                          href={item.actionHref}
                          prefetch={false}
                        >
                          {item.actionLabel}
                        </Link>
                      )}
                    </div>
                  </div>
                </details>
              );
            })}
          </div>
        )}
      </section>

      <section className={styles.ctaCard} aria-labelledby="help-escalation-heading">
        <div>
          <h2 id="help-escalation-heading">Vẫn gặp sự cố hoặc muốn góp ý tính năng mới?</h2>
          <p>
            Đăng nhập vào góc học tập để gửi Báo lỗi kèm mã truy vết tự động (trace_id), theo dõi tiến độ xử lý phiếu hỗ trợ, hoặc kiểm tra tình trạng hoạt động của hệ thống.
          </p>
        </div>
        <div className={styles.ctaActions}>
          <Link className="button small" href="/study?support=bug" prefetch={false}>
            Gửi báo lỗi / Góp ý
          </Link>
          <Link className="button secondary small" href="/status" prefetch={false}>
            Xem trạng thái hệ thống
          </Link>
        </div>
      </section>
    </>
  );
}
