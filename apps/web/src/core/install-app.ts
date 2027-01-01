// The browser offers installation once, early; keep the offer until the learner opens the menu.
export type InstallMode = "prompt" | "ios" | null;
type InstallPromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };

let offer: InstallPromptEvent | null = null;
let watching = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

export function isAppleTouchDevice(userAgent: string, platform: string, touchPoints: number): boolean {
  // iPadOS reports itself as a Mac, so check for a touch screen too.
  return /iPhone|iPad|iPod/i.test(userAgent) || (platform === "MacIntel" && touchPoints > 1);
}

export function watchInstallOffer() {
  if (watching) return;
  watching = true;
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    offer = event as InstallPromptEvent;
    notify();
  });
  window.addEventListener("appinstalled", () => {
    offer = null;
    notify();
  });
}

export function subscribeInstallMode(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function installMode(): InstallMode {
  const standalone = window.matchMedia("(display-mode: standalone)").matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  if (standalone) return null;
  if (offer) return "prompt";
  return isAppleTouchDevice(navigator.userAgent, navigator.platform, navigator.maxTouchPoints) ? "ios" : null;
}

export async function promptInstall() {
  const current = offer;
  if (!current) return;
  offer = null;
  notify();
  await current.prompt();
}
