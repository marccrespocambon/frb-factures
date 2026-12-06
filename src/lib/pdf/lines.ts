// Agrupa los trozos de texto de un PDF en líneas visuales (misma altura), ordenadas
// de arriba abajo y de izquierda a derecha. Los lectores de cada proveedor trabajan sobre esto.

export type Item = { s: string; x: number; x2: number; y: number };
export type Line = { page: number; y: number; items: Item[]; text: string };

export type RawItem = { str: string; transform: number[]; width: number };

export function groupLines(pages: RawItem[][]): Line[] {
  const out: Line[] = [];
  pages.forEach((raw, i) => {
    const items: Item[] = raw
      .filter((r) => r.str.trim())
      .map((r) => ({ s: r.str.trim(), x: r.transform[4], x2: r.transform[4] + r.width, y: r.transform[5] }));
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    const lines: Line[] = [];
    for (const it of items) {
      const l = lines.find((l) => Math.abs(l.y - it.y) <= 2.5);
      if (l) l.items.push(it);
      else lines.push({ page: i + 1, y: it.y, items: [it], text: "" });
    }
    for (const l of lines) {
      l.items.sort((a, b) => a.x - b.x);
      l.text = l.items.map((i) => i.s).join(" ");
    }
    out.push(...lines);
  });
  return out;
}

/** "1.234,56" -> 1234.56 · "43,61-" -> 43.61 · "21,00 %" -> 21 · "10" -> 10 */
export function num(s: string | undefined | null): number | null {
  if (s == null) return null;
  const t = s.replace(/[%€\s-]/g, "").replace(/\./g, "").replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  return Number(t);
}

export const isNum = (s: string) => num(s) != null;

/** "12.11.2026" / "26/11/2026" / "31/10/26" -> "2026-11-26" */
export function date(s: string | undefined | null): string | null {
  const m = s?.match(/(\d{2})[./](\d{2})[./](\d{4}|\d{2})\b/);
  if (!m) return null;
  return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[2]}-${m[1]}`;
}

/** Primer valor que aparece en las líneas de debajo de una cabecera, en la misma columna. */
export function valueBelow(lines: Line[], header: RegExp, opts: { maxLines?: number; all?: boolean } = {}): number[] {
  const hIdx = lines.findIndex((l) => l.items.some((i) => header.test(i.s)));
  if (hIdx < 0) return [];
  const h = lines[hIdx].items.find((i) => header.test(i.s))!;
  const vals: number[] = [];
  for (const l of lines.slice(hIdx + 1, hIdx + 1 + (opts.maxLines ?? 6))) {
    if (l.page !== lines[hIdx].page) break;
    const it = l.items.find((i) => isNum(i.s) && i.x2 > h.x - 15 && i.x < h.x2 + 15);
    if (it) {
      vals.push(num(it.s)!);
      if (!opts.all) break;
    }
  }
  return vals;
}

/** Texto del elemento que va justo después de una etiqueta en la misma línea, o justo debajo. */
export function after(lines: Line[], label: RegExp, opts: { below?: boolean } = {}): string | null {
  for (let k = 0; k < lines.length; k++) {
    const l = lines[k];
    const i = l.items.findIndex((it) => label.test(it.s));
    if (i < 0) continue;
    if (!opts.below) {
      const inline = l.items[i].s.replace(label, "").trim();
      if (/\d/.test(inline)) return inline;
      if (l.items[i + 1]) return l.items[i + 1].s;
    }
    const lab = l.items[i];
    for (const next of lines.slice(k + 1, k + 4)) {
      const below = next.items.find((it) => it.x2 > lab.x - 10 && it.x < lab.x2 + 10);
      if (below) return below.s;
    }
  }
  return null;
}
