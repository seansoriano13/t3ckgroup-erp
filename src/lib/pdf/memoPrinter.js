/**
 * Printing a Memo: the I/O around the pure pieces.
 *
 *   memoService            the Memo as it is now, and who was asked to sign it
 *   loadMemoPages          its file and pictures as pages (memoFilePages.js)
 *   buildMemoViewModel     what the paper says (memoViewModel.js)
 *   buildMemoDocument      the sheets (memoDocument.js)
 *   printIntoWindow        the browser's own print dialog, which also saves a PDF
 *
 * The caller opens the window in the click (`openMemoPrintWindow`): a popup blocker only allows a window opened
 * while the click is fresh.
 */

import { memoService } from '../../services/memoService';
import { signatureService } from '../../services/signatureService';
import { blobToDataUrl, openPrintWindow, printIntoWindow } from './htmlPrinter';
import { buildMemoDocument } from './memoDocument';
import { loadMemoPages } from './memoFilePages';
import { buildMemoViewModel } from './memoViewModel';
import { loadPrintedForms } from './printedForms';

/** Opens the window the Memo will print into. Call it synchronously in the click. Null when a popup blocker refused. */
export function openMemoPrintWindow() {
  return openPrintWindow('Memo');
}

/** How many signatures are fetched at a time: a Memo for everyone can carry a hundred. */
const SIGNATURES_AT_ONCE = 8;

/** Puts each stored signature on its row. One that cannot be fetched prints without it, and says so. */
async function hydrateSignatures(people) {
  const waiting = people.filter((p) => p.signaturePath);
  const next = async () => {
    for (let p = waiting.shift(); p; p = waiting.shift()) {
      try {
        const blob = await signatureService.downloadSignature(p.signaturePath);
        if (blob) p.signatureBase64 = await blobToDataUrl(blob);
      } catch (error) {
        console.warn('Failed to load signature for the printed Memo', error);
      }
    }
  };
  await Promise.all(Array.from({ length: SIGNATURES_AT_ONCE }, next));
}

/** Prints one Memo into `printWindow`. Closes the window and rethrows on failure, so no blank tab is left. */
export async function printMemo(id, { printWindow, printedBy = null, now = new Date() } = {}) {
  try {
    // Read again, so the pages and the signatures are of the same Version even if the window was open for a while.
    const [memos, rows, forms] = await Promise.all([memoService.list(), memoService.signingList(id), loadPrintedForms()]);
    const memo = memos.find((m) => m.id === id);
    if (!memo?.version) throw new Error("That Memo isn't there, or you don't have access to it.");
    const vm = buildMemoViewModel(memo, rows, { printedAt: now.toISOString(), printedBy });
    const [pages] = await Promise.all([
      loadMemoPages(memo.version, { download: (path) => memoService.documentBlob(path), toDataUrl: blobToDataUrl }),
      hydrateSignatures(vm.signed),
    ]);
    await printIntoWindow(printWindow, buildMemoDocument(vm, pages, { forms }));
  } catch (error) {
    try {
      printWindow?.close();
    } catch {
      // The window was already closed.
    }
    throw error;
  }
}
