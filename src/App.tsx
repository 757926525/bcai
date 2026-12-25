import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Code2,
  Database,
  Download,
  FolderGit2,
  Image as ImageIcon,
  Info,
  Laptop,
  Lock,
  Menu,
  MessageSquare,
  Moon,
  Palette,
  Plug,
  Plus,
  Rocket,
  Settings,
  ShieldCheck,
  Smartphone,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { AuthPlanModal } from './components/AuthPlanModal';
import { ChatWorkspace } from './components/ChatWorkspace';
import { ConnectorsWorkspace } from './components/ConnectorsWorkspace';
import { ConversationExportModal } from './components/ConversationExportModal';
import { DatabaseDrawer } from './components/DatabaseDrawer';
import { DeployModal } from './components/DeployModal';
import { GitHubWorkspace } from './components/GitHubWorkspace';
import { ImageWorkspace, SaveImageResult } from './components/ImageWorkspace';
import { ModelLimitModal } from './components/ModelLimitModal';
import { ModelSelectorPopover } from './components/ModelSelectorPopover';
import { RepoPendingSavePayload, RepoSaveConfirmModal } from './components/RepoSaveConfirmModal';
import { SettingsModal } from './components/SettingsModal';
import { ProjectWritePhase } from './components/StatusIndicator';
import {
  DEFAULT_FREE_EXTENDED_MODELS,
  DEFAULT_PROVIDERS,
  ORIGINAL_WORKBENCH_MODELS,
  SYSTEM_PROMPTS,
} from './data/models';
import { probeProviderConnection, streamChatCompletion, StreamHttpError } from './services/streaming';
import {
  BucketStatusInfo,
  ChatAttachment,
  CodingFeaturesConfig,
  ConnectorItem,
  Conversation,
  DbStatusInfo,
  ExternalProvider,
  GeneratedImageCard,
  GitProviderType,
  GitRepo,
  GitUser,
  LayoutMode,
  ModelOption,
  ProviderStatusInfo,
  PublicConfig,
  RepoInspectionSummary,
  SavedAsset,
  SelectableAlertModel,
  SyncStatusInfo,
  ThemeId,
  WorkspaceMode,
} from './types';
import {
  analyzeProjectCompleteness,
  buildCleanContinuationTail,
  hasUnclosedCodeFence,
  hasUnclosedThinkBlock,
  suggestCodeFilename,
  trimContinuationPrefix,
} from './utils/codeBlocks';
import { createProjectZipBase64, ProjectFileEntry } from './utils/deployBundle';
import { formatTimeShort, loadLocalJson, saveLocalJson, uid } from './utils/format';
import { classifyLimitError, ModelLimitAlert, pickFallbackChatModel } from './utils/limitAlerts';

const LS_CONVS = 'bcai.convs.v3';
const LS_ACTIVE = 'bcai.active.v3';
const LS_PROVIDERS = 'bcai.providers.v3';
const LS_SETTINGS = 'bcai.settings.v3';
const LS_GIT = 'bcai.git.v3';
const LS_THEME_DARK = 'bcai.dark.v3';
const LS_THEME_ID = 'bcai.themeId.v3';
const LS_LAYOUT_MODE = 'bcai.layoutMode.v3';
const LS_TARGET_REPO = 'bcai.targetRepo.v3';
const LS_AUTO_CONTINUE = 'bcai.autoContinue.v1';
const LS_CODING_FEATURES = 'bcai.codingFeatures.v1';

const DEFAULT_CODING_FEATURES: CodingFeaturesConfig = {
  preWritePlanAsk: true,
  autoCollapseCode: true,
  changeReport: true,
  inspectRepoOnConnect: true,
  confirmBeforeRepoSave: true,
};

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result || ''));
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

function parseRepoSlug(urlOrSlug: string): string {
  const clean = (urlOrSlug || '').trim().replace(/\/+$/, '');
  if (!clean) return '757926525/bcai';
  try {
    const u = new URL(clean);
    return u.pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '') || '757926525/bcai';
  } catch {
    return clean.replace(/^\/+|\/+$/g, '') || '757926525/bcai';
  }
}

function pickBestDefaultModel(
  targetMode: 'chat' | 'code' | 'repo',
  cfg: PublicConfig | null,
  providerList: ExternalProvider[]
): { modelId: string; providerId: string } {
  const customWorkers = providerList.find((p) => p.id === 'builtin-workers-ai');
  if (cfg?.envProviders.workersAi || (customWorkers?.accountId && customWorkers?.apiKey)) {
    return {
      modelId:
        targetMode === 'code' || targetMode === 'repo'
          ? '@cf/qwen/qwen2.5-coder-32b-instruct'
          : '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      providerId: 'builtin-workers-ai',
    };
  }
  const customGemini = providerList.find((p) => p.id === 'builtin-gemini');
  if (cfg?.envProviders.gemini || customGemini?.apiKey) {
    return { modelId: 'gemini-3.1-flash-lite', providerId: 'builtin-gemini' };
  }
  const customDeepSeek = providerList.find((p) => p.id === 'builtin-deepseek');
  if (cfg?.envProviders.deepseek || customDeepSeek?.apiKey) {
    return { modelId: 'deepseek-chat', providerId: 'builtin-deepseek' };
  }
  const customGroq = providerList.find((p) => p.id === 'builtin-groq');
  if (cfg?.envProviders.groq || customGroq?.apiKey) {
    return { modelId: 'llama-3.3-70b-versatile', providerId: 'builtin-groq' };
  }
  const customOr = providerList.find((p) => p.id === 'builtin-openrouter');
  if (cfg?.envProviders.openrouter || customOr?.apiKey) {
    return {
      modelId: targetMode === 'code' || targetMode === 'repo' ? 'qwen/qwen3-235b-a22b:free' : 'meta-llama/llama-3.3-70b-instruct:free',
      providerId: 'builtin-openrouter',
    };
  }
  if (cfg?.envProviders.openai && cfg.envProviders.openaiModels.length > 0) {
    return { modelId: cfg.envProviders.openaiModels[0], providerId: 'builtin-env-openai' };
  }
  const anyCustom = providerList.find((p) => p.enabled && p.apiKey?.trim() && p.models.length > 0);
  if (anyCustom) {
    return { modelId: anyCustom.models[0], providerId: anyCustom.id };
  }
  return {
    modelId:
      targetMode === 'code' || targetMode === 'repo'
        ? '@cf/qwen/qwen2.5-coder-32b-instruct'
        : '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    providerId: 'builtin-workers-ai',
  };
}

function createInitialConversation(
  mode: 'chat' | 'code' | 'repo' = 'code',
  repoFullName?: string,
  repoBranch?: string,
  preferred?: { modelId: string; providerId: string }
): Conversation {
  const now = new Date().toISOString();
  return {
    id: uid(),
    title: mode === 'repo' ? `仓库对话: ${repoFullName || '757926525/bcai'}` : mode === 'code' ? '新编程会话' : '新对话',
    mode,
    modelId:
      preferred?.modelId ||
      (mode === 'code' || mode === 'repo'
        ? '@cf/qwen/qwen2.5-coder-32b-instruct'
        : '@cf/meta/llama-3.3-70b-instruct-fp8-fast'),
    providerId: preferred?.providerId || 'builtin-workers-ai',
    repoFullName: mode === 'repo' ? repoFullName || '757926525/bcai' : undefined,
    repoBranch: mode === 'repo' ? repoBranch || 'main' : undefined,
    status: 'active',
    messages: [],
    createdAt: now,
    updatedAt: now,
  };
}

