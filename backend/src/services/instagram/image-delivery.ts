import path from 'node:path';
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';

// Keep the original for previews and other networks. Only read our own files.
export async function instagramImage(url: string, story: boolean) {
  if (!/\.(png|webp)$/i.test(url)) return url;
  const { publicMediaBase } = await import('../../utils/public-media.js');
  const prefix = publicMediaBase() + '/';
  if (!url.startsWith(prefix)) return url;
  const name = url.slice(prefix.length);
  if (!/^[a-zA-Z0-9_-]+\.(png|webp)$/i.test(name)) return url;
  const { env } = await import('../../config/env.js');
  const sharp = (await import('sharp')).default;
  const source = path.resolve(env.MEDIA_UPLOAD_DIR, name);
  const image = sharp(source, { limitInputPixels: 40000000, failOn: 'error' });
  const meta = await image.metadata();
  if (!meta.width || !meta.height || !['png', 'webp'].includes(meta.format) || (meta.pages || 1) > 1) {
    throw new Error('Envie uma imagem estática PNG, WebP ou JPG para o Instagram.');
  }
  const ratio = meta.autoOrient.width / meta.autoOrient.height;
  const fit = story ? 9 / 16 : Math.min(1.91, Math.max(0.8, ratio));
  const suffix = story ? '.story.jpg' : '.feed.jpg';
  const temp = path.join(env.MEDIA_UPLOAD_DIR, '.' + randomUUID() + '.tmp');
  try {
    await image.autoOrient().resize(1080, Math.ceil(1080 / fit), { fit: 'contain', background: '#fff' })
      .flatten({ background: '#fff' }).jpeg({ quality: 93, chromaSubsampling: '4:4:4' }).toFile(temp);
    await fs.rename(temp, source + suffix);
    return url + suffix;
  } finally {
    await fs.unlink(temp).catch(() => undefined);
  }
}
