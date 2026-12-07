import type { ReactNode } from "react"
import Link from "next/link"
import { Archivo } from "next/font/google"
import { SiFacebook, SiInstagram, SiThreads, SiTiktok, SiX, SiYoutube } from "@icons-pack/react-simple-icons"
import { Check, Command, KeyRound, Plug, Plus } from "lucide-react"
import { SHARE_IMAGE, SITE_NAME, SITE_URL } from "@/lib/seo"
import { Scenes, type SceneData } from "./Scenes"
import { Screen, ShotImage, type Shot } from "./Screen"
import styles from "./landing.module.css"

// One family for the whole page: condensed and heavy for headlines, normal width for reading.
const archivo = Archivo({ subsets: ["latin"], axes: ["wdth"], variable: "--font-archivo", display: "swap" })

const SIGN_UP = "/login?criar=1"
const WHATSAPP = "https://wa.me/5541987038339"
const ORG_ID = "https://uxcode.com.br/#organization"

// Every screen on the page is a real screenshot of the product, taken from an example account with made-up data.
const EXAMPLE = "Telas reais do sistema, numa conta de exemplo com dados fictícios."

const HERO_SHOT: Shot = {
  name: "painel",
  path: "/",
  alt: "Dashboard do UX Code Social numa conta de exemplo: um cartão para cada rede da empresa (Instagram, Facebook, Threads, X, YouTube e TikTok) com seguidores, alcance e engajamento.",
  width: 2880,
  height: 1800,
}

const NETWORKS = [
  { name: "Instagram", icon: <SiInstagram size={30} /> },
  { name: "Facebook", icon: <SiFacebook size={30} /> },
  { name: "Threads", icon: <SiThreads size={30} /> },
  { name: "X", icon: <SiX size={26} /> },
  { name: "YouTube", icon: <SiYoutube size={30} /> },
  { name: "TikTok", icon: <SiTiktok size={30} /> },
]

const SCENES: SceneData[] = [
  {
    id: "criar",
    label: "Criar",
    title: "Escreva uma vez, publique em várias redes.",
    body: "Monte posts de feed, carrossel, Reels, Stories ou só texto, escolha as contas e peça à IA uma legenda a partir do que você contar. Você revisa tudo antes de sair.",
    points: ["Feed, carrossel, Reels, Stories e texto", "Uma publicação para várias contas e redes", "Legenda e conteúdo sugeridos por IA"],
    shot: {
      name: "criar",
      path: "/composer",
      alt: "Tela de criação de post do UX Code Social numa conta de exemplo: as etapas, o texto do post e a prévia de como ele fica no Instagram.",
      width: 2368,
      height: 1760,
    },
  },
  {
    id: "agendar",
    label: "Agendar",
    title: "A semana inteira, à vista.",
    body: "Veja no calendário o que sai em cada dia e em cada rede. Sem ideia para hoje? O plano do dia sugere três posts com legenda, chamada, horário e ideia de Story, e guarda tudo como rascunho.",
    points: ["Calendário com tudo o que está agendado", "Plano do dia com três sugestões de post", "Rascunhos para revisar antes de agendar"],
    shot: {
      name: "agendar",
      path: "/calendar",
      alt: "Calendário do UX Code Social numa conta de exemplo, com os posts agendados e publicados de cada dia e a rede de cada um.",
      width: 2368,
      height: 1760,
    },
  },
  {
    id: "responder",
    label: "Responder",
    title: "Ninguém fica sem resposta.",
    body: "Crie regras para comentários e mensagens: todos, ou só os que têm uma palavra-chave. A resposta sai de um modelo pronto ou da IA, em público, no privado ou por mensagem direta, nas redes que permitem. O que precisar de cuidado espera a sua revisão.",
    points: [
      "Gatilhos por comentário, mensagem ou palavra-chave",
      "Resposta por modelo ou por IA, com fila de revisão",
      "Cada conversa no robô, com uma pessoa ou pausada",
    ],
    shot: {
      name: "responder",
      path: "/automations",
      alt: "Conversas do UX Code Social numa conta de exemplo: a lista de mensagens e comentários e uma conversa respondida automaticamente pelo robô.",
      width: 2368,
      height: 1760,
    },
  },
  {
    id: "medir",
    label: "Medir",
    title: "Relatório pronto para mandar ao cliente.",
    body: "Acompanhe cada rede no período que escolher. Baixe em CSV ou PDF, ou mande um link que o cliente abre direto, sem entrar no sistema.",
    points: ["Relatórios por rede e por período", "Exportação em CSV e PDF", "Link de compartilhamento para o cliente"],
    shot: {
      name: "medir",
      path: "/analytics",
      alt: "Relatório do Instagram no UX Code Social numa conta de exemplo: seguidores, alcance, visualizações e interações comparados ao período anterior.",
      width: 2368,
      height: 1760,
    },
  },
  {
    id: "pesquisar",
    label: "Pesquisar",
    title: "De olho no que acontece lá fora.",
    body: "Acompanhe concorrentes no Instagram e no YouTube, siga hashtags do seu nicho e veja o que está em alta no YouTube para tirar ideias de pauta.",
    points: ["Concorrentes no Instagram e no YouTube", "Hashtags acompanhadas", "Tendências do YouTube"],
    shot: {
      name: "pesquisar",
      path: "/competitors",
      alt: "Comparativo de concorrentes do UX Code Social numa conta de exemplo: seguidores, engajamento e frequência de posts de cada perfil.",
      width: 2368,
      height: 1760,
    },
  },
]

