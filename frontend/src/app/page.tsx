import DashboardPage from "@/components/dashboard/DashboardPage"
import { CinematicLanding } from "@/components/landing/CinematicLanding"
import { hasBrowserSessionHint } from "@/lib/browser-session-hint"
import { publicPageMetadata } from "@/lib/seo"

// Anonymous visitors see the product landing (features, Meta notice, English summary): this is the page search engines index.
export const metadata = publicPageMetadata({
  title: "Agendar posts e gerir redes sociais | UX Code Social",
  description: "Agende posts no Instagram, Facebook, Threads, X, YouTube e TikTok, responda comentários e veja relatórios. Não é o Instagram nem um produto da Meta.",
  path: "/",
})

export default async function HomePage() {
  // No account queries or workspace chrome for anonymous visitors.
  return await hasBrowserSessionHint() ? <DashboardPage /> : <CinematicLanding />
}
