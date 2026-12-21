export type StudyDocument = {
  id: string;
  name: string;
  subject: string;
  file_type: string;
  size_bytes: number;
  status: string;
  error: string | null;
  created_at: string;
  scope?: "personal" | "knowledge" | "course";
  description?: string;
  page_count?: number | null;
  managed?: boolean;
};
export type DocumentDetail = StudyDocument & {
  scope: "personal" | "knowledge" | "course";
  requested_chunk_available: boolean;
  can_view_ocr: boolean;
  excerpt: { id?: string; content?: string; page: number | null; section: string | null; paragraph: number | null } | null;
};
export type Conversation = {
  id: string;
  title: string;
  created_at: string;
  pinned_at?: string | null;
  unread?: boolean;
};
export type StudyStreak = {
  current: number;
  longest: number;
  total_days: number;
  today_completed: boolean;
  last_study_date: string | null;
  today: string;
  timezone: "Asia/Ho_Chi_Minh";
  freezes_available?: number;
  recoverable_date?: string | null;
  can_recover_today?: boolean;
  week: { date: string; completed: boolean; frozen?: boolean }[];
};
export type Source = {
  id: string;
  document_id: string;
  label: string;
  document_name: string;
  page: number | null;
  section: string | null;
  paragraph: number | null;
  chunk_id: string | null;
};
export type WebSource = {
  label: string;
  title: string;
  url: string;
  kind?: "web" | "article" | "wikipedia" | "image" | null;
  provider?: string;
  thumbnail?: string;
  creator?: string;
  license_name?: string;
  license_url?: string;
};
export type MessageAttachment =
  | { kind: "image"; name: string; mime: string; size_bytes?: number }
  | { kind: "document"; id: string; name: string; file_type: string };
export type Message = {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: string;
  sequence: number;
  attachments?: MessageAttachment[];
  thinking_started_at?: string | null;
  thinking_ms?: number | null;
  thinking_content?: string | null;
  generation_provider: "ollama" | "openrouter" | "deploy" | null;
  message_sources: Source[];
  web_sources?: WebSource[];
};
export type SourceDetail = Source & {
  available: boolean;
  content?: string;
  url?: string | null;
};
export type WorkerProvider =
  | "ollama"
  | "openrouter"
  | "ollama_with_openrouter_fallback"
  | "deploy"
  | "deploy_with_ollama_fallback";
export type AiQuotaWindow = {
  used: number;
  limit: number;
  remaining: number;
  window_seconds?: number;
  reset_at: string | null;
};
export type AiQuota = {
  exempt: boolean;
  limited: boolean;
  blocked_by: "burst" | "window_5h" | "daily" | null;
  retry_after_seconds: number;
  timezone: "Asia/Ho_Chi_Minh";
  burst: AiQuotaWindow;
  window_5h: AiQuotaWindow;
  daily: AiQuotaWindow;
};
export type StudioItemKind = "video" | "flashcards" | "quiz" | "mindmap";
export type StudioItemStatus = "queued" | "running" | "ready" | "failed";
export type StudioItem = {
  id: string;
  user_id: string;
  conversation_id: string | null;
  kind: StudioItemKind;
  title: string;
  topic: string;
  subject: string | null;
  status: StudioItemStatus;
  progress_message: string | null;
  error: string | null;
  payload: Record<string, unknown>;
  source_count: number;
  storage_provider: "r2" | "supabase" | null;
  storage_path: string | null;
  subtitle_path: string | null;
  duration_seconds: number | null;
  size_bytes: number;
  job_id: string | null;
  created_at: string;
  updated_at: string;
};
