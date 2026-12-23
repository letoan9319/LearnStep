import { NextResponse } from "next/server";
import { z } from "zod";
import {
  createAnnotationSchema,
  toggleAnnotationResolvedSchema,
} from "@/core/document-annotations";
import { attachJobTrace } from "@/core/observability/telemetry";
import {
  createR2SignedDownloadUrl,
  createR2SignedUploadUrl,
  headR2Object,
  isR2Configured,
} from "@/core/r2-storage";
import { storageAdmin } from "@/core/supabase-server";
import {
  fileTypeMime,
  isQuestionImageName,
  keySchema,
  MAX_QUESTION_IMAGE_SIZE,
  uploadSchema,
  uuid,
} from "@/core/validation";
import {
  ApiError,
  check,
  checkRepository,
  consumeR2Op,
  json,
  requireStorageConfiguration,
  type ApiContext,
} from "@/features/shared/api-context";

export async function handleDocumentsApi(ctx: ApiContext): Promise<Response | null> {
  const { db, request, resource, rawId, action, parts, method, body } = ctx;

  if (resource === "knowledge" && method === "GET" && parts.length === 1) {
    const { data, error } = await db.rpc("app_list_knowledge_documents");
    checkRepository(error);
    return json(data ?? []);
  }

  if (resource !== "documents") return null;

  if (action === "ocr") {
    const permissions = await ctx.getPermissions();
    if (!permissions.isAdmin) {
      throw new ApiError(403, "Bạn không có quyền truy cập khu vực quản trị.", "FORBIDDEN");
    }
  }

  if (rawId === "annotations" && action && parts.length === 3) {
    await ctx.requireFlag("feature.document_annotations");
    const annotationId = uuid.parse(action);
    if (method === "PATCH") {
      const value = toggleAnnotationResolvedSchema.parse(await body());
      const { data, error } = await db.rpc("app_toggle_annotation_resolved", {
        p_annotation_id: annotationId,
        p_resolved: value.resolved,
      });
      checkRepository(error);
      return json(data);
    }
    if (method === "DELETE") {
      const { data, error } = await db.rpc("app_delete_document_annotation", {
        p_annotation_id: annotationId,
      });
      checkRepository(error);
      return json(data ?? { deleted: true });
    }
  }

  if (rawId && action === "annotations" && parts.length === 3) {
    await ctx.requireFlag("feature.document_annotations");
    const docId = uuid.parse(rawId);
    if (method === "GET") {
      const rawPage = request.nextUrl.searchParams.get("page");
      const pageNum = rawPage ? z.coerce.number().int().min(1).max(5000).parse(rawPage) : null;
      const { data, error } = await db.rpc("app_list_document_annotations", {
        p_document_id: docId,
        p_page: pageNum,
      });
      checkRepository(error);
      return json(data);
    }
    if (method === "POST") {
      const value = createAnnotationSchema.parse(await body());
      const { data, error } = await db.rpc("app_create_document_annotation", {
        p_document_id: docId,
        p_page_number: value.pageNumber,
        p_content: value.content,
        p_quote: value.quote ?? "",
        p_kind: value.kind,
        p_parent_id: value.parentId ?? null,
      });
      checkRepository(error);
      return json(data, 201);
    }
  }

  if (method === "GET" && rawId === "figures" && parts.length === 2) {
    const idsParam = request.nextUrl.searchParams.get("ids") ?? "";
    const parsedIds = idsParam
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
      .slice(0, 10)
      .map((item) => uuid.parse(item));
    if (parsedIds.length === 0) return json([]);
    const { data, error } = await db.rpc("app_list_document_figures", {
      p_document_ids: parsedIds,
    });
    checkRepository(error);
    return json(data ?? []);
  }

  if (method === "GET" && rawId && action === "figures" && parts.length === 4) {
    const id = uuid.parse(rawId);
    const figureId = uuid.parse(parts[3]);
    const { data: fig, error } = await db.rpc("app_document_figure", {
      p_document_id: id,
      p_figure_id: figureId,
    });
    checkRepository(error);
    if (!fig) throw new ApiError(404, "Không tìm thấy hình minh họa.");
    let signedUrl: string;
    if (fig.storage_provider === "r2") {
      if (!isR2Configured()) {
        throw new ApiError(503, "Dịch vụ lưu trữ tệp R2 chưa được cấu hình.");
      }
      await consumeR2Op("class_b", 1);
      signedUrl = createR2SignedDownloadUrl(fig.storage_path, {
        expiresSeconds: 300,
      });
    } else {
      const { data: signed, error: signError } = await db.storage.from("documents").createSignedUrl(
        fig.storage_path,
        300,
      );
      check(signError);
      if (!signed?.signedUrl) throw new ApiError(404, "Hình minh họa không còn khả dụng.");
      signedUrl = signed.signedUrl;
    }
    const response = NextResponse.redirect(signedUrl, 307);
    response.headers.set("Cache-Control", "private, max-age=120");
    return response;
  }

  if (method === "GET" && rawId && parts.length <= 3 && (!action || action === "file" || action === "ocr")) {
    const id = uuid.parse(rawId);
    if (action === "ocr") {
      const { data, error } = await db.rpc("app_get_document_ocr", { p_id: id });
      checkRepository(error);
      if (!data) throw new ApiError(404, "Không tìm thấy kết quả OCR của tài liệu.");
      return json(data);
    }
    if (action === "file") {
      const { data: doc, error } = await db.rpc("app_document_file", { p_id: id });
      checkRepository(error);
      if (!doc) throw new ApiError(404, "Không tìm thấy tài liệu.");
      let signedUrl: string;
      if (doc.storage_provider === "r2") {
        if (!isR2Configured()) {
          throw new ApiError(503, "Dịch vụ lưu trữ tệp R2 chưa được cấu hình.");
        }
        await consumeR2Op("class_b", 1);
        signedUrl = createR2SignedDownloadUrl(doc.storage_path, {
          expiresSeconds: 120,
          downloadName: doc.file_type === "docx" ? doc.name : undefined,
        });
      } else {
        const { data: signed, error: signError } = await db.storage.from("documents").createSignedUrl(
          doc.storage_path,
          120,
          doc.file_type === "docx" ? { download: doc.name } : undefined,
        );
        check(signError);
        if (!signed?.signedUrl) throw new ApiError(404, "Tệp tài liệu không còn khả dụng.");
        signedUrl = signed.signedUrl;
      }
      const page = request.nextUrl.searchParams.get("page");
      const suffix = doc.file_type === "pdf" && page
        ? `#page=${z.coerce.number().int().min(1).max(doc.page_count ?? 100000).parse(page)}`
        : "";
      const response = NextResponse.redirect(`${signedUrl}${suffix}`, 307);
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    }
    const chunk = request.nextUrl.searchParams.get("chunk");
    const { data, error } = await db.rpc("app_get_document", { p_id: id, p_chunk: chunk ? uuid.parse(chunk) : null });
    checkRepository(error);
    if (!data) throw new ApiError(404, "Không tìm thấy tài liệu.");
    return json(data);
  }

  if (method === "GET" && parts.length === 1) {
    const { data, error } = await db.rpc("app_list_my_documents");
    checkRepository(error);
    return json(data);
  }

  if (rawId === "upload-intent" && method === "POST" && parts.length === 2) {
    const value = uploadSchema.parse(await body());
    if (isQuestionImageName(value.name)) {
      await ctx.requireFlag("ops.question_image_ocr");
      if (value.size > MAX_QUESTION_IMAGE_SIZE) throw new ApiError(400, "Ảnh câu hỏi vượt quá 3 MB.");
      const { data: online, error: ocrError } = await db.rpc("app_ocr_available");
      check(ocrError);
      if (!online) throw new ApiError(503, "Worker OCR đang tạm dừng. Hãy thử lại khi máy đọc ảnh hoạt động.");
    }
    const useR2 = isR2Configured();
    if (useR2) {
      await ctx.requireFlag("ops.r2_uploads");
    } else {
      requireStorageConfiguration();
    }
    const intentArgs: Record<string, unknown> = {
      p_name: value.name,
      p_size: value.size,
      p_subject: value.subject,
      p_key: value.key,
    };
    if (useR2) intentArgs.p_provider = "r2";
    const { data: doc, error } = await db.rpc("app_upload_intent", intentArgs);
    check(error);
    if (doc.status !== "uploading") return json({ document: doc, upload: null });
    // Storage upload tokens last two hours. Bound re-signing so the worker
    // can perform a final cleanup after every issued token has expired.
    const createdAt = Date.parse(doc.created_at);
    if (!Number.isFinite(createdAt) || Date.now() - createdAt > 3600000) {
      throw new ApiError(
        409,
        "Phiên tải lên đã hết hạn. Xác nhận file đã tải hoặc xóa bản tải dở và thử lại.",
      );
    }
    if (doc.storage_provider === "r2") {
      if (!isR2Configured()) {
        throw new ApiError(503, "Dịch vụ lưu trữ tệp R2 chưa được cấu hình.");
      }
      const contentType = fileTypeMime(doc.file_type);
      if (!contentType) throw new ApiError(400, "Định dạng tệp không được hỗ trợ.");
      const url = createR2SignedUploadUrl(
        doc.storage_path,
        contentType,
        3600,
        Number(doc.size_bytes),
      );
      return json({ document: doc, upload: { provider: "r2", url, contentType } }, 201);
    }
    requireStorageConfiguration();
    const { data: upload, error: uploadError } = await storageAdmin().createSignedUploadUrl(doc.storage_path, {
      upsert: false,
    });
    check(uploadError);
    return json({ document: doc, upload }, 201);
  }

  if (
    rawId &&
    ((method === "POST" && ["complete", "retry"].includes(action ?? "")) || method === "DELETE")
  ) {
    if (parts.length !== (method === "DELETE" ? 2 : 3)) {
      throw new ApiError(404, "Không tìm thấy API.");
    }
    const id = uuid.parse(rawId);
    const { key } = keySchema.parse(await body());
    const { data: doc, error: docError } = await db
      .from("documents")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    check(docError);
    if (!doc) throw new ApiError(404, "Không tìm thấy tài liệu.");
    if (action === "complete" && doc.status === "uploading") {
      const expectedType = fileTypeMime(doc.file_type);
      let uploadedSize: number;
      let uploadedType: string | null;
      if (doc.storage_provider === "r2") {
        if (!isR2Configured()) {
          throw new ApiError(503, "Dịch vụ lưu trữ tệp R2 chưa được cấu hình.");
        }
        await consumeR2Op("class_b", 1);
        const info = await headR2Object(doc.storage_path);
        if (!info) throw new ApiError(400, "File chưa được tải lên thành công.");
        uploadedSize = info.size;
        uploadedType = info.contentType;
      } else {
        requireStorageConfiguration();
        const { data: info, error: infoError } = await storageAdmin().info(doc.storage_path);
        if (infoError || !info) throw new ApiError(400, "File chưa được tải lên thành công.");
        uploadedSize = Number(info.size);
        uploadedType = info.contentType ?? null;
      }
      if (!expectedType || uploadedSize !== Number(doc.size_bytes) || uploadedType !== expectedType) {
        throw new ApiError(400, "Dung lượng hoặc định dạng file không khớp.");
      }
    }
    const { data, error } = await db.rpc("app_enqueue_document", {
      p_id: id,
      p_action: method === "DELETE" ? "delete" : action,
      p_key: key,
    });
    check(error);
    const jobId = data && typeof data === "object" && typeof (data as { id?: unknown }).id === "string"
      ? (data as { id: string }).id
      : null;
    if (jobId) {
      void attachJobTrace(jobId, ctx.trace.traceparent);
    }
    return json(data, 202);
  }

  return null;
}
