import { fixRe } from "../calc";
import type { Invoice, InvoiceLine } from "../schema";
import { after, date, isNum, num, valueBelow, type Line } from "./lines";
import { genericInvoice } from "./generic";
import { SUPPLIER_PARSERS } from "./suppliers";

// Un lector por formato de documento. Para añadir un proveedor nuevo:
// 1. añade una función que reciba las líneas y devuelva un Invoice,
// 2. regístrala en PARSERS con un `detect` que reconozca el documento.

type Parser = { name: string; detect: (text: string) => boolean; parse: (lines: Line[], text: string) => Invoice };

const blank = (): Omit<InvoiceLine, "descripcion" | "cantidad"> => ({
  codigo_nacional: null,
  referencia_proveedor: null,
  precio_unitario: null,
  importe_bruto: null,
  descuento_pct_1: null,
  descuento_pct_2: null,
  descuento_importe: null,
  importe_neto: null,
  iva_pct: null,
  recargo_pct: null,
});

// ---------- Logista Pharma · factura ----------
// "- ZZZQUIL FORTE GUMMIES 30CTS | 6 | 109,02 | 43,61- | 65,41 | 10,00 % | 1,40 %"
function logistaFactura(lines: Line[], text: string): Invoice {
  const lineas: InvoiceLine[] = [];
  for (const l of lines) {
    if (!l.items[0].s.startsWith("- ")) continue;
    const nums = l.items.slice(1).filter((i) => isNum(i.s));
    if (nums.length < 6) continue;
    const [qty, bruto, dto, neto, iva, re] = nums.map((i) => num(i.s)!);
    // Normalmente el descuento viene en euros ("43,61-"); si algún día viene con "%", es porcentaje.
    const dtoIsPct = nums[2].s.includes("%");
    lineas.push({
      ...blank(),
      descripcion: l.items[0].s.slice(2).trim(),
      cantidad: qty,
      importe_bruto: bruto,
      descuento_importe: dtoIsPct ? null : dto,
      descuento_pct_1: dtoIsPct ? dto : null,
      importe_neto: neto,
      iva_pct: iva,
      recargo_pct: re,
    });
  }
  const totalLine = lines.find((l) => l.items[0].s === "Total" && l.items.length >= 5);
  return {
    tipo_documento: "factura",
    proveedor: "Logista Pharma",
    laboratorio: text.match(/por cuenta de ([^,]+?)(?:,|\s+con CIF)/)?.[1]?.replace(/\s+(España\s+)?S\.?A\.?U?\.?$/i, "").trim() ?? null,
    numero: after(lines, /^Nº Factura\.?/),
    fecha: date(after(lines, /^Fecha Factura\.?/, { below: true })),
    lineas,
    base_imponible_total: totalLine ? num(totalLine.items[1].s) : null,
    total_factura: totalLine ? num(totalLine.items[totalLine.items.length - 1].s) : null,
    notas: null,
  };
}

// ---------- Logista Pharma · albarán de entrega ----------
// "084359 NECESER DOVE | 6 | 9,50 | 6,18 | 37,05 | 21,0%"  +  "Descuento Dto.1 | 35,00% | 19,95-"
function logistaAlbaran(lines: Line[]): Invoice {
  const lineas: InvoiceLine[] = [];
  for (const l of lines) {
    const m = l.items[0].s.match(/^(\d{5,7})\s+(.+)$/);
    if (m) {
      const nums = l.items.slice(1).map((i) => i.s).filter(isNum);
      if (nums.length < 4) continue;
      const pctItems = nums.filter((s) => s.includes("%"));
      const plain = nums.filter((s) => !s.includes("%"));
      lineas.push({
        ...blank(),
        referencia_proveedor: m[1],
        descripcion: m[2].trim(),
        cantidad: num(plain[0])!,
        precio_unitario: num(plain[1]),
        importe_neto: num(plain[plain.length - 1]),
        iva_pct: pctItems.length ? num(pctItems[pctItems.length - 1]) : null,
      });
      continue;
    }
    const d = l.text.match(/Descuento Dto\.?\s*(\d)/);
    if (d && lineas.length) {
      const pct = l.items.find((i) => /%$/.test(i.s));
      const last = lineas[lineas.length - 1];
      if (d[1] === "1") last.descuento_pct_1 = num(pct?.s);
      else last.descuento_pct_2 = num(pct?.s);
    }
  }
  const totalLine = lines.find((l) => l.items[0].s === "Total" && l.items.length >= 5);
  return {
    tipo_documento: "albaran",
    proveedor: "Logista Pharma",
    laboratorio: null,
    numero: after(lines, /^Entrega$/),
    fecha: date(after(lines, /^Fecha\.$/, { below: true })),
    lineas,
    base_imponible_total: totalLine ? num(totalLine.items[1].s) : num(after(lines, /^Tot\.Neto/)),
    total_factura: num(after(lines, /^TOTAL A PAGAR/)),
    notas: null,
  };
}

