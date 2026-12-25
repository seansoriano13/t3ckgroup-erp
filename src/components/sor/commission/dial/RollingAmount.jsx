import { formatPHP } from "../../../../constants/sor";

const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

/** An amount whose digits roll to their new value, like the counter of a meter. */
export default function RollingAmount({ value, ...props }) {
  const text = formatPHP(value);
  const [whole, cents] = text.replace("₱", "").split(".");
  return (
    <span {...props}>
      <span className="sr-only">{text}</span>
      <span aria-hidden className="dial-roll">
        <span className="dial-roll-small mr-[.08em]">₱</span>
        {[...whole].map((ch, i) => {
          // Counted from the right, so a digit keeps its reel when the amount grows.
          const place = whole.length - i;
          return /\d/.test(ch) ? (
            <span key={place} className="dial-reel">
              <span style={{ transform: `translateY(${-Number(ch) * 10}%)` }}>
                {DIGITS.map((n) => <span key={n}>{n}</span>)}
              </span>
            </span>
          ) : (
            <span key={place}>{ch}</span>
          );
        })}
        <span className="dial-roll-small">.{cents}</span>
      </span>
    </span>
  );
}
