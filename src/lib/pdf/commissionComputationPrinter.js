/** Printing a Commission Computation Sheet: the reads around the pure document builder. */
import { commissionComputationService } from '../../services/commissionComputationService';
import { formatManilaDate } from '../manilaDate';
import { openPrintWindow, printIntoWindow } from './htmlPrinter';
import { loadPrintedForms } from './printedForms';

/** Opens the window the sheet prints into. Call it in the click itself. Null when a popup blocker refused. */
export const openComputationPrintWindow = () => openPrintWindow('Commission Computation Sheet');

/** Prints one saved computation, `formal` or `colour`. The caller closes the window if this fails. */
export async function printComputation(id, { printWindow, style = 'formal', printedBy = null, now = new Date() }) {
  const [computation, forms, { buildCommissionComputationDocument }] = await Promise.all([
    commissionComputationService.get(id),
    loadPrintedForms(),
    // Loaded when asked for: turning the figure into markup brings React's server renderer with it.
    import('./commissionComputationDocument'),
  ]);
  if (!computation) throw new Error('This Commission Computation was deleted.');
  await printIntoWindow(printWindow, buildCommissionComputationDocument(computation, { style, printedOn: formatManilaDate(now.toISOString()), printedBy, forms }));
}
