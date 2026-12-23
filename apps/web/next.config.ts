import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import type { NextConfig } from "next";

function loadRootEnvFallback() {
  if (process.env.VERCEL || process.env.LEARNSTEP_SKIP_ROOT_ENV === "1") return;
  const rootEnvPath = fileURLToPath(new URL("../../.env", import.meta.url));
  if (!existsSync(rootEnvPath)) return;
  const parsed = parseEnv(readFileSync(rootEnvPath, "utf8"));
  for (const [key, value] of Object.entries(parsed)) {
    if (process.env[key] === undefined && value !== undefined) {
      process.env[key] = value;
    }
  }
}

loadRootEnvFallback();

const config: NextConfig = {
  devIndicators: false,
  poweredByHeader: false,
  // Proxy clones request bodies. Group image requests bypass it and enforce their own limit.
  experimental: { proxyClientMaxBodySize: "16kb" },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          {
            key: "Content-Security-Policy",
            value: "object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
        ],
      },
      {
        source: "/auth/confirm",
        headers: [{ key: "Referrer-Policy", value: "strict-origin" }],
      },
    ];
  },
};
export default config;
