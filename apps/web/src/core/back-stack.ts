// Lets the phone Back button close the top layer (drawer, dialog, sub page) instead of leaving the app.
// Each open layer owns one browser history entry, and the entry's state stores how many layers are open.

export const BACK_DEPTH_KEY = "lsBackDepth";
export const BACK_NAVIGATION_MEDIA = "(max-width: 760px), (display-mode: standalone)";

// A higher level sits above a lower one, whatever order React mounts them in.
export const BACK_LEVEL = { view: 0, panel: 1, page: 2, subpage: 3, drawer: 4, dialog: 5 } as const;
export type BackLevel = (typeof BACK_LEVEL)[keyof typeof BACK_LEVEL];

export type BackHost = {
  enabled: () => boolean;
  depth: () => number;
  push: (depth: number) => void;
  go: (delta: number) => void;
  later: (run: () => void, ms: number) => void;
};

type Layer = { level: number; close: () => void };

export function createBackStack(host: BackHost) {
  const layers: Layer[] = [];
  let scheduled = false;
  let travel = 0;
  let travelling = false;

  function sync() {
    scheduled = false;
    if (travelling || !host.enabled()) return;
    const difference = layers.length - host.depth();
    for (let step = 0; step < difference; step += 1) host.push(host.depth() + 1);
    if (difference < 0) {
      travelling = true;
      const id = ++travel;
      host.go(difference);
      // A browser may drop the jump; do not stay blocked when its event never arrives.
      host.later(() => {
        if (travelling && travel === id) travelling = false;
      }, 1000);
    }
  }
  function schedule(ms = 0) {
    if (scheduled) return;
    scheduled = true;
    host.later(sync, ms);
  }

  return {
    open(level: number, close: () => void) {
      const layer: Layer = { level, close };
      const above = layers.findIndex((item) => item.level > level);
      layers.splice(above < 0 ? layers.length : above, 0, layer);
      schedule();
      return () => {
        const index = layers.indexOf(layer);
        if (index >= 0) layers.splice(index, 1);
        schedule();
      };
    },
    // Call on every popstate event.
    popped() {
      if (travelling) {
        travelling = false;
        schedule();
        return;
      }
      const closing = layers.length - host.depth();
      if (closing > 0) for (const layer of layers.slice(-closing).reverse()) layer.close();
      // A layer that refuses to close (for example while saving) gets its history entry back.
      schedule(250);
    },
  };
}

export function readBackDepth(state: unknown): number {
  const value = (state as Record<string, unknown> | null)?.[BACK_DEPTH_KEY];
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : 0;
}

// Use as the state argument of history.replaceState so the open layers stay known.
export function keepBackDepth(): Record<string, number> {
  return { [BACK_DEPTH_KEY]: readBackDepth(window.history.state) };
}
