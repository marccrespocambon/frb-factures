import type { Invoice, InvoiceLine } from "../schema";
import { after, date, isNum, num, valueBelow, type Line } from "./lines";

// Lector «por columnas» para un proveedor concreto: se le dice en qué franja horizontal (x) cae cada
// columna de su tabla de productos y dónde salen número, fecha y base. Así cada proveedor tiene su
// lector exacto con muy poco código, y si cambia el formato basta con mover las franjas.

export type Field = "code" | "ref" | "desc" | "qty" | "free" | "price" | "bruto" | "dto" | "dtoEur" | "importe" | "iva" | "ivaAmt" | "re";

type Getter<T> = (lines: Line[], text: string) => T;
export type Lbl = RegExp | { re: RegExp; below?: boolean } | Getter<string | null>;
export type BaseSpec = { below: RegExp; sum?: boolean; maxLines?: number } | { after: RegExp } | Getter<number | null>;

export type TableCfg = {
  name: string;
  detect: (text: string) => boolean;
  proveedor: string;
  laboratorio?: string | null;
  tipo?: Invoice["tipo_documento"];
  /** Franjas [campo, desde x, hasta x): cada trozo de texto va al campo cuya franja contiene su centro. */
  cols: [Field, number, number][];
  /** El primer trozo de una fila de producto tiene que cumplir esto (p. ej. un código). */
  first?: RegExp;
  /** La descripción puede seguir en las líneas de debajo. */
  descCont?: boolean;
  /** Admite filas sin descripción (la pone luego `post`). */
  descOptional?: boolean;
  /** Ignora las filas cuya descripción cumpla esto. */
  skip?: RegExp;
  /** Los descuentos vienen en € (no en %). */
  dtoEur?: boolean;
  /** IVA cuando la tabla no lo trae por línea. */
  iva?: number;
  /** Letras de IVA de la tabla → %. */
  ivaLetters?: Record<string, number>;
  /** La cantidad incluye las unidades bonificadas (si no, se suman). */
  qtyIncludesFree?: boolean;
  /** El CN viene dentro de la descripción, p. ej. «(C.N.178207.6)». */
  cnInDesc?: RegExp;
  /** El código de la columna «ref» es el CN. */
  refIsCN?: boolean;
  numero?: Lbl;
  fecha?: Lbl;
  base?: BaseSpec;
  total?: BaseSpec;
  /** Retoca las líneas antes de leer (p. ej. PDFs con las letras separadas). */
  prep?: (lines: Line[]) => Line[];
  /** Ajustes finales propios del proveedor. */
  post?: (inv: Invoice, lines: Line[], text: string) => void;
};

function label(lines: Line[], text: string, l: Lbl | undefined): string | null {
  if (!l) return null;
  if (typeof l === "function") return l(lines, text);
  if (l instanceof RegExp) return after(lines, l) ?? after(lines, l, { below: true });
  return after(lines, l.re, { below: l.below });
}

export function sumOrTotal(vals: number[]) {
  if (!vals.length) return null;
  const last = vals[vals.length - 1];
  const rest = vals.slice(0, -1).reduce((a, b) => a + b, 0);
  if (vals.length === 1 || Math.abs(rest - last) < 0.03) return last;
  return Math.round(vals.reduce((a, b) => a + b, 0) * 100) / 100;
}

function amount(lines: Line[], text: string, b: BaseSpec | undefined): number | null {
  if (!b) return null;
  if (typeof b === "function") return b(lines, text);
  if ("after" in b) return num(after(lines, b.after));
  const vals = valueBelow(lines, b.below, { all: true, maxLines: b.maxLines ?? 6, last: true });
  return b.sum ? sumOrTotal(vals) : (vals[0] ?? null);
}

const snap = (d: number) => (Math.abs(d - Math.round(d)) < 0.1 ? Math.round(d) : Math.round(d * 100) / 100);

