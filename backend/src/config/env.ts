import { z } from 'zod';
import dotenv from 'dotenv';

dotenv.config();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  BACKEND_PORT: z.string().default('3001'),
  TRUST_PROXY_HOPS: z.string().regex(/^[0-3]$/).default('1'),
  // Server-only shared secret: authenticates client IPs forwarded by our browser facade.
  BROWSER_PROXY_SECRET: z.string().min(32).optional(),
  DATABASE_URL: z.string(),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  JWT_SECRET: z.string().min(32).default('change-this-development-secret-32-chars'),
  META_APP_ID: z.string().optional(),
  META_APP_SECRET: z.string().optional(),
  META_GRAPH_API_VERSION: z.string().default('v25.0'),
  THREADS_APP_ID: z.string().optional(),
  THREADS_APP_SECRET: z.string().optional(),
  THREADS_REDIRECT_URI: z.string().optional(),
  // Business Login for Instagram (Instagram API with Instagram Login). Uses the
  // Instagram app ID/secret shown under the app's Instagram product, not the Facebook app's.
  INSTAGRAM_APP_ID: z.string().optional(),
  INSTAGRAM_APP_SECRET: z.string().optional(),
  INSTAGRAM_REDIRECT_URI: z.string().optional(),
  INSTAGRAM_OAUTH_SCOPES: z.string().optional(),
  X_CLIENT_ID: z.string().optional(),
  X_CLIENT_SECRET: z.string().optional(),
  X_REDIRECT_URI: z.string().optional(),
  // Google Cloud OAuth client (Web application) with the YouTube Data API v3 enabled.
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  YOUTUBE_REDIRECT_URI: z.string().optional(),
  // TikTok for Developers app with Login Kit and the Content Posting API.
  TIKTOK_CLIENT_KEY: z.string().optional(),
  TIKTOK_CLIENT_SECRET: z.string().optional(),
  TIKTOK_REDIRECT_URI: z.string().optional(),
  // Legacy names remain supported so existing Coolify variables keep working.
  FB_APP_ID: z.string().optional(),
  FB_APP_SECRET: z.string().optional(),
  FB_REDIRECT_URI: z.string().optional(),
  // Facebook Login for Business configuration that contains the app's assets and permissions.
  FB_LOGIN_CONFIG_ID: z.string().optional(),
  // Use Meta's canonical web OAuth host. Mobile redirects to this host too,
  // but the canonical endpoint is the one supported by Login for Business.
  FB_OAUTH_HOST: z.string().default('www.facebook.com'),
  // Optional comma-separated permissions enabled in the Meta Login for Business configuration.
  // Keep the default limited to permissions that are currently enabled in the personal app.
  FB_OAUTH_SCOPES: z.string().optional(),
  // AI providers are server-side only. Never expose these values through NEXT_PUBLIC_* variables.
  AI_API_KEY: z.string().optional(),
  AI_BASE_URL: z.string().url().default('https://api.openai.com/v1'),
  AI_MODEL: z.string().default('gpt-4o-mini'),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().default('gemini-2.5-flash'),
  BACKEND_URL: z.string().default('http://localhost:3001'),
  FRONTEND_URL: z.string().default('http://localhost:3000'),
  CORS_ORIGINS: z.string().default('http://localhost:3000'),
  COOKIE_SECURE: z.enum(['true', 'false']).default('false'),
  WEBHOOK_VERIFY_TOKEN: z.string().optional(),
  MEDIA_UPLOAD_DIR: z.string().default('./uploads'),
  MEDIA_PUBLIC_URL: z.string().optional(),
  // 64 hex characters = 32 bytes for aes-256
  ENCRYPTION_KEY: z.string().min(32).default('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),
  // Temporary, read-only compatibility during a coordinated key rotation.
  ENCRYPTION_KEY_PREVIOUS: z.string().optional().refine(value => !value || value.length >= 32),
});

export function validateEnvironment(source: NodeJS.ProcessEnv) {
  const parsed = envSchema.parse(source);
  if (parsed.NODE_ENV === 'production') {
    const placeholders = /^(?:change[-_ ]|0123456789abcdef|test[-_ ])/i;
    for (const name of ['JWT_SECRET', 'ENCRYPTION_KEY'] as const) {
      if (!source[name] || placeholders.test(parsed[name])) throw new Error(`${name} precisa de um segredo próprio e seguro em produção.`);
    }
    if (parsed.CORS_ORIGINS.split(',').some((origin) => origin.trim() === '*')) throw new Error('CORS_ORIGINS não pode liberar todas as origens em produção.');
    if (!parsed.FRONTEND_URL.startsWith('https://') || !parsed.BACKEND_URL.startsWith('https://') || parsed.COOKIE_SECURE !== 'true') {
      throw new Error('Produção exige URLs HTTPS e COOKIE_SECURE=true.');
    }
  }
  return parsed;
}
const parsed = validateEnvironment(process.env);

export const env = {
  ...parsed,
  FB_APP_ID: parsed.META_APP_ID || parsed.FB_APP_ID || '',
  FB_APP_SECRET: parsed.META_APP_SECRET || parsed.FB_APP_SECRET || '',
  FB_REDIRECT_URI: parsed.FB_REDIRECT_URI || `${parsed.BACKEND_URL.replace(/\/$/, '')}/api/auth/facebook/callback`,
  // Dedicated InstaCommand configuration with only the Page/Instagram access this app uses.
  // Override it in Coolify when deploying against a different Meta app/configuration.
  FB_LOGIN_CONFIG_ID: parsed.FB_LOGIN_CONFIG_ID || '2156831831569762',
  FB_OAUTH_HOST: parsed.FB_OAUTH_HOST || 'www.facebook.com',
  FB_OAUTH_SCOPES:
    parsed.FB_OAUTH_SCOPES ||
    // This is only used when Login for Business is disabled. When
    // FB_LOGIN_CONFIG_ID is set, permissions come from that Meta configuration.
    'business_management,instagram_basic,instagram_content_publish,pages_show_list,pages_read_engagement',
  THREADS_REDIRECT_URI: parsed.THREADS_REDIRECT_URI || `${parsed.BACKEND_URL.replace(/\/$/, '')}/api/auth/threads/callback`,
  INSTAGRAM_REDIRECT_URI: parsed.INSTAGRAM_REDIRECT_URI || `${parsed.BACKEND_URL.replace(/\/$/, '')}/api/auth/instagram/callback`,
  INSTAGRAM_OAUTH_SCOPES:
    parsed.INSTAGRAM_OAUTH_SCOPES ||
    'instagram_business_basic,instagram_business_content_publish,instagram_business_manage_comments,instagram_business_manage_messages,instagram_business_manage_insights',
  X_REDIRECT_URI: parsed.X_REDIRECT_URI || `${parsed.BACKEND_URL.replace(/\/$/, '')}/api/auth/x/callback`,
  YOUTUBE_REDIRECT_URI: parsed.YOUTUBE_REDIRECT_URI || `${parsed.BACKEND_URL.replace(/\/$/, '')}/api/auth/youtube/callback`,
  TIKTOK_REDIRECT_URI: parsed.TIKTOK_REDIRECT_URI || `${parsed.BACKEND_URL.replace(/\/$/, '')}/api/auth/tiktok/callback`,
  MEDIA_PUBLIC_URL: parsed.MEDIA_PUBLIC_URL || `${parsed.BACKEND_URL.replace(/\/$/, '')}/uploads`,
  CORS_ORIGINS: parsed.CORS_ORIGINS.split(',').map((origin) => origin.trim()).filter(Boolean),
};
