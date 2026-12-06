import type { Invoice, InvoiceLine } from "../schema";
import { after, date, isNum, num, valueBelow, type Item, type Line } from "./lines";

// Lector genérico para proveedores sin lector propio.
// Busca la fila de cabecera de la tabla de productos (Descripción, Cantidad, PVL, Dto, Importe, IVA…),
// y coloca cada número de las filas de debajo en la columna cuya cabecera tiene más cerca.
// No sabe de casos especiales (regalos, descuentos que solo salen en el total…): por eso la web
// lo marca como «lectura automática» y la comprobación de la base imponible avisa si no cuadra.

type Col = "code" | "ref" | "desc" | "qty" | "price" | "bruto" | "dto" | "dtoEur" | "importe" | "iva" | "re" | "cc" | "other";

const norm = (s: string) =>
  s
    .toUpperCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim();

function classify(h: string): Col | null {
  const t = norm(h);
  if (/^(C\.?\s?N\.?|CN|COD(IGO)?\.?\s*NAC(IONAL)?\.?)$/.test(t)) return "code";
  if (/^(REF(ERENCIA)?\.?|ARTICULO|ART\.?|COD(IGO)?\.?|MATERIAL)$/.test(t)) return "ref";
  if (/DESCRIP|^DETALLE$|^PRODUCTO|^CONCEPTO$|^ARTICULO\s/.test(t)) return "desc";
  if (/^(CANT(IDAD)?\.?|UDS\.?|UNID(ADES|S)?\.?|U\.?|C\.?\s?PED.*|C\.?\s?SERV?.*)$/.test(t)) return "qty";
  if (/^PVP\b/.test(t)) return "other"; // precio de venta al público: no es el coste
  if (/^(PRECIO|PVL|P\.V\.L|PVF|P\.?\s?UNIT|PR\.?\s?UNIT)/.test(t)) return "price";
  if (/^(IMP(ORTE)?\.?\s*)?BRUTO/.test(t)) return "bruto";
  if (/(DTO|DESC|BON).*€|€.*(DTO|DESC)/.test(t)) return "dtoEur";
  if (/^(%\s*)?(DTO|DESC|BON)/.test(t)) return "dto";
  if (/^(CC|CARGO)/.test(t)) return "cc";
  if (/^(IMPORTE|NETO|NET\.|TOTAL)/.test(t)) return "importe";
  if (/^(%\s*)?I\.?V\.?A/.test(t)) return "iva";
  if (/^(REC|R\.?\s?E\.?\s?Q|R\.?D\.?E|R\.?\s?E\.?$)/.test(t)) return "re";
  return null;
}

type Header = { line: number; cols: { kind: Col; it: Item; c: number }[]; key: string };

const center = (it: Item) => (it.x + it.x2) / 2;

function headerOf(lines: Line[], k: number): Header | null {
  const cols = lines[k].items.flatMap((it) => {
    const kind = classify(it.s);
    return kind ? [{ kind, it, c: center(it) }] : [];
  });
  const kinds = new Set(cols.map((c) => c.kind));
  const ok = kinds.has("qty") && (kinds.has("price") || kinds.has("importe") || kinds.has("bruto")) && (kinds.has("desc") || kinds.has("code") || kinds.has("ref"));
  return ok ? { line: k, cols, key: [...kinds].sort().join(",") } : null;
}

/** Una línea que parece cabecera de otra tabla (resumen, faltas…). */
const looksLikeOtherHeader = (l: Line) => l.items.filter((i) => classify(i.s) && !isNum(i.s)).length >= 2;

const CODE_RE = /^\d{5,8}([.-]\d)?$/;

type Row = { code: string | null; ref: string | null; refInDesc: boolean; desc: string[]; v: Partial<Record<Col, string[]>>; ivaLetter: string | null };

