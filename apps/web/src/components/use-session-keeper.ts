"use client";

import { useEffect } from "react";
import { browserClient, isConfigured } from "@/core/supabase-browser";

/**
 * Keeps the browser auth session refreshed ahead of JWT expiry via a single
 * shared auto-refresh loop while the workspace tab is visible, and redirects
 * cleanly if an explicit sign-out or revoked session triggers SIGNED_OUT.
 */
export function useSessionKeeper() {
  useEffect(() => {
    if (!isConfigured) return;
    const client = browserClient();

    const syncVisibility = () => {
      if (document.visibilityState === "visible") {
        void client.auth.startAutoRefresh();
      } else {
        void client.auth.stopAutoRefresh();
      }
    };

    syncVisibility();
    document.addEventListener("visibilitychange", syncVisibility);

    const {
      data: { subscription },
    } = client.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT") {
        window.location.replace("/auth");
      }
    });

    return () => {
      document.removeEventListener("visibilitychange", syncVisibility);
      subscription.unsubscribe();
      void client.auth.stopAutoRefresh();
    };
  }, []);
}
