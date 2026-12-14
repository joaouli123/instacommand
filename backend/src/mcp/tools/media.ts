import { z } from 'zod';
import { detectMediaSignature, SUPPORTED_MEDIA_DESCRIPTION } from '../../utils/media-signature';
import { ValidationError } from '../../utils/errors';
import { accountIdSchema, defineTool, READ, READ_LIVE, WRITE } from '../tool-kit';

// Base64 travels inside the JSON-RPC request; the MCP route accepts 25 MB bodies.
const MAX_BASE64_FILE_BYTES = 15 * 1024 * 1024;
const MAX_BASE64_TOTAL_BYTES = 18 * 1024 * 1024;

export function decodeBase64Media(data: string, index: number) {
  const payload = data.trim().replace(/^data:[^;,]+;base64,/i, '').replace(/\s+/g, '');
  if (!payload || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(payload)) throw new ValidationError(`O arquivo ${index + 1} não está em base64 válido.`);
  const buffer = Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  if (!buffer.length) throw new ValidationError(`O arquivo ${index + 1} está vazio.`);
  if (buffer.length > MAX_BASE64_FILE_BYTES) throw new ValidationError(`O arquivo ${index + 1} passa de 15 MB. Para arquivos maiores, use import_media_from_url ou o CLI.`);
  const detected = detectMediaSignature(buffer.subarray(0, 16));
  if (!detected) throw new ValidationError(`O arquivo ${index + 1} não é uma imagem ou vídeo suportado (${SUPPORTED_MEDIA_DESCRIPTION}).`);
  return { data: buffer, filename: `upload-${index + 1}${detected.extension}`, mimeType: detected.mimeType };
}

