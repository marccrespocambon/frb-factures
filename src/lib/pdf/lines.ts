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
      .flatMap((r): Item[] => {
        const s = r.str.trim();
        const x = r.transform[4];
        const y = r.transform[5];
        // «42,07 21,0» en un solo trozo: se separa en dos números (posición repartida por caracteres).
        if (/^[\d.,%€-]+(\s+[\d.,%€-]+)+$/.test(s) && s.split(/\s+/).every((t) => /\d/.test(t))) {
          const w = r.width / r.str.length;
          let pos = r.str.indexOf(s);
          return s.split(/\s+/).map((t) => {
            const at = r.str.indexOf(t, pos);
            pos = at + t.length;
            return { s: t, x: x + at * w, x2: x + (at + t.length) * w, y };
          });
        }
        return [{ s, x, x2: x + r.width, y }];
      });
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    const lines: Line[] = [];
    for (const it of items) {
      const l = lines.find((l) => Math.abs(l.y - it.y) <= 2.5);
      if (l) l.items.push(it);
      else lines.push({ page: i + 1, y: it.y, items: [it], text: "" });
    }
    for (const l of lines) {
      l.items.sort((a, b) => a.x - b.x);
      // Algunos PDFs parten las palabras en trozos pegados («Descripci» «ó» «n»): se vuelven a unir.
      l.items = l.items.reduce<Item[]>((acc, it) => {
        const prev = acc[acc.length - 1];
        if (prev && it.x - prev.x2 < 0.8 && it.x - prev.x2 > -1 && Math.abs(prev.y - it.y) < 1.5) {
          prev.s += it.s;
          prev.x2 = it.x2;
        } else acc.push({ ...it });
        return acc;
      }, []);
      l.text = l.items.map((i) => i.s).join(" ");
    }
    out.push(...lines);
  });
  return out;
}

/** "1.234,56" -> 1234.56 · "43,61-" -> 43.61 · "21,00 %" -> 21 · "10" -> 10 */
export function num(s: string | undefined | null): number | null {
  if (s == null) return null;
  let t = s.replace(/[%€\s-]/g, "");
  // «14.79» o «1.0» (punto decimal, sin coma): el punto es decimal. «1.234» o «2.026.154» son miles.
  if (!t.includes(",") && /^\d+\.\d{1,2}$/.test(t)) return Number(t);
  t = t.replace(/\./g, "").replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  return Number(t);
}

export const isNum = (s: string) => num(s) != null;

/** "12.11.2026" / "26/11/2026" / "31/10/26" -> "2026-11-26" */
const MESES: Record<string, string> = { ENE: "01", FEB: "02", MAR: "03", ABR: "04", MAY: "05", JUN: "06", JUL: "07", AGO: "08", SEP: "09", SET: "09", OCT: "10", NOV: "11", DIC: "12", JAN: "01", APR: "04", AUG: "08", DEC: "12" };
export function date(s: string | undefined | null): string | null {
  if (!s) return null;
  const iso = s.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const m = s.match(/(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})\b/);
  if (m) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  // «18.Ago.2026», «18 de agosto de 2026»
  const t = s.toUpperCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const w = t.match(/(\d{1,2})[.\s-]*(?:DE\s+)?([A-Z]{3})[A-Z]*\.?[.\s-]*(?:DE\s+)?(\d{4}|\d{2}\b)/);
  if (w && MESES[w[2]]) return `${w[3].length === 2 ? `20${w[3]}` : w[3]}-${MESES[w[2]]}-${w[1].padStart(2, "0")}`;
  return null;
}

/** Primer valor que aparece en las líneas de debajo de una cabecera, en la misma columna. */
export function valueBelow(lines: Line[], header: RegExp, opts: { maxLines?: number; all?: boolean; last?: boolean } = {}): number[] {
  const has = (l: Line) => l.items.some((i) => header.test(i.s));
  // `last`: la última vez que aparece la cabecera (en facturas de varias páginas, los totales van al final).
  const hIdx = opts.last ? lines.findLastIndex(has) : lines.findIndex(has);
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
