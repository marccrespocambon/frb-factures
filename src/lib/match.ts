export type CatalogRow = {
  row: number;
  cn: string | null;
  desc: string;
  pvl: number | null;
  dto1: number | null;
  iva: number | null;
  re: number | null;
  preuAbans: number | null;
  preuAra: number | null;
  lab: string | null;
  date: Date | null;
};

export type Match = { item: CatalogRow; score: number; by: "cn" | "desc" } | null;

/** "209910.4" / "2099104" / "209910" -> "209910" (el Excel guarda el CN sin dígito de control). */
export function normCN(raw: string | number | null | undefined): string | null {
  if (raw == null) return null;
  const s = String(raw).trim();
  const m = s.match(/^(\d{6})[.\-]?\d?$/);
  if (m) return m[1];
  const digits = s.replace(/\D/g, "");
  return digits.length ? String(Number(digits)) : null;
}

const STOP = new Set(["de", "la", "el", "con", "y", "en", "para", "al", "sin", "u", "uds", "ud", "es"]);
const SYN: Record<string, string> = { cb: "clearblue", oralb: "oral", comps: "comp", comprimidos: "comp", cts: "gummies" };

export function tokens(s: string): string[] {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/(\d+)\s*(cts?|uds?|unidades|unid)\b/g, "$1")
    .replace(/(\d+)\s*(ml|g|gr|mg|m|caps|comp)\b/g, "$1$2")
    .replace(/(\d+)gr\b/g, "$1g")
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((t) => t && !STOP.has(t))
    .map((t) => SYN[t] ?? t);
}

const isNum = (t: string) => /\d/.test(t);
const weight = (t: string) => (isNum(t) ? 1.5 : 1); // las cifras (tamaño, unidades) pesan más

function covered(t: string, other: string[], set: Set<string>) {
  if (set.has(t)) return 1;
  if (!isNum(t) && t.length >= 4 && other.some((x) => x.length >= 4 && !isNum(x) && (x.startsWith(t) || t.startsWith(x)))) return 0.7;
  return 0;
}

/** Parecido simétrico: cuánto de A está en B y cuánto de B está en A, con penalizaciones. */
export function similarity(a: string[], b: string[]) {
  if (!a.length || !b.length) return 0;
  const sa = new Set(a);
  const sb = new Set(b);
  let hitA = 0, totA = 0, hitB = 0, totB = 0;
  const missA: string[] = [];
  const missB: string[] = [];
  for (const t of sa) {
    const c = covered(t, b, sb);
    hitA += c * weight(t);
    totA += weight(t);
    if (!c) missA.push(t);
  }
  for (const t of sb) {
    const c = covered(t, a, sa);
    hitB += c * weight(t);
    totB += weight(t);
    if (!c) missB.push(t);
  }
  let s = (hitA / totA + hitB / totB) / 2;
  // Tamaños distintos (30 vs 90 gummies, 40g vs 57g) => casi seguro otro producto.
  if (missA.some(isNum) && missB.some(isNum)) s *= 0.5;
  // Variantes distintas (ultimate vs anticomida, digital vs analógico).
  if (missA.some((t) => !isNum(t)) && missB.some((t) => !isNum(t))) s *= 0.75;
  return s;
}

/** Último registro (fila más baja) con ese CN, o el más parecido por descripción. */
export function findMatch(catalog: CatalogRow[], cn: string | null, desc: string): Match {
  const c = normCN(cn);
  if (c) {
    const hits = catalog.filter((x) => x.cn === c);
    if (hits.length) return { item: hits[hits.length - 1], score: 1, by: "cn" };
  }
  const tq = tokens(desc);
  let best: Match = null;
  for (const item of catalog) {
    const s = similarity(tq, tokens(item.desc));
    if (!best || s > best.score || (s === best.score && item.row > best.item.row)) best = { item, score: s, by: "desc" };
  }
  return best && best.score >= 0.5 ? best : null;
}
