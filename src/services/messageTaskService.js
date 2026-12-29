import { supabase } from "../lib/supabase";
import { itemToRecordKey } from "../utils/recordLink";
import { toDescriptor } from "../utils/attachments";
import { isPrivateFile, privateFileService } from "./privateFileService";
import { storageService } from "./storageService";
import { kindLabel, referenceTarget } from "./chatReferenceService";

/**
 * A task made from a chat message (#1959). The task itself is saved by Log Task or the Group Task form
 * with `fromMessage: { chatKind, messageId }`; the database writes the link with it and refuses a
 * message the caller cannot read.
 */

export const messageTasksKey = ["messageTasks"];

/** The columns a new task carries for the message it came from. */
export const fromMessageColumns = (fromMessage) =>
  fromMessage ? { from_chat_kind: fromMessage.chatKind, from_message_id: fromMessage.messageId } : {};

// The kinds a Group Task holds as a Reference (#1607).
const GROUP_TASK_REFERENCE_KINDS = ["SOR", "PURCHASE_REQUEST", "IPAS"];
export const splitReferences = (references = [], as) => ({
  held: as === "GROUP_TASK" ? references.filter((r) => GROUP_TASK_REFERENCE_KINDS.includes(r.kind)) : [],
  linked: as === "GROUP_TASK" ? references.filter((r) => !GROUP_TASK_REFERENCE_KINDS.includes(r.kind)) : references,
});

const WINDOW_PAGES = { TASK: "/tasks", GROUP_TASK: "/group-tasks", PURCHASE_REQUEST: "/purchasing" };

/** A record's address. The kind only, never its number or title: the task may be read by more people. */
export function referenceLink({ kind, id }, origin = window.location.origin) {
  const target = referenceTarget(kind, id);
  const path = target.window ? `${WINDOW_PAGES[kind]}?open=${itemToRecordKey(target.window)}` : target.to;
  return `${kindLabel(kind)}: ${origin}${path}`;
}

/** The description a new task starts with: the message's text, then its references as links. */
export const taskDescriptionOf = (text, references = []) =>
  [String(text ?? "").trim(), references.map((r) => referenceLink(r)).join("\n")].filter(Boolean).join("\n\n");

export const messageTaskService = {
  /** Every task made from these messages: `[{ message_id, kind, record_id, state, title, status }]`. */
  async became(chatKind, messageIds) {
    if (!messageIds.length) return [];
    const { data, error } = await supabase.rpc("chat_message_tasks", { p_chat_kind: chatKind, p_message_ids: messageIds });
    if (error) throw error;
    return data ?? [];
  },

  /** `{ chat_kind, chat_id }` for a task made from a message, or null. `chat_id` only if the caller can open it. */
  async source(taskKind, taskId) {
    const { data, error } = await supabase.rpc("task_chat_source", { p_task_kind: taskKind, p_task_id: taskId });
    if (error) throw error;
    return data?.[0] ?? null;
  },

  /**
   * The ticked files of a message, as files a task may keep: a public link stays as it is; a private
   * one is copied to the uploads every task file uses, so the task's readers can open it.
   */
  async copyFiles(files) {
    const copies = [];
    for (const file of files.map(toDescriptor).filter(Boolean)) {
      if (!file.path) {
        copies.push(file);
        continue;
      }
      const [signed] = isPrivateFile(file) ? await privateFileService.withUrls([file]) : [file];
      const response = signed?.url ? await fetch(signed.url) : null;
      if (!response?.ok) throw new Error(`Could not copy ${file.name}.`);
      const blob = await response.blob();
      const url = await storageService.uploadToCloudinary(new File([blob], file.name, { type: file.type || blob.type }));
      copies.push({ url, name: file.name, type: file.type || blob.type, bytes: blob.size });
    }
    return copies;
  },
};
