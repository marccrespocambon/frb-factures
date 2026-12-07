// Datos que un lector de facturas saca de un documento.
// Se guardan los valores "en bruto" tal como aparecen; los cálculos (PVL unitario,
// % de descuento) se hacen después en calc.ts.

export type InvoiceLine = {
  /** Código Nacional tal como aparece (p. ej. "209910.4"), o null si el documento no lo trae. */
  codigo_nacional: string | null;
  /** Referencia / artículo / material interno del proveedor. */
  referencia_proveedor: string | null;
  descripcion: string;
  cantidad: number;
  /** PVL unitario sin IVA ni descuento, si el documento lo da. */
  precio_unitario: number | null;
  /** Importe bruto de la línea (cantidad × precio) antes de descuentos. */
  importe_bruto: number | null;
  descuento_pct_1: number | null;
  descuento_pct_2: number | null;
  /** Descuento de la línea en euros (positivo), si viene en importe y no en %. */
  descuento_importe: number | null;
  /** Importe neto de la línea, sin IVA. */
  importe_neto: number | null;
  iva_pct: number | null;
  recargo_pct: number | null;
  /** Unidades regaladas incluidas en `cantidad` (p. ej. 3+1 → cantidad 4, regalo 1). */
  unidades_regalo?: number;
  /** El documento cobra el recargo de transfer (1,7%). */
  transfer?: boolean;
};

export type Invoice = {
  tipo_documento: "factura" | "albaran" | "otro";
  proveedor: string;
  laboratorio: string | null;
  numero: string | null;
  /** YYYY-MM-DD */
  fecha: string | null;
  lineas: InvoiceLine[];
  base_imponible_total: number | null;
  total_factura: number | null;
  /** Cargos que entran en la base pero no son productos (portes, coste logístico…). */
  otros_cargos?: number;
  notas: string | null;
};
