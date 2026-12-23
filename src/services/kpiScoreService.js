import { supabase } from "../lib/supabase";

// The KPI Score (#1906, #1907, ADR 0067). The database works it out and decides who may read whose; no amounts here.

const call = async (name, args = {}) => {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw error;
  return data;
};

export const kpiScoreService = {
  /** One person's score for a cycle (its first day; null = the one running), with every task behind it. Their own unless named. */
  getScore: (employeeId = null, cycle = null) => call("commission_kpi_score", { ...(employeeId && { p_employee_id: employeeId }), ...(cycle && { p_cycle: cycle }) }),

  /** The Scores list of a cycle: everyone for the full view and HR, a head's own people for a head. */
  getScores: (cycle = null) => call("commission_kpi_scores", cycle ? { p_cycle: cycle } : {}),

  /** Which scores the viewer may list: "all", "people" or null. */
  getAccess: () => call("commission_kpi_access"),

  /** Questions the caller's own score, once per cycle, until 7 days after it ends. */
  question: (cycle, note) => call("commission_question_kpi_score", { p_cycle: cycle, p_note: note }),

  /** Types or changes a score, with a reason the person reads. The Commission Final Approver who decides it only. */
  setScore: (employeeId, cycle, score, reason) => call("commission_set_kpi_score", { p_employee_id: employeeId, p_cycle: cycle, p_score: score, p_reason: reason }),

  /** Answers a question and keeps the score. */
  answer: (employeeId, cycle, answer) => call("commission_answer_kpi_question", { p_employee_id: employeeId, p_cycle: cycle, p_answer: answer }),

  /** What each grade is worth, best first: `[{ grade, points }]`; empty until a Super Admin sets it. */
  async getGradePoints() {
    const { data, error } = await supabase.from("commission_grade_points").select("grade, points").order("grade", { ascending: false });
    if (error) throw error;
    return data.map((row) => ({ grade: row.grade, points: Number(row.points) }));
  },

  /** Sets all five at once. The database takes it from a Super Admin only and records the change. */
  setGradePoints: (points) => call("commission_set_grade_points", { p_points: points }),

  /** The policy's KPI table (#1908), highest score first: `[{ from, to, keep }]`; keep is null on the lowest row. Empty until typed. */
  async getBands() {
    const { data, error } = await supabase.from("commission_kpi_bands").select("from_score, to_score, keep_percent").order("from_score", { ascending: false });
    if (error) throw error;
    return data.map((row) => ({ from: row.from_score, to: row.to_score, keep: row.keep_percent == null ? null : Number(row.keep_percent) }));
  },

  /** Sets the whole table at once. Super Admin only; a gap or an overlap is refused. */
  setBands: (bands) => call("commission_set_kpi_bands", { p_bands: bands }),

  /** The day cuts start: a cycle that starts on or after it has them. */
  async getCutStart() {
    const { data, error } = await supabase.from("commission_cut_start").select("starts_on").maybeSingle();
    if (error) throw error;
    return data?.starts_on ?? null;
  },

  /** Moves that day. Super Admin only, and never across the cycle of an Approved release. */
  setCutStart: (day) => call("commission_set_cut_start", { p_day: day }),

  /** What someone with a score in the lowest row is paid: proposed by one Final Approver, agreed by the other. */
  proposeKeep: (employeeId, cycle, percent, reason) => call("commission_propose_kpi_keep", { p_employee_id: employeeId, p_cycle: cycle, p_percent: percent, p_reason: reason }),
  agreeKeep: (employeeId, cycle, percent) => call("commission_agree_kpi_keep", { p_employee_id: employeeId, p_cycle: cycle, p_percent: percent }),
};
