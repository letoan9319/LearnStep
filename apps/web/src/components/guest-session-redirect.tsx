"use client";

import { useEffect } from "react";
import { browserClient, isConfigured } from "@/core/supabase-browser";

/**
 * Guards static guest routes (/ and /auth) against stale Next.js history entries
 * or browser back-forward cache restores when the visitor still holds an active
 * authenticated session.
 */
export function GuestSessionRedirect({
  disabled = false,
  destination = "/study",
}: {
  disabled?: boolean;
  destination?: string;
}) {
  useEffect(() => {
    if (disabled || !isConfigured) return;
    if (typeof window !== "undefined" && window.location.hash.includes("type=recovery")) {
      return;
    }

    let cancelled = false;
    const db = browserClient();

    async function redirectIfSignedIn() {
      try {
        const {
          data: { session },
        } = await db.auth.getSession();
        if (!session || cancelled) return;
        const {
          data: { user },
        } = await db.auth.getUser();
        if (user && !cancelled) {
          window.location.replace(destination);
        }
      } catch {
        // Ignore transient browser storage or network errors on guest pages.
      }
    }

    void redirectIfSignedIn();

    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        void redirectIfSignedIn();
      }
    };
    window.addEventListener("pageshow", onPageShow);

    return () => {
      cancelled = true;
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [disabled, destination]);

  return null;
}
