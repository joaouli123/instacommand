"use client"
import Link from "next/link"
import { FileText } from "lucide-react"
import { SiFacebook, SiInstagram, SiThreads, SiTiktok, SiX, SiYoutube } from "@icons-pack/react-simple-icons"
import dynamic from "next/dynamic"
import { PageHeader } from "@/components/layout/PageHeader"

// Each network's report (and recharts) ships in its own chunk; only the tab the
// user opens is downloaded.
function TabPlaceholder() {
  return <div aria-hidden className="h-96 w-full animate-pulse rounded-xl border border-slate-200 bg-white" />
}
const InstagramAnalytics = dynamic(() => import("@/components/dashboard/InstagramAnalytics").then((m) => m.InstagramAnalytics), { ssr: false, loading: TabPlaceholder })
const FacebookReport = dynamic(() => import("@/components/dashboard/FacebookReport").then((m) => m.FacebookReport), { ssr: false, loading: TabPlaceholder })
const ThreadsReport = dynamic(() => import("@/components/dashboard/ThreadsReport").then((m) => m.ThreadsReport), { ssr: false, loading: TabPlaceholder })
const XReport = dynamic(() => import("@/components/dashboard/XReport").then((m) => m.XReport), { ssr: false, loading: TabPlaceholder })
const TikTokReport = dynamic(() => import("@/components/dashboard/TikTokReport").then((m) => m.TikTokReport), { ssr: false, loading: TabPlaceholder })
const YouTubeReport = dynamic(() => import("@/components/dashboard/YouTubeReport").then((m) => m.YouTubeReport), { ssr: false, loading: TabPlaceholder })
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useEffect, useState } from "react"
import { useT } from "@/lib/i18n"
import { useActiveAccount } from "@/hooks/useActiveAccount"
import { isFacebookOnlyCompany } from "@/lib/company"

const TABS = ["instagram", "facebook", "threads", "x", "youtube", "tiktok"]

export default function AnalyticsPage() {
  const t = useT()
  // ?tab=threads opens a network directly (links from Accounts point here).
  const [tab, setTab] = useState("instagram")
  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get("tab")
    if (requested && TABS.includes(requested)) setTab(requested)
  }, [])
  // A Facebook-only company (a Page without Instagram) has no Instagram report.
  const { activeAccount } = useActiveAccount()
  const facebookOnly = isFacebookOnlyCompany(activeAccount)
  useEffect(() => {
    if (facebookOnly && tab === "instagram") setTab("facebook")
  }, [facebookOnly, tab])
  return <div className="space-y-6 animate-fade-in">
    <PageHeader eyebrow={t("Desempenho")} title={t("Relatórios")} description={t("Métricas, público e conteúdos do Instagram, Facebook, Threads, X, YouTube e TikTok da empresa selecionada.")} actions={<Link href="/report" className="inline-flex h-10 items-center gap-2 rounded-lg bg-indigo-600 px-4 text-sm font-semibold text-white hover:bg-indigo-700"><FileText size={16} />{t("Gerar relatório em PDF")}</Link>} />
    <Tabs value={tab} onValueChange={setTab} className="space-y-6">
    <TabsList aria-label={t("Rede social do relatório")}className="grid h-10 w-full grid-cols-6">
      <TabsTrigger value="instagram" disabled={facebookOnly} title={facebookOnly ? t("Esta empresa é só uma Página do Facebook, sem Instagram vinculado.") : undefined} className="min-w-0 gap-1.5 px-2 text-[11px] sm:px-4 sm:text-sm"><SiInstagram size={14} color="currentColor" aria-hidden />Instagram</TabsTrigger>
      <TabsTrigger value="facebook" className="min-w-0 gap-1.5 px-2 text-[11px] sm:px-4 sm:text-sm"><SiFacebook size={14} color="currentColor" aria-hidden />Facebook</TabsTrigger>
      <TabsTrigger value="threads" className="min-w-0 gap-1.5 px-2 text-[11px] sm:px-4 sm:text-sm"><SiThreads size={14} color="currentColor" aria-hidden />Threads</TabsTrigger>
      <TabsTrigger value="x" className="min-w-0 gap-1.5 px-2 text-[11px] sm:px-4 sm:text-sm"><SiX size={13} color="currentColor" aria-hidden />X</TabsTrigger>
      <TabsTrigger value="youtube" className="min-w-0 gap-1.5 px-2 text-[11px] sm:px-4 sm:text-sm"><SiYoutube size={14} color="currentColor" aria-hidden />YouTube</TabsTrigger>
      <TabsTrigger value="tiktok" className="min-w-0 gap-1.5 px-2 text-[11px] sm:px-4 sm:text-sm"><SiTiktok size={13} color="currentColor" aria-hidden />TikTok</TabsTrigger>
    </TabsList>
    <TabsContent value="instagram"><InstagramAnalytics /></TabsContent>
    <TabsContent value="facebook"><FacebookReport /></TabsContent>
    <TabsContent value="threads"><ThreadsReport /></TabsContent>
    <TabsContent value="x"><XReport /></TabsContent>
    <TabsContent value="youtube"><YouTubeReport /></TabsContent>
    <TabsContent value="tiktok"><TikTokReport /></TabsContent>
  </Tabs>
  </div>
}
