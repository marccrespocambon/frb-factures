import ExcelJS from "exceljs";
import type { CatalogRow } from "./match";
import { normCN } from "./match";

export const SHEET = "preus";

export type NewRow = {
  cn: string | null;
  desc: string;
  pvl: number;
  dto1: number;
  dto2: number;
  transfer: boolean;
  iva: number;
  re: number;
  preuAbans: number | null;
  preuAra: number | null;
  date: Date;
  lab: string | null;
};

function num(v: ExcelJS.CellValue): number | null {
  if (v == null) return null;
  if (typeof v === "number") return v;
  if (typeof v === "object" && "result" in v && typeof v.result === "number") return v.result;
  if (typeof v === "string") {
    const n = Number(v.replace(",", "."));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function str(v: ExcelJS.CellValue): string | null {
  if (v == null) return null;
  if (typeof v === "string") return v.trim() || null;
  if (typeof v === "number") return String(v);
  if (typeof v === "object" && "richText" in v) return v.richText.map((t) => t.text).join("").trim() || null;
  if (typeof v === "object" && "result" in v && v.result != null) return String(v.result);
  return null;
}

export async function loadWorkbook(buf: ArrayBuffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const ws = wb.getWorksheet(SHEET);
  if (!ws) throw new Error(`No encuentro la hoja "${SHEET}" en el Excel.`);
  return { wb, ws };
}

export function lastDataRow(ws: ExcelJS.Worksheet) {
  for (let r = ws.rowCount; r >= 2; r--) {
    const row = ws.getRow(r);
    if (row.getCell(1).value != null || row.getCell(2).value != null) return r;
  }
  return 1;
}

export function readCatalog(ws: ExcelJS.Worksheet): CatalogRow[] {
  const out: CatalogRow[] = [];
  const last = lastDataRow(ws);
  for (let r = 2; r <= last; r++) {
    const row = ws.getRow(r);
    const desc = str(row.getCell(2).value);
    if (!desc) continue;
    const d = row.getCell(21).value;
    out.push({
      row: r,
      cn: normCN(str(row.getCell(1).value)),
      desc,
      pvl: num(row.getCell(3).value),
      dto1: num(row.getCell(4).value),
      iva: num(row.getCell(8).value),
      re: num(row.getCell(9).value),
      preuAbans: num(row.getCell(11).value),
      preuAra: num(row.getCell(12).value),
      lab: str(row.getCell(22).value),
      date: d instanceof Date ? d : null,
    });
  }
  return out;
}

/** Añade filas al final de "preus" con las mismas fórmulas y formato que las existentes. */
export function appendRows(ws: ExcelJS.Worksheet, rows: NewRow[]) {
  let r = lastDataRow(ws);
  const template = ws.getRow(r);
  for (const n of rows) {
    r++;
    const row = ws.getRow(r);
    for (let c = 1; c <= 22; c++) {
      const st = template.getCell(c).style;
      if (st) row.getCell(c).style = JSON.parse(JSON.stringify(st));
    }
    const cnNum = n.cn && /^\d+$/.test(n.cn) ? Number(n.cn) : n.cn;
    const base = n.transfer ? `G${r}` : `F${r}`;
    row.getCell(1).value = cnNum ?? null;
    row.getCell(2).value = n.desc;
    row.getCell(3).value = n.pvl;
    row.getCell(4).value = n.dto1;
    row.getCell(5).value = n.dto2;
    row.getCell(6).value = { formula: `(C${r}-(C${r}*D${r}%))-((C${r}-(C${r}*D${r}%))*E${r}%)` };
    row.getCell(7).value = n.transfer ? { formula: `F${r}+(1.7*F${r}/100)` } : 0;
    row.getCell(8).value = n.iva;
    row.getCell(9).value = n.re;
    row.getCell(10).value = { formula: `${base}+(${base}*H${r}%+${base}*I${r}%)` };
    row.getCell(11).value = n.preuAbans;
    row.getCell(12).value = n.preuAra;
    row.getCell(13).value = { formula: `100*(L${r}-J${r})/L${r}` };
    row.getCell(14).value = null;
    const ms: [number, number][] = [[15, 0.7], [16, 0.65], [17, 0.62], [18, 0.6], [19, 0.8], [20, 0.89]];
    for (const [c, k] of ms) row.getCell(c).value = { formula: `J${r}/${k}` };
    row.getCell(21).value = n.date;
    row.getCell(21).numFmt = "dd/mm/yyyy";
    row.getCell(22).value = n.lab;
    row.commit();
  }
  return r;
}

export async function toBlob(wb: ExcelJS.Workbook) {
  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}
