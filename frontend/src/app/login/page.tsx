"use client"

import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Lock, Mail, ArrowRight, ShieldCheck, UserRound } from "lucide-react"
import { ProductMark } from "@/components/brand/ProductMark"
import { loginDestination } from "@/lib/login-destination"
import toast from "react-hot-toast"
import { LanguageSwitch, useT } from "@/lib/i18n"

export default function LoginPage() {
  const t = useT()
  const [mode, setMode] = useState<"login" | "register">("login")
  // /login?criar=1 (the landing's sign-up buttons) opens straight on "create account"
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("criar") === "1") setMode("register")
  }, [])
  const [name, setName] = useState("")
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [loading, setLoading] = useState(false)

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    setLoading(true)

    try {
      const endpoint = mode === "register" ? "/api/auth/register" : "/api/auth/login"
      const body = mode === "register" ? { name, email, password } : { email, password }
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(body),
      })

      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data.user?.id) {
        throw new Error(t(data.error || data.message || "Não foi possível entrar na plataforma"))
      }

      try {
        localStorage.removeItem("instacommand_token")
        localStorage.removeItem("token")
        localStorage.removeItem("instacommand_user")
      } catch { /* HttpOnly sessions work without browser storage. */ }
      toast.success(mode === "register" ? t("Workspace criado com sucesso!") : data.user?.name ? t("Bem-vindo, {name}!", { name: data.user.name }) : t("Bem-vindo de volta!"))

      const next = new URLSearchParams(window.location.search).get("next")
      // A fresh document avoids reusing the anonymous shell/prefetch after the HttpOnly cookie changes.
      window.location.replace(loginDestination(next, window.location.origin))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("Não foi possível concluir o acesso"))
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="relative flex min-h-dvh w-full flex-col items-center justify-center overflow-hidden bg-slate-50 p-4">
      <div className="pointer-events-none absolute left-1/4 top-1/4 h-96 w-96 rounded-full bg-indigo-200/40 blur-[120px]" />
      <div className="pointer-events-none absolute bottom-1/4 right-1/4 h-96 w-96 rounded-full bg-pink-200/30 blur-[120px]" />

      <LanguageSwitch compact className="absolute right-4 top-4 z-20" />
      <Card className="relative z-10 flex w-full max-w-md flex-col rounded-2xl border border-slate-200/90 bg-white/95 p-8 shadow-xl backdrop-blur-md">
        <div className="mb-6 text-center">
          <ProductMark className="mx-auto mb-3 h-12 w-12 rounded-2xl" />
          <h1 className="mb-1 text-2xl font-extrabold tracking-tight text-slate-900">UX Code Social</h1>
          <p className="text-xs text-slate-500">{t("Seu workspace para gerenciar todas as redes")}</p>
          <p className="mt-2 text-xs font-medium text-slate-600">UX Code Desenvolvimento Web</p>
          <p className="mt-2 text-xs text-slate-500">{t("Sua conta e suas conexões existentes continuam válidas.")}</p>
        </div>

        <div className="mb-6 flex rounded-xl bg-slate-100 p-1 text-sm font-semibold">
          <button type="button" onClick={() => setMode("login")} className={`flex-1 rounded-lg px-3 py-2 transition ${mode === "login" ? "bg-white text-indigo-700 shadow-sm" : "text-slate-500"}`}>
            {t("Entrar")}
          </button>
          <button type="button" onClick={() => setMode("register")} className={`flex-1 rounded-lg px-3 py-2 transition ${mode === "register" ? "bg-white text-indigo-700 shadow-sm" : "text-slate-500"}`}>
            {t("Criar conta")}
          </button>
        </div>

        <div className="mb-6 flex items-center gap-2 rounded-xl border border-emerald-100 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
          <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" />
          <span>{t("Acesse somente com sua conta do UX Code Social. Não use a senha do Instagram, Facebook ou Threads.")}</span>
        </div>

        <form onSubmit={handleSubmit} className="mb-5 space-y-4">
          {mode === "register" && (
            <div>
              <Label htmlFor="workspace-name" className="mb-1.5 block text-xs font-semibold text-slate-700">{t("Nome")}</Label>
              <div className="relative">
                <UserRound className="absolute left-3.5 top-3 h-4 w-4 text-slate-400" />
                <Input id="workspace-name" type="text" autoComplete="name" maxLength={120} minLength={2} value={name} onChange={(event) => setName(event.target.value)} className="h-10 rounded-xl border-slate-200 bg-white pl-10 text-sm text-slate-900" placeholder={t("Seu nome")} required />
              </div>
            </div>
          )}

          <div>
            <Label htmlFor="workspace-email" className="mb-1.5 block text-xs font-semibold text-slate-700">{t("E-mail da sua conta UX Code Social")}</Label>
            <div className="relative">
              <Mail className="absolute left-3.5 top-3 h-4 w-4 text-slate-400" />
              <Input id="workspace-email" type="email" autoComplete="username" maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} className="h-10 rounded-xl border-slate-200 bg-white pl-10 text-sm text-slate-900" placeholder={t("voce@empresa.com")} required />
            </div>
          </div>

          <div>
            <Label htmlFor="workspace-password" className="mb-1.5 block text-xs font-semibold text-slate-700">{t("Senha do UX Code Social")}</Label>
            <div className="relative">
              <Lock className="absolute left-3.5 top-3 h-4 w-4 text-slate-400" />
              <Input id="workspace-password" type="password" autoComplete={mode === "register" ? "new-password" : "current-password"} maxLength={72} value={password} onChange={(event) => setPassword(event.target.value)} className="h-10 rounded-xl border-slate-200 bg-white pl-10 text-sm text-slate-900" placeholder={mode === "register" ? t("Pelo menos 10 caracteres") : t("Senha da sua conta UX Code Social")} minLength={mode === "register" ? 10 : 1} required />
            </div>
          </div>

          <Button type="submit" disabled={loading} className="h-11 w-full rounded-xl bg-indigo-600 text-sm font-semibold text-white shadow-xs transition-all hover:bg-indigo-700">
            {loading ? t("Aguarde...") : mode === "register" ? t("Criar meu workspace") : t("Entrar na plataforma")}
            <ArrowRight className="ml-2 h-4 w-4" />
          </Button>
        </form>

        <div className="rounded-xl border border-indigo-100 bg-indigo-50/70 px-3 py-3 text-center text-xs leading-5 text-indigo-800">
          {t("Depois de entrar, acesse")} <strong>{t("Contas")}</strong> {t("para conectar suas redes. A autorização acontece nas páginas oficiais de cada plataforma; não pedimos suas senhas de redes sociais aqui.")}
        </div>

        <p className="mt-5 text-center text-[11px] leading-5 text-slate-500">{t("Ferramenta independente da UX Code. Não é o Instagram nem um produto da Meta. Cada cliente administra somente as próprias contas.")}</p>
        <nav aria-label={t("Informações legais")} className="mt-4 flex flex-wrap justify-center gap-x-4 gap-y-2 text-[11px] text-slate-500">
          <a href="/sobre" className="underline underline-offset-2 hover:text-indigo-600">{t("Sobre o UX Code Social")}</a>
          <a href="/politica-de-privacidade" className="underline underline-offset-2 hover:text-indigo-600">{t("Política de Privacidade")}</a>
          <a href="/termos-de-servico" className="underline underline-offset-2 hover:text-indigo-600">{t("Termos de Serviço")}</a>
          <a href="/exclusao-de-dados" className="underline underline-offset-2 hover:text-indigo-600">{t("Exclusão de dados")}</a>
        </nav>
      </Card>
    </div>
  )
}
