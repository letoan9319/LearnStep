import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import {
  authenticatedGuestRedirectPath,
  rootAuthRedirectPath,
} from "@/core/auth-flow";
import { filterNonClearingCookies } from "@/core/session-cookies";

export async function proxy(request: NextRequest) {
  const authRedirect = rootAuthRedirectPath(request.nextUrl);
  if (authRedirect) {
    const redirected = NextResponse.redirect(new URL(authRedirect, request.url));
    redirected.headers.set("Cache-Control", "private, no-store");
    return redirected;
  }
  let response = NextResponse.next({ request });
  if (
    !process.env.NEXT_PUBLIC_SUPABASE_URL ||
    !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  )
    return response;
  const refreshedCookies: Array<{
    name: string;
    value: string;
    options?: Parameters<typeof response.cookies.set>[2];
  }> = [];
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll(items) {
          const safeItems = filterNonClearingCookies(items);
          if (!safeItems.length) return;
          refreshedCookies.push(...safeItems);
          for (const { name, value } of safeItems) request.cookies.set(name, value);
          response = NextResponse.next({ request });
          for (const { name, value, options } of safeItems)
            response.cookies.set(name, value, options);
        },
      },
    },
  );
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (user) {
    const guestRedirect = authenticatedGuestRedirectPath(request.nextUrl);
    if (guestRedirect) {
      const redirected = NextResponse.redirect(new URL(guestRedirect, request.url));
      for (const { name, value, options } of refreshedCookies) {
        redirected.cookies.set(name, value, options);
      }
      redirected.headers.set("Cache-Control", "private, no-store");
      return redirected;
    }
  }
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export const config = {
  matcher: [
    // API and auth token exchange routes manage sessions directly to avoid double refresh races.
    "/((?!api(?:/|$)|auth/(?:callback|confirm)(?:/|$)|_next/static|_next/image|favicon.ico|manifest.webmanifest$|sw.js$|offline.html$|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
