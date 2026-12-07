import type { Invoice, InvoiceLine } from "../schema";
import type { Item, Line } from "./lines";
import { num } from "./lines";
import { sumOrTotal, tableParser, type TableCfg } from "./table";

// Lectores propios de cada proveedor (tabla de productos por columnas). Las franjas x salen de sus
// facturas de ejemplo. Si un proveedor cambia el formato, se ajustan aquí.

const has = (...res: RegExp[]) => (t: string) => res.every((r) => r.test(t));
/** Número del trozo que va en la misma línea que la etiqueta, en la franja x indicada. */
const onLine = (re: RegExp, x0 = 0, x1 = 9999, from: "first" | "last" = "last") => (lines: Line[]) => {
  const ls = lines.filter((l) => re.test(l.text));
  const l = from === "last" ? ls.at(-1) : ls[0];
  const it = l?.items.find((i) => (i.x + i.x2) / 2 >= x0 && (i.x + i.x2) / 2 < x1 && num(i.s) != null);
  return it ? num(it.s) : null;
};
const textOnLine = (re: RegExp, x0 = 0, x1 = 9999) => (lines: Line[]) => {
  const l = lines.find((l) => re.test(l.text));
  return l?.items.find((i) => (i.x + i.x2) / 2 >= x0 && (i.x + i.x2) / 2 < x1)?.s ?? null;
};

/** Suma los números de una columna (franja x) en las líneas que siguen a una cabecera, hasta la primera sin número. */
const colSum = (header: RegExp, x0: number, x1: number, from: "first" | "last" = "last") => (lines: Line[]) => {
  const idx = lines.map((l, i) => (header.test(l.text) ? i : -1)).filter((i) => i >= 0);
  const i = from === "last" ? idx.at(-1) : idx[0];
  if (i == null) return null;
  const vals: number[] = [];
  let miss = 0;
  for (const l of lines.slice(i + 1, i + 10)) {
    const it = l.items.find((it) => (it.x + it.x2) / 2 >= x0 && (it.x + it.x2) / 2 < x1 && num(it.s) != null);
    if (!it) {
      if (vals.length && ++miss >= 2) break;
      continue;
    }
    miss = 0;
    vals.push(num(it.s)!);
  }
  // Si la última es el total de las anteriores, no se suma dos veces.
  return sumOrTotal(vals);
};

/** Número de la línea siguiente a la cabecera, en la franja x. */
const nextLine = (header: RegExp, x0: number, x1: number) => (lines: Line[]) => {
  const i = lines.findLastIndex((l) => header.test(l.text));
  const l = i >= 0 ? lines[i + 1] : undefined;
  const it = l?.items.find((it) => (it.x + it.x2) / 2 >= x0 && (it.x + it.x2) / 2 < x1 && num(it.s) != null);
  return it ? num(it.s) : null;
};

/** Texto de la línea siguiente a la cabecera, en la franja x. */
const nextText = (header: RegExp, x0: number, x1: number, skip = 1) => (lines: Line[]) => {
  const i = lines.findIndex((l) => header.test(l.text));
  const l = i >= 0 ? lines[i + skip] : undefined;
  return l?.items.find((it) => (it.x + it.x2) / 2 >= x0 && (it.x + it.x2) / 2 < x1)?.s ?? null;
};
/** Importe que sigue a una etiqueta dentro del texto de la línea («Precio Total 452,14 EUR»). */
const inText = (re: RegExp) => (lines: Line[]) => {
  for (const l of [...lines].reverse()) {
    const m = l.text.match(re);
    if (m) return num(m[1]);
  }
  return null;
};
/** Descuento % que sale solo, en la línea de debajo del producto (franja x). */
const dtoBelow = (x0: number, x1: number, isRow: (l: Line) => boolean) => (inv: Invoice, lines: Line[]) => {
  let i = -1;
  for (const l of lines) {
    if (isRow(l)) i++;
    else if (inv.lineas[i] && l.items.length === 1 && (l.items[0].x + l.items[0].x2) / 2 >= x0 && (l.items[0].x + l.items[0].x2) / 2 < x1) {
      const d = num(l.items[0].s);
      if (d != null && d > 0 && d <= 100 && inv.lineas[i].descuento_pct_1 == null) inv.lineas[i].descuento_pct_1 = d;
    }
  }
};

/** IVA por código «(1)», «(2)»… de la tabla de impuestos (código en franja cx, % en franja px). */
const ivaByCode = (cx: [number, number], px: [number, number], isRow: (l: Line) => boolean) => (inv: Invoice, lines: Line[]) => {
  const inB = (it: { x: number; x2: number }, [a, b]: [number, number]) => (it.x + it.x2) / 2 >= a && (it.x + it.x2) / 2 < b;
  const map = new Map<string, number>();
  for (const l of lines) {
    if (isRow(l)) continue;
    const c = l.items.find((it) => /^\(\d\)$/.test(it.s));
    const p = l.items.find((it) => inB(it, px) && num(it.s) != null);
    if (c && p) map.set(c.s, num(p.s)!);
  }
  let i = -1;
  for (const l of lines) {
    if (!isRow(l)) continue;
    i++;
    const c = l.items.find((it) => inB(it, cx) && /^\(\d\)$/.test(it.s));
    if (c && inv.lineas[i] && map.has(c.s)) inv.lineas[i].iva_pct = map.get(c.s)!;
  }
};

/** Descuento global al pie (rappel…): importes negativos entre dos marcas, como % de la suma de líneas. */
const globalDto = (from: RegExp, to: RegExp, x0: number) => (inv: Invoice, lines: Line[]) => {
  const i = lines.findLastIndex((l) => from.test(l.text));
  if (i < 0) return;
  const sum = inv.lineas.reduce((a, l) => a + (l.importe_neto ?? 0), 0);
  let eur = 0;
  for (const l of lines.slice(i + 1)) {
    if (to.test(l.text)) break;
    const it = l.items.find((it) => it.x >= x0 && /^-\s?[\d.,]+(\s*(EUR|€))?$|^[\d.,]+-(\s*(EUR|€))?$/.test(it.s));
    if (it) eur += num(it.s.replace(/EUR|€/g, "")) ?? 0;
  }
  if (!eur || !sum) return;
  const pct = Math.round((eur / sum) * 10000) / 100;
  for (const l of inv.lineas) {
    if (l.descuento_pct_1) l.descuento_pct_2 = pct;
    else l.descuento_pct_1 = pct;
    l.importe_neto = null;
  }
};

/** Suma el número de todas las líneas con esa etiqueta (PDF con varias facturas). */
const sumAll = (lines: Line[], re: RegExp, x0: number) => {
  const v = lines.filter((l) => re.test(l.text)).map((l) => num(l.items.find((it) => it.x >= x0 && num(it.s) != null)?.s));
  return v.length ? Math.round(v.reduce((a: number, b) => a + (b ?? 0), 0) * 100) / 100 : null;
};

/** Filas a precio 0 del mismo producto (en cualquier parte de la factura) = unidades regaladas. */
function mergeFreeRows(inv: Invoice) {
  const isFree = (l: InvoiceLine) => (!l.precio_unitario && !l.importe_neto) || l.descuento_pct_1 === 100 || (l.unidades_regalo ?? 0) >= l.cantidad;
  const free = inv.lineas.filter(isFree);
  for (const g of free) {
    const p = inv.lineas.find((l) => l !== g && !isFree(l) && (l.precio_unitario ?? 0) > 0 && ((g.codigo_nacional && l.codigo_nacional === g.codigo_nacional) || l.descripcion === g.descripcion));
    if (!p) continue;
    const lab = p.unidades_regalo ? p.descuento_pct_2 : p.descuento_pct_1;
    p.cantidad += g.cantidad;
    p.unidades_regalo = (p.unidades_regalo ?? 0) + g.cantidad;
    p.descuento_pct_1 = Math.round((p.unidades_regalo / p.cantidad) * 10000) / 100;
    p.descuento_pct_2 = lab ?? 0;
    p.importe_bruto = null;
    p.descuento_importe = null;
    inv.lineas.splice(inv.lineas.indexOf(g), 1);
  }
}

/** Suma los importes (franja x) de las líneas entre dos marcas: portes, costes logísticos… */
const otherCharges = (from: RegExp, to: RegExp, x0: number, x1: number) => (inv: Invoice, lines: Line[]) => {
  const i = lines.findIndex((l) => from.test(l.text));
  if (i < 0) return;
  let sum = 0;
  for (const l of lines.slice(i + 1)) {
    if (to.test(l.text)) break;
    const it = l.items.find((it) => (it.x + it.x2) / 2 >= x0 && (it.x + it.x2) / 2 < x1 && num(it.s) != null);
    if (it) sum += num(it.s)!;
  }
  if (sum) inv.otros_cargos = Math.round(((inv.otros_cargos ?? 0) + sum) * 100) / 100;
};

/** PDFs con las letras separadas («R i n a s t e l», «2 | 0 | 4…»): se juntan otra vez. */
function despace(lines: Line[]): Line[] {
  return lines.map((l) => {
    const items = l.items
      .map((it) => (/^(\S )+\S$/.test(it.s) ? { ...it, s: it.s.replace(/ /g, "") } : { ...it }))
      .reduce<typeof l.items>((acc, it) => {
        const prev = acc.at(-1);
        if (prev && it.x - prev.x2 < 3.6 && it.x - prev.x2 > -1 && (/^[\d.,-]$/.test(it.s) || /^[\d.,-]+$/.test(prev.s + it.s))) {
          prev.s += it.s;
          prev.x2 = it.x2;
        } else acc.push(it);
        return acc;
      }, []);
    return { ...l, items, text: items.map((i) => i.s).join(" ") };
  });
}

/** Decimales con punto («2.471» = 2,471 €): se pasan a coma para no leerlos como miles. */
const dotDecimals = (lines: Line[]): Line[] =>
  lines.map((l) => {
    const items = l.items.map((it) => ({ ...it, s: it.s.replace(/^(-?\d+)\.(\d+)$/, "$1,$2") }));
    return { ...l, items, text: items.map((i) => i.s).join(" ") };
  });

/** Drasanvi: «FACTURA Nº: 2026/2026050025» o «ABONO Nº  2026203769». */
const drasanviNum = (lines: Line[]) => {
  const l = lines.find((l) => /^(FACTURA|ABONO) Nº/.test(l.text));
  return l?.text.match(/(\d{8,})\s*$/)?.[1] ?? null;
};
/** Drasanvi: la fecha va junto a «Fecha:» en la columna derecha («21 de septiembre de 2026»). */
const drasanviFecha = (lines: Line[]) => {
  for (const l of lines) {
    const k = l.items.findIndex((it) => it.s === "Fecha:" && it.x > 250);
    if (k >= 0) return l.items[k + 1]?.s ?? null;
  }
  return null;
};

