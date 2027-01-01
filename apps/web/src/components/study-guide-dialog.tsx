"use client";

import Image from "next/image";
import Link from "next/link";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { guideTopicIds, guideTopics, welcomeCards, type GuideTopic } from "@/core/study-guide";
import { useBackLayer } from "./back-layer";
import { BACK_LEVEL } from "@/core/back-stack";
import styles from "./study-guide-dialog.module.css";

export type StudyGuideMode = "welcome" | "guide";

function Illustration({ topic }: { topic: GuideTopic }) {
  return <Image className={styles.illustration} src={`/illustrations/guide/${guideTopics[topic].art}.webp`}
    width={480} height={320} alt="" unoptimized />;
}

export function StudyGuideDialog({ mode, onClose, onOpenFullGuide, onNavigate, onOpenSupport }: {
  mode: StudyGuideMode;
  onClose: () => void;
  onOpenFullGuide: () => void;
  onNavigate: (topic: GuideTopic) => void;
  onOpenSupport?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const article = useRef<HTMLElement>(null);
  const [step, setStep] = useState(0);
  const [topic, setTopic] = useState<GuideTopic>("study");
  const titleId = useId();
  const topicSelectId = useId();
  const welcome = mode === "welcome";
  const card = welcomeCards[step];
  const detail = guideTopics[topic];
  const finalStep = step === welcomeCards.length - 1;

  useLayoutEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => { node?.close(); };
  }, []);

  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [mode, step]);

  useBackLayer(true, BACK_LEVEL.dialog, onClose);

  function chooseTopic(next: GuideTopic) {
    setTopic(next);
    if (article.current) article.current.scrollTop = 0;
  }

  return (
    <dialog ref={dialog} className={styles.dialog} data-mode={mode} aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <div className={styles.frame}>
        <header className={styles.header}>
          <div>
            {welcome && <p className={styles.counter}>Bước {step + 1} / {welcomeCards.length}</p>}
            <h2 id={titleId} ref={heading} tabIndex={-1}>{welcome ? card.title : "Hướng dẫn sử dụng"}</h2>
          </div>
          {!welcome && <button type="button" className={styles.secondary} onClick={onClose}>Đóng</button>}
        </header>

        {welcome ? <>
          <div className={styles.welcomeBody} key={card.topic}>
            <Illustration topic={card.topic} />
            <p>{guideTopics[card.topic].intro}</p>
            <p className={styles.tryNext}>{card.tryNext}</p>
          </div>
          <footer className={styles.footer}>
            <button type="button" className={styles.quiet} onClick={onClose}>Bỏ qua</button>
            <div className={styles.actions}>
              {step > 0 && <button type="button" className={styles.secondary}
                onClick={() => setStep(step - 1)}>Quay lại</button>}
              {finalStep && <button type="button" className={styles.secondary}
                onClick={onOpenFullGuide}>Xem hướng dẫn đầy đủ</button>}
              <button type="button" className={styles.primary}
                onClick={finalStep ? onClose : () => setStep(step + 1)}>{finalStep ? "Bắt đầu học" : "Tiếp theo"}</button>
            </div>
          </footer>
        </> : <div className={styles.guideLayout}>
          <nav className={styles.contents} aria-label="Mục lục hướng dẫn">
            {guideTopicIds.map((id) => <button type="button" key={id} aria-current={topic === id ? "true" : undefined}
              onClick={() => chooseTopic(id)}>{guideTopics[id].title}</button>)}
          </nav>
          <div className={styles.mobileContents}>
            <label htmlFor={topicSelectId}>Chủ đề</label>
            <select id={topicSelectId} value={topic} onChange={(event) => chooseTopic(event.target.value as GuideTopic)}>
              {guideTopicIds.map((id) => <option value={id} key={id}>{guideTopics[id].title}</option>)}
            </select>
          </div>
          <article className={styles.topic} ref={article} aria-label={detail.title} tabIndex={0}>
            <div className={styles.hero}>
              <div><h3>{detail.title}</h3><p>{detail.intro}</p></div>
              <Illustration topic={topic} />
            </div>
            <ol className={styles.steps}>
              {detail.steps.map((instruction) => <li key={instruction}>{instruction}</li>)}
            </ol>
            {topic === "settings" && <section className={styles.motionHelp}>
              <h4>Hiệu ứng chuyển động trên Windows 11</h4>
              <p>Nếu muốn xem robot bay và các hiệu ứng trong LearnStep, bạn có thể bật hiệu ứng hoạt hình của Windows.</p>
              <ol>
                <li>Nhấn <kbd>Win</kbd> + <kbd>I</kbd> để mở <strong>Cài đặt (Settings)</strong>.</li>
                <li>Vào <strong>Trợ năng (Accessibility)</strong>, rồi chọn <strong>Hiệu ứng hình ảnh (Visual effects)</strong>.</li>
                <li>Bật <strong>Hiệu ứng hoạt hình (Animation effects)</strong> và quay lại phiên chat mới.</li>
              </ol>
              <p>Nếu bạn thích giao diện ít chuyển động, cứ giữ tùy chọn này tắt. Trợ giảng vẫn sử dụng được.</p>
              <a href="https://support.microsoft.com/en-gb/accessibility/windows/make-it-easier-to-focus-on-tasks"
                target="_blank" rel="noreferrer">Xem hướng dẫn của Microsoft (mở tab mới)</a>
            </section>}
            <div className={styles.actions}>
              <button type="button" className={styles.primary} onClick={() => onNavigate(topic)}>{detail.action}</button>
              {onOpenSupport && (
                <button type="button" className={styles.secondary} onClick={() => { onClose(); onOpenSupport(); }}>
                  Hỗ trợ &amp; Góp ý
                </button>
              )}
              <Link className={styles.secondary} href="/help" prefetch={false} onClick={onClose}>
                Trung tâm trợ giúp
              </Link>
            </div>
          </article>
        </div>}
      </div>
    </dialog>
  );
}
