const BASE_URL = '/api';

export async function fetchApi(path: string, options: RequestInit = {}) {
  // Retire the old bearer storage. Users with legacy sessions sign in once;
  // do not copy a JavaScript-readable token into the new cookie session.
  try {
    if (typeof window !== 'undefined') {
      localStorage.removeItem('instacommand_token');
      localStorage.removeItem('token');
      localStorage.removeItem('instacommand_user');
    }
  } catch { /* Cookie sessions must still work when browser storage is blocked. */ }
  
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const headers = new Headers(options.headers);
  if (!isFormData && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  headers.delete('Authorization');

  const requestOptions: RequestInit = {
    ...options,
    // API responses are user/workspace-specific and must not be replaced by
    // a browser 304 that fetch() exposes as a failed response.
    cache: options.cache ?? 'no-store',
    credentials: 'include',
    headers,
  };
  let response = await fetch(`${BASE_URL}${path}`, requestOptions);

  // Some reverse proxies can still return 304 even with no-store. Retry once
  // without validators so callers always receive the JSON representation.
  if (response.status === 304 && ['GET', 'HEAD'].includes((options.method || 'GET').toUpperCase())) {
    const retryHeaders = new Headers(headers);
    retryHeaders.delete('If-None-Match');
    retryHeaders.delete('If-Modified-Since');
    response = await fetch(`${BASE_URL}${path}`, { ...requestOptions, cache: 'no-store', headers: retryHeaders });
  }
  if (response.status === 304) throw new Error('O servidor retornou uma resposta de cache inválida. A operação não será repetida automaticamente. Confira o resultado antes de tentar novamente.');

  // OAuth returns may include a short-lived session handoff. If that nonce is
  // stale or bound to a different browser tab, it must not log the user out:
  // the existing cookie session may still be valid and the connection itself
  // may already have been saved by the provider callback. The caller handles
  // this endpoint's 401 and then refreshes the account list normally.
  const isOAuthSessionHandoff = path.split('?')[0].replace(/\/+$/, '') === '/auth/oauth-session';
  if (response.status === 401 && typeof window !== 'undefined' && !isOAuthSessionHandoff) {
    try {
      localStorage.removeItem('instacommand_token');
      localStorage.removeItem('token');
      localStorage.removeItem('instacommand_user');
    } catch { /* Redirect to login even when storage is unavailable. */ }

    if (window.location.pathname !== '/login') {
      const next = `${window.location.pathname}${window.location.search}`;
      window.location.assign(`/login?next=${encodeURIComponent(next)}`);
    }
  }

  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload?.error || payload?.message || `API Error: ${response.statusText}`);
  }

  if (response.status === 204 || (options.method || '').toUpperCase() === 'HEAD') return null;
  return response.json();
}

