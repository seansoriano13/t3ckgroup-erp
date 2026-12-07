// Turns a raw user-agent string into "Chrome 158 on Windows".
// Order matters: Edge, Opera and Samsung also say "Chrome", and Chrome also says "Safari".
const BROWSERS = [
  ["Edge", /Edg(?:e|A|iOS)?\/(\d+)/],
  ["Opera", /OPR\/(\d+)/],
  ["Samsung Internet", /SamsungBrowser\/(\d+)/],
  ["Firefox", /(?:Firefox|FxiOS)\/(\d+)/],
  ["Chrome", /(?:Chrome|CriOS)\/(\d+)/],
  ["Safari", /Version\/(\d+)[\d.]*.*Safari\//],
];

const SYSTEMS = [
  ["Android", /Android/],
  ["iPhone", /iPhone/],
  ["iPad", /iPad/],
  ["Windows", /Windows/],
  ["ChromeOS", /CrOS/],
  ["Mac", /Mac OS X|Macintosh/],
  ["Linux", /Linux/],
];

export function describeBrowser(ua) {
  if (!ua) return "";
  const browser = BROWSERS.find(([, re]) => re.test(ua));
  const system = SYSTEMS.find(([, re]) => re.test(ua));
  if (!browser && !system) return ua;
  const name = browser ? `${browser[0]} ${ua.match(browser[1])[1]}` : "Unknown browser";
  return system ? `${name} on ${system[0]}` : name;
}
