import { graphGet } from '../../utils/instagram-api';
import { ValidationError } from '../../utils/errors';

// Validate legacy records too: older OAuth code guessed Page mappings by name.
// A failed lookup must not permit a write to a potentially unrelated Page.
//
// igUserId null means a Facebook-only company (a Page without a linked
// Instagram): the Page token must read back that same Page. An empty string
// is not the same: it is a broken Instagram row and still fails closed.
export async function verifyFacebookPageLink(pageId: string, igUserId: string | null, token: string) {
  if (igUserId === null) {
    if (!pageId) {
      throw new ValidationError('Não há uma Página do Facebook confirmada para esta empresa. Reconecte a Página pelo Facebook.');
    }
    const page = await graphGet(`/${pageId}`, token, { fields: 'id,name' });
    if (String(page.id || '') !== pageId) {
      throw new Error('A Meta não confirmou o acesso a esta Página do Facebook. Reconecte a Página antes de publicar.');
    }
    return { id: pageId, name: typeof page.name === 'string' ? page.name : null };
  }
  if (!pageId || !igUserId) {
    // 400, not 500: accounts connected through Instagram Login never have a Page.
    // Never call /<empty>/... on the Graph API.
    throw new ValidationError('Não há uma Página do Facebook confirmada para este Instagram. Reconecte a conta pelo Facebook e selecione a Página vinculada.');
  }
  const page = await graphGet(`/${pageId}`, token, { fields: 'id,name,instagram_business_account' });
  const linkedInstagramId = String(page.instagram_business_account?.id || '');
  if (String(page.id || '') === pageId && !linkedInstagramId) {
    // Pages paired with an Instagram of the same Business Portfolio: Meta
    // leaves the Page field empty. Accept only when this Page token can read
    // that exact Instagram; a Page linked to another Instagram still fails.
    const instagram = await graphGet(`/${igUserId}`, token, { fields: 'id' }).catch(() => null);
    if (String(instagram?.id || '') === igUserId) {
      return { id: pageId, name: typeof page.name === 'string' ? page.name : null };
    }
  }
  if (String(page.id || '') !== pageId || linkedInstagramId !== igUserId) {
    throw new Error('A Página do Facebook não está vinculada a este Instagram na Meta. Reconecte a conta antes de publicar no Facebook.');
  }
  return { id: pageId, name: typeof page.name === 'string' ? page.name : null };
}
