// Leer y escribir «Preus i marges» directamente en Google Sheets (hoja nativa de Google).
// Todo pasa en el navegador: inicio de sesión con Google (solo permiso sobre los archivos
// que se eligen en el selector de Drive) y llamadas a la API de Sheets.

import type { CatalogRow } from "./match";
import { normCN } from "./match";
import type { NewRow } from "./excel";
import { SHEET } from "./excel";
import type { Farmatic } from "./farmatic";

/* eslint-disable @typescript-eslint/no-explicit-any */
declare global {
  interface Window {
    google?: any;
    gapi?: any;
  }
}

const CLIENT_ID = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID ?? "";
const API_KEY = process.env.NEXT_PUBLIC_GOOGLE_API_KEY ?? "";
const APP_ID = process.env.NEXT_PUBLIC_GOOGLE_APP_ID ?? ""; // número del proyecto de Google Cloud
const SCOPE = "https://www.googleapis.com/auth/drive.file";
const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";

export const driveEnabled = Boolean(CLIENT_ID && API_KEY && APP_ID);

export type SheetFile = { id: string; name: string };
export type SheetBook = SheetFile & { sheetId: number; last: number; catalog: CatalogRow[] };

/* ---------------- Carga de librerías de Google ---------------- */

const scripts: Record<string, Promise<void>> = {};
function loadScript(src: string) {
  scripts[src] ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      delete scripts[src];
      reject(new Error("No se ha podido cargar Google. Revisa la conexión a internet."));
    };
    document.head.appendChild(s);
  });
  return scripts[src];
}

/* ---------------- Inicio de sesión ---------------- */

let token: { value: string; expires: number } | null = null;

const GSI = "https://accounts.google.com/gsi/client";
/** Se llama al abrir la página: así la ventana de Google se abre al primer clic sin que la bloquee el navegador. */
export const preloadGoogle = () => loadScript(GSI).catch(() => {});

export async function getToken(): Promise<string> {
  if (token && token.expires > Date.now() + 60_000) return token.value;
  await loadScript(GSI);
  return new Promise((resolve, reject) => {
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: CLIENT_ID,
      scope: SCOPE,
      callback: (r: any) => {
        if (r.error || !r.access_token) return reject(new Error("No se ha podido iniciar sesión con Google."));
        token = { value: r.access_token, expires: Date.now() + Number(r.expires_in ?? 3600) * 1000 };
        resolve(token.value);
      },
      error_callback: (e: any) =>
        reject(new Error(e?.type === "popup_closed" ? "Se ha cerrado la ventana de Google sin iniciar sesión." : "No se ha podido abrir la ventana de Google (¿bloqueador de ventanas emergentes?).")),
    });
    client.requestAccessToken({ prompt: "" });
  });
}

/* ---------------- Selector de Drive ---------------- */

export async function pickSpreadsheet(accessToken: string): Promise<SheetFile | null> {
  await loadScript("https://apis.google.com/js/api.js");
  await new Promise<void>((resolve) => window.gapi.load("picker", () => resolve()));
  const p = window.google.picker;
  return new Promise((resolve) => {
    const view = new p.DocsView(p.ViewId.SPREADSHEETS).setMimeTypes("application/vnd.google-apps.spreadsheet").setMode(p.DocsViewMode.LIST);
    new p.PickerBuilder()
      .addView(view)
      .setOAuthToken(accessToken)
      .setDeveloperKey(API_KEY)
      .setAppId(APP_ID)
      .setLocale("es")
      .setTitle("Elige «Preus i marges»")
      .setCallback((d: any) => {
        if (d.action === p.Action.PICKED) resolve({ id: d.docs[0].id, name: d.docs[0].name });
        else if (d.action === p.Action.CANCEL) resolve(null);
      })
      .build()
      .setVisible(true);
  });
}

/* ---------------- API de Sheets ---------------- */

export class NoAccessError extends Error {}

