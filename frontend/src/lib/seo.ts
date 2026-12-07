import type { Metadata } from "next"

// Public address of the panel (www and the old hosts redirect here, see canonical-host.ts).
export const SITE_URL = "https://uxgram.com.br"
export const SITE_NAME = "UX Code Social"

// Picture shown when a page is shared (WhatsApp, LinkedIn, X...): public/og/uxgram.png, 1200x630.
export const SHARE_IMAGE = {
  url: "/og/uxgram.png",
  width: 1200,
  height: 630,
  alt: "UX Code Social: crie, agende e publique no Instagram, Facebook, Threads, X, YouTube e TikTok num só painel.",
}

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
    openGraph: { type: "website", siteName: SITE_NAME, locale, url: path, title, description, images: [SHARE_IMAGE] },
    twitter: { card: "summary_large_image", title, description, images: [SHARE_IMAGE] },
    robots: { index: true, follow: true },
  }
}
