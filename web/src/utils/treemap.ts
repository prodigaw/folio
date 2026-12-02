export interface TreemapInput<T = unknown> {
  id: string;
  value: number;
  data: T;
}

export interface TreemapRect<T = unknown> {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  value: number;
  data: T;
}

export interface TreemapOptions {
  preserveOrder?: boolean;
}

/**
 * Bruls-Huizing-van Wijk Squarified Treemap layout algorithm.
 */
export function layoutTreemap<T>(
  items: Array<TreemapInput<T>>,
  width: number,
  height: number,
  options?: TreemapOptions
): Array<TreemapRect<T>> {
  const filtered = items.filter((it) => Number.isFinite(it.value) && it.value > 0);
  const valid = options?.preserveOrder ? filtered : filtered.sort((a, b) => b.value - a.value);
  if (!valid.length || width <= 0 || height <= 0) return [];

  const total = valid.reduce((acc, it) => acc + it.value, 0);
  const scale = (width * height) / total;
  const scaled = valid.map((it) => ({ ...it, area: it.value * scale }));

  const out: Array<TreemapRect<T>> = [];
  let x = 0;
  let y = 0;
  let w = width;
  let h = height;

  const worst = (row: Array<{ area: number }>, side: number): number => {
    if (!row.length || side <= 0) return Infinity;
    const sum = row.reduce((a, r) => a + r.area, 0);
    const maxA = Math.max(...row.map((r) => r.area));
    const minA = Math.min(...row.map((r) => r.area));
    if (minA <= 0) return Infinity;
    const s2 = side * side;
    return Math.max((s2 * maxA) / (sum * sum), (sum * sum) / (s2 * minA));
  };

  let idx = 0;
  while (idx < scaled.length) {
    const horizontal = w >= h;
    const side = horizontal ? h : w;
    const row: typeof scaled = [scaled[idx++]];

    while (idx < scaled.length) {
      const next = [...row, scaled[idx]];
      if (worst(next, side) <= worst(row, side)) {
        row.push(scaled[idx++]);
      } else {
        break;
      }
    }

    const rowArea = row.reduce((a, r) => a + r.area, 0);
    const strip = side > 0 ? rowArea / side : 0;

    let offset = 0;
    for (const item of row) {
      const len = strip > 0 ? item.area / strip : 0;
      if (horizontal) {
        out.push({ id: item.id, x, y: y + offset, w: strip, h: len, value: item.value, data: item.data });
      } else {
        out.push({ id: item.id, x: x + offset, y, w: len, h: strip, value: item.value, data: item.data });
      }
      offset += len;
    }

    if (horizontal) {
      x += strip;
      w = Math.max(0, w - strip);
    } else {
      y += strip;
      h = Math.max(0, h - strip);
    }
  }
  return out;
}
