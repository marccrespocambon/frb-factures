import type { Invoice, InvoiceLine } from "../schema";
import { after, date, isNum, num, valueBelow, type Line } from "./lines";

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
// "9315 | 209910.4 | TRIPTOFANO ... | 6 | 11,210 | 10 | 20,00 | 5,00 | 51,120"
function hidalfarma(lines: Line[]): Invoice {
  const lineas: InvoiceLine[] = [];
  for (const l of lines) {
    const [ref, cn, desc, ...rest] = l.items;
    if (!ref || !cn || !desc || !/^\d+$/.test(ref.s) || !/^\d{6}[.-]?\d?$/.test(cn.s)) continue;
    const nums = rest.map((i) => num(i.s));
    if (nums.length < 4 || nums.some((n) => n == null)) continue;
    const [qty, precio, iva] = nums as number[];
    const dtos = (nums as number[]).slice(3, -1);
    lineas.push({
      ...blank(),
      codigo_nacional: cn.s,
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
  const bases = valueBelow(lines, /^B\.IMPONIBLE$/, { all: true, maxLines: 5 });
  return {
    tipo_documento: "factura",
    proveedor: "Hidalfarma",
    laboratorio: null,
    numero: after(lines, /^NÚMERO:/),
    fecha: date(after(lines, /^FECHA:/)),
    lineas,
    base_imponible_total: bases.length ? Math.round(bases.reduce((a, b) => a + b, 0) * 100) / 100 : null,
    total_factura: valueBelow(lines, /^TOTAL$/, { maxLines: 4 })[0] ?? null,
    notas: null,
  };
}

// ---------- Sisfarma ----------
// "673997 | Expositor Nordic Diamond ... | 1 | 2.179,52 | 10,00 | [dto] | 2.179,52"
function sisfarma(lines: Line[]): Invoice {
  const lineas: InvoiceLine[] = [];
  for (const l of lines) {
    const [art, desc, ...rest] = l.items;
    if (!art || !desc || !/^\d{5,7}$/.test(art.s) || art.x > 80) continue;
    const nums = rest.map((i) => num(i.s));
    if (nums.length < 4 || nums.some((n) => n == null)) continue;
    const [qty, precio, iva] = nums as number[];
    lineas.push({
      ...blank(),
      codigo_nacional: art.s,
      referencia_proveedor: art.s,
      descripcion: desc.s,
      cantidad: qty,
      precio_unitario: precio,
      iva_pct: iva,
      descuento_pct_1: nums.length >= 5 ? nums[3] : 0,
      importe_neto: nums[nums.length - 1],
    });
  }
  return {
    tipo_documento: "factura",
    proveedor: "Sisfarma",
    laboratorio: null,
    numero: after(lines, /^Nº FACTURA$/),
    fecha: date(after(lines, /^FECHA FACTURA$/)),
    lineas,
    base_imponible_total: valueBelow(lines, /^BASE\. IMP\.$/, { maxLines: 4 })[0] ?? null,
    total_factura: valueBelow(lines, /^TOTAL FACTURA$/, { maxLines: 4 })[0] ?? null,
    notas: null,
  };
}

export const PARSERS: Parser[] = [
  { name: "Logista Pharma · albarán", detect: (t) => /LOGISTA PHARMA/i.test(t) && /ALBAR[ÁA]N DE ENTREGA/i.test(t), parse: logistaAlbaran },
  { name: "Logista Pharma · factura", detect: (t) => /LOGISTA PHARMA/i.test(t) && /FACTURA/.test(t), parse: logistaFactura },
  { name: "Hidalfarma", detect: (t) => /HIDALPHARMA|hidalfarma\.com/i.test(t), parse: hidalfarma },
  { name: "Sisfarma", detect: (t) => /SIS FARMA|sis-farma\.com/i.test(t), parse: sisfarma },
];

export class UnknownSupplierError extends Error {}

export function parseInvoice(lines: Line[]): Invoice {
  const text = lines.map((l) => l.text).join("\n");
  if (text.replace(/\s/g, "").length < 50) {
    throw new UnknownSupplierError("Este PDF no tiene texto (es un escaneo o una foto). Añade las líneas a mano.");
  }
  const p = PARSERS.find((x) => x.detect(text));
  if (!p) throw new UnknownSupplierError("Proveedor no reconocido todavía. Añade las líneas a mano o pide que se añada su formato.");
  const inv = p.parse(lines, text);
  if (!inv.lineas.length) inv.notas = `Se ha reconocido ${p.name} pero no se ha encontrado ninguna línea de producto: revisa el documento.`;
  return inv;
}
