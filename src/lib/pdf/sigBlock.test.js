import { describe, it, expect } from 'vitest';
import { isSignatureData, sigBlock } from './sigBlock.js';

const signed = (signatureBase64) => sigBlock({ role: 'Approved by', who: 'Ana', title: 'Head', state: 'signed', signatureBase64 });

describe('sigBlock signature image (#1668)', () => {
  it('prints a stored signature that is a base64 data address', () => {
    expect(signed('data:image/png;base64,iVBORw0KGgo=')).toContain('<img src="data:image/png;base64,iVBORw0KGgo=" />');
  });

  it('prints the name instead of anything else', () => {
    for (const value of [
      'data:image/png;base64,AA" onerror="alert(1)',
      'https://example.com/sig.png',
      'javascript:alert(1)',
      'data:image/svg+xml,<svg onload=alert(1)>',
      'data:image/png;base64,AA BB',
    ]) {
      const html = signed(value);
      expect(html).not.toContain('<img');
      expect(html).toContain('<div class="printed-name">Ana</div>');
    }
  });

  it('tells a signature data address from anything else', () => {
    expect(isSignatureData('data:image/jpeg;base64,AA==')).toBe(true);
    expect(isSignatureData('data:application/octet-stream;base64,AA==')).toBe(true);
    expect(isSignatureData(null)).toBe(false);
    expect(isSignatureData('data:image/png;base64,')).toBe(false);
  });
});
