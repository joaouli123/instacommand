"use client"

import { usePathname } from "next/navigation"
import { Sidebar } from "./Sidebar"
import { Header } from "./Header"

export function AppShell({ children, hasBrowserSession }: { children: React.ReactNode; hasBrowserSession: boolean }) {
  const pathname = usePathname()

  // Public legal documents must remain accessible without an authenticated workspace.
  // The OAuth consent screen also renders without the workspace chrome.
  const isPublicPage = [
    "/login",
    "/sobre",
    "/politica-de-privacidade", "/termos-de-servico", "/exclusao-de-dados",
    "/privacy-policy", "/terms-of-service", "/data-deletion",
    "/oauth/authorize",
  ].includes(pathname)
    // Client share links are opened by people without an account.
    || pathname.startsWith("/share/")
  // The landing for visitors brings its own header, <main> and footer.
  if (pathname === "/" && !hasBrowserSession) {
    return <div className="min-h-dvh w-full">{children}</div>
  }
  if (isPublicPage) {
    return <main className="min-h-dvh w-full">{children}</main>
  }

  return (
    <>
      <Sidebar />
      <div className="flex min-h-dvh min-w-0 flex-1 flex-col bg-[#f8fafc]">
        <Header />
        <main className="app-main min-w-0 flex-1 overflow-auto px-3 py-3 pb-[calc(5.75rem+env(safe-area-inset-bottom))] sm:p-6 sm:pb-[calc(5.75rem+env(safe-area-inset-bottom))] lg:p-8 lg:pb-8">{children}</main>
      </div>
    </>
  )
}
