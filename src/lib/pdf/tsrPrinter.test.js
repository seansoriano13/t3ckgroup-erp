import { beforeEach, describe, expect, it, vi } from 'vitest';

const { downloadSignature } = vi.hoisted(() => ({ downloadSignature: vi.fn() }));
vi.mock('../../services/signatureService', () => ({ signatureService: { downloadSignature } }));
vi.mock('../../services/transmittalService', () => ({ transmittalService: {} }));
vi.mock('./htmlPrinter', () => ({
  blobToDataUrl: vi.fn(async () => 'data:image/png;base64,SIG'),
  openPrintWindow: vi.fn(),
  printIntoWindow: vi.fn(),
}));

import { hydrateSignatures } from './tsrPrinter';

describe('TSR signatures', () => {
  beforeEach(() => {
    downloadSignature.mockReset();
  });

  it('asks for each signer file once and puts the image on the signer', async () => {
    downloadSignature.mockResolvedValue(new Blob(['x']));
    const tsr = {
      checkedBy: { name: 'Ana', signaturePath: 'a/1.png' },
      notedBy: { name: 'Pat', signaturePath: 'a/1.png' },
    };
    await hydrateSignatures(tsr);
    expect(downloadSignature).toHaveBeenCalledTimes(1);
    expect(downloadSignature).toHaveBeenCalledWith('a/1.png');
    expect(tsr.checkedBy.signatureBase64).toBe('data:image/png;base64,SIG');
    expect(tsr.notedBy.signatureBase64).toBe('data:image/png;base64,SIG');
  });

  it('prints the name only when the file will not load, and never throws', async () => {
    downloadSignature.mockImplementation(async () => {
      throw new Error('refused');
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const tsr = { checkedBy: { name: 'Ana', signaturePath: 'a/1.png' }, notedBy: null };
    await expect(hydrateSignatures(tsr)).resolves.toBeUndefined();
    expect(tsr.checkedBy.signatureBase64).toBeUndefined();
  });

  it('asks for nothing when no signer has a file', async () => {
    await hydrateSignatures({ checkedBy: { name: 'Ana', signaturePath: null }, notedBy: null });
    expect(downloadSignature).not.toHaveBeenCalled();
  });
});