/** Suavinex: importe del pie con «EUR» detrás («0,00 EUR»). */
const suavinexEur = (lines: Line[], re: RegExp) => {
  const l = lines.findLast((l) => re.test(l.text));
  const it = l?.items.find((it) => it.x > 480);
  return it ? num(it.s.replace(/\s*EUR$/, "")) : null;
};

/** Expanscience: la descripción va partida en la línea de encima (con «21,00% (IVA)») y la de debajo (con «5,20% (R.E.)»). Se juntan en la fila del código. */
function expansciencePrep(lines: Line[]): Line[] {
  const isRow = (l: Line) => /^(ES|ESM)?\d{6,}$/.test(l.items[0]?.s ?? "") && (l.items[0]?.x ?? 99) < 60 && /\bUND\b/.test(l.text);
  const near = (a: Line | undefined, b: Line) => a && a.page === b.page && Math.abs(a.y - b.y) <= 6 && !isRow(a);
  const used = new Set<Line>();
  const out: Line[] = [];
  lines.forEach((l, i) => {
    if (!isRow(l)) return;
    const up = near(lines[i - 1], l) ? lines[i - 1] : undefined;
    const down = near(lines[i + 1], l) ? lines[i + 1] : undefined;
    if (up) used.add(up);
    if (down) used.add(down);
    const inDesc = (it: Item) => it.x >= 100 && it.x < 235;
    const desc = [up, l, down].flatMap((x) => x?.items.filter(inDesc) ?? []).map((it) => it.s).join(" ");
    const iva = up?.items.find((it) => /\(IVA\)/.test(it.s)) ?? l.items.find((it) => /\(IVA\)/.test(it.s));
    const re = down?.items.find((it) => /\(R\.E\.\)/.test(it.s)) ?? l.items.find((it) => /\(R\.E\.\)/.test(it.s));
    const items: Item[] = [
      ...l.items.filter((it) => !inDesc(it) && !/\((IVA|R\.E\.)\)/.test(it.s)),
      { s: desc, x: 120, x2: 200, y: l.y },
      ...(iva ? [{ s: iva.s.replace(/%.*/, ""), x: 410, x2: 440, y: l.y }] : []),
      ...(re ? [{ s: re.s.replace(/%.*/, ""), x: 600, x2: 630, y: l.y }] : []),
    ].sort((a, b) => a.x - b.x);
    out[i] = { ...l, items, text: items.map((it) => it.s).join(" ") };
  });
  return lines.filter((l) => !used.has(l)).map((l) => out[lines.indexOf(l)] ?? l);
}

