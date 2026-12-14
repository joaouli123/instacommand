import { DEFAULT_TIMEZONE } from './tool-kit';

// Facts here mirror the validation in posts.routes.ts, post-readiness.ts and
// advanced-settings.ts. Update them together.
export const PUBLISHING_GUIDE = {
  workflow: [
    '1. get_workspace_overview para obter accountId (Instagram), threadsAccountId e permissões.',
    '2. Mídias geradas ou anexadas no chat do ChatGPT: envie com import_chat_files (nunca converta imagem para base64). Arquivo local (Codex, terminal): create_media_upload_link e o curl retornado (se o sandbox bloquear a rede, peça permissão para esse curl), depois get_uploaded_media. upload_media_base64 só para arquivos minúsculos quando nada mais funcionar. Para URL pública direta use mediaUrls. Só peça envio manual pelo link se não tiver acesso ao arquivo. Preserve a ordem e nunca invente URLs ou substitua por outras imagens.',
    '3. create_post com status DRAFT. Mostre ao usuário: redes, formato, legenda final (captionAsPublished), mídias e data/hora.',
    '4. Após confirmação: schedule_post (agendar) ou publish_post_now (publicar agora, confirm=true).',
    '5. Confira o resultado com get_post. Nunca repita uma publicação de resultado incerto sem checar o status.',
  ],
  formats: {
    IMAGE: 'Uma imagem. Instagram (feed), Facebook (foto da Página), Threads e X.',
    CAROUSEL: 'De 2 a 10 mídias (no X, até 4). Instagram e Threads aceitam imagens e vídeos misturados; o álbum do Facebook aceita somente fotos.',
    REEL: 'Um vídeo. Instagram (Reels), Facebook (vídeo da Página), Threads (vídeo), X (vídeo) e YouTube (youtubeSettings.format: video para vídeo comum, short para vertical ou quadrado de até 3 minutos).',
    STORY: 'Uma imagem ou vídeo. Somente Instagram.',
    TEXT: 'Somente Threads e/ou X, sem mídia. Até 500 caracteres no Threads e 280 no X.',
  },
  platforms: {
    INSTAGRAM: 'Exige accountId de uma conta do Instagram conectada.',
    FACEBOOK: 'Publica na Página do Facebook vinculada à conta do Instagram (accountId). Stories não são suportados.',
    THREADS: 'Exige threadsAccountId. Mesmo em posts somente para Threads, accountId (Instagram) continua obrigatório.',
    X: 'Exige xAccountId (campo "x" de list_accounts). Texto de até 280 caracteres (com hashtags), até 4 imagens ou 1 vídeo. Cada post consome créditos da API do X do workspace; links no texto custam bem mais — prefira deixar o link na bio. accountId (Instagram) continua obrigatório.',
    YOUTUBE: 'Exige youtubeAccountId (campo "youtube" de list_accounts), formato REEL com 1 vídeo e youtubeSettings: title (até 100 caracteres) e madeForKids (pergunte ao usuário). A legenda vira a descrição (até 5.000 caracteres, sem < ou >). Enquanto o app não passa pela auditoria do YouTube, os vídeos ficam privados. Excluir no UX Code Social não remove o vídeo do canal. accountId (Instagram) continua obrigatório.',
  },
  limits: {
    caption: 'Até 2.200 caracteres (Instagram). No Threads, texto final de até 500 caracteres; no X, até 280.',
    hashtags: 'Até 30 no campo hashtags (recomendado 3 a 8), sem o símbolo #.',
    media: 'Até 10 mídias por post, 300 MB por arquivo (Stories: até 100 MB, limite da Meta). O UX Code Social não recomprime nada: o arquivo vai original para a Meta, que recomprime todo vídeo ao publicar (Reels até 25 Mbps). Para máxima qualidade, envie o master em MP4 H.264 1080x1920 30 fps sem reduzir bitrate. Formatos: JPG, PNG, WebP, GIF, MP4, MOV. Para Instagram, prefira JPG e vídeo MP4 (H.264/AAC); Reels e Stories em 9:16.',
    mediaUrls: 'Use as URLs de import_chat_files/create_media_upload_link/upload_media_base64 ou qualquer URL pública direta (create_post/update_post importam e conferem cada arquivo antes de salvar): as redes baixam o arquivo de uma URL pública e o UX Code Social reconhece vídeos pela extensão .mp4/.mov que essas ferramentas garantem.',
  },
  hashtags: 'As hashtags do campo hashtags são acrescentadas ao final da legenda (após uma linha em branco) no momento de agendar ou publicar — o mesmo comportamento do compositor. Hashtags já escritas na legenda não são duplicadas. Rascunhos guardam legenda e hashtags separadas.',
  scheduling: [
    `Datas sempre em ISO 8601 com fuso explícito (ex.: 2026-10-10T18:30:00-03:00). Fuso padrão do workspace: ${DEFAULT_TIMEZONE}.`,
    'DRAFT nunca é publicado. scheduledFor de um rascunho define o dia em que ele aparece no calendário.',
    'SCHEDULED é publicado automaticamente pela fila na data escolhida, que precisa estar no futuro.',
    'Para agendar, o post precisa estar completo: mídias corretas para o formato e texto quando for TEXT.',
    'Editar um post agendado mantém o agendamento. unschedule_post devolve para rascunho.',
    'Posts publicados ou em processamento não podem mais ser editados.',
  ],
  instagramAdvanced: {
    altTexts: 'Texto alternativo por mídia, na ordem de mediaUrls (até 1.000 caracteres cada; aplicado às imagens).',
    collaborators: 'Até 3 colaboradores em IMAGE, CAROUSEL ou REEL.',
    firstComment: 'Comentário publicado logo após o post (não vale para STORY).',
    disableComments: 'Desativa comentários (não vale para STORY).',
    userTags: 'Até 20 marcações em IMAGE ou CAROUSEL, com posição x/y de 0 a 1 e o índice da mídia.',
    isAiGenerated: 'Rótulo "Feito com IA" (campo isAiGenerated do post, fora de advancedSettings). Somente quando o Instagram está entre as redes.',
    locationId: 'Localização em IMAGE, CAROUSEL ou REEL (não em STORY). Busque com locations_search; guarde locationId e locationName.',
    shareToFeed: 'Somente REEL: false publica só na aba Reels, sem aparecer no feed/grade. Padrão true.',
    coverUrl: 'Somente REEL: imagem pública de capa (importe com import_media_from_url). Alternativa: thumbOffset (ms do quadro do vídeo). Não use os dois.',
    trialGraduation: 'Somente REEL: Reel de teste mostrado primeiro a não seguidores. MANUAL ou SS_PERFORMANCE (automático por desempenho).',
    notSupportedByApi: 'A API oficial não oferece: ocultar curtidas, marcar produtos sem loja aprovada, enquetes/figurinhas de Stories, filtros, edição de capa no grade, legendas automáticas e lembretes; a música só vem da busca search_instagram_audio.',
    instagramAudio: 'Música da biblioteca do Instagram, somente em REEL publicado no Instagram. Busque com search_instagram_audio.',
  },
  deletion: 'A API oficial do Instagram não permite excluir mídia já publicada: delete_post remove do UX Code Social e tenta excluir no Facebook, no Threads e no X; o post do Instagram precisa ser apagado no app.',
  safety: [
    'Peça confirmação explícita antes de publicar agora, agendar, excluir, responder comentários, enviar mensagens ou desconectar contas.',
    'Conectar contas exige que o usuário abra o link de autorização da Meta, do Threads ou do X no navegador.',
  ],
};
