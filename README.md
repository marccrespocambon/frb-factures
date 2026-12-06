# Facturas → Preus i marges

Web para pasar las facturas y albaranes de proveedores al Excel **Preus i marges.xlsx** sin teclear a mano.

## Cómo se usa

1. Se arrastra el Excel actual (`Preus i marges.xlsx`).
2. Se arrastran una o varias facturas o albaranes (PDF o foto del móvil).
3. Claude lee cada documento y la web muestra una tabla por factura con:
   - CN, descripción, unidades, PVL, descuentos, IVA (el RE se pone solo según el IVA).
   - Si el producto ya está en el Excel: por **CN** (verde) o por **parecido de descripción** (≈, ámbar, hay que revisarlo). Se rellenan el CN, el *preu abans* (el último *preu ara* del Excel) y el laboratorio. Si el PVL ha cambiado respecto a la última vez, se avisa.
   - El coste con IVA y RE, el margen con el precio elegido y botones para poner el precio a un 30, 35 o 40 % de margen.
   - Comprueba que las líneas cuadran con la base imponible de la factura.
4. Se revisa y se corrige lo que haga falta, y se pulsa **Descargar Excel actualizado**. Las filas se añaden al final de la hoja `preus`, con las mismas fórmulas (F, G si es transfer, J, M, O–T), la fecha de revisión (U) y el laboratorio (V). El resto del libro no se toca.

El Excel no sale del navegador: solo se envía a Claude la factura, para leerla. No hay base de datos.

## Desarrollo

```bash
npm install
cp .env.example .env.local   # y pon tu ANTHROPIC_API_KEY
npm run dev
```

Para probar la pantalla sin gastar llamadas, `EXTRACT_MOCK_DIR=/ruta/a/jsons npm run dev` hace que `/api/extract` devuelva `<nombre del archivo>.json` de esa carpeta (solo en desarrollo).

## Despliegue en Vercel

1. Sube el repo a GitHub.
2. En Vercel: **Add New → Project**, importa el repo (detecta Next.js solo).
3. En **Settings → Environment Variables** añade `ANTHROPIC_API_KEY`.
4. Deploy.

Nota: la función de lectura puede tardar 20–60 s con facturas largas. `maxDuration` está en 120 s, así que en el plan Hobby de Vercel hace falta que *Fluid compute* esté activado (lo está por defecto en proyectos nuevos).

## Estructura

- `src/app/api/extract/route.ts`: llama a Claude (`claude-opus-5-5`) con el PDF o la imagen y devuelve las líneas como JSON validado (`src/lib/schema.ts`).
- `src/lib/calc.ts`: PVL unitario, % de descuento, coste y márgenes (las mismas fórmulas que el Excel).
- `src/lib/match.ts`: busca cada producto en el Excel por CN o por descripción.
- `src/lib/excel.ts`: lee el catálogo y añade las filas con ExcelJS.
- `src/app/page.tsx`: la pantalla.
