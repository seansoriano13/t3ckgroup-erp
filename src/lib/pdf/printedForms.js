/**
 * The code and revision each printed form takes from the Forms list (#1843, spec #1838).
 *
 * Every print and preview reads the list afresh, so HR's change shows on the next one. The answer is
 * `{ [print key]: { code, revision } }`, handed to the document builders as `forms`; a blank in the list
 * stays blank. When the list can't be read it is `{}`, and the builders print what formCodes.js holds.
 */

import { companyFormsService } from '../../services/companyFormsService';

/** How long a print waits for the list before going on without it. */
export const PRINTED_FORMS_WAIT_MS = 4000;

const byPrintKey = (rows) =>
  Object.fromEntries(
    rows.filter((row) => row.print_key).map((row) => [row.print_key, { code: row.code ?? '', revision: row.revision ?? '' }]),
  );

/**
 * The same answer for a print nobody looks at before it is kept (the yearly record, #1848): a list that can't
 * be read throws, so the print never takes the codes of formCodes.js unnoticed.
 */
export async function readPrintedForms() {
  return byPrintKey(await companyFormsService.list());
}

/** Never rejects and never takes longer than PRINTED_FORMS_WAIT_MS: a slow or failed read must not stop a print. */
export async function loadPrintedForms() {
  let timer;
  const gaveUp = new Promise((resolve) => {
    timer = setTimeout(resolve, PRINTED_FORMS_WAIT_MS, []);
  });
  try {
    const rows = await Promise.race([companyFormsService.list(), gaveUp]);
    return byPrintKey(rows);
  } catch (error) {
    console.warn('Failed to read the Forms list for printing', error);
    return {};
  } finally {
    clearTimeout(timer);
  }
}