function readRow(l: Line, h: Header): Row {
  const row: Row = { code: null, ref: null, refInDesc: false, desc: [], v: {}, ivaLetter: null };
  const near = (it: Item) => h.cols.reduce((a, b) => (Math.abs(b.c - center(it)) < Math.abs(a.c - center(it)) ? b : a));
  for (const it of l.items) {
    const col = near(it);
    const s = it.s;
    if ((col.kind === "code" || col.kind === "ref") && CODE_RE.test(s)) {
      if (col.kind === "code" || !row.code) row[col.kind === "code" ? "code" : "ref"] = s;
      continue;
    }
    const lead = s.match(/^(\d{5,8})\s+(.*[A-Za-z].*)$/); // "084359 NECESER DOVE"
    if (lead && !row.code && !row.ref) {
      row.ref = lead[1];
      row.refInDesc = true; // código interno del proveedor pegado a la descripción: no es el CN
      row.desc.push(lead[2]);
      continue;
    }
    if (/^[A-Z]$/.test(s) && col.kind === "iva") {
      row.ivaLetter = s;
      continue;
    }
    if (isNum(s) && col.kind !== "desc") {
      (row.v[col.kind] ??= []).push(s);
      continue;
    }
    if (/[A-Za-zÁÉÍÓÚÑáéíóúñ]/.test(s) || col.kind === "desc") row.desc.push(s.replace(/^-\s+/, ""));
  }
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

function supplierName(lines: Line[], text: string) {
  const firstPage = lines.filter((l) => l.page === 1);
  const company = firstPage
    .flatMap((l) => l.items)
    .map((i) => i.s)
    .find((s) => /\b(S\.?\s?L\.?\s?U?\.?|S\.?\s?A\.?\s?U?\.?|S\.?\s?C\.?\s?C\.?\s?L\.?|S\.?\s?COOP\.?)(\s|,|$)/i.test(s) && !/FARMACIA/i.test(s));
  if (company) return company.replace(/\s*[,-]?\s*(S\.?\s?L\.?\s?U?\.?|S\.?\s?A\.?\s?U?\.?|S\.?\s?C\.?\s?C\.?\s?L\.?|S\.?\s?COOP\.?)(\s.*|,.*)?$/i, "").replace(/\s*,\s*$/, "").trim();
  const web = text.match(/(?:www\.\s?|@)([a-z0-9-]+)\.(?:com|es|net|eu)/i);
  if (web) return web[1].replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  return "Proveedor nuevo";
}

export function genericInvoice(lines: Line[], text: string): Invoice | null {
  let header: Header | null = null;
  for (let k = 0; k < lines.length && !header; k++) header = headerOf(lines, k);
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
  for (let k = header.line + 1; k < lines.length; k++) {
    const l = lines[k];
    const h = headerOf(lines, k);
    if (h) {
      active = h.key === header.key; // la cabecera se repite en cada página
      continue;
    }
    if (looksLikeOtherHeader(l)) {
      active = false;
      continue;
    }
    if (!active) continue;
    const r = readRow(l, header);
    const first = (c: Col) => num(r.v[c]?.[0]);
    const last = (c: Col) => num(r.v[c]?.[r.v[c]!.length - 1]);
    const qty = last("qty");
    const price = first("price");
    const bruto = first("bruto");
    const importe = last("importe");
    const desc = r.desc.join(" ").trim();

    // «Descuento Dto.1 35,00%» en la línea de debajo del producto.
    if (qty == null && lineas.length && /DESCUENTO|DTO/i.test(desc) && (r.v.dto || r.v.dtoEur)) {
      const prev = lineas[lineas.length - 1];
      const pct = num(r.v.dto?.find((s) => s.includes("%")) ?? r.v.dto?.[0]);
      if (pct != null) {
        if (!prev.descuento_pct_1) prev.descuento_pct_1 = pct;
        else prev.descuento_pct_2 = pct;
      }
      continue;
    }
    if (qty == null || qty <= 0 || !Number.isInteger(qty) || desc.length < 3 || !/[A-Za-z]{2}/.test(desc)) continue;
    if (price == null && importe == null && bruto == null) continue;

    const line: InvoiceLine = {
      codigo_nacional: r.code ?? (r.ref && !r.refInDesc && /^\d{6,7}([.-]\d)?$/.test(r.ref) && !header.cols.some((c) => c.kind === "code") ? r.ref : null),
      referencia_proveedor: r.ref,
      descripcion: desc,
      cantidad: qty,
      precio_unitario: price,
      importe_bruto: bruto,
      descuento_pct_1: null,
      descuento_pct_2: null,
      descuento_importe: null,
      importe_neto: importe,
      iva_pct: r.v.iva ? num(r.v.iva[0]) : r.ivaLetter ? (ivaByLetter[r.ivaLetter] ?? null) : null,
      recargo_pct: r.v.re ? num(r.v.re[0]) : null,
      transfer: r.v.cc ? (num(r.v.cc[0]) ?? 0) > 0 : undefined,
    };

    // Descuentos: % o €. Si no lo dice el texto, se elige lo que cuadra con el importe.
    const dtos = r.v.dto ?? [];
    const eur = (r.v.dtoEur ?? []).map((s) => num(s)!);
    const gross = bruto ?? (price != null ? price * qty : null);
    // Regalo: «C.Ped 3 · C.Serv 4 · Bon 1» → 1 de cada 4 gratis (25%), y el resto de descuento sale del importe.
    const qs = (r.v.qty ?? []).map((s) => num(s)!);
    const gift = qs.length === 2 && qs[1] > qs[0] && dtos.length === 1 && !dtos[0].includes("%") && num(dtos[0]) === qs[1] - qs[0] ? qs[1] - qs[0] : 0;
    if (gift && price != null) {
      line.descuento_pct_1 = Math.round((gift / qty) * 10000) / 100;
      line.unidades_regalo = gift;
      if (importe != null) {
        const cc = num(r.v.cc?.[0]) ?? 0;
        const paidNet = importe / (1 + cc / 100);
        let d2 = (1 - paidNet / (price * (qty - gift))) * 100;
        d2 = Math.abs(d2 - Math.round(d2)) < 0.1 ? Math.round(d2) : Math.round(d2 * 10) / 10;
        line.descuento_pct_2 = d2 > 0.05 ? d2 : 0;
      }
    } else if (dtos.length) {
      const vals = dtos.map((s) => num(s)!);
      const asPct = gross != null ? vals.reduce((g, d) => g * (1 - d / 100), gross) : null;
      const asEur = gross != null ? gross - vals.reduce((a, b) => a + b, 0) : null;
      const pct =
        dtos.some((s) => s.includes("%")) ||
        importe == null ||
        asPct == null ||
        Math.abs(asPct - importe) <= Math.abs((asEur ?? Infinity) - importe) ||
        vals.some((d) => d > (gross ?? 0));
      const err = importe == null ? 0 : Math.min(Math.abs((asPct ?? Infinity) - importe), Math.abs((asEur ?? Infinity) - importe));
      // Si ninguna lectura cuadra con el importe, el descuento se calcula a partir del importe (calc.ts).
      if (importe != null && err > Math.max(0.05, importe * 0.02)) {
        /* sin descuento explícito */
      } else if (pct) {
        line.descuento_pct_1 = vals[0] ?? null;
        line.descuento_pct_2 = vals[1] ?? null;
      } else line.descuento_importe = vals.reduce((a, b) => a + b, 0);
    } else if (eur.length) line.descuento_importe = eur.reduce((a, b) => a + b, 0);
    lineas.push(line);
  }
  if (!lineas.length) return null;

  // Cabecera del documento
  const numero =
    [/^N[º°o]\.?\s*(DE\s*)?(FACTURA|ALBAR[AÁ]N)\.?:?/i, /^N[ÚU]MERO:?$/i, /^FACTURA\s*N[º°o]?\.?:?/i, /^(ALBAR[AÁ]N|ENTREGA)\s*N?[º°o]?\.?:?$/i]
      .flatMap((re) => [after(lines, re), after(lines, re, { below: true })])
      .find((v) => v && v.replace(/\D/g, "").length >= 4 && !/\d{2}[./]\d{2}[./]\d{2,4}/.test(v)) ?? null;
  const fecha =
    [/^FECHA\s*(DE\s*)?(FACTURA|FACT|ALBAR[AÁ]N)?\.?:?$/i, /^FEC\.?\s*FACT/i, /^FECHA:?/i]
      .flatMap((re) => [after(lines, re), after(lines, re, { below: true })])
      .map((v) => date(v))
      .find(Boolean) ?? date(text);

  const base =
    sumOrTotal(valueBelow(lines, /^(B\.?\s?IMPONIBLE|BASE\.?\s*IMP(ONIBLE)?\.?|BASE|B\.I\.?)$/i, { all: true, maxLines: 6 })) ??
    num(after(lines, /^(TOT\.?\s*NETO|BASE IMPONIBLE)/i));
  const total =
    num(after(lines, /^(TOTAL A PAGAR|IMPORTE TOTAL|TOTAL FACTURA)/i)) ??
    sumOrTotal(valueBelow(lines, /^TOTAL(\s*FACTURA)?$/i, { all: true, maxLines: 6 }));

  return {
    tipo_documento: /ALBAR[AÁ]N/i.test(text) && !/\bFACTURA\b/.test(text) ? "albaran" : "factura",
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
