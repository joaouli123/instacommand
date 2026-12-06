import type { Metadata } from "next"
import { ProductOverview } from "@/components/brand/ProductOverview"
import { SITE_NAME } from "@/lib/seo"

const title = "Sobre o UX Code Social — About the service"
const description = "Produto independente da UX Code: funcionalidades, conexão oficial de contas, identidade da empresa e suporte. Independent social account management service."

// Same overview the home shows to visitors: the home is the canonical copy for search engines.
export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: "/" },
  openGraph: { type: "website", siteName: SITE_NAME, locale: "pt_BR", url: "/", title, description },
  robots: { index: true, follow: true },
}

export default function AboutPage() { return <ProductOverview /> }
