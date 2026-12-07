import type { InvoiceLine } from "./schema";

// Recargo de equivalencia según IVA (farmacia en régimen de RE).
export const RE_BY_IVA: Record<number, number> = { 21: 5.2, 10: 1.4, 4: 0.5, 0: 0 };
/** El recargo del 21 % es siempre 5,2 (nunca 5, aunque la factura lo ponga o salga redondeado). */
export const fixRe = (re: number | null) => (re != null && re >= 4.5 && re < 5.5 ? 5.2 : re);
export const TRANSFER_PCT = 1.7;
export const MARGINS = [30, 35, 38, 40] as const;

const r = (n: number, d = 4) => Math.round(n * 10 ** d) / 10 ** d;

/** Normaliza un valor a los campos de la hoja "preus" (columnas C, D, E, H, I). */
export function normalizeLine(l: InvoiceLine) {
  const qty = l.cantidad || 1;
  let pvl = l.precio_unitario ?? (l.importe_bruto != null ? l.importe_bruto / qty : null);
  let d1 = l.descuento_pct_1;
  const d2 = l.descuento_pct_2 ?? 0;
  if (d1 == null && l.descuento_importe != null && l.importe_bruto) {
    d1 = (l.descuento_importe / l.importe_bruto) * 100;
  }
  if (d1 == null && pvl != null && l.importe_neto != null && !l.descuento_importe) {
    const gross = pvl * qty;
    d1 = gross > 0 ? (1 - l.importe_neto / gross) * 100 : 0;
  }
  if (pvl == null && l.importe_neto != null) pvl = l.importe_neto / qty;
  // Un descuento en euros redondeado da 40,01% o 24,98%: se ajusta al entero si está a menos de 0,05.
  if (d1 != null && Math.abs(d1 - Math.round(d1)) < 0.05) d1 = Math.round(d1);
  const iva = l.iva_pct ?? 21;
  const re = fixRe(l.recargo_pct) ?? RE_BY_IVA[iva] ?? 0;
  return {
    pvl: r(pvl ?? 0),
    dto1: r(d1 ?? 0, 2),
    dto2: r(d2, 2),
    iva,
    re,
  };
}

export type Calc = {
  pvl: number;
  dto1: number;
  dto2: number;
  iva: number;
  re: number;
  transfer: boolean;
};

/** Replica las fórmulas del Excel: F (neto), G (transfer), J (coste con IVA+RE). */
export function cost(c: Calc) {
  const f = c.pvl - c.pvl * (c.dto1 / 100);
  const net = f - f * (c.dto2 / 100);
  const base = c.transfer ? net + (TRANSFER_PCT * net) / 100 : net;
  const total = base + base * (c.iva / 100) + base * ((fixRe(c.re) ?? 0) / 100);
  return { net, base, total };
}

export function margin(price: number | null, costTotal: number) {
  if (!price) return null;
  return (100 * (price - costTotal)) / price;
}

export function priceForMargin(costTotal: number, m: number) {
  return costTotal / (1 - m / 100);
}

export const eur = (n: number | null | undefined) =>
  n == null || Number.isNaN(n) ? "–" : n.toLocaleString("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
