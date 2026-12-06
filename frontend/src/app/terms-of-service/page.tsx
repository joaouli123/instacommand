import { TermsOfServiceDocument } from "@/components/legal/TermsOfService"
import { publicPageMetadata } from "@/lib/seo"

// English URL for the same bilingual document; the English version is shown first.
export const metadata = publicPageMetadata({
  title: "Terms of Service | UX Code Social",
  description: "Rules for accessing and using UX Code Social, including social network integrations, posts, and automations.",
  path: "/terms-of-service",
  locale: "en_US",
  languages: { "pt-BR": "/termos-de-servico", en: "/terms-of-service" },
})

export default function TermsOfServiceEnPage() {
  return <TermsOfServiceDocument primary="en" />
}
