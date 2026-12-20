"use server";

import { revalidatePath } from "next/cache";
import { deleteR2Object, isR2Configured } from "@/core/r2-storage";
import { extractRoleNames, resolveUserPermissions } from "@/core/roles";
import { sessionClient, storageAdmin } from "@/core/supabase-server";
import { isQuestionImageName, subjectSchema, uuid } from "@/core/validation";

type PublicationFeedback = { message: string; error: boolean } | null;

const DELETE_CONFIRMATIONS = new Set(["XÓA", "XOA"]);

type KnowledgeSession =
  | { ok: false; error: string }
  | { ok: true; db: Awaited<ReturnType<typeof sessionClient>> };

async function requireKnowledgeSession(): Promise<KnowledgeSession> {
  const db = await sessionClient();
  const { data: { user } } = await db.auth.getUser();
  if (!user) return { ok: false, error: "Phiên đã hết hạn. Hãy đăng nhập lại." };

  const { data: roleRows, error: roleError } = await db
    .from("user_roles")
    .select("role")
    .eq("user_id", user.id);
  if (roleError) {
    return { ok: false, error: "Không thể xác minh quyền tài khoản. Hãy thử lại." };
  }
  const permissions = resolveUserPermissions(extractRoleNames(roleRows));
  if (!permissions.canManageKnowledge) {
    return { ok: false, error: "Tài khoản của bạn không có quyền quản lý tài liệu chung." };
  }
  return { ok: true, db };
}

function mapKnowledgeError(message: string | undefined, fallback: string): string {
  if (!message) return fallback;
  const messages: Record<string, string> = {
    FORBIDDEN: "Bạn không có quyền thực hiện thao tác với tài liệu này.",
    UNAUTHORIZED: "Phiên đã hết hạn. Hãy đăng nhập lại.",
    NOT_FOUND: "Không tìm thấy tài liệu.",
    DOCUMENT_NOT_PUBLISHABLE: "Chỉ có thể công bố tài liệu của bạn đã xử lý xong.",
    INVALID_INPUT: "Thông tin tài liệu không hợp lệ.",
  };
  const code = Object.keys(messages).find((key) => message.includes(key));
  return (code && messages[code]) || fallback;
}

export async function setPublication(
  _previous: PublicationFeedback, form: FormData,
): Promise<PublicationFeedback> {
  const id = uuid.safeParse(form.get("id"));
  const action = form.get("action");
  const description = form.get("description");
  if (!id.success || (action !== "publish" && action !== "revoke")) {
    return { error: true, message: "Thao tác hoặc tài liệu không hợp lệ." };
  }
  if (action === "publish" && (typeof description !== "string" || Array.from(description.trim()).length > 2000)) {
    return { error: true, message: "Mô tả được phép dài tối đa 2.000 ký tự." };
  }

  const session = await requireKnowledgeSession();
  if (!session.ok) return { error: true, message: session.error };

  const { data: changed, error } = await session.db.rpc("app_set_knowledge_publication", {
    p_document_id: id.data,
    p_publish: action === "publish",
    p_description: typeof description === "string" && action === "publish" ? description.trim() : "",
  });
  if (error) {
    return { error: true, message: mapKnowledgeError(error.message, "Không thể cập nhật kho chung. Hãy thử lại.") };
  }

  revalidatePath("/admin/knowledge");
  revalidatePath("/admin");
  return {
    error: false,
    message: action === "publish"
      ? (changed ? "Đã công bố tài liệu." : "Tài liệu đã có trong kho chung.")
      : (changed ? "Đã thu hồi tài liệu khỏi kho chung." : "Tài liệu đã được gỡ khỏi kho chung."),
  };
}