const FAQ: { q: string; a: ReactNode; text: string }[] = [
  {
    q: "O UX Code Social é o Instagram ou um produto da Meta?",
    a: "Não. É um produto independente da UX Code. Não é afiliado, patrocinado nem administrado pela Meta. Os nomes das redes aparecem só para indicar com quais plataformas ele se conecta.",
    text: "Não. É um produto independente da UX Code. Não é afiliado, patrocinado nem administrado pela Meta. Os nomes das redes aparecem só para indicar com quais plataformas ele se conecta.",
  },
  {
    q: "Quais redes sociais posso conectar?",
    a: "Instagram, Facebook, Threads, X, YouTube e TikTok. O que dá para fazer em cada uma depende da rede, das permissões que você aprova e do que a plataforma libera para integrações.",
    text: "Instagram, Facebook, Threads, X, YouTube e TikTok. O que dá para fazer em cada uma depende da rede, das permissões que você aprova e do que a plataforma libera para integrações.",
  },
  {
    q: "Preciso informar a senha das minhas redes?",
    a: "Não. A conexão é feita na página oficial de cada plataforma. A senha do UX Code Social é só dele: nunca informe aqui a senha do Instagram, do Facebook ou do Threads.",
    text: "Não. A conexão é feita na página oficial de cada plataforma. A senha do UX Code Social é só dele: nunca informe aqui a senha do Instagram, do Facebook ou do Threads.",
  },
  {
    q: "Dá para cuidar de várias empresas ou clientes?",
    a: "Sim. Cada empresa tem o seu espaço, com as próprias contas, posts e relatórios.",
    text: "Sim. Cada empresa tem o seu espaço, com as próprias contas, posts e relatórios.",
  },
  {
    q: "Como funciona o assistente de IA?",
    a: "O UX Code Social tem um servidor MCP que se conecta a assistentes compatíveis, como o Claude. Você pede em texto e o assistente usa as ferramentas do sistema. Antes de publicar, apagar ou responder em seu nome, ele pede a sua confirmação.",
    text: "O UX Code Social tem um servidor MCP que se conecta a assistentes compatíveis, como o Claude. Você pede em texto e o assistente usa as ferramentas do sistema. Antes de publicar, apagar ou responder em seu nome, ele pede a sua confirmação.",
  },
  {
    q: "Como desconecto uma conta ou apago meus dados?",
    a: (
      <>
        Você desconecta qualquer rede pelo painel quando quiser. Para apagar os dados, siga as instruções da página{" "}
        <Link href="/exclusao-de-dados" className={styles.inlineLink}>
          Exclusão de dados
        </Link>
        .
      </>
    ),
    text: "Você desconecta qualquer rede pelo painel quando quiser. Para apagar os dados, siga as instruções da página Exclusão de dados.",
  },
]

