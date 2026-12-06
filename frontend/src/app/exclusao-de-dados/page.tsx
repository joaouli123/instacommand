import { DataDeletionDocument } from "@/components/legal/DataDeletion"
import { publicPageMetadata } from "@/lib/seo"

export const metadata = publicPageMetadata({
  title: "Exclusão de Dados | UX Code Social",
  description: "Veja como solicitar a remoção dos dados do UX Code Social e o que acontece com conteúdo publicado nas redes sociais.",
  path: "/exclusao-de-dados",
  languages: { "pt-BR": "/exclusao-de-dados", en: "/data-deletion" },
})

export default function DataDeletionPage() {
  return <DataDeletionDocument primary="pt" />
}
