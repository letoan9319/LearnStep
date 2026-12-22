import type { EmailOtpType } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { isExpiredAuthError } from "@/core/auth-flow";
import { sessionClient } from "@/core/supabase-server";

const ALLOWED_TYPES = new Set(["signup", "recovery", "email"]);

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function redirectNoStore(
  destination: string,
  requestUrl: string,
  status: 302 | 303 | 307 = 307,
): NextResponse {
  const response = NextResponse.redirect(new URL(destination, requestUrl), status);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

function isSameOriginPost(request: NextRequest): boolean {
  const url = new URL(request.url);
  let expectedOrigin = url.origin;
  const host = request.headers.get("host");
  if (host !== null) {
    if (!host || /[\s/\\?#@]/.test(host)) return false;
    try {
      expectedOrigin = new URL(`${url.protocol}//${host}`).origin;
    } catch {
      return false;
    }
  }
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && !["same-origin", "none"].includes(site)) {
    return false;
  }
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== expectedOrigin) {
    return false;
  }
  const referer = request.headers.get("referer");
  if (origin === null && referer !== null) {
    try {
      if (new URL(referer).origin !== expectedOrigin) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Render an explicit confirmation button on GET so email link scanners and
 * prefetchers cannot consume the single-use OTP token before the user clicks.
 */
export async function GET(request: NextRequest) {
  const hash = request.nextUrl.searchParams.get("token_hash")?.trim() || "";
  const type = request.nextUrl.searchParams.get("type")?.trim() || "";
  if (!hash || hash.length > 512 || !ALLOWED_TYPES.has(type)) {
    return redirectNoStore("/auth?error=verification", request.url);
  }

  const isRecovery = type === "recovery";
  const title = isRecovery
    ? "Xác nhận đặt lại mật khẩu"
    : "Xác nhận địa chỉ email";
  const description = isRecovery
    ? "Nhấn nút bên dưới để mở trang đặt mật khẩu mới cho tài khoản LearnStep của bạn."
    : "Nhấn nút bên dưới để hoàn tất xác nhận địa chỉ email tài khoản LearnStep của bạn.";
  const buttonLabel = isRecovery
    ? "Tiếp tục đặt lại mật khẩu"
    : "Xác nhận email";

  const html = `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="referrer" content="no-referrer" />
  <title>${escapeHtml(title)} | LearnStep</title>
  <style>
    :root { color-scheme: light dark; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; min-height: 100vh; display: grid; place-items: center; background: #f6f7f5; color: #1a1f1c; padding: 24px; }
    @media (prefers-color-scheme: dark) {
      body { background: #121614; color: #eef2ee; }
      .card { background: #1a201d; border-color: #2b3530; }
      .muted { color: #aeb9b2; }
    }
    .card { max-width: 440px; width: 100%; background: #ffffff; border: 1px solid #dde3df; border-radius: 16px; padding: 28px; box-sizing: border-box; }
    h1 { margin: 0 0 12px; font-size: 1.35rem; line-height: 1.3; }
    .muted { margin: 0 0 22px; color: #526058; line-height: 1.55; font-size: 0.96rem; }
    button { width: 100%; border: 0; border-radius: 10px; padding: 12px 18px; font-size: 0.98rem; font-weight: 600; background: #1f6f54; color: #ffffff; cursor: pointer; }
    button:hover { background: #185943; }
  </style>
</head>
<body>
  <main class="card">
    <h1>${escapeHtml(title)}</h1>
    <p class="muted">${escapeHtml(description)}</p>
    <form method="POST" action="/auth/confirm">
      <input type="hidden" name="token_hash" value="${escapeHtml(hash)}" />
      <input type="hidden" name="type" value="${escapeHtml(type)}" />
      <button type="submit">${escapeHtml(buttonLabel)}</button>
    </form>
  </main>
</body>
</html>`;

  return new NextResponse(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}

export async function POST(request: NextRequest) {
  if (!isSameOriginPost(request)) {
    return NextResponse.json(
      { error: "Nguồn yêu cầu không hợp lệ." },
      { status: 403, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  let hash = "";
  let type = "";
  try {
    const form = await request.formData();
    hash = String(form.get("token_hash") ?? "").trim();
    type = String(form.get("type") ?? "").trim();
  } catch {
    return redirectNoStore("/auth?error=verification", request.url, 303);
  }

  if (hash && hash.length <= 512 && ALLOWED_TYPES.has(type)) {
    const db = await sessionClient(false, true);
    const { error } = await db.auth.verifyOtp({
      token_hash: hash,
      type: type as EmailOtpType,
    });
    if (!error) {
      return redirectNoStore(
        type === "recovery" ? "/auth?mode=reset" : "/onboarding",
        request.url,
        303,
      );
    }
    if (isExpiredAuthError(error)) {
      return redirectNoStore("/auth?error=expired", request.url, 303);
    }
  }
  return redirectNoStore("/auth?error=verification", request.url, 303);
}
