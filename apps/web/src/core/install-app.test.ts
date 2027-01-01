import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import manifest from "@/app/manifest";
import { config as proxyConfig } from "@/proxy";
import { isAppleTouchDevice } from "./install-app";

const publicFile = (path: string) => fileURLToPath(new URL(`../../public${path}`, import.meta.url));

describe("installable app", () => {
  it("recognizes iPhone and iPad but not a Mac or Android phone", () => {
    expect(isAppleTouchDevice("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", "iPhone", 5)).toBe(true);
    expect(isAppleTouchDevice("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "MacIntel", 5)).toBe(true);
    expect(isAppleTouchDevice("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "MacIntel", 0)).toBe(false);
    expect(isAppleTouchDevice("Mozilla/5.0 (Linux; Android 15)", "Linux armv8l", 5)).toBe(false);
  });

  it("ships every icon in the manifest at its declared size", () => {
    const icons = manifest().icons ?? [];
    expect(icons.map((icon) => icon.purpose)).toContain("maskable");
    for (const icon of icons) {
      const png = readFileSync(publicFile(icon.src));
      expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(icon.sizes);
    }
    expect(statSync(publicFile("/offline.html")).size).toBeGreaterThan(0);
  });

  it("serves app files without a session check", () => {
    const matcher = new RegExp(`^${proxyConfig.matcher[0]}$`);
    for (const path of ["/sw.js", "/offline.html", "/manifest.webmanifest", "/icons/icon-192.png"])
      expect(matcher.test(path)).toBe(false);
    expect(matcher.test("/study")).toBe(true);
  });

  it("keeps private data out of the service worker cache", () => {
    const worker = readFileSync(publicFile("/sw.js"), "utf8");
    expect(worker).not.toMatch(/cache\.put|\.add\(/);
    expect(worker).toContain('const FILES = [OFFLINE_PAGE, "/icons/icon-192.png"];');
  });
});
