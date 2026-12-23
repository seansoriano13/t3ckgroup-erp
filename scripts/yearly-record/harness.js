/**
 * The page the PDF job (#1848) opens: it composes one record's print with the app's own print modules, as the
 * app's Print button would, and hands back the HTML. Nothing here writes: no refresh from Odoo, no
 * "printed" stamp. Anything the print would leave out quietly (a signature, a Packing List file, the Forms
 * list's code and revision) is an error.
 */
import { buildCostingMatrixDocument } from "../../src/lib/pdf/costingMatrixDocument";
import { prepareCostingMatrixForPrint } from "../../src/lib/pdf/costingMatrixPrinter";
import { hydrateRecordsForPrint } from "../../src/lib/pdf/htmlPrinter";
import { buildIpasDocument } from "../../src/lib/pdf/ipasDocument";
import { prepareIpasForPrint } from "../../src/lib/pdf/ipasPrinter";
import { readPrintedForms } from "../../src/lib/pdf/printedForms";
import { buildQuadDocument } from "../../src/lib/pdf/quadPrototype";
import { buildTransmittalHtml } from "../../src/lib/pdf/transmittalPrinter";
import { buildTsrHtml } from "../../src/lib/pdf/tsrPrinter";
import { supabase } from "../../src/lib/supabase";
import { costingMatrixService } from "../../src/services/costingMatrixService";
import { lwopService } from "../../src/services/lwopService";
import { offsetService } from "../../src/services/offsetService";
import { silService } from "../../src/services/silService";
import { transmittalService } from "../../src/services/transmittalService";
import { groupLeaveRows } from "../../src/utils/leaveGroups";

/** Where the Document Center reads each time-off form from, and the type it tags the rows with. */
const TIME_OFF = {
  sil_leaves: ["SIL", () => silService.getAllSilLeaves()],
  offset_leaves: ["OFFSET", () => offsetService.getAllOffsetLeaves()],
  lwop_leaves: ["LWOP", () => lwopService.getAllLwopLeaves()],
  overtime_requests: ["OVERTIME", () => offsetService.getAllOvertimeRequests()],
  undertime_requests: ["UNDERTIME", () => offsetService.getAllUndertimeRequests()],
};
const rowsRead = new Map();

/** One application as the Document Center's tray holds it, printed alone on its sheet. */
async function timeOff({ table, rows }) {
  const [type, read] = TIME_OFF[table];
  if (!rowsRead.has(table)) rowsRead.set(table, await read());
  const wanted = new Set(rows);
  const found = rowsRead.get(table).filter((row) => wanted.has(row.id));
  if (found.length !== wanted.size) throw new Error("The application is not all there.");
  const [application] = groupLeaveRows(found.map((row) => ({ ...row, type })));
  const [mapped, forms] = await Promise.all([hydrateRecordsForPrint([application]), readPrintedForms()]);
  return buildQuadDocument(mapped, { printedAt: new Date().toISOString(), forms });
}

const FORMS = {
  async ipas({ id }) {
    // Only a filed IPAS prints without asking Odoo (which could clear approvals).
    const { data, error } = await supabase.from("ipas").select("state").eq("id", id).maybeSingle();
    if (error || data?.state !== "filed") throw new Error("The IPAS is not filed.");
    const [vm, forms] = await Promise.all([prepareIpasForPrint(id), readPrintedForms()]);
    return buildIpasDocument(vm, { forms });
  },
  async s0_evaluations({ id }) {
    const opportunity = await costingMatrixService.getHeader(id);
    const [vm, forms] = await Promise.all([
      prepareCostingMatrixForPrint(id, { opportunity: opportunity ?? {} }),
      readPrintedForms(),
    ]);
    return buildCostingMatrixDocument(vm, { forms });
  },
  async tsr({ id }) {
    const tsr = await transmittalService.getTsr(id);
    if (!tsr) throw new Error("The slip has no Technical Service Report.");
    return buildTsrHtml(tsr, { strict: true });
  },
  transmittals: ({ id }) => buildTransmittalHtml(id, { strict: true }),
  leave: timeOff,
  overtime: timeOff,
  undertime: timeOff,
};

/** The print modules warn and carry on when a picture will not load; here that fails the record. */
const LEFT_OUT = /signature|Packing List file/i;

window.yearlyRecord = {
  async build(form, record) {
    const warn = console.warn;
    let leftOut = false;
    console.warn = (...args) => {
      if (LEFT_OUT.test(String(args[0]))) leftOut = true;
      warn(...args);
    };
    try {
      const html = await FORMS[form](record);
      if (leftOut || html.includes("signature image unavailable") || html.includes('class="pk-bad"')) {
        throw new Error("Something the print needs would not load.");
      }
      return html;
    } finally {
      console.warn = warn;
    }
  },
};
