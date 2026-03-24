import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "DOL Web",
  description: "Monorepo base com Next.js no web e Expo no mobile.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="pt-BR">
      <body>{children}</body>
    </html>
  );
}
