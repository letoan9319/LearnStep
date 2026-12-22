export const PASSWORD_MISMATCH_MESSAGE =
  "Mật khẩu xác nhận không khớp. Vui lòng nhập lại.";

export function validatePasswordConfirmation(
  password: string,
  confirmPassword: string,
): string | null {
  return password === confirmPassword ? null : PASSWORD_MISMATCH_MESSAGE;
}

export function callbackDestination(input: {
  next?: string | null;
  type?: string | null;
  redirectType?: string | null;
}): "/auth?mode=reset" | "/onboarding" {
  if (
    input.next === "/auth?mode=reset" ||
    input.type === "recovery" ||
    input.redirectType === "recovery"
  ) {
    return "/auth?mode=reset";
  }
  return "/onboarding";
}

export function authErrorRedirectCode(errorCode: string | null | undefined): string {
  const normalized = (errorCode || "").toLowerCase();
  if (normalized === "otp_expired" || normalized === "flow_state_expired") {
    return "expired";
  }
  if (normalized === "bad_code_verifier" || normalized === "flow_state_not_found") {
    return "pkce_mismatch";
  }
  return "verification";
}

export function rootAuthRedirectPath(url: URL): string | null {
  if (url.pathname !== "/") return null;
  const params = url.searchParams;
  if (params.has("code")) {
    return `/auth/callback?${params.toString()}`;
  }
  if (params.has("token_hash") && params.has("type")) {
    return `/auth/confirm?${params.toString()}`;
  }
  const error = params.get("error") || "";
  if (
    params.has("error_code") ||
    ["access_denied", "unauthorized_client", "server_error"].includes(error)
  ) {
    const code = authErrorRedirectCode(params.get("error_code"));
    return `/auth?error=${code}`;
  }
  return null;
}

export function authenticatedGuestRedirectPath(url: URL): "/study" | null {
  if (url.pathname === "/") return "/study";
  if (url.pathname === "/auth" && url.searchParams.get("mode") !== "reset") {
    return "/study";
  }
  return null;
}

export function isPkceVerifierError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: unknown; message?: unknown };
  const haystack = `${typeof candidate.code === "string" ? candidate.code : ""} ${typeof candidate.message === "string" ? candidate.message : ""}`.toLowerCase();
  return (
    haystack.includes("code verifier") ||
    haystack.includes("code_verifier") ||
    haystack.includes("pkce") ||
    haystack.includes("flow_state_not_found")
  );
}

export function isExpiredAuthError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: unknown; message?: unknown };
  const haystack = `${typeof candidate.code === "string" ? candidate.code : ""} ${typeof candidate.message === "string" ? candidate.message : ""}`.toLowerCase();
  return (
    haystack.includes("otp_expired") ||
    haystack.includes("flow_state_expired") ||
    haystack.includes("expired")
  );
}

export function resolveSignupOutcome(
  data: {
    session: unknown | null;
    user?: { identities?: unknown[] | null } | null;
  },
  email: string,
):
  | { action: "redirect_onboarding" }
  | { action: "show_login_notice"; noticeType: "success" | "error"; notice: string } {
  if (data.session) {
    return { action: "redirect_onboarding" };
  }
  // Keep signup responses uniform when confirmation is required so unauthenticated
  // callers cannot enumerate which emails are already registered.
  return {
    action: "show_login_notice",
    noticeType: "success",
    notice: `Nếu địa chỉ ${email.trim()} chưa được đăng ký, liên kết xác nhận đã được gửi. Hãy kiểm tra hộp thư (và thư rác) trước khi đăng nhập.`,
  };
}
