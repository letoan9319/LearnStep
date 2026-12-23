import { z } from "zod";
import { shareResourceSchema } from "@/core/class-features";
import { groupReactionOptions } from "@/core/group-reactions";
import { stickerIds } from "@/core/pixel-packs";
import { readJsonBody } from "@/core/request-security";
import { documentSubjectSchema, subjectSchema, uuid } from "@/core/validation";
import {
  checkCommunity,
  emptyBodySchema,
  imageBinaryResponse,
  json,
  type ApiContext,
} from "@/features/shared/api-context";

const createGroupSchema = z
  .object({
    name: z.string().trim().min(3).max(80),
    subject: subjectSchema,
    description: z.string().trim().max(500).default(""),
    key: uuid,
  })
  .strict();

const groupImageSchema = z
  .object({
    content: z.string().trim().max(2000),
    key: uuid,
    image: z.string().min(16).max(699052).regex(/^[A-Za-z0-9+/]+={0,2}$/),
    mime: z.enum(["image/png", "image/jpeg", "image/webp"]),
    replyToId: uuid.nullable().optional(),
  })
  .strict();

const groupMessageSchema = z
  .object({
    content: z.string().trim().min(1).max(2000),
    key: uuid,
    replyToId: uuid.nullable().optional(),
  })
  .strict();

const groupStickerSchema = z
  .object({
    sticker: z.enum(stickerIds),
    key: uuid,
    replyToId: uuid.nullable().optional(),
  })
  .strict();

const editMessageSchema = z
  .object({
    content: z.string().trim().max(2000),
  })
  .strict();

const pinMessageSchema = z
  .object({
    pinned: z.boolean(),
  })
  .strict();

const openDirectSchema = z
  .object({
    targetUserId: uuid,
  })
  .strict();

const readNotificationsSchema = z.object({ id: uuid.optional() }).strict();