export const api = {
  getMe: () => fetchApi('/auth/me'),
  getAccounts: () => fetchApi('/accounts'),
  syncAccount: (id: string) => fetchApi(`/accounts/${id}/sync`, { method: 'POST' }),
  getPendingAccounts: () => fetchApi('/accounts/pending'),
  // Facebook Pages the last Meta authorization returned without a linked Instagram (last hour only).
  getMetaSkippedPages: () => fetchApi('/accounts/meta-skipped-pages') as Promise<{ pages: Array<{ id: string; name: string; reason: string }>; authorizedAt: string | null }>,
  selectAccounts: (accountIds: string[]) => fetchApi('/accounts/select', { method: 'POST', body: JSON.stringify({ accountIds }) }),
  getThreadsAccounts: () => fetchApi('/accounts/threads'),
  getThreadsOAuthStatus: () => fetchApi('/settings/threads'),
  disconnectThreadsAccount: (id: string) => fetchApi(`/accounts/threads/${id}`, { method: 'DELETE' }),
  getXAccounts: () => fetchApi('/accounts/x'),
  disconnectXAccount: (id: string) => fetchApi(`/accounts/x/${id}`, { method: 'DELETE' }),
  getYouTubeAccounts: () => fetchApi('/accounts/youtube'),
  getTikTokAccounts: () => fetchApi('/accounts/tiktok'),
  disconnectTikTokAccount: (id: string) => fetchApi(`/accounts/tiktok/${id}`, { method: 'DELETE' }),
  disconnectYouTubeAccount: (id: string) => fetchApi(`/accounts/youtube/${id}`, { method: 'DELETE' }),
  linkNetworkAccount: (network: 'threads' | 'x' | 'youtube' | 'tiktok', id: string, workspaceAccountId: string | null) => fetchApi(`/accounts/${network}/${encodeURIComponent(id)}/workspace`, { method: 'PATCH', body: JSON.stringify({ workspaceAccountId }) }),
  uploadMedia: (files: File[]) => {
    const formData = new FormData();
    files.forEach((file) => formData.append('files', file));
    return fetchApi('/posts/upload', { method: 'POST', body: formData });
  },
  createPost: (data: Record<string, unknown>) => fetchApi('/posts', { method: 'POST', body: JSON.stringify(data) }),
  searchInstagramAudio: (accountId: string, type: 'music' | 'original_sound', query = '') => fetchApi(`/posts/instagram-audio?accountId=${encodeURIComponent(accountId)}&type=${type}&q=${encodeURIComponent(query)}`),
  searchInstagramLocations: (accountId: string, query: string) => fetchApi(`/posts/locations?accountId=${encodeURIComponent(accountId)}&q=${encodeURIComponent(query)}`),
  publishPost: (id: string) => fetchApi(`/posts/${id}/publish`, { method: 'POST' }),
  getPosts: (params = '') => fetchApi(`/posts${params ? `?${params}` : ''}`),
  getPost: (id: string) => fetchApi(`/posts/${encodeURIComponent(id)}`),
  saveDailyDrafts: (data: Record<string, unknown>) => fetchApi('/ai/daily-drafts', { method: 'POST', body: JSON.stringify(data) }),
  updatePost: (id: string, data: Record<string, unknown>) => fetchApi(`/posts/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deletePost: (id: string, options: { deleteYouTubeVideo?: boolean } = {}) => fetchApi(`/posts/${id}${options.deleteYouTubeVideo ? '?youtube=delete' : ''}`, { method: 'DELETE' }),
  getDashboard: (accountId: string, days = 30) => fetchApi(`/analytics/${accountId}/dashboard?days=${days}`),
  getGrowth: (accountId: string, days: number) => fetchApi(`/analytics/${accountId}/growth?days=${days}`),
  getEngagement: (accountId: string, days: number) => fetchApi(`/analytics/${accountId}/engagement?days=${days}`),
  getAnalyticsPosts: (accountId: string, page = 1, limit = 20, days = 30) => fetchApi(`/analytics/${accountId}/posts?page=${page}&limit=${limit}&days=${days}`),
  getBestTimes: (accountId: string) => fetchApi(`/analytics/${accountId}/best-times`),
  getContentTypes: (accountId: string) => fetchApi(`/analytics/${accountId}/content-types`),
  getRecommendations: (accountId: string) => fetchApi(`/analytics/${accountId}/recommendations`),
  getCompetitors: (accountId: string) => fetchApi(`/competitors/${accountId}`),
  addCompetitor: (accountId: string, igUsername: string) => fetchApi(`/competitors/${accountId}`, { method: 'POST', body: JSON.stringify({ igUsername }) }),
  deleteCompetitor: (id: string) => fetchApi(`/competitors/${id}`, { method: 'DELETE' }),
  refreshCompetitor: (id: string) => fetchApi(`/competitors/${id}/refresh`, { method: 'POST' }),
  searchHashtag: (accountId: string, query: string) => fetchApi(`/trends/${accountId}/hashtags?q=${encodeURIComponent(query)}`),
  getCompetitorsOverview: (accountId: string) => fetchApi(`/competitors/${accountId}/overview`),
  getTrendFeed: (accountId: string, params: { sort?: string; format?: string; days?: number | null; refresh?: boolean; hashtags?: string[] } = {}) => fetchApi(`/trends/${accountId}/feed?${new URLSearchParams({ sort: params.sort || 'engagement', format: params.format || 'ALL', ...(params.days ? { days: String(params.days) } : {}), ...(params.refresh ? { refresh: '1' } : {}), ...(params.hashtags?.length ? { hashtags: params.hashtags.join(',') } : {}) }).toString()}`),
  getSavedHashtags: (accountId: string) => fetchApi(`/trends/${accountId}/saved`),
  trackHashtag: (accountId: string, data: Record<string, unknown>) => fetchApi(`/trends/${accountId}/hashtags/track`, { method: 'POST', body: JSON.stringify(data) }),
  untrackHashtag: (accountId: string, id: string) => fetchApi(`/trends/${accountId}/hashtags/${id}`, { method: 'DELETE' }),
  generateAi: (data: Record<string, unknown>) => fetchApi('/ai/generate', { method: 'POST', body: JSON.stringify(data) }),
  getNotifications: () => fetchApi('/notifications'),
  getAiSettings: () => fetchApi('/settings/ai'),
  saveAiSettings: (data: Record<string, unknown>) => fetchApi('/settings/ai', { method: 'PUT', body: JSON.stringify(data) }),
  markNotificationRead: (id: string) => fetchApi(`/notifications/${id}/read`, { method: 'POST' }),
  markAllNotificationsRead: () => fetchApi('/notifications/read-all', { method: 'POST' }),
  getComments: (accountId: string, network: 'instagram' | 'youtube' | 'facebook' | 'threads' = 'instagram') => fetchApi(`/community/comments?accountId=${encodeURIComponent(accountId)}&network=${network}`),
  replyComment: (data: { accountId: string; mediaId: string; commentId: string; message: string; network?: 'instagram' | 'youtube' | 'facebook' | 'threads' }) => fetchApi(`/community/comments/${encodeURIComponent(data.commentId)}/reply`, { method: 'POST', body: JSON.stringify(data) }),
  unhideComment: (data: { accountId: string; mediaId: string; commentId: string; network: 'facebook' | 'threads' }) => fetchApi(`/community/comments/${encodeURIComponent(data.commentId)}/unhide`, { method: 'POST', body: JSON.stringify({ accountId: data.accountId, mediaId: data.mediaId, network: data.network }) }),
  deleteComment: (data: { accountId: string; mediaId: string; commentId: string; network?: 'instagram' | 'youtube' | 'facebook' | 'threads' }) => fetchApi(`/community/comments/${encodeURIComponent(data.commentId)}?accountId=${encodeURIComponent(data.accountId)}&mediaId=${encodeURIComponent(data.mediaId)}&network=${data.network || 'instagram'}`, { method: 'DELETE' }),
  getAutomationWorkspace: (accountId: string, platform = 'INSTAGRAM') => fetchApi(`/automations?accountId=${encodeURIComponent(accountId)}&platform=${platform}`),
  createAutomation: (data: Record<string, unknown>) => fetchApi('/automations', { method: 'POST', body: JSON.stringify(data) }),
  updateAutomation: (id: string, data: Record<string, unknown>) => fetchApi(`/automations/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteAutomation: (accountId: string, id: string, platform = 'INSTAGRAM') => fetchApi(`/automations/${encodeURIComponent(id)}?accountId=${encodeURIComponent(accountId)}&platform=${platform}`, { method: 'DELETE' }),
  createAutomationTemplate: (data: Record<string, unknown>) => fetchApi('/automations/templates', { method: 'POST', body: JSON.stringify(data) }),
  deleteAutomationTemplate: (accountId: string, id: string, platform = 'INSTAGRAM') => fetchApi(`/automations/templates/${encodeURIComponent(id)}?accountId=${encodeURIComponent(accountId)}&platform=${platform}`, { method: 'DELETE' }),
  saveInstagramAgent: (data: Record<string, unknown>) => fetchApi('/automations/agent', { method: 'PUT', body: JSON.stringify(data) }),
  subscribeInstagramAutomation: (accountId: string, platform = 'INSTAGRAM') => fetchApi('/automations/subscribe', { method: 'POST', body: JSON.stringify({ accountId, platform }) }),
  sendReviewedAutomationReply: (accountId: string, executionId: string, message: string, platform = 'INSTAGRAM') => fetchApi(`/automations/executions/${encodeURIComponent(executionId)}/send`, { method: 'POST', body: JSON.stringify({ accountId, message, platform }) }),
  getAutomationConversation: (accountId: string, id: string, platform: string, signal?: AbortSignal) => fetchApi(`/automations/conversations/${encodeURIComponent(id)}?accountId=${encodeURIComponent(accountId)}&platform=${platform}`, { signal }),
  setAutomationConversationState: (accountId: string, id: string, platform: string, state: string, consentConfirmed = false) => fetchApi(`/automations/conversations/${encodeURIComponent(id)}/state`, { method: 'PUT', body: JSON.stringify({ accountId, platform, state, consentConfirmed }) }),
  forgetAutomationConversation: (accountId: string, id: string, platform: string) => fetchApi(`/automations/conversations/${encodeURIComponent(id)}/forget`, { method: 'POST', body: JSON.stringify({ accountId, platform }) }),
  getIntegrationsCatalog: () => fetchApi('/integrations/catalog'),
  getApiTokens: () => fetchApi('/integrations/tokens'),
  createApiToken: (data: { name: string; scopes: string[]; expiresInDays: number | null }) => fetchApi('/integrations/tokens', { method: 'POST', body: JSON.stringify(data) }),
  revokeApiToken: (id: string) => fetchApi(`/integrations/tokens/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  describeOAuthRequest: (request: string) => fetchApi('/oauth/requests/describe', { method: 'POST', body: JSON.stringify({ request }) }),
  decideOAuthConsent: (request: string, decision: 'approve' | 'deny', scopes?: string[]) => fetchApi('/oauth/consent', { method: 'POST', body: JSON.stringify({ request, decision, scopes }) }),
  syncXAutomation: (accountId: string) => fetchApi('/automations/x/sync', { method: 'POST', body: JSON.stringify({ accountId, platform: 'X' }) }),
  syncThreadsAutomation: (accountId: string) => fetchApi('/automations/threads/sync', { method: 'POST', body: JSON.stringify({ accountId, platform: 'THREADS' }) }),
  syncYouTubeAutomation: (accountId: string) => fetchApi('/automations/youtube/sync', { method: 'POST', body: JSON.stringify({ accountId, platform: 'YOUTUBE' }) }),
  getShareLinks: () => fetchApi('/share-links'),
  createShareLink: (data: { name: string; includeDrafts: boolean; expiresInDays: number | null; accountIds?: string[]; platforms?: string[] }) => fetchApi('/share-links', { method: 'POST', body: JSON.stringify(data) }),
  revokeShareLink: (id: string) => fetchApi(`/share-links/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  getPostClientComments: (postId: string) => fetchApi(`/share-links/posts/${encodeURIComponent(postId)}/comments`),
  resolveClientComment: (id: string, resolved = true) => fetchApi(`/share-links/comments/${encodeURIComponent(id)}/resolve`, { method: 'POST', body: JSON.stringify({ resolved }) }),
  replyClientComment: (id: string, body: string) => fetchApi(`/share-links/comments/${encodeURIComponent(id)}/reply`, { method: 'POST', body: JSON.stringify({ body }) }),
};
