// The likely cause when two amounts that should agree don't (#2008), in one everyday line. A hint only: it never changes
// a number and never replaces the warning it sits under. It says nothing unless exactly one kind of mistake fits.
// Pure: no network, no React. Worked in whole centavos, and it never throws.

import { forexRate } from "./landedCost";

const VAT_RATE = 0.12;
/** How far a converted figure may be from the known rate's: the rate on the day is rarely the known one. */
const RATE_TOLERANCE = 0.01;

/** An amount in whole centavos, or null when it is missing, not a number, zero or below. */
function centavos(amount) {
  if (typeof amount !== "number" || !Number.isFinite(amount)) return null;
  const cents = Math.round(amount * 100);
  return cents > 0 && cents <= 1e14 ? cents : null;
}

const code = (currency) => String(currency ?? "").trim().toUpperCase();

const figure = (cents) =>
  (cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 });

function digitsSwapped(a, b) {
  const x = String(a);
  const y = String(b);
  if (x.length !== y.length) return false;
  const off = [...x].flatMap((digit, i) => (digit === y[i] ? [] : [i]));
  return off.length === 2 && off[1] === off[0] + 1 && x[off[0]] === y[off[1]] && x[off[1]] === y[off[0]];
}

/** Whether dropping one 0, anywhere in `longer`, gives `shorter`. */
function oneZeroMore(longer, shorter) {
  const x = String(longer);
  const y = String(shorter);
  return x.length === y.length + 1 && [...x].some((digit, i) => digit === "0" && x.slice(0, i) + x.slice(i + 1) === y);
}

/** 100 times or more, either way. Exactly 10 times counts as a zero, not as the decimal point. */
function pointMoved(a, b) {
  const big = Math.max(a, b);
  let small = Math.min(a, b) * 100;
  while (small < big) small *= 10;
  return small === big;
}

/**
 * `typed` is the figure that may be wrong, `expected` the one it should agree with. `rate` is the pesos for one unit of
 * the foreign currency, when known.
 *
 * @returns {{ kind: "swap"|"zero"|"decimal"|"vat"|"currency", text: string } | null}
 */
export function likelyTypo({ typed, expected, currency, expectedCurrency, rate, vatRate = VAT_RATE } = {}) {
  const a = centavos(typed);
  const b = centavos(expected);
  if (a === null || b === null) return null;

  // Two different currencies can't be compared digit by digit: only the same figure under another code says something.
  const from = code(currency);
  const to = code(expectedCurrency);
  if (from && to && from !== to) {
    return a === b ? { kind: "currency", text: `The currency may be wrong: ${figure(a)} ${from} and ${figure(b)} ${to} are the same figure.` } : null;
  }
  if (a === b) return null;

  const found = [];
  if (digitsSwapped(a, b)) found.push({ kind: "swap", text: `Two digits may be swapped: ${figure(a)} and ${figure(b)}.` });
  if (oneZeroMore(a, b)) found.push({ kind: "zero", text: `There may be an extra zero: ${figure(a)} and ${figure(b)}.` });
  if (oneZeroMore(b, a)) found.push({ kind: "zero", text: `A zero may be missing: ${figure(a)} and ${figure(b)}.` });
  if (pointMoved(a, b)) found.push({ kind: "decimal", text: `The decimal point may have moved: ${figure(a)} and ${figure(b)}.` });

  if (Number.isFinite(vatRate) && vatRate > 0) {
    // A figure typed in whole pesos may have been rounded to them.
    const slack = a % 100 === 0 ? 50 : 1;
    const percent = Math.round(vatRate * 10000) / 100;
    if (Math.abs(a - Math.round(b * (1 + vatRate))) <= slack) {
      found.push({ kind: "vat", text: `VAT may be added: ${figure(a)} is ${figure(b)} plus ${percent}%.` });
    } else if (Math.abs(a - Math.round(b / (1 + vatRate))) <= slack) {
      found.push({ kind: "vat", text: `VAT may be left out: ${figure(a)} plus ${percent}% is ${figure(b)}.` });
    }
  }

  // A rate of about 1 would make any near miss look like another currency.
  if (Number.isFinite(rate) && rate > 0 && Math.abs(rate - 1) > 2 * RATE_TOLERANCE) {
    const converted = [b * rate, b / rate].some((value) => Math.abs(a - value) <= value * RATE_TOLERANCE);
    const unit = to ? ` ${to}` : "";
    if (converted) found.push({ kind: "currency", text: `This may be in another currency: ${figure(a)} is about ${figure(b)}${unit} converted.` });
  }

  return found.length === 1 ? found[0] : null;
}

/**
 * The hint for payments that add up past the order: the one payment that looks mistyped against what the others leave
 * to pay. Null unless exactly one of them does.
 */
export function likelyPaymentTypo({ amounts = [], order, currency, rate } = {}) {
  const whole = centavos(order);
  if (whole === null || !Array.isArray(amounts)) return null;
  const paid = amounts.map((amount) => centavos(amount) ?? 0);
  const total = paid.reduce((sum, cents) => sum + cents, 0);
  const hints = paid.flatMap((cents) => {
    const left = whole - (total - cents);
    const hint = likelyTypo({ typed: cents / 100, expected: left / 100, currency, expectedCurrency: currency, rate });
    return hint ? [hint] : [];
  });
  return hints.length === 1 ? hints[0] : null;
}

/** The rate an IPAS already knows: what its payments were paid at, else the reference rate of its Landed Cost. */
export const knownRate = (ipas) => forexRate(ipas?.payments ?? [], ipas?.currency)?.rate ?? ipas?.landedCost?.rate?.rate ?? null;
