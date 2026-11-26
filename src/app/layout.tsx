import type { Metadata } from "next";
import { IBM_Plex_Sans_Thai, JetBrains_Mono } from "next/font/google";
import "./globals.css";

const thaiSans = IBM_Plex_Sans_Thai({
  subsets: ["thai", "latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-thai",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-code",
  display: "swap",
});

export const metadata: Metadata = {
  title: "SQLCraft TH/EN — แปลงภาษาไทย/อังกฤษเป็น SQL พร้อมรันจริง",
  description:
    "แปลงคำถามภาษาไทยหรือภาษาอังกฤษเป็นคำสั่ง SQL ด้วยตัวแปลงแบบ Rule-Based + Foreign Key Graph พร้อมรันคิวรีจริงบนฐานข้อมูล Sakila และ University",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="th" className={`${thaiSans.variable} ${jetbrainsMono.variable}`}>
      <body className="antialiased selection:bg-indigo-100 selection:text-indigo-900">
        {children}
      </body>
    </html>
  );
}
