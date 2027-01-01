"use client";

import { createContext, useContext, useEffect, useRef } from "react";
import {
  BACK_DEPTH_KEY,
  BACK_NAVIGATION_MEDIA,
  createBackStack,
  readBackDepth,
  type BackLevel,
} from "@/core/back-stack";

let shared: ReturnType<typeof createBackStack> | null = null;

function backStack() {
  if (shared) return shared;
  const stack = createBackStack({
    enabled: () => window.matchMedia(BACK_NAVIGATION_MEDIA).matches,
    depth: () => readBackDepth(window.history.state),
    push: (depth) => window.history.pushState({ [BACK_DEPTH_KEY]: depth }, ""),
    go: (delta) => window.history.go(delta),
    later: (run, ms) => { window.setTimeout(run, ms); },
  });
  window.addEventListener("popstate", () => stack.popped());
  shared = stack;
  return stack;
}

// Layers inside a view that stays mounted while hidden must not react to Back.
const VisibleContext = createContext(true);

export function BackLayerScope({ visible, children }: { visible: boolean; children: React.ReactNode }) {
  return <VisibleContext.Provider value={visible}>{children}</VisibleContext.Provider>;
}

export function useBackLayer(active: boolean, level: BackLevel, close: () => void) {
  const open = useContext(VisibleContext) && active;
  const latest = useRef(close);
  useEffect(() => {
    latest.current = close;
  });
  useEffect(() => {
    if (!open) return;
    return backStack().open(level, () => latest.current());
  }, [open, level]);
}
