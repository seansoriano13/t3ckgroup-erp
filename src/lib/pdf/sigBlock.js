/**
 * The signature plate every printed form shares (ADR 0014): the HR forms' half
 * sheets and the A4 IPAS both draw their sign-offs through `sigBlock`, so a
 * stored signature, a name-only signer and a box still waiting read the same
 * on paper wherever they print.
 *
 * Kept free of I/O (no supabase, no QR) so view-model and composer tests can
 * import it without pulling the network layer in.
 */

/**
 * One signature-plate block: a real function (not a template-string script) so it's shared by the live preview and the final print/export output.
 *
 * `s` is `{ role, who, title, state, signatureBase64?, stamp? }`:
 *   state 'wet' | 'awaiting'  the box is still waiting: "Signature required"
 *   otherwise, with signatureBase64   the stored signature image (a base64 data address only)
 *   otherwise                          the name only
 *
 * Nothing here is escaped. Every caller escapes its strings first
 * (`escapeHtml`): `formHTML` does it for the HR forms, and each document
 * builder does it for its own.
 */
/**
 * A stored signature as a base64 data address and nothing else (#1668). It goes inside src="…", so anything with a
 * quote, a space or another kind of address would break out of the attribute: such a value prints the name instead.
 */
const SIGNATURE_DATA = /^data:[a-z]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/]+=*$/i;
export const isSignatureData = (value) => typeof value === 'string' && SIGNATURE_DATA.test(value);

export function sigBlock(s) {
  const awaiting = s.state === 'wet' || s.state === 'awaiting';
  let plateContent = '';
  if (!awaiting) {
    plateContent = isSignatureData(s.signatureBase64)
      ? '<img src="' + s.signatureBase64 + '" />'
      : '<div class="printed-name">' + s.who + '</div>';
  }
  return '<div class="sig' + (awaiting ? ' awaiting' : '') + '">'
    + '<div class="k">' + s.role + '</div>'
    + '<div class="plate">' + plateContent + '</div>'
    + '<div class="who">' + s.who + '</div>'
    + '<div class="role">' + s.title + '</div>'
    + (awaiting ? '<div class="pending">Signature required</div>'
      : '<div class="stamp">' + (s.stamp || 'signed on paper') + '</div>')
    + '</div>';
}

/** Escapes text for HTML element content and double-quoted attributes. `sigBlock` concatenates strings without escaping, so anything typed or read from Odoo goes through this first. */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
