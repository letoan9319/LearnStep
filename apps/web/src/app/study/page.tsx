import type { Viewport } from "next";
import { redirect } from "next/navigation";
import { sessionClient } from "@/core/supabase-server";
import { StudyWorkspace } from "@/components/study-workspace";
import Link from "next/link";
import { Brand } from "@/components/brand";
import { ThemeToggle } from "@/components/theme-provider";
import { uuid } from "@/core/validation";
import { shouldShowWelcomeGuide } from "@/core/study-guide";
import { extractRoleNames, resolveUserPermissions } from "@/core/roles";
import { featureFlags } from "@/core/feature-flags/server";
import { FeatureFlagProvider } from "@/components/feature-flag-provider";
import { LearningConsentProvider } from "@/components/learning-consent-provider";
import {
  DEFAULT_LEARNING_CONSENT,
  type LearningConsentState,
} from "@/core/learning-consent";
import type { AvatarId } from "@/core/pixel-packs";

export const viewport: Viewport = { interactiveWidget: "resizes-content" };

export const dynamic = "force-dynamic";
export default async function StudyPage({ searchParams }: {
  searchParams: Promise<{ conversation?: string; library?: string; welcome?: string | string[]; doc?: string; prompt?: string; support?: string; trace?: string }>;
}) {
  if (
    !process.env.NEXT_PUBLIC_SUPABASE_URL ||
    !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  ) {
    return (
      <main className="auth-shell">
        <Brand />
        <ThemeToggle />
        <section className="auth-card">
          <p className="eyebrow">THIẾT LẬP BAN ĐẦU</p>
          <h1>Chuẩn bị góc học tập.</h1>
          <p>
            Điền biến môi trường trong <code>apps/web/.env.local</code>, áp dụng
            migration Supabase và khởi động worker theo README để bắt đầu.
          </p>
          <Link className="button" href="/">
            Về trang chủ
          </Link>
        </section>
      </main>
    );
  }
  const db = await sessionClient(true);
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect("/auth");
  const [profileResult, rolesResult, consentResult] = await Promise.all([
    db.from("profiles").select("username,avatar_id").eq("id", user.id).maybeSingle(),
    db.from("user_roles").select("role").eq("user_id", user.id),
    db.rpc("app_get_learning_consent"),
  ]);
  const initialConsent: LearningConsentState =
    !consentResult?.error &&
    consentResult?.data &&
    typeof consentResult.data === "object"
      ? (consentResult.data as LearningConsentState)
      : DEFAULT_LEARNING_CONSENT;
  const profile = profileResult.error?.code === "42703"
    ? (await db.from("profiles").select("username").eq("id", user.id).maybeSingle()).data
    : profileResult.data;
  if (!profile?.username) redirect("/onboarding");
  const roleNames = rolesResult.error ? [] : extractRoleNames(rolesResult.data);
  const permissions = resolveUserPermissions(roleNames);
  const initialFlags = await featureFlags.evaluateAll({ userId: user.id, roles: roleNames });
  const query = await searchParams;
  const conversation = uuid.safeParse(query.conversation);
  const docParam = uuid.safeParse(query.doc);
  const promptParam = typeof query.prompt === "string" ? query.prompt.trim().slice(0, 600) : "";
  const supportRaw = typeof query.support === "string" ? query.support.trim().toLowerCase() : "";
  const initialSupportTab =
    supportRaw === "faq"
      ? "faq"
      : supportRaw === "history"
        ? "history"
        : supportRaw === "bug" || supportRaw === "feedback" || supportRaw === "1"
          ? "report"
          : null;
  const initialSupportCategory =
    supportRaw === "feedback" ? "ux_feedback" : "bug";
  const traceRaw = typeof query.trace === "string" ? query.trace.trim() : "";
  const initialSupportTrace = /^[A-Za-z0-9_-]{8,64}$/.test(traceRaw) ? traceRaw : null;
  const library = query.library === "personal" ? "documents" : query.library === "knowledge" ? "knowledge" : null;
  return (
    <FeatureFlagProvider initialFlags={initialFlags}>
      <LearningConsentProvider initialConsent={initialConsent}>
        <StudyWorkspace userId={user.id} username={profile.username} permissions={permissions}
          initialAvatar={(profileResult.data?.avatar_id ?? null) as AvatarId | null}
          initialWelcome={shouldShowWelcomeGuide(query.welcome, conversation.success, Boolean(library))}
          initialConversationId={conversation.success ? conversation.data : null}
          initialLibrary={library}
          initialDocId={docParam.success ? docParam.data : null}
          initialPrompt={promptParam || null}
          initialSupportTab={initialSupportTab}
          initialSupportCategory={initialSupportCategory}
          initialSupportTrace={initialSupportTrace} />
      </LearningConsentProvider>
    </FeatureFlagProvider>
  );
}
