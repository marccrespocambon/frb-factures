"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type ExcelJS from "exceljs";
import type { Invoice } from "@/lib/schema";
import { cost, eur, fixRe, margin, normalizeLine, priceForMargin, RE_BY_IVA } from "@/lib/calc";
import { findMatch, normCN, type CatalogRow, type Match } from "@/lib/match";
import { appendRows, loadWorkbook, readCatalog, toBlob, lastDataRow } from "@/lib/excel";
import { readPdfLines } from "@/lib/pdf/read";
import { findByName, loadNames, type NameIndex } from "@/lib/names";
import { farmDay, loadFarmatic, parseFarmatic, saveFarmatic, type Farmatic } from "@/lib/farmatic";
import InstallButton from "@/components/InstallButton";
import SavedPreview, { type Saved } from "@/components/SavedPreview";
import { parseInvoice } from "@/lib/pdf/parsers";
import { appendToSheet, driveEnabled, getToken, preloadGoogle, NoAccessError, pickSpreadsheet, readFarmaticTab, readSheet, rememberedFile, rememberFile, writeFarmaticTab, type SheetFile } from "@/lib/gsheet";

type Book =
  | { kind: "xlsx"; wb: ExcelJS.Workbook; ws: ExcelJS.Worksheet; name: string; last: number }
  | { kind: "gsheet"; id: string; name: string; last: number };

type Doc = { id: string; name: string; status: "loading" | "ok" | "error"; invoice?: Invoice; error?: string; progress?: string };

type Line = {
  id: string;
  docId: string;
  include: boolean;
  cn: string;
  desc: string;
  qty: number;
  pvl: number;
  dto1: number;
  dto2: number;
  iva: number;
  re: number;
  transfer: boolean;
  preuAbans: number | null;
  preuAra: number | null;
  /** Margen con el que se calcula el «preu ara» (sigue al coste si se cambia PVL o descuento). null = precio puesto a mano. */
  target: number | null;
  lab: string;
  match: Match;
  /** El CN no venía en la factura: se ha buscado por el nombre (nombre oficial encontrado). */
  cnGuess: string | null;
};

let seq = 0;
const uid = () => `${Date.now().toString(36)}-${seq++}`;

function prefill(cat: CatalogRow[], cn: string, desc: string, labDefault: string | null, farm: Farmatic | null, names: NameIndex | null) {
  let m = findMatch(cat, cn || null, desc);
  let code = cn || m?.item.cn || "";
  let cnGuess: string | null = null;
  // Sin CN en la factura ni en la hoja: se busca por el nombre en la lista de medicamentos (CIMA).
  if (!code && names?.length) {
    const g = findByName(names, desc);
    if (g) {
      code = g.cn;
      cnGuess = g.name;
      const byCn = findMatch(cat, g.cn, "");
      if (byCn?.by === "cn") m = byCn;
    }
  }
  return {
    match: m,
    cn: code,
    cnGuess,
    // «Preu abans» = el PVP que tiene ahora en Farmatic (almacén subido).
    preuAbans: (code && farm?.pvp[code]) || null,
    lab: m?.item.lab ?? labDefault ?? "",
  };
}

/** Margen con el que sale el «preu ara» si no se cambia. */
const DEFAULT_MARGIN = 35;

/** Precio para ese margen, redondeado hacia arriba a 0,05 (así el margen nunca queda por debajo). */
function priceAt(costTotal: number, m: number) {
  if (!(costTotal > 0)) return null;
  return Math.ceil(Math.round(priceForMargin(costTotal, m) * 10000) / 500) / 20;
}

function preuAraOf(l: Line) {
  return l.target != null ? priceAt(cost(l).total, l.target) : l.preuAra;
}

type Issue = "price" | "low" | "new";

/** Lo que pide atención en una línea (por orden de importancia). */
function issueOf(l: Line): Issue | null {
  if (!l.include || !l.desc.trim()) return null;
  const pa = preuAraOf(l);
  if (!pa) return "price";
  const m = margin(pa, cost(l).total);
  if (m != null && m < LOW_MARGIN) return "low";
  if (!l.match) return "new";
  return null;
}
const LOW_MARGIN = 20;

const ISSUE_ROW: Record<Issue, string> = {
  price: "bg-amber-50/70 dark:bg-amber-950/30 [&>td:first-child]:shadow-[inset_4px_0_0_#f59e0b]",
  low: "bg-red-50/70 dark:bg-red-950/30 [&>td:first-child]:shadow-[inset_4px_0_0_#ef4444]",
  new: "bg-blue-50/60 dark:bg-blue-950/30 [&>td:first-child]:shadow-[inset_4px_0_0_#3b82f6]",
};

const pill = "inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-semibold";
const PILL = {
  ok: `${pill} border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-300`,
  warn: `${pill} border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300`,
  bad: `${pill} border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300`,
  info: `${pill} border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-300`,
  brand: `${pill} border-brand-100 bg-brand-50 text-brand-700 dark:border-brand-900 dark:bg-brand-950 dark:text-brand-300`,
};

function toNum(v: string): number | null {
  if (v.trim() === "") return null;
  const n = Number(v.replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

const cardCls =
  "rounded-2xl border border-slate-200 bg-white shadow-[0_1px_2px_rgba(0,0,0,0.04),0_6px_24px_-12px_rgba(71,138,81,0.14)] dark:border-slate-800 dark:bg-slate-900";

const inputCls =
  "rounded-md border border-slate-300 bg-white px-1.5 py-1 focus:border-brand-600 focus:outline-none dark:border-slate-600 dark:bg-slate-900";

function NumInput({ value, onChange, w = "w-20", placeholder, highlight }: { value: number | null; onChange: (n: number | null) => void; w?: string; placeholder?: string; highlight?: boolean }) {
  const [text, setText] = useState<string | null>(null);
  return (
    <input
      inputMode="decimal"
      className={`${w} ${inputCls} text-right tabular-nums placeholder:text-xs placeholder:text-amber-600 dark:placeholder:text-amber-400 ${highlight ? "!border-amber-500 !bg-amber-50 dark:!bg-amber-950" : ""}`}
      placeholder={placeholder}
      value={text ?? (value == null ? "" : String(Math.round(value * 10000) / 10000).replace(".", ","))}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        if (text != null) onChange(toNum(text));
        setText(null);
      }}
    />
  );
}

