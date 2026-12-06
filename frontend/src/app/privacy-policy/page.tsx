import { PrivacyPolicyDocument } from "@/components/legal/PrivacyPolicy"
import { publicPageMetadata } from "@/lib/seo"

// English URL for the same bilingual document; the English version is shown first.
export const metadata = publicPageMetadata({
  title: "Privacy Policy | UX Code Social",
  description: "Learn which data UX Code Social processes, what it is used for, who it may be shared with, and how to request its deletion.",
  path: "/privacy-policy",
  locale: "en_US",
  languages: { "pt-BR": "/politica-de-privacidade", en: "/privacy-policy" },
})

export default function PrivacyPolicyEnPage() {
  return <PrivacyPolicyDocument primary="en" />
}
