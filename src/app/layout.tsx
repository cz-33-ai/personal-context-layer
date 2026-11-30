import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = {
  title: "Context · 个人上下文",
  description: "维护属于你的个人上下文，在不同 AI 中继续工作。",
};
export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
