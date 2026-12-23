/** Printing a Commission Computation Sheet: the reads around the pure document builder. */
import { commissionComputationService } from '../../services/commissionComputationService';
import { formatManilaDate } from '../manilaDate';
import { buildCommissionComputationDocument } from './commissionComputationDocument';
import { openPrintWindow, printIntoWindow } from './htmlPrinter';
import { loadPrintedForms } from './printedForms';

/** Opens the window the sheet prints into. Call it in the click itself. Null when a popup blocker refused. */
export const openComputationPrintWindow = () => openPrintWindow('Commission Computation Sheet');

/** Prints one saved computation. The caller closes the window if this fails. */
export async function printComputation(id, { printWindow, printedBy = null, now = new Date() }) {
  const [computation, forms] = await Promise.all([commissionComputationService.get(id), loadPrintedForms()]);
  if (!computation) throw new Error('This Commission Computation was deleted.');
  await printIntoWindow(printWindow, buildCommissionComputationDocument(computation, { printedOn: formatManilaDate(now.toISOString()), printedBy, forms }));
}
