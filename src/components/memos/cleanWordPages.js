/**
 * A Word file can carry links that run code and embedded web pages. Takes both out of the drawn pages, and
 * makes the links that stay open in a new tab.
 */
export function cleanWordPages(root) {
  root.querySelectorAll("iframe, object, embed, script, form").forEach((el) => el.remove());
  root.querySelectorAll("a[href]").forEach((a) => {
    const href = a.getAttribute("href").trim();
    if (!/^(https?:|mailto:|tel:)/i.test(href)) {
      a.removeAttribute("href");
      return;
    }
    a.setAttribute("target", "_blank");
    a.setAttribute("rel", "noopener noreferrer");
  });
  root.querySelectorAll("*").forEach((el) => {
    for (const { name } of [...el.attributes]) if (/^on/i.test(name)) el.removeAttribute(name);
  });
  return root;
}
