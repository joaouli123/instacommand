import { TermsOfServiceDocument } from "@/components/legal/TermsOfService"
import { publicPageMetadata } from "@/lib/seo"

export const metadata = publicPageMetadata({
  title: "Termos de Serviço | UX Code Social",
  description: "Regras de acesso e uso do UX Code Social, incluindo integrações com redes sociais, publicações e automações.",
  path: "/termos-de-servico",
  languages: { "pt-BR": "/termos-de-servico", en: "/terms-of-service" },
})

export default function TermsOfServicePage() {
  return <TermsOfServiceDocument primary="pt" />
}
