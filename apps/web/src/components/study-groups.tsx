"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import Image from "next/image";
import type { FormEvent } from "react";
import { groupReactionOptions, type GroupReaction, type GroupReactionSummary } from "@/core/group-reactions";
import {
  getStickerSrc,
  isStickerId,
  stickerCatalog,
  stickerLabels,
  stickerPackIds,
  stickerPackLabels,
  stickersByPack,
  type AvatarId,
  type StickerId,
  type StickerPackId,
} from "@/core/pixel-packs";
import { PixelAvatar } from "./pixel-avatar";
import { PixelNavigationIcon, SidebarIcon } from "./sidebar-icon";
import { normalizeSearch } from "@/core/document-catalog";
import {
  detectMentionToken,
  formatDateDivider,
  formatGroupMentions,
  insertMathTemplate,
  insertMentionToken,
  isSameCalendarDay,
  mergeChronologicalMessages,
  shouldGroupMessage,
} from "@/core/chat-formatting";
import {
  assignableClassRoles,
  classRoleLabels,
  sectionSubjects,
  subjectLabel,
  type AssignableClassRole,
  type ClassRole,
  type CourseSection,
  type SectionDocument,
  type SectionSubject,
} from "@/core/course-sections";
import type { UserPermissions } from "@/core/roles";
import type { StudyDocument } from "@/core/types";
import { subjects } from "@/core/validation";
import { CourseSectionMaterials } from "./course-section-materials";
import { GroupSharedResourcesModal } from "./group-shared-resources-modal";
import { Markdown } from "./markdown";
import { SectionAssignmentsModal } from "./section-assignments-modal";
import { SectionInsightsModal } from "./section-insights-modal";
import { SelectField } from "./select-field";
import { useBackLayer } from "./back-layer";
import { BACK_LEVEL } from "@/core/back-stack";
import styles from "./study-groups.module.css";

type Subject = keyof typeof subjects;
type StudyGroup = {
  id: string;
  owner_id: string;
  subject: SectionSubject;
  name: string;
  description: string;
  created_at: string;
  member_count: number;
  joined: boolean;
  owned?: boolean;
  kind?: "community" | "class_section";
  section_id?: string | null;
  course_code?: string | null;
  semester?: string | null;
  join_code?: string | null;
  join_code_enabled?: boolean;
  only_staff_can_post?: boolean;
  my_class_role?: ClassRole | null;
  lecturer_id?: string | null;
  lecturer_username?: string | null;
  document_count?: number;
};

type ReplyPreview = {
  id: string;
  user_id: string;
  username: string;
  content: string;
  has_image?: boolean;
  sticker_id?: StickerId | null;
  deleted_at?: string | null;
};

type ChatMessage = {
  id: string;
  group_id?: string;
  thread_id?: string;
  user_id: string;
  username: string | null;
  content: string;
  has_image?: boolean;
  sticker_id?: StickerId | null;
  avatar_id?: AvatarId | null;
  is_lecturer?: boolean;
  class_role?: ClassRole | null;
  reactions?: GroupReactionSummary[];
  reply_to_id?: string | null;
  reply_to?: ReplyPreview | null;
  edited_at?: string | null;
  deleted_at?: string | null;
  pinned_at?: string | null;
  pinned_by?: string | null;
  pinned_by_username?: string | null;
  created_at: string;
};

type GroupMember = {
  id: string;
  username: string;
  is_owner: boolean;
  is_lecturer?: boolean;
  class_role?: ClassRole | null;
  avatar_id?: AvatarId | null;
};

type GroupRoster = {
  can_edit: boolean;
  can_manage_section?: boolean;
  can_add_members?: boolean;
  members: GroupMember[];
};

type LearnerSummary = {
  id: string;
  username: string;
  avatar_id?: AvatarId | null;
};

type DirectThread = {
  id: string;
  created_at: string;
  last_message_at: string;
  peer: LearnerSummary;
  last_message_preview: string;
  last_sender_id: string | null;
  unread_count: number;
};

const groupEmojis = [0x1f600, 0x1f602, 0x1f914, 0x1f44d, 0x1f64c, 0x2764, 0x1f4da, 0x1f389];
type MessageSnapshot = { roomKey: string; items: ChatMessage[] | null };
type RetryKey = { signature: string; key: string };

class CommunityError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

async function responseData(response: Response) {
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    const text = result?.code === "GROUP_OWNER"
      ? "Bạn là người tạo nhóm nên chưa thể rời nhóm. Hãy tiếp tục quản lý nhóm của mình."
      : typeof result?.error === "string" ? result.error : "Không thể kết nối với nhóm học. Vui lòng thử lại.";
    throw new CommunityError(text, response.status, result?.code);
  }
  return result;
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : "Không thể kết nối. Vui lòng thử lại.";
}

function messageTime(value: string, full = false) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString("vi-VN", full
    ? { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }
    : { hour: "2-digit", minute: "2-digit" });
}

export function snippetForMessage(message: {
  content: string;
  has_image?: boolean;
  sticker_id?: StickerId | null;
  deleted_at?: string | null;
}) {
  if (message.deleted_at) return "Tin nhắn đã được thu hồi";
  if (message.sticker_id) return `[Nhãn dán: ${stickerLabels[message.sticker_id] ?? message.sticker_id}]`;
  const trimmed = message.content.trim();
  if (message.has_image && !trimmed) return "[Hình ảnh]";
  if (message.has_image) return `[Ảnh] ${trimmed}`;
  return trimmed;
}

const subjectOptions = Object.entries(subjects).map(([value, label]) => ({ value, label }));
const sectionSubjectOptions = Object.entries(sectionSubjects).map(([value, label]) => ({ value, label }));
const filterOptions = [{ value: "", label: "Tất cả môn học" }, ...subjectOptions];

function sectionToGroup(section: CourseSection, userId: string): StudyGroup {
  return {
    id: section.group_id,
    owner_id: section.lecturer_id,
    subject: section.subject,
    name: `${section.code} - ${section.title}`,
    description: section.description,
    created_at: section.created_at,
    member_count: section.member_count,
    joined: true,
    owned: section.lecturer_id === userId,
    kind: "class_section",
    section_id: section.id,
    course_code: section.code,
    semester: section.semester,
    join_code: section.join_code,
    join_code_enabled: section.join_code_enabled,
    only_staff_can_post: section.only_staff_can_post,
    my_class_role: section.my_class_role,
    lecturer_id: section.lecturer_id,
    lecturer_username: section.lecturer_username,
    document_count: section.document_count,
  };
}

function ChatActionGlyph({ kind }: { kind: "reply" | "pin" | "edit" | "delete" | "direct" }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      {kind === "reply" && (
        <>
          <polyline points="9 14 4 9 9 4" />
          <path d="M20 20v-7a4 4 0 0 0-4-4H4" />
        </>
      )}
      {kind === "pin" && (
        <>
          <path d="M12 17v5" />
          <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76Z" />
        </>
      )}
      {kind === "edit" && (
        <>
          <path d="M12 20h9" />
          <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
        </>
      )}
      {kind === "delete" && (
        <>
          <path d="M3 6h18" />
          <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
          <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
        </>
      )}
      {kind === "direct" && (
        <>
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z" />
        </>
      )}
    </svg>
  );
}

