import "server-only";
import { isDirectDeployConfigured } from "./deploy-direct";
import { parseEnvFlagOverrides } from "./feature-flags/evaluator";
import { publicClient } from "./supabase-server";
import {
  SERVICE_LABELS,
  type PublicServiceStatusItem,
  type PublicSystemStatus,
  type ServiceHealthState,
  type SystemAnnouncement,
  type SystemServiceKey,
} from "./support-types";

export type RawPublicStatusPayload = {
  checked_at?: string;
  worker_online?: boolean;
  ocr_worker_online?: boolean;
  flags?: {
    direct_deploy_chat?: boolean;
    question_image_ocr?: boolean;
    r2_uploads?: boolean;
    studio_video?: boolean;
    system_announcements?: boolean;
  };
  announcements?: SystemAnnouncement[];
};

const STATE_RANK: Record<ServiceHealthState, number> = {
  operational: 0,
  degraded: 1,
  maintenance: 2,
};

function mergeState(a: ServiceHealthState, b: ServiceHealthState): ServiceHealthState {
  return STATE_RANK[b] > STATE_RANK[a] ? b : a;
}

function announcementImpact(
  announcements: SystemAnnouncement[],
  service: SystemServiceKey,
): ServiceHealthState {
  let state: ServiceHealthState = "operational";
  for (const item of announcements) {
    if (!item.affected_services?.includes(service)) continue;
    if (item.severity === "maintenance") {
      state = mergeState(state, "maintenance");
    } else if (item.severity === "incident" || item.severity === "warning") {
      state = mergeState(state, "degraded");
    }
  }
  return state;
}

