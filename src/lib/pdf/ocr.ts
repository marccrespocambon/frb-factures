"use client";

import type { RawItem } from "./lines";

// OCR de páginas escaneadas (sin texto) con Tesseract, dentro del navegador: la imagen no sale del ordenador.
// Solo se descargan una vez el programa y el diccionario de español (de una CDN pública).

type PdfPage = {
  getViewport(o: { scale: number }): { width: number; height: number };
  render(o: { canvasContext: CanvasRenderingContext2D; viewport: unknown }): { promise: Promise<void> };
};

type Bbox = { x0: number; y0: number; x1: number; y1: number };
type OcrWord = { text: string; confidence: number; bbox: Bbox };
type OcrLine = { words: OcrWord[]; bbox: Bbox };
type OcrPage = { blocks: { paragraphs: { lines: OcrLine[] }[] }[] | null };

type TWorker = {
  recognize(img: HTMLCanvasElement, o?: object, out?: object): Promise<{ data: OcrPage }>;
  setParameters(p: Record<string, string>): Promise<unknown>;
};
let workerP: Promise<TWorker> | null = null;

async function worker(): Promise<TWorker> {
  workerP ??= (async () => {
    const { createWorker } = await import("tesseract.js");
    const w = (await createWorker("spa")) as unknown as TWorker;
    // Bloque de texto uniforme: mantiene juntas las filas de las tablas.
    await w.setParameters({ tessedit_pageseg_mode: "6", preserve_interword_spaces: "1" });
    return w;
  })();
  return workerP;
}

function rotate(src: HTMLCanvasElement, deg: number, maxSide = Infinity) {
  const k = Math.min(1, maxSide / Math.max(src.width, src.height));
  const w = Math.round(src.width * k);
  const h = Math.round(src.height * k);
  const c = document.createElement("canvas");
  const side = deg === 90 || deg === 270;
  c.width = side ? h : w;
  c.height = side ? w : h;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate((deg * Math.PI) / 180);
  ctx.drawImage(src, -w / 2, -h / 2, w, h);
  return c;
}

const linesOf = (p: OcrPage) => (p.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((pa) => pa.lines));

/** Lo bien que se lee una orientación: palabras reconocidas con confianza y que parecen palabras o importes. */
function score(p: OcrPage) {
  let s = 0;
  for (const l of linesOf(p))
    for (const w of l.words) if (w.confidence > 60 && /^([A-Za-zÁÉÍÓÚÑáéíóúñ]{3,}|\d+[.,]\d{2})$/.test(w.text.replace(/[.,:;()]$/, ""))) s += w.confidence;
  return s;
}

/** Texto de una página escaneada, en el mismo formato que pdf.js (puntos, y hacia arriba). */
export async function ocrPage(page: PdfPage): Promise<RawItem[]> {
  const v1 = page.getViewport({ scale: 1 });
  // ~300 ppp, sin pasar de 3500 px por lado.
  const scale = Math.min(300 / 72, 3500 / Math.max(v1.width, v1.height));
  const vp = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(vp.width);
  canvas.height = Math.ceil(vp.height);
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;

  const w = await worker();
  // Orientación: una pasada rápida en pequeño para cada giro y se queda la que mejor se lee.
  let best = { deg: 0, s: -1 };
  for (const deg of [0, 90, 270, 180]) {
    const { data } = await w.recognize(rotate(canvas, deg, 1400), {}, { text: false, blocks: true });
    const s = score(data);
    if (s > best.s) best = { deg, s };
  }
  const img = rotate(canvas, best.deg);
  const { data } = await w.recognize(img, {}, { text: false, blocks: true });

  // Píxeles → puntos (como un PDF de verdad: la página mide lo mismo que el original, ya girada).
  const side = best.deg === 90 || best.deg === 270;
  const k = (side ? v1.height : v1.width) / img.width;
  const pageH = img.height * k;
  const out: RawItem[] = [];
  for (const line of linesOf(data)) {
    const words = line.words.filter((wd) => wd.text.trim() && wd.confidence > 20);
    if (!words.length) continue;
    // Toda la línea a la misma altura (la de su base), aunque la hoja esté un poco torcida.
    const ys = words.map((wd) => wd.bbox.y1).sort((a, b) => a - b);
    const y = pageH - ys[Math.floor(ys.length / 2)] * k;
    const hgt = Math.max(...words.map((wd) => wd.bbox.y1 - wd.bbox.y0));
    // Palabras seguidas (separadas por un espacio normal) forman una celda; un hueco grande, otra columna.
    let cur: { s: string; x0: number; x1: number } | null = null;
    const flush = () => {
      if (cur) out.push({ str: cur.s, transform: [1, 0, 0, 1, cur.x0 * k, y], width: (cur.x1 - cur.x0) * k });
    };
    for (const wd of words) {
      // Las rayas de la tabla salen como «|»: separan columnas.
      if (/^[|│¦]+$/.test(wd.text)) {
        flush();
        cur = null;
        continue;
      }
      wd.text = wd.text.replace(/^[|│¦]+|[|│¦]+$/g, "");
      if (!wd.text) continue;
      if (cur && wd.bbox.x0 - cur.x1 < hgt * 0.55) {
        cur.s += " " + wd.text;
        cur.x1 = wd.bbox.x1;
      } else {
        flush();
        cur = { s: wd.text, x0: wd.bbox.x0, x1: wd.bbox.x1 };
      }
    }
    flush();
  }
  return out;
}
