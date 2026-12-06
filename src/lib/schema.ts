import { z } from "zod";

// Lo que Claude devuelve al leer una factura o albarán.
// Se piden los valores "en bruto" tal como aparecen; los cálculos (PVL unitario,
// % de descuento) se hacen después en código, de forma determinista.
export const InvoiceLineSchema = z.object({
  codigo_nacional: z
    .string()
    .nullable()
    .describe(
      "Código Nacional (C.N.) del producto si aparece en la línea, tal cual (p. ej. '209910.4'). null si la factura no lo muestra.",
    ),
  referencia_proveedor: z
    .string()
    .nullable()
    .describe("Referencia/artículo/material interno del proveedor, si aparece."),
  descripcion: z.string().describe("Descripción del producto tal como aparece."),
  cantidad: z.number().describe("Unidades facturadas."),
  precio_unitario: z
    .number()
    .nullable()
    .describe("Precio unitario sin IVA y sin descuento (PVL), si aparece como columna. null si solo hay importe bruto total."),
  importe_bruto: z
    .number()
    .nullable()
    .describe("Importe bruto total de la línea (cantidad x precio) antes de descuentos, si aparece."),
  descuento_pct_1: z.number().nullable().describe("Primer % de descuento de la línea, si aparece como porcentaje."),
  descuento_pct_2: z.number().nullable().describe("Segundo % de descuento encadenado, si aparece."),
  descuento_importe: z
    .number()
    .nullable()
    .describe("Descuento total de la línea en euros (positivo), si aparece en importe y no en %."),
  importe_neto: z.number().nullable().describe("Importe neto de la línea tras descuentos, sin IVA."),
  iva_pct: z.number().nullable().describe("% de IVA de la línea (21, 10 o 4)."),
  recargo_pct: z.number().nullable().describe("% de recargo de equivalencia de la línea si aparece (5.2, 1.4, 0.5)."),
});

export const InvoiceSchema = z.object({
  tipo_documento: z.enum(["factura", "albaran", "otro"]),
  proveedor: z.string().describe("Empresa que emite el documento (p. ej. 'Logista Pharma', 'Hidalfarma', 'Sisfarma')."),
  laboratorio: z
    .string()
    .nullable()
    .describe("Laboratorio/marca por cuenta de quien se factura si se indica (p. ej. 'Procter & Gamble'). null si no consta."),
  numero: z.string().nullable(),
  fecha: z.string().nullable().describe("Fecha del documento en formato YYYY-MM-DD."),
  lineas: z.array(InvoiceLineSchema),
  base_imponible_total: z.number().nullable().describe("Suma de bases imponibles (sin IVA ni RE)."),
  total_factura: z.number().nullable().describe("Total a pagar con IVA y RE."),
  notas: z.string().nullable().describe("Cualquier cosa dudosa o ilegible que el usuario deba revisar."),
});

export type InvoiceLine = z.infer<typeof InvoiceLineSchema>;
export type Invoice = z.infer<typeof InvoiceSchema>;