export async function handleCommunityApi(ctx: ApiContext): Promise<Response | null> {
  const { db, user, request, resource, rawId, action, parts, method, body } = ctx;

  if (resource === "notifications") {
    if (method === "GET" && parts.length === 1) {
      const messageKinds = ["group_message", "direct_message"];
      let { data, error } = await db.from("notifications")
        .select("id,kind,title,body,conversation_id,group_id,direct_thread_id,unread_count,sender_name,source_name,source_type,created_at,read_at")
        .eq("user_id", user.id)
        .in("kind", messageKinds)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(50);
      if (error?.code === "42703") {
        const fallback = await db.from("notifications")
          .select("id,kind,title,body,conversation_id,group_id,direct_thread_id,created_at,read_at")
          .eq("user_id", user.id)
          .in("kind", messageKinds)
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .limit(50);
        data = fallback.data as typeof data;
        error = fallback.error;
      }
      checkCommunity(error);
      const { count, error: countError } = await db.from("notifications")
        .select("id", { count: "exact", head: true })
        .eq("user_id", user.id)
        .in("kind", messageKinds)
        .is("read_at", null);
      checkCommunity(countError);
      return json({ items: data ?? [], unread: count ?? 0 });
    }
    if (method === "POST" && rawId === "read" && parts.length === 2) {
      const value = readNotificationsSchema.parse(await body());
      const { error } = await db.rpc("app_read_notifications", { p_id: value.id ?? null });
      checkCommunity(error);
      return json({ ok: true });
    }
    return null;
  }

  if (resource === "groups") {
    await ctx.requireFlag("feature.study_groups");

    if (method === "GET" && parts.length === 1) {
      const subject = request.nextUrl.searchParams.get("subject");
      const { data, error } = await db.rpc("app_list_groups", {
        p_subject: subject === null ? null : documentSubjectSchema.parse(subject),
      });
      checkCommunity(error);
      return json((data ?? []).map((group: { owner_id: string }) => ({ ...group, owned: group.owner_id === user.id })));
    }
    if (method === "POST" && parts.length === 1) {
      const value = createGroupSchema.parse(await body());
      const { data, error } = await db.rpc("app_create_group", {
        p_name: value.name,
        p_subject: value.subject,
        p_description: value.description,
        p_key: value.key,
      });
      checkCommunity(error);
      return json(data, 201);
    }
    if (action === "members" && parts.length === 3 && method === "GET") {
      const { data, error } = await db.rpc("app_group_members", { p_group: uuid.parse(rawId) });
      checkCommunity(error);
      return json(data);
    }
    if (action === "members" && parts.length === 4 && method === "DELETE") {
      const { data, error } = await db.rpc("app_remove_group_member", {
        p_group: uuid.parse(rawId),
        p_member: uuid.parse(parts[3]),
      });
      checkCommunity(error);
      return json(data);
    }
    if (parts.length === 2 && method === "DELETE") {
      const { error } = await db.rpc("app_delete_group", { p_group: uuid.parse(rawId) });
      checkCommunity(error);
      return json({ ok: true });
    }
    if (action === "settings" && parts.length === 3 && method === "POST") {
      const value = createGroupSchema.pick({ name: true, description: true }).parse(await body());
      const { data, error } = await db.rpc("app_update_group", {
        p_group: uuid.parse(rawId),
        p_name: value.name,
        p_description: value.description,
      });
      checkCommunity(error);
      return json(data);
    }
    if (action === "pinned" && parts.length === 3 && method === "GET") {
      const { data, error } = await db.rpc("app_group_pinned_messages", { p_group: uuid.parse(rawId) });
      checkCommunity(error);
      return json(data ?? []);
    }
    if (rawId === "resources") {
      if (parts.length === 3 && method === "DELETE") {
        const { data, error } = await db.rpc("app_delete_group_resource", {
          p_resource: uuid.parse(action),
        });
        checkCommunity(error);
        return json(data);
      }
      if (parts.length === 4 && parts[3] === "clone" && method === "POST") {
        emptyBodySchema.parse(await body());
        const { data, error } = await db.rpc("app_clone_group_resource", {
          p_resource: uuid.parse(action),
        });
        checkCommunity(error);
        return json(data, 201);
      }
    }
    if (rawId && action === "resources" && parts.length === 3) {
      const groupId = uuid.parse(rawId);
      if (method === "GET") {
        const { data, error } = await db.rpc("app_list_group_resources", { p_group: groupId });
        checkCommunity(error);
        return json(data ?? []);
      }
      if (method === "POST") {
        const value = shareResourceSchema.parse(await body());
        const { data, error } = await db.rpc("app_share_group_resource", {
          p_group: groupId,
          p_kind: value.kind,
          p_title: value.title,
          p_subject: value.subject,
          p_topic: value.topic,
          p_payload: value.payload,
        });
        checkCommunity(error);
        return json(data, 201);
      }
    }
    if (action === "images" && parts.length === 3 && method === "POST") {
      const value = groupImageSchema.parse(await readJsonBody(request, 710_000));
      const { data, error } = await db.rpc("app_post_group_image_message", {
        p_group: uuid.parse(rawId),
        p_content: value.content,
        p_key: value.key,
        p_image: value.image,
        p_mime: value.mime,
        ...(value.replyToId ? { p_reply_to: value.replyToId } : {}),
      });
      checkCommunity(error);
      return json(data, 201);
    }
    if (action === "images" && parts.length === 4 && method === "GET") {
      const { data, error } = await db.rpc("app_get_group_message_image", {
        p_group: uuid.parse(rawId),
        p_message: uuid.parse(parts[3]),
      });
      checkCommunity(error);
      return imageBinaryResponse(data);
    }
    if (action === "messages" && parts.length === 4 && method === "PATCH") {
      const value = editMessageSchema.parse(await body());
      const { data, error } = await db.rpc("app_edit_group_message", {
        p_group: uuid.parse(rawId),
        p_message: uuid.parse(parts[3]),
        p_content: value.content,
      });
      checkCommunity(error);
      return json(data);
    }
    if (action === "messages" && parts.length === 4 && method === "DELETE") {
      const { data, error } = await db.rpc("app_delete_group_message", {
        p_group: uuid.parse(rawId),
        p_message: uuid.parse(parts[3]),
      });
      checkCommunity(error);
      return json(data);
    }
    if (action === "messages" && parts.length === 5 && parts[4] === "pin" && method === "POST") {
      const value = pinMessageSchema.parse(await body());
      const { data, error } = await db.rpc("app_set_group_pin", {
        p_group: uuid.parse(rawId),
        p_message: uuid.parse(parts[3]),
        p_pinned: value.pinned,
      });
      checkCommunity(error);
      return json(data ?? []);
    }
    if (action === "messages" && parts.length === 5 && parts[4] === "reaction" && method === "POST") {
      const value = z.object({ reaction: z.enum(Object.keys(groupReactionOptions)).nullable() }).strict().parse(await body());
      const { data, error } = await db.rpc("app_set_group_reaction", {
        p_group: uuid.parse(rawId),
        p_message: uuid.parse(parts[3]),
        p_reaction: value.reaction,
      });
      checkCommunity(error);
      return json(data ?? []);
    }
    if (parts.length === 3 && ["join", "leave", "messages", "stickers"].includes(action ?? "")) {
      const id = uuid.parse(rawId);
      if (method === "POST" && ["join", "leave"].includes(action ?? "")) {
        emptyBodySchema.parse(await body());
        const { data, error } = await db.rpc(action === "join" ? "app_join_group" : "app_leave_group", { p_group: id });
        checkCommunity(error);
        return json(action === "leave" ? { ok: true } : data);
      }
      if (action === "messages" && method === "GET") {
        const before = request.nextUrl.searchParams.get("before");
        const { data, error } = await db.rpc("app_group_messages", {
          p_group: id,
          p_before: before === null ? null : z.iso.datetime({ offset: true }).parse(before),
        });
        checkCommunity(error);
        return json(data ?? []);
      }
      if (action === "messages" && method === "POST") {
        const value = groupMessageSchema.parse(await body());
        const { data, error } = await db.rpc("app_post_group_message", {
          p_group: id,
          p_content: value.content,
          p_key: value.key,
          ...(value.replyToId ? { p_reply_to: value.replyToId } : {}),
        });
        checkCommunity(error);
        return json(data, 201);
      }
      if (action === "stickers" && method === "POST") {
        const value = groupStickerSchema.parse(await body());
        const { data, error } = await db.rpc("app_post_group_sticker", {
          p_group: id,
          p_sticker: value.sticker,
          p_key: value.key,
          ...(value.replyToId ? { p_reply_to: value.replyToId } : {}),
        });
        checkCommunity(error);
        return json(data, 201);
      }
    }
    return null;
  }

  if (resource === "direct") {
    await ctx.requireFlag("feature.direct_messages");

    if (method === "GET" && parts.length === 1) {
      const { data, error } = await db.rpc("app_list_direct_threads");
      checkCommunity(error);
      return json(data ?? []);
    }
    if (method === "GET" && parts.length === 2 && rawId === "users") {
      const search = (request.nextUrl.searchParams.get("q") ?? "").trim().slice(0, 60);
      const { data, error } = await db.rpc("app_search_learners", { p_query: search });
      checkCommunity(error);
      return json(data ?? []);
    }
    if (method === "POST" && parts.length === 2 && rawId === "open") {
      const value = openDirectSchema.parse(await body());
      const { data, error } = await db.rpc("app_open_direct_thread", { p_target: value.targetUserId });
      checkCommunity(error);
      return json(data);
    }
    if (parts.length >= 3) {
      const id = uuid.parse(rawId);
      if (action === "messages" && parts.length === 3 && method === "GET") {
        const before = request.nextUrl.searchParams.get("before");
        const { data, error } = await db.rpc("app_direct_messages", {
          p_thread: id,
          p_before: before === null ? null : z.iso.datetime({ offset: true }).parse(before),
        });
        checkCommunity(error);
        return json(data ?? []);
      }
      if (action === "messages" && parts.length === 3 && method === "POST") {
        const value = groupMessageSchema.parse(await body());
        const { data, error } = await db.rpc("app_post_direct_message", {
          p_thread: id,
          p_content: value.content,
          p_key: value.key,
          ...(value.replyToId ? { p_reply_to: value.replyToId } : {}),
        });
        checkCommunity(error);
        return json(data, 201);
      }
      if (action === "messages" && parts.length === 4 && method === "PATCH") {
        const value = editMessageSchema.parse(await body());
        const { data, error } = await db.rpc("app_edit_direct_message", {
          p_thread: id,
          p_message: uuid.parse(parts[3]),
          p_content: value.content,
        });
        checkCommunity(error);
        return json(data);
      }
      if (action === "messages" && parts.length === 4 && method === "DELETE") {
        const { data, error } = await db.rpc("app_delete_direct_message", {
          p_thread: id,
          p_message: uuid.parse(parts[3]),
        });
        checkCommunity(error);
        return json(data);
      }
      if (action === "images" && parts.length === 3 && method === "POST") {
        const value = groupImageSchema.parse(await readJsonBody(request, 710_000));
        const { data, error } = await db.rpc("app_post_direct_image_message", {
          p_thread: id,
          p_content: value.content,
          p_key: value.key,
          p_image: value.image,
          p_mime: value.mime,
          ...(value.replyToId ? { p_reply_to: value.replyToId } : {}),
        });
        checkCommunity(error);
        return json(data, 201);
      }
      if (action === "images" && parts.length === 4 && method === "GET") {
        const { data, error } = await db.rpc("app_get_direct_message_image", {
          p_thread: id,
          p_message: uuid.parse(parts[3]),
        });
        checkCommunity(error);
        return imageBinaryResponse(data);
      }
      if (action === "stickers" && parts.length === 3 && method === "POST") {
        const value = groupStickerSchema.parse(await body());
        const { data, error } = await db.rpc("app_post_direct_sticker", {
          p_thread: id,
          p_sticker: value.sticker,
          p_key: value.key,
          ...(value.replyToId ? { p_reply_to: value.replyToId } : {}),
        });
        checkCommunity(error);
        return json(data, 201);
      }
      if (action === "read" && parts.length === 3 && method === "POST") {
        emptyBodySchema.parse(await body());
        const { error } = await db.rpc("app_mark_direct_read", { p_thread: id });
        checkCommunity(error);
        return json({ ok: true });
      }
    }
  }

  return null;
}
