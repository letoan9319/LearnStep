import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  exchange: vi.fn(),
  verify: vi.fn(),
  getUser: vi.fn(),
  cookiesToSet: [] as Array<{ name: string; value: string; options?: Record<string, unknown> }>,
  searchParams: new URLSearchParams(),
}));
vi.mock("@supabase/ssr", () => ({
  createServerClient: (
    _url: string,
    _key: string,
    config: { cookies: { setAll: (items: Array<{ name: string; value: string; options?: Record<string, unknown> }>) => void } },
  ) => ({
    auth: {
      getUser: async () => {
        if (mocks.cookiesToSet.length) {
          config.cookies.setAll(mocks.cookiesToSet);
        }
        return mocks.getUser();
      },
    },
  }),
}));
vi.mock("@/core/supabase-server", () => ({
  sessionClient: async () => ({
    auth: { exchangeCodeForSession: mocks.exchange, verifyOtp: mocks.verify },
  }),
}));
vi.mock("@/core/supabase-browser", () => ({
  isConfigured: true,
  browserClient: () => ({
    auth: {
      onAuthStateChange: () => ({
        data: { subscription: { unsubscribe: () => {} } },
      }),
    },
  }),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => mocks.searchParams,
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
}));

import { GET as callback } from "./callback/route";
import { GET as confirmGet, POST as confirmPost } from "./confirm/route";
import { config as proxyConfig, proxy } from "@/proxy";
import { AuthForm } from "@/components/auth-form";
import {
  authenticatedGuestRedirectPath,
  parseRecoveryOtpInput,
  PASSWORD_MISMATCH_MESSAGE,
  RECOVERY_OTP_INVALID_MESSAGE,
  RECOVERY_OTP_PLACEHOLDER,
  RECOVERY_OTP_SENT_NOTICE,
  resolveSignupOutcome,
  rootAuthRedirectPath,
  validatePasswordConfirmation,
} from "@/core/auth-flow";

function confirmFormPost(
  tokenHash: string,
  type: string,
  headers: Record<string, string> = {
    origin: "https://learnstep.example",
    "sec-fetch-site": "same-origin",
  },
) {
  const form = new FormData();
  form.set("token_hash", tokenHash);
  form.set("type", type);
  return new NextRequest("https://learnstep.example/auth/confirm", {
    method: "POST",
    body: form,
    headers,
  });
}

beforeEach(() => {
  mocks.exchange.mockReset();
  mocks.verify.mockReset();
  mocks.getUser.mockReset();
  mocks.exchange.mockResolvedValue({ data: { redirectType: null }, error: null });
  mocks.verify.mockResolvedValue({ error: null });
  mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
  mocks.cookiesToSet = [];
  mocks.searchParams = new URLSearchParams();
});

