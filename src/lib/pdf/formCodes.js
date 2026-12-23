/**
 * The one list of TG forms (spec #1596, issue #1608): each form's name, form code,
 * revision and department. Every printout draws its header and footer from here
 * (tgForm.js), so filling in a code or a revision is a one-line change to this list.
 *
 * A blank `code` or `revision` prints as an empty labelled spot of fixed width, so
 * the header does not move when one is filled in. Codes that print today stay as
 * they are (TG03, TG-11, TG-12, TG-13); the team sends the rest later.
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
};

/** The list's entry for a form key, or a loud failure: a typo must not print a form with no header. */
export function getTgForm(key) {
  const form = TG_FORMS[key];
  if (!form) throw new Error(`Unknown TG form: "${key}"`);
  return form;
}

/** The key of the form that prints a code ("TG-11" gives "leave"), or null: for a view model that carries only its printed code. */
export function tgKeyByCode(code) {
  return Object.keys(TG_FORMS).find((key) => TG_FORMS[key].code === code) ?? null;
}
