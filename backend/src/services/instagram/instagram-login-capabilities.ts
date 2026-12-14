import { ValidationError } from '../../utils/errors';
import { isInstagramLoginTokenString } from '../../utils/instagram-login-token';

/**
 * Accounts connected with Business Login for Instagram (authProvider
 * "instagram") have no Facebook Page (pageId === "") and a token that only
 * graph.instagram.com accepts. Some Meta features exist only with Facebook
 * Login; this module names them and gives one clear Portuguese error for each.
 *
 * Kept free of imports from utils/instagram-api on purpose (tests stub the
 * Graph client); the token check lives in utils/instagram-login-token.
 */

export type InstagramLoginUnsupportedFeature =
  | 'facebook_page'
  | 'business_discovery'
  | 'hashtag_search'
  | 'location_search'
  | 'audio'
  | 'product_tags';

const RECONNECT_HINT = 'Para usar este recurso, conecte a conta pelo Facebook (Login do Facebook) com uma Página vinculada ao Instagram.';

export const INSTAGRAM_LOGIN_UNSUPPORTED_MESSAGES: Record<InstagramLoginUnsupportedFeature, string> = {
  facebook_page: `Esta conta foi conectada pelo Instagram e não tem uma Página do Facebook vinculada. ${RECONNECT_HINT}`,
  business_discovery: `A consulta de outros perfis (concorrentes) não está disponível para contas conectadas pelo Instagram. ${RECONNECT_HINT}`,
  hashtag_search: `A busca de hashtags não está disponível para contas conectadas pelo Instagram. ${RECONNECT_HINT}`,
  location_search: 'A busca de locais não está disponível para contas conectadas pelo Instagram (a Meta só a libera com o Login do Facebook).',
  audio: `Músicas e áudios do Instagram não estão disponíveis para contas conectadas pelo Instagram. ${RECONNECT_HINT}`,
  product_tags: `Marcação de produtos não está disponível para contas conectadas pelo Instagram. ${RECONNECT_HINT}`,
};

/**
 * Instagram Login tokens (graph.instagram.com): tokens of authProvider
 * "instagram" accounts registered by getDecryptedToken, or the "IG" prefix.
 */
export const isInstagramLoginTokenValue = (token?: string | null) => isInstagramLoginTokenString(token);

export const isInstagramLoginAccount = (account?: { authProvider?: string | null } | null) => account?.authProvider === 'instagram';

export const instagramLoginUnsupportedError = (feature: InstagramLoginUnsupportedFeature) =>
  new ValidationError(INSTAGRAM_LOGIN_UNSUPPORTED_MESSAGES[feature]);

/** Throws a 400 with a Portuguese message when the token cannot use the feature. */
export const assertTokenSupports = (token: string | null | undefined, feature: InstagramLoginUnsupportedFeature) => {
  if (isInstagramLoginTokenValue(token)) throw instagramLoginUnsupportedError(feature);
};

/** Throws a 400 with a Portuguese message when the account cannot use the feature. */
export const assertAccountSupports = (account: { authProvider?: string | null } | null | undefined, feature: InstagramLoginUnsupportedFeature) => {
  if (isInstagramLoginAccount(account)) throw instagramLoginUnsupportedError(feature);
};

/** Features this backend cannot offer to an Instagram-login account (for UIs and agents). */
export const instagramLoginUnavailableFeatures = (account?: { authProvider?: string | null; pageId?: string | null } | null) => {
  const features: InstagramLoginUnsupportedFeature[] = [];
  if (!account?.pageId) features.push('facebook_page');
  if (isInstagramLoginAccount(account)) features.push('business_discovery', 'hashtag_search', 'location_search', 'audio', 'product_tags');
  return features;
};
