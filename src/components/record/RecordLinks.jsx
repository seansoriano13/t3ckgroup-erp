import { Link } from "react-router";

/**
 * A comma-separated list of links to other records (#1645, #1646): a pill's value in `PropertyPills` and a
 * line in Your move. Links are text colour with an underline on hover, like the Button `link` variant (DESIGN.md).
 * Each is a real anchor, so a click opens it in this tab and Ctrl+click or middle-click in a new one. A link with
 * no `to` (the reader cannot open it) shows as plain text.
 *
 * `links`: `[{ key?, text, to?, state? }]`.
 */
export default function RecordLinks({ links, className }) {
  return links.map((link, index) => (
    <span key={link.key ?? link.text} className={className}>
      {link.to ? (
        <Link
          to={link.to}
          state={link.state}
          className="rounded-sm text-foreground underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {link.text}
        </Link>
      ) : (
        link.text
      )}
      {index < links.length - 1 && ", "}
    </span>
  ));
}
