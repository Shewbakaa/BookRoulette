/** Pure geometry/colour helpers for the 3D carousel (unit-tested). */

/** Distance from ring centre to each card so neighbours don't overlap. */
export function ringRadius(n: number, cardW: number, gap = 18): number {
  if (n <= 1) return 0;
  if (n === 2) return Math.round(cardW * 0.7);
  return Math.round((cardW + gap) / 2 / Math.tan(Math.PI / n));
}

/** Fewest cards that still read as a full ring; smaller libraries are repeated to fill it. */
export const RING_MIN = 8;

/**
 * Repeat a small ring's books until there are at least `min` cards. With 2–3 cards the
 * neighbours sit behind the front cover, so only one book would ever be visible.
 */
export function tileRing<T>(items: T[], min = RING_MIN): T[] {
  if (items.length < 2 || items.length >= min) return items;
  const reps = Math.ceil(min / items.length);
  return Array.from({ length: reps }, () => items).flat();
}

const mod = (a: number, m: number): number => ((a % m) + m) % m;

/**
 * Index of the card facing the viewer for a ring rotated by `angleDeg`.
 * Card i sits at rotateY(i*360/n); the ring faces card i when angle ≡ -i*360/n.
 */
export function frontIndex(angleDeg: number, n: number): number {
  if (n <= 0) return -1;
  return mod(Math.round(-angleDeg / (360 / n)), n);
}

/** 0 (fully lit, facing front) … 1 (facing away) for card i at ring angle. */
export function facing(angleDeg: number, i: number, n: number): number {
  if (n <= 0) return 0;
  const rel = ((angleDeg + (i * 360) / n) * Math.PI) / 180;
  return (1 - Math.cos(rel)) / 2;
}

/** How much bigger the front cover is drawn than its neighbours. */
export const FRONT_BOOST = 0.12;

/**
 * How far card `i` is from the front at ring angle `deg`, in slot widths
 * (0 = facing the viewer, 1 = the next card along, up to n/2 at the back).
 */
export function slotDistance(deg: number, i: number, n: number): number {
  if (n <= 0) return 0;
  const a = mod(deg + (i * 360) / n, 360);
  return Math.min(a, 360 - a) / (360 / n);
}

/** 1 at the front, falling to 0 one slot away, so only the front cover is boosted. */
const frontness = (slots: number): number => Math.max(0, 1 - slots);

/** Scale from `slotDistance`: the front cover is 1 + FRONT_BOOST, neighbours natural size. */
export function frontScale(slots: number): number {
  const k = frontness(slots);
  return 1 + FRONT_BOOST * k * k;
}

/** How far (as a share of card width) the front cover is pulled toward the viewer. */
export const FRONT_LIFT = 0.3;

/**
 * Extra translateZ from `slotDistance`, so the front cover sits in front of its neighbours
 * and overlaps them without the covers passing through each other.
 */
export function frontLift(slots: number, cardW: number): number {
  const k = frontness(slots);
  return FRONT_LIFT * cardW * k * k;
}

/**
 * Scale and lift together, rounded finely (1/1000 scale, 0.1px lift) so the front cover
 * grows and comes forward smoothly instead of in visible steps.
 */
export function frontPose(slots: number, cardW: number): { scale: number; lift: number } {
  return {
    scale: Math.round(frontScale(slots) * 1000) / 1000,
    lift: Math.round(frontLift(slots, cardW) * 10) / 10,
  };
}

/** Rotation angle (deg) encoded in a CSS rotateY matrix (m11 = cos, m13 = -sin). */
export function angleFromMatrix(m11: number, m13: number): number {
  return (Math.atan2(-m13, m11) * 180) / Math.PI;
}

/** Dark or light text for legibility on a #rrggbb background. */
export function readableText(hex: string): '#21170a' | '#efe4cf' {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return '#efe4cf';
  const v = parseInt(m[1], 16);
  const lin = (c: number): number => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const L = 0.2126 * lin((v >> 16) & 255) + 0.7152 * lin((v >> 8) & 255) + 0.0722 * lin(v & 255);
  // Whichever ink contrasts more (dark ink L≈0.009, light ink L≈0.77): never a mid-tone mismatch.
  const onDark = (0.77 + 0.05) / (L + 0.05);
  const onLight = (L + 0.05) / (0.0094 + 0.05);
  return onLight > onDark ? '#21170a' : '#efe4cf';
}

const OLD_PALETTE = ['#e6194b', '#f58231', '#ffe119', '#3cb44b', '#42d4f4', '#4363d8', '#911eb4', '#f032e6'];
/** Book-cloth colours, deep enough that light title text passes WCAG AAA (7:1). Keep in step with store.ts. */
export const CLOTH_PALETTE = ['#733a21', '#2f4a3a', '#1e2a44', '#6b2430', '#5b4618', '#3f4a52', '#4f3550', '#4c4b29'];
/** The first, lighter cloth shades (stored on books added before the AAA pass). */
const EARLY_CLOTH = ['#a4532f', '#2f4a3a', '#1e2a44', '#6b2430', '#a07a2a', '#3f4a52', '#4f3550', '#5b5a32'];

/**
 * Display colour for a stored book colour: the old neon palette and the earlier lighter cloth
 * shades map to the current cloth palette; anything else passes through.
 */
export function clothColor(hex: string): string {
  const h = hex.trim().toLowerCase();
  const i = Math.max(OLD_PALETTE.indexOf(h), EARLY_CLOTH.indexOf(h));
  return i >= 0 ? CLOTH_PALETTE[i] : hex;
}
