"use client"

import { CompanyLinkSelect } from "@/components/accounts/CompanyLinkSelect"
import { getSelectedAccountId } from "@/lib/active-account-store"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Dialog, DialogContent } from "@/components/ui/dialog"
import { Plus, RefreshCw, Trash2, CheckCircle2, Users, Activity, Instagram, AtSign, Sparkles, ArrowRight, AlertCircle } from "lucide-react"
import toast from "react-hot-toast"
import { fetchApi, api } from "@/lib/api"
import { announceAccountsConnected, notifySameTabAccountsConnected, subscribeAccountsConnected } from "@/lib/oauth-broadcast"
import { ScreenshotAnalysis } from "@/components/dashboard/ScreenshotAnalysis"
import { ProfileAudit, type AiAudit } from "@/components/dashboard/ProfileAudit"
import { AvatarImage } from "@/components/ui/avatar-image"
import { tr, useLang, useT, withAuthLocale } from "@/lib/i18n"
import { companyInitial, companyLabel, isFacebookOnlyCompany } from "@/lib/company"

type ConnectedAccount = {
  id: string
  igUsername: string
  // null (kind "facebook_page") for a Facebook-only company: a Page without Instagram.
  igUserId?: string | null
  kind?: "instagram" | "facebook_page"
  pageName?: string | null
  igProfilePicUrl?: string | null
  igFollowersCount: number
  lastSyncAt?: string | null
  isActive: boolean
  // True while the server imports posts and metrics (first sync after connecting).
  syncing?: boolean
  // "facebook" (Facebook Login for Business) or "instagram" (Business Login for Instagram, no Page).
  authProvider?: string | null
}
type ConnectedThreadsAccount = { id: string; username: string; name?: string | null; profilePicUrl?: string | null; isActive: boolean; workspaceAccountId?: string | null }
type ThreadsOAuthStatus = { appIdConfigured: boolean; appSecretConfigured: boolean; platformConfigured: boolean; credentialSource: 'platform' | 'workspace' | 'missing' }

import { XAccountsCard } from "@/components/accounts/XAccountsCard"
import { YouTubeAccountsCard } from "@/components/accounts/YouTubeAccountsCard"
import { TikTokAccountsCard } from "@/components/accounts/TikTokAccountsCard"
import { SiFacebook, SiX, SiYoutube, SiTiktok } from "@icons-pack/react-simple-icons"

/** Error toast for `connected=0` on the Instagram return (Facebook or Instagram login). */
function instagramConnectionFailure(reason: string | null, viaInstagramLogin: boolean) {
  if (reason === "account_workspace_conflict") return "A conta autorizada já está vinculada a outro cadastro do UX Code Social. Entre nesse cadastro ou solicite a transferência dos vínculos. Não é necessário converter o Instagram."
  if (viaInstagramLogin) {
    if (reason === "instagram_denied") return "Você cancelou ou o Instagram recusou a autorização. Nenhuma conta foi vinculada."
    if (reason === "instagram_code") return "O Instagram não retornou o código de autorização. Tente novamente; se continuar, avise o administrador do sistema."
    if (reason === "instagram_not_configured") return "Login pelo Instagram ainda não configurado. Avise o administrador do sistema ou use a opção pelo Facebook."
    return "A conexão pelo Instagram falhou. Confira se a conta é profissional (Empresa ou Criador de conteúdo) e tente novamente."
  }
  if (reason === "pages_not_added") return "A Meta não liberou o acesso às Páginas do Facebook autorizadas, então nenhuma empresa foi adicionada. Conecte de novo com o Facebook e permita o acesso às Páginas. Para um Instagram sem Página, use “Entrar com Instagram”."
  if (reason === "no_professional_instagram") return "Nenhuma conta Instagram elegível foi importada. Verifique na Meta o vínculo com a Página e o acesso concedido ao aplicativo. Se o seu Instagram profissional não tem Página do Facebook, use “Entrar com Instagram”."
  if (reason === "meta_denied") return "A Meta cancelou ou bloqueou esta conexão. Nenhum token foi salvo."
  return "A Meta recusou a conexão. Revise a Página, o portfólio e as permissões do aplicativo."
}

