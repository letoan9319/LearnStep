"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { browserClient, isConfigured } from "@/core/supabase-browser";
import { authErrorMessage, authUrlErrorMessage } from "@/core/auth-errors";
import {
  authErrorRedirectCode,
  parseRecoveryOtpInput,
  RECOVERY_OTP_PLACEHOLDER,
  RECOVERY_OTP_SENT_NOTICE,
  resolveSignupOutcome,
  validatePasswordConfirmation,
} from "@/core/auth-flow";
import { LearningScene } from "./learning-scene";
import { Brand } from "./brand";
import { ThemeToggle } from "./theme-provider";
import { PasswordField } from "./password-field";
import { GuestSessionRedirect } from "./guest-session-redirect";
import { SystemAnnouncementBanner } from "./system-announcement-banner";

export type AuthMode = "login" | "signup" | "forgot" | "reset";

const EMAIL_COOLDOWN_SECONDS = 60;

const titles: Record<AuthMode, string> = {
  login: "Trở lại góc học tập.",
  signup: "Bắt đầu hành trình học.",
  forgot: "Tìm lại lối vào.",
  reset: "Đặt mật khẩu mới.",
};

function parseMode(raw: string | null): AuthMode {
  if (raw === "signup" || raw === "forgot" || raw === "reset") return raw;
  return "login";
}

