import { createHash } from 'crypto';

/**
 * Business Login for Instagram tokens are only accepted by graph.instagram.com.
 * Meta does not document their format; today they start with "IG" (IGAA...).
 * The stored account provider (authProvider "instagram") is the source of
 * truth: getDecryptedToken and the OAuth callback register every token that
 * belongs to such an account, and the "IG" prefix is only a fallback.
 *
 * Only SHA-256 fingerprints are kept, never the tokens themselves.
 */
const MAX_TOKENS = 5000;
const knownInstagramLoginTokens = new Set<string>();

const fingerprint = (token: string) => createHash('sha256').update(token).digest('base64url');

export const markInstagramLoginToken = (token?: string | null) => {
  if (typeof token !== 'string' || !token) return;
  if (knownInstagramLoginTokens.size >= MAX_TOKENS) knownInstagramLoginTokens.clear();
  knownInstagramLoginTokens.add(fingerprint(token));
};

export const isInstagramLoginTokenString = (token?: string | null) =>
  typeof token === 'string' && token.length > 0
  && (token.startsWith('IG') || knownInstagramLoginTokens.has(fingerprint(token)));
