import { env } from '../config/env';
import { InstagramApiError } from './errors';
import { isTransientGraphError, jitter, recordGraphUsage } from './graph-health';
import { isInstagramLoginTokenString } from './instagram-login-token';

/**
 * Tokens issued by Business Login for Instagram (Instagram API with Instagram
 * Login) are only accepted by graph.instagram.com. They are recognized by the
 * account's stored provider (registered in getDecryptedToken) with the "IG"
 * prefix as a fallback. Page and user tokens from Facebook Login keep using
 * graph.facebook.com.
 */
export const isInstagramLoginToken = (token?: string | null) => isInstagramLoginTokenString(token);

export const graphHostForToken = (token?: string | null) =>
  isInstagramLoginToken(token) ? 'https://graph.instagram.com' : 'https://graph.facebook.com';

export const graphBaseUrl = (token?: string | null) => `${graphHostForToken(token)}/${env.META_GRAPH_API_VERSION}`;

/**
 * Meta returns absolute pagination URLs that already contain the API version
 * (for example /v25.0/me/accounts). graphGet prefixes the configured version,
 * so passing that path through unchanged would produce /v25.0/v25.0/....
 * Normalize both absolute and relative cursors before requesting the next page
 * and remove any token embedded in a cursor URL.
 */
export const normalizeGraphPagePath = (next: string): string => {
  const parsed = new URL(next, graphBaseUrl());
  // Either host can return cursors with its own version (graph.instagram.com
  // may answer with a different one), so strip any /vNN.N prefix.
  const versionPrefix = /^\/v\d+(?:\.\d+)?(?=\/|$)/;
  const pathname = parsed.pathname.replace(versionPrefix, '') || '/';
  parsed.searchParams.delete('access_token');
  const query = parsed.searchParams.toString();
  return `${pathname}${query ? `?${query}` : ''}`;
};

const encodeValue = (value: unknown) => {
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  return JSON.stringify(value);
};

const safeMetaDiagnostic = (value: unknown) => {
  if (typeof value !== 'string') return undefined;
  return value
    .replace(/\b(access_token|appsecret_proof|client_secret)\s*[:=]\s*[^\s&,}]+/gi, (_match, key: string) => `${key}=[REDACTED]`)
    .replace(/\b(?:EA[A-Za-z0-9_-]{20,}|IG[A-Z0-9_-]{20,}|[A-Za-z0-9_-]{48,})\b/g, '[REDACTED]')
    .replace(/\b\d{9,}\b/g, '[ID]')
    .slice(0, 300);
};

// Reads are retried on temporary failures; writes never are (a retried publish could duplicate).
const GET_RETRY_DELAYS = [1000, 3000];

const requestGraph = async (
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  token: string,
  params: Record<string, unknown> = {},
) => {
  for (let attempt = 0; ; attempt++) {
    try {
      return await requestGraphOnce(method, path, token, params);
    } catch (error) {
      if (method !== 'GET' || attempt >= GET_RETRY_DELAYS.length || !isTransientGraphError(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, GET_RETRY_DELAYS[attempt] + jitter(500)));
    }
  }
};

const requestGraphOnce = async (
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  token: string,
  params: Record<string, unknown> = {},
) => {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const url = new URL(`${graphBaseUrl(token)}${normalizedPath}`);
  const body = new URLSearchParams();

  for (const [key, value] of Object.entries({ ...params, access_token: token })) {
    if (value !== undefined && value !== null) body.set(key, encodeValue(value));
  }

  if (method === 'GET' || method === 'DELETE') {
    for (const [key, value] of body.entries()) url.searchParams.set(key, value);
  }

  try {
    const response = await fetch(url, {
      method,
      headers: method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : undefined,
      body: method === 'POST' ? body : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    if (response.headers) recordGraphUsage(token, response.headers);
    const data = await response.json().catch(() => ({}));

    if (!response.ok || data?.error) {
      const metaError = data?.error || {};
      const details = {
        metaCode: typeof metaError.code === 'number' ? metaError.code : undefined,
        metaSubcode: typeof metaError.error_subcode === 'number' ? metaError.error_subcode : undefined,
        metaType: typeof metaError.type === 'string' ? metaError.type : undefined,
        fbtraceId: typeof metaError.fbtrace_id === 'string' ? metaError.fbtrace_id : undefined,
        // Sanitized (no tokens or long ids): without Meta's own reason, failures can't be diagnosed.
        metaMessage: safeMetaDiagnostic(metaError.message),
      };
      console.warn('Meta Graph API rejected a request:', {
        endpoint: normalizedPath.replace(/^\/\d+(?=\/|$)/, '/:id'),
        status: response.status,
        ...details,
        // This endpoint's generic code 3 is otherwise ambiguous. Keep the
        // provider's short reason in private server logs, with tokens and
        // long account identifiers stripped, so we can diagnose access gates.
        ...(details.metaMessage ? { metaMessage: details.metaMessage } : {}),
      });
      throw new InstagramApiError(
        'Meta Graph API request was rejected.',
        response.ok ? 502 : response.status,
        details,
      );
    }

    return data;
  } catch (error) {
    if (error instanceof InstagramApiError) throw error;
    throw new InstagramApiError(error instanceof Error ? error.message : 'Unknown Graph API error');
  }
};

export const graphGet = (path: string, token: string, params: Record<string, unknown> = {}) =>
  requestGraph('GET', path, token, params);

export const graphPost = (path: string, token: string, data: Record<string, unknown> = {}) =>
  requestGraph('POST', path, token, data);

export const graphDelete = (path: string, token: string) =>
  requestGraph('DELETE', path, token);

export type GraphCollection<T> = {
  items: T[];
  complete: boolean;
  pagesFetched: number;
};

export const graphGetAllWithStatus = async <T = any>(
  path: string,
  token: string,
  params: Record<string, unknown> = {},
  maxPages = 20,
): Promise<GraphCollection<T>> => {
  const items: T[] = [];
  let nextPath: string | null = path;
  let page = 0;
  let pageParams = params;
  let validPages = true;

  while (nextPath && page < maxPages) {
    const response = await graphGet(nextPath, token, pageParams);
    if (Array.isArray(response.data)) items.push(...response.data as T[]);
    else validPages = false;
    nextPath = response.paging?.next ? normalizeGraphPagePath(String(response.paging.next)) : null;
    pageParams = {};
    page += 1;
  }

  return { items, complete: validPages && !nextPath, pagesFetched: page };
};

export const graphGetAll = async <T = any>(
  path: string,
  token: string,
  params: Record<string, unknown> = {},
  maxPages = 20,
): Promise<T[]> => (await graphGetAllWithStatus<T>(path, token, params, maxPages)).items;