const DESCRIPTION =
  "Crie, agende e publique no Instagram, Facebook, Threads, X, YouTube e TikTok, responda comentários com automações e veja relatórios em um só painel."

const JSON_LD = {
  "@context": "https://schema.org",
  "@graph": [
    {
      // Same company node as uxcode.com.br (same @id and names), so search engines join the two sites.
      "@type": "Organization",
      "@id": ORG_ID,
      name: "UX Code",
      legalName: "UX Code Desenvolvimento Web",
      url: "https://uxcode.com.br/",
      logo: "https://uxcode.com.br/assets/img/logo-uxcode.png",
      taxID: "66.650.579/0001-46",
      telephone: "+55-41-98703-8339",
      address: { "@type": "PostalAddress", addressLocality: "Curitiba", addressRegion: "PR", addressCountry: "BR" },
      contactPoint: {
        "@type": "ContactPoint",
        contactType: "customer service",
        telephone: "+55-41-98703-8339",
        url: WHATSAPP,
        areaServed: "BR",
        availableLanguage: ["Portuguese", "English"],
      },
      sameAs: ["https://www.instagram.com/_uxcode/", "https://www.linkedin.com/company/ux-code/"],
    },
    {
      "@type": "WebSite",
      "@id": `${SITE_URL}/#website`,
      url: SITE_URL,
      name: SITE_NAME,
      inLanguage: "pt-BR",
      publisher: { "@id": ORG_ID },
    },
    {
      "@type": "WebPage",
      "@id": `${SITE_URL}/#webpage`,
      url: `${SITE_URL}/`,
      name: `Agendar posts e gerir redes sociais | ${SITE_NAME}`,
      description: DESCRIPTION,
      inLanguage: "pt-BR",
      isPartOf: { "@id": `${SITE_URL}/#website` },
      about: { "@id": `${SITE_URL}/#app` },
      primaryImageOfPage: { "@id": `${SITE_URL}/#painel` },
      publisher: { "@id": ORG_ID },
    },
    {
      "@type": "ImageObject",
      "@id": `${SITE_URL}/#painel`,
      contentUrl: `${SITE_URL}/landing/${HERO_SHOT.name}-l.webp`,
      width: HERO_SHOT.width,
      height: HERO_SHOT.height,
      caption: HERO_SHOT.alt,
    },
    {
      "@type": "SoftwareApplication",
      "@id": `${SITE_URL}/#app`,
      name: SITE_NAME,
      url: SITE_URL,
      description: DESCRIPTION,
      applicationCategory: "BusinessApplication",
      operatingSystem: "Web",
      inLanguage: "pt-BR",
      screenshot: { "@id": `${SITE_URL}/#painel` },
      image: `${SITE_URL}${SHARE_IMAGE.url}`,
      featureList: [
        "Criação de posts de feed, carrossel, Reels, Stories e texto",
        "Agendamento e calendário de publicações",
        "Plano diário de posts sugerido por IA",
        "Automação de respostas a comentários e mensagens",
        "Relatórios por rede com exportação em CSV e PDF",
        "Acompanhamento de concorrentes, hashtags e tendências do YouTube",
        "Servidor MCP para assistentes de IA compatíveis",
      ],
      publisher: { "@id": ORG_ID },
    },
    {
      "@type": "FAQPage",
      "@id": `${SITE_URL}/#perguntas`,
      mainEntity: FAQ.map((item) => ({
        "@type": "Question",
        name: item.q,
        acceptedAnswer: { "@type": "Answer", text: item.text },
      })),
    },
  ],
}

