import { ProductOverview } from "@/components/brand/ProductOverview"
import { publicPageMetadata } from "@/lib/seo"

const title = "Sobre o UX Code Social — About the service"
const description = "Produto independente da UX Code: funcionalidades, conexão oficial de contas, identidade da empresa e suporte. Independent social account management service."

// Bilingual summary of the service (company, how accounts connect, support): its own page since the home became the landing.
export const metadata = publicPageMetadata({ title, description, path: "/sobre" })

export default function AboutPage() { return <ProductOverview /> }