function readErrorCode(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

export function AuthForm({ initialMode }: { initialMode?: AuthMode }) {
  const params = useSearchParams();
  const urlMode = params.get("mode");
  const [mode, setMode] = useState<AuthMode>(
    initialMode ?? parseMode(urlMode),
  );
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [showOtpStep, setShowOtpStep] = useState(false);
  const [canResendConfirm, setCanResendConfirm] = useState(false);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [noticeType, setNoticeType] = useState<"success" | "error">("success");
  const [dismissedUrlError, setDismissedUrlError] = useState(false);

  useEffect(() => {
    if (urlMode === "reset") {
      setMode("reset");
      setNotice("");
      setDismissedUrlError(true);
    }
  }, [urlMode]);

  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSeconds]);

  useEffect(() => {
    if (typeof window === "undefined" || !window.location.hash) return;
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const hashErrorCode = hashParams.get("error_code");
    const hashError = hashParams.get("error");
    if (hashErrorCode || hashError) {
      setNoticeType("error");
      setNotice(authUrlErrorMessage(authErrorRedirectCode(hashErrorCode)));
      setDismissedUrlError(true);
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${window.location.search}`,
      );
    }
  }, []);

  useEffect(() => {
    if (!isConfigured) return;
    const db = browserClient();
    const {
      data: { subscription },
    } = db.auth.onAuthStateChange((event) => {
      if (event === "PASSWORD_RECOVERY") {
        setMode("reset");
        setNotice("");
        setDismissedUrlError(true);
      }
    });
    return () => subscription.unsubscribe();
  }, []);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (mode === "forgot" && cooldownSeconds > 0) {
      setNoticeType("error");
      setNotice(
        `Vui lòng đợi ${cooldownSeconds} giây trước khi gửi lại liên kết đặt lại mật khẩu.`,
      );
      return;
    }
    setDismissedUrlError(true);
    setCanResendConfirm(false);
    if (mode === "signup" || mode === "reset") {
      const mismatch = validatePasswordConfirmation(password, confirmPassword);
      if (mismatch) {
        setNoticeType("error");
        setNotice(mismatch);
        return;
      }
    }
    setBusy(true);
    setNotice("");
    setNoticeType("success");
    let redirecting = false;
    try {
      const db = browserClient();
      const origin = window.location.origin;
      const trimmedEmail = email.trim();
      if (mode === "signup") {
        const { data, error } = await db.auth.signUp({
          email: trimmedEmail,
          password,
          options: { emailRedirectTo: `${origin}/auth/callback` },
        });
        if (error) throw error;
        setPassword("");
        setConfirmPassword("");
        const outcome = resolveSignupOutcome(data, trimmedEmail);
        if (outcome.action === "redirect_onboarding") {
          redirecting = true;
          window.location.replace("/onboarding");
          return;
        }
        setCooldownSeconds(EMAIL_COOLDOWN_SECONDS);
        setMode("login");
        setNoticeType(outcome.noticeType);
        setNotice(outcome.notice);
      } else if (mode === "forgot") {
        const { error } = await db.auth.resetPasswordForEmail(trimmedEmail, {
          redirectTo: `${origin}/auth/callback?type=recovery`,
        });
        if (error) throw error;
        setCooldownSeconds(EMAIL_COOLDOWN_SECONDS);
        setShowOtpStep(true);
        setNotice(RECOVERY_OTP_SENT_NOTICE);
      } else if (mode === "reset") {
        const { error } = await db.auth.updateUser({ password });
        if (error) throw error;
        // Revoke active sessions on other devices after a password change.
        await db.auth.signOut({ scope: "others" }).catch(() => undefined);
        setPassword("");
        setConfirmPassword("");
        redirecting = true;
        window.location.replace("/study");
      } else {
        const { error } = await db.auth.signInWithPassword({
          email: trimmedEmail,
          password,
        });
        if (error) throw error;
        redirecting = true;
        window.location.replace("/study");
      }
    } catch (error) {
      const code = readErrorCode(error);
      if (code === "email_not_confirmed") {
        setCanResendConfirm(true);
      }
      if (code === "over_email_send_rate_limit") {
        setCooldownSeconds((prev) => Math.max(prev, EMAIL_COOLDOWN_SECONDS));
      }
      setNoticeType("error");
      setNotice(authErrorMessage(error));
    } finally {
      if (!redirecting) setBusy(false);
    }
  }

  async function verifyRecoveryOtp(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    const parsed = parseRecoveryOtpInput(email, recoveryCode);
    if ("error" in parsed) {
      setNoticeType("error");
      setNotice(parsed.error);
      return;
    }
    setBusy(true);
    setNotice("");
    setDismissedUrlError(true);
    try {
      const db = browserClient();
      const { error } = await db.auth.verifyOtp({
        email: parsed.email,
        token: parsed.token,
        type: "recovery",
      });
      if (error) throw error;
      setRecoveryCode("");
      setShowOtpStep(false);
      setMode("reset");
      setNoticeType("success");
      setNotice("Mã xác thực hợp lệ. Hãy nhập mật khẩu mới cho tài khoản của bạn.");
    } catch (error) {
      setNoticeType("error");
      setNotice(authErrorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function resendSignupEmail() {
    if (busy || cooldownSeconds > 0) return;
    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setNoticeType("error");
      setNotice("Hãy nhập địa chỉ email trước khi gửi lại thư xác nhận.");
      return;
    }
    setBusy(true);
    setNotice("");
    setDismissedUrlError(true);
    try {
      const db = browserClient();
      const origin = window.location.origin;
      const { error } = await db.auth.resend({
        type: "signup",
        email: trimmedEmail,
        options: { emailRedirectTo: `${origin}/auth/callback` },
      });
      if (error) throw error;
      setCooldownSeconds(EMAIL_COOLDOWN_SECONDS);
      setCanResendConfirm(false);
      setNoticeType("success");
      setNotice(
        "Đã gửi lại email xác nhận. Vui lòng kiểm tra hộp thư đến và thư rác.",
      );
    } catch (error) {
      if (readErrorCode(error) === "over_email_send_rate_limit") {
        setCooldownSeconds((prev) => Math.max(prev, EMAIL_COOLDOWN_SECONDS));
      }
      setNoticeType("error");
      setNotice(authErrorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  function change(next: AuthMode) {
    setMode(next);
    setNotice("");
    setPassword("");
    setConfirmPassword("");
    setRecoveryCode("");
    setShowOtpStep(false);
    setCanResendConfirm(false);
    setDismissedUrlError(true);
  }

  const submitDisabled = busy || (mode === "forgot" && cooldownSeconds > 0);
  const urlError = params.get("error");

  return (
    <main className="auth-shell">
      <GuestSessionRedirect disabled={mode === "reset" || urlMode === "reset"} />
      <header className="auth-header">
        <Link
          href="/"
          className="auth-back-link"
          aria-label="Về trang chủ"
          title="Về trang chủ"
        >
          <span className="auth-back-arrow" aria-hidden="true" />
        </Link>
        <Brand />
        <ThemeToggle />
      </header>
      <div style={{ width: "min(960px, 100%)" }}>
        <SystemAnnouncementBanner mode="public" />
      </div>
      <div className="auth-layout">
        <aside className="auth-aside" aria-label="Đồng hành cùng bạn học">
          <p className="eyebrow">MANG THEO MỘT CHÚT TÒ MÒ</p>
          <h2>
            Câu hỏi nhỏ.
            <br />
            <em>Khám phá lớn.</em>
          </h2>
          <p>Mỗi điều chưa hiểu đều là một cơ hội để học thêm.</p>
          <LearningScene compact />
        </aside>
        <section className="auth-card content-transition" key={mode}>
          <p className="eyebrow">MỖI NGÀY, HIỂU THÊM MỘT CHÚT</p>
          <h1>{titles[mode]}</h1>
          <p className="muted">
            Tài liệu và hội thoại được lưu riêng theo tài khoản của bạn.
          </p>
          {!isConfigured ? (
            <div className="notice">
              Chưa cấu hình Supabase. Điền biến môi trường theo README để bật
              đăng nhập và xử lý tài liệu.
            </div>
          ) : (
            <>
              <form onSubmit={submit}>
                {mode !== "reset" && (
                  <label>
                    Email
                    <input
                      required
                      type="email"
                      autoComplete="email"
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      placeholder="ban@truong.edu.vn"
                    />
                  </label>
                )}
                {mode !== "forgot" && (
                  <PasswordField
                    id="account-password"
                    key={`${mode}-password`}
                    value={password}
                    onChange={setPassword}
                    reset={mode !== "login"}
                    label={mode === "reset" ? "Mật khẩu mới" : "Mật khẩu"}
                    disabled={busy}
                  />
                )}
                {(mode === "signup" || mode === "reset") && (
                  <PasswordField
                    id="account-password-confirm"
                    key={`${mode}-confirm`}
                    value={confirmPassword}
                    onChange={setConfirmPassword}
                    reset
                    label={
                      mode === "reset"
                        ? "Xác nhận lại mật khẩu mới"
                        : "Xác nhận lại mật khẩu"
                    }
                    placeholder={
                      mode === "reset"
                        ? "Nhập lại mật khẩu mới"
                        : "Nhập lại mật khẩu"
                    }
                    disabled={busy}
                  />
                )}
                <button
                  className="button"
                  disabled={submitDisabled}
                  aria-busy={busy}
                >
                  {busy
                    ? "Đang xử lý…"
                    : mode === "forgot" && cooldownSeconds > 0
                      ? `Gửi lại sau ${cooldownSeconds} giây`
                      : {
                          login: "Đăng nhập",
                          signup: "Tạo tài khoản",
                          forgot: "Gửi liên kết đặt lại",
                          reset: "Lưu mật khẩu",
                        }[mode]}
                </button>
              </form>
              {mode === "forgot" && showOtpStep && (
                <form onSubmit={verifyRecoveryOtp} style={{ marginTop: "1rem" }}>
                  <label>
                    Mã xác thực từ email (tùy chọn)
                    <input
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={12}
                      value={recoveryCode}
                      onChange={(event) => setRecoveryCode(event.target.value)}
                      placeholder={RECOVERY_OTP_PLACEHOLDER}
                      disabled={busy}
                    />
                  </label>
                  <button
                    className="button secondary"
                    type="submit"
                    disabled={busy || !recoveryCode.trim()}
                  >
                    Xác nhận mã đặt lại
                  </button>
                </form>
              )}
              {mode === "forgot" && !showOtpStep && (
                <button
                  type="button"
                  className="text-link"
                  style={{ marginTop: "0.75rem" }}
                  onClick={() => setShowOtpStep(true)}
                >
                  Đã có mã xác thực trong email? Nhập mã
                </button>
              )}
            </>
          )}
          {notice && (
            <p
              className={`notice ${noticeType}`}
              role={noticeType === "error" ? "alert" : "status"}
            >
              {notice}
            </p>
          )}
          {mode === "login" && canResendConfirm && (
            <button
              type="button"
              className="text-link"
              disabled={busy || cooldownSeconds > 0}
              onClick={() => void resendSignupEmail()}
            >
              {cooldownSeconds > 0
                ? `Gửi lại email xác nhận sau ${cooldownSeconds} giây`
                : "Gửi lại email xác nhận"}
            </button>
          )}
          {params.has("error") && !dismissedUrlError && (
            <p className="notice error" role="alert">
              {authUrlErrorMessage(urlError)}
            </p>
          )}
          {params.get("verified") === "1" && !dismissedUrlError && !notice && (
            <p className="notice success" role="status">
              Email của bạn đã được xác nhận. Hãy đăng nhập bằng email và mật khẩu
              vừa tạo.
            </p>
          )}
          <div className="auth-links">
            {mode === "login" ? (
              <>
                <button
                  type="button"
                  className="text-link"
                  onClick={() => change("signup")}
                >
                  Chưa có tài khoản? Đăng ký
                </button>
                <button
                  type="button"
                  className="text-link"
                  onClick={() => change("forgot")}
                >
                  Quên mật khẩu
                </button>
              </>
            ) : (
              <button
                type="button"
                className="text-link"
                onClick={() => change("login")}
              >
                Quay lại đăng nhập
              </button>
            )}
          </div>
        </section>
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "16px", alignItems: "center", justifyContent: "center" }}>
        <p className="muted" style={{ margin: 0 }}>Một câu hỏi tốt là khởi đầu của sự thấu hiểu.</p>
        <Link className="text-link" href="/help" prefetch={false}>
          Trung tâm trợ giúp
        </Link>
        <Link className="text-link" href="/status" prefetch={false}>
          Trạng thái hệ thống
        </Link>
        <Link className="text-link" href="/terms" prefetch={false}>
          Điều khoản dữ liệu
        </Link>
      </div>
    </main>
  );
}
