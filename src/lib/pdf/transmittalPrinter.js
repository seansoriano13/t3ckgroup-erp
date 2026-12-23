/**
 * Printing a Transmittal as TG03 (issue #258): the I/O around the pure pieces.
 *
 *   transmittalService.get        the slip, with its lines, stages and Check by
 *   buildTransmittalViewModel     what the paper says (transmittalViewModel.js)
 *   buildTransmittalDocument      the A4 sheets (transmittalDocument.js)
 *   printIntoWindow               the browser's own print dialog
 *
 * The caller opens the window in the click (`openTransmittalPrintWindow`): a
 * popup blocker only allows a window opened while the click is fresh.
 */

import { transmittalService } from '../../services/transmittalService';
import { signatureService } from '../../services/signatureService';
import { buildTransmittalDocument } from './transmittalDocument';
import { buildTransmittalViewModel } from './transmittalViewModel';
import { loadPrintedForms, readPrintedForms } from './printedForms';
import { buildPackingListHtml, loadPackingListPages, PACKING_PAGES_CSS } from './packingListPages';
import { supabase } from '../supabase';
import { PACKING_LIST_BUCKET } from '../../services/transmittalService';
import { blobToDataUrl, openPrintWindow, printIntoWindow } from './htmlPrinter';

/** Opens the window the Transmittal will print into. Call it synchronously in the click. Null when a popup blocker refused. */
export function openTransmittalPrintWindow() {
  return openPrintWindow('Transmittal');
}

/**
 * Puts each signer's stored signature, on the stage rows and the Check by
 * slots, as `signatureBase64` (#258). A signer with no file, or one whose file
 * won't load, prints the name only.
 */
async function hydrateSignatures(transmittal) {
  const pathOf = (p) => p?.signature_path ?? p?.signaturePath ?? null;
  const signers = [
    ...(transmittal.stages ?? []).flatMap((s) => [s.first_signer, s.second_signer]),
    transmittal.checkBy?.first,
    transmittal.checkBy?.second,
  ].filter(pathOf);
  const images = new Map();
  await Promise.all(
    [...new Set(signers.map(pathOf))].map(async (path) => {
      try {
        const blob = await signatureService.downloadSignature(path);
        if (blob) images.set(path, await blobToDataUrl(blob));
      } catch (error) {
        console.warn("Failed to load signature for the printed Transmittal", error);
      }
    }),
  );
  for (const signer of signers) {
    const image = images.get(pathOf(signer));
    if (image) signer.signatureBase64 = image;
  }
}

/**
 * The Packing List sheets that follow the slip (#1536). A slip with no files
 * adds nothing and loads no PDF renderer; an unreadable list says so on a sheet.
 */
async function packingListExtra(transmittal) {
  const files = transmittal.packingFiles;
  if (Array.isArray(files) && files.length === 0) return {};
  const pages = Array.isArray(files)
    ? await loadPackingListPages(files, {
        download: async (path) => {
          const { data, error } = await supabase.storage.from(PACKING_LIST_BUCKET).download(path);
          if (error) throw new Error(error.message);
          return data;
        },
        toDataUrl: blobToDataUrl,
      })
    : null;
  return { extraHtml: buildPackingListHtml(transmittal.number, pages), extraCss: PACKING_PAGES_CSS };
}

/**
 * The whole print of one Transmittal as an HTML document: the slip and its Packing List sheets. `strict` is for
 * a print nobody looks at before it is kept (the yearly record, #1848): a failed read of the roster, the
 * checklist or the Forms list fails the print instead of leaving them blank.
 */
export async function buildTransmittalHtml(id, { printedBy = null, now = new Date(), strict = false } = {}) {
  // The roster and checklist are print furniture: a failed read leaves them blank.
  const blankUnlessStrict = (read) => (strict ? read : read.catch(() => []));
  const [transmittal, checkByRoster, referenceOptions, forms] = await Promise.all([
    transmittalService.get(id),
    blankUnlessStrict(transmittalService.checkByRoster()),
    blankUnlessStrict(transmittalService.referenceOptions()),
    strict ? readPrintedForms() : loadPrintedForms(),
  ]);
  if (!transmittal) throw new Error("That Transmittal isn't there, or you don't have access to it.");
  await hydrateSignatures(transmittal);
  transmittal.checkByRoster = checkByRoster;
  transmittal.referenceOptions = referenceOptions;
  const extra = await packingListExtra(transmittal);
  return buildTransmittalDocument(buildTransmittalViewModel(transmittal, { printedAt: now.toISOString(), printedBy }), { ...extra, forms });
}

/** Prints one Transmittal into `printWindow`. Closes the window and rethrows on failure, so no blank tab is left. */
export async function printTransmittal(id, { printWindow, printedBy = null, now = new Date() } = {}) {
  try {
    await printIntoWindow(printWindow, await buildTransmittalHtml(id, { printedBy, now }));
  } catch (error) {
    try {
      printWindow?.close();
    } catch {
      // The window was already closed.
    }
    throw error;
  }
}