function Brand() {
  return (
    <Link href="/" className={styles.brand} aria-label={`${SITE_NAME}, início`}>
      <span className={styles.brandMark}>
        <Command size={17} strokeWidth={2.4} aria-hidden="true" />
      </span>
      <span className={styles.brandName}>{SITE_NAME}</span>
    </Link>
  )
}

export function CinematicLanding() {
  return (
    <div className={`${archivo.variable} ${styles.landing} ${styles.letterbox}`}>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(JSON_LD).replace(/</g, "\\u003c") }} />
      <div className={styles.grain} aria-hidden="true" />

      <header className={styles.header}>
        <div className={styles.headerInner}>
          <Brand />
          <nav className={styles.nav} aria-label="Seções da página">
            <a href="#funcoes">Funções</a>
            <a href="#assistente">Assistente de IA</a>
            <a href="#redes">Redes</a>
            <a href="#perguntas">Perguntas</a>
          </nav>
          <div className={styles.actions}>
            <Link href="/login" className={`${styles.btn} ${styles.btnGhost} ${styles.btnSmall} ${styles.hideXs}`}>
              Entrar
            </Link>
            <Link href={SIGN_UP} className={`${styles.btn} ${styles.btnPrimary} ${styles.btnSmall}`}>
              Criar minha conta
            </Link>
          </div>
        </div>
      </header>

      <main>
        <section className={styles.hero} aria-labelledby="titulo">
          <div className={styles.beam} aria-hidden="true" />
          <div className={styles.heroInner}>
            <h1 id="titulo" className={styles.h1}>
              <span className={styles.h1Line}>
                <span>Poste, responda e meça</span>
              </span>
              <span className={styles.h1Line}>
                <span>sem trocar de aba.</span>
              </span>
            </h1>
            <div className={styles.heroRow}>
              <p className={styles.heroSub}>
                Crie, agende e publique no <strong>Instagram, Facebook, Threads, X, YouTube e TikTok</strong>. Responda
                comentários e mensagens com automações, acompanhe relatórios e peça ao seu assistente de IA para fazer
                por você.
              </p>
              <div>
                <div className={styles.heroCta}>
                  <Link href={SIGN_UP} className={`${styles.btn} ${styles.btnPrimary}`}>
                    Criar minha conta
                  </Link>
                  <a href="#funcoes" className={`${styles.btn} ${styles.btnGhost}`}>
                    Ver as funções
                  </a>
                </div>
                <p className={styles.heroNote}>Produto independente da UX Code. Não é o Instagram nem um produto da Meta.</p>
              </div>
            </div>
          </div>
          <figure className={styles.heroStage}>
            <div className={styles.heroScreen}>
              <Screen path={HERO_SHOT.path} ratio={`${HERO_SHOT.width} / ${HERO_SHOT.height}`}>
                <ShotImage shot={HERO_SHOT} sizes="(min-width: 1288px) 1240px, calc(100vw - 48px)" priority />
              </Screen>
            </div>
            <figcaption className={styles.heroCaption}>{EXAMPLE}</figcaption>
          </figure>
        </section>

        <section id="funcoes" className={styles.section} aria-labelledby="funcoes-titulo">
          <h2 id="funcoes-titulo" className={styles.h2}>
            Do rascunho ao relatório, no mesmo lugar.
          </h2>
          <p className={styles.lead}>
            Cinco cenas do dia a dia de quem cuida de redes sociais, de uma marca ou de vários clientes, mostradas nas
            telas do próprio sistema.
          </p>
          <Scenes scenes={SCENES} caption={EXAMPLE} />
        </section>

        <section id="assistente" className={`${styles.section} ${styles.sectionTight}`} aria-labelledby="assistente-titulo">
          <div className={styles.assistant}>
            <div>
              <h2 id="assistente-titulo" className={styles.h2}>
                Peça ao seu assistente de IA.
              </h2>
              <p className={styles.lead}>
                O {SITE_NAME} tem um servidor MCP: conecte um assistente compatível, como o Claude, e peça em português
                para criar, agendar, responder ou buscar um relatório. Antes de publicar, apagar ou responder em seu
                nome, ele pede a sua confirmação.
              </p>
              <p className={styles.lead}>Quem trabalha no terminal também envia fotos e vídeos direto do computador pela linha de comando.</p>
              <ul className={styles.toolList} aria-label="Algumas das ações disponíveis para o assistente">
                <li>Agendar post</li>
                <li>Publicar agora</li>
                <li>Responder comentário</li>
                <li>Relatório por rede</li>
                <li>Plano do dia</li>
                <li>Concorrentes</li>
                <li>Enviar mídia</li>
              </ul>
            </div>
            <div className={styles.chat} role="img" aria-label="Exemplo de conversa: a pessoa pede para agendar um carrossel, o assistente confirma os detalhes e agenda.">
              <p className={`${styles.chatMsg} ${styles.chatMine}`}>
                Agende o carrossel de dicas para amanhã às 9h no Instagram e no Facebook.
              </p>
              <p className={styles.chatTool}>
                <Plug size={14} />
                Usando <strong>schedule_post</strong>
              </p>
              <p className={styles.chatMsg}>
                Vou agendar o carrossel “5 dicas para vender mais” para amanhã, às 9h, no Instagram e no Facebook. Posso
                confirmar?
              </p>
              <p className={`${styles.chatMsg} ${styles.chatMine}`}>Pode agendar.</p>
              <p className={`${styles.chatMsg} ${styles.chatDone}`}>
                <Check size={16} strokeWidth={3} />
                Agendado para amanhã às 9h nas duas contas.
              </p>
            </div>
          </div>
        </section>

        <section id="redes" className={`${styles.section} ${styles.sectionTight}`} aria-labelledby="redes-titulo">
          <h2 id="redes-titulo" className={styles.h2}>
            Seis redes, um calendário.
          </h2>
          <p className={styles.lead}>
            Conecte as contas pelo login oficial de cada rede. O que dá para fazer muda de uma para outra: depende das
            permissões que você aprova e do que cada plataforma libera.
          </p>
          <ul className={styles.networks}>
            {NETWORKS.map((network) => (
              <li key={network.name}>
                <span aria-hidden="true">{network.icon}</span>
                {network.name}
              </li>
            ))}
          </ul>
        </section>

        <section id="como-funciona" className={`${styles.section} ${styles.sectionTight}`} aria-labelledby="passos-titulo">
          <h2 id="passos-titulo" className={styles.h2}>
            Comece em três passos.
          </h2>
          <ol className={styles.steps}>
            <li>
              <h3>Crie sua conta</h3>
              <p>Cadastre seu e-mail e monte o espaço da sua empresa. Se você atende clientes, cada um fica separado.</p>
            </li>
            <li>
              <h3>Conecte suas redes</h3>
              <p>Em Contas, inicie a conexão e autorize o acesso na página oficial da plataforma. Dá para desconectar quando quiser.</p>
            </li>
            <li>
              <h3>Agende e acompanhe</h3>
              <p>Crie os posts, ligue as automações de resposta e veja os relatórios no mesmo painel.</p>
            </li>
          </ol>
          <p className={styles.warning}>
            <KeyRound size={18} aria-hidden="true" />
            <span>
              A senha do {SITE_NAME} não é a senha da sua rede social. Não informe sua senha do Instagram, Facebook ou
              Threads no formulário do {SITE_NAME}.
            </span>
          </p>
        </section>

        <section id="perguntas" className={`${styles.section} ${styles.sectionTight}`} aria-labelledby="perguntas-titulo">
          <h2 id="perguntas-titulo" className={styles.h2}>
            Perguntas frequentes
          </h2>
          <div className={styles.faq}>
            {FAQ.map((item) => (
              <details key={item.q}>
                <summary>
                  {item.q}
                  <Plus size={20} aria-hidden="true" />
                </summary>
                <p>{item.a}</p>
              </details>
            ))}
          </div>
        </section>

        <section className={`${styles.section} ${styles.sectionTight}`} lang="en" aria-labelledby="about-title">
          <div className={styles.english}>
            <h2 id="about-title">About this service</h2>
            <div>
              <p>
                {SITE_NAME} is an independent product operated by UX Code Desenvolvimento Web (Curitiba, Brazil). It helps
                users plan posts, view analytics and manage interactions for accounts they are authorized to administer. It
                is not Instagram and is not affiliated with, sponsored by, or operated by Meta.
              </p>
              <p>
                Accounts are connected through each platform&apos;s official authorization page. Never enter your Instagram,
                Facebook or Threads password in {SITE_NAME}&apos;s login form. Features depend on the platform, permissions
                and API availability.
              </p>
              <p>
                Users can disconnect their accounts and request data deletion at any time. Social network trademarks
                identify integrations only. Read the <Link href="/privacy-policy" className={styles.inlineLink}>Privacy Policy</Link>,
                the <Link href="/terms-of-service" className={styles.inlineLink}>Terms of Service</Link> and the{" "}
                <Link href="/data-deletion" className={styles.inlineLink}>Data Deletion</Link> instructions.
              </p>
            </div>
          </div>
        </section>

        <section className={styles.finale} aria-labelledby="final-titulo">
          <h2 id="final-titulo" className={styles.h2}>
            Sua próxima semana de posts começa aqui.
          </h2>
          <div className={styles.heroCta}>
            <Link href={SIGN_UP} className={`${styles.btn} ${styles.btnPrimary}`}>
              Criar minha conta
            </Link>
            <Link href="/login" className={`${styles.btn} ${styles.btnGhost}`}>
              Entrar
            </Link>
          </div>
        </section>
      </main>

      <footer className={styles.footer}>
        <div className={styles.footerInner}>
          <div>
            <div className={styles.footerBrand}>
              <Brand />
            </div>
            <p>
              Produto independente da UX Code. Não é o Instagram nem um produto da Meta. Não é afiliado, patrocinado ou
              administrado pela Meta.
            </p>
            <p>Operado por UX Code Desenvolvimento Web, CNPJ 66.650.579/0001-46, Curitiba, Paraná, Brasil.</p>
            <p>
              WhatsApp: <a href={WHATSAPP}>(41) 98703-8339</a>
            </p>
          </div>
          <div>
            <h2>Produto</h2>
            <ul>
              <li><a href="#funcoes">Funções</a></li>
              <li><a href="#assistente">Assistente de IA</a></li>
              <li><Link href="/sobre">Sobre o serviço</Link></li>
              <li><Link href="/login">Entrar</Link></li>
              <li><a href="https://uxcode.com.br/#contato">Fale com a UX Code</a></li>
            </ul>
          </div>
          <div>
            <h2>Documentos</h2>
            <ul>
              <li><Link href="/politica-de-privacidade">Política de privacidade</Link></li>
              <li><Link href="/termos-de-servico">Termos de serviço</Link></li>
              <li><Link href="/exclusao-de-dados">Exclusão de dados</Link></li>
              <li lang="en"><Link href="/privacy-policy">Privacy policy</Link></li>
              <li lang="en"><Link href="/terms-of-service">Terms of service</Link></li>
              <li lang="en"><Link href="/data-deletion">Data deletion</Link></li>
            </ul>
          </div>
        </div>
      </footer>
    </div>
  )
}

export const LANDING_DESCRIPTION = DESCRIPTION
