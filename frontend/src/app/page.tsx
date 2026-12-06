import DashboardPage from "@/components/dashboard/DashboardPage"
import { ProductOverview } from "@/components/brand/ProductOverview"
import { hasBrowserSessionHint } from "@/lib/browser-session-hint"
import { publicPageMetadata } from "@/lib/seo"

// Anonymous visitors see the bilingual product overview: this is the page search engines index.
export const metadata = publicPageMetadata({
  title: "UX Code Social — Gestão de redes sociais",
  description: "Produto independente da UX Code para agendamento, relatórios e gestão de interações de contas sociais autorizadas. Não é o Instagram nem um produto da Meta.",
  path: "/",
})

export default async function HomePage() {
  // No account queries or workspace chrome for anonymous visitors.
  return await hasBrowserSessionHint() ? <DashboardPage /> : <ProductOverview />
}
