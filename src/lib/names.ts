import { tokens } from "./match";

/**
 * Nombres completos de los medicamentos del almacén (CN → nombre, de CIMA / AEMPS), para encontrar
 * el CN de las líneas de factura que llegan sin él.
 */
export type NameIndex = { cn: string; name: string; tk: string[] }[];

let cache: Promise<NameIndex> | null = null;

export function loadNames(): Promise<NameIndex> {
  cache ??= fetch("/cn-nombres.json")
    .then((r) => (r.ok ? r.json() : []))
    .then((rows: [string, string][]) => rows.map(([cn, name]) => ({ cn, name, tk: norm(tokens(name)) })))
    .catch(() => {
      cache = null;
      return [];
    });
  return cache;
}

const isNum = (t: string) => /\d/.test(t);
// Palabras de la forma farmacéutica / el envase, que las facturas abrevian o no ponen.
const FORM = new Set(
  ("comp comprimido comprimidos recubiertos pelicula efg capsulas capsula caps duras blandas solucion oral orales sobres sobre polvo " +
    "suspension granulado efervescente efervescentes gastrorresistentes liberacion prolongada modificada frasco envase blister inyectable " +
    "jeringa jeringas precargada precargadas pluma tubo tubos pomada crema gel masticables liofilizados bucodispersables dispersables cutanea " +
    "emulsion gotas colirio parches transdermicos tiras unidosis monodosis vial viales ampollas aerosol pulverizacion nasal spray " +
    "mg ml g mcg ui dosis frascos tabs fdt bl es uds")
    .split(" "),
);

/** «20comp» → «20» + «comp»; «1,5g» ya viene como «1» «5g». Se quitan restos sueltos («es», «bl10»). */
export function norm(tk: string[]) {
  const out: string[] = [];
  for (const t of tk) {
    const m = t.match(/^(\d+)(comp|caps|capsulas|sobres|uds|fdt|tabs|u|un|unid|amp|viales|parches|tiras)$/);
    if (m) out.push(m[1], m[2]);
    else out.push(t);
  }
  return out;
}

/** Unidad de una cifra: «20mg» → mg, «60g» → g, «20» → "" (número de unidades). */
const unitOf = (t: string) => t.replace(/^[\d.]+/, "");

function covered(t: string, set: Set<string>, other: string[]) {
  if (set.has(t)) return 1;
  // «paracet» / «paracetamol», «sus» / «suspension»
  if (!isNum(t) && t.length >= 3 && other.some((x) => !isNum(x) && (x.startsWith(t) || (t.length >= 5 && t.startsWith(x) && x.length >= 4)))) return 0.8;
  return 0;
}

/**
 * El medicamento cuyo nombre se parece más a la descripción de la factura.
 * Cuentan sobre todo las palabras de la factura (nombre, dosis, unidades); las de la forma
 * farmacéutica del nombre oficial no penalizan. Las cifras deben coincidir.
 */
export function findByName(idx: NameIndex, desc: string): { cn: string; name: string; score: number } | null {
  const q = norm(tokens(desc)).filter((t) => (t.length > 1 || isNum(t)) && !/^(es|bl\d+|m\d+)$/.test(t));
  if (q.length < 2 || isNum(q[0])) return null;
  const qs = new Set(q);
  const qUnits = new Set(q.filter(isNum).map(unitOf));
  let best: { cn: string; name: string; score: number } | null = null;
  let second = -1;
  for (const it of idx) {
    // La primera palabra (nombre comercial o principio activo) tiene que estar.
    const set = new Set(it.tk);
    if (!covered(q[0], set, it.tk)) continue;
    let hit = 0;
    let tot = 0;
    for (const t of q) {
      if (FORM.has(t)) continue;
      const w = isNum(t) ? 1.5 : 1;
      hit += covered(t, set, it.tk) * w;
      tot += w;
    }
    let s = tot ? hit / tot : 0;
    for (const t of it.tk) {
      if (FORM.has(t) || covered(t, qs, q)) continue;
      if (!isNum(t)) s -= 0.1; // «forte», «flas», otro laboratorio…
      // Una dosis o un nº de unidades del mismo tipo que los de la factura, pero distinto: otra presentación.
      else if (t !== "1" && qUnits.has(unitOf(t))) s -= 0.3;
    }
    if (!best || s > best.score) {
      if (best) second = Math.max(second, best.score);
      best = { cn: it.cn, name: it.name, score: s };
    } else second = Math.max(second, s);
  }
  // Solo si está claro: muy parecido y sin otro casi igual de bueno.
  return best && best.score >= 0.75 && best.score - second >= 0.05 ? best : null;
}
