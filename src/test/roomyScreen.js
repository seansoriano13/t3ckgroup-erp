/**
 * Pretend the window is a wide, tall desktop (1440px and up, over 700px tall),
 * so what the Calendar puts beside the month is drawn there, not behind a button.
 * Every other query keeps its jsdom default of not matching.
 */
export function stubRoomyScreen() {
  window.matchMedia = (query) => ({
    matches: query.includes("min-width: 1440px"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  });
}
