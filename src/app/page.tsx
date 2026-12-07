"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type ExcelJS from "exceljs";
import type { Invoice } from "@/lib/schema";
import { cost, eur, margin, normalizeLine, priceForMargin, RE_BY_IVA } from "@/lib/calc";
import { findMatch, normCN, type CatalogRow, type Match } from "@/lib/match";
import { appendRows, loadWorkbook, readCatalog, toBlob, lastDataRow } from "@/lib/excel";
import { readPdfLines } from "@/lib/pdf/read";
import InstallButton from "@/components/InstallButton";
import { parseInvoice } from "@/lib/pdf/parsers";
import { appendToSheet, driveEnabled, getToken, preloadGoogle, NoAccessError, pickSpreadsheet, readSheet, rememberedFile, rememberFile, type SheetFile } from "@/lib/gsheet";

type Book =
  | { kind: "xlsx"; wb: ExcelJS.Workbook; ws: ExcelJS.Worksheet; name: string; last: number }
  | { kind: "gsheet"; id: string; name: string; last: number };

type Doc = { id: string; name: string; status: "loading" | "ok" | "error"; invoice?: Invoice; error?: string };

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
};

let seq = 0;
const uid = () => `${Date.now().toString(36)}-${seq++}`;

function prefill(cat: CatalogRow[], cn: string, desc: string, labDefault: string | null) {
  const m = findMatch(cat, cn || null, desc);
  return {
    match: m,
    cn: cn || m?.item.cn || "",
    // El «preu abans» saldrá de la base de datos (Farmatic). Hasta tenerla, se deja vacío.
    preuAbans: null,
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

function toNum(v: string): number | null {
  if (v.trim() === "") return null;
  const n = Number(v.replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

const inputCls =
  "rounded-md border border-slate-300 bg-white px-1.5 py-1 focus:border-brand-600 focus:outline-none dark:border-slate-600 dark:bg-slate-900";

function NumInput({ value, onChange, w = "w-20", placeholder }: { value: number | null; onChange: (n: number | null) => void; w?: string; placeholder?: string }) {
  const [text, setText] = useState<string | null>(null);
  return (
    <input
      inputMode="decimal"
      className={`${w} ${inputCls} text-right tabular-nums placeholder:text-xs placeholder:text-amber-600 dark:placeholder:text-amber-400`}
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

function Drop({ accept, multiple, onFiles, children }: { accept: string; multiple?: boolean; onFiles: (f: File[]) => void; children: React.ReactNode }) {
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
      className={`cursor-pointer rounded-xl border-2 border-dashed p-6 text-center transition ${over ? "border-brand-600 bg-brand-50 dark:bg-brand-950" : "border-slate-300 hover:border-brand-500 dark:border-slate-600"}`}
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
  const [docs, setDocs] = useState<Doc[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [bookError, setBookError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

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
    setLines((prev) => prev.map((l) => ({ ...l, ...prefill(cat, l.cn, l.desc, l.lab || null) })));
  }

  /** Abre la hoja de Google: la última usada, o la que se elija en el selector de Drive. */
  async function openDrive(choose: boolean) {
    setBookError(null);
    setDone(null);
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
      applyCatalog(sheet.catalog);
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
            const inv: Invoice = parseInvoice(await readPdfLines(file));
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
                  ...prefill(catalog, cn, l.descripcion, inv.laboratorio ?? inv.proveedor),
                } satisfies Line;
              }),
            ]);
          } catch (e) {
            setDocs((d) => d.map((x) => (x.id === id ? { ...x, status: "error", error: e instanceof Error ? e.message : String(e) } : x)));
          }
        }),
      );
    },
    [catalog],
  );

  const update = (id: string, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.id === id ? { ...l, ...patch } : l)));

  const addManualLine = (docId: string) =>
    setLines((ls) => [
      ...ls,
      { id: uid(), docId, include: true, cn: "", desc: "", qty: 1, pvl: 0, dto1: 0, dto2: 0, iva: 21, re: 5.2, transfer: false, preuAbans: null, preuAra: null, target: DEFAULT_MARGIN, lab: "", match: null },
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
        const p = prefill(catalog, normCN(l.cn) ?? "", l.desc, l.lab || null);
        // En una línea a mano aún sin precio, se rellenan PVL y descuento con lo último del Excel.
        const fromExcel = l.pvl === 0 && p.match ? { pvl: p.match.item.pvl ?? 0, dto1: p.match.item.dto1 ?? 0, iva: p.match.item.iva ?? l.iva, re: p.match.item.re ?? l.re } : {};
        return { ...l, ...fromExcel, match: p.match, cn: p.cn, preuAbans: l.preuAbans ?? p.preuAbans, lab: l.lab || p.lab };
      }),
    );
  const removeDoc = (id: string) => {
    setDocs((d) => d.filter((x) => x.id !== id));
    setLines((ls) => ls.filter((l) => l.docId !== id));
  };

  const included = lines.filter((l) => l.include && l.desc.trim());
  const missingPrice = included.filter((l) => !preuAraOf(l)).length;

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
        re: l.re,
        preuAbans: l.preuAbans,
        preuAra: preuAraOf(l),
        date,
        lab: l.lab || null,
      }));
  }

  function finish(msg: string) {
    setDone(msg);
    setLines([]);
    setDocs([]);
  }

  async function save() {
    if (!book) return;
    if (book.kind === "gsheet") return saveDrive(book);
    const today = new Date();
    const first = book.last + 1;
    const last = appendRows(book.ws, newRows());
    const blob = await toBlob(book.wb);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = book.name.replace(/(\s*\(\d{4}-\d{2}-\d{2}\))?\.xlsx$/i, "") + ` (${today.toISOString().slice(0, 10)}).xlsx`;
    a.click();
    URL.revokeObjectURL(a.href);
    setCatalog(readCatalog(book.ws));
    setBook({ ...book, last });
    finish(`Descargado. Se han añadido ${included.length} filas (de la ${first} a la ${last}). Puedes seguir subiendo facturas: se añadirán detrás.`);
  }

  async function saveDrive(b: Extract<Book, { kind: "gsheet" }>) {
    setBusy("Guardando en Google Drive…");
    try {
      const t = await getToken();
      const { first, last } = await appendToSheet(t, b.id, newRows());
      const sheet = await readSheet(t, b);
      setCatalog(sheet.catalog);
      setBook({ ...b, last: sheet.last });
      finish(`Guardado en «${b.name}». Se han añadido ${last - first + 1} filas (de la ${first} a la ${last}). Si algo no está bien, en la hoja: Archivo → Historial de versiones.`);
    } catch (e) {
      setBookError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <main className="mx-auto max-w-[1500px] px-4 pb-32 pt-8">
      <header className="mb-8 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="h-1.5 bg-gradient-to-r from-brand-500 via-brand-400 to-ink" />
        <div className="flex items-start gap-5 px-6 py-5">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-rb.png" alt="Farmacia Riera Blanca" className="h-16 w-auto shrink-0" />
          <div>
            <div className="text-xs font-semibold uppercase tracking-[0.18em] text-brand-600 dark:text-brand-400">Farmacia Riera Blanca</div>
            <h1 className="text-2xl font-semibold tracking-tight text-ink dark:text-slate-100">Facturas → Preus i marges</h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              Abre la hoja de precios y sube los PDFs de las facturas o albaranes. Los PDFs se leen en tu ordenador: solo se escribe en tu hoja de Google. Revisa los datos, pon el precio y guarda las filas nuevas en la hoja.
            </p>
          </div>
          <div className="ml-auto shrink-0">
            <InstallButton />
          </div>
        </div>
      </header>

      <section className="grid gap-4 md:grid-cols-2">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <h2 className="mb-3 flex items-center gap-2 font-medium text-ink dark:text-slate-100"><span className="grid h-6 w-6 place-items-center rounded-full bg-brand-500 text-xs font-semibold text-white">1</span>Excel de precios</h2>
          {book ? (
            <div className="flex items-center justify-between gap-4 rounded-lg bg-emerald-50 px-4 py-3 text-sm dark:bg-emerald-950">
              <div>
                <div className="font-medium">
                  {book.kind === "gsheet" ? (
                    <a className="underline" href={`https://docs.google.com/spreadsheets/d/${book.id}/edit`} target="_blank" rel="noreferrer">
                      {book.name}
                    </a>
                  ) : (
                    book.name
                  )}
                  {book.kind === "gsheet" && <span className="ml-2 text-xs font-normal text-slate-500">Google Drive</span>}
                </div>
                <div className="text-slate-600 dark:text-slate-400">
                  {catalog.length.toLocaleString("es-ES")} productos · las filas nuevas irán a partir de la {book.last + 1}
                </div>
              </div>
              <button className="text-brand-700 underline dark:text-brand-400" onClick={() => setBook(null)}>
                Cambiar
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
                  {busy && <span className="animate-pulse text-sm text-slate-500">{busy}</span>}
                </div>
              )}
              <Drop accept=".xlsx" onFiles={loadExcel}>
                <div className="font-medium">{driveEnabled ? "O arrastra un «Preus i marges.xlsx»" : "Arrastra «Preus i marges.xlsx»"}</div>
                <div className="text-sm text-slate-500">o haz clic para elegirlo{driveEnabled ? " (se descargará una copia actualizada)" : ""}</div>
              </Drop>
            </>
          )}
          {bookError && <p className="mt-2 text-sm text-red-600">{bookError}</p>}
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <h2 className="mb-3 flex items-center gap-2 font-medium text-ink dark:text-slate-100"><span className="grid h-6 w-6 place-items-center rounded-full bg-brand-500 text-xs font-semibold text-white">2</span>Facturas y albaranes</h2>
          <Drop accept="application/pdf" multiple onFiles={addInvoices}>
            <div className="font-medium">Arrastra los PDFs</div>
            <div className="text-sm text-slate-500">De cualquier proveedor (más de 60 con lector propio) · varios a la vez</div>
          </Drop>
          <button className="mt-3 text-sm text-brand-700 underline dark:text-brand-400" onClick={addManualDoc}>
            + Añadir una factura a mano (en papel o escaneada)
          </button>
        </div>
      </section>

      {done && <div className="mt-4 rounded-lg bg-emerald-50 px-4 py-3 text-sm text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200">✓ {done}</div>}

      {docs.map((doc) => {
        const ls = lines.filter((l) => l.docId === doc.id);
        const inv = doc.invoice;
        const sumNet = ls.reduce((s, l) => s + cost(l).base * l.qty, 0);
        const extra = inv?.otros_cargos ?? 0;
        const diff = inv?.base_imponible_total != null ? sumNet + extra - inv.base_imponible_total : null;
        // El transfer de algunos proveedores (Cofares) se calcula sobre el PVL y no sobre el neto: se deja algo de margen.
        // Cada línea redondea a céntimos: con muchas líneas la suma puede bailar unos céntimos.
        const tol = 0.1 + 0.005 * ls.length + (ls.some((l) => l.transfer) && inv?.base_imponible_total ? inv.base_imponible_total * 0.01 : 0);
        return (
          <section key={doc.id} className="mt-6 flex flex-col rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-slate-200 px-5 py-3 dark:border-slate-800">
              <div className="font-medium">{inv ? `${inv.proveedor} · ${inv.tipo_documento} ${inv.numero ?? ""}` : doc.name}</div>
              {inv?.fecha && <div className="text-sm text-slate-500">{inv.fecha}</div>}
              {doc.status === "loading" && <div className="animate-pulse text-sm text-slate-500">Leyendo {doc.name}…</div>}
              {doc.status === "error" && <div className="text-sm text-red-600">{doc.error}</div>}
              {diff != null && (
                <div className={`text-sm ${Math.abs(diff) < tol ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400"}`}>
                  {Math.abs(diff) < tol
                    ? `✓ Las líneas cuadran con la base imponible (${eur(inv!.base_imponible_total)} €${extra ? `, con ${eur(extra)} € de portes u otros cargos` : ""})`
                    : `⚠ Las líneas suman ${eur(sumNet)} € y la base imponible es ${eur(inv!.base_imponible_total)} €: revisa`}
                </div>
              )}
              <button className="ml-auto text-sm text-slate-500 hover:text-red-600" onClick={() => removeDoc(doc.id)}>
                Quitar
              </button>
            </div>
            {inv?.notas && <p className="px-5 pt-3 text-sm text-amber-700 dark:text-amber-400">Nota: {inv.notas}</p>}
            {doc.status !== "loading" && (
              <div className={`px-5 ${ls.length ? "order-last pb-3" : "py-3"}`}>
                <button className="text-sm text-brand-700 underline dark:text-brand-400" onClick={() => addManualLine(doc.id)}>
                  + Añadir línea
                </button>
              </div>
            )}
            {ls.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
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
                      return (
                        <tr key={l.id} className={`border-t border-slate-100 align-top dark:border-slate-800 [&>td]:px-2 [&>td]:py-2 ${l.include ? "" : "opacity-40"}`}>
                          <td className="pt-3">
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
                            {l.match && (
                              <div className="mt-1 text-xs text-slate-500">
                                fila {l.match.item.row}: {l.match.item.desc}
                                {pvlChanged && (
                                  <span className="ml-1 font-medium text-amber-700 dark:text-amber-400">
                                    · PVL antes {eur(prevPvl)} → ahora {eur(l.pvl)}
                                  </span>
                                )}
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
                            <NumInput w="w-36" placeholder="Falta base de datos" value={l.preuAbans} onChange={(v) => update(l.id, { preuAbans: v })} />
                          </td>
                          <td className="text-right">
                            <NumInput value={pa} onChange={(v) => update(l.id, { preuAra: v, target: null })} />
                          </td>
                          <td
                            className={`pt-3 text-right font-medium tabular-nums ${m == null ? "" : m < 20 ? "text-red-600" : m < 30 ? "text-amber-700 dark:text-amber-400" : "text-emerald-700 dark:text-emerald-400"}`}
                          >
                            {m == null ? "–" : `${m.toFixed(1)}%`}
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

      {lines.length > 0 && (
        <div className="fixed inset-x-0 bottom-0 border-t border-slate-200 bg-white/95 backdrop-blur dark:border-slate-800 dark:bg-slate-950/95">
          <div className="mx-auto flex max-w-[1500px] flex-wrap items-center gap-4 px-4 py-3">
            <div className="text-sm">
              <b>{included.length}</b> filas para añadir
              {missingPrice > 0 && <span className="ml-2 text-amber-700 dark:text-amber-400">· {missingPrice} sin «preu ara»</span>}
            </div>
            {busy && book && <span className="animate-pulse text-sm text-slate-500">{busy}</span>}
            <button
              disabled={!book || included.length === 0 || !!busy}
              onClick={save}
              className="ml-auto rounded-lg bg-brand-600 px-4 py-2 font-medium text-white shadow-sm hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {!book ? "Abre primero el Excel de precios" : book.kind === "gsheet" ? "Guardar en Google Drive" : "Descargar Excel actualizado"}
            </button>
          </div>
        </div>
      )}
    </main>
  );
}