/** Almacén de Farmatic: de dónde sale el «preu abans». */
function FarmaticRow({ farmatic, inSheet, error, onFile }: { farmatic: Farmatic | null; inSheet: boolean; error: string | null; onFile: (f: File) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const n = farmatic ? Object.keys(farmatic.pvp).length : 0;
  return (
    <div className="mt-3 border-t border-slate-100 pt-3 text-sm dark:border-slate-800">
      <input
        ref={ref}
        type="file"
        accept=".xls,.XLS"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onFile(f);
          e.target.value = "";
        }}
      />
      {farmatic ? (
        <span className="text-slate-600 dark:text-slate-400">
          💊 <b className="font-medium text-ink dark:text-slate-200">Farmatic</b>: {n.toLocaleString("es-ES")} precios para el «preu abans»
          {farmatic.fecha ? ` · almacén del ${farmatic.fecha}` : ""}
          {inSheet ? " · guardado en la hoja" : ""} ·{" "}
          <button className="text-brand-700 underline dark:text-brand-400" onClick={() => ref.current?.click()}>
            actualizar
          </button>
        </span>
      ) : (
        <button className="text-brand-700 underline dark:text-brand-400" onClick={() => ref.current?.click()}>
          💊 Sube el «Almacén Completo» de Farmatic (.XLS) para rellenar el «preu abans»
        </button>
      )}
      {error && <p className="mt-1 text-red-600">{error}</p>}
    </div>
  );
}

