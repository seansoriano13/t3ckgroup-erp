import { checklistDueDateError } from "@/utils/checklist";
import { engineTakes, groupTaskApprovalEngine, isGroupTaskEngineLive } from "./groupTaskApprovalEngine";
import { supabase } from "../lib/supabase";
import { fetchAllRows } from "../lib/fetchAllRows";
import { notificationService } from "./notificationService";
import { groupTaskActivityService } from "./groupTaskActivityService";
import { formatTaskPreview } from "../utils/taskFormatters";
import { HIDDEN_GROUP_TASK_STATUS_FILTER } from "../constants/status";
import { sorStageParticipantService } from "./sorStageParticipantService";
import { employeeGroupService } from "./employeeGroupService";
import { checklistForRole } from "./groupRoleService";
import { normaliseTeam } from "../utils/resolvePeople";

/**
 * Group Task members from a Team or an Employee Group: its people today, copied
 * once with no role. No link is kept, so later changes to the Team or group
 * never touch the task. The creator edits the list freely afterwards.
 *
 * @param {{ kind: "team" | "group", value: string }} source team name, or Employee Group id
 */
export async function resolveMemberSource({ kind, value }) {
  let people;
  if (kind === "group") {
    people = (await employeeGroupService.get(value)).members;
  } else if (kind === "team") {
    const wanted = normaliseTeam(value);
    const { data, error } = await supabase
      .from("employees")
      .select("id, name, sub_department, is_deleted");
    if (error) throw error;
    people = (data || []).filter((e) => !e.is_deleted && normaliseTeam(e.sub_department) === wanted);
  } else {
    throw new Error("Pick a Team or an Employee Group.");
  }
  return people.map((p) => ({
    employeeId: p.id,
    name: p.name,
    role: null,
    customRole: null,
    taskDescription: "",
    checklist: null,
  }));
}

const logGroupTaskActivity = async (groupTaskId, action, details = {}, actorId = null) => {
  try {
    await supabase.from("committee_task_logs").insert({
      committee_task_id: groupTaskId,
      action,
      details,
      actor_id: actorId,
    });
  } catch (err) {
    console.error("Failed to log group task activity", err);
  }
};

// Who rates a task: its Evaluator, or the creator when none was set.
const evaluatorOf = (task) => task.evaluator_id ?? task.created_by;

// A task whose members are all done waits for its Evaluator; the move runs the
// same whether the last member did it or someone sent the task by hand.
const enterAwaitingEvaluation = async (task, actorId, { automatic }) => {
  // Only an active task can enter, so two members finishing together, or a
  // manual send racing the last member, move it and tell the evaluator once.
  const { data: moved, error } = await supabase
    .from("committee_tasks")
    .update({
      status: "AWAITING_EVALUATION",
      awaiting_evaluation_at: new Date().toISOString(),
      evaluation_reminders_sent: 0,
    })
    .eq("id", task.id)
    .eq("status", "ACTIVE")
    .select("id");
  if (error) throw error;
  if (!moved?.length) return;

  await logGroupTaskActivity(task.id, "AWAITING_EVALUATION", { automatic }, actorId);
  groupTaskActivityService
    .addSystemEvent(
      task.id,
      automatic
        ? "All members are done. The group task is waiting for its evaluator."
        : "The group task was sent to its evaluator.",
      { event: "AWAITING_EVALUATION" },
    )
    .catch(console.error);

  const evaluatorId = evaluatorOf(task);
  // Live (#1522): the engine told the evaluator when the task went to them.
  if (evaluatorId && evaluatorId !== actorId && !(await isGroupTaskEngineLive())) {
    notificationService.createNotification({
      recipient_id: evaluatorId,
      sender_id: actorId,
      type: "GROUP_TASK_AWAITING_EVALUATION",
      title: "Group Task Ready to Rate",
      message: `"${task.title || "A group task"}" is ready for your rating.`,
      reference_id: task.id,
    });
  }
};

