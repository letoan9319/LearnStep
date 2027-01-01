"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { installMode, promptInstall, subscribeInstallMode, watchInstallOffer } from "@/core/install-app";
import { StudyModal } from "./study-modal";

// Mounted once in the root layout.
export function AppSetup() {
  useEffect(() => {
    watchInstallOffer();
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch(() => {
      // The site works without the offline page, for example in a private window.
    });
  }, []);
  return null;
}

export function InstallAppButton({ className }: { className?: string }) {
  const mode = useSyncExternalStore(subscribeInstallMode, installMode, () => null);
  const [guideOpen, setGuideOpen] = useState(false);
  if (!mode) return null;
  return (
    <>
      <button type="button" className={className} onClick={() => {
        if (mode === "ios") setGuideOpen(true);
        else void promptInstall().catch(() => undefined);
      }}>Cài ứng dụng</button>
      <StudyModal open={guideOpen} onClose={() => setGuideOpen(false)} title="Cài LearnStep trên iPhone, iPad" size="sm">
        <ol style={{ listStyle: "decimal", paddingInlineStart: 22 }}>
          <li>Mở trang này bằng Safari.</li>
          <li>Bấm nút Chia sẻ trên thanh công cụ.</li>
          <li>Chọn Thêm vào Màn hình chính, rồi bấm Thêm.</li>
        </ol>
        <p>Lần đầu mở ứng dụng, bạn cần đăng nhập lại một lần.</p>
      </StudyModal>
    </>
  );
}