function Drop({ accept, multiple, compact, onFiles, children }: { accept: string; multiple?: boolean; compact?: boolean; onFiles: (f: File[]) => void; children: React.ReactNode }) {
  const ref = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => ref.current?.click()}
      onKeyDown={(e) => e.key === "Enter" && ref.current?.click()}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        onFiles(Array.from(e.dataTransfer.files));
      }}
      className={`cursor-pointer rounded-xl border-2 border-dashed transition ${compact ? "flex items-center gap-4 p-4" : "p-6 text-center"} ${over ? "border-brand-600 bg-brand-50 dark:bg-brand-950" : "border-slate-300 hover:border-brand-500 dark:border-slate-600"}`}
    >
      <input
        ref={ref}
        type="file"
        accept={accept}
        multiple={multiple}
        hidden
        onChange={(e) => {
          onFiles(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      {children}
    </div>
  );
}

function MatchBadge({ m }: { m: Match }) {
  const base = "whitespace-nowrap rounded px-1.5 py-0.5 text-xs";
  if (!m) return <span className={`${base} bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200`}>Nuevo</span>;
  if (m.by === "cn") return <span className={`${base} bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200`}>CN</span>;
  return (
    <span className={`${base} bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200`} title="Encontrado por parecido de descripción: revisa que sea el mismo producto">
      ≈{Math.round(m.score * 100)}%
    </span>
  );
}

export default function Home() {
  const [book, setBook] = useState<Book | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [remembered, setRemembered] = useState<SheetFile | null>(null);

  useEffect(() => {
    if (!driveEnabled) return;
    setRemembered(rememberedFile());
    // Se precarga el inicio de sesión de Google para que la ventana se abra al primer clic.
    preloadGoogle();
  }, []);
  const [catalog, setCatalog] = useState<CatalogRow[]>([]);
  const catalogRef = useRef<CatalogRow[]>([]);
  catalogRef.current = catalog;
  const [farmatic, setFarmatic] = useState<Farmatic | null>(null);
  const [names, setNames] = useState<NameIndex | null>(null);
  const namesRef = useRef<NameIndex | null>(null);
  useEffect(() => {
    loadNames().then((idx) => {
      namesRef.current = idx;
      setNames(idx);
      // Líneas que ya estaban sin CN: se buscan ahora por el nombre.
      setLines((ls) =>
        ls.map((l) => {
          if (l.cn) return l;
          const p = prefill(catalogRef.current, "", l.desc, l.lab || null, farmRef.current, idx);
          return p.cn ? { ...l, ...p, preuAbans: l.preuAbans ?? p.preuAbans, lab: l.lab || p.lab } : l;
        }),
      );
    });
  }, []);
  const [farmError, setFarmError] = useState<string | null>(null);
  useEffect(() => setFarmatic(loadFarmatic()), []);
  /** Almacén de Farmatic: se guarda en el navegador y rellena el «preu abans» de las líneas que no lo tienen. */
  /** Los precios de Farmatic también se guardan en la hoja de Google (pestaña «Farmatic»): se suben una vez y valen en cualquier ordenador. */
  const [farmInSheet, setFarmInSheet] = useState(false);
  async function loadFarmaticFile(f: File) {
    setFarmError(null);
    try {
      const farm = parseFarmatic(await f.arrayBuffer());
      saveFarmatic(farm);
      setFarmatic(farm);
      setFarmInSheet(false);
      if (book?.kind === "gsheet") await pushFarmatic(book.id, farm);
    } catch (e) {
      setFarmError(e instanceof Error ? e.message : String(e));
    }
  }
  async function pushFarmatic(id: string, farm: Farmatic) {
    try {
      setBusy("Guardando los precios de Farmatic en la hoja…");
      await writeFarmaticTab(await getToken(), id, farm);
      setFarmInSheet(true);
    } catch (e) {
      setFarmError(`No se han podido guardar los precios de Farmatic en la hoja: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  }
  /** Al abrir la hoja: se usan los precios de su pestaña «Farmatic»; si el almacén de este ordenador es más nuevo, se guarda en la hoja. */
  async function syncFarmatic(t: string, id: string) {
    const remote = await readFarmaticTab(t, id).catch(() => null);
    const local = farmRef.current;
    if (local && (!remote || farmDay(local.fecha) > farmDay(remote.fecha))) {
      await pushFarmatic(id, local);
      return;
    }
    if (remote) {
      saveFarmatic(remote);
      setFarmatic(remote);
      setFarmInSheet(true);
    }
  }
  const farmRef = useRef<Farmatic | null>(null);
  useEffect(() => {
    farmRef.current = farmatic;
    if (!farmatic) return;
    setLines((ls) => ls.map((l) => (l.preuAbans == null && l.cn && farmatic.pvp[normCN(l.cn) ?? ""] ? { ...l, preuAbans: farmatic.pvp[normCN(l.cn)!] } : l)));
  }, [farmatic]);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [bookError, setBookError] = useState<string | null>(null);
  const [done, setDone] = useState<Saved | null>(null);
  const [showLink, setShowLink] = useState(false);
  const [sheetLink, setSheetLink] = useState("");
  /** Zona que se desplaza (la página queda fija). */
  const workRef = useRef<HTMLDivElement>(null);
  // Alto de esa zona en una variable CSS: las tablas no pasan de ahí y sus títulos quedan siempre visibles.
  useEffect(() => {
    const el = workRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => el.style.setProperty("--work-h", `${el.clientHeight}px`));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  /** Facturas plegadas. */
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const toggleDoc = (id: string) =>
    setClosed((c) => {
      const n = new Set(c);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  /** Salta a la siguiente línea con ese aviso (desplegando su factura). */
  const jumpTo = (kind: Issue) => {
    const todo = lines.filter((l) => issueOf(l) === kind);
    if (!todo.length) return;
    const top = (workRef.current?.getBoundingClientRect().top ?? 0) + 80;
    const pos = (l: Line) => document.getElementById(`l-${l.id}`)?.getBoundingClientRect().top ?? -Infinity;
    const next = todo.find((l) => !closed.has(l.docId) && pos(l) > top) ?? todo[0];
    if (closed.has(next.docId)) setClosed((c) => new Set([...c].filter((d) => d !== next.docId)));
    setTimeout(() => {
      const el = document.getElementById(`l-${next.id}`);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
      el?.querySelector<HTMLInputElement>("input:not([type=checkbox])")?.focus({ preventScroll: true });
    }, 50);
  };

  const loadExcel = useCallback(async (files: File[]) => {
    const f = files[0];
    if (!f) return;
    setBookError(null);
    try {
      const { wb, ws } = await loadWorkbook(await f.arrayBuffer());
      const cat = readCatalog(ws);
      setBook({ kind: "xlsx", wb, ws, name: f.name, last: lastDataRow(ws) });
      applyCatalog(cat);
    } catch (e) {
      setBookError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  function applyCatalog(cat: CatalogRow[]) {
    setCatalog(cat);
    setLines((prev) =>
      prev.map((l) => {
        const p = prefill(cat, l.cn, l.desc, l.lab || null, farmRef.current, namesRef.current);
        return { ...l, ...p, preuAbans: l.preuAbans ?? p.preuAbans };
      }),
    );
  }

  /** Abre la hoja de Google: la última usada, o la que se elija en el selector de Drive. */
  /** Abre la hoja a partir de su enlace (o su ID), sin la ventana de Google Drive. */
  async function openByLink() {
    const id = sheetLink.match(/\/spreadsheets\/d\/([\w-]{20,})/)?.[1] ?? sheetLink.trim().match(/^[\w-]{20,}$/)?.[0];
    if (!id) {
      setBookError("Ese enlace no es de una hoja de Google. Cópialo de la barra de direcciones con la hoja abierta (empieza por https://docs.google.com/spreadsheets/d/…).");
      return;
    }
    if (busy) return;
    setBookError(null);
    setDone(null);
    setBusy("Esperando a Google…");
    try {
      const t = await getToken();
      setBusy("Abriendo la hoja de Google…");
      const sheet = await readSheet(t, { id, name: "" });
      const f = { id: sheet.id, name: sheet.name };
      rememberFile(f);
      setRemembered(f);
      setBook({ kind: "gsheet", id: sheet.id, name: sheet.name, last: sheet.last });
      setBookError(null);
      applyCatalog(sheet.catalog);
      await syncFarmatic(t, sheet.id);
      setShowLink(false);
      setSheetLink("");
    } catch (e) {
      setBookError(
        e instanceof NoAccessError
          ? "Google no deja abrir esa hoja desde la app con esta cuenta. Entra con la misma cuenta de Google con la que se abrió la hoja la otra vez, o ábrela una vez desde «Abrir desde Google Drive» en un ordenador donde funcione."
          : e instanceof Error
            ? e.message
            : String(e),
      );
    } finally {
      setBusy(null);
    }
  }

  async function openDrive(choose: boolean) {
    // Evita abrir dos ventanas de Google a la vez (doble clic): la segunda, al cerrarse, dejaba un error falso.
    if (busy) return;
    setBookError(null);
    setDone(null);
    setBusy("Esperando a Google…");
    try {
      const t = await getToken();
      setBusy("Abriendo la hoja de Google…");
      let file = choose ? null : rememberedFile();
      let sheet = null;
      if (file) {
        try {
          sheet = await readSheet(t, file);
        } catch (e) {
          if (!(e instanceof NoAccessError)) throw e;
          file = null; // ya no hay permiso o se ha borrado: se vuelve a elegir
        }
      }
      if (!sheet) {
        setBusy(null);
        file = await pickSpreadsheet(t);
        if (!file) return;
        setBusy("Abriendo la hoja de Google…");
        sheet = await readSheet(t, file);
      }
      const f = { id: sheet.id, name: sheet.name };
      rememberFile(f);
      setRemembered(f);
      setBook({ kind: "gsheet", id: sheet.id, name: sheet.name, last: sheet.last });
      setBookError(null);
      applyCatalog(sheet.catalog);
      await syncFarmatic(t, sheet.id);
    } catch (e) {
      setBookError(e instanceof NoAccessError ? "Google no da permiso para abrir esa hoja con esta cuenta." : e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  const addInvoices = useCallback(
    async (files: File[]) => {
      setDone(null);
      await Promise.all(
        files.map(async (file) => {
          const id = uid();
          setDocs((d) => [...d, { id, name: file.name, status: "loading" }]);
          try {
            const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
            if (!isPdf) throw new Error("Solo se pueden leer PDFs con texto. Añade las líneas a mano.");
            const read = await readPdfLines(file, (msg) => setDocs((d) => d.map((x) => (x.id === id ? { ...x, progress: msg } : x))));
            const inv: Invoice = parseInvoice(read.lines);
            if (read.ocr) {
              const warn = "Leído de un escaneo (OCR): revisa bien los números, sobre todo si no cuadra con la base.";
              inv.notas = inv.notas ? `${warn} ${inv.notas}` : warn;
            }
            setDocs((d) => d.map((x) => (x.id === id ? { ...x, status: "ok", invoice: inv } : x)));
            setLines((prev) => [
              ...prev,
              ...inv.lineas.map((l) => {
                const cn = normCN(l.codigo_nacional) ?? "";
                return {
                  id: uid(),
                  docId: id,
                  include: true,
                  desc: l.descripcion,
                  qty: l.cantidad,
                  ...normalizeLine(l),
                  transfer: l.transfer ?? false,
                  preuAra: null,
                  target: DEFAULT_MARGIN,
                  ...prefill(catalog, cn, l.descripcion, inv.laboratorio ?? inv.proveedor, farmatic, names),
                } satisfies Line;
              }),
            ]);
          } catch (e) {
            setDocs((d) => d.map((x) => (x.id === id ? { ...x, status: "error", error: e instanceof Error ? e.message : String(e) } : x)));
          }
        }),
      );
    },
    [catalog, farmatic, names],
  );

  const update = (id: string, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.id === id ? { ...l, ...patch } : l)));

  const addManualLine = (docId: string) =>
    setLines((ls) => [
      ...ls,
      { id: uid(), docId, include: true, cn: "", desc: "", qty: 1, pvl: 0, dto1: 0, dto2: 0, iva: 21, re: 5.2, transfer: false, preuAbans: null, preuAra: null, target: DEFAULT_MARGIN, lab: "", match: null, cnGuess: null },
    ]);
  const addManualDoc = () => {
    const id = uid();
    setDocs((d) => [...d, { id, name: "Factura a mano", status: "ok" }]);
    addManualLine(id);
  };
  /** Al terminar de escribir CN o descripción en una línea, se vuelve a buscar en el Excel. */
  const rematch = (id: string) =>
    setLines((ls) =>
      ls.map((l) => {
        if (l.id !== id) return l;
        const p = prefill(catalog, normCN(l.cn) ?? "", l.desc, l.lab || null, farmatic, names);
        // En una línea a mano aún sin precio, se rellenan PVL y descuento con lo último del Excel.
        const fromExcel = l.pvl === 0 && p.match ? { pvl: p.match.item.pvl ?? 0, dto1: p.match.item.dto1 ?? 0, iva: p.match.item.iva ?? l.iva, re: fixRe(p.match.item.re ?? null) ?? l.re } : {};
        // Si el CN sigue siendo el que se buscó por el nombre, se mantiene el aviso.
        const cnGuess = p.cnGuess ?? (l.cnGuess && p.cn === l.cn ? l.cnGuess : null);
        return { ...l, ...fromExcel, match: p.match, cn: p.cn, cnGuess, preuAbans: l.preuAbans ?? p.preuAbans, lab: l.lab || p.lab };
      }),
    );
  const removeDoc = (id: string) => {
    setDocs((d) => d.filter((x) => x.id !== id));
    setLines((ls) => ls.filter((l) => l.docId !== id));
  };

  const included = lines.filter((l) => l.include && l.desc.trim());
  const totals = { price: 0, low: 0, new: 0 };
  for (const l of included) {
    const k = issueOf(l);
    if (k) totals[k]++;
  }
  /** Listas = con precio y margen correcto (las nuevas cuentan como listas: solo es un aviso). */
  const ready = included.length - totals.price - totals.low;

  function newRows() {
    const today = new Date();
    const date = new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()));
    return included.map((l) => ({
        cn: l.cn || null,
        desc: l.desc,
        pvl: l.pvl,
        dto1: l.dto1,
        dto2: l.dto2,
        transfer: l.transfer,
        iva: l.iva,
        re: fixRe(l.re) ?? 0,
        preuAbans: l.preuAbans,
        preuAra: preuAraOf(l),
        date,
        lab: l.lab || null,
      }));
  }

  function finish(saved: Saved) {
    setDone(saved);
    setLines([]);
    setDocs([]);
  }

  async function save() {
    if (!book) return;
    if (book.kind === "gsheet") return saveDrive(book);
    const today = new Date();
    const first = book.last + 1;
    const rows = newRows();
    const last = appendRows(book.ws, rows);
    const blob = await toBlob(book.wb);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = book.name.replace(/(\s*\(\d{4}-\d{2}-\d{2}\))?\.xlsx$/i, "") + ` (${today.toISOString().slice(0, 10)}).xlsx`;
    a.click();
    URL.revokeObjectURL(a.href);
    setCatalog(readCatalog(book.ws));
    setBook({ ...book, last });
    finish({ rows, first, where: book.name, msg: `Excel descargado (filas ${first} a ${last}). Puedes seguir subiendo facturas: se añadirán detrás.` });
  }

  async function saveDrive(b: Extract<Book, { kind: "gsheet" }>) {
    setBusy("Guardando en Google Drive…");
    try {
      const t = await getToken();
      const rows = newRows();
      const { first } = await appendToSheet(t, b.id, rows);
      const sheet = await readSheet(t, b);
      setCatalog(sheet.catalog);
      setBook({ ...b, last: sheet.last });
      finish({
        rows,
        first,
        where: b.name,
        url: `https://docs.google.com/spreadsheets/d/${b.id}/edit`,
        msg: "Guardado en Google Drive. Si algo no está bien, en la hoja: Archivo → Historial de versiones.",
      });
    } catch (e) {
      setBookError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <main className="mx-auto flex h-dvh max-w-[1500px] flex-col px-4 pt-6">
      <header className={`mb-4 shrink-0 overflow-hidden ${cardCls}`}>
        <div className="h-1.5 bg-gradient-to-r from-brand-500 via-brand-400 to-ink" />
        <div className="flex items-start gap-5 px-6 py-5">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-rb.png" alt="Farmacia Ortopedia Riera Blanca" className="mt-1 h-14 w-auto shrink-0" />
          <div className="self-stretch border-l border-slate-200 dark:border-slate-700" />
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-ink dark:text-slate-100">Facturas → Preus i marges</h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              Abre la hoja de precios y sube los PDFs. Los PDFs se leen en tu ordenador: solo se escribe en tu hoja de Google. Revisa lo marcado en color, pon el precio y guarda las filas nuevas en la hoja.
            </p>
          </div>
          <div className="ml-auto shrink-0">
            <InstallButton />
          </div>
        </div>
      </header>

      <section className={`grid shrink-0 items-stretch gap-4 ${book ? "md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]" : "md:grid-cols-2"}`}>
        <div className={cardCls + " p-5"}>
          <h2 className="mb-3 flex items-center gap-2 font-medium text-ink dark:text-slate-100">
            <span className={`grid h-6 w-6 place-items-center rounded-full text-xs font-semibold text-white ${book ? "bg-emerald-600" : "bg-brand-500"}`}>{book ? "✓" : "1"}</span>
            {book ? "Hoja de precios" : "Excel de precios"}
          </h2>
          {book ? (
            <div className="flex items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-sm dark:border-emerald-900 dark:bg-emerald-950">
              <div className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-emerald-200 bg-white dark:border-emerald-800 dark:bg-emerald-900">📗</div>
              <div className="min-w-0">
                <div className="truncate font-semibold text-emerald-900 dark:text-emerald-100">
                  {book.kind === "gsheet" ? (
                    <a className="hover:underline" href={`https://docs.google.com/spreadsheets/d/${book.id}/edit`} target="_blank" rel="noreferrer">
                      {book.name}
                    </a>
                  ) : (
                    book.name
                  )}
                </div>
                <div className="text-xs text-emerald-800 dark:text-emerald-300">
                  {book.kind === "gsheet" ? "Google Drive · " : ""}
                  {catalog.length.toLocaleString("es-ES")} productos · filas nuevas desde la {book.last + 1}
                </div>
              </div>
              <button className="ml-auto text-sm text-brand-700 underline dark:text-brand-400" onClick={() => {
                  // Se olvida la hoja recordada: si no, el botón grande volvería a abrir la misma.
                  setBook(null);
                  rememberFile(null);
                  setRemembered(null);
                  setFarmInSheet(false);
                  if (driveEnabled) setShowLink(true);
                }}
              >
                cambiar
              </button>
            </div>
          ) : (
            <>
              {driveEnabled && (
                <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                  <button
                    disabled={!!busy}
                    onClick={() => openDrive(false)}
                    className="rounded-lg bg-brand-600 px-4 py-2 font-medium text-white shadow-sm hover:bg-brand-700 disabled:opacity-40"
                  >
                    {remembered ? `Abrir «${remembered.name}» de Google Drive` : "Abrir desde Google Drive"}
                  </button>
                  {remembered && (
                    <button disabled={!!busy} className="text-sm text-brand-700 underline dark:text-brand-400" onClick={() => openDrive(true)}>
                      Elegir otra hoja
                    </button>
                  )}
                  {!showLink && (
                    <button disabled={!!busy} className="text-sm text-brand-700 underline dark:text-brand-400" onClick={() => setShowLink(true)}>
                      ¿No se abre? Pega el enlace de la hoja
                    </button>
                  )}
                  {busy && <span className="animate-pulse text-sm text-slate-500">{busy}</span>}
                </div>
              )}
              {driveEnabled && showLink && (
                <form
                  className="mb-3 flex flex-wrap items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    openByLink();
                  }}
                >
                  <input
                    autoFocus
                    className={`min-w-0 flex-1 ${inputCls} px-3 py-2`}
                    placeholder="https://docs.google.com/spreadsheets/d/…"
                    value={sheetLink}
                    onChange={(e) => setSheetLink(e.target.value)}
                  />
                  <button disabled={!!busy || !sheetLink.trim()} className="rounded-lg bg-brand-600 px-4 py-2 font-medium text-white shadow-sm hover:bg-brand-700 disabled:opacity-40">
                    Abrir
                  </button>
                  <button type="button" className="text-sm text-slate-500 hover:text-slate-800" onClick={() => setShowLink(false)}>
                    Cancelar
                  </button>
                  <p className="w-full text-xs text-slate-500">Abre «Preus i marges» en Google Sheets, copia la dirección de arriba del navegador y pégala aquí.</p>
                </form>
              )}
              <Drop
                accept=".xlsx"
                onFiles={(fs) => {
                  // Si arrastran aquí el almacén de Farmatic (.XLS), también vale.
                  const farm = fs.find((f) => /\.xls$/i.test(f.name));
                  if (farm) loadFarmaticFile(farm);
                  else loadExcel(fs);
                }}
              >
                <div className="font-medium">{driveEnabled ? "O arrastra un «Preus i marges.xlsx»" : "Arrastra «Preus i marges.xlsx»"}</div>
                <div className="text-sm text-slate-500">o haz clic para elegirlo{driveEnabled ? " (se descargará una copia actualizada)" : ""}</div>
              </Drop>
            </>
          )}
          {bookError && <p className="mt-2 text-sm text-red-600">{bookError}</p>}
          <FarmaticRow farmatic={farmatic} inSheet={farmInSheet} error={farmError} onFile={loadFarmaticFile} />
        </div>

        <div className={cardCls + " p-5"}>
          <h2 className="mb-3 flex items-center gap-2 font-medium text-ink dark:text-slate-100">
            <span className="grid h-6 w-6 place-items-center rounded-full bg-brand-500 text-xs font-semibold text-white">2</span>Facturas y albaranes
          </h2>
          <Drop accept="application/pdf" multiple onFiles={addInvoices} compact>
            <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-lg text-brand-600 dark:bg-brand-950">⇪</div>
            <div className="text-left">
              <div className="font-semibold text-ink dark:text-slate-100">Arrastra aquí los PDFs</div>
              <div className="text-sm text-slate-500">De cualquier proveedor (más de 60 con lector propio) · varios a la vez</div>
            </div>
          </Drop>
          <button className="mt-3 text-sm text-brand-700 underline dark:text-brand-400" onClick={addManualDoc}>
            + Añadir una factura a mano (en papel o escaneada)
          </button>
        </div>
      </section>

      {/* Solo se desplaza esta zona: la cabecera y los pasos quedan fijos. */}
      <div ref={workRef} id="work" className={`-mx-4 mt-1 min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 ${lines.length ? "pb-24" : "pb-6"}`}>
      {done && <SavedPreview saved={done} onClose={() => setDone(null)} />}

      {docs.map((doc) => {
        const ls = lines.filter((l) => l.docId === doc.id);
        const inv = doc.invoice;
        const sumNet = ls.reduce((s, l) => s + cost(l).base * l.qty, 0);
        const extra = inv?.otros_cargos ?? 0;
        const diff = inv?.base_imponible_total != null ? sumNet + extra - inv.base_imponible_total : null;
        // El transfer de algunos proveedores (Cofares) se calcula sobre el PVL y no sobre el neto: se deja algo de margen.
        // Cada línea redondea a céntimos: con muchas líneas la suma puede bailar unos céntimos.
        const tol = 0.1 + 0.005 * ls.length + (ls.some((l) => l.transfer) && inv?.base_imponible_total ? inv.base_imponible_total * 0.01 : 0);
        const isClosed = closed.has(doc.id);
        const isAbono = /abono/i.test(inv?.notas?.split(":")[0] ?? "");
        const isPromo = /Material promocional/i.test(inv?.notas ?? "");
        const nIssue = { price: 0, low: 0, new: 0 };
        for (const l of ls) {
          const k = issueOf(l);
          if (k) nIssue[k]++;
        }
        const allReady = doc.status === "ok" && ls.length > 0 && !nIssue.price && !nIssue.low && !nIssue.new && (diff == null || Math.abs(diff) < tol);
        return (
          <section key={doc.id} className={`mt-5 flex flex-col overflow-hidden ${cardCls}`}>
            <div
              role="button"
              tabIndex={0}
              onClick={() => toggleDoc(doc.id)}
              onKeyDown={(e) => e.key === "Enter" && toggleDoc(doc.id)}
              className="flex cursor-pointer select-none flex-wrap items-center gap-x-3 gap-y-1.5 px-5 py-3 hover:bg-slate-50 dark:hover:bg-slate-800/50"
            >
              <span className={`text-slate-400 transition-transform ${isClosed ? "-rotate-90" : ""}`}>▾</span>
              <div className="text-[15px] font-semibold text-ink dark:text-slate-100">{inv ? inv.proveedor : doc.name}</div>
              {inv && (
                <div className="text-sm text-slate-500">
                  {isAbono ? "Abono" : inv.tipo_documento === "albaran" ? "Albarán" : "Factura"} {inv.numero ?? ""}
                  {inv.fecha ? ` · ${inv.fecha.split("-").reverse().join("/")}` : ""}
                </div>
              )}
              {doc.status === "loading" && <div className="animate-pulse text-sm text-slate-500">{doc.progress ?? `Leyendo ${doc.name}…`}</div>}
              {doc.status === "error" && <div className="text-sm text-red-600">{doc.error}</div>}
              {isAbono && <span className={PILL.info}>↩ Abono</span>}
              {isPromo && <span className={PILL.brand}>🎁 Material promocional</span>}
              {diff != null &&
                (Math.abs(diff) < tol ? (
                  <span className={PILL.ok} title={extra ? `Con ${eur(extra)} € de portes u otros cargos` : undefined}>
                    ✓ Cuadra con la base · {eur(inv!.base_imponible_total)} €
                  </span>
                ) : (
                  <span className={PILL.bad}>
                    ⚠ No cuadra: líneas {eur(sumNet + extra)} € · base {eur(inv!.base_imponible_total)} €
                  </span>
                ))}
              {nIssue.price > 0 && <span className={PILL.warn}>{nIssue.price} sin precio</span>}
              {nIssue.low > 0 && <span className={PILL.bad}>{nIssue.low} margen bajo</span>}
              {nIssue.new > 0 && <span className={PILL.info}>{nIssue.new} {nIssue.new === 1 ? "producto nuevo" : "productos nuevos"}</span>}
              {allReady && <span className={PILL.brand}>Todo listo</span>}
              <span className="ml-auto text-xs text-slate-500">
                {ls.length} {ls.length === 1 ? "línea" : "líneas"}
              </span>
              <button
                className="text-sm text-slate-500 hover:text-red-600"
                onClick={(e) => {
                  e.stopPropagation();
                  removeDoc(doc.id);
                }}
              >
                Quitar
              </button>
            </div>
            {!isClosed && inv?.notas && <p className="mx-5 mb-3 rounded-lg bg-blue-50 px-3 py-2 text-sm text-blue-900 dark:bg-blue-950 dark:text-blue-200">{inv.notas}</p>}
            {!isClosed && doc.status !== "loading" && (
              <div className={`px-5 ${ls.length ? "order-last pb-3" : "py-3"}`}>
                <button className="text-sm text-brand-700 underline dark:text-brand-400" onClick={() => addManualLine(doc.id)}>
                  + Añadir línea
                </button>
              </div>
            )}
            {!isClosed && ls.length > 0 && (nIssue.price || nIssue.low || nIssue.new) > 0 && (
              <div className="flex flex-wrap gap-4 px-5 pb-2 text-xs text-slate-500">
                <span><i className="mr-1.5 inline-block h-3 w-1 rounded-sm bg-amber-500 align-[-2px]" />Falta «preu ara»</span>
                <span><i className="mr-1.5 inline-block h-3 w-1 rounded-sm bg-red-500 align-[-2px]" />Margen por debajo del {LOW_MARGIN} %</span>
                <span><i className="mr-1.5 inline-block h-3 w-1 rounded-sm bg-blue-500 align-[-2px]" />No está en la hoja</span>
              </div>
            )}
            {!isClosed && ls.length > 0 && (
              // La tabla se desplaza dentro de su caja: así la fila de títulos queda fija arriba.
              <div className="overflow-auto overscroll-contain" style={{ maxHeight: "calc(var(--work-h, 70dvh) - 96px)" }}>
                <table className="w-full text-sm">
                  <thead className="sticky top-0 z-10 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500 shadow-[inset_0_1px_0_#e2e8f0,inset_0_-1px_0_#e2e8f0] dark:bg-slate-800 dark:shadow-[inset_0_1px_0_#1e293b,inset_0_-1px_0_#1e293b]">
                    <tr className="[&>th]:px-2 [&>th]:py-2">
                      <th></th>
                      <th>CN</th>
                      <th className="min-w-72">Descripción</th>
                      <th className="text-right">Uds</th>
                      <th className="text-right">PVL</th>
                      <th className="text-right">Dto %</th>
                      <th className="text-right">Dto 2</th>
                      <th className="text-right">IVA</th>
                      <th className="text-right" title="Recargo de equivalencia (%)">RE</th>
                      <th title="Recargo transfer 1,7%">Transf.</th>
                      <th className="text-right">Coste</th>
                      <th className="text-right">Preu abans</th>
                      <th className="text-right">Preu ara</th>
                      <th className="text-right">Marge</th>
                      <th>Precio a margen</th>
                      <th>Laboratori</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ls.map((l) => {
                      const c = cost(l);
                      const pa = preuAraOf(l);
                      const m = margin(pa, c.total);
                      const prevPvl = l.match?.item.pvl;
                      const pvlChanged = prevPvl != null && l.pvl > 0 && Math.abs(prevPvl - l.pvl) > 0.01;
                      const issue = issueOf(l);
                      return (
                        <tr
                          key={l.id}
                          id={`l-${l.id}`}
                          className={`border-t border-slate-100 align-top dark:border-slate-800 [&>td]:px-2 [&>td]:py-2 ${issue ? ISSUE_ROW[issue] : ""} ${l.include ? "" : "opacity-40"}`}
                        >
                          <td className="pt-3 !pl-3">
                            <input type="checkbox" checked={l.include} onChange={(e) => update(l.id, { include: e.target.checked })} title="Incluir en el Excel" />
                          </td>
                          <td>
                            <div className="flex items-center gap-1.5">
                              <input className={`w-20 ${inputCls} tabular-nums`} value={l.cn} onChange={(e) => update(l.id, { cn: e.target.value })} onBlur={() => rematch(l.id)} />
                              <MatchBadge m={l.match} />
                            </div>
                          </td>
                          <td>
                            <input className={`w-full ${inputCls}`} value={l.desc} onChange={(e) => update(l.id, { desc: e.target.value })} onBlur={() => rematch(l.id)} placeholder="Descripción del producto" />
                            {(l.match || issue || l.cnGuess) && (
                              <div className="mt-1 text-xs text-slate-500">
                                {l.cnGuess && (
                                  <div className="font-medium text-violet-700 dark:text-violet-400">CN buscado por el nombre (no venía en la factura): {l.cnGuess} · compruébalo</div>
                                )}
                                {l.match && (
                                  <>
                                    fila {l.match.item.row}: {l.match.item.desc}
                                  </>
                                )}
                                {pvlChanged && (
                                  <span className="ml-1 font-medium text-amber-700 dark:text-amber-400">
                                    · PVL antes {eur(prevPvl)} → ahora {eur(l.pvl)}
                                  </span>
                                )}
                                {issue === "price" && <span className="font-semibold text-amber-700 dark:text-amber-400">{l.match ? " · " : ""}falta el precio de venta</span>}
                                {issue === "low" && (
                                  <span className="font-semibold text-red-700 dark:text-red-400">
                                    {l.match ? " · " : ""}margen {m?.toFixed(1).replace(".", ",")} %, por debajo del {LOW_MARGIN} %
                                  </span>
                                )}
                                {!l.match && l.include && <span className="font-semibold text-blue-700 dark:text-blue-400">{issue === "price" || issue === "low" ? " · " : ""}no está en la hoja: se añadirá como fila nueva</span>}
                              </div>
                            )}
                          </td>
                          <td className="text-right">
                            <NumInput w="w-12" value={l.qty} onChange={(v) => update(l.id, { qty: v ?? 1 })} />
                          </td>
                          <td className="text-right">
                            <NumInput value={l.pvl} onChange={(v) => update(l.id, { pvl: v ?? 0 })} />
                          </td>
                          <td className="text-right">
                            <NumInput w="w-14" value={l.dto1} onChange={(v) => update(l.id, { dto1: v ?? 0 })} />
                          </td>
                          <td className="text-right">
                            <NumInput w="w-12" value={l.dto2} onChange={(v) => update(l.id, { dto2: v ?? 0 })} />
                          </td>
                          <td className="text-right">
                            <select
                              className={inputCls}
                              value={l.iva}
                              onChange={(e) => {
                                const iva = Number(e.target.value);
                                update(l.id, { iva, re: RE_BY_IVA[iva] ?? 0 });
                              }}
                            >
                              {[21, 10, 4, 0].map((v) => (
                                <option key={v} value={v}>
                                  {v}%
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="text-right">
                            <NumInput w="w-14" value={l.re} onChange={(v) => update(l.id, { re: v ?? 0 })} />
                          </td>
                          <td className="pt-3 text-center">
                            <input type="checkbox" checked={l.transfer} onChange={(e) => update(l.id, { transfer: e.target.checked })} />
                          </td>
                          <td className="pt-3 text-right font-medium tabular-nums">{eur(c.total)}</td>
                          <td className="text-right">
                            <NumInput w="w-36" placeholder={farmatic ? "No está en Farmatic" : "Sube Farmatic"} value={l.preuAbans} onChange={(v) => update(l.id, { preuAbans: v })} />
                          </td>
                          <td className="text-right">
                            <NumInput value={pa} placeholder={issue === "price" ? "poner" : undefined} highlight={issue === "price"} onChange={(v) => update(l.id, { preuAra: v, target: null })} />
                          </td>
                          <td className="pt-2.5 text-right">
                            <span
                              className={`inline-block min-w-14 rounded-md px-1.5 py-0.5 text-center text-xs font-bold tabular-nums ${
                                m == null
                                  ? "text-slate-400"
                                  : m < LOW_MARGIN
                                    ? "bg-red-50 text-red-800 dark:bg-red-950 dark:text-red-300"
                                    : m < 30
                                      ? "bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-300"
                                      : "bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
                              }`}
                            >
                              {m == null ? "–" : `${m.toFixed(1).replace(".", ",")}%`}
                            </span>
                          </td>
                          <td>
                            <div className="flex gap-1">
                              {[30, 35, 40].map((pct) => {
                                const p = priceAt(c.total, pct);
                                const on = l.target === pct;
                                return (
                                  <button
                                    key={pct}
                                    title={`Poner precio para un ${pct}% de margen`}
                                    onClick={() => update(l.id, { target: pct })}
                                    className={`whitespace-nowrap rounded-md border px-1.5 py-1 text-xs tabular-nums hover:border-brand-600 hover:text-brand-700 ${on ? "border-brand-600 bg-brand-50 text-brand-800 dark:bg-brand-950 dark:text-brand-200" : "border-slate-200 dark:border-slate-700"}`}
                                  >
                                    <span className="text-slate-400">{pct}%</span> {eur(p)}
                                  </button>
                                );
                              })}
                            </div>
                          </td>
                          <td>
                            <input className={`w-28 ${inputCls}`} value={l.lab} onChange={(e) => update(l.id, { lab: e.target.value })} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        );
      })}
      </div>

      {lines.length > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-slate-200 bg-white/95 shadow-[0_-8px_24px_-16px_rgba(0,0,0,0.25)] backdrop-blur dark:border-slate-800 dark:bg-slate-950/95">
          <div className="mx-auto flex max-w-[1500px] flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5">
            <div className="flex items-center gap-3 text-sm">
              <div className="h-2 w-40 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                <div className="h-full rounded-full bg-gradient-to-r from-brand-500 to-brand-400 transition-all" style={{ width: `${included.length ? (ready / included.length) * 100 : 0}%` }} />
              </div>
              <span>
                <b>{ready}</b> de {included.length} líneas listas
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              {totals.price > 0 && (
                <button className={`${PILL.warn} hover:brightness-95`} onClick={() => jumpTo("price")} title="Ir a la siguiente">
                  {totals.price} sin precio →
                </button>
              )}
              {totals.low > 0 && (
                <button className={`${PILL.bad} hover:brightness-95`} onClick={() => jumpTo("low")} title="Ir a la siguiente">
                  {totals.low} margen bajo →
                </button>
              )}
              {totals.new > 0 && (
                <button className={`${PILL.info} hover:brightness-95`} onClick={() => jumpTo("new")} title="Ir al siguiente">
                  {totals.new} {totals.new === 1 ? "producto nuevo" : "productos nuevos"} →
                </button>
              )}
            </div>
            {busy && book && <span className="animate-pulse text-sm text-slate-500">{busy}</span>}
            <button
              disabled={!book || included.length === 0 || !!busy}
              onClick={save}
              className="ml-auto rounded-xl bg-brand-600 px-5 py-2.5 font-bold text-white shadow-[0_4px_14px_-6px_rgba(71,138,81,0.6)] hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none"
            >
              {!book
                ? "Abre primero el Excel de precios"
                : book.kind === "gsheet"
                  ? `Guardar ${included.length} ${included.length === 1 ? "fila" : "filas"} en Google Drive`
                  : "Descargar Excel actualizado"}
            </button>
          </div>
        </div>
      )}
    </main>
  );
}
