import { NextRequest, NextResponse } from "next/server";
import {
  authErrorRedirectCode,
  callbackDestination,
  isExpiredAuthError,
  isPkceVerifierError,
} from "@/core/auth-flow";
import { sessionClient } from "@/core/supabase-server";

function redirectNoStore(destination: string, requestUrl: string): NextResponse {
  const response = NextResponse.redirect(new URL(destination, requestUrl));
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const code = params.get("code");
  const next = params.get("next");
  const type = params.get("type");
  const errorCode = params.get("error_code");
  const errorParam = params.get("error");

  if (errorCode || errorParam) {
    return redirectNoStore(
      `/auth?error=${authErrorRedirectCode(errorCode)}`,
      request.url,
    );
  }

  if (code) {
    // Allow clearing the PKCE code_verifier and obsolete session cookie chunks.
    const db = await sessionClient(false, true);
    const { data, error } = await db.auth.exchangeCodeForSession(code);
    if (!error) {
      const redirectType = (data as { redirectType?: string | null } | null)
        ?.redirectType;
      const destination = callbackDestination({
        next,
        type,
        redirectType,
      });
      return redirectNoStore(destination, request.url);
    }
    const isRecovery = type === "recovery" || next === "/auth?mode=reset";
    if (isPkceVerifierError(error)) {
      return redirectNoStore(
        isRecovery ? "/auth?error=pkce_mismatch" : "/auth?error=pkce_signup",
        request.url,
      );
    }
    if (isExpiredAuthError(error)) {
      return redirectNoStore("/auth?error=expired", request.url);
    }
  }
  return redirectNoStore("/auth?error=verification", request.url);
}
