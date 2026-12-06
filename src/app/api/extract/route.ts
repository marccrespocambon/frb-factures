import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { InvoiceSchema } from "@/lib/schema";

export const runtime = "nodejs";
export const maxDuration = 120;

const client = new Anthropic();

const SYSTEM = `Eres un asistente que transcribe facturas y albaranes de proveedores de una farmacia española.
Devuelve TODAS las líneas de producto de todas las páginas, sin inventar nada.

Reglas:
- Copia los números exactamente como aparecen (convierte "1.234,56" a 1234.56).
- No calcules: si la factura da el importe bruto total de la línea y no el precio unitario, deja precio_unitario en null y rellena importe_bruto. Si el descuento viene en euros, ponlo en descuento_importe (positivo).
- Si hay dos descuentos encadenados en la misma línea (p. ej. "20,00  5,00"), ponlos en descuento_pct_1 y descuento_pct_2.
- Un descuento que aparece en una fila aparte justo debajo de un producto (p. ej. "Descuento Dto.1 35,00%") pertenece a ese producto.
- codigo_nacional solo si hay una columna C.N./Código Nacional (o un artículo de 6-7 cifras que claramente lo es). Los códigos de material internos van en referencia_proveedor.
- Ignora lotes, caducidades, portes, textos legales y líneas que no sean productos.
- Si algo es ilegible o dudoso, dilo en notas.`;

export async function POST(req: Request) {
  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return Response.json({ error: "Falta el archivo" }, { status: 400 });

  // Solo para desarrollo local: devuelve una extracción guardada en vez de llamar a la API.
  const mockDir = process.env.EXTRACT_MOCK_DIR;
  if (mockDir && process.env.NODE_ENV !== "production") {
    const { readFile } = await import("node:fs/promises");
    const path = await import("node:path");
    const raw = await readFile(path.join(mockDir, `${path.basename(file.name)}.json`), "utf8").catch(() => null);
    if (!raw) return Response.json({ error: `Sin datos de prueba para ${file.name}` }, { status: 404 });
    return Response.json({ invoice: InvoiceSchema.parse(JSON.parse(raw)) });
  }

  const data = Buffer.from(await file.arrayBuffer()).toString("base64");
  const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
  const mediaType = (["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.type) ? file.type : "image/jpeg") as
    | "image/jpeg"
    | "image/png"
    | "image/webp"
    | "image/gif";

  try {
    const response = await client.beta.messages.parse({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "medium", format: betaZodOutputFormat(InvoiceSchema) },
      system: SYSTEM,
      messages: [
        {
          role: "user",
          content: [
            isPdf
              ? { type: "document", source: { type: "base64", media_type: "application/pdf", data } }
              : { type: "image", source: { type: "base64", media_type: mediaType, data } },
            { type: "text", text: "Transcribe este documento." },
          ],
        },
      ],
    });

    if (response.stop_reason === "refusal") {
      return Response.json({ error: "El modelo no ha podido procesar este documento." }, { status: 422 });
    }
    if (response.stop_reason === "max_tokens" || !response.parsed_output) {
      return Response.json({ error: "No se ha podido leer la factura completa. Prueba a subirla por páginas." }, { status: 422 });
    }
    return Response.json({ invoice: response.parsed_output, usage: response.usage });
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) {
      return Response.json({ error: "Falta o es incorrecta la ANTHROPIC_API_KEY en el servidor." }, { status: 500 });
    }
    if (err instanceof Anthropic.RateLimitError) {
      return Response.json({ error: "Demasiadas peticiones, espera un momento y reintenta." }, { status: 429 });
    }
    if (err instanceof Anthropic.APIError) {
      return Response.json({ error: `Error de la API (${err.status}): ${err.message}` }, { status: 502 });
    }
    throw err;
  }
}
