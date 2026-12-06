import { DataDeletionDocument } from "@/components/legal/DataDeletion"
import { publicPageMetadata } from "@/lib/seo"

// English URL for the same bilingual document; the English version is shown first.
export const metadata = publicPageMetadata({
  title: "Data Deletion | UX Code Social",
  description: "How to request the removal of your UX Code Social data, how to revoke access, and what happens to content already published on social networks.",
  path: "/data-deletion",
  locale: "en_US",
  languages: { "pt-BR": "/exclusao-de-dados", en: "/data-deletion" },
})

export default function DataDeletionEnPage() {
  return <DataDeletionDocument primary="en" />
}