export async function updateManagedDocument(
  _previous: PublicationFeedback, form: FormData,
): Promise<PublicationFeedback> {
  const id = uuid.safeParse(form.get("id"));
  const rawName = form.get("name");
  const subject = subjectSchema.safeParse(form.get("subject"));
  const isPublished = form.get("isPublished") === "true";
  const rawDescription = form.get("description");

  if (!id.success || !subject.success || typeof rawName !== "string") {
    return { error: true, message: "Thông tin tài liệu không hợp lệ." };
  }
  const name = rawName.trim();
  const nameLen = Array.from(name).length;
  if (nameLen < 1 || nameLen > 180 || isQuestionImageName(name)) {
    return { error: true, message: "Tên tài liệu phải có từ 1 đến 180 ký tự và hợp lệ." };
  }
  if (isPublished && (typeof rawDescription !== "string" || Array.from(rawDescription.trim()).length > 2000)) {
    return { error: true, message: "Mô tả được phép dài tối đa 2.000 ký tự." };
  }

  const session = await requireKnowledgeSession();
  if (!session.ok) return { error: true, message: session.error };

  const { error } = await session.db.rpc("app_manage_update_document", {
    p_document_id: id.data,
    p_name: name,
    p_subject: subject.data,
    p_description: isPublished && typeof rawDescription === "string" ? rawDescription.trim() : null,
  });
  if (error) {
    return { error: true, message: mapKnowledgeError(error.message, "Không thể cập nhật tài liệu. Hãy thử lại.") };
  }

  revalidatePath("/admin/knowledge");
  revalidatePath("/admin");
  revalidatePath("/study");
  return { error: false, message: "Đã cập nhật thông tin tài liệu." };
}

type StoredObjectRef = {
  storage_path?: unknown;
  storage_provider?: unknown;
};

async function cleanupDeletedObjects(objects: StoredObjectRef[]): Promise<StoredObjectRef[]> {
  const r2Keys: string[] = [];
  const supabasePaths: string[] = [];

  for (const item of objects) {
    if (typeof item.storage_path !== "string" || !item.storage_path.trim()) continue;
    const key = item.storage_path.trim();
    if (item.storage_provider === "r2") {
      r2Keys.push(key);
    } else {
      supabasePaths.push(key);
    }
  }

  const succeeded: StoredObjectRef[] = [];
  const tasks: Promise<void>[] = [];
  if (r2Keys.length > 0 && isR2Configured()) {
    for (const key of r2Keys) {
      tasks.push(
        deleteR2Object(key).then(() => {
          succeeded.push({ storage_path: key, storage_provider: "r2" });
        }),
      );
    }
  }
  if (
    supabasePaths.length > 0 &&
    process.env.SUPABASE_SERVICE_ROLE_KEY &&
    process.env.NEXT_PUBLIC_SUPABASE_URL
  ) {
    for (let index = 0; index < supabasePaths.length; index += 50) {
      const batch = supabasePaths.slice(index, index + 50);
      tasks.push(
        Promise.resolve()
          .then(() => storageAdmin().remove(batch))
          .then((res) => {
            if (!res?.error) {
              for (const key of batch) {
                succeeded.push({ storage_path: key, storage_provider: "supabase" });
              }
            }
          }),
      );
    }
  }

  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }
  return succeeded;
}

export async function deleteManagedDocument(
  _previous: PublicationFeedback, form: FormData,
): Promise<PublicationFeedback> {
  const id = uuid.safeParse(form.get("id"));
  const confirmation = String(form.get("confirmation") ?? "")
    .trim()
    .toLocaleUpperCase("vi-VN");
  if (!id.success) {
    return { error: true, message: "Mã tài liệu không hợp lệ." };
  }
  if (!DELETE_CONFIRMATIONS.has(confirmation)) {
    return { error: true, message: "Hãy nhập chính xác “XÓA” để xác nhận xóa tài liệu." };
  }

  const session = await requireKnowledgeSession();
  if (!session.ok) return { error: true, message: session.error };

  const { data, error } = await session.db.rpc("app_manage_delete_document", {
    p_document_id: id.data,
  });
  if (error) {
    return { error: true, message: mapKnowledgeError(error.message, "Không thể xóa tài liệu. Hãy thử lại.") };
  }

  const payload = data && typeof data === "object"
    ? (data as { deleted?: unknown; storage_objects?: unknown })
    : null;
  if (payload?.deleted && Array.isArray(payload.storage_objects)) {
    try {
      const succeeded = await cleanupDeletedObjects(payload.storage_objects as StoredObjectRef[]);
      if (succeeded.length > 0) {
        try {
          await session.db.rpc("app_ack_storage_deletions", { p_objects: succeeded });
        } catch {
          // Best-effort acknowledgement; worker sweep handles any remaining rows.
        }
      }
    } catch {
      // Transient storage cleanup failures must not block the completed DB deletion.
    }
  }

  revalidatePath("/admin/knowledge");
  revalidatePath("/admin");
  revalidatePath("/study");
  return {
    error: false,
    message: payload?.deleted ? "Đã xóa vĩnh viễn tài liệu." : "Tài liệu đã được xóa trước đó.",
  };
}