async function api(path: string, accessToken: string, init: RequestInit = {}) {
  const r = await fetch(`${SHEETS}/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json", ...init.headers },
  });
  if (r.ok) return r.json();
  const body = await r.json().catch(() => null);
  const msg: string = body?.error?.message ?? r.statusText;
  if (r.status === 401) token = null;
  if (r.status === 403 || r.status === 404) throw new NoAccessError(msg);
  if (/not supported for this document/i.test(msg)) throw new Error("Ese archivo es un .xlsx subido a Drive, no una hoja de Google. Ábrelo con Hojas de cálculo de Google y guárdalo como hoja de Google.");
  throw new Error(`Google Sheets: ${msg}`);
}

async function sheetMeta(accessToken: string, id: string) {
  const meta = await api(`${id}?fields=properties.title,sheets.properties(sheetId,title,gridProperties.rowCount)`, accessToken);
  const s = meta.sheets?.find((x: any) => x.properties.title === SHEET);
  if (!s) throw new Error(`No encuentro la pestaña "${SHEET}" en «${meta.properties.title}».`);
  return { name: meta.properties.title as string, sheetId: s.properties.sheetId as number, rowCount: s.properties.gridProperties.rowCount as number };
}

async function values(accessToken: string, id: string, range: string): Promise<unknown[][]> {
  const q = new URLSearchParams({ valueRenderOption: "UNFORMATTED_VALUE", dateTimeRenderOption: "SERIAL_NUMBER" });
  const r = await api(`${id}/values/${encodeURIComponent(`'${SHEET}'!${range}`)}?${q}`, accessToken);
  return r.values ?? [];
}

export async function readSheet(accessToken: string, file: SheetFile): Promise<SheetBook> {
  const meta = await sheetMeta(accessToken, file.id);
  const vals = await values(accessToken, file.id, "A1:V");
  return { id: file.id, name: meta.name, sheetId: meta.sheetId, last: lastRowFromValues(vals), catalog: catalogFromValues(vals) };
}

/* ---------------- Pestaña «Farmatic» (precios de venta para el «preu abans») ---------------- */

const FARM_TAB = "Farmatic";

/** Precios de Farmatic guardados en la propia hoja (así no hay que subir el archivo en cada ordenador). */
export async function readFarmaticTab(accessToken: string, id: string): Promise<Farmatic | null> {
  const meta = await api(`${id}?fields=sheets.properties.title`, accessToken);
  if (!meta.sheets?.some((x: any) => x.properties.title === FARM_TAB)) return null;
  const q = new URLSearchParams({ valueRenderOption: "UNFORMATTED_VALUE" });
  const r = await api(`${id}/values/${encodeURIComponent(`'${FARM_TAB}'!A1:D`)}?${q}`, accessToken);
  const vals: unknown[][] = r.values ?? [];
  const pvp: Record<string, number> = {};
  for (const row of vals.slice(1)) {
    const cn = normCN(cellStr(row[0]));
    const price = cellNum(row[1]);
    if (cn && price != null && price > 0) pvp[cn] = price;
  }
  if (!Object.keys(pvp).length) return null;
  return { fecha: cellStr(vals[0]?.[3]), pvp };
}

/** Sustituye la pestaña «Farmatic» por los precios del último almacén subido. */
export async function writeFarmaticTab(accessToken: string, id: string, farm: Farmatic) {
  const rows = Object.entries(farm.pvp).sort((a, b) => a[0].localeCompare(b[0]));
  const grid = { rowCount: rows.length + 10, columnCount: 4, frozenRowCount: 1 };
  const meta = await api(`${id}?fields=sheets.properties(sheetId,title)`, accessToken);
  const tab = meta.sheets?.find((x: any) => x.properties.title === FARM_TAB);
  await api(`${id}:batchUpdate`, accessToken, {
    method: "POST",
    body: JSON.stringify({
      requests: [
        tab
          ? { updateSheetProperties: { properties: { sheetId: tab.properties.sheetId, gridProperties: grid }, fields: "gridProperties(rowCount,columnCount,frozenRowCount)" } }
          : { addSheet: { properties: { title: FARM_TAB, gridProperties: grid } } },
      ],
    }),
  });
  const range = encodeURIComponent(`'${FARM_TAB}'!A1:D`);
  await api(`${id}/values/${range}:clear`, accessToken, { method: "POST", body: "{}" });
  await api(`${id}/values/${range}?valueInputOption=RAW`, accessToken, {
    method: "PUT",
    body: JSON.stringify({ values: [["Código nacional", "PVP Farmatic", "Almacén del", farm.fecha ?? ""], ...rows.map(([cn, p]) => [cn, p])] }),
  });
}

/** Vuelve a mirar cuál es la última fila (por si alguien ha escrito mientras tanto) y añade las nuevas debajo. */
export async function appendToSheet(accessToken: string, id: string, rows: NewRow[]) {
  const meta = await sheetMeta(accessToken, id);
  const last = lastRowFromValues(await values(accessToken, id, "A1:B"));
  await api(`${id}:batchUpdate`, accessToken, {
    method: "POST",
    body: JSON.stringify({ requests: buildAppendRequests(meta.sheetId, last, rows, meta.rowCount) }),
  });
  return { first: last + 1, last: last + rows.length };
}

/* ---------------- Partes puras (probadas sin Google) ---------------- */

const SERIAL_EPOCH = Date.UTC(1899, 11, 30);
const serialToDate = (n: number) => new Date(SERIAL_EPOCH + Math.round(n * 86400000));
const dateToSerial = (d: Date) => Math.round((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - SERIAL_EPOCH) / 86400000);

const cellNum = (v: unknown) => {
  if (typeof v === "number") return v;
  if (typeof v === "string" && v.trim()) {
    const n = Number(v.replace(",", "."));
    return Number.isFinite(n) ? n : null;
  }
  return null;
};
const cellStr = (v: unknown) => (v == null || v === "" ? null : String(v).trim() || null);

/** Número de fila (1 = cabecera) de la última fila con CN o descripción. */
export function lastRowFromValues(vals: unknown[][]) {
  for (let i = vals.length - 1; i >= 1; i--) {
    if (cellStr(vals[i]?.[0]) || cellStr(vals[i]?.[1])) return i + 1;
  }
  return 1;
}

export function catalogFromValues(vals: unknown[][]): CatalogRow[] {
  const out: CatalogRow[] = [];
  const last = lastRowFromValues(vals);
  for (let i = 1; i < last; i++) {
    const v = vals[i] ?? [];
    const desc = cellStr(v[1]);
    if (!desc) continue;
    const d = cellNum(v[20]);
    out.push({
      row: i + 1,
      cn: normCN(cellStr(v[0])),
      desc,
      pvl: cellNum(v[2]),
      dto1: cellNum(v[3]),
      iva: cellNum(v[7]),
      re: cellNum(v[8]),
      preuAbans: cellNum(v[10]),
      preuAra: cellNum(v[11]),
      lab: cellStr(v[21]),
      date: d != null && d > 20000 ? serialToDate(d) : null,
    });
  }
  return out;
}

type Cell = { userEnteredValue?: { numberValue?: number; stringValue?: string; formulaValue?: string } };
const n = (x: number | null | undefined): Cell => (x == null ? {} : { userEnteredValue: { numberValue: x } });
const s = (x: string | null | undefined): Cell => (x ? { userEnteredValue: { stringValue: x } } : {});
const f = (x: string): Cell => ({ userEnteredValue: { formulaValue: `=${x}` } });

/** Las 22 celdas (A–V) de una fila nueva. Fórmulas sin decimales ni «%» para que valgan en cualquier idioma de la hoja. */
export function rowCells(r: number, x: NewRow): Cell[] {
  const base = x.transfer ? `G${r}` : `F${r}`;
  const net = `(C${r}-(C${r}*D${r}/100))`;
  return [
    x.cn && /^\d+$/.test(x.cn) ? n(Number(x.cn)) : s(x.cn),
    s(x.desc),
    n(x.pvl),
    n(x.dto1),
    n(x.dto2),
    f(`${net}-(${net}*E${r}/100)`),
    x.transfer ? f(`F${r}+(17*F${r}/1000)`) : n(0),
    n(x.iva),
    n(x.re),
    f(`${base}+(${base}*H${r}/100+${base}*I${r}/100)`),
    n(x.preuAbans),
    n(x.preuAra),
    f(`100*(L${r}-J${r})/L${r}`),
    {},
    ...[70, 65, 62, 60, 80, 89].map((k) => f(`100*J${r}/${k}`)),
    n(dateToSerial(x.date)),
    s(x.lab),
  ];
}

export function buildAppendRequests(sheetId: number, last: number, rows: NewRow[], rowCount: number) {
  const first = last + 1; // fila 1-based donde empieza lo nuevo
  const end = last + rows.length;
  const range = (r0: number, r1: number, c0 = 0, c1 = 22) => ({ sheetId, startRowIndex: r0 - 1, endRowIndex: r1, startColumnIndex: c0, endColumnIndex: c1 });
  const reqs: object[] = [];
  if (end > rowCount) reqs.push({ appendDimension: { sheetId, dimension: "ROWS", length: end - rowCount } });
  // Mismo formato (colores, decimales, bordes) que la última fila que ya había.
  if (last >= 2) reqs.push({ copyPaste: { source: range(last, last), destination: range(first, end), pasteType: "PASTE_FORMAT" } });
  reqs.push({
    updateCells: {
      start: { sheetId, rowIndex: first - 1, columnIndex: 0 },
      rows: rows.map((x, i) => ({ values: rowCells(first + i, x) })),
      fields: "userEnteredValue",
    },
  });
  reqs.push({
    repeatCell: {
      range: range(first, end, 20, 21),
      cell: { userEnteredFormat: { numberFormat: { type: "DATE", pattern: "dd/mm/yyyy" } } },
      fields: "userEnteredFormat.numberFormat",
    },
  });
  return reqs;
}

/* ---------------- Recordar el archivo elegido ---------------- */

const KEY = "frb-gsheet";
export const rememberedFile = (): SheetFile | null => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    return null;
  }
};
export const rememberFile = (f: SheetFile | null) => (f ? localStorage.setItem(KEY, JSON.stringify(f)) : localStorage.removeItem(KEY));
