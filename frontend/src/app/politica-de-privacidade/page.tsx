import { PrivacyPolicyDocument } from "@/components/legal/PrivacyPolicy"
import { publicPageMetadata } from "@/lib/seo"

export const metadata = publicPageMetadata({
  title: "Política de Privacidade | UX Code Social",
  description: "Saiba quais dados o UX Code Social trata, para que são usados, com quem podem ser compartilhados e como pedir sua exclusão.",
  path: "/politica-de-privacidade",
  languages: { "pt-BR": "/politica-de-privacidade", en: "/privacy-policy" },
})

export default function PrivacyPolicyPage() {
  return <PrivacyPolicyDocument primary="pt" />
}
