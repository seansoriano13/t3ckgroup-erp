/**
 * The first `max` characters of a text, for a short preview such as a notice's
 * message. A plain slice can cut an emoji (or any character outside the basic
 * plane) in half, and the half that is left is not valid text: the server then
 * refuses the whole save ("Empty or invalid json"), so the notice was lost.
 * This drops a half character at the cut instead.
 */
export function clipText(text, max) {
  const s = String(text ?? "");
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}