export function derivePublicSystemStatus(
  raw: RawPublicStatusPayload | null,
  options: {
    directDeployConfigured: boolean;
    envFlagOverrides?: Partial<Record<string, boolean>>;
    dbReachable?: boolean;
  },
): PublicSystemStatus {
  const now = raw?.checked_at || new Date().toISOString();
  const overrides = options.envFlagOverrides ?? {};
  const flags = {
    direct_deploy_chat:
      overrides["ops.direct_deploy_chat"] ?? raw?.flags?.direct_deploy_chat ?? true,
    question_image_ocr:
      overrides["ops.question_image_ocr"] ?? raw?.flags?.question_image_ocr ?? true,
    r2_uploads:
      overrides["ops.r2_uploads"] ?? raw?.flags?.r2_uploads ?? true,
    studio_video:
      overrides["ops.studio_video"] ?? raw?.flags?.studio_video ?? true,
    system_announcements:
      overrides["feature.system_announcements"] ??
      raw?.flags?.system_announcements ??
      true,
  };

  const announcements =
    flags.system_announcements && Array.isArray(raw?.announcements)
      ? raw.announcements
      : [];
  const workerOnline = Boolean(raw?.worker_online);
  const ocrWorkerOnline = Boolean(raw?.ocr_worker_online);
  const directDeployReady = options.directDeployConfigured && flags.direct_deploy_chat;
  const dbReachable = options.dbReachable ?? true;

  // 1. Web & API
  const webState = mergeState(
    dbReachable ? "operational" : "degraded",
    announcementImpact(announcements, "web"),
  );
  const webSummary =
    webState === "maintenance"
      ? "Ứng dụng web đang trong lịch bảo trì."
      : webState === "degraded"
        ? "Một số thao tác có thể chậm hoặc tạm gián đoạn."
        : "Hoạt động ổn định.";

  // 2. AI Tutor
  let aiState: ServiceHealthState = "operational";
  let aiSummary = "Trợ giảng AI đang sẵn sàng phản hồi.";
  if (!workerOnline && directDeployReady) {
    aiState = "operational";
    aiSummary = "Trợ giảng AI đang sẵn sàng qua chế độ đám mây trực tiếp.";
  } else if (!workerOnline && !directDeployReady) {
    aiState = !flags.direct_deploy_chat ? "maintenance" : "degraded";
    aiSummary =
      aiState === "maintenance"
        ? "Trợ giảng AI đang tạm ngưng bảo trì."
        : "Máy xử lý AI đang ngoại tuyến; bạn vẫn có thể xem lại hội thoại và tài liệu.";
  }
  aiState = mergeState(aiState, announcementImpact(announcements, "ai_tutor"));

  // 3. Document processing & OCR
  let ocrState: ServiceHealthState = "operational";
  let ocrSummary = "Tải tài liệu, lập chỉ mục và quét ảnh đề bài hoạt động bình thường.";
  if (!flags.question_image_ocr) {
    ocrState = "maintenance";
    ocrSummary = "Tính năng OCR ảnh đề bài đang tạm ngưng bảo trì.";
  } else if (!workerOnline && !ocrWorkerOnline) {
    ocrState = "degraded";
    ocrSummary = directDeployReady
      ? "Quét ảnh câu hỏi vẫn sẵn sàng; tài liệu PDF/DOCX mới tải lên sẽ xếp hàng chờ worker."
      : "Xử lý tài liệu PDF/DOCX và OCR đang chờ máy xử lý trực tuyến trở lại.";
  }
  ocrState = mergeState(ocrState, announcementImpact(announcements, "document_ocr"));

  // 4. Storage
  let storageState: ServiceHealthState = flags.r2_uploads ? "operational" : "maintenance";
  let storageSummary = flags.r2_uploads
    ? "Tải lên và đọc tệp học tập hoạt động ổn định."
    : "Tải tệp mới đang tạm khóa để bảo trì lưu trữ; tệp hiện có vẫn đọc bình thường.";
  storageState = mergeState(storageState, announcementImpact(announcements, "storage"));

  // 5. Study Studio
  let studioState: ServiceHealthState = "operational";
  let studioSummary = "Flashcards, quiz, mindmap và dựng video bài giảng sẵn sàng.";
  if (!flags.studio_video) {
    studioState = "maintenance";
    studioSummary = "Flashcards/Quiz/Mindmap hoạt động bình thường; dựng video bài giảng đang tạm bảo trì.";
  } else if (!workerOnline) {
    studioState = "degraded";
    studioSummary = "Flashcards/Quiz/Mindmap hoạt động bình thường; dựng video bài giảng cần worker GPU trực tuyến.";
  }
  studioState = mergeState(studioState, announcementImpact(announcements, "studio"));

  const services: PublicServiceStatusItem[] = [
    { key: "web", label: SERVICE_LABELS.web, state: webState, summary: webSummary },
    { key: "ai_tutor", label: SERVICE_LABELS.ai_tutor, state: aiState, summary: aiSummary },
    { key: "document_ocr", label: SERVICE_LABELS.document_ocr, state: ocrState, summary: ocrSummary },
    { key: "storage", label: SERVICE_LABELS.storage, state: storageState, summary: storageSummary },
    { key: "studio", label: SERVICE_LABELS.studio, state: studioState, summary: studioSummary },
  ];

  const overall = services.reduce<ServiceHealthState>(
    (acc, item) => mergeState(acc, item.state),
    "operational",
  );

  return {
    checked_at: now,
    overall,
    announcements_enabled: flags.system_announcements,
    services,
    announcements,
  };
}

export async function getPublicSystemStatus(): Promise<PublicSystemStatus> {
  const directDeployConfigured = isDirectDeployConfigured();
  const envFlagOverrides = parseEnvFlagOverrides();

  if (
    !process.env.NEXT_PUBLIC_SUPABASE_URL ||
    !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  ) {
    return derivePublicSystemStatus(null, {
      directDeployConfigured,
      envFlagOverrides,
      dbReachable: false,
    });
  }

  try {
    const db = publicClient();
    const { data, error } = await db.rpc("app_public_system_status");
    if (error) {
      return derivePublicSystemStatus(null, {
        directDeployConfigured,
        envFlagOverrides,
        dbReachable: false,
      });
    }
    return derivePublicSystemStatus(
      (data as RawPublicStatusPayload | null) ?? null,
      {
        directDeployConfigured,
        envFlagOverrides,
        dbReachable: true,
      },
    );
  } catch {
    return derivePublicSystemStatus(null, {
      directDeployConfigured,
      envFlagOverrides,
      dbReachable: false,
    });
  }
}
