"use client";

import { groupLines, type Line, type RawItem } from "./lines";

/** Lee el texto de un PDF en el navegador (pdf.js). Las páginas escaneadas (sin texto) se leen con OCR. Nada sale del ordenador. */
export async function readPdfLines(file: File, onStatus?: (s: string) => void): Promise<{ lines: Line[]; ocr: boolean }> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const pages: RawItem[][] = [];
  let ocr = false;
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    let items = tc.items.filter((i): i is (typeof tc.items)[number] & RawItem => "str" in i) as RawItem[];
    if (items.map((i) => i.str).join("").replace(/\s/g, "").length < 20) {
      onStatus?.(`Leyendo el escaneo (OCR), página ${p} de ${doc.numPages}…`);
      const { ocrPage } = await import("./ocr");
      items = await ocrPage(page as unknown as Parameters<typeof ocrPage>[0]);
      ocr = true;
    }
    pages.push(items);
  }
  const lines = groupLines(pages);
  return { lines, ocr };
}