// ---------- Hidalfarma ----------
// "9315 | 209910.4 | TRIPTOFANO ... | 6 | 11,210 | 10 | 20,00 | 5,00 | 51,120"  (el CN puede faltar)
function hidalfarma(lines: Line[]): Invoice {
  const lineas: InvoiceLine[] = [];
  for (const l of lines) {
    const [ref, ...after1] = l.items;
    if (!ref || ref.x > 60 || !/^\d+(\/\d+)?$/.test(ref.s)) continue;
    let rest = after1;
    let cn: string | null = null;
    if (rest[0] && rest[0].x < 120 && /^\d{6}([.-]\d)?$/.test(rest[0].s)) {
      cn = rest[0].s;
      rest = rest.slice(1);
    }
    const [desc, ...numsIt] = rest;
    if (!desc || /^\d/.test(desc.s) && isNum(desc.s)) continue;
    const nums = numsIt.map((i) => num(i.s));
    if (nums.length < 4 || nums.some((n) => n == null)) continue;
    const [qty, precio, iva] = nums as number[];
    const dtos = (nums as number[]).slice(3, -1);
    lineas.push({
      ...blank(),
      codigo_nacional: cn,
      referencia_proveedor: ref.s,
      descripcion: desc.s,
      cantidad: qty,
      precio_unitario: precio,
      iva_pct: iva,
      descuento_pct_1: dtos[0] ?? 0,
      descuento_pct_2: dtos[1] ?? 0,
      importe_neto: nums[nums.length - 1],
    });
  }
  const bases = valueBelow(lines, /^B\.IMPONIBLE$/, { all: true, maxLines: 5, last: true });
  return {
    tipo_documento: "factura",
    proveedor: "Hidalfarma",
    laboratorio: null,
    numero: after(lines, /^NÚMERO:/),
    fecha: date(after(lines, /^FECHA:/)),
    lineas,
    base_imponible_total: bases.length ? Math.round(bases.reduce((a, b) => a + b, 0) * 100) / 100 : null,
    total_factura: valueBelow(lines, /^TOTAL$/, { maxLines: 4, last: true })[0] ?? null,
    notas: null,
  };
}

// ---------- Sisfarma ----------
// "673997 | Expositor Nordic Diamond ... | 1 | 2.179,52 | 10,00 | [dto] | 2.179,52"
// El ARTÍCULO es un código interno de Sisfarma (no el CN). La descripción puede seguir en la línea de debajo.
function sisfarma(lines: Line[]): Invoice {
  const lineas: InvoiceLine[] = [];
  let lastDescY: { page: number; y: number } | null = null;
  let pending: { art: string; desc: string } | null = null; // fila cortada por el salto de página
  for (const l of lines) {
    let [art, desc, ...rest] = l.items;
    if (pending && art && art.x > 95 && art.x < 130 && !isNum(art.s) && desc && isNum(desc.s)) {
      rest = [desc, ...rest];
      desc = { ...art, s: `${pending.desc} ${art.s}` };
      art = { ...art, s: pending.art, x: 32 };
      pending = null;
    }
    if (art && l.items.length === 1 && lineas.length && lastDescY && l.page === lastDescY.page && lastDescY.y - l.y < 14 && art.x > 95 && art.x < 130) {
      lineas[lineas.length - 1].descripcion += " " + art.s; // continuación de la descripción
      lastDescY = { page: l.page, y: l.y };
      continue;
    }
    if (!art || !desc || !/^\d{5,7}$/.test(art.s) || art.x > 80) continue;
    if (!rest.length) {
      pending = { art: art.s, desc: desc.s };
      continue;
    }
    const nums = rest.map((i) => num(i.s));
    if (nums.length < 4 || nums.some((n) => n == null)) continue;
    const [qty, precio, iva] = nums as number[];
    lineas.push({
      ...blank(),
      referencia_proveedor: art.s,
      descripcion: desc.s.replace(/^\d+\s+-\s+/, ""),
      cantidad: qty,
      precio_unitario: precio,
      iva_pct: iva,
      descuento_pct_1: nums.length >= 5 ? nums[3] : 0,
      importe_neto: nums[nums.length - 1],
    });
    lastDescY = { page: l.page, y: l.y };
  }
  const bases = valueBelow(lines, /^BASE\. IMP\.$/, { all: true, maxLines: 4, last: true });
  return {
    tipo_documento: "factura",
    proveedor: "Sisfarma",
    laboratorio: null,
    numero: after(lines, /^Nº FACTURA$/),
    fecha: date(after(lines, /^FECHA FACTURA$/)),
    lineas,
    base_imponible_total: bases.length ? Math.round(bases.reduce((a, b) => a + b, 0) * 100) / 100 : null,
    total_factura: valueBelow(lines, /^TOTAL FACTURA$/, { maxLines: 4, last: true })[0] ?? null,
    notas: null,
  };
}