export default function AccountsPage() {
  const queryClient = useQueryClient()
  const t = useT()
  const { locale } = useLang()
  const [accounts, setAccounts] = useState<ConnectedAccount[]>([])
  const [pendingAccounts, setPendingAccounts] = useState<ConnectedAccount[]>([])
  const [selectedPendingIds, setSelectedPendingIds] = useState<string[]>([])
  const [savingSelection, setSavingSelection] = useState(false)
  const [threadsAccounts, setThreadsAccounts] = useState<ConnectedThreadsAccount[]>([])
  const [threadsOAuthStatus, setThreadsOAuthStatus] = useState<ThreadsOAuthStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [syncingId, setSyncingId] = useState<string | null>(null)
  const [auditLoadingId, setAuditLoadingId] = useState<string | null>(null)
  const [audit, setAudit] = useState<AiAudit | null>(null)
  const [auditAccount, setAuditAccount] = useState("")
  const [auditVersion, setAuditVersion] = useState(0)
  const [auditObjective, setAuditObjective] = useState("")
  const [auditAudience, setAuditAudience] = useState("")
  const [connectDialogOpen, setConnectDialogOpen] = useState(false)
  const [disconnectingThreadId, setDisconnectingThreadId] = useState<string | null>(null)
  // Set in the tab opened only for the authorization, once the original tab took over.
  const [handedOff, setHandedOff] = useState(false)
  // The Facebook login came back without any new Instagram account (usually no linked Page).
  const [noNewInstagram, setNoNewInstagram] = useState(false)
  // Set after an Instagram Login return: offers adding another Instagram account.
  // "" when the username is unknown, null when there is nothing to offer.
  const [instagramLoginReturn, setInstagramLoginReturn] = useState<{ username: string; sameAccount: boolean } | null>(null)
  // Facebook Pages the last Meta authorization returned without a linked Instagram.
  const [skippedPages, setSkippedPages] = useState<{ count: number; names: string[] } | null>(null)

  const startOAuth = async (path: string) => {
    // Open synchronously from the click handler so browser popup blockers do
    // not reject the authorization tab after the API request completes.
    const authWindow = window.open("about:blank", "_blank")
    if (authWindow) {
      authWindow.opener = null
      authWindow.document.title = t("Conectar conta")
      authWindow.document.body.textContent = t("Abrindo a autorização segura…")
    }

    try {
      const result = await fetchApi(path) as { url?: string }
      if (!result.url) throw new Error(t("A Meta não disponibilizou o endereço de autorização"))
      if (!authWindow || authWindow.closed) window.location.assign(withAuthLocale(result.url))
      else authWindow.location.replace(withAuthLocale(result.url))
    } catch (error) {
      authWindow?.close()
      toast.error(error instanceof Error ? t(error.message) : t("Não foi possível iniciar a conexão"))
    }
  }

  const connectAccount = () => {
    setConnectDialogOpen(false)
    void startOAuth("/auth/facebook/url")
  }

  // Business Login for Instagram: professional accounts without a Facebook Page.
  const connectInstagramLogin = () => {
    setConnectDialogOpen(false)
    setNoNewInstagram(false)
    setInstagramLoginReturn(null)
    void startOAuth("/auth/instagram/url")
  }

  const connectThreads = () => {
    setConnectDialogOpen(false)
    if (threadsOAuthStatus && !threadsOAuthStatus.appIdConfigured) {
      toast.error(t("A conexão do Threads ainda não foi habilitada pelo administrador. Você não precisa criar app nem copiar token."))
      return
    }
    if (threadsOAuthStatus && !threadsOAuthStatus.appSecretConfigured) {
      toast.error(t("Falta concluir uma configuração do Threads no servidor. Você não precisa informar credenciais; avise o administrador do sistema."))
      return
    }
    void startOAuth(`/auth/threads/url?workspace=${encodeURIComponent(getSelectedAccountId())}`)
  }

  const connectX = () => {
    setConnectDialogOpen(false)
    void startOAuth(`/auth/x/url?workspace=${encodeURIComponent(getSelectedAccountId())}`)
  }

  const connectYouTube = () => {
    setConnectDialogOpen(false)
    void startOAuth(`/auth/youtube/url?workspace=${encodeURIComponent(getSelectedAccountId())}`)
  }

  const connectTikTok = () => {
    setConnectDialogOpen(false)
    void startOAuth(`/auth/tiktok/url?workspace=${encodeURIComponent(getSelectedAccountId())}`)
  }

  const refreshAccounts = useCallback(async () => {
    const [data, threads, pending, oauthStatus] = await Promise.all([
      api.getAccounts(), api.getThreadsAccounts(), api.getPendingAccounts(),
      api.getThreadsOAuthStatus().catch(() => null),
    ]).catch((error) => {
      setLoadError(true)
      throw error
    })
    setAccounts(data as ConnectedAccount[])
    setLoadError(false)
    setThreadsAccounts(threads as ConnectedThreadsAccount[])
    setThreadsOAuthStatus(oauthStatus as ThreadsOAuthStatus | null)
    const pendingList = pending as ConnectedAccount[]
    setPendingAccounts(pendingList)
    setSelectedPendingIds((current) => current.filter((id) => pendingList.some((account) => account.id === id)))
    queryClient.setQueryData(["accounts"], data)
  }, [queryClient])

  // The OAuth return (session handoff, toasts, cross-tab announcement) must run
  // exactly once. React may run this effect twice in development, and the URL
  // is cleaned on the first pass; a ref survives that and shares the result.
  // keepOpen: this tab shows follow-up guidance (skipped Pages, add another
  // Instagram), so it must not close itself after handing off.
  const connectionReturn = useRef<Promise<{ handedOff: boolean; keepOpen?: boolean }> | null>(null)

  useEffect(() => {
    let active = true
    const processConnectionReturn = async () => {
      const params = new URLSearchParams(window.location.search)
      const connected = params.get("connected")
      const reason = params.get("reason")
      const viaInstagramLogin = params.get("provider") === "instagram"
      const threadsConnected = params.get("threads_connected")
      const xConnected = params.get("x_connected")
      const youtubeConnected = params.get("youtube_connected")
      const tiktokConnected = params.get("tiktok_connected")
      const oauthSession = params.get("oauth_session")
      // Public Instagram handle of the account authorized with Instagram Login.
      const igUsername = (params.get("username") || "").replace(/^@/, "")
      // Only a count travels in the URL; Page names come from the API below.
      const skippedCount = Math.max(0, Number.parseInt(params.get("skipped_pages") || "0", 10) || 0)
      if (oauthSession) {
        window.history.replaceState({}, "", "/accounts")
        try {
          await fetchApi("/auth/oauth-session", {
            method: "POST",
            body: JSON.stringify({ token: oauthSession }),
          }) as { user?: unknown }
        } catch {
          // The provider callback has already persisted any authorized assets.
          // A stale one-time handoff must not discard the current session or
          // prevent us from refreshing the account list in this tab.
          await refreshAccounts()
          toast.error(tr("Não foi possível confirmar a conexão. Confira a lista atualizada antes de tentar novamente."))
          return { handedOff: false }
        }
      }

      // no_new_instagram: only already-connected profiles came back. Their tokens
      // were renewed (still a success, so other tabs refresh below), but nothing new arrived.
      const sameInstagramAccount = viaInstagramLogin && (reason === "instagram_same_account" || reason === "instagram_reconnected")
      if (connected === "1" && reason === "no_new_instagram") toast(tr(viaInstagramLogin
        ? "Este Instagram já está conectado pelo Facebook. A conexão existente foi mantida e o perfil foi atualizado."
        : "As conexões existentes foram renovadas, mas a Meta não liberou nenhuma conta nova do Instagram. Se o seu Instagram profissional não tem Página do Facebook, use “Entrar com Instagram”."), { duration: 9000 })
      else if (connected === "1" && sameInstagramAccount) toast(igUsername
        ? tr("@{username} já estava conectada, então nenhuma conta nova foi adicionada. Para adicionar outra, clique em “Adicionar outra conta do Instagram” e entre com a outra conta.", { username: igUsername })
        : tr("Esta conta do Instagram já estava conectada, então nenhuma conta nova foi adicionada. Para adicionar outra, clique em “Adicionar outra conta do Instagram” e entre com a outra conta."), { duration: 10000 })
      else if (connected === "1") toast.success(!viaInstagramLogin
        ? tr("Conta conectada. Importando publicações e métricas…")
        : igUsername
          ? tr("@{username} conectada pelo Instagram. Importando publicações e métricas…", { username: igUsername })
          : tr("Conta conectada pelo Instagram. Importando publicações e métricas…"))
      if (connected === "1" && viaInstagramLogin && reason !== "no_new_instagram") setInstagramLoginReturn({ username: igUsername, sameAccount: sameInstagramAccount })
      if (connected === "pending") toast.success(tr("A Meta encontrou contas profissionais. Escolha quais deseja vincular."))
      if (connected === "0") toast.error(tr(instagramConnectionFailure(reason, viaInstagramLogin)))
      if (connected === "1" && reason === "no_new_instagram" && !viaInstagramLogin) setNoNewInstagram(true)
      if (threadsConnected === "1") toast.success(tr("Conta do Threads conectada com sucesso"))
      if (threadsConnected === "0") toast.error(tr(reason === "threads_denied"
        ? "Você cancelou ou a Meta recusou a autorização do Threads. Nenhuma conta foi vinculada."
        : reason === "threads_callback_missing_code"
          ? "A Meta não retornou o código de autorização. Confira o endereço de retorno configurado no app Threads."
          : reason === "threads_account_conflict"
            ? "Essa conta Threads já está vinculada a outro usuário do UX Code Social. Entre no cadastro que a conectou primeiro."
            : "A conexão Threads falhou. Verifique a configuração do app Threads, as permissões autorizadas e tente novamente."))
      if (xConnected === "1") toast.success(tr("Conta do X conectada com sucesso"))
      if (xConnected === "0") toast.error(tr(reason === "x_denied"
        ? "Você cancelou ou o X recusou a autorização. Nenhuma conta foi vinculada."
        : reason === "x_account_conflict"
          ? "Essa conta do X já está vinculada a outro usuário do UX Code Social."
          : reason === "x_callback_missing_code"
            ? "O X não retornou o código de autorização. Confira a Callback URL configurada no app do X."
            : "A conexão com o X falhou. Confira se o app do X tem permissão de leitura e escrita e tente novamente."))
      if (xConnected === "1") void queryClient.invalidateQueries({ queryKey: ["x-accounts"] })
      if (youtubeConnected === "1") toast.success(tr("Canal do YouTube conectado com sucesso"))
      if (youtubeConnected === "0") toast.error(tr(reason === "youtube_denied"
        ? "Você cancelou ou o Google recusou a autorização. Nenhum canal foi vinculado."
        : reason === "youtube_account_conflict"
          ? "Esse canal do YouTube já está vinculado a outro usuário do UX Code Social."
          : reason === "youtube_no_channel"
            ? "A conta Google escolhida não tem um canal do YouTube. Crie o canal ou escolha outra conta e tente novamente."
            : reason === "youtube_scope_missing"
              ? "A permissão para enviar vídeos não foi concedida. Conecte novamente e marque todas as permissões pedidas."
              : reason === "youtube_callback_missing_code"
                ? "O Google não retornou o código de autorização. Confira o URI de redirecionamento no Google Cloud."
                : "A conexão com o YouTube falhou. Tente novamente em alguns instantes."))
      if (youtubeConnected === "1") void queryClient.invalidateQueries({ queryKey: ["youtube-accounts"] })
      if (tiktokConnected === "1") { toast.success(tr("Perfil do TikTok conectado com sucesso")); void queryClient.invalidateQueries({ queryKey: ["tiktok-accounts"] }) }
      if (tiktokConnected === "0") toast.error(tr(reason === "tiktok_denied"
        ? "Você cancelou ou o TikTok recusou a autorização. Nenhum perfil foi vinculado."
        : reason === "tiktok_account_conflict"
          ? "Esse perfil do TikTok já está vinculado a outro usuário do UX Code Social."
          : reason === "tiktok_scope_missing"
            ? "A permissão para publicar vídeos não foi concedida. Conecte novamente e aceite todas as permissões."
            : reason === "tiktok_callback_missing_code"
              ? "O TikTok não retornou o código de autorização. Confira o Redirect URI no app do TikTok."
              : "A conexão com o TikTok falhou. Tente novamente em alguns instantes."))
      if ((connected || threadsConnected || xConnected || youtubeConnected || tiktokConnected) && !oauthSession) window.history.replaceState({}, "", "/accounts")

      await refreshAccounts()
      if (skippedCount > 0 && !viaInstagramLogin) {
        // Names stay server-side; a failed read still shows the count.
        const names = await api.getMetaSkippedPages().then((result) => result.pages.map((page) => page.name)).catch(() => [] as string[])
        setSkippedPages({ count: Math.max(skippedCount, names.length), names })
      }
      const keepOpen = (skippedCount > 0 && !viaInstagramLogin) || (connected === "1" && viaInstagramLogin)
      if (connected === "1" || connected === "pending" || threadsConnected === "1") {
        // Refresh every screen of this tab and follow the first sync...
        notifySameTabAccountsConnected()
        // ...and tell the tab that started the connection. If it answers,
        // this tab existed only for the authorization and can close itself
        // (unless it shows follow-up guidance the user still needs).
        return { handedOff: await announceAccountsConnected(), keepOpen }
      }
      return { handedOff: false }
    }

    connectionReturn.current ??= processConnectionReturn()
    connectionReturn.current
      .then(({ handedOff: tookOver, keepOpen }) => {
        if (!active || !tookOver) return
        setHandedOff(true)
        if (!keepOpen) window.setTimeout(() => window.close(), 1200)
      })
      .catch((error) => {
        if (active) toast.error(error instanceof Error ? error.message : tr("Entre na plataforma para carregar suas contas"))
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    const unsubscribe = subscribeAccountsConnected(() => {
      void refreshAccounts().then(() => toast.success(tr("Conta conectada. Importando publicações e métricas…"))).catch(() => {
        toast.error(tr("A conexão foi concluída, mas não foi possível atualizar a lista. Recarregue a página."))
      })
    })

    return () => {
      active = false
      unsubscribe()
    }
  }, [refreshAccounts])

  // While the server runs the first import, keep the cards current; the last
  // poll shows the final follower count and sync time.
  const anySyncing = accounts.some((account) => account.syncing)
  useEffect(() => {
    if (!anySyncing) return
    const timer = window.setTimeout(() => { void refreshAccounts().catch(() => undefined) }, 3000)
    return () => window.clearTimeout(timer)
  }, [accounts, anySyncing, refreshAccounts])

  const totalFollowers = useMemo(() => accounts.reduce((total, account) => total + (account.igFollowersCount || 0), 0), [accounts])

  const syncAccount = async (id: string) => {
    setSyncingId(id)
    try {
      const result = await fetchApi(`/accounts/${id}/sync`, { method: "POST" }) as { sync?: { importedMedia?: number; removedMedia?: number; mediaSnapshotComplete?: boolean; profileInsightsAvailable?: boolean } }
      // Refresh the cards and every cached report, not just the dashboard.
      await Promise.all([refreshAccounts(), queryClient.invalidateQueries()])
      const importedMedia = result.sync?.importedMedia ?? 0
      const removedMedia = result.sync?.removedMedia ?? 0
      const mediaMessage = removedMedia
        ? ` ${t("{count} publicação(ões) apagada(s) removida(s) do dashboard.", { count: removedMedia })}`
        : result.sync?.mediaSnapshotComplete === false
          ? ` ${t("Leitura parcial da Meta; os posts antigos foram mantidos por segurança.")}`
          : ""
      const insightsMessage = ` ${result.sync?.profileInsightsAvailable ? t("métricas de perfil atualizadas.") : t("perfil atualizado; algumas métricas não estão disponíveis para esta conexão. Confira os detalhes em Analytics.")}`
      toast.success(`${t("{count} publicações encontradas.", { count: importedMedia })}${mediaMessage}${insightsMessage}`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("Não foi possível sincronizar esta conta"))
    } finally {
      setSyncingId(null)
    }
  }

  const finishPendingSelection = async (accountIds: string[]) => {
    setSavingSelection(true)
    try {
      const result = await api.selectAccounts(accountIds) as { accounts?: ConnectedAccount[] }
      setAccounts(result.accounts || [])
      queryClient.setQueryData(["accounts"], result.accounts || [])
      setPendingAccounts([])
      setSelectedPendingIds([])
      void refreshAccounts().catch(() => undefined)
      toast.success(accountIds.length ? t("{count} conta(s) vinculada(s) com sucesso", { count: accountIds.length }) : t("Seleção descartada"))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("Não foi possível salvar sua seleção"))
    } finally {
      setSavingSelection(false)
    }
  }

  const analyzeAccount = async (account: ConnectedAccount) => {
    if (auditLoadingId) return
    setAuditLoadingId(account.id)
    try {
      const response = await api.generateAi({ mode: "audit", accountId: account.id, objective: auditObjective, audience: auditAudience }) as { result?: AiAudit }
      if (!response.result) throw new Error(t("A IA não retornou a análise. Tente novamente."))
      setAudit(response.result)
      setAuditVersion(value => value + 1)
      setAuditAccount(account.igUsername)
      toast.success(t("Análise de @{username} concluída.", { username: account.igUsername }))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("Não foi possível analisar o perfil com IA."))
    } finally {
      setAuditLoadingId(null)
    }
  }

  const disconnectAccount = async (account: ConnectedAccount) => {
    if (!window.confirm(t("Desconectar {name}?", { name: companyLabel(account) }))) return
    try {
      await fetchApi(`/accounts/${account.id}`, { method: "DELETE" })
      setAccounts((current) => current.filter((item) => item.id !== account.id))
      await queryClient.invalidateQueries({ queryKey: ["accounts"] })
      toast.success(t("{name} foi desconectada", { name: companyLabel(account) }))
    } catch {
      toast.error(t("Não foi possível desconectar a conta"))
    }
  }

  const disconnectThreads = async (account: ConnectedThreadsAccount) => {
    if (!window.confirm(t("Desconectar @{username} do Threads?", { username: account.username }))) return
    setDisconnectingThreadId(account.id)
    try {
      await api.disconnectThreadsAccount(account.id)
      setThreadsAccounts((current) => current.filter((item) => item.id !== account.id))
      await queryClient.invalidateQueries({ queryKey: ["threads-accounts"] })
      toast.success(t("@{username} foi desconectada do Threads", { username: account.username }))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("Não foi possível desconectar a conta do Threads"))
    } finally {
      setDisconnectingThreadId(null)
    }
  }

  if (loadError && accounts.length === 0 && threadsAccounts.length === 0) {
    return <div className="space-y-6 animate-fade-in">
      <div className="page-header"><h1 className="page-title">{t("Contas conectadas")}</h1></div>
      <Card role="alert" className="flex flex-col items-start gap-4 border-amber-200 bg-amber-50/60 p-5">
        <AlertCircle size={24} className="text-amber-700" aria-hidden />
        <div><h2 className="font-semibold text-slate-900">{t("Não foi possível carregar suas contas")}</h2><p className="mt-1 text-sm leading-6 text-slate-600">{t("Suas conexões continuam salvas. Atualize a lista para tentar novamente.")}</p></div>
        <Button variant="outline" disabled={loading} onClick={() => {
          setLoading(true)
          void refreshAccounts().catch(() => undefined).finally(() => setLoading(false))
        }} className="gap-2"><RefreshCw size={16} className={loading ? "animate-spin" : ""} />{loading ? t("Atualizando...") : t("Tentar novamente")}</Button>
      </Card>
    </div>
  }

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="page-header"><div><p className="page-eyebrow">{t("Conexões")}</p><h1 className="page-title">{t("Contas conectadas")}</h1><p className="page-subtitle">{t("Gerencie suas contas do Instagram, Facebook, Threads, X e YouTube.")}</p></div><Button onClick={() => setConnectDialogOpen(true)} className="gap-2 bg-indigo-600 text-white hover:bg-indigo-700"><Plus size={17} />{t("Adicionar conta")}</Button></div>

      {noNewInstagram && <Card role="status" className="flex flex-col gap-3 border-amber-200 bg-amber-50/70 p-4 sm:flex-row sm:items-start">
        <AlertCircle size={20} className="mt-0.5 shrink-0 text-amber-700" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-amber-950">{t("Nenhuma conta nova do Instagram foi liberada")}</p>
          <p className="mt-0.5 text-sm leading-6 text-amber-900">{t("A Meta só envia pelo Facebook as contas do Instagram ligadas a uma Página. Se o seu Instagram profissional não tem Página, entre direto com o Instagram.")}</p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button onClick={connectInstagramLogin} className="gap-2 bg-indigo-600 text-white hover:bg-indigo-700"><Instagram size={16} />{t("Entrar com Instagram")}</Button>
          <Button variant="ghost" onClick={() => setNoNewInstagram(false)}>{t("Fechar")}</Button>
        </div>
      </Card>}

      {skippedPages && <Card role="status" className="flex flex-col gap-3 border-amber-200 bg-amber-50/70 p-4 sm:flex-row sm:items-start">
        <AlertCircle size={20} className="mt-0.5 shrink-0 text-amber-700" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-amber-950">{t("{count} Página(s) do Facebook não foram adicionadas", { count: skippedPages.count })}</p>
          {skippedPages.names.length > 0 && <ul className="mt-1 list-disc pl-5 text-sm text-amber-900">{skippedPages.names.map((name, index) => <li key={`${name}-${index}`} className="break-words">{name}</li>)}</ul>}
          <p className="mt-1 text-sm leading-6 text-amber-900">{t("Páginas sem Instagram vinculado entram como empresas “Só Facebook”. Estas, porém, não puderam ser adicionadas porque a Meta não liberou o acesso a elas: conecte de novo com o Facebook e permita o acesso. Se o Instagram dessa empresa não tem Página do Facebook, conecte-o com “Entrar com Instagram” (uma conta por vez).")}</p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button onClick={connectInstagramLogin} className="gap-2 bg-indigo-600 text-white hover:bg-indigo-700"><Instagram size={16} />{t("Entrar com Instagram")}</Button>
          <Button variant="ghost" onClick={() => setSkippedPages(null)}>{t("Fechar")}</Button>
        </div>
      </Card>}

      {instagramLoginReturn && <Card role="status" className={`flex flex-col gap-3 p-4 sm:flex-row sm:items-start ${instagramLoginReturn.sameAccount ? "border-amber-200 bg-amber-50/70" : "border-emerald-200 bg-emerald-50/70"}`}>
        {instagramLoginReturn.sameAccount ? <AlertCircle size={20} className="mt-0.5 shrink-0 text-amber-700" aria-hidden /> : <CheckCircle2 size={20} className="mt-0.5 shrink-0 text-emerald-600" aria-hidden />}
        <div className="min-w-0 flex-1">
          <p className={`font-semibold ${instagramLoginReturn.sameAccount ? "text-amber-950" : "text-emerald-900"}`}>{instagramLoginReturn.sameAccount
            ? t("Nenhuma conta nova foi adicionada")
            : instagramLoginReturn.username ? t("@{username} conectada pelo Instagram", { username: instagramLoginReturn.username }) : t("Conta conectada pelo Instagram")}</p>
          <p className={`mt-0.5 text-sm leading-6 ${instagramLoginReturn.sameAccount ? "text-amber-900" : "text-emerald-800"}`}>{instagramLoginReturn.sameAccount
            ? t("O Instagram entrou com a conta que já estava conectada. Para adicionar outra, clique abaixo e entre com a outra conta na tela de login do Instagram. Se ainda abrir a mesma conta, saia do instagram.com neste navegador e tente de novo.")
            : t("Cada login conecta uma conta do Instagram. Para adicionar outra, clique abaixo e entre com a outra conta na tela de login do Instagram.")}</p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button onClick={connectInstagramLogin} className="gap-2 bg-indigo-600 text-white hover:bg-indigo-700"><Plus size={16} />{t("Adicionar outra conta do Instagram")}</Button>
          <Button variant="ghost" onClick={() => setInstagramLoginReturn(null)}>{t("Fechar")}</Button>
        </div>
      </Card>}

      {handedOff && <Card className="flex items-start gap-3 border-emerald-200 bg-emerald-50/70 p-4">
        <CheckCircle2 size={20} className="mt-0.5 shrink-0 text-emerald-600" />
        <div><p className="font-semibold text-emerald-900">{t("Conexão concluída")}</p><p className="mt-0.5 text-sm text-emerald-800">{t("A aba original do UX Code Social já foi atualizada com a nova conta. Você pode fechar esta aba.")}</p></div>
      </Card>}

      <ScreenshotAnalysis />
      <Dialog open={connectDialogOpen} onOpenChange={setConnectDialogOpen}>
        <DialogContent aria-label={t("Conectar uma conta")} className="max-w-xl">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-indigo-600">{t("Conexão segura")}</p>
            <h3 className="mt-1 pr-5 text-lg font-bold text-slate-900 sm:text-xl">{t("Escolha a rede que deseja conectar")}</h3>
            <p className="mt-1 text-sm text-slate-500">{t("Entre e autorize na janela oficial da rede. Não é preciso copiar códigos ou senhas para o sistema.")}</p>
          </div>
          <div className="grid gap-3">
            <button type="button" onClick={connectAccount} className="flex items-center gap-4 rounded-2xl border border-slate-200 p-4 text-left transition hover:border-indigo-300 hover:bg-indigo-50/60">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-tr from-purple-600 via-pink-500 to-orange-400 text-white"><Instagram size={21} /></span>
              <span className="min-w-0 flex-1"><span className="block font-bold text-slate-900">Instagram + Facebook</span><span className="mt-1 block text-xs leading-5 text-slate-500">{t("Para Instagram ligado a uma Página do Facebook. A Meta abrirá a seleção de portfólio, Página e contas profissionais.")}</span></span>
              <ArrowRight size={18} className="shrink-0 text-indigo-600" />
            </button>
            <button type="button" onClick={connectInstagramLogin} className="flex items-center gap-4 rounded-2xl border border-slate-200 p-4 text-left transition hover:border-indigo-300 hover:bg-indigo-50/60">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-tr from-amber-400 via-pink-500 to-purple-600 text-white"><Instagram size={21} /></span>
              <span className="min-w-0 flex-1"><span className="block font-bold text-slate-900">{t("Entrar com Instagram")}</span><span className="mt-1 block text-xs leading-5 text-slate-500">{t("Para Instagram profissional sem Página do Facebook. A tela de login do Instagram vai abrir para você entrar com a conta que quiser; cada login conecta uma conta.")}</span></span>
              <ArrowRight size={18} className="shrink-0 text-indigo-600" />
            </button>
            <button type="button" onClick={connectThreads} className="flex items-center gap-4 rounded-2xl border border-slate-200 p-4 text-left transition hover:border-indigo-300 hover:bg-indigo-50/60">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-slate-950 text-white"><AtSign size={21} /></span>
              <span className="min-w-0 flex-1"><span className="block font-bold text-slate-900">Threads</span><span className="mt-1 block text-xs leading-5 text-slate-500">{t("Entre com o Threads e escolha o perfil que deseja vincular ao workspace.")}</span></span>
              <ArrowRight size={18} className="shrink-0 text-indigo-600" />
            </button>
            <button type="button" onClick={connectX} className="flex items-center gap-4 rounded-2xl border border-slate-200 p-4 text-left transition hover:border-indigo-300 hover:bg-indigo-50/60">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-black text-white"><SiX size={18} color="white" /></span>
              <span className="min-w-0 flex-1"><span className="block font-bold text-slate-900">X (Twitter)</span><span className="mt-1 block text-xs leading-5 text-slate-500">{t("Entre com o X e autorize publicar e ler as métricas do perfil.")}</span></span>
              <ArrowRight size={18} className="shrink-0 text-indigo-600" />
            </button>
            <button type="button" onClick={connectYouTube} className="flex items-center gap-4 rounded-2xl border border-slate-200 p-4 text-left transition hover:border-indigo-300 hover:bg-indigo-50/60">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#ff0033] text-white"><SiYoutube size={20} color="white" /></span>
              <span className="min-w-0 flex-1"><span className="block font-bold text-slate-900">YouTube</span><span className="mt-1 block text-xs leading-5 text-slate-500">{t("Entre com o Google e escolha o canal para publicar vídeos e Shorts.")}</span></span>
              <ArrowRight size={18} className="shrink-0 text-indigo-600" />
            </button>
            <button type="button" onClick={connectTikTok} className="flex items-center gap-4 rounded-2xl border border-slate-200 p-4 text-left transition hover:border-indigo-300 hover:bg-indigo-50/60">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-black text-white"><SiTiktok size={20} color="white" /></span>
              <span className="min-w-0 flex-1"><span className="block font-bold text-slate-900">TikTok</span><span className="mt-1 block text-xs leading-5 text-slate-500">{t("Entre com o TikTok para publicar vídeos e acompanhar os resultados.")}</span></span>
              <ArrowRight size={18} className="shrink-0 text-indigo-600" />
            </button>
          </div>
          <div className="flex flex-col gap-2 rounded-xl border border-slate-200 p-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs leading-5 text-slate-600">{t("Já conectou um Instagram e quer outro? Entre com a outra conta na tela de login do Instagram. Se ela ainda abrir a mesma conta, saia do instagram.com neste navegador e tente de novo.")}</p>
            <Button variant="outline" onClick={connectInstagramLogin} className="shrink-0 gap-2"><Plus size={15} />{t("Adicionar outra conta do Instagram")}</Button>
          </div>
          <div className="rounded-xl bg-slate-50 p-3 text-xs leading-5 text-slate-600">{t("Selecione apenas as contas e Páginas que deseja gerenciar. Se uma opção não estiver disponível, confira seu acesso a ela no Meta Business.")}</div>
        </DialogContent>
      </Dialog>

      {pendingAccounts.length > 0 && <Card className="border-indigo-200 bg-indigo-50/60 p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div><p className="text-xs font-bold uppercase tracking-[0.16em] text-indigo-700">{t("Nova conexão")}</p><h3 className="mt-1 text-lg font-bold text-slate-900">{t("Escolha quais contas deseja vincular")}</h3><p className="mt-1 text-sm text-slate-600">{t("A Meta encontrou {count} conta(s) profissional(is). Você pode selecionar todas ou apenas algumas.", { count: pendingAccounts.length })}</p></div>
          <Button variant="outline" onClick={() => setSelectedPendingIds(pendingAccounts.map((account) => account.id))}>{t("Selecionar todas")}</Button>
        </div>
        <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">{pendingAccounts.map((account) => <label key={account.id} className="flex cursor-pointer items-center gap-3 rounded-xl border border-indigo-100 bg-white p-3 transition hover:border-indigo-300"><input type="checkbox" checked={selectedPendingIds.includes(account.id)} onChange={(event) => setSelectedPendingIds((current) => event.target.checked ? [...current, account.id] : current.filter((id) => id !== account.id))} className="h-4 w-4 accent-indigo-600" /><div className={`flex h-10 w-10 items-center justify-center overflow-hidden rounded-full text-sm font-bold text-white ${isFacebookOnlyCompany(account) ? "bg-[#1877F2]" : "bg-gradient-to-tr from-purple-600 via-pink-500 to-amber-500"}`}><AvatarImage src={account.igProfilePicUrl} fallback={companyInitial(account)} /></div><div className="min-w-0"><p className="truncate font-bold text-slate-900">{companyLabel(account)}</p><p className="truncate text-xs text-slate-500">{isFacebookOnlyCompany(account) ? t("Página do Facebook sem Instagram") : account.pageName || t("Instagram profissional")}</p></div></label>)}</div>
        <div className="mt-4 flex flex-wrap justify-end gap-2"><Button variant="ghost" onClick={() => finishPendingSelection([])} disabled={savingSelection}>{t("Agora não")}</Button><Button onClick={() => finishPendingSelection(selectedPendingIds)} disabled={savingSelection}>{savingSelection ? t("Salvando...") : t("Vincular selecionadas ({count})", { count: selectedPendingIds.length })}</Button></div>
      </Card>}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">{[{ label: t("Contas ativas"), value: accounts.length.toString().padStart(2, "0"), icon: CheckCircle2, tone: "bg-emerald-50 text-emerald-600" }, { label: t("Seguidores totais"), value: totalFollowers.toLocaleString(locale), icon: Users, tone: "bg-indigo-50 text-indigo-600" }, { label: t("Última sincronização"), value: accounts[0]?.lastSyncAt ? new Date(accounts[0].lastSyncAt).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" }) : t("Aguardando"), icon: Activity, tone: "bg-sky-50 text-sky-600" }].map((stat) => (<Card key={stat.label} className="flex min-w-0 items-center gap-3 p-3.5 last:col-span-2 sm:last:col-span-1"><div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg sm:h-11 sm:w-11 ${stat.tone}`}><stat.icon size={19} /></div><div><p className="text-xs font-medium text-slate-500">{stat.label}</p><p className="break-words text-lg font-bold tracking-tight text-slate-900">{stat.value}</p></div></Card>))}</div>

      <details className="space-y-3 rounded-xl border border-slate-200 bg-white p-4"><summary className="cursor-pointer text-sm font-semibold">{t("Personalizar análise de perfil com IA")}</summary><p className="text-sm text-slate-600">{t("Informe seu objetivo e público, depois clique em Analisar com IA na conta desejada. A análise usa a bio, dados disponíveis e até oito legendas recentes dessa conta, enviados ao provedor de IA configurado; pode consumir sua cota.")}</p><div className="grid gap-3 md:grid-cols-2"><label className="text-sm font-semibold">{t("Objetivo (opcional)")}<input value={auditObjective} onChange={event => setAuditObjective(event.target.value)} maxLength={200} placeholder={t("Ex.: atrair clientes para meu serviço")} className="mt-2 w-full rounded-xl border p-3 font-normal" /></label><label className="text-sm font-semibold">{t("Público que deseja atrair (opcional)")}<input value={auditAudience} onChange={event => setAuditAudience(event.target.value)} maxLength={300} placeholder={t("Ex.: pequenos negócios da minha região")} className="mt-2 w-full rounded-xl border p-3 font-normal" /></label></div></details>
      {audit && <ProfileAudit key={auditVersion} audit={audit} username={auditAccount} />}

      {loading ? <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">{t("Carregando contas conectadas...")}</div> : accounts.length === 0 ? <Card className="flex flex-col items-center justify-center gap-4 p-12 text-center"><div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600"><Instagram size={25} /></div><div><h3 className="section-title">{t("Nenhuma conta conectada")}</h3><p className="mt-1 max-w-md text-sm text-slate-500">{t("Clique em Adicionar conta para entrar com a Meta e selecionar suas contas Instagram Business ou Creator.")}</p></div><Button onClick={() => setConnectDialogOpen(true)} className="gap-2 bg-indigo-600 text-white hover:bg-indigo-700"><Plus size={16} />{t("Adicionar conta")}</Button></Card> : <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">{accounts.map((account) => (<Card key={account.id} className="flex flex-col gap-5 p-5 transition-shadow hover:shadow-lg"><div className="flex flex-wrap items-start justify-between gap-2"><div className="flex min-w-0 flex-1 items-center gap-3"><div className={`flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full text-sm font-bold text-white ${isFacebookOnlyCompany(account) ? "bg-[#1877F2]" : "bg-gradient-to-tr from-purple-600 via-pink-500 to-amber-500"}`}><AvatarImage src={account.igProfilePicUrl} alt={t("Avatar de {username}", { username: companyLabel(account) })} fallback={companyInitial(account)} /></div><div className="min-w-0"><h3 className="break-words text-sm font-bold text-slate-900">{companyLabel(account)}</h3><p className="text-sm text-slate-500">{isFacebookOnlyCompany(account) ? t("Página do Facebook sem Instagram vinculado") : t("{count} seguidores", { count: account.igFollowersCount.toLocaleString(locale) })}</p></div></div><div className="flex flex-wrap items-center gap-1.5">{isFacebookOnlyCompany(account) && <Badge variant="secondary" className="gap-1 text-[#1877F2]" title={t("Publica e mostra relatórios só no Facebook. Para usar o Instagram desta empresa, vincule um Instagram à Página na Meta e conecte de novo com o Facebook.")}><SiFacebook size={12} />{t("Só Facebook")}</Badge>}{account.authProvider === "instagram" && <Badge variant="secondary" title={t("Conectada pelo Login do Instagram, sem Página do Facebook")}>{t("Login Instagram")}</Badge>}<Badge variant="success" className="gap-1"><CheckCircle2 size={12} />{t("Ativo")}</Badge></div></div><div className="rounded-xl bg-slate-50 px-3 py-2.5 text-xs text-slate-500">{account.syncing ? <span className="inline-flex items-center gap-1.5 font-semibold text-indigo-700"><RefreshCw size={12} className="animate-spin" />{t("Importando publicações e métricas…")}</span> : <>{t("Última sincronização")} <span className="font-semibold text-slate-700">{account.lastSyncAt ? new Date(account.lastSyncAt).toLocaleString(locale) : t("Ainda não sincronizada")}</span></>}</div><div className="mt-auto flex flex-wrap gap-2"><Button variant="secondary" onClick={() => syncAccount(account.id)} disabled={syncingId === account.id || account.syncing} className="flex-1 gap-2"><RefreshCw size={15} className={syncingId === account.id || account.syncing ? "animate-spin" : ""} />{syncingId === account.id || account.syncing ? t("Sincronizando") : t("Sincronizar")}</Button>{!isFacebookOnlyCompany(account) && <Button variant="outline" onClick={() => analyzeAccount(account)} disabled={Boolean(auditLoadingId)} className="gap-2 text-indigo-700"><Sparkles size={15} />{auditLoadingId === account.id ? t("Analisando") : t("Analisar com IA")}</Button>}<Button variant="outline" size="icon" title={t("Desconectar {name}", { name: companyLabel(account) })} onClick={() => disconnectAccount(account)} className="text-rose-600 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"><Trash2 size={16} /></Button></div></Card>))}</div>}

      <Card className="border-slate-200/80 bg-white p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3"><div className="flex h-11 w-11 items-center justify-center rounded-xl bg-slate-900 text-white"><AtSign size={19} /></div><div><h3 className="section-title">Threads</h3><p className="text-sm text-slate-500">{threadsAccounts.length ? t("@{username} conectado", { username: threadsAccounts[0].username }) : t("Conecte um perfil para publicar e acompanhar os resultados.")}</p><p className="mt-1 text-xs text-slate-500">{t("Veja as publicações e métricas disponíveis em Analytics → Threads. Os dados dependem das permissões concedidas pela conta.")}</p></div></div>
          <Button variant={threadsAccounts.length ? "outline" : "secondary"} onClick={connectThreads} disabled={Boolean(threadsOAuthStatus && (!threadsOAuthStatus.appIdConfigured || !threadsOAuthStatus.appSecretConfigured))} className="gap-2">{threadsAccounts.length ? t("Conectar outra conta") : threadsOAuthStatus && (!threadsOAuthStatus.appIdConfigured || !threadsOAuthStatus.appSecretConfigured) ? t("Conexão em configuração") : t("Entrar com Threads")}</Button>
        </div>
        {threadsOAuthStatus && (!threadsOAuthStatus.appIdConfigured || !threadsOAuthStatus.appSecretConfigured) && <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950"><p className="font-semibold">{t("A conexão automática ainda não está pronta")}</p><p className="mt-1">{t("O administrador do UX Code Social precisa concluir a configuração do Threads uma vez no servidor. Você não precisa criar aplicativo, copiar ID ou colar token.")}</p></div>}
        {threadsAccounts.length > 0 && <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">{threadsAccounts.map((account) => <div key={account.id} className="flex items-center justify-between rounded-xl border border-slate-200 px-3 py-2.5"><span className="text-sm font-semibold text-slate-800">@{account.username}</span><div className="flex flex-wrap items-center justify-end gap-2"><CompanyLinkSelect network="threads" accountId={account.id} value={account.workspaceAccountId} label={`@${account.username}`} onLinked={() => void refreshAccounts()} /><Badge variant="success">{t("Ativo")}</Badge><Button variant="ghost" size="icon" title={t("Desconectar @{username}", { username: account.username })} onClick={() => disconnectThreads(account)} disabled={disconnectingThreadId === account.id} className="h-8 w-8 text-rose-600 hover:bg-rose-50 hover:text-rose-700"><Trash2 size={14}/></Button></div></div>)}</div>}
      </Card>

      <XAccountsCard onConnect={connectX} />

      <YouTubeAccountsCard onConnect={connectYouTube} />
      <TikTokAccountsCard onConnect={connectTikTok} />
    </div>
  )
}
