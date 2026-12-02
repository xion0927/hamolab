import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "HamoLab — Score Studio",
  description: "A focused score-writing workspace for a cappella arrangers.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ja">
      <body>{children}</body>
    </html>
  );
}
