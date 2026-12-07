import type { Metadata, Viewport } from "next";
import { Geist } from "next/font/google";
import "./globals.css";

const geist = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Facturas → Preus i marges · Farmacia Riera Blanca",
  description: "Pasa las facturas de proveedores al Excel de precios y márgenes",
  appleWebApp: { capable: true, title: "Facturas RB", statusBarStyle: "default" },
};

export const viewport: Viewport = { themeColor: "#478a51" };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="es">
      <body className={`${geist.variable} antialiased`}>{children}</body>
    </html>
  );
}
