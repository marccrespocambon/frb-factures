"use client";

import type { NewRow } from "@/lib/excel";

export type Saved = { rows: NewRow[]; first: number; where: string; url?: string; msg: string };

const f2 = (n: number | null | undefined, d = 2) => (n == null || !Number.isFinite(n) ? "" : n.toLocaleString("es-ES", { minimumFractionDigits: d, maximumFractionDigits: d }));

/** Mismas fórmulas que la hoja (columnas F, G, J y M). */
function calc(r: NewRow) {
  const a = r.pvl - r.pvl * (r.dto1 / 100);
  const net = a - a * (r.dto2 / 100);
  const base = r.transfer ? net + (1.7 * net) / 100 : net;
  const cost = base + base * (r.iva / 100) + base * (r.re / 100);
  const marge = r.preuAra ? (100 * (r.preuAra - cost)) / r.preuAra : null;
  return { net, transfer: r.transfer ? base : 0, cost, marge };
}

/** Vista previa de las filas que se acaban de añadir a la hoja, tal como quedan. */
export default function SavedPreview({ saved, onClose }: { saved: Saved; onClose: () => void }) {
  const date = saved.rows[0]?.date;
  const fecha = date ? `${String(date.getUTCDate()).padStart(2, "0")}/${String(date.getUTCMonth() + 1).padStart(2, "0")}/${date.getUTCFullYear()}` : "";
  const last = saved.first + saved.rows.length - 1;
  return (
    <section id="saved-preview" className="mt-5 overflow-hidden rounded-2xl border border-emerald-200 bg-white shadow-sm dark:border-emerald-900 dark:bg-slate-900">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-emerald-100 bg-emerald-50 px-5 py-3 dark:border-emerald-900 dark:bg-emerald-950">
        <div className="grid h-7 w-7 place-items-center rounded-full bg-emerald-600 text-sm font-bold text-white">✓</div>
        <div>
          <div className="font-semibold text-emerald-900 dark:text-emerald-100">
            {saved.rows.length} {saved.rows.length === 1 ? "fila añadida" : "filas añadidas"} a «{saved.where}» · filas {saved.first} a {last} · {fecha}
          </div>
          <div className="text-sm text-emerald-800 dark:text-emerald-300">{saved.msg}</div>
        </div>
        <div className="ml-auto flex items-center gap-3 print:hidden">
          {saved.url && (
            <a className="text-sm text-brand-700 underline dark:text-brand-400" href={saved.url} target="_blank" rel="noreferrer">
              Abrir la hoja
            </a>
          )}
          <button className="rounded-lg border border-brand-500 px-3 py-1.5 text-sm font-medium text-brand-700 hover:bg-brand-50 dark:text-brand-300 dark:hover:bg-brand-950" onClick={() => window.print()}>
            🖨 Imprimir
          </button>
          <button className="text-sm text-slate-500 hover:text-slate-800 dark:hover:text-slate-200" onClick={onClose}>
            Cerrar
          </button>
        </div>
      </div>
      <div className="overflow-auto overscroll-contain" style={{ maxHeight: "calc(var(--work-h, 70dvh) - 24px)" }}>
        <table className="w-full text-sm tabular-nums">
          <thead className="sticky top-0 z-10 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500 shadow-[inset_0_-1px_0_#e2e8f0] dark:bg-slate-800 dark:shadow-[inset_0_-1px_0_#1e293b]">
            <tr className="[&>th]:px-2 [&>th]:py-2 [&>th]:font-semibold">
              <th className="text-right">Fila</th>
              <th>CN</th>
              <th>Descripció</th>
              <th className="text-right">PVL</th>
              <th className="text-right">Dto</th>
              <th className="text-right">Dto 2</th>
              <th className="text-right">Net</th>
              <th className="text-right">Transf.</th>
              <th className="text-right">IVA</th>
              <th className="text-right">RE</th>
              <th className="text-right">Cost</th>
              <th className="text-right">Preu abans</th>
              <th className="text-right">Preu ara</th>
              <th className="text-right">Marge</th>
              <th>Laboratori</th>
            </tr>
          </thead>
          <tbody>
            {saved.rows.map((r, i) => {
              const c = calc(r);
              return (
                <tr key={i} className="border-t border-slate-100 dark:border-slate-800 [&>td]:px-2 [&>td]:py-1.5">
                  <td className="text-right text-slate-400">{saved.first + i}</td>
                  <td>{r.cn ?? ""}</td>
                  <td className="min-w-64">{r.desc}</td>
                  <td className="text-right">{f2(r.pvl)}</td>
                  <td className="text-right">{f2(r.dto1, 0)}</td>
                  <td className="text-right">{f2(r.dto2, 0)}</td>
                  <td className="text-right">{f2(c.net)}</td>
                  <td className="text-right">{r.transfer ? f2(c.transfer) : ""}</td>
                  <td className="text-right">{f2(r.iva, 0)}%</td>
                  <td className="text-right">{f2(r.re, 1)}</td>
                  <td className="text-right font-medium">{f2(c.cost)}</td>
                  <td className="text-right">{f2(r.preuAbans)}</td>
                  <td className="text-right font-semibold">{f2(r.preuAra)}</td>
                  <td className="text-right">{c.marge == null ? "" : `${f2(c.marge, 1)}%`}</td>
                  <td>{r.lab ?? ""}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