// ---------- Cofares · albarán ----------
// "1606709 | 5 | 5 | AQUILEA MELATONINA ... | [PVP] | PVL | Bon/dto | [CC/dto] | Importe | IVA(letra) | ..."
// Bon/dto puede ser un descuento ("-25,00%") o unidades regaladas ("1": pides 3, te sirven 4).
// Con regalo, el descuento del laboratorio no sale por línea: se saca del total «BON./DTO. LAB».
function cofares(lines: Line[]): Invoice {
  const header = lines.find((l) => l.items.some((i) => i.s === "PVL/PVF"));
  const col = (name: string) => header?.items.find((i) => i.s === name);
  const cols = (["PVP", "PVL/PVF", "Bon/dto", "CC/dto", "Importe", "IVA"] as const).map((n) => ({ n, it: col(n) })).filter((c) => c.it);
  if (!cols.length) return { tipo_documento: "albaran", proveedor: "Cofares", laboratorio: null, numero: null, fecha: null, lineas: [], base_imponible_total: null, total_factura: null, notas: null };
  const colOf = (x2: number) => cols.reduce((a, b) => (Math.abs(b.it!.x2 - x2) < Math.abs(a.it!.x2 - x2) ? b : a)).n;

  // Letra de IVA → %: se cruza «SUBTOTAL IVA S: 10,76 R: 82,23» con «IVA(4%) ... 10,76».
  const ivaByLetter: Record<string, number> = { S: 4, R: 10, G: 21, N: 21 };
  const sub = lines.find((l) => /SUBTOTAL IVA/.test(l.text));
  for (const m of sub?.text.matchAll(/\b([A-Z]):\s*([\d.,]+)/g) ?? []) {
    const ivaLine = lines.find((l) => /^IVA\((\d+)%\)/.test(l.items[0].s) && l.items.some((i) => i.s === m[2]));
    if (ivaLine) ivaByLetter[m[1]] = Number(ivaLine.items[0].s.match(/^IVA\((\d+)%\)/)![1]);
  }

  type Raw = { line: InvoiceLine; pvl: number; paid: number; giftNoPct: boolean };
  const raws: Raw[] = [];
  for (const l of lines) {
    const [cn, ped, serv, desc, ...rest] = l.items;
    if (!cn || !/^\d{7}$/.test(cn.s) || cn.x > 40 || !/^\d+$/.test(ped?.s ?? "") || !/^\d+$/.test(serv?.s ?? "") || !desc) continue;
    const v: Record<string, string> = {};
    for (const it of rest) {
      if (/^[A-Z]$/.test(it.s) && col("IVA") && Math.abs(it.x - col("IVA")!.x) < 15) v.IVA = it.s;
      else if (isNum(it.s) && it.x < (col("IVA")?.x ?? 999)) v[colOf(it.x2)] = it.s;
    }
    const qty = Number(serv.s);
    const pvl = num(v["PVL/PVF"]);
    if (!qty || pvl == null) continue;
    const bon = v["Bon/dto"];
    const bonPct = bon?.includes("%") ? num(bon) : null;
    const gift = bon && !bon.includes("%") ? Math.min(num(bon) ?? 0, qty) : 0;
    const cc = num(v["CC/dto"]);
    raws.push({
      pvl,
      paid: qty - gift,
      giftNoPct: gift > 0,
      line: {
        ...blank(),
        codigo_nacional: cn.s,
        referencia_proveedor: cn.s,
        descripcion: desc.s,
        cantidad: qty,
        precio_unitario: pvl,
        // Regalo: 3+1 = un 25% de descuento sobre las 4 unidades (así se apunta en el Excel).
        descuento_pct_1: gift ? Math.round((gift / qty) * 10000) / 100 : (bonPct ?? 0),
        descuento_pct_2: 0,
        importe_neto: num(v.Importe),
        iva_pct: v.IVA ? (ivaByLetter[v.IVA] ?? null) : null,
        unidades_regalo: gift || undefined,
        transfer: cc != null && cc > 0,
      },
    });
  }

  // Descuento del laboratorio en las líneas con regalo: lo que queda del total «BON./DTO. LAB»
  // después de quitar los descuentos que sí vienen por línea, repartido sobre lo que se paga.
  const labTotal = num(lines.find((l) => l.items.some((i) => i.s === "BON./DTO. LAB"))?.items.find((i, k, a) => k > 0 && a[k - 1].s === "BON./DTO. LAB")?.s);
  const giftRaws = raws.filter((r) => r.giftNoPct);
  if (labTotal && giftRaws.length) {
    const explicit = raws.filter((r) => !r.giftNoPct).reduce((s, r) => s + r.pvl * r.paid * (r.line.descuento_pct_1! / 100), 0);
    const base = giftRaws.reduce((s, r) => s + r.pvl * r.paid, 0);
    let pct = Math.max(0, ((labTotal - explicit) / base) * 100);
    pct = Math.abs(pct - Math.round(pct)) < 0.1 ? Math.round(pct) : Math.round(pct * 100) / 100;
    for (const r of giftRaws) r.line.descuento_pct_2 = pct;
  }

  const base = valueBelow(lines, /^BASE$/, { all: true, maxLines: 5 });
  const total = valueBelow(lines, /^TOTAL$/, { all: true, maxLines: 5 });
  return {
    tipo_documento: "albaran",
    proveedor: "Cofares",
    laboratorio: null,
    numero: after(lines, /^Nº Albarán$/, { below: true }),
    fecha: date(after(lines, /^Fec\.Fact$/, { below: true })),
    lineas: raws.map((r) => r.line),
    base_imponible_total: base.length ? base[base.length - 1] : null,
    total_factura: total.length ? total[total.length - 1] : null,
    notas: giftRaws.length ? "Hay unidades de regalo: se apuntan como descuento (Dto %) y el descuento del laboratorio va en Dto 2. Revísalo." : null,
  };
}

