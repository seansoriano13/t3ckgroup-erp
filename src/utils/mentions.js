/**
 * Mention parsing, kept out of the component so it can be tested directly and
 * so the component file only exports components (react-refresh).
 */

/** The `@token` being typed immediately before the caret, if there is one. */
export function activeMentionQuery(text, caret) {
  const upToCaret = (text || "").slice(0, caret);
  const at = upToCaret.lastIndexOf("@");
  if (at === -1) return null;

  // Must start a word: "name@company.com" is an email, not a mention.
  const before = at > 0 ? upToCaret[at - 1] : " ";
  if (!/\s/.test(before)) return null;

  const token = upToCaret.slice(at + 1);
  // A mention ends at a newline; a single space is allowed so "@Cjay Es" keeps
  // matching a full name.
  if (/[\n]/.test(token) || token.split(" ").length > 2) return null;

  return { at, token };
}

/**
 * The picked mentions whose `@Name` is still in the text. A name picked from
 * the list and then deleted before sending stays in the composer's list, and
 * must not be notified.
 */
export function mentionsInText(mentions, text) {
  const body = text || "";
  return (mentions || []).filter((m) => m?.id && m.name && body.includes(`@${m.name}`));
}

/** `metadata` with its mentions narrowed to those still in `text`; no `mentions` key when none are left. */
export function withMentionsInText(metadata, text) {
  if (!metadata?.mentions) return metadata;
  const { mentions, ...rest } = metadata;
  const kept = mentionsInText(mentions, text);
  if (kept.length > 0) return { ...rest, mentions: kept };
  return Object.keys(rest).length > 0 ? rest : null;
}
