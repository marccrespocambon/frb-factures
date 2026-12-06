# Facturas → Preus i marges

Web para pasar las facturas y albaranes de proveedores al Excel **Preus i marges.xlsx** sin teclear a mano.

Es gratuita y privada: todo se hace en el navegador. Ni las facturas ni el Excel se envían a ningún servidor ni a ninguna IA.

## Cómo se usa

1. Se arrastra el Excel actual (`Preus i marges.xlsx`).
2. Se arrastran uno o varios PDFs de facturas o albaranes. Formatos que se leen solos:
   - **Logista Pharma**: facturas y albaranes de entrega.
   - **Hidalfarma**: facturas.
   - **Sisfarma**: facturas.
   - **Cofares**: albaranes (también transfer). Si hay unidades de regalo (3+1), se apuntan como Dto % (25%) y el descuento del laboratorio va en Dto 2.
   - **Cualquier otro proveedor**: se intenta leer con un lector genérico (busca la tabla de productos por sus cabeceras). Sale marcado como «Proveedor nuevo: leído de forma automática» y hay que revisarlo; la comprobación de la base imponible avisa si no cuadra. Si un proveedor falla a menudo, se le hace su lector propio.
   
   Para otro proveedor, o una factura en papel, se pulsa **Añadir una factura a mano** y se escriben las líneas. Al escribir el CN o la descripción se busca en el Excel y se rellenan el PVL, el descuento, el IVA y los precios de la última vez.
3. La web muestra una tabla por factura con:
   - CN, descripción, unidades, PVL, descuentos, IVA (el RE se pone solo según el IVA) y la casilla de transfer (1,7 %).
   - Si el producto ya está en el Excel: por **CN** (verde) o por **parecido de descripción** (≈, ámbar, hay que revisarlo). Se rellenan el CN, el *preu abans* (el último *preu ara* del Excel) y el laboratorio. Si el PVL ha cambiado respecto a la última vez, se avisa.
   - El coste con IVA y RE, el margen con el precio elegido y botones para poner el precio a un 30, 35 o 40 % de margen.
   - Comprueba que las líneas cuadran con la base imponible del documento.
4. Se revisa y se corrige lo que haga falta, y se pulsa **Descargar Excel actualizado**. Las filas se añaden al final de la hoja `preus` con las mismas fórmulas (F, G si es transfer, J, M, O–T), la fecha de revisión (U) y el laboratorio (V). El resto del libro no se toca.

## Desarrollo

```bash
npm install
npm run dev
```

## Despliegue en Vercel

1. Sube el repo a GitHub.
2. En Vercel: **Add New → Project** e importa el repo (detecta Next.js solo).
3. Deploy. La web es estática y cabe de sobra en el plan gratuito (Hobby).

### Guardar directamente en Google Drive (opcional)

Si «Preus i marges» es una hoja de cálculo de Google, la web puede abrirla y añadirle las filas sin descargar nada. Necesita un proyecto (gratuito) en Google Cloud con:

- APIs activadas: **Google Sheets API**, **Google Drive API** y **Google Picker API**.
- Pantalla de consentimiento OAuth (tipo «Externo»), con el permiso `drive.file`.
- Un **ID de cliente OAuth** de tipo «Aplicación web», con orígenes autorizados `https://frb-factures-rg7w.vercel.app` y `http://localhost:3456`.
- Una **clave de API**, restringida a esos sitios web y a la Google Picker API.

Variables de entorno en Vercel (Settings → Environment Variables) y después un Redeploy:

| Variable | Valor |
| --- | --- |
| `NEXT_PUBLIC_GOOGLE_CLIENT_ID` | ID de cliente OAuth (`….apps.googleusercontent.com`) |
| `NEXT_PUBLIC_GOOGLE_API_KEY` | Clave de API |
| `NEXT_PUBLIC_GOOGLE_APP_ID` | Número del proyecto de Google Cloud |

Sin estas variables, la web funciona como antes (subir el .xlsx y descargar la copia actualizada). Con el permiso `drive.file` la web solo puede tocar las hojas que se eligen en el selector de Drive.

## Añadir un proveedor nuevo

Los lectores están en `src/lib/pdf/parsers.ts`. Cada uno recibe las líneas de texto del PDF (con la posición de cada trozo) y devuelve las líneas de producto. Para añadir uno:

1. Escribe una función como `hidalfarma()` que reconozca las filas de producto de ese formato.
2. Regístrala en `PARSERS` con un `detect` que reconozca el documento (nombre o web del proveedor).
3. Comprueba que el aviso «Las líneas cuadran con la base imponible» sale en verde con varias facturas suyas.

Solo funciona con PDFs que tengan texto (los que envía el proveedor). Un escaneo o una foto no tiene texto: esas se meten a mano.

## Estructura

- `src/lib/pdf/read.ts`: saca el texto del PDF en el navegador (pdf.js).
- `src/lib/pdf/lines.ts`: agrupa el texto en líneas y lee números y fechas en formato español.
- `src/lib/pdf/parsers.ts`: un lector por formato de proveedor.
- `src/lib/calc.ts`: PVL unitario, % de descuento, coste y márgenes (las mismas fórmulas que el Excel).
- `src/lib/match.ts`: busca cada producto en el Excel por CN o por descripción.
- `src/lib/excel.ts`: lee el catálogo y añade las filas con ExcelJS.
- `src/app/page.tsx`: la pantalla.
