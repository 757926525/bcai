import {
  s3DeleteObject,
  s3GetObject,
  s3ListObjects,
  s3PutObject,
  sha256Hex,
  type S3Config,
} from './_crypto-s3';
import {
  type ExternalDbConfig,
  type ExternalDbProvider,
  dbProviderLabel,
  deleteExternalDbAsset,
  deleteExternalDbAssetByBucketKey,
  fetchExternalDbConversations,
  listExternalDbAssets,
  syncExternalDbConversations,
  testAndInitExternalDb,
  upsertExternalDbAsset,
} from './_db-adapters';
import {
  AI_HORDE_MODEL_MAP,
  base64ToUint8Array,
  buildMultiImageFusionInstruction,
  classifyUpstreamImageError,
  isLlmRefusalText,
  normalizeImageDimensions,
  sanitizeNegativePromptForSafety,
  sanitizeReferenceImages,
  validateImageModelCapability,
} from './_image-helpers';
import { type CFEnv } from './_types';

function jsonRes(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...extraHeaders },
  });
}

function buildCookie(name: string, value: string, maxAgeSec = 1209600): string {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${maxAgeSec}`;
}

function clearCookie(name: string): string {
  return `${name}=; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=0`;
}

function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.get('cookie') || '';
  const out: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > -1) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

function getAppUrl(req: Request, env: CFEnv): string {
  if (env.APP_URL && env.APP_URL !== 'MY_APP_URL') {
    return env.APP_URL.replace(/\/+$/, '');
  }
  const u = new URL(req.url);
  return `${u.protocol}//${u.host}`;
}

function assertSafeExternalUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http:// 或 https:// 协议地址');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.endsWith('.local') ||
    host.startsWith('169.254.') ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  ) {
    throw new Error('安全策略拦截：禁止访问本地回环或内网地址');
  }
  return parsed;
}

function getS3ConfigFromEnv(env: CFEnv): S3Config | null {
  if (env.S3_ENDPOINT && env.S3_BUCKET && env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY) {
    return {
      endpoint: env.S3_ENDPOINT,
      region: env.S3_REGION || 'auto',
      bucket: env.S3_BUCKET,
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      addressingStyle:
        env.S3_ADDRESSING_STYLE === 'virtual'
          ? 'virtual'
          : env.S3_ADDRESSING_STYLE === 'path'
          ? 'path'
          : undefined,
    };
  }
  return null;
}

function getEdgeExternalDbConfig(env: CFEnv): ExternalDbConfig | null {
  if (env.CF_ACCOUNT_ID && env.CF_D1_DATABASE_ID && env.CF_API_TOKEN) {
    return {
      provider: 'd1-http',
      accountId: env.CF_ACCOUNT_ID,
      databaseId: env.CF_D1_DATABASE_ID,
      apiToken: env.CF_API_TOKEN,
    };
  }
  if (env.TURSO_URL && env.TURSO_AUTH_TOKEN) {
    return {
      provider: 'turso',
      tursoUrl: env.TURSO_URL,
      tursoAuthToken: env.TURSO_AUTH_TOKEN,
    };
  }
  if (env.SUPABASE_URL && env.SUPABASE_KEY) {
    return {
      provider: 'supabase',
      supabaseUrl: env.SUPABASE_URL,
      supabaseKey: env.SUPABASE_KEY,
    };
  }
  if (env.NEON_CONNECTION_STRING) {
    return {
      provider: 'neon',
      neonConnectionString: env.NEON_CONNECTION_STRING,
    };
  }
  if (
    env.PLANETSCALE_DATABASE_URL ||
    (env.PLANETSCALE_HOST && env.PLANETSCALE_USERNAME && env.PLANETSCALE_PASSWORD)
  ) {
    return {
      provider: 'planetscale',
      planetscaleUrl: env.PLANETSCALE_DATABASE_URL,
      planetscaleHost: env.PLANETSCALE_HOST,
      planetscaleUsername: env.PLANETSCALE_USERNAME,
      planetscalePassword: env.PLANETSCALE_PASSWORD,
    };
  }
  if (
    env.TIDB_DATABASE_URL ||
    (env.TIDB_HOST && env.TIDB_USERNAME && env.TIDB_PASSWORD)
  ) {
    return {
      provider: 'tidb',
      tidbUrl: env.TIDB_DATABASE_URL,
      tidbHost: env.TIDB_HOST,
      tidbUsername: env.TIDB_USERNAME,
      tidbPassword: env.TIDB_PASSWORD,
      tidbDatabase: env.TIDB_DATABASE || 'test',
    };
  }
  if (env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN) {
    return {
      provider: 'upstash',
      upstashUrl: env.UPSTASH_REDIS_REST_URL,
      upstashToken: env.UPSTASH_REDIS_REST_TOKEN,
    };
  }
  return null;
}

function buildEdgeSafeDbSummary(cfg: ExternalDbConfig) {
  let endpointOrHost = '';
  try {
    if (cfg.neonConnectionString) {
      endpointOrHost = new URL(cfg.neonConnectionString.replace(/^postgres(ql)?:\/\//i, 'https://')).hostname;
    } else if (cfg.planetscaleUrl) {
      endpointOrHost = new URL(cfg.planetscaleUrl).hostname;
    } else if (cfg.tidbUrl) {
      endpointOrHost = new URL(cfg.tidbUrl.replace(/^mysql:\/\//i, 'https://')).hostname;
    }
  } catch {
    // ignore
  }
  return {
    provider: cfg.provider,
    endpointOrHost:
      cfg.tursoUrl ||
      cfg.supabaseUrl ||
      cfg.planetscaleHost ||
      cfg.tidbHost ||
      cfg.upstashUrl ||
      endpointOrHost ||
      undefined,
    database: cfg.tidbDatabase || undefined,
    accountId: cfg.accountId || undefined,
    databaseId: cfg.databaseId || undefined,
  };
}

async function ensureD1Schema(env: CFEnv): Promise<void> {
  if (!env.DB) return;
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS media_assets (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      prompt TEXT,
      model_id TEXT,
      content_data TEXT NOT NULL,
      repo_path TEXT,
      storage_location TEXT NOT NULL DEFAULT 'd1',
      bucket_key TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`
  ).run();
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      mode TEXT NOT NULL,
      model_id TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      repo_full_name TEXT,
      repo_branch TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      messages_json TEXT,
      storage_location TEXT NOT NULL DEFAULT 'd1',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`
  ).run();
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS admin_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`
  ).run();
}

const EDGE_SETTINGS_OBJECT_KEY = '_system/admin-settings.json';

async function readEdgeSettingsMap(env: CFEnv): Promise<Record<string, string>> {
  if (env.BUCKET) {
    try {
      const obj = await env.BUCKET.get(EDGE_SETTINGS_OBJECT_KEY);
      if (obj) return JSON.parse(await obj.text()) as Record<string, string>;
    } catch {
      // ignore
    }
  }
  const s3 = getS3ConfigFromEnv(env);
  if (s3) {
    try {
      const got = await s3GetObject(s3, EDGE_SETTINGS_OBJECT_KEY);
      if (got) return JSON.parse(new TextDecoder().decode(got.bytes)) as Record<string, string>;
    } catch {
      // ignore
    }
  }
  return {};
}

async function writeEdgeSettingsMap(env: CFEnv, key: string, value: string | null): Promise<boolean> {
  if (env.BUCKET) {
    const map = await readEdgeSettingsMap(env);
    if (value === null) delete map[key];
    else map[key] = value;
    await env.BUCKET.put(EDGE_SETTINGS_OBJECT_KEY, JSON.stringify(map), {
      httpMetadata: { contentType: 'application/json; charset=utf-8' },
    });
    return true;
  }
  const s3 = getS3ConfigFromEnv(env);
  if (s3) {
    const map = await readEdgeSettingsMap(env);
    if (value === null) delete map[key];
    else map[key] = value;
    await s3PutObject(s3, EDGE_SETTINGS_OBJECT_KEY, new TextEncoder().encode(JSON.stringify(map)), 'application/json');
    return true;
  }
  return false;
}

async function getD1Setting(env: CFEnv, key: string): Promise<string> {
  if (env.DB) {
    try {
      await ensureD1Schema(env);
      const row = await env.DB.prepare('SELECT value FROM admin_settings WHERE key = ?')
        .bind(key)
        .first<{ value: string }>();
      if (row?.value) return row.value;
    } catch {
      // fall through
    }
  }
  const map = await readEdgeSettingsMap(env);
  return map[key] || '';
}

async function setD1Setting(env: CFEnv, key: string, value: string): Promise<boolean> {
  if (env.DB) {
    await ensureD1Schema(env);
    await env.DB.prepare('INSERT OR REPLACE INTO admin_settings (key, value, updated_at) VALUES (?, ?, ?)')
      .bind(key, value, new Date().toISOString())
      .run();
    return true;
  }
  return writeEdgeSettingsMap(env, key, value);
}

async function deleteD1Setting(env: CFEnv, key: string): Promise<void> {
  if (env.DB) {
    await ensureD1Schema(env);
    await env.DB.prepare('DELETE FROM admin_settings WHERE key = ?').bind(key).run();
    return;
  }
  await writeEdgeSettingsMap(env, key, null);
}

async function getEdgeAdminPasswordHash(env: CFEnv): Promise<string> {
  return getD1Setting(env, 'admin_pw_hash');
}

async function getEdgeGuestMode(env: CFEnv): Promise<boolean> {
  const v = await getD1Setting(env, 'guest_mode');
  if (v === '1' || v === 'true') return true;
  if (v === '0' || v === 'false') return false;
  return (env.GUEST_MODE || '').toLowerCase() === 'true';
}

async function resolveEdgeExternalDbConfig(env: CFEnv): Promise<ExternalDbConfig | null> {
  const fromEnv = getEdgeExternalDbConfig(env);
  if (fromEnv) return fromEnv;
  const raw = await getD1Setting(env, 'ext_db_config');
  if (!raw) return null;
  try {
    return JSON.parse(raw) as ExternalDbConfig;
  } catch {
    return null;
  }
}

async function resolveEdgeS3Config(env: CFEnv): Promise<S3Config | null> {
  const fromEnv = getS3ConfigFromEnv(env);
  if (fromEnv) return fromEnv;
  const raw = await getD1Setting(env, 'ext_bucket_config');
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as S3Config;
    if (parsed?.endpoint && parsed?.bucket && parsed?.accessKeyId && parsed?.secretAccessKey) {
      return parsed;
    }
  } catch {
    // ignore
  }
  return null;
}

function getEdgeSecretSeed(env: CFEnv): string {
  return env.ACCESS_PASSWORD || env.CF_API_TOKEN || env.GEMINI_API_KEY || 'bcai-edge-secret';
}

async function isEdgeAdmin(request: Request, env: CFEnv): Promise<boolean> {
  const cookies = parseCookies(request);
  const cookieToken = cookies['bcai_admin'] || '';
  const headerToken = request.headers.get('x-admin-token') || '';
  const token = cookieToken || headerToken;
  const expectedToken = await sha256Hex(`bcai-admin:${getEdgeSecretSeed(env)}`);
  if (token && token === expectedToken) return true;

  const rawPw = request.headers.get('x-access-password') || '';
  if (rawPw) {
    let decoded = rawPw;
    try {
      decoded = decodeURIComponent(rawPw);
    } catch {
      decoded = rawPw;
    }
    if (env.ACCESS_PASSWORD && decoded === env.ACCESS_PASSWORD) return true;
    const savedHash = await getEdgeAdminPasswordHash(env);
    if (savedHash && (await sha256Hex(decoded)) === savedHash) return true;
  }
  return false;
}

async function signEdgeState(payload: Record<string, unknown>, secret: string): Promise<string> {
  const json = JSON.stringify(payload);
  const b64 = btoa(unescape(encodeURIComponent(json))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const sig = await sha256Hex(`${secret}:${b64}`);
  return `${b64}.${sig}`;
}

async function verifyEdgeState(state: string, secret: string): Promise<Record<string, any> | null> {
  const dot = state.indexOf('.');
  if (dot <= 0) return null;
  const b64 = state.slice(0, dot);
  const sig = state.slice(dot + 1);
  const expected = await sha256Hex(`${secret}:${b64}`);
  if (sig !== expected) return null;
  try {
    const padded = b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4);
    const json = decodeURIComponent(escape(atob(padded)));
    return JSON.parse(json) as Record<string, any>;
  } catch {
    return null;
  }
}

async function getEdgeGitOAuthConfig(env: CFEnv): Promise<{
  siteId?: string;
  github?: { clientId?: string; clientSecret?: string };
  gitlab?: { clientId?: string; clientSecret?: string; hostUrl?: string };
  gitee?: { clientId?: string; clientSecret?: string };
}> {
  const raw = await getD1Setting(env, 'git_oauth_config');
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

async function resolveEdgeGitOAuthCredentials(
  env: CFEnv,
  provider: 'github' | 'gitlab' | 'gitee',
  hostUrlOverride?: string
): Promise<{ clientId: string; clientSecret: string; hostUrl: string }> {
  const saved = await getEdgeGitOAuthConfig(env);
  if (provider === 'github') {
    return {
      clientId: (env.GITHUB_CLIENT_ID || saved.github?.clientId || '').trim(),
      clientSecret: (env.GITHUB_CLIENT_SECRET || saved.github?.clientSecret || '').trim(),
      hostUrl: 'https://github.com',
    };
  }
  if (provider === 'gitlab') {
    return {
      clientId: (env.GITLAB_CLIENT_ID || saved.gitlab?.clientId || '').trim(),
      clientSecret: (env.GITLAB_CLIENT_SECRET || saved.gitlab?.clientSecret || '').trim(),
      hostUrl: (hostUrlOverride || saved.gitlab?.hostUrl || 'https://gitlab.com').trim().replace(/\/+$/, ''),
    };
  }
  return {
    clientId: (env.GITEE_CLIENT_ID || saved.gitee?.clientId || '').trim(),
    clientSecret: (env.GITEE_CLIENT_SECRET || saved.gitee?.clientSecret || '').trim(),
    hostUrl: 'https://gitee.com',
  };
}

function getEdgeGitToken(req: Request, env: CFEnv, provider: string): string {
  const headerToken = req.headers.get('x-git-token') || req.headers.get('x-github-token') || '';
  if (headerToken) return headerToken.trim();
  const cookies = parseCookies(req);
  if (provider === 'github' && cookies['aimx_gh_token']) return cookies['aimx_gh_token'].trim();
  if (provider === 'gitlab') return (env.GITLAB_TOKEN || '').trim();
  if (provider === 'gitee') return (env.GITEE_TOKEN || '').trim();
  return (env.GITHUB_TOKEN || '').trim();
}

function formatEdgeMessages(messages: Array<{ role: string; content: string; attachments?: any[] }>) {
  return messages.map((m) => {
    let text = m.content || '';
    const files = (m.attachments || []).filter((a) => a.kind === 'file' && a.textContent);
    if (files.length > 0) {
      text += files
        .map((f) => `\n\n[附带文件: ${f.name}]\n\`\`\`\n${String(f.textContent || '').slice(0, 24000)}\n\`\`\``)
        .join('');
    }
    const images = (m.attachments || []).filter((a) => a.kind === 'image' && a.dataUrl);
    if (images.length > 0 && m.role === 'user') {
      return {
        role: m.role,
        content: [
          { type: 'text', text: text || '请结合附带的图片进行详细分析。' },
          ...images.map((img) => ({ type: 'image_url', image_url: { url: img.dataUrl } })),
        ],
      };
    }
    return { role: m.role, content: text };
  });
}