export const mediaTools = [
  defineTool({
    name: 'create_media_upload_link',
    title: 'Link para o usuário enviar imagens',
    category: 'media',
    description: 'Cria um link temporário para upload por curl ou navegador. Se o arquivo está no seu ambiente (ex.: imagem gerada pelo Codex ou salva em disco), envie direto pelo curl retornado (um -F "files=@arquivo" por imagem, na ordem); se o sandbox bloquear a rede, peça permissão de rede/execução fora do sandbox para esse curl. Imagens geradas ou anexadas no chat do ChatGPT: use import_chat_files. Só peça envio manual quando não tiver acesso ao arquivo. Consulte get_uploaded_media para obter as URLs em ordem.',
    scopes: ['write'],
    annotations: WRITE,
    inputSchema: {},
    handler: async (_args, { api }) => {
      const link = await api.post('/posts/upload-link', {});
      return {
        ...link,
        messageForUser: `Abra este link, envie as imagens na ordem do post e me avise com "enviei": ${link.uploadUrl}`,
        next: 'Aguarde o usuário dizer que enviou e chame get_uploaded_media com este uploadUrl. Não use nenhuma outra imagem.',
      };
    },
  }),

  defineTool({
    name: 'get_uploaded_media',
    title: 'Mídias enviadas pelo link',
    category: 'media',
    description: 'Lista, na ordem de envio, as mídias que o usuário mandou pelo link de create_media_upload_link. Use exatamente estas URLs (e somente elas) em mediaUrls. Se vier vazio, o usuário ainda não enviou: peça para enviar, não use imagens antigas.',
    scopes: ['read'],
    annotations: READ,
    inputSchema: { uploadUrl: z.string().url().max(2048).describe('O uploadUrl devolvido por create_media_upload_link.') },
    handler: async ({ uploadUrl }, { api }) => {
      const result = await api.get('/posts/upload-link/media', { uploadUrl });
      return {
        ...result,
        count: result.urls.length,
        next: result.urls.length
          ? 'Mostre ao usuário a quantidade e a ordem e use exatamente estas URLs em mediaUrls.'
          : 'Nada enviado ainda. Peça ao usuário para abrir o link e enviar; não use outras imagens.',
      };
    },
  }),

  defineTool({
    name: 'import_media_from_url',
    title: 'Importar mídia por URL',
    category: 'media',
    description: `Baixa imagens ou vídeos de URLs públicas e diretas (ex.: imagem gerada por IA, arquivo em um CDN) para o armazenamento público do UX Code Social e devolve as URLs a usar em mediaUrls. Aceita ${SUPPORTED_MEDIA_DESCRIPTION}, até 300 MB cada. Links de páginas (Google Drive, Dropbox com visualizador) não funcionam: use o link direto do arquivo. A ordem das URLs retornadas segue a ordem enviada.`,
    scopes: ['write'],
    annotations: { ...WRITE, openWorldHint: true },
    inputSchema: { urls: z.array(z.string().url().max(2048)).min(1).max(10).describe('URLs http(s) diretas das mídias, na ordem desejada no post.') },
    handler: async ({ urls }, { api }) => {
      const result = await api.post('/posts/import-url', { urls }, { timeoutMs: 15 * 60_000 });
      return {
        urls: result.urls,
        items: (result.items || []).map((item: any) => ({ sourceUrl: item.sourceUrl, url: item.url, kind: item.kind, mimeType: item.mimeType, bytes: item.bytes })),
        errors: result.errors || [],
        note: result.errors?.length ? 'Algumas URLs falharam; não use as que estão em errors.' : undefined,
      };
    },
  }),

  defineTool({
    name: 'import_chat_files',
    title: 'Enviar imagens da conversa',
    category: 'media',
    description: `Envia para o UX Code Social as imagens ou vídeos que estão NESTA conversa: imagens geradas por você (ChatGPT/DALL·E/gpt-image) ou anexadas pelo usuário. Use esta ferramenta sempre que a mídia veio da conversa; nunca tente converter a imagem para base64. Passe os arquivos na ordem do post e use as URLs devolvidas em mediaUrls de create_post. Formatos: ${SUPPORTED_MEDIA_DESCRIPTION}.`,
    scopes: ['write'],
    annotations: { ...WRITE, openWorldHint: true },
    // ChatGPT Apps SDK: fields listed here receive { download_url, file_id } for files in the conversation.
    meta: { 'openai/fileParams': ['files'] },
    // Exact OpenAIFile shape from the Apps SDK reference: download_url and file_id required, mime_type and
    // file_name declared but optional, no other required field. ChatGPT's tool scan rejects any other shape.
    inputSchema: {
      files: z.array(z.object({
        download_url: z.string().describe('URL temporária de download do arquivo da conversa.'),
        file_id: z.string().describe('ID do arquivo na conversa.'),
        mime_type: z.string().optional().describe('Tipo do arquivo, quando informado.'),
        file_name: z.string().optional().describe('Nome do arquivo, quando informado.'),
      })).min(1).max(10).describe('Imagens/vídeos da conversa, na ordem desejada no post.'),
    },
    handler: async ({ files }, { api }) => {
      const invalid = files.findIndex((file) => !/^https?:\/\//i.test(file.download_url.trim()));
      if (invalid >= 0) throw new ValidationError(`O arquivo ${invalid + 1} veio sem um download_url válido. Anexe a imagem da conversa de novo e repita import_chat_files.`);
      const result = await api.post('/posts/import-url', { urls: files.map((file) => file.download_url) }, { timeoutMs: 15 * 60_000 });
      return {
        urls: result.urls,
        items: (result.items || []).map((item: any) => ({ url: item.url, kind: item.kind, mimeType: item.mimeType, bytes: item.bytes, fileId: files.find((file) => file.download_url === item.sourceUrl)?.file_id ?? null })),
        errors: (result.errors || []).map((error: any) => ({ fileId: files.find((file) => file.download_url === error.sourceUrl)?.file_id ?? null, message: error.message })),
        next: 'Use exatamente estas URLs em mediaUrls, na mesma ordem.',
      };
    },
  }),

  defineTool({
    name: 'upload_media_base64',
    title: 'Enviar mídia em base64',
    category: 'media',
    description: `Envia arquivos pequenos codificados em base64 (até 15 MB cada, 18 MB no total) e devolve as URLs públicas para mediaUrls. Último recurso: imagens do chat do ChatGPT vão por import_chat_files, e arquivos em disco pelo curl de create_media_upload_link. Use só para arquivos pequenos quando não houver como rodar curl; se o arquivo está num ambiente com shell, prefira create_media_upload_link. Se já está na web, passe a URL direto em mediaUrls de create_post (é importada automaticamente). Formatos: ${SUPPORTED_MEDIA_DESCRIPTION}.`,
    scopes: ['write'],
    annotations: WRITE,
    inputSchema: {
      files: z.array(z.object({
        data: z.string().min(8).describe('Conteúdo em base64 (pode vir como data URL "data:image/jpeg;base64,...").'),
        filename: z.string().max(200).optional().describe('Nome original, apenas informativo.'),
      })).min(1).max(10).describe('Arquivos na ordem desejada no post.'),
    },
    handler: async ({ files }, { api }) => {
      const decoded = files.map((file, index) => decodeBase64Media(file.data, index));
      const total = decoded.reduce((sum, file) => sum + file.data.length, 0);
      if (total > MAX_BASE64_TOTAL_BYTES) throw new ValidationError('Os arquivos somam mais de 18 MB. Envie em partes ou use import_media_from_url.');
      const result = await api.upload(decoded);
      return { urls: result.urls, items: decoded.map((file, index) => ({ url: result.urls[index], mimeType: file.mimeType, bytes: file.data.length, originalName: files[index].filename ?? null })) };
    },
  }),

  defineTool({
    name: 'search_instagram_audio',
    title: 'Buscar música do Instagram',
    category: 'media',
    description: 'Busca faixas da biblioteca de áudio do Instagram para usar em um REEL (campo instagramAudio de create_post/update_post).',
    scopes: ['read'],
    annotations: READ_LIVE,
    inputSchema: {
      accountId: accountIdSchema,
      type: z.enum(['music', 'original_sound']).default('music').describe('music = músicas licenciadas; original_sound = áudios originais.'),
      query: z.string().max(100).optional().describe('Termo de busca (artista, música). Vazio retorna sugestões.'),
    },
    handler: async ({ accountId, type, query }, { api }) => api.get('/posts/instagram-audio', { accountId, type, q: query }),
  }),
  defineTool({
    name: 'locations_search',
    title: 'Buscar localização do Instagram',
    category: 'media',
    scopes: ['read'],
    description: 'Busca locais (Páginas do Facebook com endereço) para usar em advancedSettings.locationId de create_post/update_post. Aceita também um ID ou link de Página. Se a Meta não liberar a busca (unavailable=true), peça ao usuário o link da Página do local.',
    inputSchema: {
      accountId: accountIdSchema,
      query: z.string().min(2).max(100).describe('Nome do local (ex.: "Parque Ibirapuera") ou ID/link da Página do Facebook.'),
    },
    annotations: READ_LIVE,
    handler: async ({ accountId, query }, { api }) => api.get('/posts/locations', { accountId, q: query }),
  }),
];
