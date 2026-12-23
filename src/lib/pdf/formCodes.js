/**
 * The printed TG forms (spec #1596, issue #1608): each form's name, form code,
 * revision and department. Every printout draws its header and footer from here
 * (tgForm.js). Name and department are held here only.
 *
 * Code and revision come from the Forms list (printedForms.js, #1843), where HR
 * changes them. The ones here are what prints when that list can't be read.
 *
 * A blank `code` or `revision` prints as an empty labelled spot of fixed width, so
 * the header does not move when one is filled in.
 *
 * `department` is the department's name as the header says it ("Purchasing
 * department") and as the footer says it ("Purchasing").
 */
export const TG_FORMS = {
  ipas: { name: 'IPAS', code: '', revision: '', department: 'Purchasing' },
  canvass: { name: 'Canvass', code: '', revision: '', department: 'Purchasing' },
  s0Evaluation: { name: 'S0 Evaluation', code: '', revision: '', department: 'Purchasing' },
  transmittal: { name: 'Transmittal Form', code: 'TG03', revision: '', department: 'Purchasing' },
  tsr: { name: 'Technical Service Report', code: '', revision: '', department: 'Technical' },
  // The HR forms stay on letter paper (issue #1610).
  leave: { name: 'Leave Request', code: 'TG-11', revision: '', department: 'Human resources' },
  overtime: { name: 'Overtime Request', code: 'TG-12', revision: '', department: 'Human resources' },
  undertime: { name: 'Undertime Request', code: 'TG-13', revision: '', department: 'Human resources' },
  memo: { name: 'Memo', code: '', revision: '', department: 'Human resources' },
  commissionComputation: { name: 'Commission Computation Sheet', code: '', revision: '', department: 'Finance & Accounting' },
};

/**
 * The entry for a form key, or a loud failure: a typo must not print a form with no header.
 * `forms` is what the Forms list says (loadPrintedForms); its code and revision win, blank or not.
 */
export function getTgForm(key, forms) {
  const form = TG_FORMS[key];
  if (!form) throw new Error(`Unknown TG form: "${key}"`);
  return { ...form, ...forms?.[key] };
}
