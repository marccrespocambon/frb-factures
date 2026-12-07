import { normCN } from "./match";

/** Precios de venta (PVP) del almacén de Farmatic, por CN sin dígito de control. */
export type Farmatic = { fecha: string | null; pvp: Record<string, number> };

const KEY = "frb-farmatic";

/**
 * Lee el «Almacén Completo» que exporta Farmatic (.XLS antiguo, formato BIFF: Excel 2/3/4).
 * Solo hace falta el código y el P.v.p.; las descripciones del export vienen cortadas.
 */
export function parseFarmatic(buf: ArrayBuffer): Farmatic {
  const v = new DataView(buf);
  const bytes = new Uint8Array(buf);
  if (v.byteLength < 4 || v.getUint16(0, true) !== 0x0809 && v.getUint16(0, true) !== 0x0209 && v.getUint16(0, true) !== 0x0409) {
    throw new Error("Este archivo no es el «Almacén Completo» de Farmatic (.XLS). Expórtalo de nuevo desde Farmatic.");
  }
  const dec = new TextDecoder("windows-1252");
  const cells = new Map<number, Map<number, string | number>>();
  const put = (r: number, c: number, x: string | number) => {
    let row = cells.get(r);
    if (!row) cells.set(r, (row = new Map()));
    row.set(c, x);
  };
  const rk = (n: number) => {
    let x = n & 2 ? n >> 2 : new DataView(new Uint32Array([0, n & 0xfffffffc]).buffer).getFloat64(0, true);
    if (n & 1) x /= 100;
    return x;
  };
  for (let p = 0; p + 4 <= v.byteLength; ) {
    const type = v.getUint16(p, true);
    const len = v.getUint16(p + 2, true);
    const d = p + 4;
    if (d + len > v.byteLength) break;
    const r = len >= 4 ? v.getUint16(d, true) : 0;
    const c = len >= 4 ? v.getUint16(d + 2, true) : 0;
    if (type === 0x0004) put(r, c, dec.decode(bytes.subarray(d + 8, d + 8 + bytes[d + 7]))); // LABEL (BIFF2)
    else if (type === 0x0204) put(r, c, dec.decode(bytes.subarray(d + 8, d + 8 + v.getUint16(d + 6, true)))); // LABEL
    else if (type === 0x0003) put(r, c, v.getFloat64(d + 7, true)); // NUMBER (BIFF2)
    else if (type === 0x0203) put(r, c, v.getFloat64(d + 6, true)); // NUMBER
    else if (type === 0x0002) put(r, c, v.getUint16(d + 7, true)); // INTEGER (BIFF2)
    else if (type === 0x027e) put(r, c, rk(v.getInt32(d + 6, true))); // RK
    p = d + len;
  }

  // Cabecera: la fila con «Códig…» y «P.v.p».
  let head = -1;
  let codeCol = -1;
  let pvpCol = -1;
  let fecha: string | null = null;
  for (const [r, row] of [...cells].sort((a, b) => a[0] - b[0])) {
    for (const [c, x] of row) {
      if (typeof x !== "string") continue;
      const t = x.trim();
      if (/^C[óo]dig/i.test(t)) codeCol = c;
      if (/^P\.?\s?v\.?\s?p\.?$/i.test(t)) pvpCol = c;
      const f = t.match(/Almac[ée]n.*?(\d{2}\/\d{2}\/\d{2,4})/i);
      if (f) fecha = f[1];
    }
    if (codeCol >= 0 && pvpCol >= 0) {
      head = r;
      break;
    }
  }
  if (head < 0) throw new Error("No se han encontrado las columnas «Código» y «P.v.p» en el archivo de Farmatic.");

  const pvp: Record<string, number> = {};
  for (const [r, row] of cells) {
    if (r <= head) continue;
    const code = row.get(codeCol);
    const price = toNum(row.get(pvpCol));
    const cn = code == null ? null : normCN(String(code));
    if (cn && price != null && price > 0) pvp[cn] = Math.round(price * 100) / 100;
  }
  if (!Object.keys(pvp).length) throw new Error("El archivo de Farmatic no trae ningún precio.");
  return { fecha, pvp };
}

function toNum(x: string | number | undefined) {
  if (typeof x === "number") return x;
  if (!x) return null;
  const n = Number(x.replace(/[€\s.]/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

/** «07/12/26» → número comparable (aaaammdd); sin fecha = 0. */
export function farmDay(fecha: string | null) {
  const m = fecha?.match(/^(\d{2})\/(\d{2})\/(\d{2,4})$/);
  if (!m) return 0;
  const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  return y * 10000 + Number(m[2]) * 100 + Number(m[1]);
}

export function loadFarmatic(): Farmatic | null {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    return null;
  }
}

export function saveFarmatic(f: Farmatic | null) {
  try {
    if (f) localStorage.setItem(KEY, JSON.stringify(f));
    else localStorage.removeItem(KEY);
  } catch {
    // Sin espacio en el navegador: se usa solo mientras la página esté abierta.
  }
}
