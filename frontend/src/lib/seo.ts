import type { Metadata } from "next"

// Public address of the panel (www and the old hosts redirect here, see canonical-host.ts).
export const SITE_URL = "https://uxgram.com.br"
export const SITE_NAME = "UX Code Social"

type PublicPage = {
  title: string
  description: string
  path: string
  locale?: "pt_BR" | "en_US"
  // Same document in the other language (hreflang), e.g. { "pt-BR": "/termos-de-servico", en: "/terms-of-service" }.
  languages?: Record<string, string>
}

// Metadata for a page search engines may index: canonical, languages, Open Graph and robots.
// The root layout is noindex by default, so every public page must use this.
export function publicPageMetadata({ title, description, path, locale = "pt_BR", languages }: PublicPage): Metadata {
  return {
    title,
    description,
    alternates: { canonical: path, ...(languages ? { languages } : {}) },
    openGraph: { type: "website", siteName: SITE_NAME, locale, url: path, title, description },
    twitter: { card: "summary", title, description },
    robots: { index: true, follow: true },
  }
}