describe("verification and recovery destinations", () => {
  it("sends verified signups to username onboarding and rejects arbitrary redirect destinations", async () => {
    const response = await callback(
      new NextRequest(
        "https://learnstep.example/auth/callback?code=valid&next=https://other.example",
      ),
    );
    expect(response.headers.get("location")).toBe(
      "https://learnstep.example/onboarding",
    );
    expect(response.headers.get("cache-control")).toBe("private, no-store");

    // GET /auth/confirm renders a confirmation form without consuming the single-use OTP token.
    const getPage = await confirmGet(
      new NextRequest(
        "https://learnstep.example/auth/confirm?token_hash=valid&type=email",
      ),
    );
    expect(getPage.status).toBe(200);
    expect(getPage.headers.get("cache-control")).toBe("private, no-store");
    expect(getPage.headers.get("referrer-policy")).toBe("strict-origin");
    expect(mocks.verify).not.toHaveBeenCalled();
    const html = await getPage.text();
    expect(html).toContain('<meta name="referrer" content="strict-origin" />');
    expect(html).not.toContain('content="no-referrer"');
    expect(html).not.toContain('content="same-origin"');
    expect(html).toContain('method="POST"');
    expect(html).toContain('name="token_hash" value="valid"');

    // POST /auth/confirm consumes the token and redirects with 303 See Other.
    const postRes = await confirmPost(
      confirmFormPost("valid", "email", {
        origin: "https://learnstep.example",
        referer: "https://learnstep.example/",
        "sec-fetch-site": "same-origin",
      }),
    );
    expect(postRes.status).toBe(303);
    expect(postRes.headers.get("location")).toBe(
      "https://learnstep.example/onboarding",
    );
    expect(mocks.verify).toHaveBeenCalledWith({ token_hash: "valid", type: "email" });
  });

  it("blocks cross-site, null-origin, and headerless POST /auth/confirm submissions while allowing origin-only same-origin referer fallback", async () => {
    const blockedCases: Array<Record<string, string>> = [
      { origin: "https://evil.example", "sec-fetch-site": "cross-site" },
      { origin: "https://learnstep.example", "sec-fetch-site": "cross-site" },
      { origin: "https://learnstep.example", "sec-fetch-site": "same-site" },
      { origin: "null", "sec-fetch-site": "same-origin" },
      { origin: "null" },
      { referer: "https://evil.example/auth/confirm" },
      { referer: "not-a-valid-url" },
      { "sec-fetch-site": "none" },
      {},
    ];
    for (const headers of blockedCases) {
      const rejected = await confirmPost(confirmFormPost("valid", "recovery", headers));
      expect(rejected.status).toBe(403);
    }
    expect(mocks.verify).not.toHaveBeenCalled();

    const refererFallback = await confirmPost(
      confirmFormPost("valid", "recovery", {
        referer: "https://learnstep.example/",
      }),
    );
    expect(refererFallback.status).toBe(303);
    expect(refererFallback.headers.get("location")).toBe(
      "https://learnstep.example/auth?mode=reset",
    );
    expect(mocks.verify).toHaveBeenCalledWith({
      token_hash: "valid",
      type: "recovery",
    });
  });

  it("preserves password reset after either verification flow or PKCE recovery metadata", async () => {
    const response = await callback(
      new NextRequest(
        "https://learnstep.example/auth/callback?code=valid&next=%2Fauth%3Fmode%3Dreset",
      ),
    );
    expect(response.headers.get("location")).toBe(
      "https://learnstep.example/auth?mode=reset",
    );

    mocks.exchange.mockResolvedValueOnce({
      data: { redirectType: "recovery" },
      error: null,
    });
    const pkceRecovery = await callback(
      new NextRequest("https://learnstep.example/auth/callback?code=valid"),
    );
    expect(pkceRecovery.headers.get("location")).toBe(
      "https://learnstep.example/auth?mode=reset",
    );

    const tokenPage = await confirmGet(
      new NextRequest(
        "https://learnstep.example/auth/confirm?token_hash=valid&type=recovery",
      ),
    );
    expect(tokenPage.status).toBe(200);
    expect(await tokenPage.text()).toContain("Tiếp tục đặt lại mật khẩu");
    expect(mocks.verify).not.toHaveBeenCalled();

    const token = await confirmPost(confirmFormPost("valid", "recovery"));
    expect(token.status).toBe(303);
    expect(token.headers.get("location")).toBe(
      "https://learnstep.example/auth?mode=reset",
    );

    mocks.verify.mockResolvedValueOnce({ error: { code: "otp_expired", message: "Email link is invalid or has expired" } });
    const expired = await confirmPost(confirmFormPost("stale", "recovery"));
    expect(expired.status).toBe(303);
    expect(expired.headers.get("location")).toBe(
      "https://learnstep.example/auth?error=expired",
    );
  });

  it("forwards Site URL root auth callbacks to callback, confirm, or specific error pages", async () => {
    expect(
      rootAuthRedirectPath(new URL("https://learnstep.example/?code=abc")),
    ).toBe("/auth/callback?code=abc");
    expect(
      rootAuthRedirectPath(
        new URL("https://learnstep.example/?token_hash=xyz&type=recovery"),
      ),
    ).toBe("/auth/confirm?token_hash=xyz&type=recovery");
    expect(
      rootAuthRedirectPath(
        new URL(
          "https://learnstep.example/?error=access_denied&error_code=otp_expired",
        ),
      ),
    ).toBe("/auth?error=expired");
    expect(
      rootAuthRedirectPath(
        new URL("https://learnstep.example/?error=server_error"),
      ),
    ).toBe("/auth?error=verification");
    expect(rootAuthRedirectPath(new URL("https://learnstep.example/"))).toBeNull();

    const redirected = await proxy(
      new NextRequest("https://learnstep.example/?code=pkce-code"),
    );
    expect(redirected.headers.get("location")).toBe(
      "https://learnstep.example/auth/callback?code=pkce-code",
    );
    expect(redirected.headers.get("cache-control")).toBe("private, no-store");
  });

  it("distinguishes cross-device PKCE errors from expired links without faking verified status", async () => {
    mocks.exchange.mockResolvedValueOnce({
      data: null,
      error: { code: "pkce_code_verifier_not_found", message: "PKCE code verifier not found in storage." },
    });
    const signupRes = await callback(
      new NextRequest("https://learnstep.example/auth/callback?code=pkce-code"),
    );
    expect(signupRes.headers.get("location")).toBe(
      "https://learnstep.example/auth?error=pkce_signup",
    );

    mocks.exchange.mockResolvedValueOnce({
      data: null,
      error: { message: "invalid request: both auth code and code verifier should be non-empty" },
    });
    const recoveryRes = await callback(
      new NextRequest("https://learnstep.example/auth/callback?code=pkce-code&type=recovery"),
    );
    expect(recoveryRes.headers.get("location")).toBe(
      "https://learnstep.example/auth?error=pkce_mismatch",
    );

    const supabaseExpiredRes = await callback(
      new NextRequest("https://learnstep.example/auth/callback?error=access_denied&error_code=otp_expired"),
    );
    expect(supabaseExpiredRes.headers.get("location")).toBe(
      "https://learnstep.example/auth?error=expired",
    );
  });

  it("excludes /api/* and /auth/callback|/auth/confirm from proxy matcher while still covering app pages", () => {
    const matcherRegex = new RegExp(`^${proxyConfig.matcher[0]}$`);
    expect(matcherRegex.test("/api/status")).toBe(false);
    expect(matcherRegex.test("/api/conversations/abc/messages")).toBe(false);
    expect(matcherRegex.test("/auth/callback")).toBe(false);
    expect(matcherRegex.test("/auth/confirm")).toBe(false);
    expect(matcherRegex.test("/")).toBe(true);
    expect(matcherRegex.test("/auth")).toBe(true);
    expect(matcherRegex.test("/study")).toBe(true);
  });

  it("redirects authenticated users away from guest routes while preserving refreshed cookies", async () => {
    expect(authenticatedGuestRedirectPath(new URL("https://learnstep.example/"))).toBe("/study");
    expect(authenticatedGuestRedirectPath(new URL("https://learnstep.example/auth"))).toBe("/study");
    expect(authenticatedGuestRedirectPath(new URL("https://learnstep.example/auth?verified=1"))).toBe("/study");
    expect(authenticatedGuestRedirectPath(new URL("https://learnstep.example/auth?mode=reset"))).toBeNull();
    expect(authenticatedGuestRedirectPath(new URL("https://learnstep.example/onboarding"))).toBeNull();
    expect(authenticatedGuestRedirectPath(new URL("https://learnstep.example/study"))).toBeNull();

    const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const prevKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key";
    try {
      mocks.getUser.mockResolvedValue({ data: { user: { id: "user-1" } }, error: null });
      mocks.cookiesToSet = [
        { name: "sb-auth-token", value: "rotated-token", options: { path: "/" } },
        { name: "sb-stale-token", value: "", options: { maxAge: 0, path: "/" } },
      ];

      const homeRedirect = await proxy(new NextRequest("https://learnstep.example/"));
      expect(homeRedirect.headers.get("location")).toBe("https://learnstep.example/study");
      expect(homeRedirect.headers.get("cache-control")).toBe("private, no-store");
      expect(homeRedirect.cookies.get("sb-auth-token")?.value).toBe("rotated-token");
      expect(homeRedirect.cookies.get("sb-stale-token")).toBeUndefined();

      mocks.cookiesToSet = [];
      const authRedirect = await proxy(new NextRequest("https://learnstep.example/auth"));
      expect(authRedirect.headers.get("location")).toBe("https://learnstep.example/study");
      expect(authRedirect.headers.get("cache-control")).toBe("private, no-store");

      const resetRes = await proxy(new NextRequest("https://learnstep.example/auth?mode=reset"));
      expect(resetRes.headers.get("location")).toBeNull();
      expect(resetRes.headers.get("cache-control")).toBe("private, no-store");

      const onboardingRes = await proxy(new NextRequest("https://learnstep.example/onboarding"));
      expect(onboardingRes.headers.get("location")).toBeNull();

      const studyRes = await proxy(new NextRequest("https://learnstep.example/study"));
      expect(studyRes.headers.get("location")).toBeNull();

      mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
      const guestHome = await proxy(new NextRequest("https://learnstep.example/"));
      expect(guestHome.headers.get("location")).toBeNull();
      const guestAuth = await proxy(new NextRequest("https://learnstep.example/auth"));
      expect(guestAuth.headers.get("location")).toBeNull();
    } finally {
      if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
      if (prevKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
      else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevKey;
    }
  });
});

describe("signup confirmation and password matching", () => {
  it("requires matching password confirmation on signup and password reset", () => {
    expect(validatePasswordConfirmation("password123", "password123")).toBeNull();
    expect(validatePasswordConfirmation("password123", "password124")).toBe(
      PASSWORD_MISMATCH_MESSAGE,
    );
  });

  it("does not prompt for username before email confirmation and prevents email enumeration", () => {
    const unconfirmed = resolveSignupOutcome(
      { session: null, user: { identities: [{ id: "1" }] } },
      " student@truong.edu.vn ",
    );
    const duplicate = resolveSignupOutcome(
      { session: null, user: { identities: [] } },
      "student@truong.edu.vn",
    );
    expect(unconfirmed).toEqual(duplicate);
    expect(unconfirmed.action).toBe("show_login_notice");
    if (unconfirmed.action === "show_login_notice") {
      expect(unconfirmed.noticeType).toBe("success");
      expect(unconfirmed.notice).toContain("student@truong.edu.vn");
    }

    const activeSession = resolveSignupOutcome(
      { session: { access_token: "token" }, user: { identities: [{ id: "1" }] } },
      "student@truong.edu.vn",
    );
    expect(activeSession).toEqual({ action: "redirect_onboarding" });
  });

  it("renders distinct password and confirm-password inputs in signup and reset modes without username setup", () => {
    const signupHtml = renderToStaticMarkup(
      createElement(AuthForm, { initialMode: "signup" }),
    );
    expect(signupHtml).toContain("Xác nhận lại mật khẩu");
    expect(signupHtml).toContain('id="account-password"');
    expect(signupHtml).toContain('id="account-password-confirm"');
    expect(signupHtml).not.toContain("Chọn username của bạn");

    const resetHtml = renderToStaticMarkup(
      createElement(AuthForm, { initialMode: "reset" }),
    );
    expect(resetHtml).toContain("Mật khẩu mới");
    expect(resetHtml).toContain("Xác nhận lại mật khẩu mới");
    expect(resetHtml).toContain('id="account-password-confirm"');

    mocks.searchParams = new URLSearchParams("verified=1");
    const verifiedHtml = renderToStaticMarkup(createElement(AuthForm));
    expect(verifiedHtml).toContain(
      "Email của bạn đã được xác nhận. Hãy đăng nhập bằng email và mật khẩu vừa tạo.",
    );

    mocks.searchParams = new URLSearchParams("error=pkce_mismatch");
    const mismatchHtml = renderToStaticMarkup(createElement(AuthForm));
    expect(mismatchHtml).toContain("đúng trình duyệt");
  });

  it("supports 6-to-8 digit recovery OTP codes and keeps forgot-password copy consistent", () => {
    expect(parseRecoveryOtpInput(" student@truong.edu.vn ", "123456")).toEqual({
      email: "student@truong.edu.vn",
      token: "123456",
    });
    expect(parseRecoveryOtpInput("student@truong.edu.vn", "12345678")).toEqual({
      email: "student@truong.edu.vn",
      token: "12345678",
    });
    expect(parseRecoveryOtpInput("student@truong.edu.vn", " 1234 5678 ")).toEqual({
      email: "student@truong.edu.vn",
      token: "12345678",
    });
    expect(parseRecoveryOtpInput("student@truong.edu.vn", "12345")).toEqual({
      error: RECOVERY_OTP_INVALID_MESSAGE,
    });
    expect(parseRecoveryOtpInput("student@truong.edu.vn", "123456789")).toEqual({
      error: RECOVERY_OTP_INVALID_MESSAGE,
    });
    expect(parseRecoveryOtpInput("", "12345678")).toEqual({
      error: RECOVERY_OTP_INVALID_MESSAGE,
    });

    expect(RECOVERY_OTP_SENT_NOTICE).toContain("6–8 chữ số");
    expect(RECOVERY_OTP_SENT_NOTICE).not.toContain("6 số");
    expect(RECOVERY_OTP_PLACEHOLDER).toContain("6–8 chữ số");
    expect(RECOVERY_OTP_PLACEHOLDER).not.toContain("6 số");
  });
});