// Keeps a new-flow task's status in step with its members: all done moves it to
// Awaiting Evaluation, and anyone un-doing their part moves it back. A task from
// before this flow (auto_evaluation false) is only ever moved by hand.
const syncAwaitingEvaluation = async (task, actorId) => {
  if (!task?.auto_evaluation) return;
  if (task.status !== "ACTIVE" && task.status !== "AWAITING_EVALUATION") return;

  const { data: members, error } = await supabase
    .from("committee_task_members")
    .select("status")
    .eq("committee_task_id", task.id);
  if (error) throw error;

  const allDone = members.length > 0 && members.every((m) => m.status === "DONE");

  if (allDone && task.status === "ACTIVE") {
    await enterAwaitingEvaluation(task, actorId, { automatic: true });
    return;
  }

  if (!allDone && task.status === "AWAITING_EVALUATION") {
    const { error: backError } = await supabase
      .from("committee_tasks")
      .update({ status: "ACTIVE", awaiting_evaluation_at: null, evaluation_reminders_sent: 0 })
      .eq("id", task.id);
    if (backError) throw backError;

    await logGroupTaskActivity(task.id, "REOPENED", { reason: "MEMBER_PENDING" }, actorId);
    groupTaskActivityService
      .addSystemEvent(task.id, "Group task is active again — a member's work is not done.", {
        event: "REOPENED",
      })
      .catch(console.error);
  }
};

const upsertGroupChecklistActivity = async (groupTaskId, memberId, taskDescription, actorId = null) => {
  try {
    const { data: existingLogs } = await supabase
      .from("committee_task_logs")
      .select("id, details")
      .eq("committee_task_id", groupTaskId)
      .eq("action", "CHECKLIST_UPDATED")
      .eq("details->>memberId", memberId)
      .order("created_at", { ascending: false })
      .limit(1);

    if (existingLogs && existingLogs.length > 0) {
      const existingLog = existingLogs[0];
      const newDetails = {
        ...existingLog.details,
        taskDescription,
      };
      await supabase
        .from("committee_task_logs")
        .update({ details: newDetails, created_at: new Date().toISOString() })
        .eq("id", existingLog.id);
    } else {
      await supabase.from("committee_task_logs").insert({
        committee_task_id: groupTaskId,
        action: "CHECKLIST_UPDATED",
        details: { memberId, taskDescription },
        actor_id: actorId,
      });
    }
  } catch (err) {
    console.error("Failed to upsert group task activity", err);
  }
};

const GROUP_TASK_SELECT = `
  *,
  creator:employees!committee_tasks_created_by_fkey(name, department, sub_department, avatar_path),
  evaluator:employees!committee_tasks_evaluator_id_fkey(name, avatar_path),
  opportunity:sales_opportunities(client_name, sales_reference),
  members:committee_task_members(
    id, employee_id, task_description, checklist, status, grade, grade_remarks, rated_at, rated_by, role, custom_role, attachments,
    employee:employees!committee_task_members_employee_id_fkey(name, avatar_path, department, sub_department)
  )
`;

// Blank typed text means unset, stored as null rather than "".
// Refuses a checklist whose item due dates run past the task's Due Date.
const assertChecklistWithinDueDate = (checklist, taskDueDate) => {
  const message = checklistDueDateError(checklist, taskDueDate);
  if (message) throw new Error(message);
};

const blankToNull = (value) => (typeof value === "string" ? value.trim() : value) || null;

// The task-level fields a caller edits, by payload key: its column, and how a
// typed value becomes a stored one.
const DETAIL_FIELDS = {
  title: { column: "title", toColumn: (v) => v },
  description: { column: "description", toColumn: (v) => v },
  dueDate: { column: "due_date", toColumn: (v) => (v ? new Date(v).toISOString() : null) },
  startDate: { column: "start_date", toColumn: blankToNull },
  leadTime: { column: "lead_time", toColumn: blankToNull },
};

// Maps whichever detail fields `payload` carries to their columns; a key the
// payload doesn't have is left out, not nulled.
const toDetailColumns = (payload) =>
  Object.fromEntries(
    Object.entries(DETAIL_FIELDS)
      .filter(([key]) => key in payload)
      .map(([key, { column, toColumn }]) => [column, toColumn(payload[key])]),
  );

