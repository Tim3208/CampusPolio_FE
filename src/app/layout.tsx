import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

import { ensureProjectMockContractRegistered } from "@/entities/project";
import { AppHeader } from "@/widgets/header";
import { analyticsConfig } from "@/shared/config/analytics";
import { GoogleAnalytics } from "@/shared/lib/analytics";

ensureProjectMockContractRegistered();

export const metadata: Metadata = {
  title: "CampusPolio",
  description: "CampusPolio Next.js application",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: ReactNode;
}>) {
  return (
    <html lang="ko" className="h-full antialiased">
      <body className="flex min-h-screen flex-col">
        <GoogleAnalytics {...analyticsConfig} />
        <AppHeader />
        <div className="flex flex-1 flex-col">{children}</div>
      </body>
    </html>
  );
}
