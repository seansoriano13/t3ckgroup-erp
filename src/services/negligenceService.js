import { supabase } from "../lib/supabase";
import { privateFileService } from "./privateFileService";

// Negligence Cases (#1909). The database decides who may file, read, answer and withdraw one; the tables are
// closed. Deciding goes through the approval engine (type negligence_case, approvalService). A decided case has its
// `outcome` (#1910): what it did to the commission, with amounts only for who may see them.

/** The private bucket the proof and the answers' files sit in, under the id of who adds them. */
const NEGLIGENCE_FILES_BUCKET = "negligence-case-files";

const call = async (name, args) => {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw error;
  return data;
};

export const negligenceService = {
  /**
   * One SOR's `cases` that the caller may read, and `files`: the departments they may file in, each with the
   * `people` who have a share there. Both are empty for everyone else.
   */
  getForSor: (opportunityId) => call("commission_negligence_cases", { p_opportunity_id: opportunityId }),

  /** One case. "P0002" both for an unknown id and for a case the caller may not read. */
  getCase: (caseId) => call("commission_negligence_case", { p_case_id: caseId }),

  /** Files one and gives back its id. `employeeId` null is the whole department. `files` as `uploader` returned them. */
  file: ({ opportunityId, departmentId, employeeId, level, happenedOn, description, files }) =>
    call("commission_file_negligence_case", {
      p_opportunity_id: opportunityId,
      p_department_id: departmentId,
      p_employee_id: employeeId,
      p_level: level,
      p_happened_on: happenedOn,
      p_description: description,
      p_files: files,
    }),

  /** The caller's own answer: once, and within the 5 days. */
  answer: (caseId, answer, files) => call("commission_answer_negligence_case", { p_case_id: caseId, p_answer: answer, p_files: files }),

  /** By whoever filed it, until it is decided. */
  withdraw: (caseId, reason) => call("commission_withdraw_negligence_case", { p_case_id: caseId, p_reason: reason }),

  /** What a decided case takes off a share (#1910): `{ [departmentId]: { minor, moderate, major, critical } }`; a level not typed is missing. */
  async getRates() {
    const { data, error } = await supabase.from("commission_negligence_rates").select("department_id, level, percent");
    if (error) throw error;
    const rates = {};
    for (const row of data) rates[row.department_id] = { ...rates[row.department_id], [row.level]: Number(row.percent) };
    return rates;
  },

  /** Sets one department's rates: `[{ level, percent }]`, percent null for one that is not typed. Super Admin only. */
  setRates: (departmentId, rates) => call("commission_set_negligence_rates", { p_department_id: departmentId, p_rates: rates }),

  /** An `uploadFile` for useFileAttachments: into the private bucket, under the caller's own id. */
  uploader: (employeeId) => (file, opts) => privateFileService.upload(NEGLIGENCE_FILES_BUCKET, employeeId, file, opts),
};