const getTaskDueDate = async (groupTaskId) => {
  if (!groupTaskId) return null;
  const { data } = await supabase
    .from("committee_tasks")
    .select("due_date")
    .eq("id", groupTaskId)
    .single();
  return data?.due_date ?? null;
};

export const groupTaskService = {
  // CREATE
  async createGroupTask(payload) {
    const { title, description, dueDate, startDate, leadTime, createdBy, evaluatorId, members, templateId, opportunityId, stageActionId, stageVisitId } = payload;

    if (!members || members.length === 0) {
      throw new Error("Add at least one member to the group task");
    }
    members.forEach((m) => assertChecklistWithinDueDate(m.checklist, dueDate));

    const { data: groupTask, error: groupError } = await supabase
      .from("committee_tasks")
      .insert([
        {
          title,
          description,
          ...toDetailColumns({ dueDate, startDate, leadTime }),
          created_by: createdBy,
          // Left empty when the creator rates, so the creator stays the default.
          evaluator_id: evaluatorId && evaluatorId !== createdBy ? evaluatorId : null,
          status: "ACTIVE",
          template_id: templateId ?? null,
          opportunity_id: opportunityId ?? null,
          // Issue #204 Part 2 — direct linkage to the Stage Action/Stage
          // Visit that created this group task.
          stage_action_id: stageActionId ?? null,
          stage_visit_id: stageVisitId ?? null,
        },
      ])
      .select()
      .single();

    if (groupError) throw groupError;

    // role/custom_role used to be dropped here even though the create form
    // collected them and the columns exist, which is why roles picked at
    // creation time never showed up again. addMemberToTask has always written
    // them; this brings create in line.
    // A role's default checklist fills in for a member who has none of their own.
    const { data: roleRows } = await supabase.from("committee_roles").select("role_name, default_checklist");
    const roleByName = new Map((roleRows || []).map((r) => [r.role_name, r]));
    const memberPayloads = members.map((m) => ({
      committee_task_id: groupTask.id,
      employee_id: m.employeeId,
      task_description: m.taskDescription || "",
      checklist: (m.role ? checklistForRole(roleByName.get(m.role), m.checklist) : m.checklist) || null,
      role: m.role || null,
      custom_role: m.customRole || null,
      status: "PENDING",
    }));

    const { error: membersError } = await supabase
      .from("committee_task_members")
      .insert(memberPayloads);

    if (membersError) {
      // rollback if needed
      await supabase.from("committee_tasks").delete().eq("id", groupTask.id);
      throw membersError;
    }

    await logGroupTaskActivity(groupTask.id, "CREATED", { title }, createdBy);
    groupTaskActivityService.addSystemEvent(
      groupTask.id,
      `Group task created: "${title}" by ${(await supabase.from("employees").select("name").eq("id", createdBy).single()).data?.name || "a manager"}.`,
      { event: "CREATED", title },
    ).catch(console.error);

    // Notifications
    const { data: creator } = await supabase
      .from("employees")
      .select("name")
      .eq("id", createdBy)
      .single();

    for (const member of members) {
      notificationService.createNotification({
        recipient_id: member.employeeId,
        sender_id: createdBy,
        type: "GROUP_ASSIGNED",
        title: "Assigned to Group Task",
        // An assignment can now be checklist-only, which would leave this
        // message trailing off after the colon. formatTaskPreview falls back
        // to an item count when there is no description text.
        message: `${creator?.name || "A Head"} assigned you to "${title}": ${formatTaskPreview(member.taskDescription, member.checklist)}`,
        reference_id: groupTask.id,
      });
    }

    return groupTask;
  },

  // UPDATE - Global Group Task fields
  async updateGroupTask(id, payload, actorId) {
    // Only the fields the caller sent are written, so a caller that knows
    // nothing of, say, Lead Time can't blank it by leaving it out.
    const changes = toDetailColumns(payload);

    const { data: oldTask, error: fetchError } = await supabase
      .from("committee_tasks")
      .select(Object.keys(changes).join(", "))
      .eq("id", id)
      .single();
    if (fetchError) throw fetchError;

    const { data: groupTask, error } = await supabase
      .from("committee_tasks")
      .update(changes)
      .eq("id", id)
      .select()
      .single();

    if (error) throw error;

    await logGroupTaskActivity(
      id,
      "TASK_UPDATED",
      { old: oldTask, new: changes },
      actorId
    );
    
    groupTaskActivityService.addSystemEvent(
      id,
      "Group task details were updated.",
      { event: "TASK_UPDATED" },
    ).catch(console.error);

    return groupTask;
  },

  /**
   * Changes who evaluates (rates) a Group Task. The UI offers this to the
   * task's creator, Super Admins and Heads; an older task, made before
   * evaluators existed, is how it gets one. A task that belongs to an SOR also
   * calls the new evaluator into it, the same as a Stage Action does, so they
   * can open the deal and find it under My SORs.
   */
  async changeEvaluator(groupTaskId, evaluatorId, actorId) {
    if (!evaluatorId) throw new Error("Pick who will evaluate this group task.");

    const { data: task, error: fetchError } = await supabase
      .from("committee_tasks")
      .select("id, evaluator_id, created_by, opportunity_id, stage_visit_id, stage_action_id")
      .eq("id", groupTaskId)
      .single();
    if (fetchError) throw fetchError;

    const previousId = task.evaluator_id ?? task.created_by;
    if (previousId === evaluatorId) return task;

    const { data: updated, error } = await supabase
      .from("committee_tasks")
      .update({ evaluator_id: evaluatorId })
      .eq("id", groupTaskId)
      .select()
      .single();
    if (error) throw error;

    await logGroupTaskActivity(
      groupTaskId,
      "TASK_UPDATED",
      { old: { evaluator_id: previousId }, new: { evaluator_id: evaluatorId } },
      actorId,
    );
    groupTaskActivityService.addSystemEvent(
      groupTaskId,
      "The evaluator of this group task was changed.",
      { event: "EVALUATOR_CHANGED", from: previousId, to: evaluatorId },
    ).catch(console.error);

    if (task.opportunity_id && task.stage_visit_id) {
      await sorStageParticipantService
        .openWindow(
          {
            opportunityId: task.opportunity_id,
            employeeId: evaluatorId,
            source: "action",
            sourceId: task.stage_action_id,
            openedVisitId: task.stage_visit_id,
          },
          actorId,
        )
        .catch((err) => console.error("Calling the new evaluator into the SOR failed:", err));
    }

    return updated;
  },

  // READ (Heads see all they created or are part of, super admin sees all, employees see where they are members)
  async getGroupTasks(userId, isHead, isSuperAdmin, department = null) {
    // Read in pages: the server stops a list at 1,000 rows without an error,
    // and the filter below runs on what came back, so newer tasks pushed a
    // person's own older tasks out of their list.
    const data = await fetchAllRows(() =>
      supabase
        .from("committee_tasks")
        .select(GROUP_TASK_SELECT)
        .not("status", "in", HIDDEN_GROUP_TASK_STATUS_FILTER)
        .order("created_at", { ascending: false })
        .order("id", { ascending: true }),
    );

    if (isSuperAdmin) return data;

    // Filter locally if needed
    return data.filter((ct) => {
      if (ct.created_by === userId) return true; // Created by this head
      if (ct.evaluator_id === userId) return true; // Rates this task
      // A Head can find a held task of their department to reopen it.
      if (isHead && ct.status === "ON_HOLD" && department && ct.creator?.department === department) return true;
      return ct.members.some((m) => m.employee_id === userId); // Is a member
    });
  },

  async getGroupTaskById(id) {
    const { data, error } = await supabase
      .from("committee_tasks")
      .select(GROUP_TASK_SELECT)
      .eq("id", id)
      .single();

    if (error) throw error;
    return data;
  },

  // UPDATE - Member Status (Employee marks done)
  async updateMemberStatus(memberId, status, userId) {
    const { data: member, error: fetchErr } = await supabase
      .from("committee_task_members")
      .select("*, committee_tasks(*)")
      .eq("id", memberId)
      .single();

    if (fetchErr) throw fetchErr;
    if (member.employee_id !== userId && member.committee_tasks.created_by !== userId) {
      throw new Error("Unauthorized to update this task");
    }

    const { error } = await supabase
      .from("committee_task_members")
      .update({ status })
      .eq("id", memberId);

    if (error) throw error;

    await logGroupTaskActivity(
      member.committee_task_id,
      status === "DONE" ? "MEMBER_DONE" : "MEMBER_PENDING",
      { memberId, employeeId: member.employee_id, taskDescription: member.task_description },
      userId
    );
    groupTaskActivityService.addSystemEvent(
      member.committee_task_id,
      status === "DONE"
        ? `Member marked their assignment as done: "${member.task_description || ""}".`
        : `Member un-marked their assignment: "${member.task_description || ""}".`,
      { event: status === "DONE" ? "MEMBER_DONE" : "MEMBER_PENDING", memberId },
    ).catch(console.error);

    await syncAwaitingEvaluation(member.committee_tasks, userId);

    // Tell the creator when a member marks DONE (never the member themselves).
    // On a task that waits for its evaluator on its own the evaluator hears once,
    // when it is ready, so the per-member note goes to the creator alone and not
    // to someone who is also the evaluator.
    if (status === "DONE") {
      const task = member.committee_tasks;
      const candidates = task.auto_evaluation
        ? [task.created_by].filter((id) => id !== evaluatorOf(task))
        : [task.created_by, task.evaluator_id];
      const recipientIds = [...new Set(candidates.filter((id) => id && id !== userId))];
      if (recipientIds.length > 0) {
        const { data: employee } = await supabase
          .from("employees")
          .select("name")
          .eq("id", userId)
          .single();

        for (const recipientId of recipientIds) {
          notificationService.createNotification({
            recipient_id: recipientId,
            sender_id: userId,
            type: "GROUP_MEMBER_DONE",
            title: "Member Completed Their Task",
            message: `${employee?.name || "A member"} marked their assignment as done: "${member.task_description || "assignment"}" in group task "${task.title || "a group task"}".`,
            reference_id: member.committee_task_id,
          });
        }
      }
    }

    return true;
  },

  async addMemberAttachment(memberId, attachment, userId) {
    const { data: member, error: fetchErr } = await supabase
      .from("committee_task_members")
      .select("*, committee_tasks(*)")
      .eq("id", memberId)
      .single();

    if (fetchErr) throw fetchErr;

    const existing = member.attachments || [];
    const newAttachments = [...existing, attachment];

    const { error } = await supabase
      .from("committee_task_members")
      .update({ attachments: newAttachments })
      .eq("id", memberId);

    if (error) throw error;

    const { data: currentUser } = await supabase.from("employees").select("name").eq("id", userId).single();
    const userName = currentUser?.name || "A member";

    await groupTaskActivityService.addComment(
      member.committee_task_id,
      userId,
      `${userName} uploaded a file.`,
      { attachments: [attachment] }
    );
    
    return true;
  },

  async updateMemberDescription(memberId, taskDescription, oldDescription, userId) {
    const { data: member, error: fetchErr } = await supabase
      .from("committee_task_members")
      .select("*, committee_tasks(*)")
      .eq("id", memberId)
      .single();

    if (fetchErr) throw fetchErr;
    if (member.employee_id !== userId && member.committee_tasks.created_by !== userId) {
      throw new Error("Unauthorized to update this task description");
    }

    const { error } = await supabase
      .from("committee_task_members")
      .update({ task_description: taskDescription })
      .eq("id", memberId);

    if (error) throw error;

    await logGroupTaskActivity(
      member.committee_task_id,
      "DESCRIPTION_UPDATED",
      {
        memberId,
        old: oldDescription,
        new: taskDescription,
      },
      userId
    );
  },

  // UPDATE - Send to the evaluator by hand, for work that will not be finished by everyone
  async sendToEvaluation(groupTaskId, actorId) {
    const { data: task, error: fetchError } = await supabase
      .from("committee_tasks")
      .select("*")
      .eq("id", groupTaskId)
      .single();
    if (fetchError) throw fetchError;

    if (task.status !== "ACTIVE") {
      throw new Error("Only an active group task can be sent to evaluation.");
    }

    await enterAwaitingEvaluation(task, actorId, { automatic: false });
    return { ...task, status: "AWAITING_EVALUATION" };
  },

  // REOPEN a task on hold: the RPC checks who may, and returns it to the status
  // it held before.
  async reopenGroupTask(groupTaskId) {
    const { data, error } = await supabase.rpc("group_task_reopen", {
      p_group_task_id: groupTaskId,
    });
    if (error) throw error;

    groupTaskActivityService
      .addSystemEvent(groupTaskId, "The group task was reopened.", { event: "REOPENED" })
      .catch(console.error);
    return data;
  },

  // RATE EMPLOYEES
  async rateMembers(groupTaskId, ratings, actorId) {
    // ratings = [{ memberId, grade, gradeRemarks }]
    // One step: every grade is saved and the group task moves to HR_PENDING together.
    // Live (#1522): the engine takes the rating; it writes the history and tells HR.
    if (await engineTakes(groupTaskId, "rate")) {
      await groupTaskApprovalEngine.rate(groupTaskId, ratings);
      return true;
    }
    const { error } = await supabase.rpc("group_task_rate_members", {
      p_group_task_id: groupTaskId,
      p_ratings: ratings.map((r) => ({
        member_id: r.memberId,
        grade: r.grade,
        grade_remarks: r.gradeRemarks ?? null,
      })),
    });
    if (error) throw error;

    await logGroupTaskActivity(
      groupTaskId,
      "RATED",
      { ratings: ratings.map(r => ({ memberId: r.memberId, grade: r.grade })) },
      actorId
    );
    groupTaskActivityService.addApprovalEntry(
      groupTaskId,
      actorId,
      `Members graded. Submitted to HR for verification.`,
      { event: "RATED", ratings: ratings.map(r => ({ memberId: r.memberId, grade: r.grade })) },
    ).catch(console.error);

    // Notify HR
    const { data: ct } = await supabase
      .from("committee_tasks")
      .select("*, creator:employees!committee_tasks_created_by_fkey(name)")
      .eq("id", groupTaskId)
      .single();

    notificationService.broadcastToRole(["HR"], {
      sender_id: actorId,
      type: "GROUP_TASK_READY_FOR_HR",
      title: "Group Task Ready",
      message: `Group task "${ct.title}" by ${ct.creator?.name} has been completed and graded. Ready for Verification.`,
      reference_id: groupTaskId,
      excludeSuperAdmin: true,
    });

    return true;
  },

  // CANCEL / DELETE
  async cancelGroupTask(id, actorId) {
    const { error } = await supabase
      .from("committee_tasks")
      .update({ status: "CANCELLED" })
      .eq("id", id);
    if (error) throw error;

    await logGroupTaskActivity(id, "CANCELLED", {}, actorId);
    groupTaskActivityService.addSystemEvent(
      id,
      "Group task was cancelled.",
      { event: "CANCELLED" },
    ).catch(console.error);

    return true;
  },

  /**
   * Ticks/unticks checklist items on a member's assignment.
   *
   * Only the assignee may do this, and only before they mark the assignment
   * DONE — the same rule the DONE button itself follows. DONE is what opens a
   * member up to being graded, so the checklist has to stop being editable at
   * the same moment, otherwise the evidence could change after submission.
   */
  async updateMemberChecklist(memberId, checklist, groupTaskId = null, actorId = null) {
    const { data: member, error: readError } = await supabase
      .from("committee_task_members")
      .select("employee_id, status")
      .eq("id", memberId)
      .single();

    if (readError) throw readError;
    if (actorId && member.employee_id !== actorId) {
      throw new Error("Only the assigned member can update this checklist.");
    }
    if (member.status === "DONE") {
      throw new Error(
        "This assignment is already marked done and can no longer be edited.",
      );
    }

    const { error } = await supabase
      .from("committee_task_members")
      .update({ checklist: checklist || null })
      .eq("id", memberId);
    if (error) throw error;

    if (groupTaskId && actorId) {
      await upsertGroupChecklistActivity(
        groupTaskId,
        memberId,
        typeof checklist === "string" ? checklist : JSON.stringify(checklist),
        actorId,
      );
    }

    return true;
  },

  async updateMemberAssignment(memberId, groupTaskId, payload, actorId) {
    const { taskDescription, checklist, role, customRole } = payload;

    if (checklist !== undefined) {
      assertChecklistWithinDueDate(checklist, await getTaskDueDate(groupTaskId));
    }

    const updates = {
      task_description: taskDescription ?? "",
      role: role || null,
      custom_role: customRole || null,
    };
    // Only touch checklist when the caller actually supplied it, so an edit
    // that leaves the checklist alone does not wipe it.
    if (checklist !== undefined) updates.checklist = checklist || null;

    const { error } = await supabase
      .from("committee_task_members")
      .update(updates)
      .eq("id", memberId);

    if (error) throw error;

    await logGroupTaskActivity(
      groupTaskId,
      "MEMBER_UPDATED",
      { memberId, role: customRole || role, taskDescription },
      actorId
    );
    groupTaskActivityService.addSystemEvent(
      groupTaskId,
      `Member assignment updated.`,
      { event: "MEMBER_UPDATED", memberId, role: customRole || role },
    ).catch(console.error);

    return true;
  },

  async removeMemberFromTask(memberId, groupTaskId, actorId) {
    // RLS refuses a delete by matching zero rows, not by erroring — so the
    // row count, not the error, is what says the member is really gone.
    const { data, error } = await supabase
      .from("committee_task_members")
      .delete()
      .eq("id", memberId)
      .select("id");

    if (error) throw error;
    if (!data?.length) {
      throw new Error(
        "This member wasn't removed. They may already be off the task, or you don't have permission to remove them.",
      );
    }

    await logGroupTaskActivity(
      groupTaskId,
      "MEMBER_REMOVED",
      { memberId },
      actorId
    );
    groupTaskActivityService.addSystemEvent(
      groupTaskId,
      "A member was removed from the group.",
      { event: "MEMBER_REMOVED", memberId },
    ).catch(console.error);

    // The people left may all be done already.
    const { data: task } = await supabase
      .from("committee_tasks")
      .select("*")
      .eq("id", groupTaskId)
      .single();
    await syncAwaitingEvaluation(task, actorId);

    return true;
  },

  // HR VERIFICATION
  async verifyGroupTask(id, actorId, remarks = "") {
    if (await engineTakes(id, "verify")) {
      await groupTaskApprovalEngine.verify(id, remarks);
      return true;
    }
    const { error } = await supabase
      .from("committee_tasks")
      .update({
        status: "HR_VERIFIED",
        hr_verified: true,
        hr_verified_at: new Date().toISOString(),
        hr_verified_by: actorId,
        hr_remarks: remarks,
      })
      .eq("id", id);

    if (error) throw error;

    await logGroupTaskActivity(id, "HR_VERIFIED", { remarks }, actorId);
    groupTaskActivityService.addHrEntry(
      id,
      actorId,
      remarks ? `HR verified. Remarks: ${remarks}` : "HR verified the group task.",
      { event: "HR_VERIFIED", remarks },
    ).catch(console.error);

    return true;
  },

  async rejectGroupTask(id, actorId, remarks) {
    if (await engineTakes(id, "verify")) {
      await groupTaskApprovalEngine.returnIt(id, remarks);
      return true;
    }
    // Reset member statuses to PENDING so they can resubmit
    const { data: members } = await supabase
      .from("committee_task_members")
      .select("id")
      .eq("committee_task_id", id);

    if (members && members.length > 0) {
      // Update each member individually to avoid RLS policies blocking bulk updates
      for (const member of members) {
        await supabase
          .from("committee_task_members")
          .update({ status: "PENDING", grade: null, grade_remarks: null, rated_at: null, rated_by: null })
          .eq("id", member.id);
      }
    }

    const { error } = await supabase
      .from("committee_tasks")
      .update({
        status: "ACTIVE", // Goes back to ACTIVE so members can resubmit
        hr_remarks: remarks,
      })
      .eq("id", id);
      
    if (error) throw error;

    await logGroupTaskActivity(id, "HR_REJECTED", { remarks }, actorId);
    groupTaskActivityService.addSystemEvent(
      id,
      remarks ? `HR rejected — task returned for revision. Remarks: ${remarks}` : "HR rejected — task returned for revision.",
      { event: "HR_REJECTED", remarks },
    ).catch(console.error);

    return true;
  },

  // GET HISTORY
  async getGroupTaskHistory(taskId) {
    const { data, error } = await supabase
      .from("committee_task_logs")
      .select("*, actor:employees!committee_task_logs_actor_id_fkey(name, avatar_path)")
      .eq("committee_task_id", taskId)
      .order("created_at", { ascending: false });

    if (error) throw error;
    return data;
  },

  // ADD MEMBER ON THE FLY
  async addMemberToTask(groupTaskId, payload, actorId) {
    const { employeeId, taskDescription, checklist, role, customRole } = payload;

    assertChecklistWithinDueDate(checklist, await getTaskDueDate(groupTaskId));

    const { error } = await supabase
      .from("committee_task_members")
      .insert({
        committee_task_id: groupTaskId,
        employee_id: employeeId,
        task_description: taskDescription || "",
        checklist: checklist || null,
        role: role || null,
        custom_role: customRole || null,
        status: "PENDING"
      });

    if (error) throw error;

    await logGroupTaskActivity(
      groupTaskId,
      "MEMBER_ADDED",
      { addedEmployeeId: employeeId, role: customRole || role },
      actorId
    );
    groupTaskActivityService.addSystemEvent(
      groupTaskId,
      `New member added to the group.`,
      { event: "MEMBER_ADDED", employeeId, role: customRole || role },
    ).catch(console.error);

    // Get creator and task to notify
    const { data: ct } = await supabase
      .from("committee_tasks")
      .select("*, creator:employees!committee_tasks_created_by_fkey(name, avatar_path)")
      .eq("id", groupTaskId)
      .single();

    // A new member arrives PENDING, with work still to do — a task the group
    // had already closed out (awaiting evaluation, or somewhere in the HR hand-off) is
    // no longer an accurate description of it, and every "mark done" control
    // in the UI is gated on ACTIVE, which would leave the new member with no
    // way to ever mark their assignment done. Reopen it so it does not sit
    // permanently locked at a status that predates the new work.
    if (ct && ["AWAITING_EVALUATION", "HR_PENDING", "HR_VERIFIED"].includes(ct.status)) {
      const { error: reopenError } = await supabase
        .from("committee_tasks")
        .update({ status: "ACTIVE", hr_remarks: null, awaiting_evaluation_at: null, evaluation_reminders_sent: 0 })
        .eq("id", groupTaskId);
      if (reopenError) throw reopenError;

      await logGroupTaskActivity(
        groupTaskId,
        "REOPENED",
        { reason: "MEMBER_ADDED", employeeId },
        actorId
      );
      groupTaskActivityService.addSystemEvent(
        groupTaskId,
        "Group task reopened — a new member was added after it was closed out.",
        { event: "REOPENED" },
      ).catch(console.error);
    }

    notificationService.createNotification({
      recipient_id: employeeId,
      sender_id: actorId,
      type: "GROUP_ASSIGNED",
      title: "Added to Active Group Task",
      message: `${ct?.creator?.name || "A Head"} added you to "${ct?.title}": ${formatTaskPreview(taskDescription, checklist)}`,
      reference_id: groupTaskId,
    });

    return true;
  }
};