export default function App() {
  const [dark, setDark] = useState<boolean>(() => {
    const saved = loadLocalJson<string | null>(LS_THEME_DARK, null);
    if (saved) return saved === 'dark';
    return typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  });

  const [themeId, setThemeId] = useState<ThemeId>(() => loadLocalJson<ThemeId>(LS_THEME_ID, 'cf-native'));
  const [layoutMode, setLayoutMode] = useState<LayoutMode>(() => loadLocalJson<LayoutMode>(LS_LAYOUT_MODE, 'auto'));
  const [windowWidth, setWindowWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1280
  );

  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const isMobileLayout = useMemo(() => {
    if (layoutMode === 'mobile') return true;
    if (layoutMode === 'desktop') return false;
    return windowWidth < 768;
  }, [layoutMode, windowWidth]);

  useEffect(() => {
    const root = document.documentElement;
    if (dark) root.classList.add('dark');
    else root.classList.remove('dark');
    saveLocalJson(LS_THEME_DARK, dark ? 'dark' : 'light');
  }, [dark]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', themeId);
    saveLocalJson(LS_THEME_ID, themeId);
  }, [themeId]);

  useEffect(() => {
    saveLocalJson(LS_LAYOUT_MODE, layoutMode);
  }, [layoutMode]);

  // Admin Session (HttpOnly/Partitioned cookie primary + synchronous in-memory ref fallback, never persisted in localStorage)
  const adminTokenRef = useRef<string>('');
  const [adminToken, setAdminToken] = useState<string>('');
  const [isAdmin, setIsAdmin] = useState<boolean>(false);
  const [authChecked, setAuthChecked] = useState<boolean>(false);

  const syncAdminToken = useCallback((token: string) => {
    adminTokenRef.current = token;
    setAdminToken(token);
  }, []);

  useEffect(() => {
    try {
      localStorage.removeItem('bcai.adminToken.v3');
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const origFetch = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('/api/')) {
        const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined));
        if (!headers.has('x-requested-with')) {
          headers.set('X-Requested-With', 'XMLHttpRequest');
        }
        const activeToken = adminTokenRef.current || adminToken;
        if (activeToken && !headers.has('x-admin-token')) {
          headers.set('x-admin-token', activeToken);
        }
        return origFetch(input, { ...init, headers });
      }
      return origFetch(input, init);
    };
    return () => {
      window.fetch = origFetch;
    };
  }, [adminToken]);

  const [mode, setMode] = useState<WorkspaceMode>('code');
  const [repoSubView, setRepoSubView] = useState<'browser' | 'chat'>('browser');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [chatTopInfoExpanded, setChatTopInfoExpanded] = useState<boolean>(() =>
    typeof window === 'undefined' || window.innerWidth >= 768
  );

  const [conversations, setConversations] = useState<Conversation[]>(() => {
    const saved = loadLocalJson<Conversation[]>(LS_CONVS, []);
    if (saved.length === 0) return [createInitialConversation('code')];
    return saved.map((c) =>
      c.modelId === 'gemini-2.5-flash' ? { ...c, modelId: 'gemini-3.1-flash-lite' } : c
    );
  });
  const conversationsRef = useRef<Conversation[]>(conversations);
  conversationsRef.current = conversations;
  const [activeId, setActiveId] = useState<string>(() => loadLocalJson<string>(LS_ACTIVE, ''));

  const activeConv = useMemo(() => {
    const found = conversations.find((c) => c.id === activeId);
    return found || conversations[0];
  }, [conversations, activeId]);

  useEffect(() => {
    if (activeConv) saveLocalJson(LS_ACTIVE, activeConv.id);
  }, [activeConv]);

  // Settings & Plan state
  const [settings, setSettings] = useState<{
    temperature: number;
    plan: 'free' | 'cloudflare' | 'pro-api';
  }>(() =>
    loadLocalJson(LS_SETTINGS, {
      temperature: 0.7,
      plan: 'free',
    })
  );

  useEffect(() => {
    saveLocalJson(LS_SETTINGS, settings);
  }, [settings]);

  const [publicConfig, setPublicConfig] = useState<PublicConfig | null>(null);

  // Target Repo URL (default https://github.com/757926525/bcai, customizable & saveable)
  const [targetRepoUrl, setTargetRepoUrl] = useState<string>(() =>
    loadLocalJson<string>(LS_TARGET_REPO, 'https://github.com/757926525/bcai')
  );

  useEffect(() => {
    saveLocalJson(LS_TARGET_REPO, targetRepoUrl);
  }, [targetRepoUrl]);

  // Providers & Real Statuses
  const [providers, setProviders] = useState<ExternalProvider[]>(() => {
    const saved = loadLocalJson<ExternalProvider[]>(LS_PROVIDERS, []);
    if (saved.length === 0) return DEFAULT_PROVIDERS;
    return saved.map((p) => {
      if (p.id === 'builtin-gemini') {
        const cleaned = p.models.filter((m) => m !== 'gemini-2.5-flash');
        if (!cleaned.includes('gemini-4-hydrogen')) cleaned.unshift('gemini-4-hydrogen');
        if (!cleaned.includes('gemini-3.1-flash-lite')) cleaned.push('gemini-3.1-flash-lite');
        return { ...p, models: cleaned };
      }
      return p;
    });
  });

  const providersRef = useRef<ExternalProvider[]>(providers);
  providersRef.current = providers;

  useEffect(() => {
    saveLocalJson(LS_PROVIDERS, providers);
  }, [providers]);

  const [providerStatuses, setProviderStatuses] = useState<Record<string, ProviderStatusInfo>>({});
  const [probingAll, setProbingAll] = useState(false);

  // DB / Bucket / Sync Real Statuses
  const [dbStatus, setDbStatus] = useState<DbStatusInfo>({
    mode: 'local-json',
    connected: false,
    d1Bound: false,
    label: '待检测',
  });
  const [bucketStatus, setBucketStatus] = useState<BucketStatusInfo>({
    configured: false,
    connected: false,
    mode: 'unconfigured',
    label: '未连接存储桶',
  });
  const [syncStatus, setSyncStatus] = useState<SyncStatusInfo>({
    status: 'idle',
    message: '尚未云端同步',
  });

  // Multi-Git state (GitHub, GitLab, Gitee)
  const [gitState, setGitState] = useState<{
    provider: GitProviderType;
    hostUrl: string;
    user: GitUser | null;
    token: string;
    repo: string;
    branch: string;
  }>(() =>
    loadLocalJson(LS_GIT, {
      provider: 'github',
      hostUrl: 'https://github.com',
      user: null,
      token: '',
      repo: '757926525/bcai',
      branch: 'main',
    })
  );

  useEffect(() => {
    saveLocalJson(LS_GIT, gitState);
  }, [gitState]);

  // Modals & Drawers
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'providers' | 'guides' | 'appearance'>('appearance');
  const [dbDrawerOpen, setDbDrawerOpen] = useState(false);
  const [deployModalOpen, setDeployModalOpen] = useState(false);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [pendingRepoCode, setPendingRepoCode] = useState<{ code: string; lang: string; filename?: string } | null>(null);
  const [pendingRepoSaveModal, setPendingRepoSaveModal] = useState<RepoPendingSavePayload | null>(null);
  const [savingRepoFiles, setSavingRepoFiles] = useState(false);
  const [gitRepos, setGitRepos] = useState<GitRepo[]>([]);
  const [connectors, setConnectors] = useState<ConnectorItem[]>([]);
  const [gatePw, setGatePw] = useState('');
  const [gateErr, setGateErr] = useState('');
  const [gateLoading, setGateLoading] = useState(false);
  const [toastMsg, setToastMsg] = useState<string>('');

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg((prev) => (prev === msg ? '' : prev)), 3200);
  }, []);

  // Streaming & Project Status Light control
  const [isStreaming, setIsStreaming] = useState(false);
  const [writePhase, setWritePhase] = useState<ProjectWritePhase>('idle');
  const [activeStreamModel, setActiveStreamModel] = useState<string>('');
  const [streamStartedAt, setStreamStartedAt] = useState<number | null>(null);
  const [autoContinue, setAutoContinue] = useState<boolean>(() => loadLocalJson<boolean>(LS_AUTO_CONTINUE, true));
  const [codingFeatures, setCodingFeatures] = useState<CodingFeaturesConfig>(() => ({
    ...DEFAULT_CODING_FEATURES,
    ...loadLocalJson<Partial<CodingFeaturesConfig>>(LS_CODING_FEATURES, {}),
  }));
  const [autoContinueRound, setAutoContinueRound] = useState<number>(0);
  const [completenessDetail, setCompletenessDetail] = useState<string>('');
  const [limitAlertState, setLimitAlertState] = useState<{
    alert: ModelLimitAlert;
    selectableModels?: SelectableAlertModel[];
    onRetry?: () => void;
    onContinuePartial?: () => void;
    onSwitchModel?: (modelId: string, providerId?: string) => void;
  } | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    saveLocalJson(LS_AUTO_CONTINUE, autoContinue);
  }, [autoContinue]);

  useEffect(() => {
    saveLocalJson(LS_CODING_FEATURES, codingFeatures);
  }, [codingFeatures]);

  // Debounce localStorage writes while streaming at high token throughput; flush immediately when idle
  useEffect(() => {
    if (!isStreaming) {
      saveLocalJson(LS_CONVS, conversations);
      return;
    }
    const timer = setTimeout(() => {
      saveLocalJson(LS_CONVS, conversations);
    }, 600);
    return () => clearTimeout(timer);
  }, [conversations, isStreaming]);

  useEffect(() => {
    if (!isStreaming) {
      setWritePhase('idle');
      setAutoContinueRound(0);
      setCompletenessDetail('');
      setActiveStreamModel('');
      setStreamStartedAt(null);
    }
    // Only reset status lights when switching conversations, NOT when stream finishes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  const refreshConnectors = useCallback(async () => {
    if (!isAdmin) {
      setConnectors([]);
      return;
    }
    try {
      const res = await fetch('/api/connectors');
      if (res.ok) {
        const data = (await res.json()) as { items?: ConnectorItem[] };
        setConnectors(data.items || []);
      }
    } catch {
      // ignore
    }
  }, [isAdmin]);

  const refreshStorageStatuses = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const [dRes, bRes] = await Promise.all([fetch('/api/db/status'), fetch('/api/bucket/status')]);
      if (dRes.ok) {
        setDbStatus((await dRes.json()) as DbStatusInfo);
      }
      if (bRes.ok) {
        setBucketStatus((await bRes.json()) as BucketStatusInfo);
      }
    } catch {
      // ignore
    }
  }, [isAdmin]);

  const loadConfigAndAuth = useCallback(async (tokenOverride?: string) => {
    try {
      const initHeaders: Record<string, string> = {};
      if (tokenOverride) initHeaders['x-admin-token'] = tokenOverride;
      const res = await fetch('/api/config/public', tokenOverride ? { headers: initHeaders } : undefined);
      if (res.ok) {
        const cfg = (await res.json()) as PublicConfig;
        setPublicConfig(cfg);
        setIsAdmin(Boolean(cfg.isAdmin));
        if (!loadLocalJson<string | null>(LS_TARGET_REPO, null) && cfg.defaultTargetRepoUrl) {
          setTargetRepoUrl(cfg.defaultTargetRepoUrl);
        }
        if (cfg.envProviders.openai && cfg.envProviders.openaiModels.length > 0) {
          setProviders((prev) => {
            if (prev.some((p) => p.id === 'builtin-env-openai')) return prev;
            return [
              ...prev,
              {
                id: 'builtin-env-openai',
                name: '环境变量 OpenAI 兼容端点',
                providerType: 'openai-compatible',
                source: 'env',
                baseUrl: cfg.envProviders.openaiBaseUrl,
                apiKey: '',
                models: cfg.envProviders.openaiModels,
                directStream: false,
                isFreeTier: true,
                quotaNote: '后端环境变量注入',
                enabled: true,
              },
            ];
          });
        }

        // Auto-select an active configured model for empty initial conversations if Workers AI is unconfigured
        if (!cfg.envProviders.workersAi) {
          const currentProviders = providersRef.current;
          setConversations((prev) =>
            prev.map((c) => {
              if (c.messages.length === 0 && c.providerId === 'builtin-workers-ai') {
                const best = pickBestDefaultModel(c.mode, cfg, currentProviders);
                if (best.providerId !== 'builtin-workers-ai') {
                  return { ...c, modelId: best.modelId, providerId: best.providerId };
                }
              }
              return c;
            })
          );
        }
      }
    } catch {
      // ignore
    } finally {
      setAuthChecked(true);
    }
  }, []);

  useEffect(() => {
    loadConfigAndAuth();
  }, [loadConfigAndAuth]);

  useEffect(() => {
    if (!isAdmin) {
      if (mode === 'repo' || mode === 'connectors') {
        setMode('code');
      }
      return;
    }
    refreshStorageStatuses();
    refreshConnectors();
    (async () => {
      try {
        const headers: Record<string, string> = {};
        if (gitState.token) {
          headers['x-git-token'] = gitState.token;
          if (gitState.provider === 'github') headers['x-github-token'] = gitState.token;
        }
        const r = await fetch(
          `/api/git/status?provider=${gitState.provider}&hostUrl=${encodeURIComponent(gitState.hostUrl)}`,
          { headers }
        );
        if (r.ok) {
          const d = (await r.json()) as { connected: boolean; user?: GitUser };
          if (d.connected && d.user) {
            setGitState((prev) => ({ ...prev, user: d.user || prev.user }));
          }
        }
        if (gitState.user || gitState.token) {
          const rr = await fetch(
            `/api/git/repos?provider=${gitState.provider}&hostUrl=${encodeURIComponent(gitState.hostUrl)}`,
            { headers }
          );
          if (rr.ok) {
            const rd = (await rr.json()) as { repos?: GitRepo[] };
            if (Array.isArray(rd.repos)) setGitRepos(rd.repos);
          }
        }
      } catch {
        // ignore
      }
    })();
  }, [isAdmin, gitState.provider, gitState.hostUrl, gitState.token, gitState.user, refreshStorageStatuses, refreshConnectors]);

  useEffect(() => {
    if (isAdmin && mode !== 'connectors') {
      refreshConnectors();
    }
  }, [isAdmin, mode, refreshConnectors]);

  // Probe single provider (admin only)
  const handleProbeProvider = useCallback(
    async (provider: ExternalProvider) => {
      if (!isAdmin) {
        showToast('当前为游客只读模式，仅管理员登录后可探测连接');
        setAuthModalOpen(true);
        return;
      }
      setProviderStatuses((prev) => ({
        ...prev,
        [provider.id]: { status: 'checking', message: '正在探测连接...' },
      }));
      const result = await probeProviderConnection(provider);
      setProviderStatuses((prev) => ({
        ...prev,
        [provider.id]: result,
      }));
    },
    [isAdmin, showToast]
  );

  // Probe all providers honestly (admin only)
  const handleProbeAll = useCallback(async () => {
    if (!isAdmin) {
      showToast('当前为游客只读模式，仅管理员登录后可探测模型状态');
      setAuthModalOpen(true);
      return;
    }
    setProbingAll(true);
    try {
      await Promise.all(providersRef.current.map((p) => handleProbeProvider(p)));
    } finally {
      setProbingAll(false);
    }
  }, [isAdmin, handleProbeProvider, showToast]);

  useEffect(() => {
    if (isAdmin) {
      void handleProbeAll();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin]);

  // Listen for Multi-Git OAuth popup postMessage
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const origin = event.origin;
      if (
        !origin.endsWith('.run.app') &&
        !origin.includes('localhost') &&
        origin !== window.location.origin
      ) {
        return;
      }
      const p = event.data?.provider as GitProviderType | undefined;
      if (event.data?.type === 'OAUTH_AUTH_SUCCESS' && (p === 'github' || p === 'gitlab' || p === 'gitee')) {
        const defaultHost = p === 'gitlab' ? 'https://gitlab.com' : p === 'gitee' ? 'https://gitee.com' : 'https://github.com';
        setGitState((prev) => ({
          ...prev,
          provider: p,
          hostUrl: event.data.hostUrl || defaultHost,
          user: event.data.user || prev.user,
          token: event.data.token || prev.token,
        }));
        showToast(`${p.toUpperCase()} 已授权登录：${event.data.user?.login || '成功'}`);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [showToast]);

  // Build merged Dual-Zone Model List
  const allModels: ModelOption[] = useMemo(() => {
    const list: ModelOption[] = [...ORIGINAL_WORKBENCH_MODELS, ...DEFAULT_FREE_EXTENDED_MODELS];
    const existingKeys = new Set(list.map((m) => `${m.providerId}::${m.id}`));

    for (const p of providers) {
      if (!p.enabled) continue;
      for (const modelId of p.models) {
        const key = `${p.id}::${modelId}`;
        if (!existingKeys.has(key)) {
          existingKeys.add(key);
          list.push({
            id: modelId,
            name: modelId,
            providerId: p.id,
            providerType: p.providerType,
            zone: 'free-extended',
            isFree: p.isFreeTier,
            quotaSummary: p.quotaNote || (p.isFreeTier ? '免费额度' : '自定义端点'),
            contextWindow: 'Custom',
            streamMode:
              p.source === 'custom' &&
              p.directStream &&
              p.providerType !== 'gemini' &&
              p.providerType !== 'workers-ai'
                ? 'direct'
                : 'proxy',
          });
        } else {
          const idx = list.findIndex((m) => `${m.providerId}::${m.id}` === key);
          if (idx >= 0) {
            list[idx] = {
              ...list[idx],
              streamMode:
                p.source === 'custom' &&
                p.directStream &&
                p.providerType !== 'gemini' &&
                p.providerType !== 'workers-ai'
                  ? 'direct'
                  : 'proxy',
            };
          }
        }
      }
    }
    return list;
  }, [providers]);

  const allModelsRef = useRef<ModelOption[]>(allModels);
  allModelsRef.current = allModels;
  const providerStatusesRef = useRef<Record<string, ProviderStatusInfo>>(providerStatuses);
  providerStatusesRef.current = providerStatuses;

  const activeModel = useMemo(
    () =>
      allModels.find((m) => m.id === activeConv?.modelId && m.providerId === activeConv?.providerId) ||
      allModels.find((m) => m.id === activeConv?.modelId) ||
      allModels[0],
    [allModels, activeConv]
  );

  // Mode switcher
  const handleSwitchMode = (nextMode: WorkspaceMode) => {
    if ((nextMode === 'repo' || nextMode === 'connectors') && !isAdmin) {
      setAuthModalOpen(true);
      showToast('仓库协同与连接器管理仅限管理员访问');
      return;
    }
    setMode(nextMode);
    if (nextMode === 'repo') {
      setRepoSubView('browser');
    }
    if (nextMode === 'code' || nextMode === 'chat' || nextMode === 'repo') {
      if (activeConv?.mode !== nextMode) {
        const match = conversations.find((c) => c.mode === nextMode);
        if (match) {
          setActiveId(match.id);
        } else {
          const created = createInitialConversation(
            nextMode,
            gitState.repo,
            gitState.branch,
            pickBestDefaultModel(nextMode, publicConfig, providers)
          );
          setConversations((prev) => [created, ...prev]);
          setActiveId(created.id);
        }
      }
    }
  };

  const handleNewConversation = (targetMode: 'chat' | 'code' = mode === 'code' ? 'code' : 'chat') => {
    if (!isAdmin) {
      showToast('当前为游客只读模式，仅管理员登录后可新建对话');
      setAuthModalOpen(true);
      return;
    }
    if (isStreaming) return;
    if (mode !== 'code' && mode !== 'chat') setMode(targetMode);
    const created = createInitialConversation(
      targetMode,
      gitState.repo,
      gitState.branch,
      pickBestDefaultModel(targetMode, publicConfig, providers)
    );
    setConversations((prev) => [created, ...prev]);
    setActiveId(created.id);
    setSidebarOpen(false);
  };

  const handleDeleteConversation = (id: string) => {
    if (!isAdmin) {
      showToast('当前为游客只读模式，仅管理员登录后可删除对话');
      setAuthModalOpen(true);
      return;
    }
    if (isStreaming) return;
    setConversations((prev) => {
      const filtered = prev.filter((c) => c.id !== id);
      if (filtered.length === 0) {
        const fresh = createInitialConversation(
          'code',
          undefined,
          undefined,
          pickBestDefaultModel('code', publicConfig, providers)
        );
        setActiveId(fresh.id);
        return [fresh];
      }
      if (activeId === id) {
        setActiveId(filtered[0].id);
      }
      return filtered;
    });
  };

  const handleTogglePauseSession = () => {
    if (!isAdmin) {
      showToast('当前为游客只读模式，仅管理员登录后可操作');
      setAuthModalOpen(true);
      return;
    }
    if (!activeConv) return;
    if (isStreaming) {
      abortRef.current?.abort();
      return;
    }
    setConversations((prev) =>
      prev.map((c) =>
        c.id === activeConv.id
          ? {
              ...c,
              status: c.status === 'paused' ? 'active' : 'paused',
              updatedAt: new Date().toISOString(),
            }
          : c
      )
    );
  };

  const handleSelectModelForConv = (convId: string, modelId: string, providerId: string) => {
    if (!isAdmin) {
      showToast('当前为游客只读模式，仅管理员登录后可切换模型');
      setAuthModalOpen(true);
      return;
    }
    setConversations((prev) =>
      prev.map((c) =>
        c.id === convId
          ? { ...c, modelId, providerId, updatedAt: new Date().toISOString() }
          : c
      )
    );
  };

  const handleSelectModel = (modelId: string, providerId: string) => {
    if (!activeConv) return;
    handleSelectModelForConv(activeConv.id, modelId, providerId);
  };

  const buildSystemPrompt = (conv: Conversation, options?: { askPlanFirst?: boolean }): string => {
    let systemPrompt = SYSTEM_PROMPTS[conv.mode];
    if (conv.repoFullName) {
      systemPrompt += `\n当前关联仓库: ${conv.repoFullName}，分支: ${conv.repoBranch || 'main'}`;
    }
    if (conv.repoInspection) {
      const ins = conv.repoInspection;
      systemPrompt +=
        `\n【关联仓库结构巡检报告】共 ${ins.fileCount} 个文件` +
        (ins.frameworks.length > 0 ? `，识别技术栈：${ins.frameworks.join(', ')}` : '') +
        (ins.topDirs.length > 0 ? `，顶级目录：${ins.topDirs.join(', ')}` : '') +
        (ins.keyFiles.length > 0 ? `，关键配置/入口文件：${ins.keyFiles.slice(0, 12).join(', ')}` : '') +
        (ins.manifestSummary ? `\n项目配置摘要：${ins.manifestSummary}` : '');
    }
    if (conv.attachedFilePath && conv.attachedFileContent) {
      systemPrompt += `\n附带文件 (${conv.attachedFilePath}):\n\`\`\`\n${conv.attachedFileContent.slice(0, 18000)}\n\`\`\``;
    }
    if (options?.askPlanFirst) {
      systemPrompt +=
        `\n\n【写前计划确认模式已开启】在直接编写完整项目代码前，请先执行以下两步：` +
        `\n1. 用清晰简洁的条目拟定【项目实施计划】（核心架构、文件目录清单、交互与关键边界）；` +
        `\n2. 向用户提出 2~3 个聚焦的关键确认问题（如交互偏好、视觉风格或功能取舍）；` +
        `\n3. 本轮回复**暂不输出大段完整源码**，并在回复最后一行单独输出标记 \`[WAITING_PLAN_CONFIRM]\`，等待用户确认计划或补充回答。`;
    }
    return systemPrompt;
  };

  const MAX_AUTO_CONTINUE_ROUNDS = 6;

  const executeStream = async (
    convId: string,
    promptMessages: Array<{ role: string; content: string; attachments?: ChatAttachment[] }>,
    assistantMsgId: string,
    modelId: string,
    providerId: string,
    options?: {
      continuationDepth?: number;
      existingContent?: string;
      systemPrompt?: string;
      convMode?: 'chat' | 'code' | 'repo';
      historyBeforeAssistant?: Array<{ role: string; content: string; attachments?: ChatAttachment[] }>;
    }
  ) => {
    const provider = providersRef.current.find((p) => p.id === providerId);
    const ac = new AbortController();
    abortRef.current = ac;

    const continuationDepth = options?.continuationDepth ?? 0;
    const convMode = options?.convMode || 'code';
    let accumulated = options?.existingContent ?? '';
    const wasInsideUnclosedFence = continuationDepth > 0 && hasUnclosedCodeFence(accumulated);
    const wasInsideUnclosedThink = continuationDepth > 0 && hasUnclosedThinkBlock(accumulated);

    let prefixBuffered = continuationDepth === 0;
    let prefixBuffer = '';
    let roundAddedChars = 0;
    let willAutoContinue = false;
    let latestLimitNotice = '';
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    let writingPhaseSignaled = false;

    const flushAccumulatedToUI = () => {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      setConversations((prev) =>
        prev.map((c) => {
          if (c.id !== convId) return c;
          return {
            ...c,
            updatedAt: new Date().toISOString(),
            messages: c.messages.map((m) =>
              m.id === assistantMsgId ? { ...m, content: accumulated } : m
            ),
          };
        })
      );
    };

    const scheduleFlush = () => {
      if (!flushTimer) {
        flushTimer = setTimeout(() => {
          flushAccumulatedToUI();
        }, 45);
      }
    };

    const openChatLimitAlert = (params: {
      rawMessage: string;
      statusCode?: number;
      finishReason?: string;
      usedModelId: string;
      writtenCount?: number;
      missingFiles?: string[];
      hasPartial: boolean;
    }) => {
      const modelsList = allModelsRef.current;
      const statuses = providerStatusesRef.current;
      const fallback = pickFallbackChatModel(params.usedModelId, modelsList, statuses, convMode);
      const alert = classifyLimitError({
        scope: 'chat',
        rawMessage: params.rawMessage,
        statusCode: params.statusCode,
        finishReason: params.finishReason,
        modelId: params.usedModelId,
        providerType: provider?.providerType,
        writtenCount: params.writtenCount,
        missingFiles: params.missingFiles,
      });
      alert.canContinuePartial = params.hasPartial;
      if (fallback) {
        alert.recommendedModelId = fallback.id;
        alert.recommendedProviderId = fallback.providerId;
        alert.recommendedModelLabel = fallback.name;
      }
      const selectableModels: SelectableAlertModel[] = modelsList.map((m) => {
        const st = statuses[m.providerId];
        return {
          id: m.id,
          name: m.name,
          providerId: m.providerId,
          providerLabel: m.zone === 'original' ? '原生 / 内置模型' : '免费扩展 / 外接模型',
          status: st?.status || 'unconfigured',
          statusMessage: st?.message,
          quotaSummary: m.quotaSummary,
        };
      });
      setLimitAlertState({
        alert,
        selectableModels,
        onContinuePartial: params.hasPartial
          ? () => void handleResumePartial(convId, assistantMsgId)
          : undefined,
        onRetry: !params.hasPartial ? () => void handleRetryLastUser(convId) : undefined,
        onSwitchModel: (nextModelId, nextProviderId) => {
          const targetPid =
            nextProviderId ||
            modelsList.find((m) => m.id === nextModelId)?.providerId ||
            providerId;
          handleSelectModelForConv(convId, nextModelId, targetPid);
          if (params.hasPartial) {
            void handleResumePartial(convId, assistantMsgId, {
              modelId: nextModelId,
              providerId: targetPid,
            });
          } else {
            void handleRetryLastUser(convId, {
              modelId: nextModelId,
              providerId: targetPid,
            });
          }
        },
      });
    };

    setIsStreaming(true);
    setAutoContinueRound(continuationDepth);
    if (continuationDepth === 0) {
      setStreamStartedAt(Date.now());
      setActiveStreamModel(modelId);
      setCompletenessDetail('');
      setWritePhase('connecting');
    } else {
      setWritePhase('continuing');
    }

    await streamChatCompletion({
      modelId,
      provider,
      messages: promptMessages,
      temperature: settings.temperature,
      mode: convMode,
      signal: ac.signal,
      callbacks: {
        onMeta: (meta) => {
          if (meta.model) {
            setActiveStreamModel(meta.model);
          }
          if (meta.limitNotice) {
            latestLimitNotice = meta.limitNotice;
          }
          if (meta.phase === 'fallback') {
            setWritePhase('fallback');
            if (meta.limitNotice) {
              showToast(meta.limitNotice);
            } else if (meta.model && meta.fromModel) {
              showToast(`${meta.fromModel} 响应超时，已自动切换至 ${meta.model}`);
            }
          } else if (meta.phase === 'blocked') {
            setWritePhase('truncated');
          } else if (meta.phase === 'connecting' || meta.phase === 'thinking') {
            setWritePhase(continuationDepth > 0 ? 'continuing' : meta.phase);
          } else if (meta.phase === 'writing') {
            setWritePhase(continuationDepth > 0 ? 'continuing' : 'writing');
          } else if (meta.phase === 'truncated') {
            setWritePhase('truncated');
          }
        },
        onChunk: (delta) => {
          if (!prefixBuffered) {
            prefixBuffer += delta;
            if (prefixBuffer.length < 48 && !prefixBuffer.includes('\n')) {
              return;
            }
            const cleanStart = trimContinuationPrefix(
              accumulated,
              prefixBuffer,
              wasInsideUnclosedFence,
              wasInsideUnclosedThink
            );
            prefixBuffered = true;
            prefixBuffer = '';
            accumulated += cleanStart;
            roundAddedChars += cleanStart.length;
          } else {
            accumulated += delta;
            roundAddedChars += delta.length;
          }

          if (!writingPhaseSignaled) {
            writingPhaseSignaled = true;
            setWritePhase(continuationDepth > 0 ? 'continuing' : 'writing');
          }
          scheduleFlush();
        },
        onDone: async (result) => {
          // Flush any short un-emitted prefix buffer from continuation round
          if (!prefixBuffered && prefixBuffer) {
            const cleanStart = trimContinuationPrefix(
              accumulated,
              prefixBuffer,
              wasInsideUnclosedFence,
              wasInsideUnclosedThink
            );
            prefixBuffered = true;
            prefixBuffer = '';
            accumulated += cleanStart;
            roundAddedChars += cleanStart.length;
          }
          flushAccumulatedToUI();

          const report = analyzeProjectCompleteness(accumulated, convMode, result);
          const meaningfulProgress =
            continuationDepth === 0 || roundAddedChars >= 12 || hasUnclosedCodeFence(accumulated);

          if (
            report.reason !== 'blocked' &&
            report.incomplete &&
            autoContinue &&
            continuationDepth < MAX_AUTO_CONTINUE_ROUNDS &&
            accumulated.trim().length > 0 &&
            !ac.signal.aborted &&
            meaningfulProgress
          ) {
            willAutoContinue = true;
            const nextRound = continuationDepth + 1;
            setAutoContinueRound(nextRound);
            setCompletenessDetail(report.detail);
            setWritePhase('continuing');
            showToast(`检测到尚未完整输出（${report.detail}），正自动发起第 ${nextRound} 轮防中断续写…`);

            const { tailText, fenceStateNote } = buildCleanContinuationTail(accumulated, 14000);
            const firstUserMsg = options?.historyBeforeAssistant?.find((m) => m.role === 'user');
            const firstUserPrompt = firstUserMsg?.content?.slice(0, 2000) || '';
            const filesSummary =
              report.writtenFiles.length > 0
                ? `已输出的代码文件/模块：${report.writtenFiles.join(', ')}`
                : '尚未出现完整代码块';
            const missingHint =
              report.missingFiles.length > 0
                ? `\n仍待补全的目标文件：${report.missingFiles.join(', ')}`
                : '';

            const nextMessages = [
              { role: 'system', content: options?.systemPrompt || SYSTEM_PROMPTS[convMode] },
              ...(firstUserPrompt
                ? [
                    {
                      role: 'user',
                      content: `原始完整任务需求：\n${firstUserPrompt}`,
                      ...(firstUserMsg?.attachments ? { attachments: firstUserMsg.attachments } : {}),
                    },
                  ]
                : []),
              {
                role: 'assistant',
                content: `[前序已生成 ${accumulated.length} 字符。${filesSummary}]\n\n${tailText}`,
              },
              {
                role: 'user',
                content:
                  `断点续写指令（第 ${nextRound} 轮）：上面回复在结尾处尚未写完（原因：${report.detail}）。${missingHint}\n` +
                  `${fenceStateNote}\n` +
                  `请紧接着上面最后一行代码或正文**无缝继续输出**剩余内容：\n` +
                  `1. 若处于代码块内部，请**直接输出后续代码**并在文件写完后用 \`\`\` 闭合，切勿重复 \`\`\`lang 开头或重写已完成的代码；\n` +
                  `2. 若还有未输出的项目文件，请逐个使用 \`\`\`lang path/to/file.ext 完整写出全部剩余文件（严禁省略占位）；\n` +
                  `3. 当所有文件与说明均已完整交付时，正常结束输出即可。`,
              },
            ];

            await executeStream(
              convId,
              nextMessages,
              assistantMsgId,
              result.activeModel || modelId,
              providerId,
              {
                continuationDepth: nextRound,
                existingContent: accumulated,
                systemPrompt: options?.systemPrompt,
                convMode,
                historyBeforeAssistant: options?.historyBeforeAssistant,
              }
            );
            return;
          }

          setIsStreaming(false);
          abortRef.current = null;
          setCompletenessDetail(report.detail);
          setAutoContinueRound(continuationDepth);

          const hasContent = accumulated.trim().length > 0;
          const stillIncomplete = Boolean(report.incomplete && hasContent);
          setWritePhase(stillIncomplete || !hasContent ? 'truncated' : 'done');

          if (hasContent) {
            if (!stillIncomplete) {
              showToast(`✅ ${report.detail}，已自动停止续写`);
            } else {
              showToast(`⚠️ ${report.detail}（可点击下方「立即续写完成」）`);
            }
          }

          setConversations((prev) =>
            prev.map((c) => {
              if (c.id !== convId) return c;
              return {
                ...c,
                updatedAt: new Date().toISOString(),
                messages: c.messages.map((m) => {
                  if (m.id !== assistantMsgId) return m;
                  if (!hasContent) {
                    return {
                      ...m,
                      interrupted: true,
                      content: '（模型未返回内容，请检查模型连接状态灯或切换模型重试）',
                    };
                  }
                  return {
                    ...m,
                    modelId: result.activeModel || m.modelId,
                    truncated: stillIncomplete,
                    interrupted: stillIncomplete ? Boolean(result.interrupted) : false,
                    paused: false,
                    completedCleanly: !stillIncomplete,
                    autoContinuedRounds: continuationDepth,
                    finishReason: result.finishReason,
                  };
                }),
              };
            })
          );

          if (!ac.signal.aborted && (stillIncomplete || report.reason === 'blocked' || !hasContent)) {
            openChatLimitAlert({
              rawMessage:
                result.limitNotice ||
                latestLimitNotice ||
                (hasContent ? report.detail : '模型连接成功但未返回有效内容，可能触发了上游隐式配额或空响应限制。'),
              finishReason: result.finishReason || (stillIncomplete && !result.finishReason ? 'MAX_TOKENS' : undefined),
              usedModelId: result.activeModel || modelId,
              writtenCount: report.writtenFiles.length,
              missingFiles: report.missingFiles,
              hasPartial: hasContent,
            });
          }
        },
        onError: (err) => {
          if (willAutoContinue) return;
          if (!prefixBuffered && prefixBuffer) {
            accumulated += prefixBuffer;
            prefixBuffer = '';
            prefixBuffered = true;
          }
          flushAccumulatedToUI();
          setIsStreaming(false);
          abortRef.current = null;
          const isAbort = err.name === 'AbortError';
          setWritePhase(isAbort ? 'paused' : 'error');
          setCompletenessDetail(isAbort ? '已手动暂停，可随时断点续写' : err.message);
          const hasPartial = accumulated.trim().length > 0;
          setConversations((prev) =>
            prev.map((c) => {
              if (c.id !== convId) return c;
              return {
                ...c,
                updatedAt: new Date().toISOString(),
                messages: c.messages.map((m) => {
                  if (m.id !== assistantMsgId) return m;
                  if (isAbort) {
                    return {
                      ...m,
                      paused: true,
                      autoContinuedRounds: continuationDepth,
                      content: accumulated || '（已暂停生成）',
                    };
                  }
                  return {
                    ...m,
                    interrupted: true,
                    autoContinuedRounds: continuationDepth,
                    content: `${accumulated ? accumulated + '\n\n' : ''}⚠️ ${err.message}`,
                  };
                }),
              };
            })
          );

          if (!isAbort) {
            openChatLimitAlert({
              rawMessage: err.message,
              statusCode: (err as StreamHttpError)?.status,
              usedModelId: modelId,
              hasPartial,
            });
          }
        },
      },
    });
  };

  const shouldAskPlanFirst = (conv: Conversation, userText: string, skipPlanAsk?: boolean): boolean => {
    if (!codingFeatures.preWritePlanAsk || skipPlanAsk) return false;
    if (conv.mode !== 'code' && conv.mode !== 'repo') return false;
    const clean = userText.trim();
    if (clean.length < 6 || /^(你好|hi|hello|在吗|测试)$/i.test(clean)) return false;
    if (conv.messages.some((m) => m.role === 'assistant' && (m.content.includes('```') || m.content.includes('[WAITING_PLAN_CONFIRM]')))) {
      return false;
    }
    return true;
  };

  const handleSendMessage = async (
    text: string,
    attachments?: ChatAttachment[],
    sendOptions?: { skipPlanAsk?: boolean }
  ) => {
    if (!activeConv || isStreaming) return;
    if (!isAdmin) {
      showToast('当前为游客只读模式，仅管理员登录后可操作');
      setAuthModalOpen(true);
      return;
    }
    if (activeConv.status === 'paused') {
      showToast('当前会话已暂停，请先点击右上角“恢复会话”按钮后再发送');
      return;
    }
    const now = new Date().toISOString();
    const userMsg = {
      id: uid(),
      role: 'user' as const,
      content: text,
      attachments: attachments && attachments.length > 0 ? attachments : undefined,
      createdAt: now,
    };
    const assistantMsg = {
      id: uid(),
      role: 'assistant' as const,
      content: '',
      modelId: activeConv.modelId,
      createdAt: now,
    };

    const nextMessages = [...activeConv.messages, userMsg];
    const nextTitle = activeConv.messages.length === 0 ? text.slice(0, 26) : activeConv.title;

    setConversations((prev) =>
      prev.map((c) =>
        c.id === activeConv.id
          ? {
              ...c,
              title: nextTitle,
              messages: [...nextMessages, assistantMsg],
              updatedAt: now,
            }
          : c
      )
    );

    const askPlanFirst = shouldAskPlanFirst(activeConv, text, sendOptions?.skipPlanAsk);
    const systemPrompt = buildSystemPrompt(activeConv, { askPlanFirst });
    const historyBeforeAssistant = nextMessages.map((m) => ({
      role: m.role,
      content: m.content,
      attachments: m.attachments,
    }));
    const payloadMessages = [{ role: 'system', content: systemPrompt }, ...historyBeforeAssistant];

    await executeStream(
      activeConv.id,
      payloadMessages,
      assistantMsg.id,
      activeConv.modelId,
      activeConv.providerId,
      {
        continuationDepth: 0,
        existingContent: '',
        systemPrompt,
        convMode: activeConv.mode,
        historyBeforeAssistant,
      }
    );
  };

  const handleConfirmPlanAndWrite = (planContent: string, skipPlan = false) => {
    if (!isAdmin) {
      showToast('当前为游客只读模式，仅管理员登录后可操作');
      setAuthModalOpen(true);
      return;
    }
    if (!activeConv || isStreaming) return;
    const prompt = skipPlan
      ? '请跳过计划确认，直接按原始需求编写完整可运行的项目全部源码（每个文件使用 ```lang path 格式且不得省略）。'
      : `我已确认上述实施方案（${planContent.slice(0, 120).replace(/\s+/g, ' ')}…），请立即严格按计划完整编写项目全部代码文件，确保每个代码块闭合且可直接运行。`;
    void handleSendMessage(prompt, undefined, { skipPlanAsk: true });
  };

  const handleRetryLastUser = async (
    overrideConvId?: string,
    overrideModel?: { modelId: string; providerId: string }
  ) => {
    if (!isAdmin) {
      showToast('当前为游客只读模式，仅管理员登录后可操作');
      setAuthModalOpen(true);
      return;
    }
    const targetConv = overrideConvId
      ? conversationsRef.current.find((c) => c.id === overrideConvId)
      : activeConv;
    if (!targetConv || isStreaming) return;
    const last = targetConv.messages[targetConv.messages.length - 1];
    if (!last || last.role !== 'assistant') return;

    const assistantMsgId = last.id;
    const targetModelId = overrideModel?.modelId || targetConv.modelId;
    const targetProviderId = overrideModel?.providerId || targetConv.providerId;

    setConversations((prev) =>
      prev.map((c) =>
        c.id === targetConv.id
          ? {
              ...c,
              modelId: targetModelId,
              providerId: targetProviderId,
              messages: c.messages.map((m) =>
                m.id === assistantMsgId
                  ? {
                      ...m,
                      content: '',
                      modelId: targetModelId,
                      paused: false,
                      truncated: false,
                      interrupted: false,
                      completedCleanly: false,
                    }
                  : m
              ),
            }
          : c
      )
    );

    const systemPrompt = buildSystemPrompt(targetConv);
    const historyBeforeAssistant = targetConv.messages.slice(0, -1).map((m) => ({
      role: m.role,
      content: m.content,
      attachments: m.attachments,
    }));
    const payloadMessages = [{ role: 'system', content: systemPrompt }, ...historyBeforeAssistant];

    await executeStream(
      targetConv.id,
      payloadMessages,
      assistantMsgId,
      targetModelId,
      targetProviderId,
      {
        continuationDepth: 0,
        existingContent: '',
        systemPrompt,
        convMode: targetConv.mode,
        historyBeforeAssistant,
      }
    );
  };

  const handleResumePartial = async (
    overrideConvId?: string,
    overrideMsgId?: string,
    overrideModel?: { modelId: string; providerId: string }
  ) => {
    if (!isAdmin) {
      showToast('当前为游客只读模式，仅管理员登录后可续写');
      setAuthModalOpen(true);
      return;
    }
    const targetConv = overrideConvId
      ? conversationsRef.current.find((c) => c.id === overrideConvId)
      : activeConv;
    if (!targetConv || isStreaming) return;
    const last = overrideMsgId
      ? targetConv.messages.find((m) => m.id === overrideMsgId)
      : targetConv.messages[targetConv.messages.length - 1];
    if (!last || last.role !== 'assistant') return;

    const cleanContent = last.content
      .replace(/^（已暂停生成）$/, '')
      .replace(/\n\n⚠️ [^\n]*$/, '')
      .trimEnd();

    const assistantMsgId = last.id;
    const targetModelId = overrideModel?.modelId || targetConv.modelId;
    const targetProviderId = overrideModel?.providerId || targetConv.providerId;

    setConversations((prev) =>
      prev.map((c) =>
        c.id === targetConv.id
          ? {
              ...c,
              modelId: targetModelId,
              providerId: targetProviderId,
              messages: c.messages.map((m) =>
                m.id === assistantMsgId
                  ? {
                      ...m,
                      content: cleanContent,
                      modelId: targetModelId,
                      paused: false,
                      truncated: false,
                      interrupted: false,
                      completedCleanly: false,
                    }
                  : m
              ),
            }
          : c
      )
    );

    const systemPrompt = buildSystemPrompt(targetConv);
    const historyBeforeAssistant = targetConv.messages.slice(0, -1).map((m) => ({
      role: m.role,
      content: m.content,
      attachments: m.attachments,
    }));
    const report = analyzeProjectCompleteness(cleanContent, targetConv.mode);
    const { tailText, fenceStateNote } = buildCleanContinuationTail(cleanContent, 14000);
    const firstUserMsg = historyBeforeAssistant.find((m) => m.role === 'user');
    const firstUserPrompt = firstUserMsg?.content?.slice(0, 2000) || '';
    const payloadMessages = [
      { role: 'system', content: systemPrompt },
      ...(firstUserPrompt
        ? [
            {
              role: 'user',
              content: `原始完整任务需求：\n${firstUserPrompt}`,
              ...(firstUserMsg?.attachments ? { attachments: firstUserMsg.attachments } : {}),
            },
          ]
        : []),
      {
        role: 'assistant',
        content: `[前序已生成 ${cleanContent.length} 字符]\n\n${tailText}`,
      },
      {
        role: 'user',
        content:
          `请紧接着上面最后一行无缝继续输出剩余内容（${report.detail}）。` +
          (report.missingFiles.length > 0 ? `仍待补全文件：${report.missingFiles.join(', ')}。` : '') +
          `\n${fenceStateNote}\n` +
          `不要重复前面已完成的代码，若当前处于未闭合代码块内部直接接续代码并在结束时用 \`\`\` 闭合。`,
      },
    ];

    await executeStream(
      targetConv.id,
      payloadMessages,
      assistantMsgId,
      targetModelId,
      targetProviderId,
      {
        continuationDepth: (last.autoContinuedRounds || 0) + 1,
        existingContent: cleanContent,
        systemPrompt,
        convMode: targetConv.mode,
        historyBeforeAssistant,
      }
    );
  };

  // Sync Conversations to D1 & Bucket
  const handleSyncConversations = useCallback(
    async (target: 'auto' | 'd1' | 'bucket' | 'both' = 'auto') => {
      if (!isAdmin) return;
      setSyncStatus({ status: 'syncing', message: '正在同步会话历史...' });
      try {
        const res = await fetch('/api/sync/conversations', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ conversations, target }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          syncedAt?: string;
          targets?: string[];
          error?: string;
        };
        if (!res.ok) throw new Error(data.error || '同步失败');
        setSyncStatus({
          status: 'success',
          message: `已同步至 ${(data.targets || []).join(' + ') || '云端'}`,
          lastSyncedAt: data.syncedAt || new Date().toISOString(),
        });
        showToast(`历史同步成功 (${(data.targets || []).join(' + ')})`);
        refreshStorageStatuses();
      } catch (err: any) {
        setSyncStatus({
          status: 'error',
          message: err?.message || '同步失败',
        });
        showToast(err?.message || '历史同步失败');
      }
    },
    [isAdmin, conversations, showToast, refreshStorageStatuses]
  );

  const handleSaveImageToDb = async (
    card: GeneratedImageCard,
    target: 'db' | 'bucket' = 'db'
  ): Promise<SaveImageResult> => {
    if (!isAdmin) {
      const msg = '请先登录管理员再保存或同步图片资产';
      showToast(msg);
      throw new Error(msg);
    }
    const filename = `image-${card.createdAt.slice(0, 10)}-${card.id.slice(0, 4)}.png`;
    if (target === 'bucket') {
      const res = await fetch('/api/bucket/upload', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: filename,
          mimeType: 'image/png',
          type: 'image',
          prompt: card.finalPrompt,
          modelId: card.modelId,
          contentData: card.dataUrl || card.url,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        key?: string;
        item?: SavedAsset;
        error?: string;
      };
      if (!res.ok) {
        const errMsg = data.error || '保存存储桶失败，请检查存储桶连接状态灯';
        showToast(errMsg);
        throw new Error(errMsg);
      }
      refreshStorageStatuses();
      return {
        ok: true,
        bucketKey: data.key || data.item?.bucket_key,
        syncedAt: data.item?.updated_at || new Date().toISOString(),
      };
    }

    const res = await fetch('/api/db/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: card.dbAssetId || card.id,
        type: 'image',
        name: filename,
        mimeType: 'image/png',
        prompt: card.finalPrompt,
        modelId: card.modelId,
        contentData: card.dataUrl || card.url,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      item?: SavedAsset;
      error?: string;
    };
    if (!res.ok) {
      const errMsg = data.error || '保存图片失败，请检查数据库连接';
      showToast(errMsg);
      throw new Error(errMsg);
    }
    refreshStorageStatuses();
    return {
      ok: true,
      dbAssetId: data.item?.id || card.dbAssetId || card.id,
      syncedAt: data.item?.updated_at || new Date().toISOString(),
    };
  };

  const handleDeleteSyncedImage = async (card: GeneratedImageCard): Promise<void> => {
    if (!isAdmin) {
      const msg = '请先登录管理员再删除云端图片资产';
      showToast(msg);
      throw new Error(msg);
    }
    if (card.bucketKey) {
      const bRes = await fetch(`/api/bucket/items?key=${encodeURIComponent(card.bucketKey)}`, {
        method: 'DELETE',
      });
      if (!bRes.ok) {
        const bData = (await bRes.json().catch(() => ({}))) as { error?: string };
        throw new Error(bData.error || '删除存储桶图片失败');
      }
    }
    const targetDbId = card.dbAssetId || (card.savedToDb ? card.id : '');
    if (targetDbId && !(card.bucketKey && targetDbId.startsWith('bkt_'))) {
      const dRes = await fetch(`/api/db/items/${encodeURIComponent(targetDbId)}`, {
        method: 'DELETE',
      });
      if (!dRes.ok) {
        const dData = (await dRes.json().catch(() => ({}))) as { error?: string };
        throw new Error(dData.error || '删除数据库图片记录失败');
      }
    }
    refreshStorageStatuses();
  };

  const handlePullCloudImages = async (): Promise<GeneratedImageCard[]> => {
    if (!isAdmin) {
      const msg = '请先登录管理员后再从云端同步图片';
      showToast(msg);
      throw new Error(msg);
    }
    const res = await fetch('/api/db/items?type=image');
    const data = (await res.json().catch(() => ({}))) as {
      items?: SavedAsset[];
      error?: string;
    };
    if (!res.ok) {
      throw new Error(data.error || '拉取云端图片列表失败');
    }
    const rows = data.items || [];
    const hydrated = await Promise.all(
      rows.map(async (item): Promise<GeneratedImageCard | null> => {
        let imgUrl = item.content_data || '';
        if (
          (!imgUrl.startsWith('data:image/') && !imgUrl.startsWith('http://') && !imgUrl.startsWith('https://')) &&
          item.bucket_key
        ) {
          try {
            const dl = await fetch(`/api/bucket/download?key=${encodeURIComponent(item.bucket_key)}`);
            if (dl.ok) {
              const blob = await dl.blob();
              imgUrl = await blobToDataUrl(blob);
            }
          } catch {
            // fallback skip unreadable bucket image
          }
        }
        if (!imgUrl.startsWith('data:image/') && !imgUrl.startsWith('http://') && !imgUrl.startsWith('https://')) {
          return null;
        }
        const isBucket = item.storage_location === 'bucket' || Boolean(item.bucket_key);
        const isDb = item.storage_location !== 'bucket';
        return {
          id: item.id,
          prompt: item.prompt || item.name || '云端同步图片',
          finalPrompt: item.prompt || item.name || '云端同步图片',
          modelId: item.model_id || 'cloud-synced',
          url: imgUrl,
          dataUrl: imgUrl.startsWith('data:') ? imgUrl : undefined,
          createdAt: item.created_at || new Date().toISOString(),
          savedToDb: isDb,
          savedToBucket: isBucket,
          dbAssetId: isDb ? item.id : undefined,
          bucketKey: item.bucket_key || undefined,
          syncedAt: item.updated_at || item.created_at,
        };
      })
    );
    return hydrated.filter((c): c is GeneratedImageCard => Boolean(c));
  };

  // Guest Mode & Connector Code Save Handlers
  const handleToggleGuestMode = async (enabled: boolean, initialPassword?: string) => {
    const res = await fetch('/api/auth/guest-mode', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled, initialPassword }),
    });
    const data = (await res.json()) as {
      ok?: boolean;
      guestMode?: boolean;
      hasAdminPassword?: boolean;
      message?: string;
      error?: string;
    };
    if (!res.ok) {
      showToast(data.error || '切换游客模式开关失败');
      throw new Error(data.error || '切换游客模式开关失败');
    }
    setPublicConfig((prev) =>
      prev
        ? {
            ...prev,
            guestMode: Boolean(data.guestMode),
            hasAdminPassword: data.hasAdminPassword ?? prev.hasAdminPassword,
          }
        : prev
    );
    showToast(
      data.message ||
        (enabled
          ? '已开启游客模式：非管理员免登录仅可查看主界面与操作界面，不可操作'
          : '已关闭游客模式：未登录访客将被全屏管理员登录界面阻挡')
    );
  };

  const handleGateLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setGateErr('');
    setGateLoading(true);
    try {
      const res = await fetch('/api/auth/admin-login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: gatePw }),
      });
      const data = (await res.json()) as { adminToken?: string; error?: string };
      if (!res.ok) {
        setGateErr(data.error || '管理员密码验证失败');
        return;
      }
      const nextTok = data.adminToken || '';
      syncAdminToken(nextTok);
      setIsAdmin(true);
      setGatePw('');
      setGateErr('');
      showToast('管理员已登录，工作台已解锁');
      await loadConfigAndAuth(nextTok);
    } catch {
      setGateErr('网络异常，无法连接鉴权服务');
    } finally {
      setGateLoading(false);
    }
  };

  const handleSaveProjectToConnector = async (
    connectorId: string,
    targetDir: string,
    files: ProjectFileEntry[],
    options?: {
      includeZip?: boolean;
      zipFilename?: string;
      recipientEmail?: string;
      subject?: string;
    }
  ): Promise<{ message: string }> => {
    if (!files || files.length === 0) {
      throw new Error('没有可写入的项目代码文件');
    }
    let zipBase64: string | undefined;
    const zipFilename = options?.zipFilename || `bcai-project-${Date.now()}.zip`;
    if (options?.includeZip) {
      const zipResult = await createProjectZipBase64(files);
      zipBase64 = zipResult.base64;
    }
    const primaryFile = files[0];
    const res = await fetch('/api/connectors/save-code', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        connectorId,
        filename: primaryFile.path,
        targetDir,
        code: primaryFile.code,
        lang: primaryFile.lang,
        files,
        zipBase64,
        zipFilename,
        recipientEmail: options?.recipientEmail,
        subject: options?.subject,
        conversationTitle: activeConv?.title || '',
        connector: connectors.find((c) => c.id === connectorId),
      }),
    });
    const data = (await res.json()) as { message?: string; error?: string };
    if (!res.ok) {
      throw new Error(data.error || '写入连接器失败');
    }
    const msg = data.message || `已将项目（${files.length} 个文件）存入连接器`;
    showToast(msg);
    return { message: msg };
  };

  const handleCopyConversation = () => {
    if (!isAdmin) {
      showToast('当前为游客只读模式，仅管理员登录后可操作');
      setAuthModalOpen(true);
      return;
    }
    if (!activeConv) return;
    if (activeConv.messages.length === 0) {
      showToast('当前对话暂无可复制内容');
      return;
    }
    const transcript = [
      `# ${activeConv.title}`,
      `模式：${activeConv.mode} | 模型：${activeConv.modelId}`,
      '',
      ...activeConv.messages.map(
        (m) => `### ${m.role === 'user' ? '用户' : `AI (${m.modelId || activeConv.modelId})`}\n${m.content}`
      ),
    ].join('\n\n');
    navigator.clipboard
      ?.writeText(transcript)
      .then(() => showToast('已一键复制当前完整对话'))
      .catch(() => showToast('浏览器限制剪贴板写入，请手动复制或使用导出'));
  };

  const handleAppendLocalExchange = (userText: string, assistantText: string) => {
    if (!isAdmin || !activeConv) return;
    const now = new Date().toISOString();
    setConversations((prev) =>
      prev.map((c) =>
        c.id === activeConv.id
          ? {
              ...c,
              title: c.messages.length === 0 ? userText.slice(0, 26) : c.title,
              updatedAt: now,
              messages: [
                ...c.messages,
                { id: uid(), role: 'user', content: userText, createdAt: now },
                { id: uid(), role: 'assistant', content: assistantText, createdAt: now },
              ],
            }
          : c
      )
    );
  };

  // Multi-Git Actions
  const handleGitOAuth = async (provider: GitProviderType, hostUrl: string) => {
    try {
      const res = await fetch(
        `/api/auth/git/url?provider=${encodeURIComponent(provider)}&hostUrl=${encodeURIComponent(hostUrl)}`
      );
      const data = (await res.json()) as { url?: string; error?: string };
      if (!res.ok || !data.url) {
        showToast(data.error || `请先在下方填写 ${provider.toUpperCase()} OAuth Client ID/Secret 或使用 Access Token 连接`);
        setMode('repo');
        return;
      }
      window.open(data.url, 'git_oauth_popup', 'width=640,height=740');
    } catch {
      showToast(`发起 ${provider.toUpperCase()} OAuth 授权失败`);
    }
  };

  const handleGitTokenConnect = async (provider: GitProviderType, token: string, hostUrl: string) => {
    const res = await fetch('/api/git/connect', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider, token, hostUrl }),
    });
    const data = (await res.json()) as { user?: GitUser; error?: string };
    if (!res.ok) throw new Error(data.error || 'Token 验证失败');
    setGitState((prev) => ({ ...prev, provider, hostUrl, user: data.user || null, token }));
    showToast(`${provider.toUpperCase()} 已连接：${data.user?.login}`);
  };

  const handleGitDisconnect = async (provider: GitProviderType) => {
    await fetch('/api/git/disconnect', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider }),
    });
    setGitState((prev) => ({ ...prev, user: null, token: '' }));
    showToast(`已断开 ${provider.toUpperCase()} 授权连接`);
  };

  const getGitHeadersObj = useCallback((): Record<string, string> => {
    const h: Record<string, string> = { 'content-type': 'application/json' };
    if (gitState.token) {
      h['x-git-token'] = gitState.token;
      if (gitState.provider === 'github') h['x-github-token'] = gitState.token;
    }
    return h;
  }, [gitState.token, gitState.provider]);

  const inspectRepository = useCallback(
    async (
      repoFullName: string,
      branch: string,
      providerOverride?: GitProviderType,
      hostOverride?: string
    ): Promise<RepoInspectionSummary | null> => {
      const p = providerOverride || gitState.provider;
      const h = hostOverride || gitState.hostUrl;
      const headers = getGitHeadersObj();
      try {
        const res = await fetch(
          `/api/git/tree?provider=${p}&hostUrl=${encodeURIComponent(h)}&repo=${encodeURIComponent(repoFullName)}&branch=${encodeURIComponent(branch)}`,
          { headers }
        );
        if (!res.ok) return null;
        const data = (await res.json()) as { tree?: Array<{ path: string; type: string }> };
        const items = Array.isArray(data.tree) ? data.tree : [];
        const blobs = items.filter((i) => i.type === 'blob').map((i) => i.path);
        const dirs = Array.from(
          new Set(blobs.filter((b) => b.includes('/')).map((b) => b.split('/')[0]))
        ).slice(0, 10);
        const keyNames = new Set([
          'package.json',
          'tsconfig.json',
          'vite.config.ts',
          'vite.config.js',
          'next.config.js',
          'next.config.mjs',
          'wrangler.toml',
          'Dockerfile',
          'schema.sql',
          'server.ts',
          'README.md',
          'requirements.txt',
          'go.mod',
          'Cargo.toml',
          'index.html',
        ]);
        const keyFiles = blobs.filter((b) => keyNames.has(b) || b.startsWith('src/App.') || b === 'src/main.tsx').slice(0, 16);
        const frameworks = new Set<string>();
        if (blobs.some((b) => b.endsWith('.ts') || b.endsWith('.tsx'))) frameworks.add('TypeScript');
        if (blobs.some((b) => b.endsWith('.tsx') || b.endsWith('.jsx'))) frameworks.add('React');
        if (blobs.includes('wrangler.toml')) frameworks.add('Cloudflare Workers/Pages');
        if (blobs.includes('Dockerfile')) frameworks.add('Docker');
        if (blobs.includes('requirements.txt') || blobs.some((b) => b.endsWith('.py'))) frameworks.add('Python');
        if (blobs.includes('go.mod')) frameworks.add('Go');
        if (blobs.includes('Cargo.toml')) frameworks.add('Rust');
        if (blobs.some((b) => b.endsWith('.sql'))) frameworks.add('SQL');

        let manifestSummary = '';
        if (blobs.includes('package.json')) {
          try {
            const pkgRes = await fetch(
              `/api/git/file?provider=${p}&hostUrl=${encodeURIComponent(h)}&repo=${encodeURIComponent(repoFullName)}&branch=${encodeURIComponent(branch)}&path=${encodeURIComponent('package.json')}`,
              { headers }
            );
            if (pkgRes.ok) {
              const pkgJson = (await pkgRes.json()) as { content?: string };
              const parsed = JSON.parse(pkgJson.content || '{}') as {
                name?: string;
                dependencies?: Record<string, string>;
                devDependencies?: Record<string, string>;
              };
              const deps = { ...(parsed.dependencies || {}), ...(parsed.devDependencies || {}) };
              if (deps.react) frameworks.add('React');
              if (deps.next) frameworks.add('Next.js');
              if (deps.vite) frameworks.add('Vite');
              if (deps.tailwindcss || deps['@tailwindcss/vite']) frameworks.add('Tailwind CSS');
              if (deps.express) frameworks.add('Express');
              const depList = Object.keys(deps).slice(0, 12).join(', ');
              manifestSummary = `${parsed.name || repoFullName} 依赖: ${depList}`;
            }
          } catch {
            // ignore package.json parse errors
          }
        }

        return {
          repoFullName,
          branch,
          fileCount: blobs.length,
          frameworks: Array.from(frameworks),
          topDirs: dirs,
          keyFiles,
          manifestSummary: manifestSummary || undefined,
          inspectedAt: new Date().toISOString(),
        };
      } catch {
        return null;
      }
    },
    [gitState.provider, gitState.hostUrl, getGitHeadersObj]
  );

  const handleConnectConvRepo = async (repoInput: string, branchInput?: string) => {
    if (!activeConv) return;
    const cleanRepo = parseRepoSlug(repoInput);
    const matched = gitRepos.find((r) => r.full_name === cleanRepo);
    const targetBranch = (branchInput || '').trim() || matched?.default_branch || gitState.branch || 'main';
    const convId = activeConv.id;

    setConversations((prev) =>
      prev.map((c) =>
        c.id === convId
          ? {
              ...c,
              repoFullName: cleanRepo,
              repoBranch: targetBranch,
              repoProvider: gitState.provider,
              repoHostUrl: gitState.hostUrl,
              repoInspection: undefined,
              updatedAt: new Date().toISOString(),
            }
          : c
      )
    );

    if (codingFeatures.inspectRepoOnConnect) {
      const summary = await inspectRepository(cleanRepo, targetBranch);
      if (summary) {
        setConversations((prev) =>
          prev.map((c) => (c.id === convId ? { ...c, repoInspection: summary } : c))
        );
        showToast(`已连接仓库 ${cleanRepo}@${targetBranch}，扫描完成（${summary.fileCount} 个文件）`);
        return;
      }
    }
    showToast(`当前会话已绑定仓库 ${cleanRepo}@${targetBranch}`);
  };

  const handleInspectConvRepo = async () => {
    if (!activeConv?.repoFullName) return;
    const branch = activeConv.repoBranch || gitState.branch || 'main';
    const summary = await inspectRepository(
      activeConv.repoFullName,
      branch,
      activeConv.repoProvider || gitState.provider,
      activeConv.repoHostUrl || gitState.hostUrl
    );
    if (!summary) {
      showToast('仓库目录扫描失败，请确认已授权或仓库不为空');
      return;
    }
    setConversations((prev) =>
      prev.map((c) => (c.id === activeConv.id ? { ...c, repoInspection: summary } : c))
    );
    showToast(`仓库巡检更新完成：共 ${summary.fileCount} 个文件`);
  };

  const handleDisconnectConvRepo = () => {
    if (!activeConv) return;
    setConversations((prev) =>
      prev.map((c) =>
        c.id === activeConv.id
          ? {
              ...c,
              repoFullName: undefined,
              repoBranch: undefined,
              repoProvider: undefined,
              repoHostUrl: undefined,
              repoInspection: undefined,
              attachedFilePath: undefined,
              attachedFileContent: undefined,
              updatedAt: new Date().toISOString(),
            }
          : c
      )
    );
    showToast('当前会话已断开关联的代码仓库');
  };

  const executeBatchPushToRepo = async (payload: RepoPendingSavePayload) => {
    const provider = activeConv?.repoProvider || gitState.provider;
    const hostUrl = activeConv?.repoHostUrl || gitState.hostUrl;
    const headers = getGitHeadersObj();
    setSavingRepoFiles(true);
    let okCount = 0;
    const errors: string[] = [];

    try {
      for (const f of payload.files) {
        try {
          let sha: string | undefined;
          const probeRes = await fetch(
            `/api/git/file?provider=${provider}&hostUrl=${encodeURIComponent(hostUrl)}&repo=${encodeURIComponent(payload.repoFullName)}&branch=${encodeURIComponent(payload.branch)}&path=${encodeURIComponent(f.path)}`,
            { headers }
          );
          if (probeRes.ok) {
            const existing = (await probeRes.json()) as { sha?: string };
            if (existing.sha) sha = existing.sha;
          }
          const putRes = await fetch('/api/git/file', {
            method: 'PUT',
            headers,
            body: JSON.stringify({
              provider,
              hostUrl,
              repo: payload.repoFullName,
              branch: payload.branch,
              path: f.path,
              content: f.code,
              message: payload.commitMessage || `Update ${f.path}`,
              sha,
            }),
          });
          if (!putRes.ok) {
            const d = (await putRes.json().catch(() => ({}))) as { error?: string };
            throw new Error(d.error || `HTTP ${putRes.status}`);
          }
          okCount += 1;
        } catch (err: any) {
          errors.push(`${f.path}: ${err?.message || '推送失败'}`);
        }
      }
      if (okCount === payload.files.length) {
        showToast(`✅ 已成功推送 ${okCount} 个文件至 ${payload.repoFullName}@${payload.branch}`);
      } else {
        showToast(`推送完成：成功 ${okCount}/${payload.files.length} 个（${errors[0] || ''}）`);
      }
    } finally {
      setSavingRepoFiles(false);
    }
  };

  const requestRepoSave = async (payload: RepoPendingSavePayload) => {
    if (codingFeatures.confirmBeforeRepoSave) {
      setPendingRepoSaveModal(payload);
      return;
    }
    await executeBatchPushToRepo(payload);
  };

  const handleChatBatchPushBlocks = (blocks: Array<{ lang: string; filename?: string; code: string }>) => {
    const targetRepo = activeConv?.repoFullName || (gitState.user ? gitState.repo : '');
    const targetBranch = activeConv?.repoBranch || gitState.branch || 'main';
    if (!isAdmin || (!gitState.user && !gitState.token) || !targetRepo) {
      showToast('请先在上方或「仓库协同」中授权连接目标仓库');
      setMode('repo');
      setRepoSubView('browser');
      return;
    }
    const files = blocks.map((b, idx) => ({
      path: suggestCodeFilename(b.lang, idx, b.filename),
      code: b.code,
      lang: b.lang,
    }));
    void requestRepoSave({
      title: `批量推送 ${files.length} 个产出文件至代码仓库`,
      repoFullName: targetRepo,
      branch: targetBranch,
      commitMessage: `feat: apply ${files.length} generated files via BCAI`,
      files,
    });
  };

  const handleStartRepoChat = (
    repo: string,
    branch: string,
    filePath?: string,
    fileContent?: string
  ) => {
    const existing = conversations.find(
      (c) => c.mode === 'repo' && c.repoFullName === repo && c.repoBranch === branch && !filePath
    );
    if (existing && !filePath) {
      setActiveId(existing.id);
      setMode('repo');
      setRepoSubView('chat');
      return;
    }
    const now = new Date().toISOString();
    const bestRepo = pickBestDefaultModel('repo', publicConfig, providers);
    const convId = uid();
    const conv: Conversation = {
      id: convId,
      title: filePath ? `${repo.split('/')[1] || repo}: ${filePath.split('/').pop()}` : `仓库: ${repo}`,
      mode: 'repo',
      modelId: activeConv?.modelId || bestRepo.modelId,
      providerId: activeConv?.providerId || bestRepo.providerId,
      repoFullName: repo,
      repoBranch: branch,
      repoProvider: gitState.provider,
      repoHostUrl: gitState.hostUrl,
      attachedFilePath: filePath,
      attachedFileContent: fileContent,
      status: 'active',
      messages: [],
      createdAt: now,
      updatedAt: now,
    };
    setConversations((prev) => [conv, ...prev]);
    setActiveId(conv.id);
    setMode('repo');
    setRepoSubView('chat');
    if (codingFeatures.inspectRepoOnConnect) {
      void inspectRepository(repo, branch).then((summary) => {
        if (summary) {
          setConversations((prev) =>
            prev.map((c) => (c.id === convId ? { ...c, repoInspection: summary } : c))
          );
        }
      });
    }
  };

  const handleSaveProvider = (next: ExternalProvider) => {
    if (!isAdmin) {
      showToast('仅管理员登录后可修改外接 API');
      setAuthModalOpen(true);
      return;
    }
    setProviders((prev) => {
      const idx = prev.findIndex((p) => p.id === next.id);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = next;
        return copy;
      }
      return [...prev, next];
    });
    showToast(`已保存外接 API：${next.name}`);
  };

  const handleDeleteProvider = (id: string) => {
    if (!isAdmin) {
      showToast('仅管理员登录后可删除外接 API');
      setAuthModalOpen(true);
      return;
    }
    setProviders((prev) => prev.filter((p) => p.id !== id));
    showToast('已删除外接 API');
  };

  const handleSaveTargetRepoUrl = (url: string) => {
    if (!isAdmin) {
      showToast('当前为游客只读模式，仅管理员登录后可修改目标仓库');
      setAuthModalOpen(true);
      return;
    }
    const clean = url.trim() || 'https://github.com/757926525/bcai';
    setTargetRepoUrl(clean);
    const slug = parseRepoSlug(clean);
    setGitState((prev) => ({ ...prev, repo: slug }));
    showToast(`已保存目标仓库地址：${clean}`);
  };

  const workersAiProvider = providers.find((p) => p.providerType === 'workers-ai');

  const cycleLayoutMode = () => {
    if (isMobileLayout) {
      setLayoutMode('desktop');
      showToast('已切换为电脑宽屏布局');
    } else {
      setLayoutMode('mobile');
      setSidebarOpen(false);
      showToast('已切换为手机触控布局');
    }
  };

  const modeTabs: Array<[WorkspaceMode, string, React.ComponentType<{ className?: string }>]> = [
    ['code', '编程区', Code2],
    ['image', '绘图区', ImageIcon],
    ['chat', '对话', MessageSquare],
    ...(isAdmin
      ? ([
          ['repo', '仓库协同', FolderGit2],
          ['connectors', '连接器', Plug],
        ] as Array<[WorkspaceMode, string, React.ComponentType<{ className?: string }>]>)
      : []),
  ];

  // Mobile-simulation outer frame when user manually picks 'mobile' on desktop
  const forcedMobileShell = layoutMode === 'mobile' && windowWidth >= 768;

  // Wait for initial publicConfig + auth state check to prevent workspace flicker when gate is enabled
  if (!authChecked) {
    return (
      <div className="min-h-dvh w-full wb-bg wb-ink flex flex-col items-center justify-center p-4">
        <div className="flex items-center gap-3 text-xs wb-muted">
          <span className="w-4 h-4 rounded-full border-2 border-blue-600 border-t-transparent animate-spin" />
          <span>正在加载工作台安全配置…</span>
        </div>
      </div>
    );
  }

  // Site-wide Admin Login Gate (Default): block workspace unless guestMode is enabled or Admin is logged in
  if (!publicConfig?.guestMode && !isAdmin) {
    return (
      <div className="min-h-dvh w-full wb-bg wb-ink flex flex-col items-center justify-center p-4">
        <div className="w-full max-w-md rounded-2xl border wb-border wb-panel shadow-xl p-6 sm:p-7 space-y-5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-xl wb-tint flex items-center justify-center shrink-0">
                <Lock className="w-5 h-5 wb-accent-text" />
              </div>
              <div>
                <h1 className="font-display text-lg font-bold wb-ink">BCAI 工作台 · 仅管理员登录可用</h1>
                <p className="text-xs wb-muted mt-0.5">当前处于默认仅管理员模式（未开启游客只读浏览）</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setDark((d) => !d)}
              className="w-9 h-9 rounded-lg border wb-border flex items-center justify-center wb-ink hover:opacity-80 shrink-0"
              aria-label="切换明暗主题"
            >
              {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>

          <div className="rounded-xl border wb-border wb-bg p-3.5 text-xs wb-muted leading-relaxed">
            本工作台默认仅限<strong className="wb-ink">「管理员登录后使用」</strong>。无需预配后台环境变量，直接输入管理员密码或后台 <code className="font-mono">ACCESS_PASSWORD</code> 即可登录解锁；登录后可在设置中按需开启<strong className="wb-ink">「游客模式」</strong>（开启后非管理员免登录仅可浏览主界面与操作界面，不可执行任何操作）。
          </div>

          <form onSubmit={handleGateLogin} className="space-y-3">
            <label className="flex flex-col gap-1.5 text-xs wb-muted">
              <span>管理员密码</span>
              <input
                type="password"
                autoFocus
                value={gatePw}
                onChange={(e) => setGatePw(e.target.value)}
                placeholder={
                  publicConfig?.hasAdminPassword
                    ? '输入管理员密码或 ACCESS_PASSWORD'
                    : '首次登录可直接输入并设定管理员密码'
                }
                className="h-11 px-3 rounded-lg border wb-border wb-bg wb-ink text-sm"
              />
            </label>

            {gateErr && <div className="text-xs text-red-600 dark:text-red-400">{gateErr}</div>}

            <button
              type="submit"
              disabled={gateLoading}
              className="w-full h-11 rounded-lg wb-accent text-sm font-medium inline-flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <ShieldCheck className="w-4 h-4" />
              <span>{gateLoading ? '正在验证...' : '登录管理员并进入工作台'}</span>
            </button>
          </form>
        </div>

        {toastMsg && (
          <div className="fixed bottom-4 right-4 z-50 px-4 py-2.5 rounded-lg border wb-border wb-panel shadow-lg text-xs font-medium wb-ink max-w-[90vw]">
            {toastMsg}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="h-dvh w-full wb-bg wb-ink overflow-hidden flex justify-center">
      <div
        className={`h-full w-full flex overflow-hidden transition-all ${
          forcedMobileShell
            ? 'max-w-[430px] border-x wb-border shadow-2xl relative'
            : ''
        }`}
      >
        {/* Mobile Sidebar Backdrop */}
        {sidebarOpen && (
          <div
            className={`${forcedMobileShell ? 'absolute' : 'fixed'} inset-0 z-30 bg-slate-950/45 ${
              isMobileLayout ? '' : 'hidden'
            }`}
            onClick={() => setSidebarOpen(false)}
          />
        )}

        {/* Left Sidebar */}
        <aside
          className={`${
            isMobileLayout
              ? `${forcedMobileShell ? 'absolute' : 'fixed'} inset-y-0 left-0 z-40 transition-transform duration-200 ${
                  sidebarOpen ? 'translate-x-0' : '-translate-x-full'
                }`
              : 'static'
          } w-[264px] shrink-0 wb-panel border-r wb-border flex flex-col`}
        >
          <div className="px-4 py-3.5 border-b wb-border flex items-center justify-between">
            <span className="font-display text-base font-bold tracking-tight wb-ink whitespace-nowrap">
              BCAI 工作台
            </span>
            {isMobileLayout && (
              <button
                type="button"
                onClick={() => setSidebarOpen(false)}
                className="p-1.5 rounded-lg wb-muted hover:bg-black/5 dark:hover:bg-white/5"
                aria-label="关闭侧边栏"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          {/* Admin Real-Time Storage & Sync Status Panel (Moved Above New Conversation for Mobile UX) */}
          {isAdmin && (
            <div className="mx-3 mt-3 p-2.5 rounded-xl border wb-border wb-bg space-y-1.5 text-[11px]">
              <div className="flex items-center justify-between gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setDbDrawerOpen(true);
                    setSidebarOpen(false);
                  }}
                  className="inline-flex items-center gap-1.5 wb-ink hover:wb-accent-text min-w-0"
                  title="查看与配置云端数据库"
                >
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      dbStatus.connected ? 'bg-emerald-600' : dbStatus.d1Bound ? 'bg-red-600' : 'bg-amber-500'
                    }`}
                  />
                  <span className="truncate">
                    数据库：{dbStatus.connected ? (dbStatus.provider ? `${dbStatus.provider}已连` : '已连通') : dbStatus.d1Bound ? '异常' : '本地回退'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setDbDrawerOpen(true);
                    setSidebarOpen(false);
                  }}
                  className="inline-flex items-center gap-1.5 wb-ink hover:wb-accent-text min-w-0"
                  title="查看与配置对象存储桶"
                >
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      bucketStatus.connected ? 'bg-emerald-600' : bucketStatus.configured ? 'bg-red-600' : 'bg-slate-400'
                    }`}
                  />
                  <span className="truncate">
                    存储桶：{bucketStatus.connected ? '已连' : bucketStatus.configured ? '异常' : '未配置'}
                  </span>
                </button>
              </div>

              <div className="pt-1 border-t wb-border flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => handleSyncConversations('auto')}
                  className="inline-flex items-center gap-1.5 wb-ink hover:wb-accent-text"
                  title="点击立即同步全部对话到已绑定的数据库 / 存储桶"
                >
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      syncStatus.status === 'success'
                        ? 'bg-emerald-600'
                        : syncStatus.status === 'syncing'
                        ? 'bg-amber-500 animate-pulse'
                        : syncStatus.status === 'error'
                        ? 'bg-red-600'
                        : 'bg-slate-400'
                    }`}
                  />
                  <span>
                    {syncStatus.status === 'success'
                      ? '同步历史：已成功'
                      : syncStatus.status === 'syncing'
                      ? '同步历史：进行中…'
                      : syncStatus.status === 'error'
                      ? '同步历史：失败'
                      : '同步历史：点击同步'}
                  </span>
                </button>
                <span className="font-mono text-[10px] wb-muted truncate max-w-[92px]" title={targetRepoUrl}>
                  {gitState.repo.split('/')[1] || gitState.repo}
                </span>
              </div>
            </div>
          )}

          <div className="p-3 flex gap-2">
            <button
              type="button"
              onClick={() => handleNewConversation(mode === 'chat' ? 'chat' : 'code')}
              className="flex-1 h-10 px-3 rounded-lg wb-accent text-xs sm:text-sm font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              <span>新建会话</span>
            </button>
            {isAdmin && (
              <button
                type="button"
                onClick={() => setExportModalOpen(true)}
                className="h-10 w-10 rounded-lg border wb-border flex items-center justify-center wb-ink hover:opacity-80 shrink-0"
                title="合并选择对话导出为 .txt"
              >
                <Download className="w-4 h-4" />
              </button>
            )}
          </div>

          {/* Conversation History (Strictly Admin-only) */}
          {isAdmin ? (
            <div className="flex-1 overflow-y-auto px-2 space-y-1 min-h-0">
              <div className="px-2 py-1 flex items-center justify-between text-[11px] font-medium wb-muted">
                <span>历史会话 ({conversations.length})</span>
                <button
                  type="button"
                  onClick={() => setExportModalOpen(true)}
                  className="wb-accent-text hover:underline"
                >
                  合并下载 .txt
                </button>
              </div>
              {conversations.map((c) => {
                const isSelected = c.id === activeConv?.id && (mode === 'code' || mode === 'chat' || mode === 'repo');
                const modeText = c.mode === 'code' ? '编程' : c.mode === 'repo' ? '仓库' : '对话';
                return (
                  <div
                    key={c.id}
                    className={`group flex items-center gap-1 rounded-lg px-2 py-1.5 transition-colors ${
                      isSelected ? 'wb-tint wb-ink' : 'hover:bg-black/[0.03] dark:hover:bg-white/[0.03]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setActiveId(c.id);
                        setMode(c.mode);
                        if (c.mode === 'repo') setRepoSubView('chat');
                        setSidebarOpen(false);
                      }}
                      className="flex-1 min-w-0 text-left"
                    >
                      <div className="text-xs sm:text-sm font-medium truncate">{c.title}</div>
                      <div className="flex items-center gap-1.5 text-[11px] wb-muted tabular-nums">
                        <span>{modeText}</span>
                        <span aria-hidden="true">·</span>
                        <span>{formatTimeShort(c.updatedAt)}</span>
                        {c.status === 'paused' && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-amber-600 dark:text-amber-400">已暂停</span>
                          </>
                        )}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteConversation(c.id)}
                      aria-label="删除对话"
                      className="w-7 h-7 rounded flex items-center justify-center wb-muted hover:text-red-600 opacity-70 group-hover:opacity-100 shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto px-3 py-2 space-y-2">
              <div className="rounded-xl border wb-border wb-bg p-3 space-y-2 text-xs">
                <div className="font-semibold wb-ink">工作区快捷切换</div>
                <button
                  type="button"
                  onClick={() => {
                    handleSwitchMode('code');
                    setSidebarOpen(false);
                  }}
                  className={`w-full h-9 px-3 rounded-lg flex items-center gap-2 text-left ${
                    mode === 'code' ? 'wb-tint wb-accent-text font-medium' : 'wb-ink hover:opacity-80'
                  }`}
                >
                  <Code2 className="w-4 h-4" />
                  <span>AI 编程区</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    handleSwitchMode('image');
                    setSidebarOpen(false);
                  }}
                  className={`w-full h-9 px-3 rounded-lg flex items-center gap-2 text-left ${
                    mode === 'image' ? 'wb-tint wb-accent-text font-medium' : 'wb-ink hover:opacity-80'
                  }`}
                >
                  <ImageIcon className="w-4 h-4" />
                  <span>AI 绘图区（负向词）</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    handleSwitchMode('chat');
                    setSidebarOpen(false);
                  }}
                  className={`w-full h-9 px-3 rounded-lg flex items-center gap-2 text-left ${
                    mode === 'chat' ? 'wb-tint wb-accent-text font-medium' : 'wb-ink hover:opacity-80'
                  }`}
                >
                  <MessageSquare className="w-4 h-4" />
                  <span>多模态对话</span>
                </button>
              </div>
              <p className="text-[11px] wb-muted px-1 leading-relaxed">
                当前已开启「游客只读模式」：非管理员可免登录查看主界面与操作界面（编程区、绘图区、对话区），但除管理员外任何人不可执行发送、生成、保存或配置操作。
              </p>
            </div>
          )}

          {/* Bottom Workspace Tools: Exact Order Requested */}
          <div className="p-3 border-t wb-border space-y-1">
            {isAdmin && (
              <>
                {/* 1. 仓库连接 (MOVED ABOVE 数据库与文件 D1) */}
                <button
                  type="button"
                  onClick={() => {
                    handleSwitchMode('repo');
                    setSidebarOpen(false);
                  }}
                  className={`w-full h-9 px-3 rounded-lg text-left text-xs font-medium flex items-center gap-2.5 ${
                    mode === 'repo' ? 'wb-tint wb-accent-text' : 'wb-ink hover:bg-black/[0.04] dark:hover:bg-white/[0.04]'
                  }`}
                >
                  <FolderGit2 className="w-4 h-4 wb-muted shrink-0" />
                  <span className="truncate">仓库连接 ({gitState.provider.toUpperCase()})</span>
                </button>

                {/* 2. 数据库与文件 (D1 & 存储桶) */}
                <button
                  type="button"
                  onClick={() => {
                    setDbDrawerOpen(true);
                    setSidebarOpen(false);
                  }}
                  className="w-full h-9 px-3 rounded-lg text-left text-xs font-medium wb-ink hover:bg-black/[0.04] dark:hover:bg-white/[0.04] flex items-center gap-2.5"
                >
                  <Database className="w-4 h-4 wb-muted shrink-0" />
                  <span className="truncate">数据库与文件 (D1)</span>
                </button>

                {/* 3. 连接器中心 */}
                <button
                  type="button"
                  onClick={() => {
                    handleSwitchMode('connectors');
                    setSidebarOpen(false);
                  }}
                  className={`w-full h-9 px-3 rounded-lg text-left text-xs font-medium flex items-center gap-2.5 ${
                    mode === 'connectors' ? 'wb-tint wb-accent-text' : 'wb-ink hover:bg-black/[0.04] dark:hover:bg-white/[0.04]'
                  }`}
                >
                  <Plug className="w-4 h-4 wb-muted shrink-0" />
                  <span className="truncate">连接器中心（网盘/邮箱）</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => {
                setSettingsTab('appearance');
                setSettingsModalOpen(true);
                setSidebarOpen(false);
              }}
              className="w-full h-9 px-3 rounded-lg text-left text-xs font-medium wb-ink hover:bg-black/[0.04] dark:hover:bg-white/[0.04] flex items-center gap-2.5"
            >
              <Palette className="w-4 h-4 wb-muted shrink-0" />
              <span className="truncate">主题外观与布局 (6款)</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setSettingsTab('guides');
                setSettingsModalOpen(true);
                setSidebarOpen(false);
              }}
              className="w-full h-9 px-3 rounded-lg text-left text-xs font-medium wb-ink hover:bg-black/[0.04] dark:hover:bg-white/[0.04] flex items-center gap-2.5"
            >
              <BookOpen className="w-4 h-4 wb-muted shrink-0" />
              <span className="truncate">免费模型与接入指南</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setDeployModalOpen(true);
                setSidebarOpen(false);
              }}
              className="w-full h-9 px-3 rounded-lg text-left text-xs font-medium wb-ink hover:bg-black/[0.04] dark:hover:bg-white/[0.04] flex items-center gap-2.5"
            >
              <Rocket className="w-4 h-4 wb-muted shrink-0" />
              <span className="truncate">部署和使用</span>
            </button>

            {isAdmin ? (
              <button
                type="button"
                onClick={() => {
                  setSettingsTab('providers');
                  setSettingsModalOpen(true);
                  setSidebarOpen(false);
                }}
                className="w-full h-9 px-3 rounded-lg text-left text-xs font-medium wb-ink hover:bg-black/[0.04] dark:hover:bg-white/[0.04] flex items-center gap-2.5"
              >
                <Settings className="w-4 h-4 wb-muted shrink-0" />
                <span className="truncate">外接 API 与系统设置</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setAuthModalOpen(true);
                  setSidebarOpen(false);
                }}
                className="w-full h-9 px-3 rounded-lg text-left text-xs font-medium wb-accent-text wb-tint hover:opacity-90 flex items-center gap-2.5"
              >
                <Lock className="w-4 h-4 shrink-0" />
                <span className="truncate">管理员登录</span>
              </button>
            )}
          </div>
        </aside>

        {/* Main Content */}
        <main className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
          {/* Top Header: Mobile-friendly spacing so Sidebar & Image buttons are always visible */}
          <header className="h-14 px-2 sm:px-4 border-b wb-border wb-panel flex items-center justify-between gap-1.5 sm:gap-2 shrink-0 min-w-0">
            <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-1">
              {isMobileLayout && (
                <button
                  type="button"
                  onClick={() => setSidebarOpen(true)}
                  className="w-9 h-9 rounded-lg border wb-border flex items-center justify-center shrink-0"
                  aria-label="打开侧边栏"
                >
                  <Menu className="w-4 h-4" />
                </button>
              )}

              <div className="flex items-center gap-0.5 sm:gap-1 p-1 rounded-lg wb-bg border wb-border overflow-x-auto no-scrollbar max-w-full">
                {modeTabs.map(([mKey, label, Icon]) => (
                  <button
                    key={mKey}
                    type="button"
                    onClick={() => handleSwitchMode(mKey)}
                    className={`h-8 px-2 sm:px-3 rounded-md text-xs font-medium inline-flex items-center gap-1 sm:gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                      mode === mKey ? 'wb-panel wb-ink shadow-sm' : 'wb-muted hover:wb-ink'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
              {mode !== 'image' && mode !== 'connectors' && activeConv && (
                <ModelSelectorPopover
                  models={allModels}
                  providers={providers}
                  providerStatuses={providerStatuses}
                  selectedModelId={activeConv.modelId}
                  selectedProviderId={activeConv.providerId}
                  isAdmin={isAdmin}
                  onSelect={handleSelectModel}
                  onProbeAll={handleProbeAll}
                  onOpenSettings={() => {
                    setSettingsTab('providers');
                    setSettingsModalOpen(true);
                  }}
                  probingAll={probingAll}
                />
              )}

              {/* Toggle Collapsible Conversation Info Panel (Mobile-Friendly Viewport Control) */}
              {activeConv && (mode === 'code' || mode === 'chat' || (mode === 'repo' && repoSubView === 'chat')) && (
                <button
                  type="button"
                  onClick={() => setChatTopInfoExpanded((v) => !v)}
                  className={`h-9 sm:h-10 px-2 sm:px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 ${
                    chatTopInfoExpanded
                      ? 'border-blue-500/50 wb-tint wb-accent-text'
                      : 'wb-border wb-ink hover:opacity-80'
                  }`}
                  title={chatTopInfoExpanded ? '收拢对话框上方信息区，让出更多对话视野' : '展开当前对话状态与仓库绑定信息'}
                  aria-label="切换查看当前对话信息"
                >
                  <span className="relative inline-flex items-center">
                    <Info className="w-3.5 h-3.5" />
                    {isStreaming && (
                      <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
                    )}
                  </span>
                  <span className="hidden sm:inline">对话信息</span>
                </button>
              )}

              {/* Desktop-only header controls (Moved into Settings -> 主题外观与布局 on Mobile) */}
              {!isMobileLayout && (
                <>
                  <button
                    type="button"
                    onClick={cycleLayoutMode}
                    className="h-9 sm:h-10 px-2 sm:px-2.5 rounded-lg border wb-border flex items-center justify-center gap-1 wb-ink hover:opacity-80 shrink-0"
                    title="切换手机或电脑布局"
                    aria-label="切换手机或电脑布局"
                  >
                    <Smartphone className="w-4 h-4" />
                    <span className="hidden xl:inline text-xs">手机布局</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setSettingsTab('appearance');
                      setSettingsModalOpen(true);
                    }}
                    className="w-9 h-9 sm:w-10 sm:h-10 rounded-lg border wb-border hidden sm:flex items-center justify-center wb-ink hover:opacity-80 shrink-0"
                    title="选择主题配色（6款）"
                    aria-label="选择主题配色"
                  >
                    <Palette className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    onClick={() => setDark((d) => !d)}
                    className="w-9 h-9 sm:w-10 sm:h-10 rounded-lg border wb-border flex items-center justify-center wb-ink hover:opacity-80 shrink-0"
                    aria-label="切换明暗主题"
                    title="切换明暗主题"
                  >
                    {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
                  </button>
                </>
              )}

              {/* Admin Login / Profile Button */}
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                className={`h-9 sm:h-10 px-2 sm:px-3 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                  isAdmin ? 'border-emerald-500/50 wb-tint wb-accent-text' : 'wb-border wb-ink hover:opacity-80'
                }`}
                title="管理员登录与密码设置"
              >
                {isAdmin ? <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" /> : <Lock className="w-3.5 h-3.5" />}
                <span className="hidden sm:inline">{isAdmin ? '管理员已登录' : '管理员'}</span>
              </button>
            </div>
          </header>

          {/* Active Viewport */}
          {mode === 'image' ? (
            <ImageWorkspace
              isAdmin={isAdmin}
              bucketConnected={bucketStatus.connected}
              workersAiProvider={workersAiProvider}
              onSaveImageToDb={handleSaveImageToDb}
              onDeleteSyncedImage={handleDeleteSyncedImage}
              onPullCloudImages={handlePullCloudImages}
              onShowToast={showToast}
              onOpenAuthModal={() => setAuthModalOpen(true)}
              onLimitAlert={(alert, handlers, selectableModels) =>
                setLimitAlertState({ alert, selectableModels, ...handlers })
              }
            />
          ) : mode === 'connectors' && isAdmin ? (
            <ConnectorsWorkspace onShowToast={showToast} />
          ) : mode === 'repo' && isAdmin && repoSubView === 'browser' ? (
            <GitHubWorkspace
              gitProvider={gitState.provider}
              gitHostUrl={gitState.hostUrl}
              gitUser={gitState.user}
              gitToken={gitState.token}
              oauthConfigured={Boolean(publicConfig?.githubOAuthConfigured)}
              oauthProviders={publicConfig?.gitOAuthProviders}
              appUrl={publicConfig?.appUrl || (typeof window !== 'undefined' ? window.location.origin : '')}
              targetRepoUrl={targetRepoUrl}
              selectedRepo={gitState.repo}
              selectedBranch={gitState.branch}
              confirmBeforeRepoSave={codingFeatures.confirmBeforeRepoSave}
              onChangeProvider={(provider, hostUrl) => setGitState((prev) => ({ ...prev, provider, hostUrl, user: null, token: '' }))}
              onSaveTargetRepoUrl={handleSaveTargetRepoUrl}
              onChangeRepoBranch={(repo, branch) => setGitState((prev) => ({ ...prev, repo, branch }))}
              onOAuthConnect={handleGitOAuth}
              onTokenConnect={handleGitTokenConnect}
              onDisconnect={handleGitDisconnect}
              onStartRepoChat={handleStartRepoChat}
              pendingCodeToPush={pendingRepoCode}
              onClearPendingCode={() => setPendingRepoCode(null)}
            />
          ) : mode === 'repo' && isAdmin && activeConv ? (
            <div className="flex-1 flex flex-col min-h-0 min-w-0">
              <div className="px-3 sm:px-4 py-1.5 wb-panel border-b wb-border flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="wb-muted truncate">
                  仓库协同：<code className="font-mono">{activeConv.repoFullName || gitState.repo}</code>
                </span>
                <button
                  type="button"
                  onClick={() => setRepoSubView('browser')}
                  className="wb-accent-text hover:underline font-medium whitespace-nowrap"
                >
                  打开仓库文件树与分支推送面板
                </button>
              </div>
              <ChatWorkspace
                conversation={activeConv}
                allConversations={conversations}
                activeModel={activeModel}
                providerStatus={providerStatuses[activeConv.providerId]}
                isStreaming={isStreaming}
                writePhase={writePhase}
                activeStreamModel={activeStreamModel}
                streamStartedAt={streamStartedAt}
                autoContinue={autoContinue}
                autoContinueRound={autoContinueRound}
                completenessDetail={completenessDetail}
                onToggleAutoContinue={() => setAutoContinue((v) => !v)}
                topInfoExpanded={chatTopInfoExpanded}
                onCopyConversation={handleCopyConversation}
                isAdmin={isAdmin}
                codingFeatures={codingFeatures}
                isMobileLayout={isMobileLayout}
                connectors={connectors}
                gitRepos={gitRepos}
                onSend={handleSendMessage}
                onStopStream={() => abortRef.current?.abort()}
                onTogglePauseSession={handleTogglePauseSession}
                onResumePartial={handleResumePartial}
                onClearAttachedFile={() =>
                  setConversations((prev) =>
                    prev.map((c) =>
                      c.id === activeConv.id
                        ? { ...c, attachedFilePath: undefined, attachedFileContent: undefined }
                        : c
                    )
                  )
                }
                onBatchPushBlocksToRepo={handleChatBatchPushBlocks}
                onSaveProjectToConnector={handleSaveProjectToConnector}
                onAppendLocalExchange={handleAppendLocalExchange}
                onConnectConvRepo={handleConnectConvRepo}
                onDisconnectConvRepo={handleDisconnectConvRepo}
                onInspectConvRepo={handleInspectConvRepo}
                onConfirmPlanAndWrite={handleConfirmPlanAndWrite}
                onOpenAuthModal={() => setAuthModalOpen(true)}
                onSwitchToChatMode={() => handleSwitchMode('chat')}
                onOpenImageTab={() => handleSwitchMode('image')}
                repoConnected={Boolean(gitState.user)}
                onOpenRepoTab={() => setRepoSubView('browser')}
                onOpenConnectorsTab={() => handleSwitchMode('connectors')}
                onOpenExportModal={() => setExportModalOpen(true)}
                onShowToast={showToast}
              />
            </div>
          ) : (
            activeConv && (
              <ChatWorkspace
                conversation={activeConv}
                allConversations={conversations}
                activeModel={activeModel}
                providerStatus={providerStatuses[activeConv.providerId]}
                isStreaming={isStreaming}
                writePhase={writePhase}
                activeStreamModel={activeStreamModel}
                streamStartedAt={streamStartedAt}
                autoContinue={autoContinue}
                autoContinueRound={autoContinueRound}
                completenessDetail={completenessDetail}
                onToggleAutoContinue={() => setAutoContinue((v) => !v)}
                topInfoExpanded={chatTopInfoExpanded}
                onCopyConversation={handleCopyConversation}
                isAdmin={isAdmin}
                codingFeatures={codingFeatures}
                isMobileLayout={isMobileLayout}
                connectors={connectors}
                gitRepos={gitRepos}
                onSend={handleSendMessage}
                onStopStream={() => abortRef.current?.abort()}
                onTogglePauseSession={handleTogglePauseSession}
                onResumePartial={handleResumePartial}
                onClearAttachedFile={() =>
                  setConversations((prev) =>
                    prev.map((c) =>
                      c.id === activeConv.id
                        ? { ...c, attachedFilePath: undefined, attachedFileContent: undefined }
                        : c
                    )
                  )
                }
                onBatchPushBlocksToRepo={handleChatBatchPushBlocks}
                onSaveProjectToConnector={handleSaveProjectToConnector}
                onAppendLocalExchange={handleAppendLocalExchange}
                onConnectConvRepo={handleConnectConvRepo}
                onDisconnectConvRepo={handleDisconnectConvRepo}
                onInspectConvRepo={handleInspectConvRepo}
                onConfirmPlanAndWrite={handleConfirmPlanAndWrite}
                onOpenAuthModal={() => setAuthModalOpen(true)}
                onSwitchToChatMode={() => handleSwitchMode('chat')}
                onOpenImageTab={() => handleSwitchMode('image')}
                repoConnected={Boolean(gitState.user)}
                onOpenRepoTab={() => {
                  setMode('repo');
                  setRepoSubView('browser');
                }}
                onOpenConnectorsTab={() => handleSwitchMode('connectors')}
                onOpenExportModal={() => setExportModalOpen(true)}
                onShowToast={showToast}
              />
            )
          )}
        </main>
      </div>

      {/* Toast Notification */}
      {toastMsg && (
        <div className="fixed bottom-4 right-4 z-50 px-4 py-2.5 rounded-lg border wb-border wb-panel shadow-lg text-xs font-medium wb-ink max-w-[90vw]">
          {toastMsg}
        </div>
      )}

      {/* Modals & Drawers */}
      <AuthPlanModal
        open={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        publicConfig={publicConfig}
        selectedPlan={settings.plan}
        onSelectPlan={(plan) => setSettings((prev) => ({ ...prev, plan }))}
        isAdmin={isAdmin}
        guestMode={Boolean(publicConfig?.guestMode)}
        onToggleGuestMode={handleToggleGuestMode}
        onAdminLoggedIn={(token) => {
          syncAdminToken(token);
          setIsAdmin(true);
          showToast('管理员已登录，全站功能与管理区已解锁');
          loadConfigAndAuth(token);
        }}
        onAdminLoggedOut={() => {
          syncAdminToken('');
          setIsAdmin(false);
          showToast('已退出管理员登录');
          loadConfigAndAuth('');
        }}
        onPasswordUpdated={(msg) => {
          showToast(msg);
          loadConfigAndAuth();
        }}
      />

      <SettingsModal
        open={settingsModalOpen}
        initialTab={settingsTab}
        onClose={() => setSettingsModalOpen(false)}
        isAdmin={isAdmin}
        guestMode={Boolean(publicConfig?.guestMode)}
        onToggleGuestMode={handleToggleGuestMode}
        codingFeatures={codingFeatures}
        onUpdateCodingFeatures={(next) => {
          if (!isAdmin) {
            showToast('仅管理员登录后可修改系统设置');
            setAuthModalOpen(true);
            return;
          }
          setCodingFeatures(next);
        }}
        providers={providers}
        providerStatuses={providerStatuses}
        publicConfig={publicConfig}
        temperature={settings.temperature}
        onChangeTemperature={(temperature) => {
          if (!isAdmin) {
            showToast('仅管理员登录后可修改生成温度');
            setAuthModalOpen(true);
            return;
          }
          setSettings((prev) => ({ ...prev, temperature }));
        }}
        themeId={themeId}
        onChangeTheme={(id) => {
          setThemeId(id);
          showToast('主题配色已切换');
        }}
        dark={dark}
        onToggleDark={() => setDark((d) => !d)}
        layoutMode={layoutMode}
        onChangeLayoutMode={(m) => {
          setLayoutMode(m);
          showToast(m === 'mobile' ? '已切换手机布局' : m === 'desktop' ? '已切换电脑布局' : '已切换自适应布局');
        }}
        onSaveProvider={handleSaveProvider}
        onDeleteProvider={handleDeleteProvider}
        onProbeProvider={handleProbeProvider}
        onProbeAll={handleProbeAll}
        onClearAllConversations={() => {
          if (!isAdmin) {
            showToast('仅管理员登录后可清空历史对话');
            setAuthModalOpen(true);
            return;
          }
          const fresh = createInitialConversation(
            'code',
            undefined,
            undefined,
            pickBestDefaultModel('code', publicConfig, providers)
          );
          setConversations([fresh]);
          setActiveId(fresh.id);
          setSettingsModalOpen(false);
          showToast('已清空所有历史对话');
        }}
      />

      <RepoSaveConfirmModal
        pending={pendingRepoSaveModal}
        saving={savingRepoFiles}
        onCancel={() => setPendingRepoSaveModal(null)}
        onConfirm={async (updated) => {
          await executeBatchPushToRepo(updated);
          setPendingRepoSaveModal(null);
        }}
      />

      {isAdmin && (
        <DatabaseDrawer
          open={dbDrawerOpen}
          onClose={() => setDbDrawerOpen(false)}
          conversations={conversations}
          onRestoreConversations={(restored) => {
            setConversations(restored);
            if (restored[0]) setActiveId(restored[0].id);
          }}
          dbStatus={dbStatus}
          bucketStatus={bucketStatus}
          syncStatus={syncStatus}
          onRefreshStatuses={refreshStorageStatuses}
          onSyncConversations={handleSyncConversations}
        />
      )}

      <DeployModal
        open={deployModalOpen}
        onClose={() => setDeployModalOpen(false)}
        targetRepoUrl={targetRepoUrl}
        onSaveTargetRepoUrl={handleSaveTargetRepoUrl}
        onOpenGitHubTab={() => {
          if (!isAdmin) {
            setAuthModalOpen(true);
            showToast('请先登录管理员后进入仓库协同');
            return;
          }
          setMode('repo');
          setRepoSubView('browser');
        }}
      />

      <ConversationExportModal
        open={exportModalOpen}
        onClose={() => setExportModalOpen(false)}
        conversations={conversations}
        onExported={(name, count) => showToast(`已合并 ${count} 个会话导出为 ${name}`)}
      />

      <ModelLimitModal
        alert={limitAlertState?.alert || null}
        selectableModels={limitAlertState?.selectableModels}
        onClose={() => setLimitAlertState(null)}
        onContinuePartial={limitAlertState?.onContinuePartial}
        onRetryCurrent={limitAlertState?.onRetry}
        onSwitchToRecommended={limitAlertState?.onSwitchModel}
        onOpenSettings={() => {
          setSettingsTab('providers');
          setSettingsModalOpen(true);
        }}
      />
    </div>
  );
}
