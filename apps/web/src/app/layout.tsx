import type { Metadata, Viewport } from "next";
import { AppSetup } from "@/components/install-app";
import { ThemeProvider } from "@/components/theme-provider";
import { BROWSER_BAR_COLORS, THEME_INIT_SCRIPT } from "@/core/theme";
import "@fontsource-variable/nunito";
import "@fontsource-variable/jetbrains-mono";
import "katex/dist/katex.min.css";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "LearnStep - Hiểu thêm mỗi ngày",
    template: "%s | LearnStep",
  },
  applicationName: "LearnStep",
  appleWebApp: { capable: true, title: "LearnStep", statusBarStyle: "default" },
  formatDetection: { telephone: false },
  description:
    "LearnStep giúp bạn tự học Giải tích, Đại số tuyến tính và Vật lý từ tài liệu riêng, với trợ giảng AI giải thích từng bước và trích dẫn nguồn.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  // Keep the message box above the on-screen keyboard.
  interactiveWidget: "resizes-content",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: BROWSER_BAR_COLORS.light },
    { media: "(prefers-color-scheme: dark)", color: BROWSER_BAR_COLORS.dark },
  ],
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="vi" data-scroll-behavior="smooth" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body>
        <ThemeProvider>{children}</ThemeProvider>
        <AppSetup />
      </body>
    </html>
  );
}
