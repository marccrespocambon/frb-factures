import type { Invoice, InvoiceLine } from "../schema";
import { after, date, isNum, num, valueBelow, type Item, type Line } from "./lines";

// Lector genérico para proveedores sin lector propio.
// Busca la cabecera de la tabla de productos (Descripción, Cantidad, PVL, Dto, Importe, IVA…; también
// en catalán y en dos líneas) y coloca cada número de las filas de debajo en la columna cuya
// cabecera tiene más cerca. No sabe de casos especiales: por eso la web lo marca como «lectura
// automática» y la comprobación de la base imponible avisa si no cuadra.

type Col = "code" | "ref" | "desc" | "qty" | "free" | "price" | "bruto" | "dto" | "dtoEur" | "importe" | "total" | "iva" | "re" | "cc" | "other";

const norm = (s: string) =>
  s
    .toUpperCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ")
    .trim();

export function classify(h: string): Col | null {
  const t = norm(h);
  if (!/[A-Z]{2}|C\.?\s?N|%/.test(t)) return null;
  if (/\bEAN\b|GTIN|LOTE|CADUC|F\.?\s?CAD|PVPR?\b|P\.V\.P|PUNTO VERDE|CUOTA|ENVIO|POS(ICION)?\.?$|^LINEA$|^ALBAR|^FECHA|^TIPO$|^MARCA|CUBETA|BULTO|^UDM$|UNIDAD DE VENTA|^UNIDAD$/.test(t)) return "other";
  if (/(C\.?\s?N\.?|C\.?\s?NAC\.?|COD\.?\s*NAC\.?|NACIONAL)(\s|$|\/)/.test(t) && !/DESCRIP/.test(t)) return "code";
  if (/DESCRIP|DENOMINA|DESIGNA|CONCEPT|PRODUCTO|^DETALLE$/.test(t)) return "desc";
  if (/^CC\b|^CC\/|^CARGO/.test(t)) return "cc";
  if (/(DTO|DTE|DESC|DSCTO)\S*.*(€|EUR|IMP)|IMP(ORTE)?\.?\s*(DTO|DESC)/.test(t)) return "dtoEur";
  if (/(^|[\s%/(])(DTO|DTE|DESC|DESCT|DSCTO|D%|DESCUENTO)/.test(t)) return "dto";
  if (/BONI|SIN CARGO|OBSEQUIO|REGALO|GRATIS/.test(t)) return "free";
  if (/^(REF|ARTICLE|ARTICULO|ART\.?$|COD|CODIGO|MATERIAL|N[º°]? ?ART)/.test(t)) return "ref";
  if (/CANT|QUANT|^UNID|UNIDADES|^UDS?\.?$|^U\.?$|^UN\.?$|CON CARGO|FACTURADA|C\.?\s?PED|C\.?\s?SERV?|^ENTREGA$|UNITATS|^QTY/.test(t)) return "qty";
  if (/(PRECIO|PREU|P\.?\s?U\.?).*NET|NET.*(PRECIO|UNIT)|IMP\.? UN|^P\.U\.?$/.test(t)) return "other"; // precio ya descontado
  if (/PRECIO|PREU|PVL|P\.V\.L|PVF|P\.V\.F|TARIFA|P\.?\s?UNIT/.test(t)) return "price";
  if (/BRUTO|^VALOR$/.test(t)) return "bruto";
  if (/REC|R\.?\s?EQ|R\.?\s?D\.?\s?E|^%?\s?R\.?\s?E\.?$/.test(t)) return "re";
  if (/(^|\s|%)(I\.?V\.?A|IGIC|TAX|IMPUESTO|IMPOST)/.test(t) && !/VALOR|IMPORTE|QUOTA/.test(t)) return "iva";
  if (/IMPORT|NETO|NET\b|SUBTOTAL|SUB-TOTAL|BASE|SIN IVA|VENTA/.test(t)) return "importe";
  if (/TOTAL/.test(t)) return "total";
  return null;
}

type HCol = { kind: Col; x: number; x2: number; c: number };
type Header = { line: number; cols: HCol[]; key: string; descText: string };

const center = (it: { x: number; x2: number }) => (it.x + it.x2) / 2;
const many = (l: Line) => l.items.filter((i) => isNum(i.s)).length;

/** Cabecera en una línea o en varias pegadas (p. ej. «Precio» encima de «Unitario»). */
function headerAt(lines: Line[], k: number): Header | null {
  const l0 = lines[k];
  if (many(l0) >= 2) return null;
  const band = [l0];
  for (let j = k + 1; j < lines.length && j <= k + 2; j++) {
    const l = lines[j];
    if (l.page !== l0.page || l0.y - l.y > 16 || many(l) >= 2) break;
    band.push(l);
  }
  // Agrupa en columnas los trozos que se solapan en horizontal y une su texto de arriba abajo.
  const stacks: { x: number; x2: number; parts: string[] }[] = [];
  for (const l of band)
    for (const it of l.items) {
      const st = stacks.find((s) => it.x < s.x2 + 1 && it.x2 > s.x - 1 && Math.min(it.x2, s.x2) - Math.max(it.x, s.x) > Math.min(it.x2 - it.x, s.x2 - s.x) * 0.3);
      if (st) {
        st.parts.push(it.s);
        st.x = Math.min(st.x, it.x);
        st.x2 = Math.max(st.x2, it.x2);
      } else stacks.push({ x: it.x, x2: it.x2, parts: [it.s] });
    }
  // Prueba con 1, 2 y 3 líneas de cabecera y se queda con la primera que tenga lo mínimo.
  for (let n = 1; n <= band.length; n++) {
    const sub = band.slice(0, n);
    const cols: HCol[] = [];
    const descParts: string[] = [];
    for (const st of stacks) {
      const parts = st.parts.filter((p) => sub.some((l) => l.items.some((i) => i.s === p)));
      if (!parts.length) continue;
      const kind = classify(parts.join(" ")) ?? parts.map(classify).find((k) => k && k !== "other") ?? null;
      if (!kind) continue;
      if (kind === "desc") descParts.push(parts.join(" "));
      cols.push({ kind, x: st.x, x2: st.x2, c: center(st) });
    }
    // «Importe | % Dto | Total»: el importe que va antes del descuento es el bruto.
    const dtoX = Math.max(-1, ...cols.filter((c) => c.kind === "dto").map((c) => c.x));
    const hasNetAfter = cols.some((c) => (c.kind === "importe" || c.kind === "total") && c.x > dtoX);
    if (dtoX > 0 && hasNetAfter) for (const c of cols) if (c.kind === "importe" && c.x < dtoX) c.kind = "bruto";
    const kinds = new Set(cols.map((c) => c.kind));
    const ok = (kinds.has("qty") || kinds.has("free")) && (kinds.has("price") || kinds.has("importe") || kinds.has("bruto") || kinds.has("total")) && (kinds.has("desc") || kinds.has("code") || kinds.has("ref"));
    if (ok) return { line: k + n - 1, cols: cols.sort((a, b) => a.x - b.x), key: [...kinds].sort().join(","), descText: descParts.join(" ") };
  }
  return null;
}

/** Una línea que parece cabecera de otra tabla (resumen, faltas…). */
const looksLikeOtherHeader = (l: Line) => many(l) === 0 && l.items.filter((i) => classify(i.s) && classify(i.s) !== "other").length >= 3;

const CODE_RE = /^\d{5,8}([.-]\d)?$/;
const CN_IN_TEXT = /\bC\.?\s?N\.?\s*:?\s*(\d{6}[.-]?\d?)\b/i;

type Row = { code: string | null; ref: string | null; refInDesc: boolean; desc: string[]; v: Partial<Record<Col, string[]>>; ivaLetter: string | null };

function readRow(l: Line, h: Header): Row {
  const row: Row = { code: null, ref: null, refInDesc: false, desc: [], v: {}, ivaLetter: null };
  // Columna de cada trozo: la cabecera que tiene encima (la que más se solapa); si no se solapa con
  // ninguna, la que tiene justo a su izquierda (números alineados a la derecha) o la más cercana.
  const near = (it: Item) => {
    let best: HCol | null = null;
    let ov = 0;
    for (const c of h.cols) {
      const o = Math.min(it.x2, c.x2) - Math.max(it.x, c.x);
      if (o > ov) [best, ov] = [c, o];
    }
    if (best) return best;
    const left = h.cols.filter((c) => c.x2 <= it.x && it.x - c.x2 < 25).at(-1);
    const right = h.cols.find((c) => c.x >= it.x2);
    if (left && (!right || it.x - left.x2 <= (right.x - it.x2) * 2.5)) return left;
    return h.cols.reduce((a, b) => (Math.abs(b.c - center(it)) < Math.abs(a.c - center(it)) ? b : a));
  };
  const numericCols = h.cols.filter((c) => !["code", "ref", "desc", "other"].includes(c.kind));
  const firstNumX = Math.min(...numericCols.map((c) => c.x));
  const descCol = h.cols.find((c) => c.kind === "desc");
  const cnInDescHeader = /NACIONAL|C\.?\s?N/i.test(h.descText);
  for (const it of l.items) {
    const col = near(it);
    const s = it.s;
    const inDescZone = col.kind === "desc" || (!descCol && it.x < firstNumX - 5 && !["code", "ref"].includes(col.kind));
    if ((col.kind === "code" || col.kind === "ref") && (CODE_RE.test(s) || (col.kind === "ref" && /^[A-Z0-9][A-Z0-9./-]{2,}$/i.test(s) && /\d/.test(s)))) {
      if (col.kind === "code") row.code = s;
      else if (!row.ref) row.ref = s;
      continue;
    }
    const lead = s.match(/^(\d{5,8}(?:[.-]\d)?)\s+(?:-\s+)?(.*[A-Za-z].*)$/); // "084359 NECESER DOVE"
    if (lead && !row.code && !row.ref && (inDescZone || col.kind === "ref" || col.kind === "code")) {
      if (cnInDescHeader || col.kind === "code") row.code = lead[1];
      else {
        row.ref = lead[1];
        row.refInDesc = true; // código interno del proveedor pegado a la descripción: no es el CN
      }
      row.desc.push(lead[2]);
      continue;
    }
    if (/^[A-Z]$/.test(s) && col.kind === "iva") {
      row.ivaLetter = s;
      continue;
    }
    if (isNum(s) && !inDescZone && col.kind !== "other") {
      (row.v[col.kind] ??= []).push(s);
      continue;
    }
    const textInRef = !descCol && col.kind === "ref" && /[A-Za-zÁÉÍÓÚÑáéíóúñ]{2}.*\s/.test(s);
    if ((inDescZone || textInRef) && (/[A-Za-zÁÉÍÓÚÑáéíóúñ]/.test(s) || row.desc.length)) row.desc.push(s.replace(/^-\s+/, ""));
  }
  const cn = row.desc.join(" ").match(CN_IN_TEXT);
  if (cn && !row.code) row.code = cn[1];
  return row;
}

/** Bases o totales de un resumen: si el último es la suma de los anteriores es el total; si no, se suman. */
function sumOrTotal(vals: number[]) {
  if (!vals.length) return null;
  const last = vals[vals.length - 1];
  const rest = vals.slice(0, -1).reduce((a, b) => a + b, 0);
  if (vals.length === 1 || Math.abs(rest - last) < 0.03) return last;
  return Math.round(vals.reduce((a, b) => a + b, 0) * 100) / 100;
}

const COMPANY = /\b(S\.?\s?L\.?\s?U?\.?|S\.?\s?A\.?\s?U?\.?|S\.?\s?C\.?\s?C\.?\s?L\.?|S\.?\s?COOP\.?)(\s|,|$)/i;

function supplierName(lines: Line[], text: string) {
  const company = lines
    .filter((l) => l.page === 1)
    .flatMap((l) => l.items)
    .map((i) => i.s)
    .find((s) => COMPANY.test(s) && s.length < 70 && !/FARMACIA|REGISTRO|INSCRIT|RESPONSABLE|DATOS|TOMO|FOLIO/i.test(s));
  if (company) return company.replace(/\s*[,-]?\s*(S\.?\s?L\.?\s?U?\.?|S\.?\s?A\.?\s?U?\.?|S\.?\s?C\.?\s?C\.?\s?L\.?|S\.?\s?COOP\.?)(\s.*|,.*)?$/i, "").replace(/\s*,\s*$/, "").trim();
  const web = text.match(/(?:www\.\s?|@)([a-z0-9-]+)\.(?:com|es|net|eu|cat)/i);
  if (web) return web[1].replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  return "Proveedor nuevo";
}

const IVAS = new Set([0, 4, 5, 10, 21]);

export function genericInvoice(lines: Line[], text: string): Invoice | null {
  let header: Header | null = null;
  for (let k = 0; k < lines.length && !header; k++) header = headerAt(lines, k);
  if (!header) return null;

  // Letras de IVA (R, S…) a partir del resumen «IVA(10%) … base» si el documento las usa.
  const ivaByLetter: Record<string, number> = { S: 4, R: 10, G: 21, N: 21 };
  const sub = lines.find((l) => /SUBTOTAL IVA/i.test(l.text));
  for (const m of sub?.text.matchAll(/\b([A-Z]):\s*([\d.,]+)/g) ?? []) {
    const ivaLine = lines.find((l) => /IVA\s*\(?(\d+)\s*%/.test(l.text) && l.items.some((i) => i.s === m[2]));
    const pct = ivaLine?.text.match(/IVA\s*\(?(\d+)\s*%/)?.[1];
    if (pct) ivaByLetter[m[1]] = Number(pct);
  }

  const lineas: InvoiceLine[] = [];
  let active = true;
  let lastRowAt: { page: number; y: number } | null = null;
  for (let k = header.line + 1; k < lines.length; k++) {
    const l = lines[k];
    const h = headerAt(lines, k);
    if (h) {
      active = h.key === header.key; // la cabecera se repite en cada página
      k = h.line;
      continue;
    }
    if (looksLikeOtherHeader(l)) {
      active = false;
      continue;
    }
    if (!active) continue;
    const r = readRow(l, header);
    const vals = (c: Col) => (r.v[c] ?? []).map((s) => num(s)!);
    const first = (c: Col) => vals(c)[0] ?? null;
    const last = (c: Col) => vals(c).at(-1) ?? null;
    const price = first("price");
    const bruto = first("bruto");
    const importe = last("importe") ?? last("total");
    const desc = r.desc.join(" ").trim();
    const free = first("free") ?? 0;
    const qs = vals("qty");
    let qty = qs.at(-1) ?? null;

    // Texto suelto justo debajo de una fila: es la continuación de la descripción.
    const prev = lineas.at(-1);
    if (qty == null && prev && lastRowAt && l.page === lastRowAt.page && lastRowAt.y - l.y < 13 && !Object.keys(r.v).length && desc && !/LOTE|CAD\b|CADUC|N\.?\s?LOTE|ALBAR/i.test(desc)) {
      prev.descripcion = `${prev.descripcion} ${desc}`.slice(0, 160);
      if (!prev.codigo_nacional && r.code) prev.codigo_nacional = r.code;
      lastRowAt = { page: l.page, y: l.y };
      continue;
    }
    // «Descuento Dto.1 35,00%» en la línea de debajo del producto.
    if (qty == null && prev && /DESCUENTO|DTO/i.test(desc) && (r.v.dto || r.v.dtoEur)) {
      const pct = num(r.v.dto?.find((s) => s.includes("%")) ?? r.v.dto?.[0]);
      if (pct != null) {
        if (!prev.descuento_pct_1) prev.descuento_pct_1 = pct;
        else prev.descuento_pct_2 = pct;
      }
      continue;
    }
    if (qty == null && free) qty = 0;
    if (qty == null || qty < 0 || !Number.isInteger(qty) || qty > 100000 || desc.length < 3 || !/[A-Za-z]{2}/.test(desc)) continue;
    if (price == null && importe == null && bruto == null) continue;
    if (/^(TOTAL|SUBTOTAL|SUMA|BASE|IVA|PORTES)\b/i.test(desc)) continue;

    // Unidades bonificadas en su propia columna: el total de unidades incluye las regaladas.
    let gift = 0;
    if (free > 0 && Number.isInteger(free)) {
      gift = free;
      const charged = qty;
      qty = qs.some((q) => Math.abs(q - (charged + free)) < 0.001) ? charged + free : qs.length >= 2 && Math.max(...qs) >= charged + free ? Math.max(...qs) : charged + free;
    }
    if (qty <= 0) continue;

    const ivaRaw = r.v.iva ? num(r.v.iva[0]) : r.ivaLetter ? (ivaByLetter[r.ivaLetter] ?? null) : null;
    const line: InvoiceLine = {
      codigo_nacional: r.code ?? (r.ref && !r.refInDesc && /^(\d{7}|\d{6}[.-]\d)$/.test(r.ref) && !header.cols.some((c) => c.kind === "code") ? r.ref : null),
      referencia_proveedor: r.ref,
      descripcion: desc.slice(0, 160),
      cantidad: qty,
      precio_unitario: price,
      importe_bruto: bruto,
      descuento_pct_1: null,
      descuento_pct_2: null,
      descuento_importe: null,
      importe_neto: importe,
      iva_pct: ivaRaw != null && IVAS.has(ivaRaw) ? ivaRaw : null,
      recargo_pct: r.v.re ? num(r.v.re[0]) : null,
      transfer: r.v.cc ? (num(r.v.cc[0]) ?? 0) > 0 : undefined,
    };

    // Descuentos: % o €. Si no lo dice el texto, se elige lo que cuadra con el importe.
    const dtos = r.v.dto ?? [];
    const eur = vals("dtoEur");
    // Regalo tipo Cofares: «C.Ped 3 · C.Serv 4 · Bon 1».
    const cofaresGift = !gift && qs.length === 2 && qs[1] > qs[0] && dtos.length === 1 && !dtos[0].includes("%") && num(dtos[0]) === qs[1] - qs[0] ? qs[1] - qs[0] : 0;
    if (cofaresGift) gift = cofaresGift;
    const paidQty = qty - gift;
    const gross = bruto != null && !gift ? bruto : price != null ? price * paidQty : null;
    const dvals = cofaresGift ? [] : dtos.map((s) => num(s)!);
    let d: number[] = [];
    let dEur: number | null = null;
    if (dvals.length) {
      const g = cofaresGift ? null : gross;
      const asPct = g != null ? dvals.reduce((a, x) => a * (1 - x / 100), g) : null;
      const asEur = g != null ? g - dvals.reduce((a, b) => a + b, 0) : null;
      const pctFirst =
        dtos.some((s) => s.includes("%")) || importe == null || asPct == null || Math.abs(asPct - importe) <= Math.abs((asEur ?? Infinity) - importe) || dvals.some((x) => x > (g ?? 0));
      const err = importe == null ? 0 : Math.min(Math.abs((asPct ?? Infinity) - importe), Math.abs((asEur ?? Infinity) - importe));
      // Si ninguna lectura cuadra con el importe, el descuento se calcula a partir del importe (calc.ts).
      if (!(importe != null && err > Math.max(0.05, importe * 0.02))) {
        if (pctFirst) d = dvals.filter((x) => x > 0 && x <= 100);
        else dEur = dvals.reduce((a, b) => a + b, 0);
      }
    } else if (eur.length) dEur = eur.reduce((a, b) => a + b, 0);

    if (gift) {
      // 3+1 → 25% sobre todas las unidades; el descuento del laboratorio, a Dto 2.
      line.unidades_regalo = gift;
      line.descuento_pct_1 = Math.round((gift / qty) * 10000) / 100;
      let d2 = d[0] ?? null;
      if (d2 == null && price != null && importe != null && paidQty > 0) {
        const cc = num(r.v.cc?.[0]) ?? 0;
        d2 = (1 - importe / (1 + cc / 100) / (price * paidQty)) * 100;
        d2 = Math.abs(d2 - Math.round(d2)) < 0.1 ? Math.round(d2) : Math.round(d2 * 10) / 10;
      }
      line.descuento_pct_2 = d2 != null && d2 > 0.05 ? d2 : 0;
      line.importe_bruto = null;
    } else {
      line.descuento_pct_1 = d[0] ?? null;
      line.descuento_pct_2 = d[1] ?? null;
      line.descuento_importe = dEur;
    }
    // Fila aparte con las unidades regaladas del mismo producto (descuento 100%).
    const p0 = lineas.at(-1);
    if (line.descuento_pct_1 === 100 && p0 && p0.descuento_pct_1 !== 100 && ((line.codigo_nacional && p0.codigo_nacional === line.codigo_nacional) || p0.descripcion === line.descripcion)) {
      const g = (p0.unidades_regalo ?? 0) + qty;
      const total = p0.cantidad + qty;
      const prevD = p0.descuento_pct_1 ?? 0;
      p0.cantidad = total;
      p0.unidades_regalo = g;
      p0.descuento_pct_1 = Math.round((g / total) * 10000) / 100;
      if (prevD && !p0.descuento_pct_2) p0.descuento_pct_2 = prevD;
      p0.importe_bruto = null;
      p0.descuento_importe = null;
      lastRowAt = { page: l.page, y: l.y };
      continue;
    }
    lineas.push(line);
    lastRowAt = { page: l.page, y: l.y };
  }
  if (!lineas.length) return null;

  // Cabecera del documento
  const numero =
    [
      /^N[º°o]\.?\s*(DE\s*)?(FACTURA|FRA\.?|ALBAR[AÁ]N|DOCUMENTO)\.?:?/i,
      /^(FACTURA|FRA\.?)\s*N[º°o]?\.?:?$/i,
      /^N[ÚU]M(ERO)?\.?\s*(DE\s*)?(FACTURA)?:?$/i,
      /^FACTURA:?$/i,
      /^(N[ÚU]MERO|DOCUMENTO)\s*(N[º°o])?:?$/i,
      /^(ALBAR[AÁ]N|ENTREGA)\s*N?[º°o]?\.?:?$/i,
    ]
      .flatMap((re) => [after(lines, re), after(lines, re, { below: true })])
      .find((v) => v && v.replace(/\D/g, "").length >= 4 && !/\d{2}[./-]\d{2}[./-]\d{2,4}/.test(v) && !/[a-z]{4}/.test(v)) ?? null;
  const fecha =
    [/^(FECHA|DATA)\s*(DE\s*)?(FACTURA|FACT|FRA|ALBAR[AÁ]N|EMISI[OÓ]N|DOCUMENTO)?\.?:?$/i, /^FEC\.?\s*FACT/i, /^(FECHA|DATA):?/i]
      .flatMap((re) => [after(lines, re), after(lines, re, { below: true })])
      .map((v) => date(v))
      .find(Boolean) ?? date(text);

  const BASE = /^(B\.?\s?IMPONIBLE|BASE\.?\s*IMP(ONIBLE|OSABLE|OS)?\.?:?|BASE IMPOSABLE|TOTAL BASE|BASE|B\.I\.?|BASES?\s+IMPONIBLES?:?|TOTAL SIN IVA|SUMA IMPORTES:?)$/i;
  const base =
    sumOrTotal(valueBelow(lines, BASE, { all: true, maxLines: 6, last: true })) ??
    num(after(lines, /^(TOT\.?\s*NETO|BASE IMPONIBLE|BASE IMPOSABLE|TOTAL BASE IMPONIBLE|SUMA IMPORTES|IMPORTE NETO|TOTAL NETO|BASE)\s*(\(?EUR\)?)?:?/i));
  const total =
    num(after(lines, /^(TOTAL A PAGAR|IMPORTE TOTAL|TOTAL FACTURA|IMPORTE A PAGAR)\s*(\(?EUR\)?|€)?:?$/i)) ??
    sumOrTotal(valueBelow(lines, /^TOTAL(\s*FACTURA)?$/i, { all: true, maxLines: 6, last: true }));

  return {
    tipo_documento: /ALBAR[AÁ]N/i.test(text) && !/\bFACTURA\b/i.test(text) ? "albaran" : "factura",
    proveedor: supplierName(lines, text),
    laboratorio: null,
    numero,
    fecha,
    lineas,
    base_imponible_total: base,
    total_factura: total,
    notas: "Proveedor nuevo: leído de forma automática. Revisa las líneas, sobre todo descuentos y regalos. Si no cuadra a menudo, pide que se añada su formato.",
  };
}