function GroupMembers({
  group,
  userId,
  section,
  initialRoster,
  onRosterLoaded,
  onOpenDirect,
  onSaved,
  onDeleted,
  onSectionChanged,
}: {
  group: StudyGroup;
  userId: string;
  section?: CourseSection | null;
  initialRoster: GroupRoster | null;
  onRosterLoaded: (roster: GroupRoster) => void;
  onOpenDirect: (targetUserId: string) => void;
  onSaved: (group: StudyGroup, notice: string) => void;
  onDeleted: () => void;
  onSectionChanged?: () => void;
}) {
  const [roster, setRoster] = useState<GroupRoster | null>(initialRoster);
  const [error, setError] = useState("");
  const [panelNotice, setPanelNotice] = useState("");
  const [retry, setRetry] = useState(0);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [addInput, setAddInput] = useState("");
  const [addRole, setAddRole] = useState<AssignableClassRole>("student");
  const [secCode, setSecCode] = useState(section?.code ?? "");
  const [secTitle, setSecTitle] = useState(section?.title ?? "");
  const [secSubject, setSecSubject] = useState<SectionSubject>(section?.subject ?? "general");
  const [secSemester, setSecSemester] = useState(section?.semester ?? "");
  const [secDesc, setSecDesc] = useState(section?.description ?? "");
  const [secJoinEnabled, setSecJoinEnabled] = useState(section?.join_code_enabled ?? true);
  const [secStaffOnly, setSecStaffOnly] = useState(section?.only_staff_can_post ?? false);
  const pending = useRef<AbortController | null>(null);
  const id = useId();

  useEffect(() => {
    if (!section) return;
    setSecCode(section.code);
    setSecTitle(section.title);
    setSecSubject(section.subject);
    setSecSemester(section.semester);
    setSecDesc(section.description);
    setSecJoinEnabled(section.join_code_enabled);
    setSecStaffOnly(section.only_staff_can_post);
  }, [section]);

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    void fetch(`/api/groups/${group.id}/members`, { cache: "no-store", signal: controller.signal })
      .then(responseData)
      .then((value) => {
        if (!Array.isArray(value?.members)) throw new Error("Danh sách thành viên chưa sẵn sàng.");
        if (!controller.signal.aborted) {
          setRoster(value);
          onRosterLoaded(value);
        }
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(errorText(err));
      });
    return () => controller.abort();
  }, [group.id, group.member_count, onRosterLoaded, retry]);

  useEffect(() => () => pending.current?.abort(), []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setSaving(true);
    setError("");
    setPanelNotice("");
    const fields = new FormData(event.currentTarget);
    try {
      const updated = await responseData(await fetch(`/api/groups/${group.id}/settings`, {
        method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: String(fields.get("name")).trim(), description: String(fields.get("description")).trim() }),
      }));
      if (!controller.signal.aborted) {
        onSaved(updated, "Đã lưu thông tin nhóm.");
        setEditing(false);
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(errorText(err));
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  async function saveSectionSettings(event: FormEvent<HTMLFormElement>, regenerateCode = false) {
    event.preventDefault();
    if (pending.current || !section) return;
    const controller = new AbortController();
    pending.current = controller;
    setSaving(true);
    setError("");
    setPanelNotice("");
    try {
      const updated: CourseSection = await responseData(await fetch(`/api/sections/${section.id}`, {
        method: "PATCH",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: secCode.trim(),
          title: secTitle.trim(),
          subject: secSubject,
          semester: secSemester.trim(),
          description: secDesc.trim(),
          joinCodeEnabled: secJoinEnabled,
          onlyStaffCanPost: secStaffOnly,
          regenerateCode,
        }),
      }));
      if (!controller.signal.aborted) {
        onSaved(
          sectionToGroup(updated, userId),
          regenerateCode ? `Đã tạo mã lớp mới: ${updated.join_code ?? ""}` : "Đã lưu cài đặt lớp học phần.",
        );
        onSectionChanged?.();
        if (!regenerateCode) setEditing(false);
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(errorText(err));
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  async function addMembers(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || !section) return;
    const usernames = addInput
      .split(/[\n,;]+/)
      .map((item) => item.trim())
      .filter(Boolean)
      .slice(0, 50);
    if (usernames.length === 0) return;
    const controller = new AbortController();
    pending.current = controller;
    setSaving(true);
    setError("");
    setPanelNotice("");
    try {
      const result = await responseData(await fetch(`/api/sections/${section.id}/members`, {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          usernames,
          classRole: roster?.can_manage_section ? addRole : "student",
        }),
      }));
      if (!controller.signal.aborted) {
        const added = Array.isArray(result?.added) ? result.added.length : 0;
        const already = Array.isArray(result?.already_enrolled) ? result.already_enrolled.length : 0;
        const missing = Array.isArray(result?.not_found) ? (result.not_found as string[]) : [];
        const parts = [`Đã thêm ${added} thành viên`];
        if (already > 0) parts.push(`${already} đã ở trong lớp`);
        if (missing.length > 0) parts.push(`không tìm thấy: ${missing.join(", ")}`);
        setPanelNotice(parts.join(" · ") + ".");
        setAddInput("");
        setRetry((value) => value + 1);
        onSectionChanged?.();
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(errorText(err));
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  async function changeMemberRole(member: GroupMember, nextRole: AssignableClassRole) {
    if (pending.current || !section || !roster?.can_manage_section) return;
    const controller = new AbortController();
    pending.current = controller;
    setSaving(true);
    setError("");
    setPanelNotice("");
    try {
      await responseData(await fetch(`/api/sections/${section.id}/members/${member.id}`, {
        method: "PATCH",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ classRole: nextRole }),
      }));
      if (!controller.signal.aborted) {
        const nextMembers = roster.members.map((item) =>
          item.id === member.id ? { ...item, class_role: nextRole } : item,
        );
        const nextRoster = { ...roster, members: nextMembers };
        setRoster(nextRoster);
        onRosterLoaded(nextRoster);
        setPanelNotice(`Đã cập nhật chức vụ của ${member.username}: ${classRoleLabels[nextRole]}.`);
        onSectionChanged?.();
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(errorText(err));
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  async function moderate(member?: GroupMember) {
    if (pending.current || (!roster?.can_edit && !roster?.can_manage_section) || member?.is_owner) return;
    const prompt = member
      ? section
        ? `Loại ${member.username} khỏi lớp học phần ${section.code}? Sinh viên sẽ mất quyền xem tài liệu riêng của lớp.`
        : `Loại ${member.username} khỏi nhóm? Tin nhắn đã gửi của thành viên này sẽ được giữ lại.`
      : section
        ? `Xóa lớp học phần “${section.code} - ${section.title}”? Nhóm lớp, danh sách đăng ký và liên kết tài liệu sẽ bị gỡ.`
        : `Xóa nhóm “${group.name}”? Tin nhắn và ảnh đính kèm trong nhóm sẽ bị xóa vĩnh viễn.`;
    if (!window.confirm(prompt)) return;

    const controller = new AbortController();
    pending.current = controller;
    setSaving(true);
    setError("");
    const url = section
      ? `/api/sections/${section.id}${member ? `/members/${member.id}` : ""}`
      : `/api/groups/${group.id}${member ? `/members/${member.id}` : ""}`;
    try {
      const result = await responseData(await fetch(url, {
        method: "DELETE", signal: controller.signal, headers: { "Content-Type": "application/json" },
      }));
      if (controller.signal.aborted) return;
      if (member && roster) {
        const nextRoster = { ...roster, members: roster.members.filter((item) => item.id !== member.id) };
        setRoster(nextRoster);
        onRosterLoaded(nextRoster);
        setRetry((value) => value + 1);
        onSaved(section ? sectionToGroup(result, userId) : result, `Đã loại ${member.username}.`);
        if (section) onSectionChanged?.();
      } else {
        onDeleted();
        if (section) onSectionChanged?.();
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(errorText(err));
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return (
    <section className={styles.membersPanel} aria-label="Thành viên và thông tin nhóm">
      {group.description && <p className={styles.memberDescription}>{group.description}</p>}
      {panelNotice && <p className={styles.notice} role="status">{panelNotice}</p>}
      {error && <p role="alert">{error}</p>}
      {!roster && (error
        ? <button type="button" className={styles.leaveButton} onClick={() => setRetry(retry + 1)}>Thử lại</button>
        : <p role="status">Đang tải thành viên…</p>)}
      {roster && (
        <>
          {section && roster.can_add_members && (
            <form className={styles.sectionAddForm} onSubmit={(event) => void addMembers(event)}>
              <label htmlFor={`${id}-add-users`}>Thêm sinh viên theo username (phẩy hoặc xuống dòng)</label>
              <textarea
                id={`${id}-add-users`}
                rows={2}
                value={addInput}
                placeholder="nguyen_an, tran_binh"
                disabled={saving}
                onChange={(event) => setAddInput(event.target.value)}
              />
              <div className={styles.sectionAddRow}>
                {roster.can_manage_section && (
                  <select
                    aria-label="Chức vụ khi thêm"
                    value={addRole}
                    disabled={saving}
                    onChange={(event) => setAddRole(event.target.value as AssignableClassRole)}
                  >
                    {assignableClassRoles.map((role) => (
                      <option key={role} value={role}>{classRoleLabels[role]}</option>
                    ))}
                  </select>
                )}
                <button type="submit" className={styles.primaryButton} disabled={saving || !addInput.trim()}>
                  {saving ? "Đang thêm…" : "Thêm vào lớp"}
                </button>
              </div>
            </form>
          )}
          <ul className={styles.memberList}>
            {roster.members.map((member) => (
              <li key={member.id}>
                <PixelAvatar className={styles.memberAvatar} avatar={member.avatar_id} username={member.username} />
                <strong>{member.username}</strong>
                {member.class_role && member.class_role !== "student" && (
                  <span className={styles.classRoleTag} data-role={member.class_role}>
                    {classRoleLabels[member.class_role]}
                  </span>
                )}
                {member.is_lecturer && member.class_role !== "lecturer" && (
                  <span className={styles.lecturerTag}>Giảng viên</span>
                )}
                {!section && member.is_owner && <span className={styles.subjectTag}>Chủ nhóm</span>}
                {section && roster.can_manage_section && !member.is_owner && member.id !== section.lecturer_id && (
                  <select
                    aria-label={`Chức vụ của ${member.username}`}
                    className={styles.roleSelect}
                    value={member.class_role && member.class_role !== "lecturer" ? member.class_role : "student"}
                    disabled={saving || editing}
                    onChange={(event) => void changeMemberRole(member, event.target.value as AssignableClassRole)}
                  >
                    {assignableClassRoles.map((role) => (
                      <option key={role} value={role}>{classRoleLabels[role]}</option>
                    ))}
                  </select>
                )}
                {member.id !== userId && (
                  <button
                    type="button"
                    className={styles.dmMemberButton}
                    disabled={saving || editing}
                    aria-label={`Nhắn riêng với ${member.username}`}
                    onClick={() => onOpenDirect(member.id)}
                  >
                    Nhắn riêng
                  </button>
                )}
                {!member.is_owner && (roster.can_edit || roster.can_manage_section) && (
                  <button
                    type="button"
                    className={styles.dangerButton}
                    disabled={saving || editing}
                    aria-label={`Loại ${member.username} khỏi nhóm`}
                    onClick={() => void moderate(member)}
                  >
                    Loại
                  </button>
                )}
              </li>
            ))}
          </ul>
          {(roster.can_edit || roster.can_manage_section) && !editing && (
            <div className={styles.memberActions}>
              <button type="button" className={styles.leaveButton} disabled={saving} onClick={() => setEditing(true)}>
                {section ? "Cài đặt lớp học phần" : "Sửa thông tin nhóm"}
              </button>
              <button type="button" className={styles.dangerButton} disabled={saving} onClick={() => void moderate()}>
                {section ? "Xóa lớp học phần" : "Xóa nhóm"}
              </button>
            </div>
          )}
          {editing && !section && (
            <form className={styles.createForm} onSubmit={save}>
              <label htmlFor={`${id}-name`}>Tên nhóm</label>
              <input id={`${id}-name`} name="name" defaultValue={group.name} minLength={3} maxLength={80} required disabled={saving} />
              <label htmlFor={`${id}-description`}>Giới thiệu</label>
              <textarea id={`${id}-description`} name="description" defaultValue={group.description} maxLength={500} disabled={saving} />
              <div className={styles.formActions}>
                <button type="button" className={styles.secondaryButton} disabled={saving} onClick={() => { setEditing(false); setError(""); }}>
                  Hủy
                </button>
                <button type="submit" className={styles.primaryButton} disabled={saving}>
                  {saving ? "Đang lưu…" : "Lưu thay đổi"}
                </button>
              </div>
            </form>
          )}
          {editing && section && (
            <form className={styles.createForm} onSubmit={(event) => void saveSectionSettings(event, false)}>
              <label htmlFor={`${id}-sec-code`}>Mã học phần</label>
              <input id={`${id}-sec-code`} value={secCode} onChange={(e) => setSecCode(e.target.value)} minLength={2} maxLength={32} required disabled={saving} />
              <label htmlFor={`${id}-sec-title`}>Tên lớp học phần</label>
              <input id={`${id}-sec-title`} value={secTitle} onChange={(e) => setSecTitle(e.target.value)} minLength={3} maxLength={120} required disabled={saving} />
              <label htmlFor={`${id}-sec-subject`}>Môn học</label>
              <select id={`${id}-sec-subject`} value={secSubject} onChange={(e) => setSecSubject(e.target.value as SectionSubject)} disabled={saving}>
                {sectionSubjectOptions.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
              <label htmlFor={`${id}-sec-sem`}>Học kỳ</label>
              <input id={`${id}-sec-sem`} value={secSemester} onChange={(e) => setSecSemester(e.target.value)} maxLength={40} disabled={saving} />
              <label htmlFor={`${id}-sec-desc`}>Mô tả</label>
              <textarea id={`${id}-sec-desc`} value={secDesc} onChange={(e) => setSecDesc(e.target.value)} maxLength={500} disabled={saving} />
              <label className={styles.joinedFilter}>
                <input type="checkbox" checked={secJoinEnabled} onChange={(e) => setSecJoinEnabled(e.target.checked)} disabled={saving} />
                Cho phép sinh viên tự tham gia bằng mã lớp
              </label>
              <label className={styles.joinedFilter}>
                <input type="checkbox" checked={secStaffOnly} onChange={(e) => setSecStaffOnly(e.target.checked)} disabled={saving} />
                Chỉ giảng viên và ban cán sự được gửi tin nhắn
              </label>
              <div className={styles.formActions}>
                <button type="button" className={styles.secondaryButton} disabled={saving} onClick={(e) => void saveSectionSettings(e as unknown as FormEvent<HTMLFormElement>, true)}>
                  Tạo mã lớp mới
                </button>
                <button type="button" className={styles.secondaryButton} disabled={saving} onClick={() => { setEditing(false); setError(""); }}>
                  Hủy
                </button>
                <button type="submit" className={styles.primaryButton} disabled={saving}>
                  {saving ? "Đang lưu…" : "Lưu cài đặt"}
                </button>
              </div>
            </form>
          )}
        </>
      )}
    </section>
  );
}

export function StudyGroups({
  initialGroupId,
  onSelectGroup,
  initialDirectThreadId,
  onSelectDirectThread,
  userId,
  username,
  permissions,
  sections = [],
  sectionDocuments = [],
  personalDocuments = [],
  selectedDocuments = [],
  online = true,
  onChooseDocument,
  onSectionsChanged,
}: {
  initialGroupId?: string | null;
  onSelectGroup?: (id: string | null) => void;
  initialDirectThreadId?: string | null;
  onSelectDirectThread?: (id: string | null) => void;
  username?: string;
  userId: string;
  permissions?: UserPermissions;
  sections?: CourseSection[];
  sectionDocuments?: SectionDocument[];
  personalDocuments?: StudyDocument[];
  selectedDocuments?: string[];
  online?: boolean;
  onChooseDocument?: (id: string) => void;
  onSectionsChanged?: () => void;
}) {
  const [sidebarMode, setSidebarMode] = useState<"classes" | "groups" | "direct">(initialDirectThreadId ? "direct" : "groups");
  const [creatingSection, setCreatingSection] = useState(false);
  const [sectionCode, setSectionCode] = useState("");
  const [sectionTitle, setSectionTitle] = useState("");
  const [sectionSubject, setSectionSubject] = useState<SectionSubject>("calculus");
  const [sectionSemester, setSectionSemester] = useState("");
  const [sectionDesc, setSectionDesc] = useState("");
  const [sectionBusy, setSectionBusy] = useState(false);
  const [sectionError, setSectionError] = useState("");
  const [joinCodeInput, setJoinCodeInput] = useState("");
  const [joiningSection, setJoiningSection] = useState(false);
  const [showClassMaterials, setShowClassMaterials] = useState(false);
  const [showAnnouncementForm, setShowAnnouncementForm] = useState(false);
  const [assignmentsOpen, setAssignmentsOpen] = useState(false);
  const [insightsOpen, setInsightsOpen] = useState(false);
  const [sharedResourcesOpen, setSharedResourcesOpen] = useState(false);
  const [annTitle, setAnnTitle] = useState("");
  const [annContent, setAnnContent] = useState("");
  const [annBusy, setAnnBusy] = useState(false);
  const [subject, setSubject] = useState("");
  const [groupQuery, setGroupQuery] = useState("");
  const [joinedOnly, setJoinedOnly] = useState(false);
  const [memberRoom, setMemberRoom] = useState<string | null>(null);
  const [messageSearch, setMessageSearch] = useState<{ room: string; query: string } | null>(null);
  const [groupSnapshot, setGroupSnapshot] = useState<{ subject: string; items: StudyGroup[] } | null>(null);
  const [groupsError, setGroupsError] = useState("");
  const [groupsLoading, setGroupsLoading] = useState(true);
  const [listRefresh, setListRefresh] = useState(0);
  const [selectedGroup, setSelectedGroup] = useState<StudyGroup | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [mobileRoom, setMobileRoom] = useState(Boolean(initialGroupId || initialDirectThreadId));
  // Wider screens show the list and the room side by side, so Back has nothing to close there.
  const singleColumn = typeof window !== "undefined" && Boolean(window.matchMedia?.("(max-width: 680px)").matches);
  useBackLayer(mobileRoom && singleColumn, BACK_LEVEL.page, () => setMobileRoom(false));
  const [creating, setCreating] = useState(false);
  const [createSubject, setCreateSubject] = useState<Subject>("calculus");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [createError, setCreateError] = useState("");
  const [savingGroup, setSavingGroup] = useState(false);
  const [membershipBusy, setMembershipBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState("");

  const [rosterCache, setRosterCache] = useState<Record<string, GroupRoster>>({});
  const [pinnedMessages, setPinnedMessages] = useState<ChatMessage[]>([]);
  const [pinsExpanded, setPinsExpanded] = useState(false);
  const [pinBusyId, setPinBusyId] = useState<string | null>(null);

  const [directThreads, setDirectThreads] = useState<DirectThread[] | null>(null);
  const [directThreadsError, setDirectThreadsError] = useState("");
  const [directRefresh, setDirectRefresh] = useState(0);
  const [activeDirectThread, setActiveDirectThread] = useState<DirectThread | null>(null);
  const [learnerQuery, setLearnerQuery] = useState("");
  const [learnerResults, setLearnerResults] = useState<LearnerSummary[]>([]);
  const [learnersLoading, setLearnersLoading] = useState(false);
  const [openingDirectId, setOpeningDirectId] = useState<string | null>(null);

  const [messageSnapshot, setMessageSnapshot] = useState<MessageSnapshot | null>(null);
  const [messagesError, setMessagesError] = useState("");
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [messageRefresh, setMessageRefresh] = useState(0);

  const [draft, setDraft] = useState("");
  const [image, setImage] = useState<File | null>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [replyTarget, setReplyTarget] = useState<ChatMessage | null>(null);
  const [editingMessage, setEditingMessage] = useState<{ id: string; content: string } | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [lightboxImage, setLightboxImage] = useState<{ src: string; alt: string } | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionState, setMentionState] = useState<{ start: number; query: string } | null>(null);

  const [emojiOpen, setEmojiOpen] = useState(false);
  const [stickerPack, setStickerPack] = useState<StickerPackId>("animated");
  const [previewSticker, setPreviewSticker] = useState<StickerId | null>(null);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);
  const [reactionMenu, setReactionMenu] = useState<string | null>(null);
  const [reacting, setReacting] = useState(false);
  const reactionPending = useRef(false);
  const [sending, setSending] = useState(false);
  const [hasNewMessages, setHasNewMessages] = useState(false);
  const [notice, setNotice] = useState("");

  const selectedId = useRef<string | null>(initialGroupId ?? null);
  const initialId = useRef(initialGroupId);
  const selectedDirectId = useRef<string | null>(initialDirectThreadId ?? null);
  const initialDirectId = useRef(initialDirectThreadId);
  const createKey = useRef<RetryKey | null>(null);
  const messageKey = useRef<RetryKey | null>(null);
  const mutationControllers = useRef(new Set<AbortController>());
  const alive = useRef(false);
  const messageSnapshotRef = useRef<MessageSnapshot | null>(null);
  const feed = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const imagePicker = useRef<HTMLInputElement>(null);
  const nearBottom = useRef(true);
  const anchor = useRef<{ id: string; top: number } | null>(null);
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lightboxReturnFocus = useRef<HTMLElement | null>(null);
  const lightboxCloseBtn = useRef<HTMLButtonElement>(null);
  const lastMarkedRead = useRef<string>("");

  const formId = useId();
  const roomTitleId = useId();
  const messageSearchId = useId();
  const messageSearchButton = useRef<HTMLButtonElement>(null);

  const activeGroupId =
    (sidebarMode === "groups" || sidebarMode === "classes") && selectedGroup?.joined
      ? selectedGroup.id
      : null;
  const activeDirectId = sidebarMode === "direct" && activeDirectThread ? activeDirectThread.id : null;
  const activeRoomKind: "group" | "direct" | null = activeGroupId ? "group" : activeDirectId ? "direct" : null;
  const activeRoomId = activeGroupId ?? activeDirectId;
  const activeRoomKey = activeRoomKind && activeRoomId ? `${activeRoomKind}:${activeRoomId}` : null;
  const activeBasePath = activeRoomKind && activeRoomId
    ? `/${activeRoomKind === "group" ? "groups" : "direct"}/${encodeURIComponent(activeRoomId)}`
    : null;

  const activeSection = selectedGroup?.kind === "class_section"
    ? (sections.find((item) => item.group_id === selectedGroup.id) ?? null)
    : null;
  const canCreateSection = Boolean(permissions?.isLecturer || permissions?.isAdmin);
  const canPostAnnouncement = Boolean(
    activeSection &&
      (activeSection.can_manage ||
        activeSection.my_class_role === "class_monitor" ||
        activeSection.my_class_role === "vice_monitor"),
  );
  const composerLocked = Boolean(
    activeRoomKind === "group" &&
      activeSection?.only_staff_can_post &&
      !permissions?.isAdmin &&
      (activeSection.my_class_role === "student" || !activeSection.my_class_role),
  );

  const groups = groupSnapshot?.subject === subject ? groupSnapshot.items : null;
  const messages = activeRoomKey && messageSnapshot?.roomKey === activeRoomKey ? messageSnapshot.items : null;
  const groupTerm = normalizeSearch(groupQuery);
  const visibleGroups = groups?.filter((group) => (group.kind ?? "community") === "community" && (!joinedOnly || group.joined) &&
    (!groupTerm || normalizeSearch(`${group.name} ${group.description}`).includes(groupTerm)));

  const showMembers = Boolean(activeGroupId && memberRoom === activeGroupId);
  const showMessageSearch = Boolean(activeRoomKey && messageSearch?.room === activeRoomKey);
  const messageQuery = showMessageSearch ? messageSearch?.query ?? "" : "";
  const messageTerm = normalizeSearch(messageQuery);
  const visibleMessages = messageTerm ? messages?.filter((message) =>
    normalizeSearch(`${message.username ?? ""} ${message.content} ${message.sticker_id ? stickerLabels[message.sticker_id] ?? "" : ""}`)
      .includes(messageTerm)) : messages;

  const activeMembers = activeGroupId ? (rosterCache[activeGroupId]?.members ?? []) : [];
  const mentionCandidates = activeGroupId && mentionState
    ? activeMembers
        .filter((member) => member.id !== userId && member.username.toLowerCase().includes(mentionState.query.toLowerCase()))
        .slice(0, 6)
    : [];
  const safeMentionIndex = mentionCandidates.length > 0 ? Math.min(mentionIndex, mentionCandidates.length - 1) : 0;

  const totalDmUnread = (directThreads ?? []).reduce((sum, thread) => sum + (thread.unread_count || 0), 0);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      for (const controller of mutationControllers.current) controller.abort();
      mutationControllers.current.clear();
      if (highlightTimer.current) clearTimeout(highlightTimer.current);
    };
  }, []);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setPrefersReducedMotion(media.matches);
    sync();
    media.addEventListener?.("change", sync);
    return () => media.removeEventListener?.("change", sync);
  }, []);

  useEffect(() => {
    if (!image || typeof URL.createObjectURL !== "function") {
      setImagePreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(image);
    setImagePreviewUrl(url);
    return () => {
      URL.revokeObjectURL?.(url);
    };
  }, [image]);

  useBackLayer(lightboxImage !== null, BACK_LEVEL.dialog, () => {
    setLightboxImage(null);
    lightboxReturnFocus.current?.focus();
  });
  useEffect(() => {
    if (!lightboxImage) return;
    lightboxCloseBtn.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setLightboxImage(null);
        lightboxReturnFocus.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lightboxImage]);

  useEffect(() => {
    if (initialId.current === initialGroupId) return;
    initialId.current = initialGroupId;
    if (!initialGroupId) return;
    setSidebarMode("groups");
    selectedId.current = initialGroupId;
    setSelectedGroup((current) => current?.id === initialGroupId ? current : null);
    setUnavailable(false);
    setActionError("");
    setDraft("");
    setImage(null);
    setReplyTarget(null);
    setEditingMessage(null);
    setMentionState(null);
    setEmojiOpen(false);
    setSubject("");
    setMobileRoom(true);
    nearBottom.current = true;
    setListRefresh((current) => current + 1);
  }, [initialGroupId]);

  useEffect(() => {
    if (initialDirectId.current === initialDirectThreadId) return;
    initialDirectId.current = initialDirectThreadId;
    if (!initialDirectThreadId) return;
    setSidebarMode("direct");
    selectedDirectId.current = initialDirectThreadId;
    setMobileRoom(true);
    setActionError("");
    setDraft("");
    setImage(null);
    setReplyTarget(null);
    setEditingMessage(null);
    setMentionState(null);
    setEmojiOpen(false);
    nearBottom.current = true;
    setDirectRefresh((current) => current + 1);
  }, [initialDirectThreadId]);

  useEffect(() => {
    let disposed = false;
    let version = 0;
    let controller: AbortController | null = null;
    setGroupsLoading(true);
    setGroupsError("");
    async function refresh(force = false) {
      if (controller && !force) return;
      controller?.abort();
      const current = new AbortController();
      controller = current;
      const request = ++version;
      try {
        const result = await responseData(await fetch(`/api/groups${subject ? `?subject=${encodeURIComponent(subject)}` : ""}`, { cache: "no-store", signal: current.signal }));
        const items = Array.isArray(result) ? result : result?.items;
        if (!Array.isArray(items)) throw new Error("Danh sách nhóm chưa hợp lệ. Vui lòng thử lại.");
        if (disposed || request !== version) return;
        setGroupSnapshot({ subject, items });
        setGroupsError("");
        const selected = items.find((group: StudyGroup) => group.id === selectedId.current);
        if (selected) {
          setSelectedGroup(selected);
          setUnavailable(false);
          if (selected.kind === "class_section") {
            setSidebarMode("classes");
          }
        } else if (selectedId.current && !subject) {
          setSelectedGroup(null);
          setUnavailable(true);
        }
      } catch (err) {
        if (!disposed && !current.signal.aborted && request === version) setGroupsError(errorText(err));
      } finally {
        if (!disposed && request === version) setGroupsLoading(false);
        if (controller === current) controller = null;
      }
    }
    void refresh();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, 20_000);
    const onFocus = () => { void refresh(true); };
    window.addEventListener("focus", onFocus);
    return () => {
      disposed = true;
      version += 1;
      controller?.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [subject, listRefresh]);

  useEffect(() => {
    let disposed = false;
    let controller: AbortController | null = null;
    async function refreshDirectThreads(force = false) {
      if (controller && !force) return;
      controller?.abort();
      const current = new AbortController();
      controller = current;
      try {
        const result = await responseData(await fetch("/api/direct", { cache: "no-store", signal: current.signal }));
        if (!Array.isArray(result)) throw new Error("Danh sách nhắn riêng chưa hợp lệ.");
        if (disposed) return;
        setDirectThreads(result);
        setDirectThreadsError("");
        if (selectedDirectId.current) {
          const matched = result.find((thread: DirectThread) => thread.id === selectedDirectId.current);
          if (matched) setActiveDirectThread(matched);
        }
      } catch (err) {
        if (!disposed && !current.signal.aborted) {
          if (err instanceof CommunityError && err.status === 503) {
            setDirectThreadsError(err.message);
          } else {
            setDirectThreadsError((previous) => previous || errorText(err));
          }
        }
      } finally {
        if (controller === current) controller = null;
      }
    }
    void refreshDirectThreads();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void refreshDirectThreads(); }, 15_000);
    const onFocus = () => { void refreshDirectThreads(true); };
    window.addEventListener("focus", onFocus);
    return () => {
      disposed = true;
      controller?.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [directRefresh]);

  useEffect(() => {
    if (sidebarMode !== "direct") return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setLearnersLoading(true);
      void fetch(`/api/direct/users?q=${encodeURIComponent(learnerQuery.trim())}`, {
        cache: "no-store",
        signal: controller.signal,
      })
        .then(responseData)
        .then((items) => {
          if (!controller.signal.aborted && Array.isArray(items)) {
            setLearnerResults(items);
          }
        })
        .catch(() => undefined)
        .finally(() => {
          if (!controller.signal.aborted) setLearnersLoading(false);
        });
    }, learnerQuery.trim() ? 220 : 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [sidebarMode, learnerQuery]);

  // Auto-load group roster & pinned messages when opening a joined group so @mention and pins work immediately.
  useEffect(() => {
    if (!activeGroupId) {
      setPinnedMessages([]);
      setPinsExpanded(false);
      return;
    }
    const controller = new AbortController();
    void fetch(`/api/groups/${encodeURIComponent(activeGroupId)}/members`, { cache: "no-store", signal: controller.signal })
      .then(responseData)
      .then((value) => {
        if (!controller.signal.aborted && Array.isArray(value?.members)) {
          setRosterCache((previous) => ({ ...previous, [activeGroupId]: value }));
        }
      })
      .catch(() => undefined);

    void fetch(`/api/groups/${encodeURIComponent(activeGroupId)}/pinned`, { cache: "no-store", signal: controller.signal })
      .then(responseData)
      .then((items) => {
        if (!controller.signal.aborted && Array.isArray(items)) {
          setPinnedMessages(items);
        }
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [activeGroupId, selectedGroup?.member_count]);

  useEffect(() => {
    if (!activeRoomKey || !activeBasePath) return;
    const roomKey = activeRoomKey;
    const roomKind = activeRoomKind;
    const roomId = activeRoomId!;
    const basePath = activeBasePath;
    let disposed = false;
    let version = 0;
    let controller: AbortController | null = null;
    if (messageSnapshotRef.current?.roomKey !== roomKey) {
      const snapshot = { roomKey, items: null };
      messageSnapshotRef.current = snapshot;
      setMessageSnapshot(snapshot);
      setMessagesError("");
      setHasNewMessages(false);
      setHasOlder(false);
      nearBottom.current = true;
      anchor.current = null;
    }
    async function refresh(force = false) {
      if (controller && !force) return;
      controller?.abort();
      const current = new AbortController();
      controller = current;
      const request = ++version;
      try {
        const result = await responseData(await fetch(`/api${basePath}/messages`, { cache: "no-store", signal: current.signal }));
        const items: ChatMessage[] = Array.isArray(result) ? result : result?.items;
        if (!Array.isArray(items)) throw new Error("Tin nhắn chưa hợp lệ. Vui lòng thử tải lại.");
        if (disposed || request !== version) return;
        const previous = messageSnapshotRef.current;
        const previousItems = previous?.roomKey === roomKey ? previous.items : null;
        const isFirstLoad = !previousItems;
        if (isFirstLoad) {
          setHasOlder(items.length >= 50);
        }
        const merged = previousItems ? mergeChronologicalMessages(previousItems, items) : items;
        const lastId = previousItems?.at(-1)?.id;
        if (lastId && merged.at(-1)?.id !== lastId && !nearBottom.current) setHasNewMessages(true);
        if (!nearBottom.current && feed.current) {
          const containerTop = feed.current.getBoundingClientRect().top;
          const firstVisible = Array.from(feed.current.querySelectorAll<HTMLElement>("[data-message-id]"))
            .find((element) => element.getBoundingClientRect().bottom > containerTop);
          anchor.current = firstVisible ? { id: firstVisible.dataset.messageId!, top: firstVisible.getBoundingClientRect().top } : null;
        }
        const snapshot = { roomKey, items: merged };
        messageSnapshotRef.current = snapshot;
        setMessageSnapshot(snapshot);
        setMessagesError("");

        if (roomKind === "direct" && document.visibilityState !== "hidden") {
          const markToken = `${roomId}:${merged.at(-1)?.id ?? "empty"}`;
          if (lastMarkedRead.current !== markToken) {
            lastMarkedRead.current = markToken;
            void fetch(`/api/direct/${encodeURIComponent(roomId)}/read`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: "{}",
            }).then((res) => {
              if (res.ok && !disposed) {
                setDirectThreads((prev) => prev?.map((t) => t.id === roomId ? { ...t, unread_count: 0 } : t) ?? prev);
              }
            }).catch(() => undefined);
          }
        }
      } catch (err) {
        if (disposed || current.signal.aborted || request !== version) return;
        if (roomKind === "group" && err instanceof CommunityError && (err.status === 403 || err.status === 404)) {
          setSelectedGroup((group) => group?.id === roomId ? { ...group, joined: false } : group);
          const snapshot = { roomKey, items: null };
          messageSnapshotRef.current = snapshot;
          setMessageSnapshot(snapshot);
          setActionError("Bạn chưa có quyền đọc tin nhắn của nhóm này. Hãy kiểm tra tư cách thành viên hoặc tải lại danh sách nhóm.");
        } else {
          setMessagesError(errorText(err));
        }
      } finally {
        if (controller === current) controller = null;
      }
    }
    void refresh();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, 12_000);
    const onFocus = () => { void refresh(true); };
    window.addEventListener("focus", onFocus);
    return () => {
      disposed = true;
      version += 1;
      controller?.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [activeBasePath, activeRoomId, activeRoomKey, activeRoomKind, messageRefresh]);

  useLayoutEffect(() => {
    if (!feed.current || !messages) return;
    if (nearBottom.current) {
      feed.current.scrollTop = feed.current.scrollHeight;
    } else if (anchor.current) {
      const retained = Array.from(feed.current.querySelectorAll<HTMLElement>("[data-message-id]"))
        .find((element) => element.dataset.messageId === anchor.current?.id);
      if (retained) feed.current.scrollTop += retained.getBoundingClientRect().top - anchor.current.top;
    }
    anchor.current = null;
  }, [messages]);

  function resetComposerTransientState() {
    setDraft("");
    setImage(null);
    setReplyTarget(null);
    setEditingMessage(null);
    setMentionState(null);
    setEmojiOpen(false);
    setReactionMenu(null);
    setMessageSearch(null);
    setHasNewMessages(false);
    setActionError("");
    setMessagesError("");
    setNotice("");
  }

  function selectGroup(group: StudyGroup) {
    setSidebarMode("groups");
    selectedId.current = group.id;
    setSelectedGroup(group);
    setUnavailable(false);
    setMemberRoom(null);
    resetComposerTransientState();
    setMobileRoom(true);
    nearBottom.current = true;
    onSelectGroup?.(group.id);
  }

  function selectDirectThread(thread: DirectThread) {
    setSidebarMode("direct");
    selectedDirectId.current = thread.id;
    setActiveDirectThread(thread);
    setMemberRoom(null);
    resetComposerTransientState();
    setMobileRoom(true);
    nearBottom.current = true;
    onSelectDirectThread?.(thread.id);
  }

  async function openDirectWithUser(targetUserId: string) {
    if (openingDirectId || targetUserId === userId) return;
    const controller = new AbortController();
    mutationControllers.current.add(controller);
    setOpeningDirectId(targetUserId);
    setActionError("");
    try {
      const thread: DirectThread = await responseData(await fetch("/api/direct/open", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({ targetUserId }),
      }));
      if (!alive.current || controller.signal.aborted) return;
      setDirectThreads((prev) => {
        const list = prev ?? [];
        const rest = list.filter((item) => item.id !== thread.id);
        return [thread, ...rest];
      });
      selectDirectThread(thread);
      setDirectRefresh((value) => value + 1);
    } catch (err) {
      if (alive.current && !controller.signal.aborted) setActionError(errorText(err));
    } finally {
      mutationControllers.current.delete(controller);
      if (alive.current && !controller.signal.aborted) setOpeningDirectId(null);
    }
  }

  function retryKey(ref: { current: RetryKey | null }, signature: string) {
    if (ref.current?.signature !== signature) ref.current = { signature, key: crypto.randomUUID() };
    return ref.current.key;
  }

  async function createGroup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingGroup) return;
    const cleanName = name.trim();
    const cleanDescription = description.trim();
    if (cleanName.length < 3 || cleanName.length > 80 || cleanDescription.length > 500) {
      setCreateError("Tên nhóm cần từ 3 đến 80 ký tự; giới thiệu tối đa 500 ký tự.");
      return;
    }
    const controller = new AbortController();
    mutationControllers.current.add(controller);
    setSavingGroup(true);
    setCreateError("");
    try {
      const signature = JSON.stringify([cleanName, createSubject, cleanDescription]);
      const result = await responseData(await fetch("/api/groups", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ name: cleanName, subject: createSubject, description: cleanDescription, key: retryKey(createKey, signature) }),
      }));
      if (!alive.current || controller.signal.aborted) return;
      const group = result?.group ?? result;
      if (!group?.id) throw new Error("Nhóm đã được gửi lên máy chủ nhưng chưa nhận được mã nhóm. Hãy tải lại danh sách trước khi tạo tiếp.");
      setSidebarMode("groups");
      selectedId.current = group.id;
      setSelectedGroup({
        ...group,
        subject: group.subject ?? createSubject,
        name: group.name ?? cleanName,
        description: group.description ?? cleanDescription,
        joined: true,
        owned: true,
        member_count: group.member_count ?? 1,
      });
      setSubject("");
      setListRefresh((current) => current + 1);
      setName("");
      setDescription("");
      resetComposerTransientState();
      setCreating(false);
      setMobileRoom(true);
      setUnavailable(false);
      setNotice("Đã tạo nhóm học. Bạn có thể bắt đầu cuộc trao đổi đầu tiên.");
      createKey.current = null;
      nearBottom.current = true;
      onSelectGroup?.(group.id);
    } catch (err) {
      if (alive.current && !controller.signal.aborted) setCreateError(errorText(err));
    } finally {
      mutationControllers.current.delete(controller);
      if (alive.current && !controller.signal.aborted) setSavingGroup(false);
    }
  }

  async function changeMembership(join: boolean) {
    if (!selectedGroup || membershipBusy) return;
    const group = selectedGroup;
    const controller = new AbortController();
    mutationControllers.current.add(controller);
    setMembershipBusy(group.id);
    setActionError("");
    setNotice("");
    try {
      await responseData(await fetch(`/api/groups/${encodeURIComponent(group.id)}/${join ? "join" : "leave"}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", signal: controller.signal,
      }));
      if (!alive.current || controller.signal.aborted) return;
      setSelectedGroup((current) => current?.id === group.id ? {
        ...current,
        joined: join,
        member_count: Math.max(0, current.member_count + (current.joined === join ? 0 : join ? 1 : -1)),
      } : current);
      setListRefresh((current) => current + 1);
      if (selectedId.current === group.id) {
        setNotice(join ? "Đã tham gia nhóm. Chào mừng bạn đến với cuộc trao đổi." : "Bạn đã rời nhóm học này.");
        setDraft("");
        setImage(null);
        setReplyTarget(null);
        setEmojiOpen(false);
        if (!join) {
          const snapshot = { roomKey: `group:${group.id}`, items: null };
          messageSnapshotRef.current = snapshot;
          setMessageSnapshot(snapshot);
        }
      }
    } catch (err) {
      if (alive.current && !controller.signal.aborted && selectedId.current === group.id) setActionError(errorText(err));
    } finally {
      mutationControllers.current.delete(controller);
      if (alive.current && !controller.signal.aborted) setMembershipBusy(null);
    }
  }

  async function loadOlderMessages() {
    if (!activeRoomKey || !activeBasePath || !messages?.length || loadingOlder) return;
    const oldest = messages[0];
    const roomKey = activeRoomKey;
    const controller = new AbortController();
    mutationControllers.current.add(controller);
    setLoadingOlder(true);
    try {
      const older: ChatMessage[] = await responseData(await fetch(
        `/api${activeBasePath}/messages?before=${encodeURIComponent(oldest.created_at)}`,
        { cache: "no-store", signal: controller.signal },
      ));
      if (!alive.current || controller.signal.aborted || messageSnapshotRef.current?.roomKey !== roomKey) return;
      setHasOlder(older.length >= 50);
      nearBottom.current = false;
      if (feed.current) {
        const containerTop = feed.current.getBoundingClientRect().top;
        const firstVisible = Array.from(feed.current.querySelectorAll<HTMLElement>("[data-message-id]"))
          .find((element) => element.getBoundingClientRect().bottom > containerTop);
        anchor.current = firstVisible ? { id: firstVisible.dataset.messageId!, top: firstVisible.getBoundingClientRect().top } : null;
      }
      const next = { roomKey, items: mergeChronologicalMessages(older, messageSnapshotRef.current.items ?? []) };
      messageSnapshotRef.current = next;
      setMessageSnapshot(next);
    } catch (err) {
      if (alive.current && !controller.signal.aborted) setMessagesError(errorText(err));
    } finally {
      mutationControllers.current.delete(controller);
      if (alive.current && !controller.signal.aborted) setLoadingOlder(false);
    }
  }

  async function reactToMessage(message: ChatMessage, reaction: GroupReaction) {
    if (activeRoomKind !== "group" || !activeGroupId || reactionPending.current || message.deleted_at) return;
    const desired = message.reactions?.some((item) => item.reaction === reaction && item.reacted) ? null : reaction;
    reactionPending.current = true;
    setReacting(true);
    setActionError("");
    const controller = new AbortController();
    mutationControllers.current.add(controller);
    try {
      const reactions: GroupReactionSummary[] = await responseData(await fetch(
        `/api/groups/${encodeURIComponent(activeGroupId)}/messages/${message.id}/reaction`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reaction: desired }),
          signal: controller.signal,
        },
      ));
      if (!alive.current || controller.signal.aborted || selectedId.current !== activeGroupId) return;
      const current = messageSnapshotRef.current;
      if (current?.roomKey === `group:${activeGroupId}` && current.items) {
        const next = {
          ...current,
          items: current.items.map((item) => item.id === message.id ? { ...item, reactions } : item),
        };
        messageSnapshotRef.current = next;
        setMessageSnapshot(next);
      }
      setReactionMenu(null);
    } catch (err) {
      if (alive.current && !controller.signal.aborted) setActionError(errorText(err));
    } finally {
      mutationControllers.current.delete(controller);
      reactionPending.current = false;
      if (alive.current) setReacting(false);
    }
  }

  async function togglePin(message: ChatMessage, pinned: boolean) {
    if (activeRoomKind !== "group" || !activeGroupId || pinBusyId || message.deleted_at) return;
    const groupId = activeGroupId;
    const controller = new AbortController();
    mutationControllers.current.add(controller);
    setPinBusyId(message.id);
    setActionError("");
    try {
      const nextPins: ChatMessage[] = await responseData(await fetch(
        `/api/groups/${encodeURIComponent(groupId)}/messages/${message.id}/pin`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pinned }),
          signal: controller.signal,
        },
      ));
      if (!alive.current || controller.signal.aborted || selectedId.current !== groupId) return;
      setPinnedMessages(Array.isArray(nextPins) ? nextPins : []);
      const pinnedLookup = new Map((Array.isArray(nextPins) ? nextPins : []).map((p) => [p.id, p]));
      const current = messageSnapshotRef.current;
      if (current?.roomKey === `group:${groupId}` && current.items) {
        const updated = {
          ...current,
          items: current.items.map((item) => {
            const match = pinnedLookup.get(item.id);
            return match ? { ...item, pinned_at: match.pinned_at, pinned_by: match.pinned_by, pinned_by_username: match.pinned_by_username }
              : { ...item, pinned_at: null, pinned_by: null, pinned_by_username: null };
          }),
        };
        messageSnapshotRef.current = updated;
        setMessageSnapshot(updated);
      }
      setNotice(pinned ? "Đã ghim tin nhắn." : "Đã bỏ ghim tin nhắn.");
    } catch (err) {
      if (alive.current && !controller.signal.aborted) setActionError(errorText(err));
    } finally {
      mutationControllers.current.delete(controller);
      if (alive.current && !controller.signal.aborted) setPinBusyId(null);
    }
  }

  async function saveEditMessage(event: FormEvent<HTMLFormElement>, target: ChatMessage) {
    event.preventDefault();
    if (!editingMessage || editSaving || !activeBasePath || !activeRoomKey) return;
    const trimmed = editingMessage.content.trim();
    if (!target.has_image && trimmed.length < 1) {
      setActionError("Tin nhắn văn bản không thể để trống.");
      return;
    }
    const controller = new AbortController();
    mutationControllers.current.add(controller);
    setEditSaving(true);
    setActionError("");
    const roomKey = activeRoomKey;
    try {
      const updated: ChatMessage = await responseData(await fetch(
        `/api${activeBasePath}/messages/${target.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({ content: trimmed }),
        },
      ));
      if (!alive.current || controller.signal.aborted) return;
      const current = messageSnapshotRef.current;
      if (current?.roomKey === roomKey && current.items) {
        const next = {
          ...current,
          items: current.items.map((item) => item.id === target.id ? { ...item, ...updated } : item),
        };
        messageSnapshotRef.current = next;
        setMessageSnapshot(next);
      }
      setPinnedMessages((prev) => prev.map((item) => item.id === target.id ? { ...item, ...updated } : item));
      setEditingMessage(null);
    } catch (err) {
      if (alive.current && !controller.signal.aborted) setActionError(errorText(err));
    } finally {
      mutationControllers.current.delete(controller);
      if (alive.current && !controller.signal.aborted) setEditSaving(false);
    }
  }

  async function revokeMessage(target: ChatMessage) {
    if (!activeBasePath || !activeRoomKey || target.deleted_at) return;
    if (!window.confirm("Thu hồi tin nhắn này? Nội dung và ảnh đính kèm sẽ bị xóa.")) return;
    const controller = new AbortController();
    mutationControllers.current.add(controller);
    setActionError("");
    const roomKey = activeRoomKey;
    try {
      const revoked: ChatMessage = await responseData(await fetch(
        `/api${activeBasePath}/messages/${target.id}`,
        {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
        },
      ));
      if (!alive.current || controller.signal.aborted) return;
      const current = messageSnapshotRef.current;
      if (current?.roomKey === roomKey && current.items) {
        const next = {
          ...current,
          items: current.items.map((item) => {
            if (item.id === target.id) return { ...item, ...revoked };
            if (item.reply_to_id === target.id && item.reply_to) {
              return {
                ...item,
                reply_to: {
                  ...item.reply_to,
                  content: "",
                  has_image: false,
                  sticker_id: null,
                  deleted_at: revoked.deleted_at ?? new Date().toISOString(),
                },
              };
            }
            return item;
          }),
        };
        messageSnapshotRef.current = next;
        setMessageSnapshot(next);
      }
      setPinnedMessages((prev) => prev.filter((item) => item.id !== target.id));
      if (replyTarget?.id === target.id) setReplyTarget(null);
      if (editingMessage?.id === target.id) setEditingMessage(null);
      if (activeRoomKind === "direct") setDirectRefresh((value) => value + 1);
    } catch (err) {
      if (alive.current && !controller.signal.aborted) setActionError(errorText(err));
    } finally {
      mutationControllers.current.delete(controller);
    }
  }

  function jumpToMessage(targetId: string) {
    if (!feed.current) return;
    const element = feed.current.querySelector<HTMLElement>(`[data-message-id="${targetId}"]`);
    if (!element) {
      setNotice("Tin nhắn gốc nằm ở lịch sử cũ hơn. Hãy nhấn \"Tải tin nhắn cũ hơn\" ở đầu khung chat.");
      return;
    }
    nearBottom.current = false;
    element.scrollIntoView?.({ behavior: "smooth", block: "center" });
    setHighlightedId(targetId);
    if (highlightTimer.current) clearTimeout(highlightTimer.current);
    highlightTimer.current = setTimeout(() => setHighlightedId(null), 1800);
  }

  function attachImage(file: File) {
    if (sending) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 524288 || file.size < 12) {
      setActionError("Chọn ảnh PNG, JPEG hoặc WebP tối đa 512 KB.");
      return;
    }
    setActionError("");
    setImage(file);
  }

  function updateMentionFromField(value: string, cursor: number) {
    if (activeRoomKind !== "group") {
      setMentionState(null);
      return;
    }
    const token = detectMentionToken(value, cursor);
    setMentionState(token);
    setMentionIndex(0);
  }

  function pickMention(member: GroupMember) {
    if (!mentionState) return;
    const field = composer.current;
    const cursor = field?.selectionStart ?? draft.length;
    const result = insertMentionToken(draft, mentionState.start, cursor, member.username);
    if (result.text.length > 2000) return;
    setDraft(result.text);
    setMentionState(null);
    requestAnimationFrame(() => {
      field?.focus();
      field?.setSelectionRange(result.cursor, result.cursor);
    });
  }

  function insertQuickMath() {
    const field = composer.current;
    const start = field?.selectionStart ?? draft.length;
    const end = field?.selectionEnd ?? start;
    const next = insertMathTemplate(draft, start, end);
    if (next.text.length > 2000) return;
    setDraft(next.text);
    requestAnimationFrame(() => {
      field?.focus();
      field?.setSelectionRange(next.selectionStart, next.selectionEnd);
    });
  }

  async function sendMessage(sticker?: StickerId) {
    if (!activeRoomKey || !activeBasePath || sending) return;
    const roomKey = activeRoomKey;
    const roomKind = activeRoomKind;
    const basePath = activeBasePath;
    const originalDraft = draft;
    const content = sticker ? "" : draft.trim();
    if (!sticker && ((!content && !image) || content.length > 2000)) return;
    const currentReplyId = replyTarget?.id ?? null;

    const controller = new AbortController();
    mutationControllers.current.add(controller);
    setSending(true);
    setActionError("");
    setNotice("");
    try {
      let attachment: { image: string; mime: string } | undefined;
      if (image && !sticker) {
        const bytes = new Uint8Array(await image.arrayBuffer());
        let binary = "";
        for (const byte of bytes) binary += String.fromCharCode(byte);
        attachment = { image: btoa(binary), mime: image.type };
      }
      if (controller.signal.aborted || messageSnapshotRef.current?.roomKey !== roomKey) return;
      const endpoint = sticker ? "stickers" : attachment ? "images" : "messages";
      const payload = {
        ...(sticker ? { sticker } : { content, ...attachment }),
        ...(currentReplyId ? { replyToId: currentReplyId } : {}),
      };
      const created: ChatMessage = await responseData(await fetch(`/api${basePath}/${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({ ...payload, key: retryKey(messageKey, JSON.stringify([roomKey, payload])) }),
      }));
      if (!alive.current || controller.signal.aborted) return;
      if (messageSnapshotRef.current?.roomKey === roomKey || activeRoomKey === roomKey) {
        if (!sticker) {
          setDraft((current) => current === originalDraft ? "" : current);
          setImage(null);
        }
        setReplyTarget(null);
        setMentionState(null);
        setEmojiOpen(false);
        nearBottom.current = true;
        setHasNewMessages(false);
        const snap = messageSnapshotRef.current;
        if (snap?.roomKey === roomKey && snap.items && created?.id) {
          const next = { roomKey, items: mergeChronologicalMessages(snap.items, [created]) };
          messageSnapshotRef.current = next;
          setMessageSnapshot(next);
        }
        setMessageRefresh((current) => current + 1);
        if (roomKind === "direct") setDirectRefresh((current) => current + 1);
        composer.current?.focus({ preventScroll: true });
      }
      messageKey.current = null;
    } catch (err) {
      if (!alive.current || controller.signal.aborted || activeRoomKey !== roomKey) return;
      setActionError(errorText(err));
      if (roomKind === "group" && err instanceof CommunityError && (err.status === 403 || err.status === 404)) {
        setSelectedGroup((current) => current?.id === activeRoomId ? { ...current, joined: false } : current);
        const snapshot = { roomKey, items: null };
        messageSnapshotRef.current = snapshot;
        setMessageSnapshot(snapshot);
      }
    } finally {
      mutationControllers.current.delete(controller);
      if (alive.current && !controller.signal.aborted) setSending(false);
    }
  }

  async function handleCreateSection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sectionBusy || sectionCode.trim().length < 2 || sectionTitle.trim().length < 3) return;
    setSectionBusy(true);
    setSectionError("");
    try {
      const created: CourseSection = await responseData(await fetch("/api/sections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: sectionCode.trim(),
          title: sectionTitle.trim(),
          subject: sectionSubject,
          semester: sectionSemester.trim(),
          description: sectionDesc.trim(),
          key: crypto.randomUUID(),
        }),
      }));
      const groupObj = sectionToGroup(created, userId);
      setCreatingSection(false);
      setSectionCode("");
      setSectionTitle("");
      setSectionSemester("");
      setSectionDesc("");
      setSelectedGroup(groupObj);
      selectedId.current = groupObj.id;
      setSidebarMode("classes");
      setMobileRoom(true);
      setShowClassMaterials(false);
      setShowAnnouncementForm(false);
      setNotice(`Đã tạo lớp học phần ${created.code}. Mã tham gia: ${created.join_code ?? ""}`);
      onSelectGroup?.(groupObj.id);
      onSectionsChanged?.();
      setListRefresh((current) => current + 1);
    } catch (err) {
      setSectionError(errorText(err));
    } finally {
      setSectionBusy(false);
    }
  }

  async function handleJoinSection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = joinCodeInput.trim().toUpperCase();
    if (joiningSection || code.length < 6) return;
    setJoiningSection(true);
    setSectionError("");
    try {
      const joined: CourseSection = await responseData(await fetch("/api/sections/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ joinCode: code }),
      }));
      const groupObj = sectionToGroup(joined, userId);
      setJoinCodeInput("");
      setSelectedGroup(groupObj);
      selectedId.current = groupObj.id;
      setSidebarMode("classes");
      setMobileRoom(true);
      setShowClassMaterials(false);
      setShowAnnouncementForm(false);
      setNotice(`Đã tham gia lớp học phần ${joined.code} - ${joined.title}.`);
      onSelectGroup?.(groupObj.id);
      onSectionsChanged?.();
      setListRefresh((current) => current + 1);
    } catch (err) {
      setSectionError(errorText(err));
    } finally {
      setJoiningSection(false);
    }
  }

  async function handlePostAnnouncement(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeSection || annBusy || annTitle.trim().length < 2 || annContent.trim().length < 2) return;
    setAnnBusy(true);
    setActionError("");
    try {
      await responseData(await fetch(`/api/sections/${activeSection.id}/announcements`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: annTitle.trim(),
          content: annContent.trim(),
          key: crypto.randomUUID(),
        }),
      }));
      setAnnTitle("");
      setAnnContent("");
      setShowAnnouncementForm(false);
      setNotice("Đã gửi thông báo tới toàn bộ lớp học phần.");
      setMessageRefresh((current) => current + 1);
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setAnnBusy(false);
    }
  }

  return (
    <section className={styles.groups} data-mobile-room={mobileRoom} aria-label="Cộng đồng học tập">
      <aside className={styles.library} aria-label={sidebarMode === "classes" ? "Danh sách lớp học phần" : sidebarMode === "groups" ? "Danh sách nhóm học" : "Danh sách nhắn riêng"}>
        <header className={styles.libraryHeading}>
          <div className={styles.groupBrand}>
            <PixelNavigationIcon name="groups" className={styles.pixel} />
            <h2>{sidebarMode === "classes" ? "Lớp học phần" : sidebarMode === "groups" ? "Nhóm tự học" : "Nhắn riêng"}</h2>
          </div>
          {sidebarMode === "groups" && (
            <button
              type="button"
              className={styles.createToggle}
              aria-expanded={creating}
              aria-controls={`${formId}-create`}
              onClick={() => { setCreating((current) => !current); setCreateError(""); }}
            >
              <PixelNavigationIcon name="new" className={styles.pixel} /> Tạo nhóm
            </button>
          )}
          {sidebarMode === "classes" && canCreateSection && (
            <button
              type="button"
              className={styles.createToggle}
              aria-expanded={creatingSection}
              onClick={() => { setCreatingSection((current) => !current); setSectionError(""); }}
            >
              <PixelNavigationIcon name="new" className={styles.pixel} /> Tạo lớp
            </button>
          )}
        </header>
        <div className={styles.modeSwitch} role="tablist" aria-label="Khu vực cộng đồng">
          <button
            type="button"
            role="tab"
            className={styles.modeTab}
            aria-selected={sidebarMode === "classes"}
            onClick={() => {
              setSidebarMode("classes");
              setActionError("");
            }}
          >
            Lớp học phần
          </button>
          <button
            type="button"
            role="tab"
            className={styles.modeTab}
            aria-selected={sidebarMode === "groups"}
            onClick={() => {
              setSidebarMode("groups");
              setShowClassMaterials(false);
              setShowAnnouncementForm(false);
              setActionError("");
            }}
          >
            Nhóm tự học
          </button>
          <button
            type="button"
            role="tab"
            className={styles.modeTab}
            aria-selected={sidebarMode === "direct"}
            onClick={() => {
              setSidebarMode("direct");
              setShowClassMaterials(false);
              setShowAnnouncementForm(false);
              setActionError("");
              setDirectRefresh((value) => value + 1);
            }}
          >
            Nhắn riêng
            {totalDmUnread > 0 && (
              <span className={styles.unreadBadge} aria-label={`${totalDmUnread} tin nhắn riêng chưa đọc`}>
                {totalDmUnread > 99 ? "99+" : totalDmUnread}
              </span>
            )}
          </button>
        </div>

        <div className={styles.libraryScroll}>
          {!activeRoomKey && notice && <p className={styles.listNotice} role="status">{notice}</p>}

          {sidebarMode === "classes" ? (
            <>
              <form className={styles.joinCodeForm} onSubmit={(event) => void handleJoinSection(event)}>
                <label htmlFor={`${formId}-join-code`}>Tham gia bằng mã lớp học phần</label>
                <div className={styles.joinCodeRow}>
                  <input
                    id={`${formId}-join-code`}
                    value={joinCodeInput}
                    onChange={(event) => setJoinCodeInput(event.target.value.toUpperCase())}
                    maxLength={16}
                    placeholder="VD: AB12CD34"
                    disabled={joiningSection}
                    autoComplete="off"
                  />
                  <button type="submit" className={styles.primaryButton} disabled={joiningSection || joinCodeInput.trim().length < 6}>
                    {joiningSection ? "Đang vào…" : "Vào lớp"}
                  </button>
                </div>
              </form>

              {creatingSection && canCreateSection && (
                <form className={styles.createForm} onSubmit={(event) => void handleCreateSection(event)}>
                  <h3>Mở lớp học phần mới</h3>
                  <p>Hệ thống tự tạo nhóm lớp, mã tham gia và kho tài liệu riêng theo tuần.</p>
                  <label htmlFor={`${formId}-sec-code`}>Mã học phần</label>
                  <input id={`${formId}-sec-code`} value={sectionCode} onChange={(e) => setSectionCode(e.target.value)} required minLength={2} maxLength={32} placeholder="VD: MI1111" disabled={sectionBusy} />
                  <label htmlFor={`${formId}-sec-title`}>Tên học phần</label>
                  <input id={`${formId}-sec-title`} value={sectionTitle} onChange={(e) => setSectionTitle(e.target.value)} required minLength={3} maxLength={120} placeholder="VD: Giải tích 1 - Nhóm 02" disabled={sectionBusy} />
                  <label htmlFor={`${formId}-sec-subject`}>Môn học</label>
                  <select id={`${formId}-sec-subject`} className={styles.nativeSelect} value={sectionSubject} onChange={(e) => setSectionSubject(e.target.value as SectionSubject)} disabled={sectionBusy}>
                    {sectionSubjectOptions.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                  <label htmlFor={`${formId}-sec-semester`}>Học kỳ <span>(tùy chọn)</span></label>
                  <input id={`${formId}-sec-semester`} value={sectionSemester} onChange={(e) => setSectionSemester(e.target.value)} maxLength={40} placeholder="VD: 2026.1" disabled={sectionBusy} />
                  <label htmlFor={`${formId}-sec-desc`}>Mô tả <span>(tùy chọn)</span></label>
                  <textarea id={`${formId}-sec-desc`} rows={2} value={sectionDesc} onChange={(e) => setSectionDesc(e.target.value)} maxLength={500} disabled={sectionBusy} />
                  <div className={styles.formActions}>
                    <button type="button" className={styles.secondaryButton} disabled={sectionBusy} onClick={() => setCreatingSection(false)}>Hủy</button>
                    <button type="submit" className={styles.primaryButton} disabled={sectionBusy || sectionCode.trim().length < 2 || sectionTitle.trim().length < 3}>
                      {sectionBusy ? "Đang tạo…" : "Tạo lớp học phần"}
                    </button>
                  </div>
                </form>
              )}

              {sectionError && <p role="alert" className={styles.listError}>{sectionError}</p>}

              {sections.length === 0 ? (
                <div className={styles.listEmpty}>
                  <strong>Chưa có lớp học phần</strong>
                  <p>
                    {canCreateSection
                      ? "Nhấn Tạo lớp để mở lớp học phần mới và cấp mã tham gia cho sinh viên."
                      : "Nhập mã lớp học phần giảng viên cung cấp ở trên để tham gia lớp và xem tài liệu học phần."}
                  </p>
                </div>
              ) : (
                <ul className={styles.groupList}>
                  {sections.map((section) => {
                    const groupObj = sectionToGroup(section, userId);
                    return (
                      <li key={section.id}>
                        <button
                          type="button"
                          className={styles.groupCard}
                          aria-pressed={selectedGroup?.id === section.group_id}
                          onClick={() => {
                            setShowClassMaterials(false);
                            setShowAnnouncementForm(false);
                            setMemberRoom(null);
                            selectGroup(groupObj);
                          }}
                        >
                          <span className={styles.groupCardTop}>
                            <span className={styles.subjectTag}>{section.code}{section.semester ? ` · ${section.semester}` : ""}</span>
                            {section.my_class_role && (
                              <span className={styles.joinedTag}>{classRoleLabels[section.my_class_role]}</span>
                            )}
                          </span>
                          <strong>{section.title}</strong>
                          <p>{subjectLabel(section.subject)} · GV: {section.lecturer_username}</p>
                          <span className={styles.groupCardBottom}>
                            {section.member_count} thành viên · {section.document_count} tài liệu
                            <span>{selectedGroup?.id === section.group_id ? "Đang mở" : "Vào lớp"}</span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          ) : sidebarMode === "groups" ? (
            <>
              {creating && (
                <form id={`${formId}-create`} className={styles.createForm} onSubmit={createGroup}>
                  <h3>Một góc học tập mới</h3>
                  <p>Cùng ôn bài và trao đổi với bạn học theo môn.</p>
                  <label htmlFor={`${formId}-name`}>Tên nhóm</label>
                  <input
                    id={`${formId}-name`}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    required
                    minLength={3}
                    maxLength={80}
                    placeholder="Ví dụ: Cùng chinh phục Giải tích"
                    disabled={savingGroup}
                    autoComplete="off"
                  />
                  <label htmlFor={`${formId}-subject`}>Môn học</label>
                  <SelectField
                    id={`${formId}-subject`}
                    label="Môn học của nhóm mới"
                    value={createSubject}
                    options={subjectOptions}
                    onChange={(value) => setCreateSubject(value as Subject)}
                    disabled={savingGroup}
                  />
                  <label htmlFor={`${formId}-description`}>Giới thiệu <span>(không bắt buộc)</span></label>
                  <textarea
                    id={`${formId}-description`}
                    rows={3}
                    value={description}
                    onChange={(event) => setDescription(event.target.value)}
                    maxLength={500}
                    placeholder="Nhóm của bạn sẽ cùng học điều gì?"
                    disabled={savingGroup}
                  />
                  <span className={styles.fieldHint}>{description.length}/500 ký tự</span>
                  {createError && <p role="alert" className={styles.formError}>{createError}</p>}
                  <div className={styles.formActions}>
                    <button type="button" disabled={savingGroup} className={styles.secondaryButton} onClick={() => setCreating(false)}>
                      Để sau
                    </button>
                    <button type="submit" className={styles.primaryButton} disabled={savingGroup || name.trim().length < 3}>
                      {savingGroup ? "Đang tạo..." : "Tạo nhóm học"}
                    </button>
                  </div>
                </form>
              )}
              <div className={styles.filter}>
                <label className={styles.groupSearch}>
                  <PixelNavigationIcon name="search" className={styles.pixel} />
                  <span className="sr-only">Tìm nhóm theo tên hoặc giới thiệu</span>
                  <input type="search" placeholder="Tìm nhóm học…" value={groupQuery} onChange={(event) => setGroupQuery(event.target.value)} />
                </label>
                <SelectField label="Lọc nhóm theo môn học" value={subject} options={filterOptions} onChange={setSubject} />
                <label className={styles.joinedFilter}>
                  <input type="checkbox" checked={joinedOnly} onChange={(event) => setJoinedOnly(event.target.checked)} />
                  Chỉ nhóm đã tham gia
                </label>
                <div className={styles.listHeading}>
                  <span>{subject ? subjects[subject as Subject] : "Khám phá nhóm học"}</span>
                  <button type="button" disabled={groupsLoading} onClick={() => setListRefresh((current) => current + 1)}>
                    {groupsLoading ? "Đang tải..." : "Làm mới"}
                  </button>
                </div>
              </div>
              {groupsError && (
                <div role="alert" className={styles.listError}>
                  <p>{groupsError}</p>
                  <button type="button" onClick={() => setListRefresh((current) => current + 1)}>Thử lại</button>
                </div>
              )}
              {groups === null && !groupsError && <p role="status" className={styles.listEmpty}>Đang tìm các nhóm học...</p>}
              {groups?.length === 0 && (
                <div className={styles.listEmpty}>
                  <strong>Chưa có nhóm cho môn học này</strong>
                  <p>Hãy tạo nhóm đầu tiên và bắt đầu trao đổi cùng bạn học.</p>
                </div>
              )}
              {Boolean(groups?.length) && visibleGroups?.length === 0 && (
                <p role="status" className={styles.listEmpty}>Không tìm thấy nhóm phù hợp.</p>
              )}
              {visibleGroups && visibleGroups.length > 0 && (
                <ul className={styles.groupList}>
                  {visibleGroups.map((group) => (
                    <li key={group.id}>
                      <button
                        type="button"
                        className={styles.groupCard}
                        aria-pressed={selectedGroup?.id === group.id}
                        onClick={() => selectGroup(group)}
                      >
                        <span className={styles.groupCardTop}>
                          <span className={styles.subjectTag}>{subjectLabel(group.subject)}</span>
                          {group.joined && <span className={styles.joinedTag}>{group.owned ? "Chủ nhóm" : "Đã tham gia"}</span>}
                        </span>
                        <strong>{group.name}</strong>
                        {group.description && <p>{group.description}</p>}
                        <span className={styles.groupCardBottom}>
                          {group.member_count} thành viên
                          <span>{selectedGroup?.id === group.id ? "Đang xem" : "Xem nhóm"}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          ) : (
            <div className={styles.dmSidebar}>
              <label className={styles.groupSearch}>
                <PixelNavigationIcon name="search" className={styles.pixel} />
                <span className="sr-only">Tìm bạn học theo username</span>
                <input
                  type="search"
                  placeholder="Tìm bạn học theo username…"
                  value={learnerQuery}
                  onChange={(event) => setLearnerQuery(event.target.value)}
                />
              </label>

              {directThreadsError && (
                <div role="alert" className={styles.listError}>
                  <p>{directThreadsError}</p>
                  <button type="button" onClick={() => setDirectRefresh((value) => value + 1)}>Thử lại</button>
                </div>
              )}

              {directThreads && directThreads.length > 0 && (
                <>
                  <div className={styles.listHeading}>
                    <span>Hội thoại gần đây</span>
                    <button type="button" onClick={() => setDirectRefresh((value) => value + 1)}>Làm mới</button>
                  </div>
                  <ul className={styles.dmList}>
                    {directThreads.map((thread) => (
                      <li key={thread.id}>
                        <button
                          type="button"
                          className={styles.dmCard}
                          aria-pressed={activeDirectThread?.id === thread.id}
                          onClick={() => selectDirectThread(thread)}
                        >
                          <PixelAvatar className={styles.memberAvatar} avatar={thread.peer.avatar_id} username={thread.peer.username} />
                          <span className={styles.dmCardBody}>
                            <span className={styles.dmCardTop}>
                              <strong>{thread.peer.username}</strong>
                              <time dateTime={thread.last_message_at}>{messageTime(thread.last_message_at)}</time>
                            </span>
                            <span className={styles.dmCardBottom}>
                              <span className={styles.dmPreview}>{thread.last_message_preview || "Bắt đầu cuộc trò chuyện"}</span>
                              {thread.unread_count > 0 && (
                                <span className={styles.unreadBadge}>{thread.unread_count > 99 ? "99+" : thread.unread_count}</span>
                              )}
                            </span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}

              <div className={styles.listHeading}>
                <span>{learnerQuery.trim() ? "Kết quả tìm bạn học" : "Bắt đầu trò chuyện mới"}</span>
              </div>
              {learnersLoading && learnerResults.length === 0 ? (
                <p role="status" className={styles.listEmpty}>Đang tìm bạn học…</p>
              ) : learnerResults.length === 0 ? (
                <p role="status" className={styles.listEmpty}>Chưa tìm thấy bạn học phù hợp.</p>
              ) : (
                <ul className={styles.dmList}>
                  {learnerResults.map((learner) => (
                    <li key={learner.id}>
                      <button
                        type="button"
                        className={styles.dmCard}
                        disabled={openingDirectId !== null}
                        onClick={() => void openDirectWithUser(learner.id)}
                      >
                        <PixelAvatar className={styles.memberAvatar} avatar={learner.avatar_id} username={learner.username} />
                        <span className={styles.dmCardBody}>
                          <span className={styles.dmCardTop}>
                            <strong>{learner.username}</strong>
                            <span className={styles.joinedTag}>{openingDirectId === learner.id ? "Đang mở…" : "Nhắn tin"}</span>
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </aside>

      <section className={styles.room} aria-labelledby={roomTitleId}>
        {activeRoomKind === "direct" && activeDirectThread ? (
          <>
            <header className={styles.roomHeading}>
              <button type="button" className={styles.backButton} aria-label="Danh sách nhắn riêng" onClick={() => setMobileRoom(false)}>
                Hội thoại
              </button>
              <PixelAvatar className={styles.memberAvatar} avatar={activeDirectThread.peer.avatar_id} username={activeDirectThread.peer.username} />
              <div className={styles.roomIdentity}>
                <h2 id={roomTitleId}>{activeDirectThread.peer.username}</h2>
                <p>Nhắn riêng 1-1 · Riêng tư giữa hai bạn</p>
              </div>
              <div className={styles.roomActions}>
                <button
                  ref={messageSearchButton}
                  type="button"
                  className={`${styles.leaveButton} ${styles.searchToggle}`}
                  aria-expanded={showMessageSearch}
                  aria-controls={showMessageSearch ? messageSearchId : undefined}
                  aria-label="Tìm tin nhắn"
                  title="Tìm tin nhắn"
                  onClick={() => setMessageSearch(showMessageSearch ? null : { room: activeRoomKey!, query: "" })}
                >
                  <PixelNavigationIcon name="search" className={styles.pixel} />
                </button>
              </div>
            </header>
          </>
        ) : (sidebarMode === "groups" || sidebarMode === "classes") && selectedGroup ? (
          <>
            <header className={styles.roomHeading}>
              <button type="button" className={styles.backButton} aria-label="Danh sách nhóm" onClick={() => setMobileRoom(false)}>
                {sidebarMode === "classes" ? "Về lớp" : "Về nhóm"}
              </button>
              <div className={styles.roomIdentity}>
                <h2 id={roomTitleId}>{selectedGroup.name}</h2>
                <p>
                  {activeSection ? `${activeSection.code}${activeSection.semester ? ` · ${activeSection.semester}` : ""} · ` : ""}
                  {subjectLabel(selectedGroup.subject)} · {selectedGroup.member_count} thành viên
                  {activeSection?.my_class_role
                    ? ` · ${classRoleLabels[activeSection.my_class_role]}`
                    : selectedGroup.owned
                      ? " · Chủ nhóm"
                      : ""}
                </p>
              </div>
              {selectedGroup.joined && (
                <div className={styles.roomActions}>
                  {activeSection?.join_code && (
                    <button
                      type="button"
                      className={styles.joinCodePill}
                      title="Sao chép mã lớp"
                      onClick={() => {
                        void navigator.clipboard?.writeText(activeSection.join_code ?? "");
                        setNotice(`Đã sao chép mã lớp: ${activeSection.join_code}`);
                      }}
                    >
                      Mã: {activeSection.join_code}
                    </button>
                  )}
                  {activeSection && (
                    <button
                      type="button"
                      className={styles.leaveButton}
                      aria-expanded={showClassMaterials}
                      onClick={() => {
                        setShowClassMaterials((open) => !open);
                        setShowAnnouncementForm(false);
                        setMemberRoom(null);
                        setMessageSearch(null);
                      }}
                    >
                      Tài liệu ({activeSection.document_count})
                    </button>
                  )}
                  {activeSection && (
                    <button
                      type="button"
                      className={styles.leaveButton}
                      onClick={() => setAssignmentsOpen(true)}
                    >
                      Bài tập
                    </button>
                  )}
                  {activeSection?.can_manage && (
                    <button
                      type="button"
                      className={styles.leaveButton}
                      onClick={() => setInsightsOpen(true)}
                    >
                      Thống kê lớp
                    </button>
                  )}
                  <button
                    type="button"
                    className={styles.leaveButton}
                    onClick={() => setSharedResourcesOpen(true)}
                  >
                    Kho chia sẻ
                  </button>
                  {activeSection && canPostAnnouncement && (
                    <button
                      type="button"
                      className={styles.leaveButton}
                      aria-expanded={showAnnouncementForm}
                      onClick={() => {
                        setShowAnnouncementForm((open) => !open);
                        setShowClassMaterials(false);
                        setMemberRoom(null);
                        setMessageSearch(null);
                      }}
                    >
                      Thông báo
                    </button>
                  )}
                  <button
                    ref={messageSearchButton}
                    type="button"
                    className={`${styles.leaveButton} ${styles.searchToggle}`}
                    aria-expanded={showMessageSearch}
                    aria-controls={showMessageSearch ? messageSearchId : undefined}
                    aria-label="Tìm tin nhắn"
                    title="Tìm tin nhắn"
                    onClick={() => {
                      setMemberRoom(null);
                      setShowClassMaterials(false);
                      setShowAnnouncementForm(false);
                      setMessageSearch(showMessageSearch ? null : { room: activeRoomKey!, query: "" });
                    }}
                  >
                    <PixelNavigationIcon name="search" className={styles.pixel} />
                  </button>
                  <button
                    type="button"
                    className={styles.leaveButton}
                    aria-expanded={showMembers}
                    onClick={() => {
                      setMessageSearch(null);
                      setShowClassMaterials(false);
                      setShowAnnouncementForm(false);
                      setMemberRoom(showMembers ? null : selectedGroup.id);
                    }}
                  >
                    <PixelNavigationIcon name="groups" className={styles.pixel} /> Thành viên
                  </button>
                  {!selectedGroup.owned && (
                    <button
                      type="button"
                      className={styles.leaveButton}
                      disabled={membershipBusy !== null}
                      onClick={() => void changeMembership(false)}
                    >
                      {membershipBusy === selectedGroup.id ? "Đang lưu..." : activeSection ? "Rời lớp" : "Rời nhóm"}
                    </button>
                  )}
                </div>
              )}
            </header>
            {!selectedGroup.joined && selectedGroup.description && (
              <p className={styles.roomDescription}>{selectedGroup.description}</p>
            )}
          </>
        ) : null}

        {activeRoomKey ? (
          <>
            {notice && <p role="status" className={styles.notice}>{notice}</p>}
            {actionError && (
              <div className={styles.actionError} role="alert">
                <p>{actionError}</p>
                <button type="button" onClick={() => setActionError("")}>Đóng</button>
              </div>
            )}

            {activeRoomKind === "group" && activeSection && showAnnouncementForm && (
              <form className={styles.announcementPanel} onSubmit={(event) => void handlePostAnnouncement(event)}>
                <strong>Gửi thông báo tới cả lớp {activeSection.code}</strong>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={100}
                  value={annTitle}
                  placeholder="Tiêu đề thông báo"
                  disabled={annBusy}
                  onChange={(event) => setAnnTitle(event.target.value)}
                />
                <textarea
                  rows={3}
                  required
                  minLength={2}
                  maxLength={1800}
                  value={annContent}
                  placeholder="Nội dung thông báo, lịch học hoặc bài tập..."
                  disabled={annBusy}
                  onChange={(event) => setAnnContent(event.target.value)}
                />
                <div className={styles.formActions}>
                  <button type="button" className={styles.secondaryButton} disabled={annBusy} onClick={() => setShowAnnouncementForm(false)}>Hủy</button>
                  <button type="submit" className={styles.primaryButton} disabled={annBusy || annTitle.trim().length < 2 || annContent.trim().length < 2}>
                    {annBusy ? "Đang gửi…" : "Gửi thông báo"}
                  </button>
                </div>
              </form>
            )}

            {activeRoomKind === "group" && activeSection && showClassMaterials && (
              <section className={styles.embeddedMaterials} aria-label="Tài liệu lớp học phần">
                <CourseSectionMaterials
                  sections={sections}
                  documents={sectionDocuments}
                  personalDocuments={personalDocuments}
                  lockedSectionId={activeSection.id}
                  selected={selectedDocuments}
                  loading={false}
                  error=""
                  online={online}
                  onChoose={onChooseDocument ?? (() => {})}
                  onRefresh={async () => { onSectionsChanged?.(); }}
                />
              </section>
            )}

            {activeRoomKind === "group" && selectedGroup && showMembers && (
              <GroupMembers
                key={selectedGroup.id}
                group={selectedGroup}
                userId={userId}
                section={activeSection}
                initialRoster={rosterCache[selectedGroup.id] ?? null}
                onRosterLoaded={(roster) => setRosterCache((previous) => ({ ...previous, [selectedGroup.id]: roster }))}
                onOpenDirect={(targetId) => void openDirectWithUser(targetId)}
                onSectionChanged={onSectionsChanged}
                onSaved={(updated, feedback) => {
                  setSelectedGroup((current) => current?.id === updated.id ? { ...current, ...updated } : current);
                  setListRefresh((value) => value + 1);
                  setNotice(feedback);
                }}
                onDeleted={() => {
                  const deletedId = selectedGroup.id;
                  if (selectedId.current !== deletedId) return;
                  selectedId.current = null;
                  setSelectedGroup(null);
                  setGroupSnapshot((current) => current && { ...current, items: current.items.filter((item) => item.id !== deletedId) });
                  setMemberRoom(null);
                  setShowClassMaterials(false);
                  setShowAnnouncementForm(false);
                  resetComposerTransientState();
                  setMobileRoom(false);
                  setListRefresh((value) => value + 1);
                  setNotice(activeSection ? "Đã xóa lớp học phần." : "Đã xóa nhóm học.");
                  onSelectGroup?.(null);
                  if (activeSection) onSectionsChanged?.();
                }}
              />
            )}

            {activeRoomKind === "group" && pinnedMessages.length > 0 && (
              <section className={styles.pinnedBar} aria-label="Tin nhắn đã ghim">
                <div className={styles.pinnedMain}>
                  <span className={styles.pinnedBadge}>Ghim ({pinnedMessages.length}/5)</span>
                  <button
                    type="button"
                    className={styles.pinnedPreview}
                    onClick={() => jumpToMessage(pinnedMessages[0].id)}
                  >
                    <strong>{pinnedMessages[0].username || "Bạn học"}:</strong> {snippetForMessage(pinnedMessages[0])}
                  </button>
                  <div className={styles.pinnedControls}>
                    {pinnedMessages.length > 1 && (
                      <button
                        type="button"
                        className={styles.pinnedAction}
                        aria-expanded={pinsExpanded}
                        onClick={() => setPinsExpanded((open) => !open)}
                      >
                        {pinsExpanded ? "Thu gọn" : `Xem ${pinnedMessages.length}`}
                      </button>
                    )}
                    <button
                      type="button"
                      className={styles.pinnedAction}
                      disabled={pinBusyId !== null}
                      onClick={() => void togglePin(pinnedMessages[0], false)}
                    >
                      Bỏ ghim
                    </button>
                  </div>
                </div>
                {pinsExpanded && (
                  <ul className={styles.pinnedList}>
                    {pinnedMessages.map((item) => (
                      <li key={item.id} className={styles.pinnedItem}>
                        <button type="button" className={styles.pinnedJumpButton} onClick={() => jumpToMessage(item.id)}>
                          <span className={styles.pinnedItemMeta}>
                            <strong>{item.username || "Bạn học"}</strong> · {messageTime(item.created_at, true)}
                          </span>
                          <span>{snippetForMessage(item)}</span>
                        </button>
                        <button
                          type="button"
                          className={styles.pinnedAction}
                          disabled={pinBusyId !== null}
                          onClick={() => void togglePin(item, false)}
                        >
                          Bỏ ghim
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            {showMessageSearch && (
              <label id={messageSearchId} className={`${styles.groupSearch} ${styles.messageSearch}`}>
                <PixelNavigationIcon name="search" className={styles.pixel} />
                <span className="sr-only">Tìm trong các tin nhắn đã tải</span>
                <input
                  type="search"
                  autoFocus
                  placeholder="Tìm tin nhắn đã tải…"
                  value={messageQuery}
                  onChange={(event) => setMessageSearch({ room: activeRoomKey, query: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key !== "Escape") return;
                    setMessageSearch(null);
                    messageSearchButton.current?.focus();
                  }}
                />
              </label>
            )}

            <div className={styles.feedWrapper}>
              <div
                ref={feed}
                className={styles.feed}
                role="log"
                aria-label={activeRoomKind === "direct" ? "Tin nhắn riêng" : "Tin nhắn trong nhóm"}
                aria-live="off"
                onScroll={() => {
                  const element = feed.current;
                  if (!element) return;
                  nearBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 90;
                  if (nearBottom.current) setHasNewMessages(false);
                }}
              >
                {messagesError && (
                  <div className={styles.messageError} role="alert">
                    <p>{messagesError}</p>
                    <button type="button" onClick={() => setMessageRefresh((current) => current + 1)}>Tải lại tin nhắn</button>
                  </div>
                )}
                {messages === null && !messagesError && <p role="status" className={styles.loadingMessages}>Đang tải cuộc trao đổi...</p>}
                {messages?.length === 0 && (
                  <div className={styles.conversationEmpty}>
                    <span aria-hidden="true" className={styles.emptyMonogram}>{activeRoomKind === "direct" ? "NR" : "NH"}</span>
                    <h3>Cuộc trao đổi bắt đầu từ bạn</h3>
                    <p>
                      {activeRoomKind === "direct"
                        ? "Gửi câu hỏi, ảnh bài tập hoặc lời nhắn tới bạn học của bạn."
                        : "Chia sẻ một câu hỏi, một cách giải hay hoặc mục tiêu ôn tập hôm nay với cả nhóm."}
                    </p>
                  </div>
                )}
                {messageTerm && Boolean(messages?.length) && visibleMessages?.length === 0 && (
                  <p role="status" className={styles.loadingMessages}>Không tìm thấy tin nhắn phù hợp.</p>
                )}
                {!messageTerm && hasOlder && messages && messages.length > 0 && (
                  <div className={styles.loadOlderWrap}>
                    <button
                      type="button"
                      className={styles.loadOlderButton}
                      disabled={loadingOlder}
                      onClick={() => void loadOlderMessages()}
                    >
                      {loadingOlder ? "Đang tải tin nhắn cũ…" : "Tải tin nhắn cũ hơn"}
                    </button>
                  </div>
                )}
                {visibleMessages && visibleMessages.length > 0 && (
                  <ol className={styles.messageList}>
                    {visibleMessages.map((message, index) => {
                      const prev = index > 0 ? visibleMessages[index - 1] : null;
                      const showDate = index === 0 || !prev || !isSameCalendarDay(prev.created_at, message.created_at);
                      const grouped = !messageTerm && shouldGroupMessage(prev, message);
                      const isOwn = message.user_id === userId;
                      const canEdit = isOwn && !message.deleted_at && !message.sticker_id;
                      const isClassMonitor =
                        activeSection?.my_class_role === "class_monitor" ||
                        activeSection?.my_class_role === "vice_monitor";
                      const targetIsStaff =
                        Boolean(activeSection && message.user_id === activeSection.lecturer_id) ||
                        Boolean(message.is_lecturer && selectedGroup?.kind === "class_section");
                      const canDelete = !message.deleted_at && (
                        isOwn ||
                        (activeRoomKind === "group" && (
                          Boolean(selectedGroup?.owned) ||
                          Boolean(permissions?.isAdmin) ||
                          Boolean(isClassMonitor && !targetIsStaff)
                        ))
                      );
                      const canPin = activeRoomKind === "group" && !message.deleted_at;
                      const isEditing = editingMessage?.id === message.id;
                      const imageUrl = activeRoomKind === "group"
                        ? `/api/groups/${encodeURIComponent(activeRoomId!)}/images/${message.id}`
                        : `/api/direct/${encodeURIComponent(activeRoomId!)}/images/${message.id}`;

                      return (
                        <li key={message.id} className={styles.messageRow}>
                          {showDate && (
                            <div className={styles.dateDivider} role="separator">
                              <span>{formatDateDivider(message.created_at)}</span>
                            </div>
                          )}
                          <div
                            data-message-id={message.id}
                            data-own={isOwn}
                            data-grouped={grouped}
                            data-highlighted={highlightedId === message.id}
                            className={styles.message}
                          >
                            {grouped ? (
                              <span className={styles.avatarSpacer} aria-hidden="true" />
                            ) : (
                              <PixelAvatar
                                className={styles.memberAvatar}
                                avatar={message.avatar_id}
                                username={message.username || "Bạn học"}
                              />
                            )}
                            <div className={styles.messageMain}>
                              {!grouped && (
                                <div className={styles.messageMeta}>
                                  {isOwn || activeRoomKind === "direct" ? (
                                    <strong>{isOwn ? "Bạn" : message.username || "Bạn học"}</strong>
                                  ) : (
                                    <button
                                      type="button"
                                      className={styles.authorButton}
                                      title={`Nhắn riêng với ${message.username || "Bạn học"}`}
                                      onClick={() => void openDirectWithUser(message.user_id)}
                                    >
                                      {message.username || "Bạn học"}
                                    </button>
                                  )}
                                  {message.class_role && message.class_role !== "student" && (
                                    <span className={styles.classRoleTag} data-role={message.class_role}>
                                      {classRoleLabels[message.class_role]}
                                    </span>
                                  )}
                                  {message.is_lecturer && message.class_role !== "lecturer" && (
                                    <span className={styles.lecturerTag}>Giảng viên</span>
                                  )}
                                  <time dateTime={message.created_at} title={messageTime(message.created_at, true)}>
                                    {messageTime(message.created_at)}
                                  </time>
                                  {message.edited_at && !message.deleted_at && (
                                    <span className={styles.editedTag}>đã chỉnh sửa</span>
                                  )}
                                  {message.pinned_at && !message.deleted_at && (
                                    <span className={styles.editedTag}>đã ghim</span>
                                  )}
                                </div>
                              )}

                              {message.deleted_at ? (
                                <div className={`${styles.bubble} ${styles.revokedBubble}`}>
                                  Tin nhắn đã được thu hồi
                                </div>
                              ) : (
                                <div className={styles.bubbleShell}>
                                  {message.sticker_id && isStickerId(message.sticker_id) ? (
                                    <div className={styles.stickerWrap}>
                                      {message.reply_to && (
                                        <button
                                          type="button"
                                          className={styles.replyQuote}
                                          onClick={() => jumpToMessage(message.reply_to!.id)}
                                        >
                                          <span className={styles.replyQuoteAuthor}>{message.reply_to.username}</span>
                                          <span className={styles.replyQuoteText}>{snippetForMessage(message.reply_to)}</span>
                                        </button>
                                      )}
                                      <Image
                                        className={styles.stickerMessage}
                                        data-pixel={Boolean(stickerCatalog[message.sticker_id].animated) || undefined}
                                        src={getStickerSrc(message.sticker_id, !prefersReducedMotion)}
                                        width={128}
                                        height={128}
                                        alt={stickerLabels[message.sticker_id]}
                                        unoptimized
                                      />
                                    </div>
                                  ) : (
                                    <div className={styles.bubble}>
                                      {message.reply_to && (
                                        <button
                                          type="button"
                                          className={styles.replyQuote}
                                          onClick={() => jumpToMessage(message.reply_to!.id)}
                                        >
                                          <span className={styles.replyQuoteAuthor}>{message.reply_to.username}</span>
                                          <span className={styles.replyQuoteText}>{snippetForMessage(message.reply_to)}</span>
                                        </button>
                                      )}
                                      {message.has_image && (
                                        <button
                                          type="button"
                                          className={styles.imageTrigger}
                                          aria-label="Phóng to ảnh đính kèm"
                                          onClick={(event) => {
                                            lightboxReturnFocus.current = event.currentTarget;
                                            setLightboxImage({
                                              src: imageUrl,
                                              alt: message.content || "Ảnh đính kèm trong trò chuyện",
                                            });
                                          }}
                                        >
                                          {/* The session-protected endpoint streams the original attachment. */}
                                          {/* eslint-disable-next-line @next/next/no-img-element */}
                                          <img className={styles.groupImage} src={imageUrl} alt="Ảnh đính kèm" loading="lazy" />
                                        </button>
                                      )}
                                      {isEditing ? (
                                        <form className={styles.inlineEditForm} onSubmit={(event) => void saveEditMessage(event, message)}>
                                          <textarea
                                            className={styles.inlineEditInput}
                                            aria-label="Chỉnh sửa tin nhắn"
                                            maxLength={2000}
                                            autoFocus
                                            disabled={editSaving}
                                            value={editingMessage.content}
                                            onChange={(event) => setEditingMessage({ id: message.id, content: event.target.value })}
                                            onKeyDown={(event) => {
                                              if (event.key === "Escape") {
                                                event.preventDefault();
                                                setEditingMessage(null);
                                              } else if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                                                event.preventDefault();
                                                event.currentTarget.form?.requestSubmit();
                                              }
                                            }}
                                          />
                                          <div className={styles.inlineEditActions}>
                                            <button type="button" className={styles.secondaryButton} disabled={editSaving} onClick={() => setEditingMessage(null)}>
                                              Hủy
                                            </button>
                                            <button type="submit" className={styles.primaryButton} disabled={editSaving}>
                                              {editSaving ? "Đang lưu…" : "Lưu"}
                                            </button>
                                          </div>
                                        </form>
                                      ) : (
                                        message.content && (
                                          <Markdown
                                            content={activeRoomKind === "group" ? formatGroupMentions(message.content) : message.content}
                                            chatMath
                                          />
                                        )
                                      )}
                                    </div>
                                  )}

                                  {!isEditing && (
                                    <div className={styles.messageActions} role="toolbar" aria-label="Thao tác tin nhắn">
                                      <button
                                        type="button"
                                        className={styles.messageActionBtn}
                                        title="Trả lời"
                                        aria-label="Trả lời tin nhắn"
                                        onClick={() => {
                                          setReplyTarget(message);
                                          composer.current?.focus();
                                        }}
                                      >
                                        <ChatActionGlyph kind="reply" />
                                      </button>
                                      {canPin && (
                                        <button
                                          type="button"
                                          className={styles.messageActionBtn}
                                          disabled={pinBusyId !== null}
                                          aria-pressed={Boolean(message.pinned_at)}
                                          title={message.pinned_at ? "Bỏ ghim" : "Ghim tin nhắn"}
                                          aria-label={message.pinned_at ? "Bỏ ghim tin nhắn" : "Ghim tin nhắn"}
                                          onClick={() => void togglePin(message, !message.pinned_at)}
                                        >
                                          <ChatActionGlyph kind="pin" />
                                        </button>
                                      )}
                                      {canEdit && (
                                        <button
                                          type="button"
                                          className={styles.messageActionBtn}
                                          title="Chỉnh sửa"
                                          aria-label="Chỉnh sửa tin nhắn"
                                          onClick={() => setEditingMessage({ id: message.id, content: message.content })}
                                        >
                                          <ChatActionGlyph kind="edit" />
                                        </button>
                                      )}
                                      {canDelete && (
                                        <button
                                          type="button"
                                          className={`${styles.messageActionBtn} ${styles.messageActionDanger}`}
                                          title="Thu hồi"
                                          aria-label="Thu hồi tin nhắn"
                                          onClick={() => void revokeMessage(message)}
                                        >
                                          <ChatActionGlyph kind="delete" />
                                        </button>
                                      )}
                                    </div>
                                  )}
                                </div>
                              )}

                              {activeRoomKind === "group" && !message.deleted_at && (
                                <>
                                  <div className={styles.reactionBar}>
                                    {message.reactions?.map((item) => (
                                      <button
                                        type="button"
                                        className={styles.reactionChip}
                                        key={item.reaction}
                                        disabled={reacting}
                                        aria-pressed={item.reacted}
                                        aria-label={`${groupReactionOptions[item.reaction].label}: ${item.count}`}
                                        onClick={() => void reactToMessage(message, item.reaction)}
                                      >
                                        {String.fromCodePoint(groupReactionOptions[item.reaction].code)} <span>{item.count}</span>
                                      </button>
                                    ))}
                                    <button
                                      type="button"
                                      className={styles.reactionChip}
                                      aria-label="Thả cảm xúc"
                                      title="Thả cảm xúc"
                                      disabled={reacting}
                                      aria-expanded={reactionMenu === message.id}
                                      onClick={() => setReactionMenu((current) => current === message.id ? null : message.id)}
                                    >
                                      <SidebarIcon name="smile" />
                                    </button>
                                  </div>
                                  {reactionMenu === message.id && (
                                    <div
                                      className={styles.reactionPicker}
                                      role="group"
                                      aria-label="Cảm xúc cho tin nhắn"
                                      onKeyDown={(event) => { if (event.key === "Escape") setReactionMenu(null); }}
                                    >
                                      {(Object.keys(groupReactionOptions) as GroupReaction[]).map((reaction) => {
                                        const option = groupReactionOptions[reaction];
                                        return (
                                          <button
                                            type="button"
                                            className={styles.reactionChip}
                                            key={reaction}
                                            title={option.label}
                                            aria-label={option.label}
                                            disabled={reacting}
                                            aria-pressed={message.reactions?.some((item) => item.reaction === reaction && item.reacted) ?? false}
                                            onClick={() => void reactToMessage(message, reaction)}
                                          >
                                            {String.fromCodePoint(option.code)}
                                          </button>
                                        );
                                      })}
                                    </div>
                                  )}
                                </>
                              )}
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                )}
              </div>
              {!messageTerm && hasNewMessages && (
                <button
                  type="button"
                  className={styles.jumpButton}
                  onClick={() => {
                    nearBottom.current = true;
                    setHasNewMessages(false);
                    if (feed.current) feed.current.scrollTop = feed.current.scrollHeight;
                  }}
                >
                  Có tin nhắn mới · Xem mới nhất
                </button>
              )}
            </div>

            <form className={styles.composer} data-typing-area onSubmit={(event) => { event.preventDefault(); if (!composerLocked) void sendMessage(); }}>
              <label className="sr-only" htmlFor={`${formId}-message`}>
                {activeRoomKind === "direct" ? "Gửi tin nhắn riêng" : "Gửi tin nhắn cho nhóm"}
              </label>

              {composerLocked && (
                <p className={styles.staffOnlyNotice} role="status">
                  Lớp đang bật chế độ chỉ giảng viên và ban cán sự gửi tin nhắn.
                </p>
              )}

              {replyTarget && (
                <div className={styles.replyBanner}>
                  <div className={styles.replyBannerBody}>
                    <strong>Đang trả lời {replyTarget.user_id === userId ? "chính mình" : replyTarget.username || "Bạn học"}</strong>
                    <span>{snippetForMessage(replyTarget)}</span>
                  </div>
                  <button type="button" className={styles.pinnedAction} onClick={() => setReplyTarget(null)}>
                    Hủy
                  </button>
                </div>
              )}

              {mentionCandidates.length > 0 && (
                <div className={styles.mentionMenu} role="listbox" aria-label="Nhắc tên thành viên">
                  {mentionCandidates.map((member, index) => (
                    <button
                      type="button"
                      key={member.id}
                      role="option"
                      aria-selected={index === safeMentionIndex}
                      className={styles.mentionOption}
                      onMouseDown={(event) => {
                        event.preventDefault();
                        pickMention(member);
                      }}
                    >
                      <PixelAvatar className={styles.memberAvatar} avatar={member.avatar_id} username={member.username} />
                      <span>@{member.username}</span>
                      {member.is_lecturer && <span className={styles.lecturerTag}>Giảng viên</span>}
                      {member.is_owner && <span className={styles.mentionOwnerTag}>Chủ nhóm</span>}
                    </button>
                  ))}
                </div>
              )}

              <div className={styles.composerRow}>
                <div className={styles.composerBar}>
                  <div className={styles.attachmentTools}>
                    <button
                      type="button"
                      className={styles.attachmentButton}
                      disabled={sending || composerLocked}
                      title="Đính kèm ảnh tối đa 512 KB"
                      aria-label="Đính kèm ảnh"
                      onClick={() => imagePicker.current?.click()}
                    >
                      <SidebarIcon name="attach" />
                    </button>
                    <input
                      ref={imagePicker}
                      hidden
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      disabled={sending || composerLocked}
                      onChange={(event) => {
                        const file = event.currentTarget.files?.[0];
                        event.currentTarget.value = "";
                        if (file) attachImage(file);
                      }}
                    />
                    <button
                      type="button"
                      className={styles.attachmentButton}
                      aria-expanded={emojiOpen}
                      disabled={sending || composerLocked}
                      title="Sticker và emoji"
                      aria-label="Sticker và emoji"
                      onClick={() => setEmojiOpen((open) => !open)}
                    >
                      <SidebarIcon name="smile" />
                    </button>
                    <button
                      type="button"
                      className={`${styles.attachmentButton} ${styles.mathButton}`}
                      disabled={sending || composerLocked}
                      title="Chèn công thức toán ($...$)"
                      aria-label="Chèn công thức toán"
                      onClick={insertQuickMath}
                    >
                      $x$
                    </button>
                  </div>
                  <textarea
                    id={`${formId}-message`}
                    ref={composer}
                    value={draft}
                    maxLength={2000}
                    rows={1}
                    placeholder={activeRoomKind === "direct" ? "Nhập tin nhắn riêng…" : "Nhập tin nhắn hoặc gõ @ để nhắc tên…"}
                    onChange={(event) => {
                      const value = event.target.value;
                      const cursor = event.target.selectionStart ?? value.length;
                      setDraft(value);
                      updateMentionFromField(value, cursor);
                    }}
                    onClick={(event) => {
                      updateMentionFromField(event.currentTarget.value, event.currentTarget.selectionStart ?? 0);
                    }}
                    aria-describedby={`${formId}-message-hint`}
                    disabled={sending || composerLocked}
                    onPaste={(event) => {
                      const file = Array.from(event.clipboardData.files).find((item) => item.type.startsWith("image/"));
                      if (!file) return;
                      event.preventDefault();
                      attachImage(file);
                    }}
                    onKeyDown={(event) => {
                      if (mentionCandidates.length > 0) {
                        if (event.key === "ArrowDown") {
                          event.preventDefault();
                          setMentionIndex((idx) => (idx + 1) % mentionCandidates.length);
                          return;
                        }
                        if (event.key === "ArrowUp") {
                          event.preventDefault();
                          setMentionIndex((idx) => (idx - 1 + mentionCandidates.length) % mentionCandidates.length);
                          return;
                        }
                        if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
                          event.preventDefault();
                          pickMention(mentionCandidates[safeMentionIndex]);
                          return;
                        }
                        if (event.key === "Escape") {
                          event.preventDefault();
                          setMentionState(null);
                          return;
                        }
                      }
                      if (event.key === "Escape" && replyTarget && !emojiOpen) {
                        event.preventDefault();
                        setReplyTarget(null);
                        return;
                      }
                      if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.nativeEvent.isComposing) {
                        event.preventDefault();
                        event.currentTarget.form?.requestSubmit();
                      }
                    }}
                  />
                  <button type="submit" className={styles.sendButton} disabled={sending || composerLocked || (!draft.trim() && !image)}>
                    <PixelNavigationIcon name="send" className={styles.pixel} /> {sending ? "Đang gửi..." : "Gửi tin"}
                  </button>
                </div>

                {image && (
                  <div className={styles.attachmentPreview}>
                    {imagePreviewUrl && (
                      <button
                        type="button"
                        className={styles.attachmentThumbBtn}
                        aria-label="Xem trước ảnh đính kèm"
                        onClick={(event) => {
                          lightboxReturnFocus.current = event.currentTarget;
                          setLightboxImage({ src: imagePreviewUrl, alt: image.name });
                        }}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img className={styles.attachmentThumb} src={imagePreviewUrl} alt={image.name} />
                      </button>
                    )}
                    <div className={styles.attachmentMeta}>
                      <strong>{image.name}</strong>
                      <small>{Math.max(1, Math.round(image.size / 1024))} KB</small>
                    </div>
                    <button
                      type="button"
                      className={styles.pinnedAction}
                      disabled={sending}
                      onClick={() => setImage(null)}
                    >
                      Bỏ ảnh
                    </button>
                  </div>
                )}

                {emojiOpen && (
                  <div
                    className={styles.expressionPicker}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") {
                        setEmojiOpen(false);
                        setPreviewSticker(null);
                        composer.current?.focus();
                      }
                    }}
                  >
                    <div className={styles.stickerTabs} role="tablist" aria-label="Bộ nhãn dán Steppy">
                      {stickerPackIds.map((pack) => (
                        <button
                          key={pack}
                          type="button"
                          role="tab"
                          aria-selected={stickerPack === pack}
                          className={styles.stickerTab}
                          onClick={() => {
                            setStickerPack(pack);
                            setPreviewSticker(null);
                          }}
                        >
                          {stickerPackLabels[pack]}
                        </button>
                      ))}
                    </div>
                    <div
                      className={styles.stickerGrid}
                      role="tabpanel"
                      aria-label={`Nhãn dán ${stickerPackLabels[stickerPack]}`}
                    >
                      {stickersByPack[stickerPack].map((sticker) => {
                        const asset = stickerCatalog[sticker];
                        const isAnimated = Boolean(asset.animated);
                        const showAnimated = isAnimated && previewSticker === sticker && !prefersReducedMotion;
                        return (
                          <button
                            type="button"
                            key={sticker}
                            disabled={sending}
                            title={asset.label}
                            aria-label={`Gửi sticker: ${asset.label}`}
                            onMouseEnter={() => {
                              if (isAnimated) setPreviewSticker(sticker);
                            }}
                            onMouseLeave={() => setPreviewSticker((current) => (current === sticker ? null : current))}
                            onFocus={() => {
                              if (isAnimated) setPreviewSticker(sticker);
                            }}
                            onBlur={() => setPreviewSticker((current) => (current === sticker ? null : current))}
                            onClick={() => void sendMessage(sticker)}
                          >
                            <Image
                              src={showAnimated ? getStickerSrc(sticker, true) : asset.still}
                              data-pixel={isAnimated || undefined}
                              width={52}
                              height={52}
                              alt=""
                              unoptimized
                            />
                            {isAnimated && <span className={styles.stickerBadge} aria-hidden="true">GIF</span>}
                          </button>
                        );
                      })}
                    </div>
                    <div className={styles.attachmentTools} role="group" aria-label="Chọn emoji">
                      {groupEmojis.map((code) => {
                        const value = String.fromCodePoint(code);
                        return (
                          <button
                            key={code}
                            type="button"
                            disabled={sending}
                            onClick={() => {
                              const field = composer.current;
                              const start = field?.selectionStart ?? draft.length;
                              const end = field?.selectionEnd ?? start;
                              const next = draft.slice(0, start) + value + draft.slice(end);
                              if (next.length > 2000) return;
                              setDraft(next);
                              setEmojiOpen(false);
                              requestAnimationFrame(() => {
                                field?.focus();
                                field?.setSelectionRange(start + value.length, start + value.length);
                              });
                            }}
                          >
                            {value}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
              <div className={styles.composerHint} id={`${formId}-message-hint`}>
                <span>
                  {username ? `${username} · ` : ""}Enter để gửi · Shift + Enter xuống dòng
                  {activeRoomKind === "group" ? " · Gõ @ để nhắc tên" : ""} · Dán ảnh trực tiếp
                </span>
                <span>{draft.length}/2000</span>
              </div>
            </form>
          </>
        ) : sidebarMode === "groups" && selectedGroup ? (
          <div className={styles.membershipGate}>
            <span className={styles.emptyMonogram} aria-hidden="true">NH</span>
            <span className={styles.eyebrow}>GẶP NHỮNG NGƯỜI CÙNG HỌC</span>
            <h3>Thêm một góc nhìn, hiểu bài thêm một chút</h3>
            <p>Tham gia nhóm để đọc và gửi tin nhắn, cùng đặt câu hỏi và chia sẻ cách giải theo môn học.</p>
            <button type="button" className={styles.primaryButton} disabled={membershipBusy !== null} onClick={() => void changeMembership(true)}>
              {membershipBusy === selectedGroup.id ? "Đang tham gia..." : "Tham gia nhóm học"}
            </button>
            <small>Tài liệu và cuộc trò chuyện riêng của bạn không được chia sẻ vào nhóm.</small>
          </div>
        ) : (
          <div className={styles.welcome}>
            <button type="button" className={styles.backButton} onClick={() => setMobileRoom(false)}>
              {sidebarMode === "direct" ? "Danh sách nhắn riêng" : sidebarMode === "classes" ? "Danh sách lớp học phần" : "Danh sách nhóm"}
            </button>
            <Image
              src={sidebarMode === "direct" ? "/stickers/steppy/static/hello.webp" : "/stickers/steppy/static/book-peek.webp"}
              alt=""
              width={180}
              height={180}
              className={styles.welcomeArt}
              unoptimized
            />
            <h2 id={roomTitleId}>
              {sidebarMode === "direct"
                ? "Trao đổi riêng 1-1 với bạn học"
                : sidebarMode === "classes"
                  ? "Lớp học phần của bạn"
                  : unavailable
                    ? "Chưa tìm thấy nhóm học này"
                    : "Bài khó cũng dễ hơn khi có bạn học"}
            </h2>
            <p>
              {sidebarMode === "direct"
                ? "Chọn một bạn học theo username hoặc nhấn “Nhắn riêng” trong danh sách thành viên nhóm học để bắt đầu."
                : sidebarMode === "classes"
                  ? "Chọn một lớp học phần để trao đổi, xem thông báo của giảng viên và truy cập tài liệu theo từng tuần."
                  : unavailable
                    ? "Nhóm không có trong danh sách hiện tại. Hãy tải lại danh sách hoặc chọn một nhóm khác để tiếp tục."
                    : "Chọn một nhóm theo môn để cùng đặt câu hỏi, chia sẻ cách giải và giữ nhịp học tập mỗi ngày."}
            </p>
            {sidebarMode === "classes" && canCreateSection && (
              <button type="button" className={styles.primaryButton} onClick={() => { setMobileRoom(false); setCreatingSection(true); }}>
                Tạo lớp học phần mới
              </button>
            )}
            {sidebarMode === "groups" && (
              unavailable ? (
                <button type="button" className={styles.primaryButton} onClick={() => { setSubject(""); setListRefresh((current) => current + 1); }}>
                  Tải lại danh sách nhóm
                </button>
              ) : (
                <button type="button" className={styles.primaryButton} onClick={() => { setMobileRoom(false); setCreating(true); }}>
                  Tạo nhóm học của bạn
                </button>
              )
            )}
            {sidebarMode === "groups" && (
              <div className={styles.welcomeSubjects}>
                {subjectOptions.map((option) => (
                  <button type="button" key={option.value} onClick={() => { setSubject(option.value); setMobileRoom(false); }}>
                    {option.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {lightboxImage && (
        <div
          className={styles.lightboxBackdrop}
          role="dialog"
          aria-modal="true"
          aria-label="Phóng to ảnh trò chuyện"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setLightboxImage(null);
              lightboxReturnFocus.current?.focus();
            }
          }}
        >
          <div className={styles.lightboxDialog}>
            <header className={styles.lightboxHeader}>
              <strong>{lightboxImage.alt}</strong>
              <button
                ref={lightboxCloseBtn}
                type="button"
                className={styles.secondaryButton}
                onClick={() => {
                  setLightboxImage(null);
                  lightboxReturnFocus.current?.focus();
                }}
              >
                Đóng
              </button>
            </header>
            <div className={styles.lightboxStage}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={lightboxImage.src} alt={lightboxImage.alt} />
            </div>
          </div>
        </div>
      )}
      {activeSection && assignmentsOpen && (
        <SectionAssignmentsModal
          open={assignmentsOpen}
          onClose={() => setAssignmentsOpen(false)}
          section={activeSection}
          canCreate={canPostAnnouncement}
        />
      )}
      {activeSection?.can_manage && insightsOpen && (
        <SectionInsightsModal
          open={insightsOpen}
          onClose={() => setInsightsOpen(false)}
          section={activeSection}
        />
      )}
      {selectedGroup?.joined && sharedResourcesOpen && (
        <GroupSharedResourcesModal
          open={sharedResourcesOpen}
          onClose={() => setSharedResourcesOpen(false)}
          groupId={selectedGroup.id}
          groupName={selectedGroup.name}
          groupSubject={selectedGroup.subject}
        />
      )}
    </section>
  );
}
