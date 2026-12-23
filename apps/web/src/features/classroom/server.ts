import {
  createAssignmentSchema,
  gradeSubmissionSchema,
  submitAssignmentSchema,
} from "@/core/class-features";
import {
  addSectionMembersSchema,
  attachSectionDocSchema,
  createSectionSchema,
  joinSectionSchema,
  sectionAnnouncementSchema,
  setSectionRoleSchema,
  updateSectionDocSchema,
  updateSectionSchema,
} from "@/core/course-sections";
import { uuid } from "@/core/validation";
import {
  ApiError,
  checkCommunity,
  cleanupSectionStorageObjects,
  json,
  type ApiContext,
} from "@/features/shared/api-context";

export async function handleClassroomApi(ctx: ApiContext): Promise<Response> {
  await ctx.requireFlag("feature.course_sections");
  const { db, request, rawId, action, parts, method, body } = ctx;

  if (method === "GET" && parts.length === 1) {
    const { data, error } = await db.rpc("app_list_course_sections");
    checkCommunity(error);
    return json(data ?? []);
  }
  if (method === "POST" && parts.length === 1) {
    const value = createSectionSchema.parse(await body());
    const { data, error } = await db.rpc("app_create_course_section", {
      p_code: value.code,
      p_title: value.title,
      p_subject: value.subject,
      p_semester: value.semester,
      p_description: value.description,
      p_key: value.key,
    });
    checkCommunity(error);
    return json(data, 201);
  }
  if (method === "POST" && rawId === "join" && parts.length === 2) {
    const value = joinSectionSchema.parse(await body());
    const { data, error } = await db.rpc("app_join_course_section", {
      p_join_code: value.joinCode,
    });
    checkCommunity(error);
    if (
      data &&
      typeof data === "object" &&
      "error" in data &&
      typeof (data as { error?: unknown }).error === "string"
    ) {
      checkCommunity({ message: (data as { error: string }).error });
    }
    return json(data);
  }
  if (rawId === "documents") {
    if (method === "GET" && parts.length === 2) {
      const sectionParam = request.nextUrl.searchParams.get("sectionId");
      const { data, error } = await db.rpc("app_list_section_documents", {
        p_section: sectionParam ? uuid.parse(sectionParam) : null,
      });
      checkCommunity(error);
      return json(data ?? []);
    }
    if (method === "PATCH" && action && parts.length === 3) {
      const linkId = uuid.parse(action);
      const value = updateSectionDocSchema.parse(await body());
      const { data, error } = await db.rpc("app_update_section_document", {
        p_section_doc_id: linkId,
        p_name: value.name,
        p_week_number: value.weekNumber ?? null,
        p_tags: value.tags ?? [],
        p_note: value.note ?? "",
        p_pinned: value.pinned ?? false,
      });
      checkCommunity(error);
      return json(data);
    }
    if (method === "DELETE" && action && parts.length === 3) {
      const linkId = uuid.parse(action);
      const deleteFile = request.nextUrl.searchParams.get("deleteFile") === "1";
      const { data, error } = await db.rpc("app_remove_section_document", {
        p_section_doc_id: linkId,
        p_delete_file: deleteFile,
      });
      checkCommunity(error);
      const payload = data && typeof data === "object"
        ? (data as {
            removed?: boolean;
            file_deleted?: boolean;
            storage_objects?: { storage_path?: string; storage_provider?: string }[];
          })
        : null;
      if (payload?.file_deleted && Array.isArray(payload.storage_objects) && payload.storage_objects.length > 0) {
        await cleanupSectionStorageObjects(db, payload.storage_objects);
      }
      return json({
        removed: Boolean(payload?.removed),
        fileDeleted: Boolean(payload?.file_deleted),
      });
    }
  }
  if (rawId && parts.length === 2 && method === "PATCH") {
    const sectionId = uuid.parse(rawId);
    const value = updateSectionSchema.parse(await body());
    const { data, error } = await db.rpc("app_update_course_section", {
      p_section: sectionId,
      p_code: value.code,
      p_title: value.title,
      p_subject: value.subject,
      p_semester: value.semester,
      p_description: value.description,
      p_join_code_enabled: value.joinCodeEnabled,
      p_only_staff_can_post: value.onlyStaffCanPost,
      p_regenerate_code: value.regenerateCode ?? false,
    });
    checkCommunity(error);
    return json(data);
  }
  if (rawId && parts.length === 2 && method === "DELETE") {
    const sectionId = uuid.parse(rawId);
    const { data, error } = await db.rpc("app_delete_course_section", {
      p_section: sectionId,
    });
    checkCommunity(error);
    return json({ deleted: Boolean(data) });
  }
  if (rawId && action === "members") {
    const sectionId = uuid.parse(rawId);
    if (parts.length === 3 && method === "POST") {
      const value = addSectionMembersSchema.parse(await body());
      const { data, error } = await db.rpc("app_add_section_members", {
        p_section: sectionId,
        p_usernames: value.usernames,
        p_class_role: value.classRole ?? "student",
      });
      checkCommunity(error);
      return json(data, 201);
    }
    if (parts.length === 4 && method === "PATCH") {
      const memberId = uuid.parse(parts[3]);
      const value = setSectionRoleSchema.parse(await body());
      const { data, error } = await db.rpc("app_set_section_member_role", {
        p_section: sectionId,
        p_member_id: memberId,
        p_class_role: value.classRole,
      });
      checkCommunity(error);
      return json(data);
    }
    if (parts.length === 4 && method === "DELETE") {
      const memberId = uuid.parse(parts[3]);
      const { data, error } = await db.rpc("app_remove_section_member", {
        p_section: sectionId,
        p_member_id: memberId,
      });
      checkCommunity(error);
      return json(data);
    }
  }
  if (rawId && action === "announcements" && parts.length === 3 && method === "POST") {
    const sectionId = uuid.parse(rawId);
    const value = sectionAnnouncementSchema.parse(await body());
    const { data, error } = await db.rpc("app_post_section_announcement", {
      p_section: sectionId,
      p_title: value.title,
      p_content: value.content,
      p_key: value.key,
    });
    checkCommunity(error);
    return json(data, 201);
  }
  if (rawId && action === "documents" && parts.length === 3 && method === "POST") {
    const sectionId = uuid.parse(rawId);
    const value = attachSectionDocSchema.parse(await body());
    const { data, error } = await db.rpc("app_attach_section_document", {
      p_section: sectionId,
      p_document_id: value.documentId,
      p_week_number: value.weekNumber ?? null,
      p_tags: value.tags ?? [],
      p_note: value.note ?? "",
      p_pinned: value.pinned ?? false,
    });
    checkCommunity(error);
    return json(data, 201);
  }
  if (rawId === "assignments") {
    if (parts.length === 3 && method === "DELETE") {
      const { data, error } = await db.rpc("app_delete_section_assignment", {
        p_assignment: uuid.parse(action),
      });
      checkCommunity(error);
      return json(data);
    }
    if (parts.length === 4 && parts[3] === "submit" && method === "POST") {
      const value = submitAssignmentSchema.parse(await body());
      const { data, error } = await db.rpc("app_submit_section_assignment", {
        p_assignment: uuid.parse(action),
        p_answer_text: value.answerText,
        p_quiz_answers: value.quizAnswers,
      });
      checkCommunity(error);
      return json(data);
    }
    if (parts.length === 4 && parts[3] === "submissions" && method === "GET") {
      const { data, error } = await db.rpc("app_list_assignment_submissions", {
        p_assignment: uuid.parse(action),
      });
      checkCommunity(error);
      return json(data ?? []);
    }
  }
  if (rawId === "submissions" && parts.length === 4 && parts[3] === "grade" && method === "POST") {
    const value = gradeSubmissionSchema.parse(await body());
    const { data, error } = await db.rpc("app_grade_assignment_submission", {
      p_submission: uuid.parse(action),
      p_score: value.score,
      p_feedback: value.feedback,
    });
    checkCommunity(error);
    return json(data);
  }
  if (rawId && action === "assignments" && parts.length === 3) {
    const sectionId = uuid.parse(rawId);
    if (method === "GET") {
      const { data, error } = await db.rpc("app_list_section_assignments", {
        p_section: sectionId,
      });
      checkCommunity(error);
      return json(data ?? []);
    }
    if (method === "POST") {
      const value = createAssignmentSchema.parse(await body());
      const { data, error } = await db.rpc("app_create_section_assignment", {
        p_section: sectionId,
        p_title: value.title,
        p_description: value.description,
        p_week_number: value.weekNumber ?? null,
        p_due_at: value.dueAt ?? null,
        p_assignment_type: value.assignmentType,
        p_quiz_items: value.quizItems ?? [],
        p_max_score: value.maxScore,
      });
      checkCommunity(error);
      return json(data, 201);
    }
  }
  if (rawId && action === "insights" && parts.length === 3 && method === "GET") {
    const { data, error } = await db.rpc("app_section_class_insights", {
      p_section: uuid.parse(rawId),
    });
    checkCommunity(error);
    return json(data);
  }

  throw new ApiError(404, "Không tìm thấy API.");
}
