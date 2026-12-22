// Colours and contrast, as WCAG 2.2 defines them. Pure functions, no I/O.

// "#rgb", "#rrggbb" or "#rrggbbaa" (alpha must be opaque) as [r, g, b], else null.
export function parseHex(value) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(String(value ?? "").trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  if (h.length === 8) {
    if (h.slice(6).toLowerCase() !== "ff") return null;
    h = h.slice(0, 6);
  }
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}

// "rgb(1, 2, 3)" or "rgba(1, 2, 3, 0.5)" as computed styles give them: [r, g, b, a].
export function parseCssColour(value) {
  const s = String(value ?? "").trim();
  const hex = parseHex(s);
  if (hex) return [...hex, 1];
  const m = /^rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(s);
  if (!m) return null;
  const a = m[4] === undefined ? 1 : m[4].endsWith("%") ? Number(m[4].slice(0, -1)) / 100 : Number(m[4]);
  return [Number(m[1]), Number(m[2]), Number(m[3]), a];
}

const channel = (c) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};

export const luminance = ([r, g, b]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);

// The contrast ratio of two opaque colours, from 1 to 21.
export function contrastRatio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// A colour with alpha over an opaque background.
export function over([r, g, b, a = 1], [br, bg, bb]) {
  return [r * a + br * (1 - a), g * a + bg * (1 - a), b * a + bb * (1 - a)];
}

// What a text of this size needs: 4.5 for normal text, 3 for large text and parts of controls.
export const CONTRAST_NEEDED = { normal: 4.5, large: 3, ui: 3 };

// Large text in WCAG: at least 24 px, or 18.66 px when bold.
export const isLargeText = (px, weight = 400) => px >= 24 || (px >= 18.66 && Number(weight) >= 700);