export function tableParser(cfg: TableCfg) {
  return {
    name: cfg.name,
    detect: cfg.detect,
    parse(lines0: Line[], text0: string): Invoice {
      const lines = cfg.prep ? cfg.prep(lines0) : lines0;
      const text = cfg.prep ? lines.map((l) => l.text).join("\n") : text0;
      const lineas: InvoiceLine[] = [];
      let lastAt: { page: number; y: number } | null = null;
      // Línea solo con descripción justo encima de una fila que no la trae (descripción en dos líneas
      // con los números centrados entre ellas).
      let loose: { page: number; y: number; desc: string } | null = null;
      const negs: InvoiceLine[] = [];
      for (const l of lines) {
        const f: Partial<Record<Field, string[]>> = {};
        for (const it of l.items) {
          const c = (it.x + it.x2) / 2;
          const col = cfg.cols.find(([, a, b]) => c >= a && c < b);
          if (col) (f[col[0]] ??= []).push(it.s);
        }
        const n = (k: Field) => (f[k] ?? []).map((s) => num(s)).filter((x): x is number => x != null);
        let desc = (f.desc ?? []).join(" ").replace(/\s+/g, " ").trim();
        // «3 EA (1/EA)»: la cantidad es el primer número.
        const qtyV = (f.qty ?? []).map((s) => num(s) ?? num(s.match(/^(\d+(?:[.,]\d+)?)\s/)?.[1])).filter((x): x is number => x != null);
        let qty = qtyV.at(-1) ?? null;
        const free = n("free")[0] ?? 0;
        const price = n("price")[0] ?? null;
        const bruto = n("bruto")[0] ?? null;
        const importe = n("importe").at(-1) ?? null;
        const okFirst = !cfg.first || cfg.first.test(l.items[0]?.s ?? "");
        if (!desc && loose && loose.page === l.page && loose.y - l.y < 10) desc = loose.desc;
        const isRow = okFirst && (qty != null || free > 0) && (cfg.descOptional || (desc.length >= 2 && /[A-Za-zÀ-ÿ]/.test(desc))) && (price != null || importe != null || bruto != null);

        if (!isRow) {
          // Continuación de la descripción en la línea de debajo.
          const prev = lineas.at(-1);
          const onlyDesc = l.items.every((it) => {
            const c = (it.x + it.x2) / 2;
            return cfg.cols.some(([k, a, b]) => k === "desc" && c >= a && c < b);
          });
          const noise = /LOTE|CADUC|^CAD\b|F\.?\s?CAD|ALBAR[AÁ]N|PEDIDO/i.test(desc);
          if (cfg.descCont && prev && lastAt && onlyDesc && desc && l.page === lastAt.page && lastAt.y - l.y < 14 && !noise) {
            prev.descripcion = `${prev.descripcion} ${desc}`.slice(0, 160);
            lastAt = { page: l.page, y: l.y };
          } else loose = onlyDesc && desc && !noise ? { page: l.page, y: l.y, desc } : null;
          continue;
        }
        loose = null;
        if (cfg.skip?.test(desc)) continue;
        qty ??= 0;
        // Abonos: cantidades e importes en negativo → se leen en positivo y se avisa.
        // num() da siempre positivo: el signo se mira en el texto («-1», «51,80-»).
        const minus = (k: Field) => (f[k] ?? []).some((x) => /^-\s?\d|\d-$/.test(x));
        const neg = minus("qty") || minus("importe") || minus("bruto");
        const gift = free > 0 ? free : 0;
        if (gift && !cfg.qtyIncludesFree) qty += gift;
        if (qty <= 0) continue;

        const code = (f.code ?? []).find((s) => /\d{6}/.test(s)) ?? null;
        const ref = (f.ref ?? []).join(" ").trim() || null;
        let cn = code;
        if (!cn && cfg.refIsCN && ref && /^\d{6,7}([.-]\d)?$/.test(ref)) cn = ref;
        if (!cn && cfg.cnInDesc) cn = desc.match(cfg.cnInDesc)?.[1] ?? null;

        const ivaS = f.iva?.[0];
        const ivaLetter = ivaS && /^[A-Z]$/.test(ivaS) ? cfg.ivaLetters?.[ivaS] : undefined;
        const line: InvoiceLine = {
          codigo_nacional: cn,
          referencia_proveedor: ref,
          descripcion: desc.slice(0, 160),
          cantidad: qty,
          precio_unitario: price,
          importe_bruto: gift || bruto == null ? null : neg ? Math.abs(bruto) : bruto,
          descuento_pct_1: null,
          descuento_pct_2: null,
          descuento_importe: null,
          importe_neto: importe == null ? null : neg ? Math.abs(importe) : importe,
          iva_pct: ivaLetter ?? (ivaS ? num(ivaS) : null) ?? cfg.iva ?? null,
          recargo_pct: n("re")[0] ?? null,
        };
        // IVA que solo viene como importe: se deduce de cuota / base.
        if (line.iva_pct == null && n("ivaAmt")[0] != null && importe) {
          const pct = (n("ivaAmt")[0] / importe) * 100;
          line.iva_pct = [0, 4, 10, 21].reduce((a, b) => (Math.abs(b - pct) < Math.abs(a - pct) ? b : a));
        }
        const dtos = n("dto").filter((d) => d > 0);
        if (cfg.dtoEur || f.dtoEur) {
          const e = [...n("dtoEur"), ...(cfg.dtoEur ? dtos : [])].reduce((a, b) => a + b, 0);
          if (e) {
            line.descuento_importe = e;
            // El % sale de descuento € / bruto: si no hay columna de bruto, precio × cantidad.
            if (line.importe_bruto == null && price != null) line.importe_bruto = Math.round(price * qty * 100) / 100;
          }
        } else if (dtos.length) {
          line.descuento_pct_1 = dtos[0];
          if (dtos.length > 1) line.descuento_pct_2 = snap((1 - dtos.slice(1).reduce((a, d) => a * (1 - d / 100), 1)) * 100);
        }
        if (gift) {
          // Unidades regaladas: X de cada N gratis como Dto %, y el descuento del laboratorio a Dto 2.
          const lab = line.descuento_pct_1;
          line.unidades_regalo = gift;
          line.descuento_pct_1 = Math.round((gift / qty) * 10000) / 100;
          line.descuento_pct_2 = lab ?? 0;
          line.descuento_importe = null;
        }
        if (neg) {
          negs.push(line);
          continue;
        }
        // Fila aparte con las unidades regaladas del mismo producto (descuento 100%).
        const p0 = lineas.at(-1);
        if (line.descuento_pct_1 === 100 && p0 && p0.descuento_pct_1 !== 100 && ((cn && p0.codigo_nacional === cn) || p0.descripcion === line.descripcion)) {
          const g = (p0.unidades_regalo ?? 0) + qty;
          const prevD = p0.descuento_pct_1 ?? 0;
          p0.cantidad += qty;
          p0.unidades_regalo = g;
          p0.descuento_pct_1 = Math.round((g / p0.cantidad) * 10000) / 100;
          if (prevD && !p0.descuento_pct_2) p0.descuento_pct_2 = prevD;
          p0.importe_bruto = null;
          p0.descuento_importe = null;
        } else lineas.push(line);
        lastAt = { page: l.page, y: l.y };
      }
      const inv: Invoice = {
        tipo_documento: cfg.tipo ?? "factura",
        proveedor: cfg.proveedor,
        laboratorio: cfg.laboratorio ?? null,
        numero: label(lines, text, cfg.numero),
        fecha: date(label(lines, text, cfg.fecha)),
        lineas,
        base_imponible_total: amount(lines, text, cfg.base),
        total_factura: amount(lines, text, cfg.total),
        notas: null,
      };
      if (negs.length && !lineas.length) {
        // Abono: todo en negativo → se lee en positivo y se avisa.
        inv.lineas = negs;
        if (inv.base_imponible_total != null) inv.base_imponible_total = Math.abs(inv.base_imponible_total);
        if (inv.total_factura != null) inv.total_factura = Math.abs(inv.total_factura);
        inv.notas = "Abono: en el PDF las cantidades e importes van en negativo.";
      } else if (negs.length) {
        // Devoluciones dentro de una factura: no se añaden, pero cuentan para cuadrar la base.
        const back = negs.reduce((a, l) => a + (l.importe_neto ?? (l.precio_unitario ?? 0) * l.cantidad), 0);
        inv.otros_cargos = Math.round(((inv.otros_cargos ?? 0) - back) * 100) / 100;
        inv.notas = `Incluye ${negs.length === 1 ? "una devolución" : `${negs.length} devoluciones`} (${negs.map((l) => l.descripcion).join(", ").slice(0, 120)}) que no se añaden.`;
      }
      cfg.post?.(inv, lines, text);
      return inv;
    },
  };
}

export { isNum };
