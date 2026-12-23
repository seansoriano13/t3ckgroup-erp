/**
 * Printing a TSR (issue #259): the I/O around the pure pieces.
 *
 *   buildTsrViewModel             what the sheet says (tsrViewModel.js)
 *   hydratePicturesForPrint       "Print with photographs": each picture as a data URI (ADR 0014)
 *   buildTsrDocument              the A4 sheet (tsrDocument.js)
 *   printIntoWindow               the browser's own print dialog
 *
 * The caller opens the window in the click (`openTsrPrintWindow`). Videos
 * never print, so only pictures are hydrated.
 */

import { transmittalService } from '../../services/transmittalService';
import { signatureService } from '../../services/signatureService';
import { buildTsrDocument } from './tsrDocument';
import { buildTsrViewModel } from './tsrViewModel';
import { loadPrintedForms, readPrintedForms } from './printedForms';
import { blobToDataUrl, openPrintWindow, printIntoWindow } from './htmlPrinter';

/** Opens the window the TSR will print into. Call it synchronously in the click. Null when a popup blocker refused. */
export function openTsrPrintWindow() {
  return openPrintWindow('TSR');
}

/** A picture's bytes as a data URI, so the printed page holds it without a link. */
async function dataUriOf(storagePath) {
  const url = await transmittalService.evidenceUrl(storagePath);
  const response = await fetch(url);
  if (!response.ok) throw new Error('A photograph could not be loaded for printing.');
  return blobToDataUrl(await response.blob());
}

/** Every picture on the TSR as `{ src, fileName }`. Videos are left out. */
export async function hydratePicturesForPrint(evidence = []) {
  const pictures = evidence.filter((e) => e.kind === 'picture');
  return Promise.all(pictures.map(async (e) => ({ src: await dataUriOf(e.storagePath), fileName: e.fileName })));
}

/**
 * Puts each signer's stored signature on the TSR as `signatureBase64` (#1598),
 * each file fetched once. A signer with no file, or one whose file won't load,
 * prints the name with the usual note.
 */
export async function hydrateSignatures(tsr) {
  const signers = [tsr.checkedBy, tsr.notedBy].filter((signer) => signer?.signaturePath);
  const images = new Map();
  await Promise.all(
    [...new Set(signers.map((signer) => signer.signaturePath))].map(async (path) => {
      try {
        const blob = await signatureService.downloadSignature(path);
        if (blob) images.set(path, await blobToDataUrl(blob));
      } catch (error) {
        console.warn('Failed to load signature for the printed TSR', error);
      }
    }),
  );
  for (const signer of signers) {
    const image = images.get(signer.signaturePath);
    if (image) signer.signatureBase64 = image;
  }
}

/**
 * One TSR as an HTML document. `withPhotographs` embeds the pictures (the filing copy). `strict`: a Forms list
 * that can't be read fails the print (the yearly record, #1848).
 */
export async function buildTsrHtml(tsr, { withPhotographs = false, printedBy = null, now = new Date(), strict = false } = {}) {
  const [forms] = await Promise.all([strict ? readPrintedForms() : loadPrintedForms(), hydrateSignatures(tsr)]);
  const vm = buildTsrViewModel(tsr, { printedAt: now.toISOString(), printedBy });
  const photos = withPhotographs ? await hydratePicturesForPrint(tsr.evidence ?? []) : [];
  return buildTsrDocument(vm, { withPhotographs, photos, forms });
}

/**
 * Prints one TSR into `printWindow`. `withPhotographs` embeds the pictures
 * (the filing copy). Closes the window and rethrows on failure.
 */
export async function printTsr(tsr, { printWindow, withPhotographs = false, printedBy = null, now = new Date() } = {}) {
  try {
    await printIntoWindow(printWindow, await buildTsrHtml(tsr, { withPhotographs, printedBy, now }));
  } catch (error) {
    try {
      printWindow?.close();
    } catch {
      // The window was already closed.
    }
    throw error;
  }
}
