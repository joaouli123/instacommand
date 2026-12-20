import { ValidationError } from '../../utils/errors';

// A company ("InstagramAccount" row) is either an Instagram professional
// account (igUserId set, with or without a Facebook Page) or a Facebook-only
// company: a Facebook Page without a linked Instagram (igUserId null, pageId
// and a real Page token set). Every Instagram-only path must check this first.
export type AccountKind = 'instagram' | 'facebook_page';

type KindSource = { igUserId?: string | null } | null | undefined;

export const hasInstagram = <T extends KindSource>(account: T): account is T & { igUserId: string } =>
  Boolean(account && typeof account.igUserId === 'string' && account.igUserId);

export const accountKind = (account: KindSource): AccountKind => (hasInstagram(account) ? 'instagram' : 'facebook_page');

export const FACEBOOK_ONLY_INSTAGRAM_MESSAGE = 'Esta empresa é só uma Página do Facebook, sem Instagram vinculado. Use o Facebook ou conecte um Instagram para esta empresa.';

/** Returns the Instagram user id or throws a clear 400 for a Facebook-only company. */
export const requireInstagramUserId = (account: KindSource, message = FACEBOOK_ONLY_INSTAGRAM_MESSAGE): string => {
  if (!hasInstagram(account)) throw new ValidationError(message);
  return account.igUserId;
};

/** True only for a stored Facebook-only company (igUserId explicitly null). */
export const isFacebookOnly = (account: KindSource) => Boolean(account) && account!.igUserId === null;