const CFGS: TableCfg[] = [
  {
    name: "Abbott",
    detect: has(/Abbott Laboratories/i),
    proveedor: "Abbott",
    laboratorio: "Abbott",
    cols: [
      ["ref", 50, 150],
      ["desc", 150, 355],
      ["qty", 355, 430],
      ["price", 430, 500],
      ["importe", 500, 550],
      ["iva", 550, 600],
    ],
    first: /^\d{1,3}$/,
    numero: /^Nº Factura$/,
    fecha: (lines) => lines.find((l) => /Fecha de documento/.test(l.text))?.text ?? null,
    base: { after: /^Total antes de Impuestos/ },
    total: (lines) => onLine(/^Total$/, 500)(lines),
    // Debajo de cada producto: «Precio:85.92€ Descuento:25%» (bruto de la línea) y «Código nacional 193187.0».
    post(inv, lines) {
      let i = -1;
      for (const l of lines) {
        if (/^\d{1,3}$/.test(l.items[0]?.s ?? "") && l.items.length >= 5) i++;
        const cur = inv.lineas[i];
        if (!cur) continue;
        const pm = l.text.match(/Precio:\s*([\d.,]+)\s*€\s*Descuento:\s*([\d.,]+)\s*%/);
        if (pm) {
          const gross = Number(pm[1].replace(",", "."));
          cur.precio_unitario = Math.round((gross / cur.cantidad) * 10000) / 10000;
          cur.descuento_pct_1 = num(pm[2]);
        }
        const cn = l.text.match(/C[óo]digo nacional\s+(\d{6}[.-]?\d?)/i);
        if (cn) cur.codigo_nacional = cn[1];
        const re = l.items.find((it) => it.x > 550 && /%$/.test(it.s));
        if (re && l.items.length <= 3 && /EAN/.test(l.text)) cur.recargo_pct = num(re.s);
      }
    },
  },
  {
    name: "Actibios",
    detect: has(/Actibios/i),
    proveedor: "Actibios",
    cols: [
      ["ref", 0, 80],
      ["desc", 80, 305],
      ["qty", 305, 335],
      ["price", 335, 372],
      ["bruto", 372, 410],
      ["dto", 410, 455],
      ["importe", 455, 500],
      ["ivaAmt", 500, 540],
    ],
    first: /^\d{6,8}$/,
    descCont: true,
    numero: { re: /^Factura$/, below: true },
    fecha: { re: /^Fecha factura$/, below: true },
    base: (lines) => onLine(/^Total factura/, 200, 300)(lines),
    total: (lines) => onLine(/^Total factura/, 100, 200)(lines),
    post: otherCharges(/^Otros conceptos/, /^Notas|^Condiciones/, 455, 500),
  },
  {
    name: "Alter",
    detect: has(/Alter Farmacia/i),
    proveedor: "Alter",
    laboratorio: "Alter",
    cols: [
      ["code", 0, 70],
      ["ref", 70, 105],
      ["desc", 105, 280],
      ["iva", 280, 310],
      ["qty", 310, 360],
      ["price", 360, 410],
      ["bruto", 410, 460],
      ["dtoEur", 460, 520],
      ["importe", 520, 600],
    ],
    first: /^\d{6,8}$/,
    refIsCN: true,
    descCont: true,
    numero: { re: /^FACTURA$/ },
    fecha: { re: /^Fecha$/ },
    base: colSum(/BASE IMPONIBLE/, 320, 380),
    total: { after: /^TOTAL FACTURA/ },
    post(inv) {
      // La columna «Artículo» es su código; el CN es la segunda.
      for (const l of inv.lineas) if (l.referencia_proveedor && /^\d{6}$/.test(l.referencia_proveedor)) {
        l.codigo_nacional = l.referencia_proveedor;
      }
    },
  },
  {
    name: "Almirall",
    detect: has(/www\.almirall\.com|Almirall, S\.A\./i),
    proveedor: "Almirall",
    laboratorio: "Almirall",
    prep: despace,
    cols: [
      ["code", 10, 78],
      ["desc", 78, 295],
      ["iva", 295, 345],
      ["qty", 345, 400],
      ["price", 400, 470],
      ["bruto", 470, 560],
    ],
    first: /^\d{6,13}$/,
    descCont: false,
    numero: (lines) => lines.map((l) => l.text.match(/Nº Factura:\s*(\d+)/)?.[1]).find(Boolean) ?? null,
    fecha: (lines) => lines.find((l) => /^Barcelona,/.test(l.text))?.text.replace(/^Barcelona,\s*/, "").replace(/(\d) (?=\d)/g, "$1") ?? null,
    base: (lines) => onLine(/^Subtotal/, 470)(lines),
    total: (lines) => onLine(/Cuenta/, 470)(lines),
    post(inv, lines) {
      // Debajo de cada producto: «35 % Descuento por volumen de compras … 28,07 EUR».
      let i = -1;
      for (const l of lines) {
        if (/^\d{6,13}$/.test(l.items[0]?.s ?? "") && l.items.length >= 5) i++;
        const cur = inv.lineas[i];
        if (!cur) continue;
        const m = l.text.match(/^([\d,]+)\s*%\s*Descuento/);
        if (m) {
          const eur = num(l.items.filter((it) => it.x > 470).map((it) => it.s).find((s) => num(s) != null));
          cur.descuento_pct_1 = (cur.descuento_pct_1 ?? 0) ? cur.descuento_pct_1 : num(m[1]);
          if (eur != null) cur.importe_neto = Math.round((Math.abs(cur.importe_bruto ?? 0) - Math.abs(eur)) * 100) / 100;
        }
      }
      // Descuento global por volumen (p. ej. «RX'S - FINANCIADOS SNS 83,64») entre «Total» y «Subtotal».
      const ti = lines.findIndex((l) => /^Total\b/.test(l.text) && /UN/.test(l.text));
      const si = lines.findIndex((l, k) => k > ti && /^Subtotal/.test(l.text));
      if (ti >= 0 && si > ti) {
        const tot = Math.abs(onLine(/^Total\b/, 470, 9999, "first")(lines.slice(ti, ti + 1)) ?? 0);
        let eur = 0;
        for (const l of lines.slice(ti + 1, si)) {
          const it = l.items.find((it) => it.x > 470 && num(it.s) != null);
          if (it) eur += Math.abs(num(it.s)!);
        }
        if (tot && eur) {
          const pct = Math.round((eur / tot) * 10000) / 100;
          for (const l of inv.lineas) {
            if (l.descuento_pct_1) l.descuento_pct_2 = pct;
            else l.descuento_pct_1 = pct;
            l.importe_neto = null;
          }
        }
      }
      // Abonos («Factura Rectificativa Negativa»): importes en positivo, avisando.
      if (/Rectificativa/i.test(lines.map((l) => l.text).join(" "))) {
        for (const l of inv.lineas) {
          l.cantidad = Math.abs(l.cantidad);
          if (l.importe_bruto != null) l.importe_bruto = Math.abs(l.importe_bruto);
        }
        if (inv.base_imponible_total != null) inv.base_imponible_total = Math.abs(inv.base_imponible_total);
        if (inv.total_factura != null) inv.total_factura = Math.abs(inv.total_factura);
        inv.notas = "Factura rectificativa (abono): los importes son en negativo en el PDF.";
      }
      for (const l of inv.lineas) if (l.codigo_nacional && l.codigo_nacional.length > 7) l.codigo_nacional = null;
    },
  },
  {
    name: "Aquablue",
    detect: has(/AQUABLUE PREMIUM WATER/i),
    proveedor: "Aquablue",
    cols: [
      ["ref", 0, 45],
      ["desc", 45, 185],
      ["qty", 185, 200],
      ["price", 200, 270],
      ["dto", 270, 350],
      ["importe", 440, 520],
    ],
    first: /^\d{6,10}$/,
    iva: 21,
    numero: { re: /^N\. FACTURA/, below: true },
    fecha: { re: /^FECHA FACTURA/, below: true },
    base: (lines) => onLine(/TOTAL \(EUR\)/, 310, 360)(lines),
    total: (lines) => onLine(/TOTAL \(EUR\)/, 540)(lines),
  },
  {
    name: "Arkopharma",
    detect: has(/ARKOPHARMA LABORATORIOS/i),
    proveedor: "Arkopharma",
    laboratorio: "Arkopharma",
    cols: [
      ["code", 0, 60],
      ["desc", 60, 265],
      ["qty", 280, 325],
      ["free", 362, 398],
      ["dto", 398, 440],
      ["price", 440, 500],
      ["importe", 500, 560],
      ["iva", 560, 600],
    ],
    first: /^[A-Z]{0,3}\d{4,7}$/,
    qtyIncludesFree: true,
    numero: { re: /^Nº FACTURA/, below: true },
    fecha: { re: /^FECHA FACTURA/, below: true },
    base: colSum(/^IMPONIBLE/, 150, 200),
    total: colSum(/^IMPONIBLE/, 500, 560),
  },
  {
    name: "Bayer",
    detect: has(/Bayer Hispania/i),
    proveedor: "Bayer",
    laboratorio: "Bayer",
    cols: [
      ["ref", 75, 115],
      ["desc", 115, 265],
      ["qty", 265, 300],
      ["price", 300, 345],
      ["bruto", 345, 385],
    ],
    first: /^\d{2,4}$/,
    descCont: true,
    numero: /^No\.:/,
    fecha: /^Fecha Factura:/,
    base: (lines) => onLine(/^Sub-Total/, 500)(lines),
    total: (lines) => onLine(/^Total \(EUR\)/, 500)(lines),
    // Debajo de cada producto: «DESCUENTO POR VOLUMEN -19,00% -10,31», «DESCUENTO COMERCIAL -5,00% -2,71» (sobre
    // el bruto, se suman), y las líneas «IVA 4,00%» / «IVA 0,50%» (recargo).
    post(inv, lines) {
      let i = -1;
      for (const l of lines) {
        if (/^\d{2,4}$/.test(l.items[0]?.s ?? "") && /\d\s*PI\b/.test(l.text)) i++;
        const cur = inv.lineas[i];
        if (!cur) continue;
        const d = l.text.match(/DESCUENTO[^-]*-([\d,]+)%/);
        if (d) cur.descuento_pct_1 = Math.round(((cur.descuento_pct_1 ?? 0) + num(d[1])!) * 100) / 100;
        const v = l.text.match(/^IVA\s+([\d,]+)%$/);
        if (v) {
          const p = num(v[1])!;
          if ([4, 10, 21].includes(p)) cur.iva_pct = p;
          else if ([0.5, 1.4, 5.2].includes(p)) cur.recargo_pct = p;
        }
      }
      for (const l of inv.lineas) l.descripcion = l.descripcion.replace(/\s*ES\/PT$/, "");
    },
  },
  {
    name: "Beiersdorf",
    detect: has(/Beiersdorf S\.A/i),
    proveedor: "Beiersdorf",
    laboratorio: "Beiersdorf",
    cols: [
      ["ref", 0, 95],
      ["desc", 95, 330],
      ["qty", 450, 490],
      ["price", 490, 530],
      ["dto", 530, 700],
      ["importe", 700, 770],
      ["iva", 770, 800],
    ],
    first: /^\d{5}-\d{5}-\d{2}$/,
    numero: (lines) => lines[lines.findIndex((l) => /^FACTURA \/ FECHA/.test(l.text)) + 1]?.items[0]?.s ?? null,
    fecha: (lines) => lines[lines.findIndex((l) => /^FACTURA \/ FECHA/.test(l.text)) + 2]?.items[0]?.s ?? null,
    base: nextLine(/BASE IMPONIBLE - EUR$/, 700, 800),
    total: nextLine(/^TOTAL FACTURA - EUR/, 700, 800),
    // El CN va en la línea de debajo del artículo («211639.9»).
    post(inv, lines) {
      let i = -1;
      for (const l of lines) {
        if (/^\d{5}-\d{5}-\d{2}$/.test(l.items[0]?.s ?? "")) i++;
        else if (inv.lineas[i] && l.items.length === 1 && /^\d{6}\.\d$/.test(l.items[0].s)) inv.lineas[i].codigo_nacional = l.items[0].s;
      }
    },
  },
  {
    name: "Bionet",
    detect: has(/BIONET|CENTAURO VETERINARIA/i),
    proveedor: "Bionet",
    cols: [
      ["ref", 0, 70],
      ["desc", 70, 270],
      ["qty", 270, 315],
      ["price", 360, 405],
      ["dto", 405, 480],
      ["importe", 480, 520],
      ["iva", 520, 560],
    ],
    first: /^\d{5,8}$/,
    numero: /^NºDoc\.:/,
    fecha: textOnLine(/^NºDoc\.:/, 380, 450),
    base: colSum(/^Base Imposable/, 60, 130),
    total: colSum(/^Base Imposable/, 440, 520),
    // No cobran recargo de equivalencia (columna %RE a 0).
    post(inv, lines) {
      const re = nextLine(/^Base Imposable/, 300, 330)(lines);
      if (re === 0) for (const l of inv.lineas) l.recargo_pct = 0;
    },
  },
  {
    name: "Bit Computer",
    detect: has(/Bit Computer Servicios/i),
    proveedor: "Bit Computer",
    cols: [
      ["ref", 0, 80],
      ["desc", 80, 330],
      ["qty", 330, 400],
      ["price", 400, 460],
      ["dto", 460, 500],
      ["importe", 500, 600],
    ],
    first: /^\w{3,}$/,
    iva: 21,
    numero: nextText(/^Fecha Factura Cliente/, 90, 140),
    fecha: nextText(/^Fecha Factura Cliente/, 20, 80),
    base: nextLine(/^Base imponible/, 30, 80),
    total: nextLine(/^Base imponible/, 490, 540),
  },
  {
    name: "Boiron",
    detect: has(/BOIRON SOCIEDAD IBERICA/i),
    proveedor: "Boiron",
    laboratorio: "Boiron",
    cols: [
      ["desc", 20, 290],
      ["qty", 290, 330],
      ["price", 330, 380],
      ["dto", 380, 415],
      ["importe", 415, 460],
      ["iva", 460, 495],
      ["re", 495, 540],
    ],
    cnInDesc: /C\.N\.\s*(\d{6}\.?\d)/,
    numero: (lines) => lines.map((l) => l.text.match(/^(RI\d+) de /)?.[1]).find(Boolean) ?? null,
    fecha: (lines) => lines.map((l) => l.text.match(/^RI\d+ de (\S+)/)?.[1]).find(Boolean) ?? null,
    base: inText(/Precio Total\s+([\d.,]+)/),
    total: inText(/^TOTAL\s+([\d.,]+)/),
    post(inv, lines) {
      dtoBelow(380, 415, (l) => l.items.length >= 5 && l.items.some((it) => it.x > 290 && it.x < 330 && /^\d+$/.test(it.s)))(inv, lines);
      for (const l of inv.lineas) l.descripcion = l.descripcion.replace(/\s*\(C\.N\.[^)]*\)/, "");
    },
  },
  {
    name: "Bon Preu",
    detect: has(/BON PREU SAU/i),
    proveedor: "Bon Preu",
    cols: [
      ["ref", 175, 210],
      ["desc", 210, 410],
      ["qty", 410, 450],
      // El precio sale redondeado: el PVL se saca de importe / cantidad.
      ["iva", 490, 520],
      ["importe", 520, 600],
    ],
    first: /^\d+$/,
    descCont: true,
    skip: /^TOTAL TARGETA/,
    numero: nextText(/^Núm\. intern factura/, 20, 110),
    fecha: nextText(/^Núm\. intern factura/, 110, 200),
    base: colSum(/^Descripció impost/, 400, 460),
    total: (lines) => onLine(/^Total factura/, 500)(lines),
    post(inv) {
      for (const l of inv.lineas) l.descripcion = l.descripcion.replace(/^\/+/, "").replace(/\s*\/$/, "");
    },
  },
  {
    name: "Brill",
    detect: has(/BRILL PHARMA/i),
    proveedor: "Brill Pharma",
    laboratorio: "Brill Pharma",
    cols: [
      ["code", 0, 70],
      ["desc", 70, 235],
      ["qty", 235, 275],
      ["price", 275, 310],
      ["dto", 310, 390],
      ["iva", 430, 470],
      ["re", 470, 505],
      ["importe", 505, 560],
    ],
    first: /^\d{6,7}$/,
    numero: textOnLine(/Nº Factura/, 310, 400),
    fecha: textOnLine(/Nº Factura/, 460, 530),
    base: (lines) => onLine(/^Subtotal/, 200, 260)(lines),
    total: (lines) => onLine(/^TOTAL FACTURA/, 500)(lines),
  },
  {
    name: "Cantabria Labs",
    detect: has(/Industrial Farmacéutica Cantabria/i),
    proveedor: "Cantabria Labs",
    laboratorio: "Cantabria Labs",
    cols: [
      ["code", 0, 80],
      ["desc", 80, 330],
      ["qty", 330, 360],
      ["price", 360, 410],
      ["bruto", 410, 465],
      ["dto", 465, 520],
      ["importe", 520, 565],
    ],
    first: /^\d[\w.]{4,}$/,
    numero: nextText(/^(FACTURA|ABONO) Nº/, 20, 100),
    fecha: nextText(/^(FACTURA|ABONO) Nº/, 170, 240),
    base: colSum(/^TOTAL BRUTO/, 210, 260),
    total: (lines) => onLine(/EUR$/, 500)(lines),
    post: ivaByCode([560, 600], [280, 320], (l) => /^\d[\w.]{4,}$/.test(l.items[0]?.s ?? "") && l.items.some((it) => it.x > 560 && /^\(\d\)$/.test(it.s))),
  },
  {
    name: "Carbó Vital",
    detect: has(/CARBÓ VITAL S\.L/i),
    proveedor: "Carbó Vital",
    cols: [
      ["ref", 0, 50],
      ["desc", 50, 270],
      ["qty", 270, 310],
      ["free", 310, 350],
      ["price", 350, 390],
      ["dto", 390, 430],
      ["iva", 470, 505],
      ["importe", 505, 570],
    ],
    refIsCN: true,
    numero: (lines) => onLine(/^Factura:/, 470, 520, "first")(lines)?.toString().padStart(8, "0") ?? null,
    fecha: textOnLine(/^Fecha:/, 470, 540),
    base: colSum(/^Total Bruto/, 170, 230),
    total: colSum(/^Total Bruto/, 480, 520),
  },
  {
    name: "Caudalie",
    detect: has(/CAUDALIE SPAIN/i),
    proveedor: "Caudalie",
    laboratorio: "Caudalie",
    cols: [
      ["ref", 0, 75],
      ["desc", 75, 300],
      ["qty", 300, 335],
      ["price", 335, 370],
      ["dto", 370, 410],
      ["importe", 455, 485],
      ["iva", 485, 520],
      ["re", 520, 570],
    ],
    first: /^[A-Z0-9]{3,8}$/,
    numero: nextText(/^Factura n°/, 30, 100),
    fecha: nextText(/^Factura n°/, 110, 160),
    base: colSum(/^Base IVA/, 40, 110),
    total: nextLine(/Importe total$/, 520, 580),
  },
  {
    name: "CS&M",
    detect: has(/Control de Sistemas i Microinform/i),
    proveedor: "CS&M (Control de Sistemas i Microinformàtica)",
    cols: [
      ["desc", 0, 270],
      ["qty", 270, 310],
      ["price", 310, 380],
      ["dto", 380, 420],
      ["importe", 500, 600],
    ],
    first: /^-\s/,
    descCont: true,
    iva: 21,
    numero: textOnLine(/^Nº de Factura/, 480, 600),
    fecha: textOnLine(/^Fecha\s+\d/, 480, 600),
    base: onLine(/^Base Imponible/, 500, 600),
    total: inText(/Total Factura\s+([\d.,]+)/),
    // Servicios informáticos: sin recargo de equivalencia.
    post(inv) {
      for (const l of inv.lineas) {
        l.descripcion = l.descripcion.replace(/^-\s*/, "");
        l.recargo_pct = 0;
      }
      inv.notas = "Servicios informáticos (no son productos de venta).";
    },
  },
  {
    name: "Dentaid",
    detect: has(/DENTAID, S\.L/i),
    proveedor: "Dentaid",
    cols: [
      ["ref", 0, 45],
      ["code", 45, 95],
      ["desc", 95, 320],
      ["qty", 320, 350],
      ["dto", 350, 395],
      ["price", 395, 460],
      ["bruto", 460, 520],
      ["importe", 520, 600],
    ],
    first: /^\d{4,8}$/,
    numero: nextText(/^(FACTURA|ABONO)\s+FECHA/, 300, 380),
    fecha: nextText(/^(FACTURA|ABONO)\s+FECHA/, 385, 460),
    base: nextLine(/^TOTAL BRUTO/, 170, 230),
    total: (lines) => {
      const i = lines.findLastIndex((l) => /^TOTAL BRUTO/.test(l.text));
      const it = lines[i + 1]?.items.find((it) => it.x > 480);
      return num(it?.s.replace(/\s*EUR$/, "") ?? null);
    },
    // IVA y recargo, del pie («21,00 11,00 5,20 2,72»).
    post(inv, lines, text) {
      const iva = nextLine(/^TOTAL BRUTO/, 240, 290)(lines);
      const re = nextLine(/^TOTAL BRUTO/, 375, 420)(lines);
      for (const l of inv.lineas) {
        if (iva != null) l.iva_pct = iva;
        if (re != null) l.recargo_pct = re;
      }
      if (/^ABONO\s+FECHA/m.test(text)) inv.notas = "Abono de Dentaid: son productos devueltos, no compras.";
    },
  },
  {
    name: "Dermofarm",
    detect: has(/DERMOFARM, S\.A/i),
    proveedor: "Dermofarm",
    laboratorio: "Dermofarm",
    cols: [
      ["code", 75, 115],
      ["ref", 115, 160],
      ["desc", 160, 380],
      ["price", 380, 415],
      ["iva", 415, 445],
      ["dto", 445, 475],
      ["qty", 475, 520],
      ["importe", 520, 580],
    ],
    first: /^\d{8,14}$/,
    numero: textOnLine(/^Nº:/, 40, 120),
    fecha: textOnLine(/^Fecha:/, 40, 110),
    base: (lines) => onLine(/^Importe total:/, 500)(lines),
    total: (lines) => onLine(/Total impuestos incluidos/, 500)(lines),
    post(inv, lines) {
      const re = lines.find((l) => /^RGO\.E/.test(l.text))?.items[1]?.s;
      if (re && inv.lineas.length === 1) inv.lineas[0].recargo_pct = num(re);
    },
  },
  {
    name: "Disfaro",
    detect: has(/D\s?I\s?S\s?F\s?A\s?R\s?O\s?,\s?S\s?\.\s?L|disfaro\.com/i),
    proveedor: "Disfaro",
    cols: [
      ["desc", 150, 420],
      ["qty", 110, 150],
      ["price", 420, 470],
      ["iva", 470, 500],
      ["importe", 520, 580],
    ],
    skip: /^REVISTA/,
    numero: (lines) => lines.map((l) => l.text.match(/FACTURA NÚM\s+(F\s?\/\s?\d+)/)?.[1]).find(Boolean)?.replace(/\s/g, "") ?? null,
    fecha: textOnLine(/^FACTURA NÚM/, 210, 280),
    base: (lines) => onLine(/^Suma Línies/, 500)(lines),
    total: nextLine(/TOTAL FACTURA$/, 500, 580),
  },
  {
    name: "Drasanvi",
    detect: (t) => /drasanvi\.com/i.test(t) && /^FACTURA Nº/m.test(t),
    proveedor: "Drasanvi",
    cols: [
      ["ref", 0, 70],
      ["desc", 70, 340],
      ["qty", 340, 400],
      ["price", 400, 427],
      ["dto", 427, 491],
      ["iva", 491, 528],
      ["importe", 528, 600],
    ],
    first: /^\d{8,11}$/,
    numero: drasanviNum,
    fecha: drasanviFecha,
    base: onLine(/^Base Imponible:/, 520, 600),
    total: onLine(/^Importe Total:/, 520, 600),
    post: (inv) => mergeFreeRows(inv),
  },
  {
    name: "Drasanvi abono",
    detect: (t) => /drasanvi\.com/i.test(t) && /^ABONO Nº/m.test(t),
    proveedor: "Drasanvi",
    cols: [
      ["ref", 0, 90],
      ["desc", 90, 290],
      ["qty", 290, 345],
      ["price", 345, 400],
      ["dto", 400, 500],
      ["iva", 500, 540],
      ["importe", 540, 600],
    ],
    first: /^\d{8,11}$/,
    numero: drasanviNum,
    fecha: drasanviFecha,
    base: onLine(/^Base Imponible:/, 520, 600),
    total: onLine(/^Importe Total:/, 520, 600),
    post: (inv) => mergeFreeRows(inv),
  },
  {
    name: "Elim Home",
    detect: has(/ELIM MINI S\.L/i),
    proveedor: "Elim Home",
    prep: dotDecimals,
    cols: [
      ["ref", 0, 110],
      ["desc", 110, 345],
      ["qty", 345, 370],
      ["price", 370, 410],
      ["dto", 410, 440],
      ["iva", 440, 470],
      ["importe", 525, 580],
    ],
    first: /^\d{8,14}$/,
    numero: (lines) => lines.map((l) => l.text.match(/Documento:\s*(\S+)/)?.[1]).find(Boolean) ?? null,
    fecha: (lines) => lines.map((l) => l.text.match(/Fecha:\s*(\S+)/)?.[1]).find(Boolean) ?? null,
    base: nextLine(/^Base Imponible/, 30, 110),
    total: (lines) => onLine(/^Total:/, 450)(lines),
  },
  {
    name: "Esteve",
    detect: has(/Esteve Pharmaceuticals/i),
    proveedor: "Esteve",
    laboratorio: "Esteve",
    cols: [
      ["ref", 0, 105],
      ["desc", 105, 255],
      ["code", 255, 300],
      ["qty", 300, 360],
      ["iva", 360, 400],
      ["price", 430, 490],
      ["importe", 490, 560],
    ],
    first: /^\d{13}$/,
    descCont: true,
    numero: (lines) => lines.map((l) => l.text.match(/FACTURA:\s*(\d+)/)?.[1]).find(Boolean) ?? null,
    fecha: textOnLine(/FACTURA:/, 330, 400),
    // Un PDF puede traer varias facturas seguidas: se suman y el rappel se reparte en cada una.
    base: (lines) => sumAll(lines, /TOTAL NETO/, 470),
    total: (lines) => sumAll(lines, /IMPORTE TOTAL/, 470),
    post(inv, lines) {
      const nums = [...new Set(lines.map((l) => l.text.match(/FACTURA:\s*(\d+)/)?.[1]).filter(Boolean))];
      if (nums.length > 1) inv.numero = nums.join(" + ");
      const isRow = (l: Line) => /^\d{13}$/.test(l.items[0]?.s ?? "") && /\d\s*UN\b/.test(l.text);
      let i = -1;
      let sec: number[] = [];
      for (const l of lines) {
        if (isRow(l)) sec.push(++i);
        if (/SUMA IMPORTES/.test(l.text)) {
          const part = { ...inv, lineas: sec.map((k) => inv.lineas[k]).filter(Boolean) };
          globalDto(/SUMA IMPORTES/, /TOTAL NETO/, 470)(part, lines.slice(0, lines.indexOf(l) + 4));
          sec = [];
        }
      }
    },
  },
  {
    name: "Expanscience",
    detect: has(/LABORATORIOS EXPANSCIENCE/i),
    proveedor: "Laboratorios Expanscience",
    laboratorio: "Mustela",
    prep: expansciencePrep,
    cols: [
      ["ref", 0, 100],
      ["desc", 100, 235],
      ["qty", 235, 300],
      ["price", 300, 350],
      ["iva", 400, 450],
      ["dto", 450, 510],
      ["importe", 510, 580],
      ["re", 580, 700],
    ],
    first: /^(ES|ESM)?\d{6,}$/,
    numero: (lines) => lines.map((l) => l.text.match(/Nº Factura:\s*(\d+)/)?.[1]).find(Boolean) ?? null,
    fecha: (lines) => lines.map((l) => l.text.match(/Emisión:\s*([\d-]{8,10})/)?.[1]).find(Boolean) ?? null,
    base: onLine(/^Total antes de impuestos/, 500, 600),
    total: onLine(/^TOTAL Factura:/, 500, 600),
    // El recargo que de verdad cobran es el del pie («R.E. 5,00%»), aunque en las líneas ponga 5,20%.
    post(inv, lines) {
      const m = lines.map((l) => l.text.match(/^R\.E\.\s*([\d,]+)%/)?.[1]).find(Boolean);
      const re = num(m ?? null);
      if (re == null) return;
      const lineRe = inv.lineas.find((l) => l.recargo_pct != null)?.recargo_pct;
      for (const l of inv.lineas) l.recargo_pct = re;
      if (lineRe != null && Math.abs(lineRe - re) > 0.01)
        inv.notas = `En las líneas pone R.E. ${String(lineRe).replace(".", ",")} %, pero en el total cobran ${String(re).replace(".", ",")} %: se usa el del total.`;
    },
  },
  {
    // Las muestras son abonos de descuento por volumen (sin unidades): no hay productos que añadir.
    // Sus facturas normales las lee el lector genérico hasta tener una de ejemplo.
    name: "FAES",
    detect: has(/faesfarma\.com|FAES FARMA/i),
    proveedor: "FAES Farma",
    laboratorio: "FAES Farma",
    cols: [],
    numero: textOnLine(/^Número de (Abono|Factura)/, 120, 200),
    fecha: textOnLine(/^Número de (Abono|Factura)/, 400, 480),
    base: (lines) => onLine(/^Neto:/, 230, 290)(lines),
    post(inv, lines) {
      if (/^Abono$/m.test(lines.map((l) => l.text).join("\n"))) {
        const obs = lines[lines.findIndex((l) => /^Observaciones:/.test(l.text)) + 1]?.items[0]?.s;
        inv.notas = `Abono de FAES${obs ? ` («${obs}»)` : ""}: es un descuento, no trae productos para añadir.`;
      }
    },
  },
  {
    // Fórmulas magistrales de otra farmacia: precios con IVA incluido.
    name: "Farmacia Llambí",
    detect: has(/farmaciallambi\.com|FARMACIA FRANCESC - CLARA/i),
    proveedor: "Farmacia Llambí",
    cols: [
      ["ref", 75, 112],
      ["desc", 112, 340],
      ["iva", 340, 362],
      ["price", 400, 450],
      ["qty", 490, 525],
      ["importe", 525, 580],
    ],
    first: /^\d\d\/\d\d\/\d\d$/,
    numero: textOnLine(/^Factura Número:/, 100, 200),
    fecha: (lines) => lines.map((l) => l.text.match(/Fecha:\s*(\d\d\/\d\d\/\d\d)/)?.[1]).find(Boolean) ?? null,
    base: (lines) => onLine(/BASE IMPONIBLE:/, 480)(lines),
    total: (lines) => onLine(/TOTAL FACTURA:/, 480)(lines),
    post(inv) {
      for (const l of inv.lineas) {
        const k = 1 + (l.iva_pct ?? 0) / 100;
        if (l.precio_unitario != null) l.precio_unitario = Math.round((l.precio_unitario / k) * 10000) / 10000;
        if (l.importe_neto != null) l.importe_neto = Math.round((l.importe_neto / k) * 100) / 100;
      }
      // Devoluciones (también con IVA).
      if (inv.otros_cargos) inv.otros_cargos = Math.round((inv.otros_cargos / (1 + (inv.lineas[0]?.iva_pct ?? 0) / 100)) * 100) / 100;
    },
  },
  {
    name: "Haleon",
    detect: has(/HALEON SPAIN/i),
    proveedor: "Haleon",
    laboratorio: "Haleon",
    cols: [
      ["ref", 45, 110],
      ["code", 110, 150],
      ["desc", 150, 290],
      ["qty", 290, 332],
      ["price", 332, 368],
      ["dto", 368, 395],
      ["importe", 465, 500],
      ["iva", 500, 528],
      ["re", 528, 570],
    ],
    first: /^\d{1,4}$/,
    descCont: true,
    numero: textOnLine(/^Número de factura:/, 280, 340),
    fecha: textOnLine(/^Número de factura:/, 470, 540),
    base: (lines) => onLine(/^Base imponible total/, 520)(lines),
    total: (lines) => onLine(/^Total$/, 520)(lines),
  },
  {
    // La muestra es el correo-aviso con la lista de facturas, no una factura con productos.
    name: "Hefame",
    detect: has(/Hefame/i),
    proveedor: "Hefame",
    cols: [],
    post(inv, lines) {
      const facts = lines.filter((l) => /^\d{9}$/.test(l.items[0]?.s ?? "") && l.items.length >= 3).map((l) => l.items[0].s);
      if (/Nos complace informarle/i.test(lines.map((l) => l.text).join(" ")))
        inv.notas = `Es el aviso de facturación de Hefame${facts.length ? ` (facturas ${facts.join(", ")})` : ""}, no trae productos: sube el PDF de cada factura.`;
    },
  },
  {
    name: "Insporel",
    detect: has(/INSPOREL/i),
    proveedor: "Insporel",
    cols: [
      ["ref", 0, 90],
      ["desc", 90, 340],
      ["qty", 340, 400],
      ["price", 400, 445],
      ["dto", 445, 480],
      ["importe", 490, 560],
    ],
    first: /^[A-Z0-9]{3,}$/,
    iva: 21,
    numero: nextText(/^Número Fecha/, 40, 100),
    fecha: nextText(/^Número Fecha/, 100, 150),
    base: nextLine(/^Base\b.*Neto/, 230, 280),
    total: nextLine(/^Base\b.*Neto/, 480, 560),
  },
  {
    // El PDF no lleva el nombre (va en imagen): se reconoce por su plantilla.
    name: "Ionfarma",
    detect: has(/^SU PEDIDO Nº:/m, /DTO\. COMERCIAL:/, /SUMA IMPORTES:/, /Código cuenta cliente:/),
    proveedor: "Ionfarma",
    laboratorio: "Ionfarma",
    cols: [
      ["code", 0, 80],
      ["ref", 80, 110],
      ["desc", 110, 320],
      ["dto", 320, 370],
      ["qty", 370, 420],
      ["price", 420, 480],
      // Importe antes del descuento: la suma de descuentos sale al pie («DTO. COMERCIAL»).
      ["bruto", 500, 560],
      ["iva", 560, 590],
    ],
    first: /^\d{6}\.\d$/,
    numero: (lines) => lines.find((l) => /^\d{8} \d\d\.\d\d\.\d{4}/.test(l.text))?.items[0].s ?? null,
    fecha: (lines) => lines.find((l) => /^\d{8} \d\d\.\d\d\.\d{4}/.test(l.text))?.items[1].s ?? null,
    base: (lines) => onLine(/SUMA IMPORTES:/, 480)(lines),
    total: nextLine(/^Importe:/, 480, 560),
    post: mergeFreeRows,
  },
  {
    name: "ISDIN",
    detect: has(/www\.isdin\.com|ISDIN, S\.A\./i),
    proveedor: "ISDIN",
    laboratorio: "ISDIN",
    cols: [
      ["code", 0, 75],
      ["desc", 75, 245],
      ["qty", 290, 335],
      ["free", 335, 385],
      ["price", 385, 420],
      ["dto", 420, 455],
      ["importe", 480, 530],
      ["iva", 530, 560],
    ],
    first: /^\d{6,9}$/,
    numero: /^Nº factura:/,
    fecha: /^Fecha factura:/,
    base: inText(/Total neto\s+([\d.,]+)/),
    total: inText(/IMPORTE A PAGAR\s+([\d.,]+)/),
  },
  {
    name: "IVB Wellness",
    detect: has(/IVB Wellness Lab|VINABAS FORMULATIONS/i),
    proveedor: "IVB Wellness",
    laboratorio: "IVB Wellness",
    cols: [
      ["desc", 55, 390],
      ["price", 390, 440],
      ["qty", 440, 490],
      ["importe", 490, 560],
    ],
    descCont: false,
    numero: textOnLine(/Número de \d{4}-/, 410, 500),
    fecha: textOnLine(/Fecha de factura:/, 410, 500),
    base: (lines) => {
      const sub = onLine(/^Subtotal €/, 490)(lines);
      const d = onLine(/^Descuento/, 490)(lines) ?? 0;
      return sub == null ? null : Math.round((sub - d) * 100) / 100;
    },
    total: (lines) => onLine(/^Total €/, 490)(lines),
    post(inv, lines) {
      // SKU en la línea de debajo; IVA y descuento por transferencia, de toda la factura.
      let i = -1;
      for (const l of lines) {
        if (l.items.some((it) => it.x > 390 && it.x < 440 && /€/.test(it.s))) i++;
        const m = l.text.match(/^SKU:\s*(\S+)/);
        if (m && inv.lineas[i]) inv.lineas[i].referencia_proveedor = m[1];
      }
      inv.lineas = inv.lineas.filter((l) => (l.precio_unitario ?? 0) > 0);
      const iva = lines.map((l) => l.text.match(/^Tasa \w+ (\d+) %/)?.[1]).find(Boolean);
      const re = lines.map((l) => l.text.match(/^R\.E\. ([\d.,]+) %/)?.[1]).find(Boolean);
      const sub = onLine(/^Subtotal €/, 490)(lines);
      const d = onLine(/^Descuento/, 490)(lines);
      for (const l of inv.lineas) {
        if (iva) l.iva_pct = Number(iva);
        if (re) l.recargo_pct = Number(re.replace(",", "."));
        if (d && sub) {
          l.descuento_pct_1 = Math.round((d / sub) * 10000) / 100;
          l.importe_neto = null;
        }
      }
    },
  },
  {
    name: "Kreamarket",
    detect: has(/kreamarket\.com/i),
    proveedor: "Kreamarket",
    cols: [
      ["ref", 30, 105],
      ["qty", 105, 145],
      ["desc", 145, 420],
      ["price", 420, 480],
      ["dto", 480, 515],
      ["importe", 515, 570],
    ],
    first: /^[A-Z0-9]{3,6}$/,
    descCont: true,
    iva: 21,
    numero: (lines) => lines.map((l) => l.text.match(/^FACTURA\s+(\w\s*\d+)/)?.[1]).find(Boolean)?.replace(/\s/g, "") ?? null,
    fecha: textOnLine(/^FECHA/, 490, 540),
    base: nextLine(/^TOTAL IMP/, 250, 300),
    total: nextLine(/^TOTAL IMP/, 480, 560),
  },
  {
    // Cada producto ocupa 3-4 líneas: la descripción y el «% IVA / RE» se parten por encima y por debajo de la fila.
    name: "L'Oréal",
    detect: has(/L'OREAL ESPA[ÑN]A S\.A\./i),
    proveedor: "L'Oréal",
    laboratorio: "L'Oréal",
    cols: [
      ["ref", 125, 170],
      ["desc", 200, 282],
      ["qty", 282, 310],
      ["price", 330, 372],
      ["dto", 390, 412],
      ["dto", 430, 457],
      ["dto", 480, 500],
      ["importe", 530, 580],
    ],
    first: /^[A-Z]{1,3}$/,
    descOptional: true,
    numero: (lines) => lines.find((l) => /^\w{1,3} \d{10} \d\d\/\d\d\/\d{4}/.test(l.text))?.items[1].s ?? null,
    fecha: (lines) => lines.find((l) => /^\w{1,3} \d{10} \d\d\/\d\d\/\d{4}/.test(l.text))?.items[2].s ?? null,
    base: (lines) => onLine(/^Base imponible/, 520)(lines),
    total: (lines) => onLine(/^Importe Total/, 520)(lines),
    post(inv, lines) {
      const isRow = (l: Line) => /^[A-Z]{1,3}$/.test(l.items[0]?.s ?? "") && l.items[0].x < 35 && l.items.some((it) => it.x > 280 && it.x < 310 && /^\d+$/.test(it.s));
      const rows = lines.filter(isRow);
      rows.forEach((r, i) => {
        const cur = inv.lineas[i];
        if (!cur) return;
        // Líneas vecinas (hasta 14 pt por encima y 8 por debajo) que no son otra fila.
        const near = lines.filter((l) => l.page === r.page && l !== r && !isRow(l) && l.y - r.y < 14 && r.y - l.y < 8 && l.items.length <= 3);
        const desc = [...near.filter((l) => l.y > r.y), r, ...near.filter((l) => l.y < r.y)]
          .flatMap((l) => l.items.filter((it) => it.x >= 200 && it.x < 282).map((it) => it.s))
          .join(" ");
        if (desc) cur.descripcion = desc.replace(/\s+/g, " ").trim().slice(0, 160);
        const ivaTxt = [...near.filter((l) => l.y > r.y), r, ...near.filter((l) => l.y < r.y)]
          .flatMap((l) => l.items.filter((it) => it.x >= 35 && it.x < 66).map((it) => it.s))
          .join("");
        const nums = ivaTxt.split("/").map((x) => Number(x)).filter((x) => !Number.isNaN(x));
        const iva = nums.find((x) => [4, 10, 21].includes(x));
        if (iva != null) cur.iva_pct = iva;
        const re = nums.find((x) => [0.5, 1.4, 5.2].includes(x));
        if (re != null) cur.recargo_pct = re;
      });
      // Expositores y material a 0 €.
      inv.lineas = inv.lineas.filter((l) => (l.precio_unitario ?? 0) > 0);
      // Los descuentos vienen en € y en %: se usan solo los %.
    },
  },
  {
    name: "Lacer",
    detect: has(/lacer\.es|Lacer S\.A/i),
    proveedor: "Lacer",
    laboratorio: "Lacer",
    cols: [
      ["code", 0, 75],
      ["desc", 75, 285],
      ["ref", 285, 335],
      ["qty", 335, 385],
      ["price", 385, 440],
      ["bruto", 440, 490],
      ["iva", 530, 570],
    ],
    skip: /Vencimiento|Fecha operación|^\*/,
    numero: (lines) => lines.map((l) => l.items.find((it) => it.x < 60 && /^20\d{8}$/.test(it.s))?.s).find(Boolean) ?? null,
    fecha: (lines) => lines.map((l) => l.items.find((it) => it.x < 60 && /^\d\d\.\d\d\.\d{4}$/.test(it.s))?.s).find(Boolean) ?? null,
    base: colSum(/Base.*% IVA/, 270, 310),
    total: (lines) => onLine(/TOTAL EUR/, 520)(lines),
    // Debajo de cada producto: «Descuento Material 13,00% 9,75-» (uno o varios).
    post(inv, lines) {
      // «*Dto. Volumen s/ 354,18 12,00 % 42,50-»: descuento extra para los productos marcados con «*».
      const vol = lines.find((l) => /^\*Dto\./.test(l.text))?.items.find((it) => num(it.s) != null && it.x > 400 && it.x < 440);
      const volPct = vol ? num(vol.s) : null;
      // «178687.6 FLAVIA NOCTA»: CN pegado a la descripción.
      for (const l of inv.lineas) {
        const m = l.descripcion.match(/^(\d{6}\.\d)\s+(.*)$/);
        if (m) [l.codigo_nacional, l.descripcion] = [m[1], m[2]];
        if (/\*$/.test(l.descripcion) && volPct) l.descuento_pct_2 = volPct;
        l.descripcion = l.descripcion.replace(/\s*\*$/, "");
      }
      let i = -1;
      for (const l of lines) {
        if (l.items.some((it) => it.x >= 285 && it.x < 335 && /^\d{6}$/.test(it.s)) && l.items.some((it) => it.x >= 335 && it.x < 385)) i++;
        const cur = inv.lineas[i];
        if (!cur || !/^Descuento/.test(l.text)) continue;
        const pct = l.items.find((it) => /%$/.test(it.s));
        if (!pct) continue;
        const d = num(pct.s)!;
        if (cur.descuento_pct_1 == null && !cur.descuento_pct_2) cur.descuento_pct_1 = d;
        else if (cur.descuento_pct_1 == null) [cur.descuento_pct_1, cur.descuento_pct_2] = [d, cur.descuento_pct_2];
        else cur.descuento_pct_2 = Math.round((1 - (1 - (cur.descuento_pct_2 ?? 0) / 100) * (1 - d / 100)) * 10000) / 100;
      }
    },
  },
  {
    name: "NAOS",
    detect: has(/Naos Skin Care/i),
    proveedor: "NAOS",
    laboratorio: "NAOS",
    cols: [
      ["ref", 0, 75],
      ["desc", 75, 268],
      ["qty", 268, 320],
      ["free", 320, 372],
      ["price", 372, 410],
      ["dto", 410, 450],
      // «Dto. Factura»: descuento de toda la factura, no incluido en el importe de la línea.
      ["dto", 450, 480],
      ["iva", 490, 520],
      ["importe", 530, 590],
    ],
    refIsCN: true,
    numero: (lines) => lines.map((l) => l.text.match(/^Factura (\d{6,})$/)?.[1]).find(Boolean) ?? null,
    fecha: textOnLine(/^Fecha/, 120, 300),
    base: colSum(/^IVA\b.*Base IVA/, 330, 370),
    total: colSum(/^IVA\b.*Base IVA/, 540, 590),
    post(inv) {
      for (const l of inv.lineas) l.importe_neto = null;
      mergeFreeRows(inv);
      // Muestras, expositores y regalos de otro producto (solo unidades bonificadas): no se añaden.
      inv.lineas = inv.lineas.filter((l) => !(l.unidades_regalo && l.unidades_regalo >= l.cantidad));
    },
  },
  {
    name: "Naturderma",
    detect: has(/AMIRIA TRADE/i),
    proveedor: "Naturderma (Amiria Trade)",
    cols: [
      ["ref", 0, 95],
      ["desc", 95, 390],
      ["qty", 390, 445],
      ["price", 445, 510],
      ["importe", 510, 600],
    ],
    first: /^[A-Z0-9]{3,}$/,
    // «Nº Factura» viene en dos trozos: serie «7» y número «260371».
    numero: (lines) => {
      const i = lines.findIndex((l) => /Nº Factura/.test(l.text));
      const l = lines.slice(i + 1, i + 4).find((l) => l.items.some((it) => it.x > 160 && it.x < 260 && /^\d+$/.test(it.s)));
      const parts = l?.items.filter((it) => it.x > 160 && it.x < 260).map((it) => it.s) ?? [];
      return parts.length ? parts.join("-") : null;
    },
    fecha: (lines) => {
      const i = lines.findIndex((l) => /Nº Factura/.test(l.text));
      for (const l of lines.slice(i + 1, i + 4)) {
        const it = l.items.find((it) => it.x > 430 && /^\d{2}\/\d{2}\/\d{4}$/.test(it.s));
        if (it) return it.s;
      }
      return null;
    },
    base: nextLine(/^TIPO\s+IMPORTE/, 400, 460),
    total: onLine(/TOTAL:/, 500, 600),
    // IVA y recargo del pie: la primera fila con base es la que se aplica.
    post(inv, lines) {
      const iva = nextLine(/^TIPO\s+IMPORTE/, 0, 60)(lines);
      const re = nextLine(/^TIPO\s+IMPORTE/, 520, 600)(lines);
      const base = inv.base_imponible_total;
      for (const l of inv.lineas) {
        if (iva != null) l.iva_pct = iva;
        if (re != null && base) l.recargo_pct = Math.round((re / base) * 1000) / 10;
      }
    },
  },
  {
    name: "Nestlé",
    detect: has(/NESTL[ÉE]\s+ESPA[ÑN]A/i),
    proveedor: "Nestlé",
    laboratorio: "Nestlé",
    cols: [
      ["ref", 80, 130],
      ["desc", 130, 285],
      // «Total u.c.»: unidades (las cajas ya convertidas).
      ["qty", 495, 525],
      ["price", 335, 375],
      ["bruto", 375, 415],
      ["importe", 415, 455],
    ],
    first: /^(\d{8,14}|\d{6}\.\d)$/,
    refIsCN: false,
    numero: nextText(/^Fecha Factura Número Factura/, 100, 170),
    fecha: nextText(/^Fecha Factura Número Factura/, 20, 100),
    base: nextLine(/^Neto General Imponible/, 375, 420),
    total: nextLine(/^Neto General Imponible/, 495, 540),
    post(inv, lines) {
      // Debajo: «Descuento del 25.00% 6,87-» (sobre el bruto, se suman). IVA por código de la tabla del pie.
      const isRow = (l: Line) => /^(\d{8,14}|\d{6}\.\d)$/.test(l.items[0]?.s ?? "") && l.items.length >= 8;
      const h = lines.findIndex((l) => /^Cod % Base/.test(l.text));
      const map = new Map<string, number>();
      for (const l of lines.slice(h + 1, h + 8)) {
        if (/^\d$/.test(l.items[0]?.s ?? "") && l.items[1] && num(l.items[1].s) != null) map.set(l.items[0].s, num(l.items[1].s)!);
      }
      let i = -1;
      for (const l of lines) {
        if (isRow(l)) {
          i++;
          const c = l.items.find((it) => it.x >= 455 && it.x < 480)?.s;
          if (c && map.has(c) && inv.lineas[i]) inv.lineas[i].iva_pct = map.get(c)!;
          if (/^\d{6}\.\d$/.test(l.items[0].s) && inv.lineas[i]) inv.lineas[i].codigo_nacional = l.items[0].s;
          continue;
        }
        const cur = inv.lineas[i];
        const m = l.text.match(/^Descuento del ([\d.,]+)%/);
        if (cur && m) cur.descuento_pct_1 = Math.round(((cur.descuento_pct_1 ?? 0) + Number(m[1])) * 100) / 100;
      }
    },
  },
  {
    name: "Opella",
    detect: has(/Opella Healthcare/i),
    proveedor: "Opella",
    laboratorio: "Opella (Sanofi)",
    cols: [
      ["code", 0, 75],
      ["desc", 75, 215],
      ["qty", 215, 265],
      ["price", 320, 370],
      ["dtoEur", 380, 440],
      ["importe", 440, 510],
    ],
    first: /^\d{6}$/,
    descCont: true,
    numero: (lines) => {
      const i = lines.findIndex((l) => /^FACTURA$/.test(l.text));
      return i < 0 ? null : (lines[i + 1]?.items[0]?.s ?? null);
    },
    fecha: textOnLine(/^Fecha Factura/, 120, 200),
    base: (lines) => onLine(/Neto Factura/, 520)(lines),
    total: inText(/Importe a pagar\s+([\d.,]+)/),
    post(inv, lines) {
      // «10,00/1,40»: IVA / recargo.
      let i = -1;
      for (const l of lines) {
        if (!/^\d{6}$/.test(l.items[0]?.s ?? "") || !l.items.some((it) => it.x > 270 && it.x < 300 && /UNT|UN/.test(it.s))) continue;
        i++;
        const m = l.text.match(/(\d+,\d+)\/(\d+,\d+)/);
        if (m && inv.lineas[i]) [inv.lineas[i].iva_pct, inv.lineas[i].recargo_pct] = [num(m[1]), num(m[2])];
      }
    },
  },
  {
    // Cada producto en dos líneas: «código + descripción (+ CN)» y debajo «3 ST precio dto neto importe IVA».
    name: "Perrigo",
    detect: has(/Perrigo Espa[ñn]a/i),
    proveedor: "Perrigo",
    laboratorio: "Perrigo",
    cols: [
      ["qty", 0, 100],
      ["price", 100, 200],
      // «Dto Lineal» viene como «24,75 (21.00%)»: el % se saca del importe.
      ["importe", 370, 460],
      ["iva", 460, 520],
    ],
    first: /^\d+ ST$/,
    descOptional: true,
    numero: (lines) => lines.map((l) => l.text.match(/^(\d{10}) \/ \d\d\.\d\d\.\d{4}$/)?.[1]).find(Boolean) ?? null,
    fecha: (lines) => lines.map((l) => l.text.match(/^\d{10} \/ (\d\d\.\d\d\.\d{4})$/)?.[1]).find(Boolean) ?? null,
    base: inText(/Importe total IVA excluido :\s*([\d.,]+)/),
    total: inText(/^Importe a pagar :\s*([\d.,]+)/),
    post(inv, lines) {
      let i = -1;
      lines.forEach((l, k) => {
        if (!/^\d+ ST$/.test(l.items[0]?.s ?? "")) return;
        i++;
        const above = lines[k - 1];
        const cur = inv.lineas[i];
        if (!cur || !above) return;
        cur.referencia_proveedor = above.items[0]?.s ?? null;
        let d = above.items.slice(1).map((it) => it.s).join(" ");
        const cn = d.match(/\s(\d{6}(?:\.\d)?)$/);
        if (cn) {
          cur.codigo_nacional = cn[1];
          d = d.slice(0, cn.index);
        }
        cur.descripcion = d.replace(/\s*PRECIOESP$/, "").trim();
      });
      // IVA y recargo del pie, para las líneas que no traen IVA (si solo hay un tipo).
      const ivas = lines.map((l) => l.text.match(/^([\d,]+) % IVA de/)?.[1]).filter(Boolean);
      const res = lines.map((l) => l.text.match(/^([\d,]+)% ES RE/)?.[1]).filter(Boolean);
      for (const l of inv.lineas) {
        if (l.iva_pct == null && ivas.length === 1) l.iva_pct = num(ivas[0]);
        if (res.length === 1) l.recargo_pct = num(res[0]);
      }
    },
  },
  {
    // Asesoría: un concepto con importe, sin unidades.
    name: "Pharmplus 360",
    detect: has(/PHARMPLUS 360/i),
    proveedor: "Pharmplus 360",
    cols: [],
    numero: (lines) => lines.map((l) => l.text.match(/^FACTURA (\d+)$/)?.[1]).find(Boolean) ?? null,
    fecha: (lines) => lines.map((l) => l.text.match(/^Data: (\S+)/)?.[1]).find(Boolean) ?? null,
    base: (lines) => onLine(/^Base imposable/, 370, 420)(lines),
    total: (lines) => onLine(/^TOTAL/, 370, 420)(lines),
    post(inv, lines) {
      const h = lines.findIndex((l) => /^Concepte/.test(l.text));
      const iva = num(lines.map((l) => l.text.match(/^IVA \((\d+)%\)/)?.[1]).find(Boolean));
      for (const l of lines.slice(h + 1)) {
        if (/^Base imposable/.test(l.text)) break;
        const amt = l.items.find((it) => it.x > 370 && num(it.s) != null);
        const desc = l.items.filter((it) => it.x < 370).map((it) => it.s).join(" ");
        if (!amt || !desc) continue;
        inv.lineas.push({
          codigo_nacional: null, referencia_proveedor: null, descripcion: desc, cantidad: 1,
          precio_unitario: num(amt.s), importe_bruto: null, descuento_pct_1: null, descuento_pct_2: null,
          descuento_importe: null, importe_neto: num(amt.s), iva_pct: iva ?? 21, recargo_pct: 0,
        });
      }
      if (/IRPF/.test(lines.map((l) => l.text).join(" "))) inv.notas = "Lleva retención de IRPF (servicio profesional).";
    },
  },
  {
    name: "Pierre Fabre",
    detect: has(/Pierre Fabre Ib[ée]rica/i),
    proveedor: "Pierre Fabre",
    laboratorio: "Pierre Fabre",
    cols: [
      ["code", 0, 58],
      ["desc", 58, 180],
      ["qty", 180, 210],
      ["price", 210, 250],
      ["bruto", 250, 300],
      ["dto", 375, 410],
      ["importe", 480, 515],
      ["iva", 515, 545],
    ],
    first: /^\d{6}\.[\dA-Z]$|^\d{6,13}$/,
    descCont: true,
    numero: nextText(/^FECHA FACTURA/, 75, 145),
    fecha: nextText(/^FECHA FACTURA/, 0, 75),
    base: (lines) => onLine(/BASE IMPONIBLE/, 540)(lines),
    total: (lines) => onLine(/TOTAL FACTURA/, 540)(lines),
    post(inv) {
      // «Compensación»: unidades sin cargo (sin total) → regalo del mismo producto.
      for (const l of inv.lineas) {
        if (l.importe_neto == null) {
          l.unidades_regalo = l.cantidad;
          l.descuento_pct_1 = 100;
          l.precio_unitario = 0;
        }
      }
      mergeFreeRows(inv);
      inv.lineas = inv.lineas.filter((l) => !(l.unidades_regalo && l.unidades_regalo >= l.cantidad));
    },
  },
  {
    name: "Pileje",
    detect: has(/Pileje, S\.L\.U|Pileje\b/i, /B64429921/),
    proveedor: "Pileje",
    laboratorio: "Pileje",
    cols: [
      ["ref", 30, 88],
      ["desc", 88, 385],
      ["qty", 385, 410],
      ["price", 410, 450],
      ["dto", 450, 485],
      ["iva", 485, 520],
      ["importe", 520, 580],
    ],
    first: /^[A-Z]{2,6}\d{2,5}$/,
    cnInDesc: /CN:\s*(\d{6}\.\d)/,
    numero: (lines) => lines.map((l) => l.text.match(/^FACTURA\s+(\w)\s+(\d+)/)).filter(Boolean).map((m) => m![1] + m![2])[0] ?? null,
    fecha: textOnLine(/^FACTURA/, 190, 240),
    base: (lines) => onLine(/^Neto/, 500)(lines),
    total: (lines) => onLine(/^TOTAL/, 500)(lines),
    post(inv) {
      // Material de campaña a 0 €.
      inv.lineas = inv.lineas.filter((l) => (l.precio_unitario ?? 0) > 0);
      for (const l of inv.lineas) l.descripcion = l.descripcion.replace(/\s*CN:\s*\d{6}\.\d/, "");
    },
  },
  {
    name: "Prim",
    detect: has(/PRIM, S\.A\./, /prim\.es/i),
    proveedor: "Prim",
    laboratorio: "Prim",
    cols: [
      ["code", 70, 110],
      ["ref", 110, 180],
      ["desc", 180, 362],
      ["qty", 362, 373],
      ["price", 395, 426],
      ["dto", 426, 455],
      ["importe", 535, 566],
      ["iva", 566, 600],
    ],
    first: /^\d{6,8}$/,
    fecha: (lines) => lines.map((l) => l.text.match(/Fecha: (\d\d\/\d\d\/\d{4})/)?.[1]).find(Boolean) ?? null,
    base: (lines) => onLine(/TOTAL BASE IMPONIBLE/, 480)(lines),
    total: (lines) => onLine(/TOTAL FACTURA/, 480)(lines),
    post(inv, lines) {
      inv.numero = lines.map((l) => l.text.match(/Nº (\d{9})/)?.[1]).find(Boolean) ?? null;
      // «11,40%» = IVA + recargo (10 + 1,4).
      const SPLIT: Record<string, [number, number]> = { "11.4": [10, 1.4], "26.2": [21, 5.2], "4.5": [4, 0.5] };
      for (const l of inv.lineas) {
        const k = String(l.iva_pct);
        if (SPLIT[k]) [l.iva_pct, l.recargo_pct] = SPLIT[k];
      }
    },
  },
  {
    name: "Probelte Pharma",
    detect: has(/probeltepharma\.es/i),
    proveedor: "Probelte Pharma",
    laboratorio: "Probelte Pharma",
    cols: [
      ["ref", 30, 80],
      ["desc", 80, 285],
      ["qty", 285, 330],
      ["price", 330, 375],
      ["dto", 375, 440],
      ["importe", 440, 495],
      ["iva", 495, 540],
    ],
    numero: nextText(/^Factura Fecha:/, 30, 120),
    fecha: nextText(/^Factura Fecha:/, 120, 200),
    base: inText(/Base imponible:\s*([\d.,]+)/),
    total: inText(/Total Factura:\s*([\d.,]+)/),
  },
  {
    // Cada producto en dos líneas: «pos · descripción · CN · IVA %» y debajo «6 C/U · 20.3367/1 C/U · ajustes · neto».
    name: "Reckitt",
    detect: has(/Reckitt Benckiser/i),
    proveedor: "Reckitt",
    laboratorio: "Reckitt",
    cols: [],
    numero: /^Número Documento/,
    fecha: /^Fecha Factura/,
    base: (lines) => onLine(/^Detalle de Pagos.*Subtotal/, 500)(lines),
    total: (lines) => onLine(/^Total Cargo/, 500)(lines),
    post(inv, lines) {
      lines.forEach((l, k) => {
        if (!/^\d{1,4}$/.test(l.items[0]?.s ?? "") || l.items[0].x > 30) return;
        const cn = l.items.find((it) => it.x >= 300 && it.x < 345 && /^\d{6}(\.\d)?$/.test(it.s));
        const below = lines[k + 1];
        if (!cn || !below) return;
        const qty = num(below.items.find((it) => /C\/U$/.test(it.s) && it.x < 240)?.s.match(/^([\d.,]+)/)?.[1]);
        const pm = below.items.find((it) => it.x >= 240 && it.x < 310)?.s.match(/^([\d.]+)\/(\d+)/);
        const price = pm ? Number(pm[1]) / Number(pm[2]) : null;
        const net = num(below.items.find((it) => it.x >= 374 && it.x < 437)?.s);
        const iva = num(l.items.find((it) => it.x >= 430 && /%$/.test(it.s))?.s);
        if (!qty) return;
        // «Bonificación 45,00%» (uno o varios) en las líneas siguientes.
        const dtos: number[] = [];
        for (const n of lines.slice(k + 2, k + 6)) {
          if (/^\d{1,4}$/.test(n.items[0]?.s ?? "") && n.items[0].x <= 30) break;
          const d = n.text.match(/^(?:Bonificaci[óo]n|Descuento)\b.*?([\d,]+)%/);
          if (d) dtos.push(num(d[1])!);
        }
        inv.lineas.push({
          codigo_nacional: cn.s, referencia_proveedor: l.items.find((it) => it.x >= 241 && it.x < 300)?.s ?? null,
          descripcion: l.items.filter((it) => it.x >= 30 && it.x < 172).map((it) => it.s).join(" "),
          cantidad: qty, precio_unitario: price ? Math.round(price * 10000) / 10000 : null, importe_bruto: null,
          descuento_pct_1: dtos[0] ?? null, descuento_pct_2: dtos.length > 1 ? Math.round((1 - dtos.slice(1).reduce((a, d) => a * (1 - d / 100), 1)) * 10000) / 100 : null,
          descuento_importe: null, importe_neto: net, iva_pct: iva, recargo_pct: null,
        });
      });
    },
  },
  {
    // Cada producto es un bloque: «pos · descripción», «/ material / lote · cantidad PZA · R1/E1», «EAN:…»,
    // «Precio bruto», «Descuento 15,00- %», «Precio neto».
    name: "Schwabe",
    detect: has(/schwabe\.es|Schwabe Farma/i),
    proveedor: "Schwabe",
    laboratorio: "Schwabe",
    cols: [],
    numero: textOnLine(/^Nro\. de documento/, 370, 470),
    fecha: textOnLine(/^Nro\. de documento/, 480, 560),
    base: (lines) => onLine(/^Importe neto/, 480)(lines),
    total: (lines) => onLine(/^Total factura$|^Total factura \d/, 480)(lines),
    post(inv, lines) {
      const codes = new Map<string, number>();
      for (const l of lines) {
        const m = l.text.match(/^(?:I\.V\.A\.|R\.E\.) \((\w\d)\) ([\d,]+)/);
        if (m) codes.set(m[1], num(m[2])!);
      }
      let cur: InvoiceLine | null = null;
      for (const l of lines) {
        const f = l.items[0];
        if (f && /^\d{1,3}$/.test(f.s) && f.x < 60 && l.items[1]?.x >= 95) {
          cur = {
            codigo_nacional: null, referencia_proveedor: null, descripcion: l.items.slice(1).map((it) => it.s).join(" "),
            cantidad: 0, precio_unitario: null, importe_bruto: null, descuento_pct_1: null, descuento_pct_2: null,
            descuento_importe: null, importe_neto: null, iva_pct: null, recargo_pct: null,
          };
          inv.lineas.push(cur);
          continue;
        }
        if (!cur) continue;
        const pza = l.items.findIndex((it) => it.s === "PZA" && it.x > 380);
        if (pza > 0) {
          cur.cantidad = num(l.items[pza - 1].s) ?? 0;
          cur.referencia_proveedor = l.text.match(/\/\s*(\d{6,})\s*\//)?.[1] ?? null;
          const t = l.items.find((it) => /^\w\d\/\w\d$/.test(it.s))?.s.split("/");
          if (t) [cur.iva_pct, cur.recargo_pct] = [codes.get(t[0]) ?? null, codes.get(t[1]) ?? null];
        }
        const ean = l.text.match(/^EAN:847000(\d{6})\d$/);
        if (ean) cur.codigo_nacional = ean[1];
        if (/^Precio bruto/.test(l.text)) cur.precio_unitario = num(l.items.find((it) => it.x > 280 && it.x < 320)?.s);
        if (/^Descuento/.test(l.text)) {
          const d = num(l.items.find((it) => it.x > 280 && it.x < 320)?.s);
          if (d != null) cur.descuento_pct_1 = cur.descuento_pct_1 == null ? d : cur.descuento_pct_1;
        }
        if (/^Precio neto/.test(l.text)) cur.importe_neto = num(l.items.find((it) => it.x > 480)?.s);
        if (/^Importe neto/.test(l.text)) cur = null;
      }
      // Sin «Precio neto» (sin descuento): el importe es el bruto.
      for (const l of inv.lineas) if (l.importe_neto == null && l.precio_unitario != null) l.importe_neto = Math.round(l.precio_unitario * l.cantidad * 100) / 100;
      inv.lineas = inv.lineas.filter((l) => l.cantidad > 0);
    },
  },
  {
    name: "Stada",
    detect: has(/Laboratorio STADA, SLU/i),
    proveedor: "Laboratorio STADA",
    cols: [
      ["code", 0, 84],
      ["desc", 84, 290],
      ["qty", 290, 315],
      ["iva", 315, 360],
      ["price", 360, 400],
      ["dto", 400, 440],
      ["importe", 500, 600],
    ],
    first: /^\d{6}\.\d$/,
    descCont: true,
    numero: textOnLine(/^FACTURA\s+\d/, 400, 520),
    fecha: textOnLine(/^Fecha factura/, 400, 520),
    base: onLine(/^Total importe neto/, 480, 600),
    total: onLine(/^TOTAL FACTURA EUR/, 480, 600),
  },
  {
    name: "Suavinex",
    detect: has(/Suavinex Group, S\.L/i),
    proveedor: "Suavinex",
    cols: [
      ["ref", 0, 50],
      ["desc", 50, 270],
      ["qty", 270, 320],
      ["price", 320, 375],
      ["dto", 375, 420],
      ["importe", 480, 600],
    ],
    first: /^\d{5,8}$/,
    numero: (lines) => lines.map((l) => l.text.match(/Factura Nº:\s*(\d+)/)?.[1]).find(Boolean) ?? null,
    fecha: (lines) => lines.map((l) => l.text.match(/Fecha Factura:\s*([\d.]+)/)?.[1]).find(Boolean) ?? null,
    base: (lines) => suavinexEur(lines, /^Importe Neto:/),
    total: (lines) => suavinexEur(lines, /^Total Factura:/),
    post(inv) {
      if (inv.base_imponible_total === 0) inv.notas = "Material promocional sin cargo (factura a 0 €).";
    },
  },
  {
    name: "Unipharma",
    detect: has(/Unipharma, S\.A\.|unipharma\.com/i),
    proveedor: "Unipharma",
    laboratorio: "Unipharma",
    cols: [
      ["code", 0, 95],
      ["desc", 95, 355],
      ["qty", 355, 415],
      ["price", 415, 465],
      ["dto", 465, 500],
      ["importe", 500, 560],
    ],
    first: /^\d{6}\.\d$|^\d{6,8}$/,
    numero: nextText(/^DOCUMENTO FECHA/, 30, 100),
    fecha: nextText(/^DOCUMENTO FECHA/, 100, 170),
    base: colSum(/^BASE IMPONIBLE/, 60, 110),
    total: nextLine(/^SUBTOTAL/, 490, 560),
    post(inv, lines) {
      // IVA / recargo de la tabla del pie (si hay un solo tipo).
      const h = lines.findIndex((l) => /^BASE IMPONIBLE/.test(l.text));
      const r = lines[h + 1];
      const iva = num(r?.items.find((it) => it.x > 110 && it.x < 150)?.s);
      const re = num(r?.items.find((it) => it.x > 200 && it.x < 240)?.s);
      const two = lines[h + 2]?.items.some((it) => it.x > 110 && it.x < 150 && num(it.s) != null);
      if (iva != null && !two) for (const l of inv.lineas) [l.iva_pct, l.recargo_pct] = [iva, re];
    },
  },
  {
    name: "Viatris",
    detect: has(/Viatris Pharmaceuticals/i),
    proveedor: "Viatris",
    laboratorio: "Viatris",
    cols: [
      ["ref", 50, 115],
      ["code", 115, 170],
      ["desc", 170, 430],
      ["iva", 560, 610],
      ["qty", 610, 670],
      ["price", 670, 740],
      ["importe", 740, 810],
    ],
    first: /^\d{1,4}$/,
    numero: (lines) => lines.map((l) => l.text.match(/de Factura:\s*(\d+)/)?.[1]).find(Boolean) ?? null,
    fecha: (lines) => lines.map((l) => l.text.match(/Fecha de la Factura:\s*(\S+)/)?.[1]).find(Boolean) ?? null,
    base: inText(/^Neto Factura\s+([\d.,]+)/),
    total: inText(/^Total Factura\s+([\d.,]+)/),
    // «Dto por volumen de compra 77.36- EUR» al pie, sobre la suma parcial.
    post: globalDto(/^Suma Parcial/, /^% IVA|Detalle Impuestos|^Neto Factura/, 700),
  },
];

export const SUPPLIER_PARSERS = CFGS.map(tableParser);
export { textOnLine, despace };
