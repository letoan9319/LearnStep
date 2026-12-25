import type { FeatureFlagAdminItem } from "@/core/feature-flags";
import type { ObservabilityOverview, TraceEventRow } from "@/core/observability";
import type { AppRole } from "@/core/roles";
import type {
  AdminAiFeedbackSummary,
  AdminSupportTicketsResponse,
  SystemAnnouncement,
} from "@/core/support-types";

export type {
  AdminAiFeedbackSummary,
  AdminSupportTicketsResponse,
  FeatureFlagAdminItem,
  ObservabilityOverview,
  SystemAnnouncement,
  TraceEventRow,
};

export type AdminCounts = {
  users: number;
  profiles: number;
  admins: number;
  lecturers?: number;
  content_managers: number;
  ready_documents: number;
  published_documents: number;
  study_groups: number;
  active_jobs: number;
};

export type AdminAuditAction =
  | "grant_role"
  | "revoke_role"
  | "delete_group"
  | "update_document"
  | "delete_document"
  | "update_feature_flag"
  | "trip_feature_flag"
  | "reset_feature_flag"
  | "update_support_ticket"
  | "create_announcement"
  | "update_announcement"
  | "delete_announcement";

export type AdminAuditEntry = {
  id: string;
  actor_id: string;
  actor_username: string | null;
  action: AdminAuditAction | string;
  target_id: string | null;
  detail: Record<string, unknown> | null;
  created_at: string;
};

export type AdminStorageQuota = {
  month_key: string;
  used_bytes: number;
  storage_limit_bytes: number;
  storage_free_tier_bytes: number;
  class_a_ops: number;
  class_a_limit: number;
  class_a_free_tier: number;
  class_b_ops: number;
  class_b_limit: number;
  class_b_free_tier: number;
  r2_documents: number;
  supabase_documents: number;
};

export type AdminOverview = {
  counts: AdminCounts;
  storage_quota?: AdminStorageQuota;
  feature_flags?: {
    total: number;
    enabled: number;
    tripped: number;
  };
  support?: {
    open_tickets: number;
    in_progress_tickets: number;
    pending_ai_feedback: number;
    active_announcements: number;
  };
  recent_audit: AdminAuditEntry[];
};

export type AdminUserRow = {
  user_id: string;
  username: string | null;
  roles: AppRole[];
  created_at: string | null;
};

export type AdminGroupRow = {
  id: string;
  name: string;
  subject: string;
  description: string;
  owner_id: string;
  owner_username: string | null;
  member_count: number;
  message_count: number;
  created_at: string;
};

export type AdminActionFeedback = {
  error: boolean;
  message: string;
} | null;