export async function handleEdgeRequest(request: Request, env: CFEnv): Promise<Response> {
  const url = new URL(request.url);
  const pathname = url.pathname;
  const method = request.method.toUpperCase();

  if (pathname === '/api/health') {
    return jsonRes({ ok: true, brand: 'BCAI', runtime: 'edge', timestamp: new Date().toISOString() });
  }

  // Public config discovery
  if (pathname === '/api/config/public' && method === 'GET') {
    const isAdmin = await isEdgeAdmin(request, env);
    const savedHash = await getEdgeAdminPasswordHash(env);
    const guestMode = await getEdgeGuestMode(env);
    const extDb = await resolveEdgeExternalDbConfig(env);
    const s3Cfg = await resolveEdgeS3Config(env);
    const ghOAuth = await resolveEdgeGitOAuthCredentials(env, 'github');
    const glOAuth = await resolveEdgeGitOAuthCredentials(env, 'gitlab');
    const geOAuth = await resolveEdgeGitOAuthCredentials(env, 'gitee');
    const openaiModels = (env.OPENAI_MODELS || 'gpt-4o-mini')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    return jsonRes({
      isAdmin,
      hasAdminPassword: Boolean(env.ACCESS_PASSWORD || savedHash),
      usingEnvPassword: Boolean(env.ACCESS_PASSWORD),
      guestMode,
      defaultTargetRepoUrl: env.TARGET_REPO_URL || 'https://github.com/757926525/bcai',
      appUrl: getAppUrl(request, env),
      envProviders: {
        workersAi: Boolean(env.AI || (env.CF_ACCOUNT_ID && env.CF_API_TOKEN)),
        gemini: Boolean(env.GEMINI_API_KEY && env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'),
        deepseek: Boolean(env.DEEPSEEK_API_KEY),
        groq: Boolean(env.GROQ_API_KEY),
        openrouter: Boolean(env.OPENROUTER_API_KEY),
        openai: Boolean(env.OPENAI_API_KEY),
        openaiBaseUrl: env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
        openaiModels,
      },
      d1Bound: Boolean(env.DB || extDb),
      dbProvider: env.DB ? 'cf-d1-native' : extDb?.provider || 'unconfigured',
      bucketBound: Boolean(env.BUCKET || s3Cfg),
      githubOAuthConfigured: Boolean(ghOAuth.clientId && ghOAuth.clientSecret),
      gitOAuthProviders: {
        github: Boolean(ghOAuth.clientId && ghOAuth.clientSecret),
        gitlab: Boolean(glOAuth.clientId && glOAuth.clientSecret),
        gitee: Boolean(geOAuth.clientId && geOAuth.clientSecret),
      },
    });
  }

  // Admin Login / Logout / Password / Login Gate
  if (pathname === '/api/auth/admin-login' && method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as { password?: string };
    const pw = body.password || '';
    const savedHash = await getEdgeAdminPasswordHash(env);
    const hasAny = Boolean(env.ACCESS_PASSWORD || savedHash);

    if (hasAny) {
      const okEnv = Boolean(env.ACCESS_PASSWORD && pw === env.ACCESS_PASSWORD);
      const okCustom = Boolean(savedHash && (await sha256Hex(pw)) === savedHash);
      if (!okEnv && !okCustom) {
        return jsonRes({ error: '管理员密码错误' }, 401);
      }
    } else if (pw.trim()) {
      const h = await sha256Hex(pw.trim());
      await setD1Setting(env, 'admin_pw_hash', h);
    }

    const latestHash = await getEdgeAdminPasswordHash(env);
    const token = await sha256Hex(`bcai-admin:${getEdgeSecretSeed(env)}`);
    return new Response(
      JSON.stringify({ ok: true, isAdmin: true, adminToken: token, hasAdminPassword: Boolean(env.ACCESS_PASSWORD || latestHash) }),
      {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'Set-Cookie': buildCookie('bcai_admin', token),
        },
      }
    );
  }

  if (pathname === '/api/auth/admin-logout' && method === 'POST') {
    return new Response(JSON.stringify({ ok: true, isAdmin: false }), {
      status: 200,
      headers: {
        'content-type': 'application/json',
        'Set-Cookie': clearCookie('bcai_admin'),
      },
    });
  }

  if (pathname === '/api/auth/guest-mode' && method === 'POST') {
    if (!(await isEdgeAdmin(request, env))) return jsonRes({ error: '仅限管理员操作' }, 401);
    const body = (await request.json().catch(() => ({}))) as { enabled?: boolean };
    const enabled = Boolean(body.enabled);
    const okSaved = await setD1Setting(env, 'guest_mode', enabled ? '1' : '0');
    if (!okSaved) {
      return jsonRes(
        { error: 'Edge 模式下持久化游客模式开关需要绑定 D1 (DB) 或 R2 (BUCKET)/S3 存储桶，或设置环境变量 GUEST_MODE=true。' },
        400
      );
    }
    return jsonRes({
      ok: true,
      guestMode: enabled,
      message: enabled
        ? '已开启游客模式：访客可查看主界面与操作界面（仅管理员可操作）'
        : '已关闭游客模式：仅管理员登录后可进入并使用全部功能',
    });
  }

  if (pathname === '/api/auth/admin-password' && method === 'POST') {
    if (!(await isEdgeAdmin(request, env))) return jsonRes({ error: '仅限管理员操作' }, 401);
    const body = (await request.json().catch(() => ({}))) as { newPassword?: string; clearCustomPassword?: boolean };
    if (body.clearCustomPassword) {
      await deleteD1Setting(env, 'admin_pw_hash');
      return jsonRes({ ok: true, message: '已清除自定义密码', hasAdminPassword: Boolean(env.ACCESS_PASSWORD) });
    }
    const trimmed = (body.newPassword || '').trim();
    if (trimmed.length < 4) return jsonRes({ error: '密码至少 4 位字符' }, 400);
    const h = await sha256Hex(trimmed);
    const saved = await setD1Setting(env, 'admin_pw_hash', h);
    if (!saved) {
      return jsonRes({ error: 'Edge 模式下修改动态密码需绑定 D1 (DB) 或 R2/S3，或直接在环境变量修改 ACCESS_PASSWORD' }, 400);
    }
    return jsonRes({ ok: true, message: '管理员密码已保存', hasAdminPassword: true });
  }

  // OAuth callback (reachable directly from provider popup)
  if ((pathname === '/auth/callback' || pathname === '/auth/callback/') && method === 'GET') {
    const code = url.searchParams.get('code');
    const stateParam = url.searchParams.get('state') || '';
    const stateData = stateParam
      ? await verifyEdgeState(stateParam, getEdgeSecretSeed(env))
      : { provider: 'github', hostUrl: 'https://github.com' };

    if (!code || !stateData) {
      return new Response('Missing code or invalid OAuth state', { status: 400 });
    }
    const provider = (stateData.provider || 'github') as 'github' | 'gitlab' | 'gitee';
    const creds = await resolveEdgeGitOAuthCredentials(env, provider, stateData.hostUrl);
    if (!creds.clientId || !creds.clientSecret) {
      return new Response(`Missing ${provider.toUpperCase()} OAuth credentials`, { status: 400 });
    }

    const redirectUri = `${getAppUrl(request, env)}/auth/callback`;
    let accessToken = '';
    let user: any = null;

    if (provider === 'github') {
      const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({
          client_id: creds.clientId,
          client_secret: creds.clientSecret,
          code,
          redirect_uri: redirectUri,
        }),
      });
      const tokenJson = (await tokenRes.json()) as { access_token?: string; error?: string };
      if (!tokenJson.access_token) return new Response(`GitHub OAuth error: ${tokenJson.error || 'unknown'}`, { status: 400 });
      accessToken = tokenJson.access_token;
      const userRes = await fetch('https://api.github.com/user', {
        headers: { authorization: `Bearer ${accessToken}`, 'user-agent': 'bcai-workbench' },
      });
      user = await userRes.json();
    } else if (provider === 'gitlab') {
      const tokenRes = await fetch(`${creds.hostUrl}/oauth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({
          client_id: creds.clientId,
          client_secret: creds.clientSecret,
          code,
          grant_type: 'authorization_code',
          redirect_uri: redirectUri,
        }).toString(),
      });
      const tokenJson = (await tokenRes.json()) as { access_token?: string; error?: string };
      if (!tokenJson.access_token) return new Response(`GitLab OAuth error: ${tokenJson.error || 'unknown'}`, { status: 400 });
      accessToken = tokenJson.access_token;
      const userRes = await fetch(`${creds.hostUrl}/api/v4/user`, {
        headers: { authorization: `Bearer ${accessToken}` },
      });
      const glUser = (await userRes.json()) as any;
      user = { login: glUser.username, name: glUser.name, avatar_url: glUser.avatar_url, provider: 'gitlab' };
    } else {
      const tokenRes = await fetch('https://gitee.com/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          client_id: creds.clientId,
          client_secret: creds.clientSecret,
          redirect_uri: redirectUri,
        }).toString(),
      });
      const tokenJson = (await tokenRes.json()) as { access_token?: string; error?: string };
      if (!tokenJson.access_token) return new Response(`Gitee OAuth error: ${tokenJson.error || 'unknown'}`, { status: 400 });
      accessToken = tokenJson.access_token;
      const userRes = await fetch(`https://gitee.com/api/v5/user?access_token=${encodeURIComponent(accessToken)}`);
      const geUser = (await userRes.json()) as any;
      user = { login: geUser.login, name: geUser.name, avatar_url: geUser.avatar_url, provider: 'gitee' };
    }

    const html = `<!doctype html><html><body><script>
      if (window.opener) {
        window.opener.postMessage({
          type: 'OAUTH_AUTH_SUCCESS',
          provider: ${JSON.stringify(provider)},
          hostUrl: ${JSON.stringify(creds.hostUrl)},
          user: ${JSON.stringify(user)},
          token: ${JSON.stringify(accessToken)}
        }, '*');
        window.close();
      } else { window.location.href = '/'; }
    </script><p>${provider.toUpperCase()} 授权成功，正在返回 BCAI 工作台...</p></body></html>`;

    const headers: Record<string, string> = { 'content-type': 'text/html; charset=utf-8' };
    if (provider === 'github') {
      headers['Set-Cookie'] = buildCookie('aimx_gh_token', accessToken);
    }
    return new Response(html, { headers });
  }

  // Enforce Admin-Only execution across all AI, probe & deploy routes (even in read-only guest view mode)
  if (
    (pathname === '/api/chat' ||
      pathname === '/api/image' ||
      pathname === '/api/image/probe' ||
      pathname === '/api/providers/probe' ||
      pathname.startsWith('/api/deploy/')) &&
    !(await isEdgeAdmin(request, env))
  ) {
    const guestOn = await getEdgeGuestMode(env);
    return jsonRes(
      {
        error: guestOn
          ? '当前处于游客只读模式（仅可浏览界面），仅管理员登录后方可执行对话、编程、绘图或导出操作。'
          : '站点已开启仅管理员使用模式，请先登录管理员账号。',
      },
      401
    );
  }

  // Provider live probe
  if (pathname === '/api/providers/probe' && method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as {
      providerType: string;
      source?: 'env' | 'custom';
      baseUrl?: string;
      apiKey?: string;
      accountId?: string;
      modelId?: string;
    };
    const start = Date.now();
    try {
      if (body.providerType === 'workers-ai') {
        if (env.AI && body.source !== 'custom') {
          return jsonRes({ status: 'connected', latencyMs: Date.now() - start, message: 'Cloudflare Pages env.AI 原生绑定已就绪' });
        }
        const acc = body.accountId || env.CF_ACCOUNT_ID || '';
        const tok = body.apiKey || env.CF_API_TOKEN || '';
        if (!acc || !tok) return jsonRes({ status: 'unconfigured', message: '未检测到 env.AI 或 CF_ACCOUNT_ID/CF_API_TOKEN' });
        const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(acc)}/ai/models/search?per_page=1`, {
          headers: { authorization: `Bearer ${tok}` },
        });
        if (!r.ok) return jsonRes({ status: 'error', latencyMs: Date.now() - start, message: `HTTP ${r.status}` });
        return jsonRes({ status: 'connected', latencyMs: Date.now() - start, message: 'Workers AI 连通正常' });
      }

      if (body.providerType === 'gemini') {
        const key = (body.source === 'custom' && body.apiKey) || env.GEMINI_API_KEY || '';
        if (!key || key === 'MY_GEMINI_API_KEY') return jsonRes({ status: 'unconfigured', message: '未配置 GEMINI_API_KEY' });
        const probeModel = body.modelId === 'gemini-2.5-flash' ? 'gemini-3.1-flash-lite' : (body.modelId || 'gemini-3.1-flash-lite');
        const r = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(probeModel)}?key=${encodeURIComponent(key)}`
        );
        if (!r.ok) return jsonRes({ status: 'error', latencyMs: Date.now() - start, message: `Gemini HTTP ${r.status}` });
        return jsonRes({ status: 'connected', latencyMs: Date.now() - start, message: `已连通 (${probeModel})` });
      }

      let targetBase = body.baseUrl || '';
      let token = body.apiKey || '';
      if (body.source !== 'custom') {
        if (body.providerType === 'deepseek') {
          targetBase = targetBase || env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1';
          token = env.DEEPSEEK_API_KEY || '';
        } else if (body.providerType === 'groq') {
          targetBase = targetBase || env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1';
          token = env.GROQ_API_KEY || '';
        } else if (body.providerType === 'openrouter') {
          targetBase = targetBase || 'https://openrouter.ai/api/v1';
          token = env.OPENROUTER_API_KEY || '';
        } else {
          targetBase = targetBase || env.OPENAI_BASE_URL || 'https://api.openai.com/v1';
          token = env.OPENAI_API_KEY || '';
        }
      }

      if (!token) return jsonRes({ status: 'unconfigured', message: '未配置 API Key' });
      const cleanBase = targetBase.replace(/\/+$/, '');
      const modelsUrl = cleanBase.endsWith('/models') ? cleanBase : `${cleanBase}/models`;
      const r = await fetch(modelsUrl, { headers: { authorization: `Bearer ${token}` } });
      if (!r.ok) return jsonRes({ status: 'error', latencyMs: Date.now() - start, message: `HTTP ${r.status}` });
      return jsonRes({ status: 'connected', latencyMs: Date.now() - start, message: '接口连通正常' });
    } catch (err: any) {
      return jsonRes({ status: 'error', latencyMs: Date.now() - start, message: err?.message || '探测失败' });
    }
  }

  // Multimodal Chat SSE
  if (pathname === '/api/chat' && method === 'POST') {
    const body = (await request.json()) as {
      model: string;
      messages: Array<{ role: string; content: string; attachments?: any[] }>;
      temperature?: number;
      providerType?: string;
      source?: 'env' | 'custom';
      baseUrl?: string;
      apiKey?: string;
      accountId?: string;
      mode?: 'chat' | 'code' | 'repo';
    };
    const { model, messages, temperature = 0.7, providerType = 'workers-ai', source = 'env', baseUrl, apiKey, accountId } = body;

    if (providerType === 'workers-ai' || model.startsWith('@cf/')) {
      const formatted = formatEdgeMessages(messages);
      if (env.AI && source !== 'custom') {
        try {
          const stream = (await env.AI.run(model, { messages: formatted, temperature, max_tokens: 8192, stream: true })) as ReadableStream;
          return new Response(stream, {
            headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' },
          });
        } catch {
          const stream = (await env.AI.run(model, { messages: formatted, temperature, stream: true })) as ReadableStream;
          return new Response(stream, {
            headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' },
          });
        }
      }
      const acc = accountId || env.CF_ACCOUNT_ID || '';
      const tok = apiKey || env.CF_API_TOKEN || '';
      if (!acc || !tok) {
        return jsonRes({ error: '未绑定 Cloudflare Workers AI (env.AI) 或 CF_ACCOUNT_ID/CF_API_TOKEN。' }, 400);
      }
      const callCfRest = (maxTokens?: number) =>
        fetch(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(acc)}/ai/run/${model}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            messages: formatted,
            temperature,
            stream: true,
            ...(maxTokens ? { max_tokens: maxTokens } : {}),
          }),
        });
      let upstream = await callCfRest(8192);
      if (upstream.status === 400) {
        upstream = await callCfRest(4096);
        if (upstream.status === 400) upstream = await callCfRest(undefined);
      }
      if (!upstream.ok || !upstream.body) {
        const errTxt = await upstream.text().catch(() => '');
        return jsonRes({ error: errTxt.slice(0, 320) || `Workers AI HTTP ${upstream.status}` }, upstream.status);
      }
      return new Response(upstream.body, {
        status: upstream.status,
        headers: { 'content-type': upstream.headers.get('content-type') || 'text/event-stream; charset=utf-8' },
      });
    }

    if (providerType === 'gemini') {
      const key = (source === 'custom' && apiKey) || env.GEMINI_API_KEY || '';
      if (!key) return jsonRes({ error: '未配置 GEMINI_API_KEY' }, 400);
      let effectiveModel = model === 'gemini-2.5-flash' ? 'gemini-4-hydrogen' : model;
      const sys = messages.find((m) => m.role === 'system')?.content;
      const contents: Array<{ role: string; parts: any[] }> = [];
      for (const m of messages) {
        if (m.role === 'system') continue;
        const role = m.role === 'assistant' ? 'model' : 'user';
        const parts: any[] = [];
        let text = m.content || '';
        const files = (m.attachments || []).filter((a) => a.kind === 'file' && a.textContent);
        if (files.length > 0) {
          text += files.map((f) => `\n\n[附带文件: ${f.name}]\n\`\`\`\n${String(f.textContent || '').slice(0, 24000)}\n\`\`\``).join('');
        }
        if (text) parts.push({ text });
        const imgs = (m.attachments || []).filter((a) => a.kind === 'image' && a.dataUrl);
        for (const img of imgs) {
          const match = String(img.dataUrl || '').match(/^data:([^;]+);base64,(.+)$/);
          if (match) parts.push({ inlineData: { mimeType: match[1], data: match[2] } });
        }
        if (parts.length === 0) continue;
        if (contents.length === 0 && role === 'model') {
          contents.push({ role: 'user', parts: [{ text: '请继续。' }] });
        }
        const prev = contents[contents.length - 1];
        if (prev && prev.role === role) prev.parts.push(...parts);
        else contents.push({ role, parts });
      }
      if (contents.length === 0) contents.push({ role: 'user', parts: [{ text: '你好' }] });

      const callGeminiEdge = async (targetModel: string) => {
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(targetModel)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(key)}`;
        const isG4 = targetModel.startsWith('gemini-4');
        const generationConfig: Record<string, unknown> = {
          maxOutputTokens: isG4 ? 65536 : 32768,
        };
        if (targetModel === 'gemini-4-hydrogen') {
          generationConfig.thinkingConfig = { thinkingLevel: 'MEDIUM' };
        }
        return fetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            contents,
            ...(sys ? { systemInstruction: { parts: [{ text: sys }] } } : {}),
            generationConfig,
          }),
        });
      };

      const initialModel = effectiveModel;
      let fallbackFromModel: string | undefined;
      let upstream = await callGeminiEdge(effectiveModel);
      if ((!upstream.ok || !upstream.body) && effectiveModel === 'gemini-4-hydrogen' && (upstream.status === 503 || upstream.status === 429)) {
        fallbackFromModel = initialModel;
        effectiveModel = 'gemini-3.1-flash-lite';
        upstream = await callGeminiEdge(effectiveModel);
      }
      if (!upstream.ok || !upstream.body) {
        return jsonRes({ error: (await upstream.text().catch(() => '')) || 'Gemini 请求失败' }, upstream.status);
      }
      const transform = new TransformStream();
      const writer = transform.writable.getWriter();
      const encoder = new TextEncoder();
      const reader = upstream.body.getReader();
      const decoder = new TextDecoder();
      (async () => {
        let buf = '';
        let finishReason: string | undefined;
        let sentWriting = false;
        const emitLine = async (ln: string) => {
          if (!ln.startsWith('data:')) return;
          const raw = ln.slice(5).trim();
          if (!raw) return;
          try {
            const parsed = JSON.parse(raw);
            const candidate = parsed?.candidates?.[0];
            if (candidate?.finishReason) finishReason = String(candidate.finishReason);
            const parts = candidate?.content?.parts;
            const text = Array.isArray(parts)
              ? parts
                  .filter((p: any) => !p?.thought)
                  .map((p: any) => (typeof p?.text === 'string' ? p.text : ''))
                  .join('')
              : '';
            if (text) {
              if (!sentWriting) {
                sentWriting = true;
                await writer.write(encoder.encode(`data: ${JSON.stringify({ meta: { phase: 'writing', model: effectiveModel } })}\n\n`));
              }
              await writer.write(encoder.encode(`data: ${JSON.stringify({ response: text })}\n\n`));
            }
          } catch {
            // ignore
          }
        };
        try {
          if (fallbackFromModel) {
            await writer.write(
              encoder.encode(
                `data: ${JSON.stringify({
                  meta: {
                    phase: 'fallback',
                    fromModel: fallbackFromModel,
                    model: effectiveModel,
                    limitNotice: `${fallbackFromModel} 当前高负载或受限，已自动切换至 ${effectiveModel}`,
                  },
                })}\n\n`
              )
            );
          } else {
            await writer.write(encoder.encode(`data: ${JSON.stringify({ meta: { phase: 'connecting', model: effectiveModel } })}\n\n`));
          }
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            const lines = buf.split('\n');
            buf = lines.pop() || '';
            for (const ln of lines) {
              await emitLine(ln);
            }
          }
          if (buf.trim()) {
            await emitLine(buf.trim());
          }
          const abnormalStopReasons = new Set([
            'SAFETY',
            'RECITATION',
            'BLOCKLIST',
            'PROHIBITED_CONTENT',
            'SPII',
            'MALFORMED_FUNCTION_CALL',
            'OTHER',
          ]);
          if (finishReason === 'MAX_TOKENS') {
            await writer.write(encoder.encode(`data: ${JSON.stringify({ meta: { phase: 'truncated', finishReason, truncated: true, model: effectiveModel } })}\n\n`));
          } else if (finishReason && abnormalStopReasons.has(finishReason.toUpperCase())) {
            await writer.write(
              encoder.encode(
                `data: ${JSON.stringify({
                  meta: {
                    phase: 'blocked',
                    finishReason,
                    model: effectiveModel,
                    limitNotice: `模型触发限制中止输出 (${finishReason})`,
                  },
                })}\n\n`
              )
            );
          } else {
            await writer.write(encoder.encode(`data: ${JSON.stringify({ meta: { phase: 'done', finishReason: finishReason || 'STOP', model: effectiveModel } })}\n\n`));
          }
          await writer.write(encoder.encode('data: [DONE]\n\n'));
        } finally {
          await writer.close();
        }
      })();
      return new Response(transform.readable, {
        headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform' },
      });
    }

    let targetUrl = baseUrl || '';
    let token = apiKey || '';
    if (!token && source === 'env') {
      if (providerType === 'deepseek') {
        targetUrl = targetUrl || env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1';
        token = env.DEEPSEEK_API_KEY || '';
      } else if (providerType === 'groq') {
        targetUrl = targetUrl || env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1';
        token = env.GROQ_API_KEY || '';
      } else if (providerType === 'openrouter') {
        targetUrl = targetUrl || 'https://openrouter.ai/api/v1';
        token = env.OPENROUTER_API_KEY || '';
      } else {
        targetUrl = targetUrl || env.OPENAI_BASE_URL || 'https://api.openai.com/v1';
        token = env.OPENAI_API_KEY || '';
      }
    }
    if (!token) return jsonRes({ error: `未配置 ${providerType} 的 API Key` }, 400);
    const formatted = formatEdgeMessages(messages);
    const cleanBase = targetUrl.replace(/\/+$/, '');
    const chatUrl = cleanBase.endsWith('/chat/completions') ? cleanBase : `${cleanBase}/chat/completions`;
    const callCompat = (maxTokens?: number) =>
      fetch(chatUrl, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model,
          messages: formatted,
          temperature,
          stream: true,
          ...(maxTokens ? { max_tokens: maxTokens } : {}),
        }),
      });
    let upstream = await callCompat(8192);
    if (upstream.status === 400) {
      upstream = await callCompat(4096);
      if (upstream.status === 400) upstream = await callCompat(undefined);
    }
    if (!upstream.ok || !upstream.body) {
      const errTxt = await upstream.text().catch(() => '');
      return jsonRes({ error: errTxt.slice(0, 320) || `上游返回 HTTP ${upstream.status}` }, upstream.status);
    }
    return new Response(upstream.body, {
      status: upstream.status,
      headers: { 'content-type': upstream.headers.get('content-type') || 'text/event-stream; charset=utf-8' },
    });
  }

  // Real live connectivity & node health probe for ALL image models (Edge)
  if (pathname === '/api/image/probe' && method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as {
      externalProviders?: Array<{
        id: string;
        name: string;
        providerType: string;
        baseUrl: string;
        apiKey: string;
        accountId?: string;
        modelId: string;
      }>;
    };
    const externalProviders = body.externalProviders || [];
    const checkedAt = new Date().toISOString();
    const statuses: Record<string, any> = {};

    const hasPollKey = Boolean(env.POLLINATIONS_API_KEY);
    const hasHfEnv = Boolean((env as any).HF_TOKEN);
    const hasCfBinding = Boolean(env.AI);
    const hasCfCreds = Boolean(env.CF_ACCOUNT_ID && env.CF_API_TOKEN);

    const [pollClassicRes, pollGenRes, hordeRes, cfRes] = await Promise.allSettled([
      (async () => {
        const t0 = Date.now();
        const r = await fetch('https://image.pollinations.ai/models');
        const list = r.ok ? ((await r.json()) as string[]) : [];
        return { ok: r.ok, list: Array.isArray(list) ? list : [], latencyMs: Date.now() - t0 };
      })(),
      (async () => {
        const t0 = Date.now();
        const r = await fetch('https://gen.pollinations.ai/image/models');
        const list = r.ok ? ((await r.json()) as Array<any>) : [];
        return { ok: r.ok, list: Array.isArray(list) ? list : [], latencyMs: Date.now() - t0 };
      })(),
      (async () => {
        const t0 = Date.now();
        const r = await fetch('https://aihorde.net/api/v2/status/models?type=image&model_state=known', {
          headers: { 'Client-Agent': 'BCAI-Workbench:2.0:admin' },
        });
        const list = r.ok ? ((await r.json()) as Array<{ name: string; count?: number; eta?: number }>) : [];
        return { ok: r.ok, list: Array.isArray(list) ? list : [], latencyMs: Date.now() - t0 };
      })(),
      (async () => {
        if (hasCfBinding) return { status: 'connected' as const, message: 'Cloudflare Pages env.AI 原生绑定已就绪', latencyMs: 1 };
        if (!hasCfCreds) return { status: 'unconfigured' as const, message: '未检测到 env.AI 或 CF_ACCOUNT_ID/CF_API_TOKEN', latencyMs: 0 };
        const t0 = Date.now();
        const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env.CF_ACCOUNT_ID || '')}/ai/models/search?per_page=1`, {
          headers: { authorization: `Bearer ${env.CF_API_TOKEN}` },
        });
        return { status: r.ok ? ('connected' as const) : ('error' as const), message: r.ok ? 'Workers AI 连通正常' : `HTTP ${r.status}`, latencyMs: Date.now() - t0 };
      })(),
    ]);

    const classicOk = pollClassicRes.status === 'fulfilled' && pollClassicRes.value.ok;
    const classicMs = pollClassicRes.status === 'fulfilled' ? pollClassicRes.value.latencyMs : undefined;
    const genList = pollGenRes.status === 'fulfilled' && pollGenRes.value.ok ? pollGenRes.value.list : [];
    const hordeList = hordeRes.status === 'fulfilled' && hordeRes.value.ok ? hordeRes.value.list : [];
    const hordeMs = hordeRes.status === 'fulfilled' ? hordeRes.value.latencyMs : undefined;

    const findGenModel = (needle: string) =>
      genList.find((m: any) => m?.name === needle || (Array.isArray(m?.aliases) && m.aliases.includes(needle)));

    statuses['pollinations:sana'] = classicOk
      ? { status: 'connected', latencyMs: classicMs, message: 'Classic 匿名免费直连正常（首选稳定）', checkedAt, route: 'classic' }
      : { status: 'error', message: 'Pollinations Classic 接口暂不可达', checkedAt };

    for (const [id, alias, classicStable] of [
      ['pollinations:flux-realism', 'flux-realism', true],
      ['pollinations:turbo', 'turbo', true],
      ['pollinations:klein', 'klein', true],
      ['pollinations:flux', 'flux', false],
      ['pollinations:flux-anime', 'flux-anime', false],
      ['pollinations:flux-3d', 'flux-3d', false],
    ] as Array<[string, string, boolean]>) {
      if (!classicOk && genList.length === 0) {
        statuses[id] = { status: 'error', message: 'Pollinations 上游连接超时或不可用', checkedAt };
      } else if (hasPollKey) {
        const gm = findGenModel(alias);
        const healthy = !gm || gm?.health?.status !== 'down';
        statuses[id] = { status: healthy ? 'connected' : 'limited', latencyMs: classicMs, message: healthy ? '已配置 Pollinations Key · 通道健康可用' : '上游节点波动', checkedAt, route: 'pollinations-key' };
      } else if (classicStable) {
        statuses[id] = { status: 'connected', latencyMs: classicMs, message: '免费通道可达（同 IP 高频可能触发短时限流）', checkedAt, route: 'classic' };
      } else {
        statuses[id] = { status: 'limited', latencyMs: classicMs, message: '匿名模式可能限流或自动回退 Sana（配置 POLLINATIONS_API_KEY 更稳）', checkedAt, route: 'classic-limited' };
      }
    }

    for (const [id, meta] of Object.entries(AI_HORDE_MODEL_MAP)) {
      if (meta.pollGenModel && hasPollKey) {
        statuses[id] = { status: 'connected', message: `已连接 Pollinations Key 原生 ${meta.pollGenModel}`, checkedAt, route: `pollinations-gen:${meta.pollGenModel}` };
        continue;
      }
      if (hasHfEnv && meta.hfModel) {
        statuses[id] = { status: 'connected', message: `已检测 HF_TOKEN，优先路由至 ${meta.hfModel}`, checkedAt, route: `hf-router:${meta.hfModel}` };
        continue;
      }
      const match = hordeList.find((h) => h.name === meta.hordeName);
      if (!match) {
        statuses[id] = { status: hordeRes.status === 'fulfilled' && hordeRes.value.ok ? 'error' : 'limited', latencyMs: hordeMs, message: `AI Horde 暂无 ${meta.hordeName} 在线免费节点`, checkedAt, workerCount: 0 };
      } else {
        const cnt = Number(match.count || 0);
        const eta = Number(match.eta || 0);
        statuses[id] = {
          status: cnt <= 0 ? 'error' : eta > 120 ? 'limited' : 'connected',
          latencyMs: hordeMs,
          workerCount: cnt,
          etaSeconds: eta,
          message: cnt <= 0 ? `暂无 ${meta.hordeName} 在线节点` : eta > 120 ? `免费节点在线 ${cnt} 个 · 当前排队约 ${eta}s` : `免费节点在线 ${cnt} 个 · 预计等待 ${eta}s · 支持原生图生图`,
          checkedAt,
          route: `aihorde:${meta.hordeName}`,
        };
      }
    }

    const cfInfo = cfRes.status === 'fulfilled' ? cfRes.value : { status: 'error' as const, message: 'Workers AI 探测异常', latencyMs: 0 };
    for (const wm of [
      '@cf/black-forest-labs/flux-1-schnell',
      '@cf/leonardo/lucid-origin',
      '@cf/leonardo/phoenix-1.0',
      '@cf/stabilityai/stable-diffusion-xl-base-1.0',
      '@cf/bytedance/stable-diffusion-xl-lightning',
      '@cf/lykon/dreamshaper-8-lcm',
    ]) {
      statuses[wm] = { status: cfInfo.status, latencyMs: cfInfo.latencyMs, message: cfInfo.message, checkedAt, route: 'workers-ai' };
    }

    await Promise.allSettled(
      externalProviders.slice(0, 12).map(async (ep) => {
        const extKey = `ext:${ep.id}::${ep.modelId}`;
        const tok = (ep.apiKey || '').trim();
        if (!tok) {
          statuses[extKey] = { status: 'unconfigured', message: '未填写 API Key / Token', checkedAt };
          return;
        }
        const t0 = Date.now();
        try {
          if (ep.providerType === 'huggingface') {
            const cleanModel = (ep.modelId || '').replace(/^\/+/, '');
            const r = await fetch(`https://huggingface.co/api/models/${cleanModel}`, { headers: { authorization: `Bearer ${tok}` } });
            statuses[extKey] = r.ok
              ? { status: 'connected', latencyMs: Date.now() - t0, message: `HF 模型可用 (${cleanModel})`, checkedAt }
              : { status: 'error', latencyMs: Date.now() - t0, message: `HF HTTP ${r.status}`, checkedAt };
            return;
          }
          const modelsUrl = (ep.baseUrl || '').trim().replace(/\/+$/, '').replace(/\/images\/(generations|edits)$/i, '/models');
          assertSafeExternalUrl(modelsUrl);
          const r = await fetch(modelsUrl, { headers: { authorization: `Bearer ${tok}` } });
          statuses[extKey] = r.ok
            ? { status: 'connected', latencyMs: Date.now() - t0, message: '接口鉴权连通正常', checkedAt }
            : r.status === 401 || r.status === 403
            ? { status: 'error', latencyMs: Date.now() - t0, message: `鉴权失败 (HTTP ${r.status})`, checkedAt }
            : { status: 'limited', latencyMs: Date.now() - t0, message: `HTTP ${r.status}（Key 已填写，生图端点待实测）`, checkedAt };
        } catch (err: any) {
          statuses[extKey] = { status: 'error', latencyMs: Date.now() - t0, message: err?.message || '外接端点不可达', checkedAt };
        }
      })
    );

    return jsonRes({ statuses, checkedAt });
  }

  // Multi-Engine Image Generation Endpoint (Pollinations / Built-in SDXL & Qwen via AI Horde / Workers AI / SiliconFlow / HF / OpenAI)
  if (pathname === '/api/image' && method === 'POST') {
    const body = (await request.json()) as {
      prompt: string;
      negativePrompt?: string;
      model?: string;
      providerType?: 'pollinations' | 'aihorde' | 'workers-ai' | 'siliconflow' | 'huggingface' | 'openai-image';
      baseUrl?: string;
      steps?: number;
      guidance?: number;
      seed?: string | number;
      width?: number;
      height?: number;
      enhanceMode?: 'none' | 'translate' | 'enhance';
      stylePreset?: string;
      translate?: boolean;
      accountId?: string;
      apiKey?: string;
      referenceImages?: Array<{ name?: string; mimeType?: string; dataUrl: string }>;
      strength?: number;
      fusionMode?: 'fusion' | 'style' | 'subject';
    };
    if (!body.prompt || !body.prompt.trim()) {
      return jsonRes({ error: '请输入画面描述词' }, 400);
    }

    const refImages = sanitizeReferenceImages(body.referenceImages, 6);
    const denoisingStrength = Math.min(Math.max(Number(body.strength) || 0.7, 0.15), 1.0);

    const STYLE_SUFFIXES: Record<string, { pos: string; neg: string }> = {
      photorealistic: {
        pos: 'photorealistic, 8k uhd, natural lighting, cinematic depth of field, sharp focus, shot on 35mm lens',
        neg: 'cartoon, anime, 3d render, painting, artificial skin, blurry, overexposed',
      },
      anime: {
        pos: 'high quality anime illustration, crisp cel shading, vibrant lighting, expressive details, clean lineart',
        neg: 'photorealistic, 3d, deformed hands, extra fingers, muddy colors, lowres',
      },
      '3d-render': {
        pos: 'octane render, 3d studio lighting, smooth subsurface scattering, volumetric light, clean geometric detail',
        neg: 'flat 2d sketch, noise, grainy, blurry, distorted geometry',
      },
      'chinese-ink': {
        pos: 'traditional Chinese ink wash and mineral color painting, poetic atmosphere, delicate brushwork, rice paper texture',
        neg: 'modern neon, 3d plastic, harsh digital noise, cluttered',
      },
      cyberpunk: {
        pos: 'cyberpunk sci-fi atmosphere, glowing neon reflections on wet surfaces, dramatic rim light, high contrast',
        neg: 'daylight flat lighting, washed out, low contrast, blurry',
      },
      'ui-design': {
        pos: 'clean modern studio product photography, minimal composition, soft diffused studio light, high-end industrial design',
        neg: 'cluttered background, messy text, watermark, distorted typography',
      },
      'flat-illustration': {
        pos: 'modern editorial vector illustration, balanced geometric shapes, harmonious color palette, crisp edges',
        neg: 'photorealistic noise, 3d shading, muddy gradients, messy lines',
      },
    };

    const model = body.model || 'pollinations:sana';
    const providerType =
      body.providerType ||
      (model.startsWith('pollinations:')
        ? 'pollinations'
        : model.startsWith('aihorde:')
        ? 'aihorde'
        : model.startsWith('@cf/')
        ? 'workers-ai'
        : 'pollinations');

    const capCheck = validateImageModelCapability(model, providerType);
    if (!capCheck.ok) {
      return jsonRes({ error: capCheck.error, code: capCheck.code }, 400);
    }

    const enhanceMode: 'none' | 'translate' | 'enhance' =
      body.enhanceMode || (body.translate ? 'translate' : 'none');

    const dimInfo = normalizeImageDimensions(body.width, body.height, providerType, model);
    let appliedW = dimInfo.width;
    let appliedH = dimInfo.height;
    let sizeNote = dimInfo.note || '';
    let img2imgMode = 'none';
    let imageRouteLabel: string = providerType;

    const seedNum =
      body.seed !== undefined && String(body.seed).trim() !== '' && !Number.isNaN(Number(body.seed))
        ? Number(body.seed)
        : undefined;

    let finalPrompt = body.prompt.trim();
    let finalNegative = sanitizeNegativePromptForSafety(body.negativePrompt || '');
    const geminiKey = env.GEMINI_API_KEY && env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY' ? env.GEMINI_API_KEY : '';

    // Real multimodal vision fusion for 1 or >=2 reference images on Edge
    const runEdgeVisionFusion = async (instruction: string): Promise<string> => {
      if (geminiKey) {
        try {
          const parts: Array<any> = [{ text: instruction }];
          for (const img of refImages) {
            parts.push({ inline_data: { mime_type: img.mimeType, data: img.base64 } });
          }
          const r = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent?key=${encodeURIComponent(geminiKey)}`,
            {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                contents: [{ role: 'user', parts }],
                safetySettings: [
                  { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_ONLY_HIGH' },
                  { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_ONLY_HIGH' },
                  { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_ONLY_HIGH' },
                  { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_ONLY_HIGH' },
                ],
              }),
            }
          );
          if (r.ok) {
            const j = (await r.json()) as any;
            const t = (j?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim().replace(/^["']|["']$/g, '');
            if (t && !isLlmRefusalText(t)) return t;
          }
        } catch {
          // fall through
        }
      }

      const vFallbacks: Array<{ url: string; key: string; model: string }> = [];
      if (env.OPENAI_API_KEY) {
        vFallbacks.push({
          url: `${(env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '')}/chat/completions`,
          key: env.OPENAI_API_KEY,
          model: 'gpt-4o-mini',
        });
      }
      if (env.OPENROUTER_API_KEY) {
        vFallbacks.push({
          url: 'https://openrouter.ai/api/v1/chat/completions',
          key: env.OPENROUTER_API_KEY,
          model: 'google/gemini-2.0-flash-exp:free',
        });
      }
      for (const cfg of vFallbacks) {
        try {
          const content: Array<any> = [{ type: 'text', text: instruction }];
          for (const img of refImages) content.push({ type: 'image_url', image_url: { url: img.dataUrl } });
          const r = await fetch(cfg.url, {
            method: 'POST',
            headers: { authorization: `Bearer ${cfg.key}`, 'content-type': 'application/json' },
            body: JSON.stringify({ model: cfg.model, messages: [{ role: 'user', content }], temperature: 0.35, max_tokens: 320 }),
          });
          if (r.ok) {
            const j = (await r.json()) as any;
            const out = (j?.choices?.[0]?.message?.content || '').trim().replace(/^["']|["']$/g, '');
            if (out && !isLlmRefusalText(out)) return out;
          }
        } catch {
          // continue
        }
      }
      return '';
    };

    let visionFusedPrompt = '';
    if (refImages.length > 0) {
      if (
        refImages.length >= 2 ||
        providerType === 'pollinations' ||
        providerType === 'siliconflow' ||
        providerType === 'huggingface' ||
        providerType === 'aihorde'
      ) {
        visionFusedPrompt = await runEdgeVisionFusion(
          buildMultiImageFusionInstruction(finalPrompt, refImages.length, body.fusionMode || 'fusion')
        );
        if (visionFusedPrompt) {
          finalPrompt = visionFusedPrompt;
          img2imgMode = refImages.length >= 2 ? 'vision-fusion-multi' : 'vision-fusion';
        } else {
          img2imgMode = 'no-vision-fallback';
        }
      }
    }

    if (enhanceMode !== 'none') {
      const askRewrite = async (instruction: string): Promise<string> => {
        if (geminiKey) {
          try {
            const r = await fetch(
              `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent?key=${encodeURIComponent(geminiKey)}`,
              {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  contents: [{ role: 'user', parts: [{ text: instruction }] }],
                  safetySettings: [
                    { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_ONLY_HIGH' },
                    { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_ONLY_HIGH' },
                    { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_ONLY_HIGH' },
                    { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_ONLY_HIGH' },
                  ],
                }),
              }
            );
            if (r.ok) {
              const j = (await r.json()) as any;
              const t = (j?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim().replace(/^["']|["']$/g, '');
              if (t && !isLlmRefusalText(t)) return t;
            }
          } catch {
            // fall through
          }
        }

        if (env.AI) {
          try {
            const tr = (await env.AI.run('@cf/meta/llama-3.1-8b-instruct', {
              messages: [{ role: 'user', content: instruction }],
            })) as { response?: string };
            const out = (tr?.response || '').trim().replace(/^["']|["']$/g, '');
            if (out && !isLlmRefusalText(out)) return out;
          } catch {
            // fall through
          }
        }

        const fallbacks: Array<{ url: string; key: string; model: string }> = [];
        if (env.GROQ_API_KEY) {
          fallbacks.push({
            url: `${(env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/+$/, '')}/chat/completions`,
            key: env.GROQ_API_KEY,
            model: 'llama-3.1-8b-instant',
          });
        }
        if (env.OPENROUTER_API_KEY) {
          fallbacks.push({
            url: 'https://openrouter.ai/api/v1/chat/completions',
            key: env.OPENROUTER_API_KEY,
            model: 'meta-llama/llama-3.3-70b-instruct:free',
          });
        }
        if (env.DEEPSEEK_API_KEY) {
          fallbacks.push({
            url: `${(env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1').replace(/\/+$/, '')}/chat/completions`,
            key: env.DEEPSEEK_API_KEY,
            model: 'deepseek-chat',
          });
        }
        if (env.OPENAI_API_KEY) {
          fallbacks.push({
            url: `${(env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '')}/chat/completions`,
            key: env.OPENAI_API_KEY,
            model: (env.OPENAI_MODELS || 'gpt-4o-mini').split(',')[0].trim() || 'gpt-4o-mini',
          });
        }
        for (const cfg of fallbacks) {
          try {
            const r = await fetch(cfg.url, {
              method: 'POST',
              headers: { authorization: `Bearer ${cfg.key}`, 'content-type': 'application/json' },
              body: JSON.stringify({
                model: cfg.model,
                messages: [{ role: 'user', content: instruction }],
                temperature: 0.3,
                max_tokens: 240,
              }),
            });
            if (r.ok) {
              const j = (await r.json()) as { choices?: Array<{ message?: { content?: string } }> };
              const out = (j?.choices?.[0]?.message?.content || '').trim().replace(/^["']|["']$/g, '');
              if (out && !isLlmRefusalText(out)) return out;
            }
          } catch {
            // continue
          }
        }
        return '';
      };

      try {
        if (!visionFusedPrompt) {
          if (enhanceMode === 'enhance') {
            const out = await askRewrite(
              `You are an expert visual prompt engineer for FLUX/SDXL/Kolors/Qwen-Image.
Translate the following prompt into precise, natural English (or refine it if already English).
CRITICAL RULES:
- Strictly preserve EVERY subject, exact count, spatial position, color, action, clothing, and any exact quoted text requested by the user.
- Do NOT invent contradictory objects or replace the user's subject.
- Add only fitting lighting, camera lens/composition, and crisp rendering details.
- Output ONLY a single concise paragraph (<= 95 words), no explanations or markdown quotes.
User prompt: ${finalPrompt}`
            );
            if (out) finalPrompt = out;
          } else if (/[\u4e00-\u9fff]/.test(finalPrompt)) {
            const out = await askRewrite(
              `Translate this image prompt faithfully into concise, exact English for image generation, preserving every subject, count, spatial relationship, color, and quoted text. Output ONLY the English prompt:\n${finalPrompt}`
            );
            if (out) finalPrompt = out;
          }
        }
        if (finalNegative && /[\u4e00-\u9fff]/.test(finalNegative)) {
          const outNeg = await askRewrite(
            `Translate these image negative prompt exclusions into concise comma-separated English visual quality tags (e.g. blurry, watermark, extra fingers). Output ONLY the English tags:\n${finalNegative}`
          );
          if (outNeg) finalNegative = sanitizeNegativePromptForSafety(outNeg);
        }
      } catch {
        // fallback to raw prompt
      }
    }

    const preset = body.stylePreset ? STYLE_SUFFIXES[body.stylePreset] : undefined;
    if (preset) {
      finalPrompt = `${finalPrompt}, ${preset.pos}`;
      finalNegative = finalNegative ? `${finalNegative}, ${preset.neg}` : preset.neg;
    }

    const buildImageHeaders = (ctype = 'image/png'): Record<string, string> => ({
      'content-type': ctype,
      'x-final-prompt': encodeURIComponent(finalPrompt),
      'x-applied-size': `${appliedW}x${appliedH}`,
      'x-reference-count': String(refImages.length),
      'x-img2img-mode': img2imgMode,
      'x-image-route': encodeURIComponent(imageRouteLabel),
      ...(sizeNote ? { 'x-size-note': encodeURIComponent(sizeNote) } : {}),
      ...(finalNegative ? { 'x-final-negative': encodeURIComponent(finalNegative) } : {}),
    });

    const runEdgeAiHorde = async (opts: {
      hordeModelName: string;
      promptText: string;
      negText: string;
      targetW: number;
      targetH: number;
      useSourceImage: boolean;
    }): Promise<{ ok: true; data: BodyInit; contentType: string } | { ok: false; status: number; bodyText: string }> => {
      const hordeKey = (body.apiKey || (env as any).AI_HORDE_API_KEY || '0000000000').trim();
      const combinedPrompt = opts.negText ? `${opts.promptText} ### ${opts.negText}` : opts.promptText;
      const payload: Record<string, unknown> = {
        prompt: combinedPrompt,
        params: {
          sampler_name: 'k_euler_a',
          cfg_scale: Math.min(Math.max(Number(body.guidance) || 7, 1), 20),
          denoising_strength: denoisingStrength,
          height: opts.targetH,
          width: opts.targetW,
          steps: Math.min(Math.max(Number(body.steps) || 24, 8), 50),
          karras: true,
          n: 1,
          ...(seedNum !== undefined ? { seed: String(seedNum) } : {}),
        },
        models: [opts.hordeModelName],
        nsfw: false,
        censor_nsfw: true,
        trusted_workers: false,
        slow_workers: true,
        r2: true,
      };
      if (opts.useSourceImage && refImages[0]) {
        payload.source_image = refImages[0].base64;
        payload.source_processing = 'img2img';
      }
      const submitRes = await fetch('https://aihorde.net/api/v2/generate/async', {
        method: 'POST',
        headers: { 'content-type': 'application/json', apikey: hordeKey, 'Client-Agent': 'BCAI-Workbench:2.0:admin' },
        body: JSON.stringify(payload),
      });
      if (!submitRes.ok) {
        return { ok: false, status: submitRes.status, bodyText: await submitRes.text().catch(() => 'AI Horde 提交失败') };
      }
      const submitJson = (await submitRes.json()) as { id?: string; message?: string };
      const jobId = submitJson?.id;
      if (!jobId) return { ok: false, status: 500, bodyText: submitJson?.message || 'AI Horde 未返回任务 ID' };
      const startedAt = Date.now();
      while (Date.now() - startedAt < 55000) {
        await new Promise((r) => setTimeout(r, 2500));
        const chkRes = await fetch(`https://aihorde.net/api/v2/generate/check/${encodeURIComponent(jobId)}`, {
          headers: { 'Client-Agent': 'BCAI-Workbench:2.0:admin' },
        }).catch(() => null);
        if (!chkRes || !chkRes.ok) continue;
        const chk = (await chkRes.json()) as { done?: boolean; faulted?: boolean; is_possible?: boolean };
        if (chk.faulted || chk.is_possible === false) {
          return { ok: false, status: 503, bodyText: `AI Horde 节点当前无法处理 ${opts.hordeModelName} 任务` };
        }
        if (chk.done) {
          const stRes = await fetch(`https://aihorde.net/api/v2/generate/status/${encodeURIComponent(jobId)}`, {
            headers: { 'Client-Agent': 'BCAI-Workbench:2.0:admin' },
          });
          if (!stRes.ok) return { ok: false, status: stRes.status, bodyText: '获取 AI Horde 图像失败' };
          const stJson = (await stRes.json()) as { generations?: Array<{ img?: string; censored?: boolean }> };
          const gen = stJson?.generations?.[0];
          if (!gen?.img) return { ok: false, status: 500, bodyText: 'AI Horde 未返回图像数据' };
          if (gen.censored) return { ok: false, status: 422, bodyText: 'safety content policy censored by worker' };
          if (/^https?:\/\//i.test(gen.img)) {
            const imgRes = await fetch(gen.img);
            if (!imgRes.ok) return { ok: false, status: 502, bodyText: `下载 AI Horde 图像失败 HTTP ${imgRes.status}` };
            return { ok: true, data: imgRes.body || (await imgRes.arrayBuffer()), contentType: imgRes.headers.get('content-type') || 'image/webp' };
          }
          return { ok: true, data: base64ToUint8Array(gen.img).buffer as ArrayBuffer, contentType: 'image/webp' };
        }
      }
      return { ok: false, status: 504, bodyText: `免费节点 ${opts.hordeModelName} 排队超过 55 秒（timeout），请重试或切换 Pollinations Sana 极速出图。` };
    };

    const attemptEdgeGenerate = async (opts: {
      promptText: string;
      negText: string;
      targetW: number;
      targetH: number;
      omitDims?: boolean;
    }): Promise<{ ok: true; data: BodyInit; contentType: string } | { ok: false; status: number; bodyText: string }> => {
      if (providerType === 'aihorde') {
        const meta = AI_HORDE_MODEL_MAP[model];
        if (meta?.pollGenModel && env.POLLINATIONS_API_KEY) {
          imageRouteLabel = `pollinations-gen:${meta.pollGenModel}`;
          const qs = new URLSearchParams({
            model: meta.pollGenModel,
            width: String(opts.targetW),
            height: String(opts.targetH),
            nologo: 'true',
            enhance: 'false',
            key: env.POLLINATIONS_API_KEY,
          });
          if (seedNum !== undefined) qs.set('seed', String(seedNum));
          if (opts.negText) qs.set('negative_prompt', opts.negText);
          const upstream = await fetch(`https://gen.pollinations.ai/image/${encodeURIComponent(opts.promptText)}?${qs.toString()}`, {
            headers: { authorization: `Bearer ${env.POLLINATIONS_API_KEY}` },
          });
          const ct = (upstream.headers.get('content-type') || '').toLowerCase();
          if (upstream.ok && ct.startsWith('image/')) {
            return { ok: true, data: upstream.body || (await upstream.arrayBuffer()), contentType: ct };
          }
        }
        const hfTok = (env as any).HF_TOKEN;
        if (meta?.hfModel && hfTok) {
          imageRouteLabel = `hf-router:${meta.hfModel}`;
          const hfRes = await fetch(`https://router.huggingface.co/hf-inference/models/${meta.hfModel}`, {
            method: 'POST',
            headers: { authorization: `Bearer ${hfTok}`, 'content-type': 'application/json' },
            body: JSON.stringify({
              inputs: opts.promptText,
              parameters: {
                ...(opts.negText ? { negative_prompt: opts.negText } : {}),
                width: opts.targetW,
                height: opts.targetH,
                num_inference_steps: Math.min(Math.max(Number(body.steps) || 24, 1), 50),
                guidance_scale: Number(body.guidance) || 7.5,
              },
            }),
          });
          const ct = (hfRes.headers.get('content-type') || '').toLowerCase();
          if (hfRes.ok && (ct.startsWith('image/') || ct.includes('octet-stream'))) {
            return { ok: true, data: hfRes.body || (await hfRes.arrayBuffer()), contentType: ct || 'image/png' };
          }
        }
        const hordeName = meta?.hordeName || model.replace(/^aihorde:/, '');
        imageRouteLabel = `aihorde:${hordeName}`;
        const useSrc = refImages.length > 0;
        if (useSrc) img2imgMode = refImages.length >= 2 && visionFusedPrompt ? 'native+vision-fusion' : 'native';
        let hRes = await runEdgeAiHorde({ hordeModelName: hordeName, promptText: opts.promptText, negText: opts.negText, targetW: opts.targetW, targetH: opts.targetH, useSourceImage: useSrc });
        if (!hRes.ok && /kudos|resolution|dimension|pixel|576|512|width|height/i.test(hRes.bodyText) && (opts.targetW > 576 || opts.targetH > 576)) {
          const ratio = opts.targetW / opts.targetH;
          const retryW = ratio >= 1.2 ? 640 : ratio <= 0.8 ? 448 : 512;
          const retryH = ratio >= 1.2 ? 448 : ratio <= 0.8 ? 640 : 512;
          const retryRes = await runEdgeAiHorde({ hordeModelName: hordeName, promptText: opts.promptText, negText: opts.negText, targetW: retryW, targetH: retryH, useSourceImage: useSrc });
          if (retryRes.ok) {
            appliedW = retryW;
            appliedH = retryH;
            sizeNote = `免费节点匿名额度限制，已自动按同比例缩放为 ${retryW}×${retryH} 生成成功`;
            hRes = retryRes;
          }
        }
        return hRes;
      }

      if (providerType === 'pollinations') {
        const pollModel = model.replace(/^pollinations:/, '') || 'sana';
        imageRouteLabel = `pollinations:${pollModel}`;
        const qs = new URLSearchParams({
          model: pollModel,
          width: String(opts.targetW),
          height: String(opts.targetH),
          nologo: 'true',
          enhance: 'false',
          safe: 'false',
        });
        if (seedNum !== undefined) qs.set('seed', String(seedNum));
        if (opts.negText) qs.set('negative_prompt', opts.negText);
        if (env.POLLINATIONS_API_KEY) qs.set('key', env.POLLINATIONS_API_KEY);

        const pollHeaders = env.POLLINATIONS_API_KEY ? { authorization: `Bearer ${env.POLLINATIONS_API_KEY}` } : undefined;
        const pollUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(opts.promptText)}?${qs.toString()}`;
        let upstream = await fetch(pollUrl, { headers: pollHeaders });
        if (upstream.status >= 500) {
          await new Promise((r) => setTimeout(r, 900));
          upstream = await fetch(pollUrl, { headers: pollHeaders });
        }
        const ctype = (upstream.headers.get('content-type') || '').toLowerCase();
        if (!upstream.ok || !ctype.startsWith('image/')) {
          const txt = await upstream.text().catch(() => '');
          return { ok: false, status: upstream.ok ? 422 : upstream.status, bodyText: txt || `Pollinations returned ${ctype}` };
        }
        return { ok: true, data: upstream.body || (await upstream.arrayBuffer()), contentType: ctype };
      }

      if (providerType === 'siliconflow') {
        const token = (body.apiKey || '').trim();
        if (!token) return { ok: false, status: 400, bodyText: '请在外接绘图配置中填写 SiliconFlow API Key' };
        const target = (body.baseUrl || 'https://api.siliconflow.cn/v1/images/generations').trim();
        assertSafeExternalUrl(target);
        imageRouteLabel = `siliconflow:${model || 'Kwai-Kolors/Kolors'}`;
        const upstream = await fetch(target, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            model: model || 'Kwai-Kolors/Kolors',
            prompt: opts.promptText,
            ...(opts.negText ? { negative_prompt: opts.negText } : {}),
            image_size: `${opts.targetW}x${opts.targetH}`,
            num_inference_steps: Math.min(Math.max(Number(body.steps) || 20, 1), 50),
            guidance_scale: Number(body.guidance) || 7.5,
            ...(seedNum !== undefined ? { seed: seedNum } : {}),
          }),
        });
        if (!upstream.ok) return { ok: false, status: upstream.status, bodyText: await upstream.text().catch(() => '') };
        const j = (await upstream.json()) as any;
        const b64 = j?.data?.[0]?.b64_json;
        if (b64) return { ok: true, data: base64ToUint8Array(b64).buffer as ArrayBuffer, contentType: 'image/png' };
        const imgUrl = j?.images?.[0]?.url || j?.data?.[0]?.url;
        if (!imgUrl) return { ok: false, status: 500, bodyText: 'SiliconFlow 未返回图像 URL' };
        assertSafeExternalUrl(imgUrl);
        const imgRes = await fetch(imgUrl);
        if (!imgRes.ok) return { ok: false, status: 502, bodyText: `下载图像失败 HTTP ${imgRes.status}` };
        return { ok: true, data: imgRes.body || (await imgRes.arrayBuffer()), contentType: imgRes.headers.get('content-type') || 'image/png' };
      }

      if (providerType === 'huggingface') {
        const token = (body.apiKey || (env as any).HF_TOKEN || '').trim();
        if (!token) return { ok: false, status: 400, bodyText: '请在外接绘图配置中填写 Hugging Face Access Token' };
        const cleanBase = (body.baseUrl || 'https://router.huggingface.co/hf-inference/models').trim().replace(/\/+$/, '');
        const cleanModel = model.replace(/^\/+/, '');
        const target = cleanBase.endsWith(cleanModel) ? cleanBase : `${cleanBase}/${cleanModel}`;
        assertSafeExternalUrl(target);
        imageRouteLabel = `huggingface:${cleanModel}`;
        const upstream = await fetch(target, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            inputs: opts.promptText,
            parameters: {
              ...(opts.negText ? { negative_prompt: opts.negText } : {}),
              ...(opts.omitDims ? {} : { width: opts.targetW, height: opts.targetH }),
              num_inference_steps: Math.min(Math.max(Number(body.steps) || 25, 1), 50),
              guidance_scale: Number(body.guidance) || 7.5,
              ...(seedNum !== undefined ? { seed: seedNum } : {}),
            },
          }),
        });
        if (!upstream.ok) return { ok: false, status: upstream.status, bodyText: await upstream.text().catch(() => '') };
        const ct = (upstream.headers.get('content-type') || '').toLowerCase();
        if (!ct.startsWith('image/') && !ct.includes('octet-stream')) {
          return { ok: false, status: 422, bodyText: await upstream.text().catch(() => '') };
        }
        return { ok: true, data: upstream.body || (await upstream.arrayBuffer()), contentType: ct || 'image/png' };
      }

      if (providerType === 'openai-image') {
        const token = (body.apiKey || env.OPENAI_API_KEY || '').trim();
        if (!token) return { ok: false, status: 400, bodyText: '请在外接绘图配置中填写兼容接口 API Key' };
        const cleanBase = (body.baseUrl || 'https://api.together.xyz/v1/images/generations').trim().replace(/\/+$/, '');
        imageRouteLabel = `openai-image:${model}`;
        if (refImages.length > 0 && /\/images\/generations$/i.test(cleanBase) && /gpt-image|dall-e-2/i.test(model)) {
          const editsTarget = cleanBase.replace(/\/images\/generations$/i, '/images/edits');
          assertSafeExternalUrl(editsTarget);
          const form = new FormData();
          form.append('model', model);
          form.append('prompt', opts.promptText);
          form.append('size', `${opts.targetW}x${opts.targetH}`);
          form.append('n', '1');
          const imgsToSend = /dall-e-2/i.test(model) ? refImages.slice(0, 1) : refImages;
          imgsToSend.forEach((ri, idx) => {
            const bytes = base64ToUint8Array(ri.base64);
            const ext = ri.mimeType === 'image/jpeg' ? 'jpg' : ri.mimeType === 'image/webp' ? 'webp' : 'png';
            form.append(imgsToSend.length > 1 ? 'image[]' : 'image', new Blob([bytes.buffer as ArrayBuffer], { type: ri.mimeType }), `ref-${idx + 1}.${ext}`);
          });
          const editRes = await fetch(editsTarget, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: form });
          if (editRes.ok) {
            img2imgMode = refImages.length >= 2 ? 'native-multi' : 'native';
            const ej = (await editRes.json()) as any;
            const eb64 = ej?.data?.[0]?.b64_json;
            if (eb64) return { ok: true, data: base64ToUint8Array(eb64).buffer as ArrayBuffer, contentType: 'image/png' };
            const eUrl = ej?.data?.[0]?.url;
            if (eUrl) {
              assertSafeExternalUrl(eUrl);
              const ir = await fetch(eUrl);
              if (ir.ok) return { ok: true, data: ir.body || (await ir.arrayBuffer()), contentType: ir.headers.get('content-type') || 'image/png' };
            }
          }
        }
        const target = cleanBase.endsWith('/images/generations') ? cleanBase : `${cleanBase}/images/generations`;
        assertSafeExternalUrl(target);
        const upstream = await fetch(target, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ model, prompt: opts.promptText, size: `${opts.targetW}x${opts.targetH}`, n: 1 }),
        });
        if (!upstream.ok) return { ok: false, status: upstream.status, bodyText: await upstream.text().catch(() => '') };
        const j = (await upstream.json()) as any;
        const b64 = j?.data?.[0]?.b64_json;
        if (b64) return { ok: true, data: base64ToUint8Array(b64).buffer as ArrayBuffer, contentType: 'image/png' };
        const imgUrl = j?.data?.[0]?.url;
        if (!imgUrl) return { ok: false, status: 500, bodyText: '外接绘图接口未返回图像 URL' };
        assertSafeExternalUrl(imgUrl);
        const imgRes = await fetch(imgUrl);
        if (!imgRes.ok) return { ok: false, status: 502, bodyText: `下载图像失败 HTTP ${imgRes.status}` };
        return { ok: true, data: imgRes.body || (await imgRes.arrayBuffer()), contentType: imgRes.headers.get('content-type') || 'image/png' };
      }

      // Workers AI Image Models
      imageRouteLabel = `workers-ai:${model}`;
      const input: Record<string, unknown> = { prompt: opts.promptText, num_steps: body.steps || 4 };
      if (!opts.omitDims && !model.includes('flux-1-schnell')) {
        input.width = opts.targetW;
        input.height = opts.targetH;
        if (opts.negText) input.negative_prompt = opts.negText;
        if (typeof body.guidance === 'number' && !Number.isNaN(body.guidance)) input.guidance = body.guidance;
      }
      if (seedNum !== undefined) {
        input.seed = seedNum;
      }
      const workersPayload =
        refImages[0] && /dreamshaper|stable-diffusion/i.test(model)
          ? { ...input, image_b64: refImages[0].base64, strength: denoisingStrength }
          : input;

      if (env.AI && !body.apiKey) {
        try {
          let out: unknown;
          try {
            out = await env.AI.run(model, workersPayload);
            if (refImages[0] && /dreamshaper|stable-diffusion/i.test(model)) {
              img2imgMode = refImages.length >= 2 && visionFusedPrompt ? 'native+vision-fusion' : 'native';
            }
          } catch {
            if (refImages[0] && /dreamshaper|stable-diffusion/i.test(model)) {
              out = await env.AI.run(model, input);
            } else {
              throw new Error('Workers AI 绘图失败');
            }
          }
          if (out && typeof out === 'object' && 'image' in (out as Record<string, unknown>)) {
            const b64 = (out as { image: string }).image;
            return { ok: true, data: base64ToUint8Array(b64).buffer as ArrayBuffer, contentType: 'image/png' };
          }
          return { ok: true, data: out as BodyInit, contentType: 'image/png' };
        } catch (aiErr: any) {
          const msg = aiErr?.message || 'Cloudflare Workers AI 绘图受限或调用失败';
          const status = /limit|quota|429|neurons/i.test(msg) ? 429 : 500;
          return { ok: false, status, bodyText: msg };
        }
      }
      const acc = body.accountId || env.CF_ACCOUNT_ID || '';
      const tok = body.apiKey || env.CF_API_TOKEN || '';
      if (!acc || !tok) {
        return {
          ok: false,
          status: 400,
          bodyText: '未绑定 Cloudflare Workers AI (env.AI) 或 CF_ACCOUNT_ID/CF_API_TOKEN（或先切换至顶部 Pollinations Sana / Juggernaut XL 免 Key 引擎）',
        };
      }
      const upstream = await fetch(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(acc)}/ai/run/${model}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' },
        body: JSON.stringify(workersPayload),
      });
      if (!upstream.ok) return { ok: false, status: upstream.status, bodyText: await upstream.text().catch(() => 'Workers AI 绘图失败') };
      if (refImages[0] && /dreamshaper|stable-diffusion/i.test(model)) {
        img2imgMode = refImages.length >= 2 && visionFusedPrompt ? 'native+vision-fusion' : 'native';
      }
      const ct = upstream.headers.get('content-type') || 'image/png';
      if (ct.includes('application/json')) {
        const json = (await upstream.json()) as { result?: { image?: string }; image?: string };
        const b64 = json?.result?.image || json?.image;
        if (!b64) return { ok: false, status: 500, bodyText: 'Workers AI 未返回有效图像数据' };
        return { ok: true, data: base64ToUint8Array(b64).buffer as ArrayBuffer, contentType: 'image/png' };
      }
      return { ok: true, data: upstream.body || (await upstream.arrayBuffer()), contentType: ct };
    };

    try {
      let result = await attemptEdgeGenerate({
        promptText: finalPrompt,
        negText: finalNegative,
        targetW: appliedW,
        targetH: appliedH,
        omitDims: dimInfo.omitSize,
      });

      if (!result.ok) {
        const errInfo = classifyUpstreamImageError(result.status, result.bodyText, model, providerType);
        if (errInfo.code === 'SENSITIVE_CONTENT_BLOCKED' && finalNegative) {
          const retrySafety = await attemptEdgeGenerate({
            promptText: `${finalPrompt}, clean artistic editorial composition`,
            negText: '',
            targetW: appliedW,
            targetH: appliedH,
            omitDims: dimInfo.omitSize,
          });
          if (retrySafety.ok) {
            finalNegative = '';
            result = retrySafety;
          }
        } else if (errInfo.code === 'DIMENSION_ERROR' && (appliedW !== 1024 || appliedH !== 1024)) {
          const retryDim = await attemptEdgeGenerate({
            promptText: finalPrompt,
            negText: finalNegative,
            targetW: 1024,
            targetH: 1024,
            omitDims: false,
          });
          if (retryDim.ok) {
            appliedW = 1024;
            appliedH = 1024;
            sizeNote = '当前接口不接受该自定义尺寸，已自动回退 1024×1024 生成成功';
            result = retryDim;
          }
        }
      }

      if (!result.ok) {
        const finalErr = classifyUpstreamImageError(result.status, result.bodyText, model, providerType);
        return jsonRes({ error: finalErr.message, code: finalErr.code }, finalErr.status);
      }

      return new Response(result.data, {
        headers: buildImageHeaders(result.contentType),
      });
    } catch (err: any) {
      return jsonRes({ error: err?.message || '图像生成失败' }, 500);
    }
  }

  // Admin Guard for DB / Bucket / Sync / Git / Connectors
  const needsAdmin =
    pathname.startsWith('/api/db/') ||
    pathname.startsWith('/api/bucket/') ||
    pathname.startsWith('/api/sync/') ||
    pathname.startsWith('/api/git/') ||
    pathname.startsWith('/api/auth/git') ||
    pathname.startsWith('/api/connectors');

  if (needsAdmin && !(await isEdgeAdmin(request, env))) {
    return jsonRes({ error: '仅限管理员操作，请先在右上角点击“管理员登录”。' }, 401);
  }

  // Database Status / Items (Native D1 OR External Multi-DB)
  const extDb = await resolveEdgeExternalDbConfig(env);

  if (pathname === '/api/db/status' && method === 'GET') {
    if (env.DB) {
      try {
        await ensureD1Schema(env);
        const row = await env.DB.prepare('SELECT COUNT(*) as cnt FROM media_assets').bind().first<{ cnt: number }>();
        return jsonRes({
          mode: 'cloudflare-d1-binding',
          provider: 'cf-d1-native',
          connected: true,
          d1Bound: true,
          label: 'Cloudflare D1 原生绑定 (env.DB)',
          itemCount: Number(row?.cnt || 0),
        });
      } catch (err: any) {
        return jsonRes({ mode: 'cloudflare-d1-binding', connected: false, d1Bound: true, label: err?.message });
      }
    }
    if (extDb) {
      try {
        const info = await testAndInitExternalDb(extDb);
        return jsonRes({
          mode: extDb.provider === 'd1-http' ? 'cloudflare-d1-http' : extDb.provider,
          provider: extDb.provider,
          connected: true,
          d1Bound: true,
          label: info.label,
          itemCount: info.count,
          configSummary: buildEdgeSafeDbSummary(extDb),
        });
      } catch (err: any) {
        return jsonRes({
          mode: extDb.provider,
          provider: extDb.provider,
          connected: false,
          d1Bound: true,
          label: `${dbProviderLabel(extDb.provider)} 连接异常: ${err?.message}`,
          configSummary: buildEdgeSafeDbSummary(extDb),
        });
      }
    }
    return jsonRes({
      mode: 'unconfigured',
      connected: false,
      d1Bound: false,
      label: '未绑定远程数据库 (D1 / Supabase / Neon / PlanetScale / TiDB / Turso / Upstash)',
      itemCount: 0,
    });
  }

  if (pathname === '/api/db/config' && method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as Partial<ExternalDbConfig> & { clear?: boolean };
    if (body.clear) {
      await deleteD1Setting(env, 'ext_db_config');
      return jsonRes({ ok: true, mode: env.DB ? 'cloudflare-d1-binding' : 'unconfigured' });
    }
    const provider: ExternalDbProvider = (body.provider as ExternalDbProvider) || 'd1-http';
    const cfg: ExternalDbConfig = {
      provider,
      accountId: body.accountId?.trim(),
      databaseId: body.databaseId?.trim(),
      apiToken: body.apiToken?.trim(),
      tursoUrl: body.tursoUrl?.trim(),
      tursoAuthToken: body.tursoAuthToken?.trim(),
      supabaseUrl: body.supabaseUrl?.trim(),
      supabaseKey: body.supabaseKey?.trim(),
      neonConnectionString: body.neonConnectionString?.trim(),
      planetscaleUrl: body.planetscaleUrl?.trim(),
      planetscaleHost: body.planetscaleHost?.trim(),
      planetscaleUsername: body.planetscaleUsername?.trim(),
      planetscalePassword: body.planetscalePassword?.trim(),
      tidbUrl: body.tidbUrl?.trim(),
      tidbHost: body.tidbHost?.trim(),
      tidbUsername: body.tidbUsername?.trim(),
      tidbPassword: body.tidbPassword?.trim(),
      tidbDatabase: body.tidbDatabase?.trim() || 'test',
      upstashUrl: body.upstashUrl?.trim(),
      upstashToken: body.upstashToken?.trim(),
    };
    try {
      const info = await testAndInitExternalDb(cfg);
      const saved = await setD1Setting(env, 'ext_db_config', JSON.stringify(cfg));
      return jsonRes({
        ok: true,
        provider,
        mode: provider === 'd1-http' ? 'cloudflare-d1-http' : provider,
        configSummary: buildEdgeSafeDbSummary(cfg),
        message: saved
          ? `${info.label}（已自动校验建表并保存配置）`
          : `${info.label}（测试已通过！当前 Pages 未绑定 D1/R2 配置容器，请在 Cloudflare Pages Secrets 设置对应环境变量以长期生效）`,
      });
    } catch (err: any) {
      return jsonRes({ error: `${dbProviderLabel(provider)} 验证失败: ${err?.message || '未知错误'}` }, 400);
    }
  }

  if (pathname === '/api/db/items' && method === 'GET') {
    const typeFilter = url.searchParams.get('type') || '';
    if (env.DB) {
      await ensureD1Schema(env);
      const stmt = typeFilter
        ? env.DB.prepare('SELECT * FROM media_assets WHERE type = ? ORDER BY updated_at DESC LIMIT 100').bind(typeFilter)
        : env.DB.prepare('SELECT * FROM media_assets ORDER BY updated_at DESC LIMIT 100').bind();
      const { results } = await stmt.all();
      return jsonRes({ mode: 'cloudflare-d1-binding', items: results });
    }
    if (extDb) {
      const items = await listExternalDbAssets(extDb, typeFilter);
      return jsonRes({ mode: extDb.provider, items });
    }
    return jsonRes({ mode: 'unconfigured', items: [] });
  }

  if (pathname === '/api/db/items' && method === 'POST') {
    const item = (await request.json()) as any;
    const now = new Date().toISOString();
    const id = item.id || `asset_${Date.now()}`;
    const contentData = item.contentData || '';
    const sizeBytes = item.sizeBytes ?? new TextEncoder().encode(contentData).length;
    if (env.DB) {
      await ensureD1Schema(env);
      await env.DB.prepare(
        `INSERT OR REPLACE INTO media_assets
         (id, type, name, mime_type, size_bytes, prompt, model_id, content_data, repo_path, storage_location, bucket_key, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          id,
          item.type || 'file',
          item.name || `asset-${Date.now()}`,
          item.mimeType || 'text/plain',
          sizeBytes,
          item.prompt || '',
          item.modelId || '',
          contentData,
          item.repoPath || '',
          item.storageLocation || 'd1',
          item.bucketKey || '',
          now,
          now
        )
        .run();
      return jsonRes({ ok: true, id, storageLocation: item.storageLocation || 'd1', updatedAt: now });
    }
    if (extDb) {
      await upsertExternalDbAsset(extDb, {
        id,
        type: item.type || 'file',
        name: item.name || `asset-${Date.now()}`,
        mime_type: item.mimeType || 'text/plain',
        size_bytes: sizeBytes,
        prompt: item.prompt || '',
        model_id: item.modelId || '',
        content_data: contentData,
        repo_path: item.repoPath || '',
        storage_location: item.storageLocation || extDb.provider,
        bucket_key: item.bucketKey || '',
        created_at: now,
        updated_at: now,
      });
      return jsonRes({ ok: true, id, storageLocation: item.storageLocation || extDb.provider, updatedAt: now });
    }
    return jsonRes({ error: '未绑定数据库 (env.DB 或多数据库环境变量)' }, 400);
  }

  if (pathname.startsWith('/api/db/items/') && method === 'DELETE') {
    const id = decodeURIComponent(pathname.slice('/api/db/items/'.length));
    if (env.DB) {
      await ensureD1Schema(env);
      await env.DB.prepare('DELETE FROM media_assets WHERE id = ?').bind(id).run();
      return jsonRes({ ok: true });
    }
    if (extDb) {
      await deleteExternalDbAsset(extDb, id);
      return jsonRes({ ok: true });
    }
    return jsonRes({ error: '未绑定数据库' }, 400);
  }

  // Storage Bucket (Native R2 env.BUCKET or S3/OSS/COS HTTP)
  if (pathname === '/api/bucket/status' && method === 'GET') {
    if (env.BUCKET) {
      try {
        const listed = await env.BUCKET.list({ limit: 100 });
        return jsonRes({
          configured: true,
          connected: true,
          mode: 'cf-r2-binding',
          bucketName: 'env.BUCKET (R2)',
          itemCount: listed.objects.length,
          label: 'Cloudflare R2 原生绑定已连通',
        });
      } catch (err: any) {
        return jsonRes({ configured: true, connected: false, mode: 'error', label: err?.message });
      }
    }
    const s3 = await resolveEdgeS3Config(env);
    if (s3) {
      try {
        const objs = await s3ListObjects(s3);
        return jsonRes({
          configured: true,
          connected: true,
          mode: 's3-http',
          bucketName: s3.bucket,
          itemCount: objs.length,
          label: `S3/OSS/COS 存储桶已连通 (${s3.bucket})`,
          configSummary: {
            endpoint: s3.endpoint,
            region: s3.region,
            bucket: s3.bucket,
            addressingStyle: s3.addressingStyle || 'path',
          },
        });
      } catch (err: any) {
        return jsonRes({
          configured: true,
          connected: false,
          mode: 'error',
          bucketName: s3.bucket,
          label: err?.message,
          configSummary: {
            endpoint: s3.endpoint,
            region: s3.region,
            bucket: s3.bucket,
            addressingStyle: s3.addressingStyle || 'path',
          },
        });
      }
    }
    return jsonRes({ configured: false, connected: false, mode: 'unconfigured', label: '未绑定存储桶 (env.BUCKET / S3)' });
  }

  if (pathname === '/api/bucket/config' && method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as {
      endpoint?: string;
      region?: string;
      bucket?: string;
      accessKeyId?: string;
      secretAccessKey?: string;
      addressingStyle?: 'path' | 'virtual';
      clear?: boolean;
    };
    if (body.clear) {
      await deleteD1Setting(env, 'ext_bucket_config');
      return jsonRes({ ok: true, message: '已清除存储桶配置' });
    }
    if (!body.endpoint || !body.bucket || !body.accessKeyId || !body.secretAccessKey) {
      return jsonRes({ error: '请填写完整的 Endpoint、Bucket 名称、Access Key ID 与 Secret Access Key' }, 400);
    }
    const cfg: S3Config = {
      endpoint: body.endpoint.trim(),
      region: (body.region || 'auto').trim(),
      bucket: body.bucket.trim(),
      accessKeyId: body.accessKeyId.trim(),
      secretAccessKey: body.secretAccessKey.trim(),
      ...(body.addressingStyle ? { addressingStyle: body.addressingStyle } : {}),
    };
    try {
      const objs = await s3ListObjects(cfg);
      const saved = await setD1Setting(env, 'ext_bucket_config', JSON.stringify(cfg));
      return jsonRes({
        ok: true,
        bucketName: cfg.bucket,
        itemCount: objs.length,
        message: saved
          ? `存储桶 ${cfg.bucket} 验证并绑定成功`
          : `存储桶 ${cfg.bucket} 测试连通！提示：在 Cloudflare Pages Secrets 设置 S3_* 变量可无容器持久化`,
      });
    } catch (err: any) {
      return jsonRes({ error: err?.message || '存储桶验证失败' }, 400);
    }
  }

  if (pathname === '/api/bucket/items' && method === 'GET') {
    if (env.BUCKET) {
      const listed = await env.BUCKET.list({ limit: 100 });
      return jsonRes({
        configured: true,
        items: listed.objects.map((o) => ({ key: o.key, size: o.size, lastModified: o.uploaded.toISOString() })),
      });
    }
    const s3 = await resolveEdgeS3Config(env);
    if (s3) return jsonRes({ configured: true, items: await s3ListObjects(s3), bucketName: s3.bucket });
    return jsonRes({ configured: false, items: [] });
  }

  if (pathname === '/api/bucket/upload' && method === 'POST') {
    const body = (await request.json()) as {
      name: string;
      mimeType?: string;
      contentData: string;
      type?: 'image' | 'file';
      prompt?: string;
      modelId?: string;
    };
    const safeName = (body.name || 'file').replace(/[^\w.\-\u4e00-\u9fff]/g, '_');
    const key = `bcai-assets/${Date.now()}-${safeName}`;
    const b64Match = body.contentData.match(/^data:([^;]+);base64,(.+)$/);
    const bytes = b64Match
      ? Uint8Array.from(atob(b64Match[2]), (c) => c.charCodeAt(0))
      : new TextEncoder().encode(body.contentData);
    if (env.BUCKET) {
      await env.BUCKET.put(key, bytes, { httpMetadata: { contentType: body.mimeType || 'application/octet-stream' } });
    } else {
      const s3 = await resolveEdgeS3Config(env);
      if (!s3) return jsonRes({ error: '未绑定对象存储桶' }, 400);
      await s3PutObject(s3, key, bytes, body.mimeType || 'application/octet-stream');
    }

    const now = new Date().toISOString();
    const recordId = `bkt_${Date.now()}`;
    const previewContent =
      (body.type === 'image' || !body.type) && body.contentData.length < 300000
        ? body.contentData
        : `[存储桶对象] ${key}`;
    const record = {
      id: recordId,
      type: (body.type || 'file') as 'image' | 'file',
      name: body.name || safeName,
      mime_type: body.mimeType || 'application/octet-stream',
      size_bytes: bytes.byteLength,
      prompt: body.prompt || '',
      model_id: body.modelId || '',
      content_data: previewContent,
      storage_location: 'bucket' as const,
      bucket_key: key,
      created_at: now,
      updated_at: now,
    };
    if (env.DB) {
      try {
        await ensureD1Schema(env);
        await env.DB.prepare(
          `INSERT OR REPLACE INTO media_assets
           (id, type, name, mime_type, size_bytes, prompt, model_id, content_data, repo_path, storage_location, bucket_key, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', 'bucket', ?, ?, ?)`
        )
          .bind(
            record.id,
            record.type,
            record.name,
            record.mime_type,
            record.size_bytes,
            record.prompt,
            record.model_id,
            record.content_data,
            record.bucket_key,
            now,
            now
          )
          .run();
      } catch {
        // ignore index failure
      }
    } else if (extDb) {
      try {
        await upsertExternalDbAsset(extDb, record);
      } catch {
        // ignore index failure
      }
    }
    return jsonRes({ ok: true, key, storageLocation: 'bucket', item: record });
  }

  if (pathname === '/api/bucket/download' && method === 'GET') {
    const key = url.searchParams.get('key') || '';
    if (!key) return jsonRes({ error: '缺少 key' }, 400);
    if (env.BUCKET) {
      const obj = await env.BUCKET.get(key);
      if (!obj) return jsonRes({ error: '对象不存在' }, 404);
      return new Response(await obj.arrayBuffer(), {
        headers: { 'content-type': obj.httpMetadata?.contentType || 'application/octet-stream' },
      });
    }
    const s3 = await resolveEdgeS3Config(env);
    if (!s3) return jsonRes({ error: '未绑定对象存储桶' }, 400);
    const obj = await s3GetObject(s3, key);
    const copy = new Uint8Array(obj.bytes.byteLength);
    copy.set(obj.bytes);
    return new Response(copy.buffer, { headers: { 'content-type': obj.contentType } });
  }

  if (pathname === '/api/bucket/items' && method === 'DELETE') {
    const key = url.searchParams.get('key') || '';
    if (!key) return jsonRes({ error: '缺少 key' }, 400);
    if (env.BUCKET) {
      await env.BUCKET.delete(key);
    } else {
      const s3 = await resolveEdgeS3Config(env);
      if (!s3) return jsonRes({ error: '未绑定对象存储桶' }, 400);
      await s3DeleteObject(s3, key);
    }
    if (env.DB) {
      try {
        await ensureD1Schema(env);
        await env.DB.prepare('DELETE FROM media_assets WHERE bucket_key = ?').bind(key).run();
      } catch {
        // ignore
      }
    } else if (extDb) {
      try {
        await deleteExternalDbAssetByBucketKey(extDb, key);
      } catch {
        // ignore
      }
    }
    return jsonRes({ ok: true });
  }

  // Conversation Sync
  if (pathname === '/api/sync/conversations' && method === 'POST') {
    const { conversations = [] } = (await request.json()) as { conversations?: any[] };
    const now = new Date().toISOString();
    let dbOk = false;
    let bucketOk = false;
    const targets: string[] = [];
    const errors: string[] = [];

    if (env.DB) {
      try {
        await ensureD1Schema(env);
        for (const c of conversations.slice(0, 80)) {
          await env.DB.prepare(
            `INSERT OR REPLACE INTO conversations
             (id, title, mode, model_id, provider_id, repo_full_name, repo_branch, status, messages_json, storage_location, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'd1', ?, ?)`
          )
            .bind(
              c.id,
              c.title || '未命名',
              c.mode || 'chat',
              c.modelId || '',
              c.providerId || '',
              c.repoFullName || '',
              c.repoBranch || '',
              c.status || 'active',
              JSON.stringify(c.messages || []),
              c.createdAt || now,
              c.updatedAt || now
            )
            .run();
        }
        dbOk = true;
        targets.push('d1');
      } catch (e: any) {
        errors.push(e?.message || 'D1 同步失败');
      }
    } else if (extDb) {
      try {
        await syncExternalDbConversations(extDb, conversations, now);
        dbOk = true;
        targets.push(extDb.provider);
      } catch (e: any) {
        errors.push(e?.message || '外部数据库同步失败');
      }
    }

    const s3 = await resolveEdgeS3Config(env);
    if (env.BUCKET) {
      try {
        await env.BUCKET.put('bcai-sync/conversations.json', JSON.stringify({ syncedAt: now, conversations }, null, 2));
        bucketOk = true;
        targets.push('bucket');
      } catch (e: any) {
        errors.push(e?.message || 'R2 同步失败');
      }
    } else if (s3) {
      try {
        await s3PutObject(s3, 'bcai-sync/conversations.json', JSON.stringify({ syncedAt: now, conversations }, null, 2), 'application/json');
        bucketOk = true;
        targets.push('bucket');
      } catch (e: any) {
        errors.push(e?.message || 'S3 同步失败');
      }
    }

    const ok = dbOk || bucketOk;
    if (!ok && errors.length === 0) {
      return jsonRes({ ok: false, error: '未绑定数据库或存储桶' }, 400);
    }
    return jsonRes({ ok, syncedAt: now, count: conversations.length, targets, errors }, ok ? 200 : 500);
  }

  if (pathname === '/api/sync/conversations' && method === 'GET') {
    if (env.DB) {
      await ensureD1Schema(env);
      const { results } = await env.DB.prepare('SELECT * FROM conversations ORDER BY updated_at DESC LIMIT 80').bind().all<any>();
      return jsonRes({
        ok: true,
        source: 'd1',
        conversations: results.map((r) => ({
          id: r.id,
          title: r.title,
          mode: r.mode,
          modelId: r.model_id,
          providerId: r.provider_id,
          repoFullName: r.repo_full_name,
          repoBranch: r.repo_branch,
          status: r.status,
          messages: r.messages_json ? JSON.parse(r.messages_json) : [],
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        })),
      });
    }
    if (extDb) {
      const conversations = await fetchExternalDbConversations(extDb);
      return jsonRes({ ok: true, source: extDb.provider, conversations });
    }
    if (env.BUCKET) {
      const obj = await env.BUCKET.get('bcai-sync/conversations.json');
      if (!obj) return jsonRes({ error: '存储桶尚无同步记录' }, 404);
      const parsed = JSON.parse(await obj.text());
      return jsonRes({ ok: true, source: 'bucket', conversations: parsed.conversations || [] });
    }
    const s3 = await resolveEdgeS3Config(env);
    if (s3) {
      try {
        const obj = await s3GetObject(s3, 'bcai-sync/conversations.json');
        const parsed = JSON.parse(new TextDecoder().decode(obj.bytes));
        return jsonRes({ ok: true, source: 'bucket', conversations: parsed.conversations || [] });
      } catch {
        return jsonRes({ error: '外部存储桶尚无同步记录' }, 404);
      }
    }
    return jsonRes({ error: '未绑定数据库或存储桶' }, 400);
  }

  // Git OAuth Config & Auth URL
  if (pathname === '/api/git/oauth-config' && method === 'GET') {
    const saved = await getEdgeGitOAuthConfig(env);
    const gh = await resolveEdgeGitOAuthCredentials(env, 'github');
    const gl = await resolveEdgeGitOAuthCredentials(env, 'gitlab');
    const ge = await resolveEdgeGitOAuthCredentials(env, 'gitee');
    return jsonRes({
      siteId: saved.siteId || '',
      github: { clientId: gh.clientId, configured: Boolean(gh.clientId && gh.clientSecret) },
      gitlab: { clientId: gl.clientId, hostUrl: gl.hostUrl, configured: Boolean(gl.clientId && gl.clientSecret) },
      gitee: { clientId: ge.clientId, configured: Boolean(ge.clientId && ge.clientSecret) },
    });
  }

  if (pathname === '/api/git/oauth-config' && method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as {
      siteId?: string;
      provider?: 'github' | 'gitlab' | 'gitee';
      clientId?: string;
      clientSecret?: string;
      hostUrl?: string;
    };
    if (!env.DB) {
      return jsonRes({ error: 'Edge 模式下保存站点 OAuth 配置需绑定 D1 (env.DB)，也可直接设置 GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET 环境变量。' }, 400);
    }
    const saved = await getEdgeGitOAuthConfig(env);
    if (typeof body.siteId === 'string') saved.siteId = body.siteId.trim();
    if (body.provider) {
      const prev = saved[body.provider] || {};
      saved[body.provider] = {
        clientId: typeof body.clientId === 'string' ? body.clientId.trim() : prev.clientId,
        clientSecret: body.clientSecret && body.clientSecret.trim() ? body.clientSecret.trim() : prev.clientSecret,
        ...(body.provider === 'gitlab' && body.hostUrl ? { hostUrl: body.hostUrl.trim().replace(/\/+$/, '') } : {}),
      };
    }
    await setD1Setting(env, 'git_oauth_config', JSON.stringify(saved));
    return jsonRes({ ok: true, siteId: saved.siteId || '', message: '已保存仓库站点 OAuth 应用与站点 ID 配置至 D1' });
  }

  if ((pathname === '/api/auth/git/url' || pathname === '/api/auth/github/url') && method === 'GET') {
    const provider = ((url.searchParams.get('provider') || 'github') as 'github' | 'gitlab' | 'gitee');
    const hostUrlParam = url.searchParams.get('hostUrl') || undefined;
    const creds = await resolveEdgeGitOAuthCredentials(env, provider, hostUrlParam);
    if (!creds.clientId || !creds.clientSecret) {
      return jsonRes({ error: `未配置 ${provider.toUpperCase()} OAuth Client ID / Secret。请在“连接仓库站点”区填写保存或改用 Token 连接。` }, 400);
    }
    const redirectUri = `${getAppUrl(request, env)}/auth/callback`;
    const state = await signEdgeState(
      { provider, hostUrl: creds.hostUrl, ts: Date.now() },
      getEdgeSecretSeed(env)
    );
    if (provider === 'github') {
      const params = new URLSearchParams({ client_id: creds.clientId, redirect_uri: redirectUri, scope: 'repo read:user', state });
      return jsonRes({ url: `https://github.com/login/oauth/authorize?${params.toString()}`, redirectUri });
    }
    if (provider === 'gitlab') {
      const params = new URLSearchParams({ client_id: creds.clientId, redirect_uri: redirectUri, response_type: 'code', scope: 'api read_user write_repository', state });
      return jsonRes({ url: `${creds.hostUrl}/oauth/authorize?${params.toString()}`, redirectUri });
    }
    const params = new URLSearchParams({ client_id: creds.clientId, redirect_uri: redirectUri, response_type: 'code', scope: 'user_info projects', state });
    return jsonRes({ url: `https://gitee.com/oauth/authorize?${params.toString()}`, redirectUri });
  }

  if (pathname === '/api/git/connect' && method === 'POST') {
    const { provider = 'github', token = '', hostUrl = 'https://gitlab.com' } = (await request.json().catch(() => ({}))) as any;
    const clean = String(token).trim();
    if (!clean) return jsonRes({ error: '请输入 Token' }, 400);
    if (provider === 'github') {
      const r = await fetch('https://api.github.com/user', { headers: { authorization: `Bearer ${clean}`, 'user-agent': 'bcai-workbench' } });
      if (!r.ok) return jsonRes({ error: `GitHub HTTP ${r.status}` }, 401);
      const user = await r.json();
      return new Response(JSON.stringify({ ok: true, provider, user }), {
        headers: {
          'content-type': 'application/json',
          'Set-Cookie': buildCookie('aimx_gh_token', clean),
        },
      });
    }
    if (provider === 'gitlab') {
      assertSafeExternalUrl(hostUrl);
      const r = await fetch(`${hostUrl.replace(/\/+$/, '')}/api/v4/user`, { headers: { 'PRIVATE-TOKEN': clean } });
      if (!r.ok) return jsonRes({ error: `GitLab HTTP ${r.status}` }, 401);
      const gl = (await r.json()) as any;
      return jsonRes({ ok: true, provider, user: { login: gl.username, name: gl.name, avatar_url: gl.avatar_url, provider: 'gitlab' } });
    }
    const r = await fetch(`https://gitee.com/api/v5/user?access_token=${encodeURIComponent(clean)}`);
    if (!r.ok) return jsonRes({ error: `Gitee HTTP ${r.status}` }, 401);
    const ge = (await r.json()) as any;
    return jsonRes({ ok: true, provider, user: { login: ge.login, name: ge.name, avatar_url: ge.avatar_url, provider: 'gitee' } });
  }

  if (pathname === '/api/git/status' && method === 'GET') {
    const provider = url.searchParams.get('provider') || 'github';
    const token = getEdgeGitToken(request, env, provider);
    if (!token) return jsonRes({ connected: false, provider });
    if (provider === 'github') {
      const r = await fetch('https://api.github.com/user', { headers: { authorization: `Bearer ${token}`, 'user-agent': 'bcai-workbench' } });
      if (!r.ok) return jsonRes({ connected: false, provider });
      return jsonRes({ connected: true, provider, user: await r.json() });
    }
    return jsonRes({ connected: true, provider });
  }

  // Connectors CRUD + Probe + Save Code in Edge
  if (pathname === '/api/connectors' && method === 'GET') {
    const raw = await getD1Setting(env, 'connectors_list');
    const items = raw ? JSON.parse(raw) : [];
    return jsonRes({ items });
  }

  if (pathname === '/api/connectors' && method === 'POST') {
    const item = (await request.json().catch(() => ({}))) as Record<string, any>;
    if (!item?.name || !item?.category) return jsonRes({ error: '请填写连接器名称与分类' }, 400);
    const raw = await getD1Setting(env, 'connectors_list');
    const items: any[] = raw ? JSON.parse(raw) : [];
    const next = { ...item, id: item.id || `conn_${Date.now()}`, updatedAt: new Date().toISOString() };
    const idx = items.findIndex((x) => x.id === next.id);
    if (idx >= 0) items[idx] = next;
    else items.unshift(next);
    await setD1Setting(env, 'connectors_list', JSON.stringify(items));
    return jsonRes({ ok: true, item: next });
  }

  if (pathname.startsWith('/api/connectors/') && method === 'DELETE') {
    const id = decodeURIComponent(pathname.slice('/api/connectors/'.length));
    const raw = await getD1Setting(env, 'connectors_list');
    const items: any[] = raw ? JSON.parse(raw) : [];
    await setD1Setting(env, 'connectors_list', JSON.stringify(items.filter((x) => x.id !== id)));
    return jsonRes({ ok: true });
  }

  if (pathname === '/api/connectors/probe' && method === 'POST') {
    const { presetKey = '', endpoint = '', usernameOrId = '', secretToken = '' } = (await request.json().catch(() => ({}))) as any;
    const start = Date.now();
    try {
      if (!endpoint && !secretToken) return jsonRes({ status: 'unconfigured', message: '未填写端点或认证令牌' });
      if (presetKey === 'resend') {
        const r = await fetch('https://api.resend.com/domains', { headers: { authorization: `Bearer ${secretToken}` } });
        return jsonRes({ status: r.ok ? 'connected' : 'error', latencyMs: Date.now() - start, message: r.ok ? 'Resend 邮件 API 连通正常' : `Resend HTTP ${r.status}` });
      }
      if (!endpoint) return jsonRes({ status: 'unconfigured', message: '请填写端点 URL' });
      assertSafeExternalUrl(endpoint);
      const headers: Record<string, string> = {};
      if (usernameOrId && secretToken && presetKey === 'webdav') {
        headers.authorization = `Basic ${btoa(`${usernameOrId}:${secretToken}`)}`;
      } else if (secretToken) {
        headers.authorization = `Bearer ${secretToken}`;
      }
      const target = presetKey === 'alist' ? `${String(endpoint).replace(/\/+$/, '')}/api/public/settings` : endpoint;
      const r = await fetch(target, { method: presetKey === 'webdav' ? 'OPTIONS' : 'GET', headers });
      return jsonRes({ status: r.ok || r.status === 207 || r.status === 204 ? 'connected' : 'error', latencyMs: Date.now() - start, message: `HTTP ${r.status}` });
    } catch (e: any) {
      return jsonRes({ status: 'error', latencyMs: Date.now() - start, message: e?.message || '探测失败' });
    }
  }

  if (pathname === '/api/connectors/save-code' && method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as {
      connectorId: string;
      filename?: string;
      targetDir?: string;
      code?: string;
      lang?: string;
      files?: Array<{ path: string; code: string; lang?: string }>;
      zipBase64?: string;
      zipFilename?: string;
      recipientEmail?: string;
      subject?: string;
      conversationTitle?: string;
      connector?: Record<string, any>;
    };

    const sanitizeRelPath = (rawPath: string): string => {
      const segs = String(rawPath || '')
        .replace(/\\/g, '/')
        .split('/')
        .map((s) => s.replace(/[:*?"<>|]/g, '_').trim())
        .filter((s) => s && s !== '.' && s !== '..');
      return segs.join('/') || `file-${Date.now()}.txt`;
    };

    const normalizedFiles =
      Array.isArray(body.files) && body.files.length > 0
        ? body.files
            .filter((f) => f && typeof f.code === 'string')
            .slice(0, 60)
            .map((f) => ({ path: sanitizeRelPath(f.path), code: f.code, lang: f.lang || 'text' }))
        : body.code
        ? [{ path: sanitizeRelPath(body.filename || `bcai-snippet-${Date.now()}.txt`), code: body.code, lang: body.lang || 'text' }]
        : [];

    if (!body.connectorId || (normalizedFiles.length === 0 && !body.zipBase64)) {
      return jsonRes({ error: '缺少 connectorId 或项目代码/压缩包内容' }, 400);
    }

    const raw = await getD1Setting(env, 'connectors_list');
    const items: any[] = raw ? JSON.parse(raw) : [];
    const conn = items.find((c) => c.id === body.connectorId) || body.connector;
    if (!conn) return jsonRes({ error: '未找到对应的已连接连接器' }, 404);

    const cleanFile = normalizedFiles[0]?.path.split('/').pop() || (body.filename || `bcai-snippet-${Date.now()}.txt`).replace(/[/\\:*?"<>|]/g, '_');
    const baseDir = String(body.targetDir || conn.extraConfig || 'bcai-code')
      .split('/')
      .map((s) => s.trim())
      .filter((s) => s && s !== '.' && s !== '..')
      .join('/');
    const joinRel = (p: string) => (baseDir ? `${baseDir}/${p}` : p);
    const firstRelPath = joinRel(normalizedFiles[0]?.path || cleanFile);
    const safeZipName = sanitizeRelPath(body.zipFilename || `bcai-project-${Date.now().toString().slice(-6)}.zip`).split('/').pop() || 'bcai-project.zip';
    const base64ToBytes = (b64: string): Uint8Array => {
      const bin = atob(b64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    };
    const utf8ToBase64 = (str: string): string => {
      const bytes = new TextEncoder().encode(str);
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      return btoa(bin);
    };

    try {
      if (conn.presetKey === 'webdav') {
        assertSafeExternalUrl(conn.endpoint);
        const baseUrl = String(conn.endpoint).replace(/\/+$/, '');
        const authHeaders: Record<string, string> = {};
        if (conn.usernameOrId && conn.secretToken) {
          authHeaders.authorization = `Basic ${btoa(`${conn.usernameOrId}:${conn.secretToken}`)}`;
        } else if (conn.secretToken) {
          authHeaders.authorization = `Bearer ${conn.secretToken}`;
        }
        const ensuredDirs = new Set<string>();
        const ensureParent = async (rel: string) => {
          const parts = rel.split('/');
          parts.pop();
          let acc = '';
          for (const part of parts) {
            acc = acc ? `${acc}/${part}` : part;
            if (ensuredDirs.has(acc)) continue;
            ensuredDirs.add(acc);
            await fetch(`${baseUrl}/${acc.split('/').map(encodeURIComponent).join('/')}/`, {
              method: 'MKCOL',
              headers: authHeaders,
            }).catch(() => undefined);
          }
        };
        const uploaded: string[] = [];
        for (const f of normalizedFiles) {
          const rel = joinRel(f.path);
          await ensureParent(rel);
          const putUrl = `${baseUrl}/${rel.split('/').map(encodeURIComponent).join('/')}`;
          const r = await fetch(putUrl, {
            method: 'PUT',
            headers: { ...authHeaders, 'content-type': 'text/plain; charset=utf-8' },
            body: f.code,
          });
          if (!r.ok && r.status !== 201 && r.status !== 204) throw new Error(`WebDAV HTTP ${r.status}`);
          uploaded.push(`/${rel}`);
        }
        if (body.zipBase64) {
          const zipRel = joinRel(safeZipName);
          await ensureParent(zipRel);
          const putUrl = `${baseUrl}/${zipRel.split('/').map(encodeURIComponent).join('/')}`;
          const zipBytes = base64ToBytes(body.zipBase64);
          const r = await fetch(putUrl, {
            method: 'PUT',
            headers: { ...authHeaders, 'content-type': 'application/zip' },
            body: zipBytes.buffer.slice(zipBytes.byteOffset, zipBytes.byteOffset + zipBytes.byteLength) as ArrayBuffer,
          });
          if (!r.ok && r.status !== 201 && r.status !== 204) throw new Error(`WebDAV ZIP HTTP ${r.status}`);
          uploaded.push(`/${zipRel}`);
        }
        return jsonRes({
          ok: true,
          connectorName: conn.name,
          targetPath: uploaded[0] || `/${firstRelPath}`,
          uploadedPaths: uploaded,
          message: uploaded.length > 1 ? `已将 ${uploaded.length} 项写入 WebDAV：/${baseDir}` : `已写入 WebDAV：${uploaded[0]}`,
        });
      }

      if (conn.presetKey === 'alist') {
        assertSafeExternalUrl(conn.endpoint);
        const putUrl = `${String(conn.endpoint).replace(/\/+$/, '')}/api/fs/put`;
        const uploaded: string[] = [];
        for (const f of normalizedFiles) {
          const rel = joinRel(f.path);
          const headers: Record<string, string> = {
            'content-type': 'text/plain; charset=utf-8',
            'file-path': encodeURIComponent(`/${rel}`),
          };
          if (conn.secretToken) headers.authorization = conn.secretToken;
          const r = await fetch(putUrl, { method: 'PUT', headers, body: f.code });
          if (!r.ok) throw new Error(`Alist HTTP ${r.status}`);
          uploaded.push(`/${rel}`);
        }
        if (body.zipBase64) {
          const zipRel = joinRel(safeZipName);
          const headers: Record<string, string> = {
            'content-type': 'application/zip',
            'file-path': encodeURIComponent(`/${zipRel}`),
          };
          if (conn.secretToken) headers.authorization = conn.secretToken;
          const zipBytes = base64ToBytes(body.zipBase64);
          const r = await fetch(putUrl, {
            method: 'PUT',
            headers,
            body: zipBytes.buffer.slice(zipBytes.byteOffset, zipBytes.byteOffset + zipBytes.byteLength) as ArrayBuffer,
          });
          if (!r.ok) throw new Error(`Alist ZIP HTTP ${r.status}`);
          uploaded.push(`/${zipRel}`);
        }
        return jsonRes({
          ok: true,
          connectorName: conn.name,
          targetPath: uploaded[0] || `/${firstRelPath}`,
          uploadedPaths: uploaded,
          message: uploaded.length > 1 ? `已将 ${uploaded.length} 项存入 Alist 网盘：/${baseDir}` : `已存入 Alist 网盘：${uploaded[0]}`,
        });
      }

      if (conn.presetKey === 'onedrive') {
        if (!conn.secretToken) throw new Error('OneDrive 连接器缺少 OAuth Token');
        const uploaded: string[] = [];
        for (const f of normalizedFiles) {
          const rel = joinRel(f.path);
          const putUrl = `https://graph.microsoft.com/v1.0/me/drive/root:/${rel.split('/').map(encodeURIComponent).join('/')}:/content`;
          const r = await fetch(putUrl, {
            method: 'PUT',
            headers: { authorization: `Bearer ${conn.secretToken}`, 'content-type': 'text/plain; charset=utf-8' },
            body: f.code,
          });
          if (!r.ok) throw new Error(`OneDrive HTTP ${r.status}`);
          uploaded.push(`/${rel}`);
        }
        return jsonRes({
          ok: true,
          connectorName: conn.name,
          targetPath: uploaded[0] || `/${firstRelPath}`,
          uploadedPaths: uploaded,
          message: uploaded.length > 1 ? `已将 ${uploaded.length} 项存入 OneDrive：/${baseDir}` : `已存入 OneDrive：${uploaded[0]}`,
        });
      }

      if (conn.presetKey === 'resend') {
        const toAddr = (body.recipientEmail || conn.extraConfig || conn.usernameOrId || '').trim();
        if (!conn.usernameOrId || !conn.secretToken || !toAddr) {
          throw new Error('Resend 邮件连接器需配置发件人邮箱、API Key 及收件邮箱');
        }
        const attachments = body.zipBase64
          ? [{ filename: safeZipName, content: body.zipBase64 }]
          : normalizedFiles.slice(0, 10).map((f) => ({ filename: f.path.replace(/\//g, '__'), content: utf8ToBase64(f.code) }));
        const fileListText = normalizedFiles.map((f, i) => `${i + 1}. ${f.path} (${f.code.split('\n').length} 行)`).join('\n');
        const mailSubject =
          (body.subject || '').trim() ||
          (normalizedFiles.length > 1
            ? `[BCAI 项目归档] ${body.conversationTitle || safeZipName} (${normalizedFiles.length} 个文件)`
            : `[BCAI 代码归档] ${cleanFile}`);
        const textBody =
          normalizedFiles.length === 1 && !body.zipBase64
            ? `会话：${body.conversationTitle || 'BCAI 工作台'}\n文件：${normalizedFiles[0].path}\n\n${normalizedFiles[0].code}`
            : `会话：${body.conversationTitle || 'BCAI 工作台'}\n共包含 ${normalizedFiles.length} 个代码文件：\n\n${fileListText}`;
        const r = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { authorization: `Bearer ${conn.secretToken}`, 'content-type': 'application/json' },
          body: JSON.stringify({ from: conn.usernameOrId, to: [toAddr], subject: mailSubject, text: textBody, attachments }),
        });
        if (!r.ok) throw new Error(`Resend HTTP ${r.status}`);
        return jsonRes({
          ok: true,
          connectorName: conn.name,
          targetPath: toAddr,
          message: `已通过 Resend 发送邮件至 ${toAddr}（含 ${body.zipBase64 ? safeZipName : `${normalizedFiles.length} 个文件`}）`,
        });
      }

      assertSafeExternalUrl(conn.endpoint);
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (conn.secretToken) headers.authorization = `Bearer ${conn.secretToken}`;
      const r = await fetch(conn.endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          event: normalizedFiles.length > 1 || body.zipBase64 ? 'bcai.save_project' : 'bcai.save_code',
          filename: cleanFile,
          path: firstRelPath,
          targetDir: baseDir,
          lang: body.lang || 'text',
          code: normalizedFiles[0]?.code || body.code || '',
          filesCount: normalizedFiles.length,
          files: normalizedFiles,
          ...(body.zipBase64 ? { zipFilename: safeZipName, zipBase64: body.zipBase64 } : {}),
          conversationTitle: body.conversationTitle || '',
          savedAt: new Date().toISOString(),
        }),
      });
      if (!r.ok) throw new Error(`连接器返回 HTTP ${r.status}`);
      return jsonRes({
        ok: true,
        connectorName: conn.name,
        targetPath: firstRelPath,
        message: normalizedFiles.length > 1 ? `已将 ${normalizedFiles.length} 个项目文件推送到连接器「${conn.name}」` : `已推送代码到连接器「${conn.name}」`,
      });
    } catch (e: any) {
      return jsonRes({ error: e?.message || '存入连接器失败' }, 400);
    }
  }

  return jsonRes({ error: `Not found: ${pathname}` }, 404);
}
