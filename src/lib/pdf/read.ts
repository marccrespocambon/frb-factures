"use client";

import { groupLines, type Line, type RawItem } from "./lines";

/** Lee el texto de un PDF en el navegador (pdf.js). Nada sale del ordenador. */
export async function readPdfLines(file: File): Promise<Line[]> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const pages: RawItem[][] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const tc = await (await doc.getPage(p)).getTextContent();
    pages.push(tc.items.filter((i): i is (typeof tc.items)[number] & RawItem => "str" in i) as RawItem[]);
  }
  return groupLines(pages);
}