export const PARSERS: Parser[] = [
  { name: "Cofares · albarán", detect: (t) => /cofares\.es|COFARES/i.test(t) && /Nº Albarán/.test(t), parse: cofares },
  { name: "Logista Pharma · albarán", detect: (t) => /LOGISTA PHARMA/i.test(t) && /ALBAR[ÁA]N DE ENTREGA/i.test(t), parse: logistaAlbaran },
  { name: "Logista Pharma · factura", detect: (t) => /LOGISTA PHARMA/i.test(t) && /FACTURA/.test(t), parse: logistaFactura },
  { name: "Hidalfarma", detect: (t) => /HIDALPHARMA|hidalfarma\.com/i.test(t), parse: hidalfarma },
  { name: "Sisfarma", detect: (t) => /SIS FARMA|sis-farma\.com/i.test(t), parse: sisfarma },
  ...SUPPLIER_PARSERS,
];

export class UnknownSupplierError extends Error {}

export function parseInvoice(lines: Line[]): Invoice {
  const inv = readInvoice(lines);
  for (const l of inv.lineas) l.recargo_pct = fixRe(l.recargo_pct);
  return inv;
}

function readInvoice(lines: Line[]): Invoice {
  const text = lines.map((l) => l.text).join("\n");
  if (text.replace(/\s/g, "").length < 50) {
    throw new UnknownSupplierError("No se ha podido leer el texto de este PDF (el escaneo o la foto no se ve bien). Añade las líneas a mano.");
  }
  const p = PARSERS.find((x) => x.detect(text));
  if (!p) return genericInvoice(lines, text);
  const inv = p.parse(lines, text);
  if (!inv.lineas.length) {
    // Formato raro de ese proveedor (abono, documento distinto…): se prueba el lector genérico.
    const g = genericInvoice(lines, text);
    if (g.lineas.length) return { ...g, proveedor: inv.proveedor, laboratorio: inv.laboratorio ?? g.laboratorio, numero: inv.numero ?? g.numero, fecha: inv.fecha ?? g.fecha };
  }
  if (!inv.lineas.length && !inv.notas) inv.notas = `Se ha reconocido ${p.name} pero no se ha encontrado ninguna línea de producto: revisa el documento.`;
  return inv;
}
