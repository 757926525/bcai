import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CloudDownload,
  CloudUpload,
  Copy,
  Database,
  Dices,
  Download,
  HardDrive,
  Image as ImageIcon,
  ImagePlus,
  Lock,
  Maximize2,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  DEFAULT_EXTERNAL_IMAGE_PROVIDERS,
  IMAGE_STYLE_PRESETS,
  ORIGINAL_IMAGE_MODELS,
} from '../data/models';
import {
  ConnectionState,
  ExternalImageProvider,
  ExternalProvider,
  GeneratedImageCard,
  ImageModelOption,
  ImageModelStatusInfo,
  ImageProviderType,
  ImageReferenceItem,
  SelectableAlertModel,
} from '../types';
import { formatDateTime, loadLocalJson, saveLocalJson, uid } from '../utils/format';
import {
  clearGalleryImages,
  loadGalleryImages,
  removeGalleryImage,
  upsertGalleryImage,
} from '../utils/imageStore';
import {
  classifyLimitError,
  ModelLimitAlert,
  pickFallbackImageModel,
} from '../utils/limitAlerts';

export interface SaveImageResult {
  ok: boolean;
  dbAssetId?: string;
  bucketKey?: string;
  syncedAt?: string;
}

interface ImageWorkspaceProps {
  isAdmin: boolean;
  bucketConnected: boolean;
  workersAiProvider?: ExternalProvider;
  onSaveImageToDb: (card: GeneratedImageCard, target?: 'db' | 'bucket') => Promise<SaveImageResult>;
  onDeleteSyncedImage?: (card: GeneratedImageCard) => Promise<void>;
  onPullCloudImages?: () => Promise<GeneratedImageCard[]>;
  onShowToast?: (msg: string) => void;
  onOpenAuthModal?: () => void;
  onLimitAlert?: (
    alert: ModelLimitAlert,
    handlers?: { onRetry?: () => void; onSwitchModel?: (nextModelId: string) => void },
    selectableModels?: SelectableAlertModel[]
  ) => void;
}

const LS_IMG_PROVIDERS = 'bcai.imageProviders.v1';
const MAX_REF_IMAGES = 6;

const STATUS_META: Record<ConnectionState, { dot: string; label: string; text: string }> = {
  connected: {
    dot: 'bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.65)]',
    label: '可用',
    text: 'text-emerald-700 dark:text-emerald-400',
  },
  limited: {
    dot: 'bg-amber-500 shadow-[0_0_6px_rgba(245,158,11,0.55)]',
    label: '限流/队列',
    text: 'text-amber-700 dark:text-amber-400',
  },
  checking: {
    dot: 'bg-blue-500 animate-pulse',
    label: '检测中',
    text: 'text-blue-600 dark:text-blue-400',
  },
  error: {
    dot: 'bg-red-500',
    label: '异常',
    text: 'text-red-600 dark:text-red-400',
  },
  unconfigured: {
    dot: 'bg-slate-400 dark:bg-slate-500',
    label: '未检测/未配',
    text: 'text-slate-500 dark:text-slate-400',
  },
};

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result || ''));
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

function getExtFromDataUrl(url: string): string {
  const m = /^data:image\/([a-zA-Z0-9+]+);/i.exec(url || '');
  const sub = (m?.[1] || '').toLowerCase();
  if (sub === 'jpeg' || sub === 'jpg') return 'jpg';
  if (sub === 'webp') return 'webp';
  if (sub === 'gif') return 'gif';
  return 'png';
}

function parseDimRatio(sizeStr?: string): number | null {
  if (!sizeStr) return null;
  const m = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(sizeStr.trim());
  if (!m) return null;
  const w = Number(m[1]);
  const h = Number(m[2]);
  if (!w || !h) return null;
  return Math.min(Math.max(w / h, 0.45), 2.5);
}

/** Compress & normalize uploaded reference image on client canvas so multi-image payloads stay lean & reliable */
function readAndCompressImageFile(file: File, maxEdge = 1024): Promise<ImageReferenceItem> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`读取图片「${file.name}」失败`));
    reader.onload = () => {
      const rawUrl = String(reader.result || '');
      const img = new Image();
      img.onerror = () => reject(new Error(`无法解析图片「${file.name}」`));
      img.onload = () => {
        const nw = img.naturalWidth || img.width;
        const nh = img.naturalHeight || img.height;
        const scale = Math.min(1, maxEdge / Math.max(nw, nh));
        const tw = Math.max(1, Math.round(nw * scale));
        const th = Math.max(1, Math.round(nh * scale));
        const canvas = document.createElement('canvas');
        canvas.width = tw;
        canvas.height = th;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve({
            id: uid(),
            name: file.name || 'ref.png',
            mimeType: file.type || 'image/png',
            dataUrl: rawUrl,
            size: file.size,
            width: nw,
            height: nh,
          });
          return;
        }
        const preserveAlpha = file.type === 'image/png' && file.size < 1.2 * 1024 * 1024 && scale === 1;
        if (!preserveAlpha) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, tw, th);
        }
        ctx.drawImage(img, 0, 0, tw, th);
        const outMime = preserveAlpha ? 'image/png' : 'image/jpeg';
        const outUrl = preserveAlpha ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.86);
        resolve({
          id: uid(),
          name: file.name || `ref.${outMime === 'image/png' ? 'png' : 'jpg'}`,
          mimeType: outMime,
          dataUrl: outUrl,
          size: Math.round((outUrl.length * 3) / 4),
          width: tw,
          height: th,
        });
      };
      img.src = rawUrl;
    };
    reader.readAsDataURL(file);
  });
}

const IMG2IMG_MODE_LABELS: Record<string, string> = {
  native: '原生图生图',
  'native-multi': '原生多图融合',
  'native+vision-fusion': '原生+多图视觉融合',
  'vision-fusion': '视觉解析图生图',
  'vision-fusion-multi': '多图视觉融合',
  'no-vision-fallback': '参考图未接入视觉解析',
};

const NEGATIVE_PRESETS = [
  'low quality, blurry, watermark, text, deformed, bad anatomy',
  '模糊, 低分辨率, 水印, 文字, 多余手指, 畸形肢体, 过曝',
];

const QUICK_SIZES: Array<{ value: string; label: string; short: string }> = [
  { value: '1024x1024', label: '1:1 方图 (1024×1024)', short: '1:1' },
  { value: '1280x704', label: '16:9 横屏高清 (1280×704)', short: '16:9' },
  { value: '704x1280', label: '9:16 竖屏海报 (704×1280)', short: '9:16' },
  { value: '1024x768', label: '4:3 标准横图 (1024×768)', short: '4:3' },
  { value: '768x1024', label: '3:4 标准竖图 (768×1024)', short: '3:4' },
  { value: '1216x832', label: '3:2 摄影横幅 (1216×832)', short: '3:2' },
  { value: '832x1216', label: '2:3 人像摄影 (832×1216)', short: '2:3' },
  { value: '1344x576', label: '21:9 超宽银幕 (1344×576)', short: '21:9' },
  { value: '512x512', label: '1:1 极速预览 (512×512)', short: '512' },
];

const TEXT_ONLY_HINT_PATTERN =
  /^(deepseek-(chat|reasoner|coder|v\d|r\d)|gpt-(3\.5|4(?!.*image)|5|o1|o3)|claude-|grok-|moonshot-|glm-|ernie-|qwen[-/]?(?!image)\d|llama[-/]?\d|mistral-|mixtral-|gemma|phi-|gemini-(?!.*image)|@cf\/(meta\/llama|qwen\/|deepseek-ai\/)|.*-(instruct|chat|coder|reasoner|embed|whisper|tts))/i;

interface CombinedModelItem extends ImageModelOption {
  groupLabel: string;
  rawModelId?: string;
  provider?: ExternalImageProvider;
}

export const ImageWorkspace: React.FC<ImageWorkspaceProps> = ({
  isAdmin,
  bucketConnected,
  workersAiProvider,
  onSaveImageToDb,
  onDeleteSyncedImage,
  onPullCloudImages,
  onShowToast,
  onOpenAuthModal,
  onLimitAlert,
}) => {
  const [prompt, setPrompt] = useState('');
  const [negativePrompt, setNegativePrompt] = useState('');
  const [modelId, setModelId] = useState(ORIGINAL_IMAGE_MODELS[0].id);
  const [stylePreset, setStylePreset] = useState<string>('none');
  const [enhanceMode, setEnhanceMode] = useState<'enhance' | 'translate' | 'none'>('enhance');
  const [size, setSize] = useState('1024x1024');
  const [widthText, setWidthText] = useState('1024');
  const [heightText, setHeightText] = useState('1024');
  const [steps, setSteps] = useState(ORIGINAL_IMAGE_MODELS[0].defaultSteps);
  const [guidance, setGuidance] = useState(7.5);
  const [seed, setSeed] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(true);
  const [showExternalPanel, setShowExternalPanel] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [probingModels, setProbingModels] = useState(false);
  const [modelStatuses, setModelStatuses] = useState<Record<string, ImageModelStatusInfo>>({});
  const [lastProbedAt, setLastProbedAt] = useState<string>('');
  const [syncingAll, setSyncingAll] = useState(false);
  const [pullingCloud, setPullingCloud] = useState(false);
  const [savingCardId, setSavingCardId] = useState<string | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [cards, setCards] = useState<GeneratedImageCard[]>([]);
  const [actualSizes, setActualSizes] = useState<Record<string, string>>({});
  const [lightboxCard, setLightboxCard] = useState<GeneratedImageCard | null>(null);
  const [copiedPromptId, setCopiedPromptId] = useState<string | null>(null);

  // Multi-image img2img state
  const [refImages, setRefImages] = useState<ImageReferenceItem[]>([]);
  const [img2imgStrength, setImg2imgStrength] = useState<number>(0.7);
  const [fusionMode, setFusionMode] = useState<'fusion' | 'style' | 'subject'>('fusion');
  const [draggingOverRef, setDraggingOverRef] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const modelMenuRef = useRef<HTMLDivElement | null>(null);
  const galleryLoadedRef = useRef(false);

  const [externalImageProviders, setExternalImageProviders] = useState<ExternalImageProvider[]>(() => {
    const saved = loadLocalJson<ExternalImageProvider[]>(LS_IMG_PROVIDERS, []);
    return saved.length > 0 ? saved : DEFAULT_EXTERNAL_IMAGE_PROVIDERS;
  });

  useEffect(() => {
    saveLocalJson(LS_IMG_PROVIDERS, externalImageProviders);
  }, [externalImageProviders]);

  // Close custom model dropdown on outside click
  useEffect(() => {
    if (!modelMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (modelMenuRef.current && !modelMenuRef.current.contains(e.target as Node)) {
        setModelMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [modelMenuOpen]);

  // Load persisted generated images from IndexedDB on mount
  useEffect(() => {
    let cancelled = false;
    loadGalleryImages().then((saved) => {
      if (cancelled) return;
      galleryLoadedRef.current = true;
      if (saved.length > 0) {
        setCards((prev) => {
          const existingIds = new Set(prev.map((x) => x.id));
          return [...prev, ...saved.filter((s) => !existingIds.has(s.id))];
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const externalModelOptions = useMemo<CombinedModelItem[]>(
    () =>
      externalImageProviders
        .filter((p) => p.enabled && p.modelId.trim())
        .map((p) => ({
          id: `ext:${p.id}::${p.modelId}`,
          rawModelId: p.modelId,
          provider: p,
          groupLabel: '外接免费 / 兼容绘图接口',
          name: `${p.name} · ${p.modelId}`,
          providerType: p.providerType,
          defaultSteps: p.providerType === 'siliconflow' ? 20 : 24,
          maxSteps: 40,
          supportsCustomSize: true,
          supportsNegativePrompt: true,
          supportsGuidance: p.providerType !== 'openai-image',
          supportsImg2Img: true,
          maxReferenceImages: 6,
          requiresKey: true,
          badge: p.apiKey.trim() ? '已填 Key' : '需 Key',
          quotaSummary: p.apiKey ? '外接凭证已填写 · 点击检测实时连通状态' : '需在「外接免费绘图 API」中填写密钥',
        })),
    [externalImageProviders]
  );

  const builtinPollinations = useMemo<CombinedModelItem[]>(
    () =>
      ORIGINAL_IMAGE_MODELS.filter((m) => m.providerType === 'pollinations').map((m) => ({
        ...m,
        groupLabel: '内置免 Key 极速引擎（Pollinations）',
      })),
    []
  );
  const builtinCommunity = useMemo<CombinedModelItem[]>(
    () =>
      ORIGINAL_IMAGE_MODELS.filter((m) => m.providerType === 'aihorde').map((m) => ({
        ...m,
        groupLabel: '内置旗舰大模型（Juggernaut / Pony / Qwen-Image 2.1 / DreamShaper）',
      })),
    []
  );
  const builtinWorkers = useMemo<CombinedModelItem[]>(
    () =>
      ORIGINAL_IMAGE_MODELS.filter((m) => m.providerType === 'workers-ai').map((m) => ({
        ...m,
        groupLabel: 'Cloudflare Workers AI 免费绘图',
      })),
    []
  );

  const allCombinedModels = useMemo<CombinedModelItem[]>(
    () => [...builtinPollinations, ...builtinCommunity, ...builtinWorkers, ...externalModelOptions],
    [builtinPollinations, builtinCommunity, builtinWorkers, externalModelOptions]
  );

  const selectedBuiltin = ORIGINAL_IMAGE_MODELS.find((m) => m.id === modelId);
  const selectedExternal = externalModelOptions.find((m) => m.id === modelId);
  const selectedMeta = selectedExternal || selectedBuiltin || ORIGINAL_IMAGE_MODELS[0];
  const selectedStatus = modelStatuses[selectedMeta.id] || {
    status: (selectedExternal && !selectedExternal.provider?.apiKey.trim() ? 'unconfigured' : 'unconfigured') as ConnectionState,
    message: isAdmin ? '点击右侧「检测状态」获取实时连通状态' : '登录后可检测实时节点状态',
  };

  const requireAdminDraw = useCallback(
    (tip = '当前为游客只读模式，仅管理员登录后可操作绘图'): boolean => {
      if (isAdmin) return true;
      onShowToast?.(tip);
      onOpenAuthModal?.();
      return false;
    },
    [isAdmin, onShowToast, onOpenAuthModal]
  );

  // Real live probe for ALL image models
  const probeAllImageModels = useCallback(
    async (silent = false) => {
      if (!isAdmin) return;
      setProbingModels(true);
      setModelStatuses((prev) => {
        const next: Record<string, ImageModelStatusInfo> = { ...prev };
        for (const m of allCombinedModels) {
          next[m.id] = { status: 'checking', message: '正在探测实时节点状态…' };
        }
        return next;
      });
      try {
        const res = await fetch('/api/image/probe', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            externalProviders: externalImageProviders.filter((p) => p.enabled && p.modelId.trim()),
          }),
        });
        if (!res.ok) {
          const j = await res.json().catch(() => ({}));
          throw new Error(j?.error || `HTTP ${res.status}`);
        }
        const data = (await res.json()) as {
          statuses: Record<string, ImageModelStatusInfo>;
          checkedAt?: string;
        };
        if (data?.statuses) {
          setModelStatuses(data.statuses);
          setLastProbedAt(data.checkedAt || new Date().toISOString());
          if (!silent) {
            const vals = Object.values(data.statuses);
            const okCnt = vals.filter((v) => v.status === 'connected').length;
            const limCnt = vals.filter((v) => v.status === 'limited').length;
            onShowToast?.(`已完成绘图模型实时探测：${okCnt} 个可用，${limCnt} 个限流/队列中`);
          }
        }
      } catch (err: any) {
        if (!silent) onShowToast?.(err?.message || '检测绘图模型状态失败');
        setModelStatuses((prev) => {
          const next = { ...prev };
          for (const m of allCombinedModels) {
            if (next[m.id]?.status === 'checking') {
              next[m.id] = { status: 'error', message: err?.message || '检测失败' };
            }
          }
          return next;
        });
      } finally {
        setProbingModels(false);
      }
    },
    [isAdmin, allCombinedModels, externalImageProviders, onShowToast]
  );

  // Auto-probe once when admin enters image workspace
  const autoProbedRef = useRef(false);
  useEffect(() => {
    if (isAdmin && !autoProbedRef.current) {
      autoProbedRef.current = true;
      void probeAllImageModels(true);
    }
  }, [isAdmin, probeAllImageModels]);

  // Multi-image upload helpers
  const appendReferenceFiles = useCallback(
    async (files: FileList | File[]) => {
      if (!requireAdminDraw()) return;
      const arr = Array.from(files).filter((f) => f.type.startsWith('image/'));
      if (arr.length === 0) {
        onShowToast?.('请选择图片文件（PNG / JPG / WebP / GIF）');
        return;
      }
      const remaining = MAX_REF_IMAGES - refImages.length;
      if (remaining <= 0) {
        onShowToast?.(`最多支持同时上传 ${MAX_REF_IMAGES} 张参考图，请先移除部分图片`);
        return;
      }
      const toLoad = arr.slice(0, remaining);
      try {
        const loaded = await Promise.all(toLoad.map((f) => readAndCompressImageFile(f, 1024)));
        setRefImages((prev) => [...prev, ...loaded].slice(0, MAX_REF_IMAGES));
        onShowToast?.(
          loaded.length > 1
            ? `已添加 ${loaded.length} 张参考图（当前共 ${Math.min(refImages.length + loaded.length, MAX_REF_IMAGES)} 张，支持多图融合生图）`
            : `已添加参考图「${loaded[0].name}」`
        );
      } catch (err: any) {
        onShowToast?.(err?.message || '读取参考图片失败');
      }
    },
    [requireAdminDraw, refImages.length, onShowToast]
  );

  const handleMoveRefImage = (index: number, delta: -1 | 1) => {
    if (!requireAdminDraw()) return;
    setRefImages((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const tmp = next[index];
      next[index] = next[target];
      next[target] = tmp;
      return next;
    });
  };

  const handleRemoveRefImage = (id: string) => {
    if (!requireAdminDraw()) return;
    setRefImages((prev) => prev.filter((item) => item.id !== id));
  };

  const rawParsedW = Number.parseInt(widthText, 10);
  const rawParsedH = Number.parseInt(heightText, 10);
  const widthOutOfRange = !Number.isNaN(rawParsedW) && (rawParsedW < 256 || rawParsedW > 2048);
  const heightOutOfRange = !Number.isNaN(rawParsedH) && (rawParsedH < 256 || rawParsedH > 2048);
  const parsedWidth = Math.min(Math.max(Number.isNaN(rawParsedW) ? 1024 : rawParsedW, 256), 2048);
  const parsedHeight = Math.min(Math.max(Number.isNaN(rawParsedH) ? 1024 : rawParsedH, 256), 2048);
  const isPresetSize = QUICK_SIZES.some((sz) => sz.value === `${parsedWidth}x${parsedHeight}`);

  const applyPresetSize = (val: string) => {
    if (val === '__custom__') return;
    setSize(val);
    const [pw, ph] = val.split('x');
    if (pw && ph) {
      setWidthText(pw);
      setHeightText(ph);
    }
  };

  const applyCustomWidthHeight = (nextWText: string, nextHText: string) => {
    setWidthText(nextWText);
    setHeightText(nextHText);
    const pw = Number.parseInt(nextWText, 10);
    const ph = Number.parseInt(nextHText, 10);
    if (!Number.isNaN(pw) && !Number.isNaN(ph) && pw > 0 && ph > 0) {
      const cw = Math.min(Math.max(pw, 256), 2048);
      const ch = Math.min(Math.max(ph, 256), 2048);
      setSize(`${cw}x${ch}`);
    }
  };

  const handleSwapDimensions = () => {
    if (!requireAdminDraw()) return;
    applyCustomWidthHeight(heightText, widthText);
  };

  // Live capability & custom dimension note for selected model
  const modelHintInfo = useMemo(() => {
    const rawId = selectedExternal ? selectedExternal.rawModelId || selectedExternal.id : selectedMeta.id;
    const pType = selectedMeta.providerType;
    if (TEXT_ONLY_HINT_PATTERN.test(rawId.trim())) {
      return {
        level: 'error' as const,
        text: `模型「${rawId}」属于文本/代码模型，不支持图像生成，请更换为 Sana / FLUX / Juggernaut XL / Pony / Qwen-Image 等生图模型。`,
      };
    }
    if (selectedExternal && !selectedExternal.provider?.apiKey.trim()) {
      return {
        level: 'warn' as const,
        text: `外接绘图渠道「${selectedExternal.provider?.name}」尚未填写 API Key，请先点击「外接免费绘图 API」配置密钥。`,
      };
    }
    if (!selectedMeta.supportsCustomSize) {
      return {
        level: 'info' as const,
        text: '当前模型固定输出 1024×1024；若需要任意比例/自定义分辨率，请使用 Pollinations、Juggernaut XL、Pony V6 XL、Qwen-Image 2.1 或 DreamShaper XL。',
      };
    }
    if (widthOutOfRange || heightOutOfRange) {
      return {
        level: 'warn' as const,
        text: '自定义尺寸需在 256 ~ 2048 px 范围内，生成时将自动钳制对齐至合法范围。',
      };
    }
    if (pType === 'aihorde' && (parsedWidth > 1024 || parsedHeight > 1024 || parsedWidth % 64 !== 0 || parsedHeight % 64 !== 0)) {
      return {
        level: 'info' as const,
        text: `社区开源节点（${selectedMeta.name.split('（')[0]}）要求宽高为 64 的倍数且 ≤1024，生成时后端会自动等比对齐缩放（匿名节点过高时会自动回退同比例尺寸）。`,
      };
    }
    if (pType === 'workers-ai' && (parsedWidth > 1024 || parsedHeight > 1024 || parsedWidth % 8 !== 0 || parsedHeight % 8 !== 0)) {
      return {
        level: 'info' as const,
        text: `Cloudflare Workers AI 将在后端自动把 ${parsedWidth}×${parsedHeight} 等比对齐缩放至模型支持上限。`,
      };
    }
    if (pType === 'siliconflow' && (parsedWidth % 64 !== 0 || parsedHeight % 64 !== 0 || parsedWidth < 512 || parsedHeight < 512)) {
      return {
        level: 'info' as const,
        text: `硅基流动 Kolors 要求分辨率为 64 的倍数且 >=512，生成时后端会自动等比对齐。`,
      };
    }
    return null;
  }, [selectedExternal, selectedMeta, parsedWidth, parsedHeight, widthOutOfRange, heightOutOfRange]);

  const handleModelChange = (id: string) => {
    setModelId(id);
    setModelMenuOpen(false);
    const b = ORIGINAL_IMAGE_MODELS.find((x) => x.id === id);
    if (b) {
      setSteps(b.defaultSteps);
      return;
    }
    const ext = externalModelOptions.find((x) => x.id === id);
    if (ext) {
      setSteps(ext.defaultSteps);
    }
  };

  const handleUpdateExternalProvider = (id: string, patch: Partial<ExternalImageProvider>) => {
    if (!requireAdminDraw()) return;
    setExternalImageProviders((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  };

  const handleAddExternalProvider = () => {
    if (!requireAdminDraw()) return;
    const next: ExternalImageProvider = {
      id: `img-custom-${uid()}`,
      name: '自定义绘图接口',
      providerType: 'openai-image',
      baseUrl: 'https://api.openai.com/v1/images/generations',
      apiKey: '',
      modelId: 'gpt-image-1',
      enabled: true,
    };
    setExternalImageProviders((prev) => [...prev, next]);
  };

  const handleDeleteExternalProvider = (id: string) => {
    if (!requireAdminDraw()) return;
    setExternalImageProviders((prev) => prev.filter((p) => p.id !== id));
    if (selectedExternal?.provider?.id === id) {
      setModelId(ORIGINAL_IMAGE_MODELS[0].id);
    }
  };

  const buildSelectableAlertModels = useCallback((): SelectableAlertModel[] => {
    return allCombinedModels.map((m) => {
      const st = modelStatuses[m.id];
      return {
        id: m.id,
        name: m.name,
        providerLabel: m.groupLabel,
        status: st?.status || (m.requiresKey ? 'unconfigured' : 'unconfigured'),
        statusMessage: st?.message,
        badge: m.badge,
        quotaSummary: m.quotaSummary,
      };
    });
  }, [allCombinedModels, modelStatuses]);

  const generateWithParams = async (overrideModelId?: string) => {
    if (!requireAdminDraw()) return;
    const clean = prompt.trim();
    if (!clean && refImages.length === 0) {
      onShowToast?.('请输入画面描述词（或上传参考图并填写融合说明）');
      return;
    }
    if (busy) return;

    const effectivePrompt = clean || (refImages.length >= 2 ? 'Harmoniously combine the subjects and visual elements from the reference images into a cohesive high-quality scene' : 'High-quality faithful visual recreation based on the reference image');
    const targetModelId = overrideModelId || modelId;
    const extOption = externalModelOptions.find((m) => m.id === targetModelId);
    const builtinOption = ORIGINAL_IMAGE_MODELS.find((m) => m.id === targetModelId);
    const activeMeta = extOption || builtinOption || ORIGINAL_IMAGE_MODELS[0];
    const extProvider = extOption?.provider;

    if (extProvider && !extProvider.apiKey.trim()) {
      setShowExternalPanel(true);
    }

    setBusy(true);
    const cardId = uid();
    const now = new Date().toISOString();
    const effectiveModelName = extOption?.rawModelId || activeMeta.id;
    const effectiveProviderType: ImageProviderType = extOption
      ? extOption.providerType
      : activeMeta.providerType;

    const reqWidth = parsedWidth;
    const reqHeight = parsedHeight;
    const requestedSizeStr = `${reqWidth}x${reqHeight}`;

    setCards((prev) => [
      {
        id: cardId,
        prompt: effectivePrompt,
        negativePrompt: negativePrompt.trim(),
        finalPrompt: effectivePrompt,
        modelId: targetModelId,
        providerType: effectiveProviderType,
        stylePreset,
        size: requestedSizeStr,
        requestedSize: requestedSizeStr,
        referenceCount: refImages.length,
        guidance,
        seed: seed.trim() || undefined,
        url: '',
        createdAt: now,
        loading: true,
      },
      ...prev,
    ]);

    try {
      const res = await fetch('/api/image', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          prompt: effectivePrompt,
          negativePrompt: negativePrompt.trim(),
          model: effectiveModelName,
          providerType: effectiveProviderType,
          baseUrl: extProvider?.baseUrl,
          stylePreset,
          enhanceMode,
          translate: enhanceMode !== 'none',
          steps,
          guidance,
          seed: seed.trim() ? Number(seed.trim()) : undefined,
          width: reqWidth,
          height: reqHeight,
          referenceImages: refImages.map((ri) => ({
            name: ri.name,
            mimeType: ri.mimeType,
            dataUrl: ri.dataUrl,
          })),
          strength: img2imgStrength,
          fusionMode,
          accountId: !extProvider && workersAiProvider?.source === 'custom' ? workersAiProvider.accountId : undefined,
          apiKey: extProvider
            ? extProvider.apiKey.trim()
            : workersAiProvider?.source === 'custom'
            ? workersAiProvider.apiKey
            : undefined,
        }),
      });

      if (!res.ok) {
        let msg = `生成失败 (HTTP ${res.status})`;
        let errorCode: string | undefined;
        try {
          const j = await res.json();
          if (j?.error) msg = j.error;
          if (j?.code) errorCode = j.code;
        } catch {
          // ignore
        }
        const err = new Error(msg) as Error & { statusCode?: number; errorCode?: string };
        err.statusCode = res.status;
        err.errorCode = errorCode;
        throw err;
      }

      const blob = await res.blob();
      const dataUrl = await blobToDataUrl(blob);
      let finalPrompt = effectivePrompt;
      let finalNegative = negativePrompt.trim();
      let appliedSize = requestedSizeStr;
      let img2imgMode = res.headers.get('x-img2img-mode') || 'none';
      const refCountHdr = Number(res.headers.get('x-reference-count') || refImages.length || 0);
      try {
        finalPrompt = decodeURIComponent(res.headers.get('x-final-prompt') || effectivePrompt);
        const negHdr = res.headers.get('x-final-negative');
        if (negHdr) finalNegative = decodeURIComponent(negHdr);
        const sizeHdr = res.headers.get('x-applied-size');
        if (sizeHdr) appliedSize = sizeHdr;
        const sizeNoteHdr = res.headers.get('x-size-note');
        if (sizeNoteHdr) {
          onShowToast?.(decodeURIComponent(sizeNoteHdr));
        }
        if (refCountHdr > 0 && img2imgMode === 'no-vision-fallback') {
          onShowToast?.('当前未检测到可用视觉解析 Key，参考图未能完全融入提示词，建议在设置中配置 GEMINI_API_KEY 或改用原生图生图模型');
        }
      } catch {
        // keep clean
      }

      const completedCard: GeneratedImageCard = {
        id: cardId,
        prompt: effectivePrompt,
        negativePrompt: finalNegative,
        finalPrompt,
        modelId: targetModelId,
        providerType: effectiveProviderType,
        stylePreset,
        size: appliedSize,
        requestedSize: requestedSizeStr,
        referenceCount: refCountHdr,
        img2imgMode,
        guidance,
        seed: seed.trim() || undefined,
        url: dataUrl,
        dataUrl,
        createdAt: now,
        loading: false,
      };

      setCards((prev) => prev.map((c) => (c.id === cardId ? completedCard : c)));
      await upsertGalleryImage(completedCard);
    } catch (err: any) {
      const statusCode = Number(err?.statusCode) || undefined;
      const errorCode = err?.errorCode as string | undefined;
      const msg = err?.message || '图像生成失败';
      setCards((prev) =>
        prev.map((c) =>
          c.id === cardId
            ? {
                ...c,
                loading: false,
                error: msg,
              }
            : c
        )
      );

      if (onLimitAlert) {
        const alert = classifyLimitError({
          scope: 'image',
          rawMessage: msg,
          statusCode,
          errorCode,
          modelId: effectiveModelName,
          providerType: effectiveProviderType,
        });
        // Prefer a model whose real probed status is 'connected'
        const connectedAlt = allCombinedModels.find(
          (m) => m.id !== targetModelId && modelStatuses[m.id]?.status === 'connected'
        );
        const rec = connectedAlt || pickFallbackImageModel(targetModelId, ORIGINAL_IMAGE_MODELS);
        if (rec) {
          alert.recommendedModelId = rec.id;
          alert.recommendedModelLabel = rec.name;
        }
        onLimitAlert(
          alert,
          {
            onRetry: () => {
              setCards((prev) => prev.filter((c) => c.id !== cardId));
              void generateWithParams(targetModelId);
            },
            onSwitchModel: (nextModelId) => {
              handleModelChange(nextModelId);
              setCards((prev) => prev.filter((c) => c.id !== cardId));
              void generateWithParams(nextModelId);
            },
          },
          buildSelectableAlertModels()
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const handleGenerate = () => void generateWithParams();

  const handleRemixCard = (c: GeneratedImageCard) => {
    if (!requireAdminDraw()) return;
    setPrompt(c.prompt);
    setNegativePrompt(c.negativePrompt || '');
    if (c.modelId) handleModelChange(c.modelId);
    if (c.stylePreset) setStylePreset(c.stylePreset);
    if (c.requestedSize || c.size) applyPresetSize(c.requestedSize || c.size || '1024x1024');
    if (typeof c.guidance === 'number') setGuidance(c.guidance);
    if (c.seed) setSeed(c.seed);
  };

  const handleSave = async (card: GeneratedImageCard, target: 'db' | 'bucket'): Promise<boolean> => {
    if (!isAdmin) {
      onShowToast?.('同步或保存图片到云端需先登录管理员');
      onOpenAuthModal?.();
      return false;
    }
    setSavingCardId(card.id);
    try {
      const result = await onSaveImageToDb(card, target);
      if (!result?.ok) return false;
      const updatedCard: GeneratedImageCard = {
        ...card,
        savedToDb: target === 'db' ? true : card.savedToDb || Boolean(result.dbAssetId),
        savedToBucket: target === 'bucket' ? true : card.savedToBucket,
        dbAssetId: result.dbAssetId || card.dbAssetId || card.id,
        bucketKey: result.bucketKey || card.bucketKey,
        syncedAt: result.syncedAt || new Date().toISOString(),
      };
      setCards((prev) => prev.map((c) => (c.id === card.id ? updatedCard : c)));
      if (lightboxCard?.id === card.id) {
        setLightboxCard(updatedCard);
      }
      await upsertGalleryImage(updatedCard);
      return true;
    } catch {
      return false;
    } finally {
      setSavingCardId(null);
    }
  };

  const handleSyncAllUnsynced = async (target: 'db' | 'bucket') => {
    if (!isAdmin) {
      onShowToast?.('同步全部图片需先登录管理员');
      onOpenAuthModal?.();
      return;
    }
    const unsynced = cards.filter(
      (c) => !c.loading && !c.error && (c.dataUrl || c.url) && (target === 'db' ? !c.savedToDb : !c.savedToBucket)
    );
    if (unsynced.length === 0) {
      onShowToast?.(target === 'db' ? '当前全部图片均已同步至数据库' : '当前全部图片均已同步至存储桶');
      return;
    }
    setSyncingAll(true);
    let okCount = 0;
    for (const c of unsynced) {
      const ok = await handleSave(c, target);
      if (ok) okCount++;
      else break;
    }
    setSyncingAll(false);
    if (okCount > 0) {
      onShowToast?.(`已成功同步 ${okCount} 张图片至${target === 'db' ? '数据库' : '存储桶'}`);
    }
  };

  const handlePullFromCloud = async () => {
    if (!isAdmin) {
      onShowToast?.('从云端拉取同步图片需先登录管理员');
      onOpenAuthModal?.();
      return;
    }
    if (!onPullCloudImages) return;
    setPullingCloud(true);
    try {
      const cloudCards = await onPullCloudImages();
      if (cloudCards.length === 0) {
        onShowToast?.('云端数据库暂无可恢复的已同步图片');
        return;
      }
      let addedCount = 0;
      setCards((prev) => {
        const existingKeys = new Set(prev.map((x) => x.dbAssetId || x.id));
        const toAdd = cloudCards.filter((cc) => !existingKeys.has(cc.dbAssetId || cc.id));
        addedCount = toAdd.length;
        return [...toAdd, ...prev].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      });
      for (const cc of cloudCards) {
        await upsertGalleryImage(cc);
      }
      onShowToast?.(addedCount > 0 ? `已从云端同步恢复 ${addedCount} 张图片` : `云端图片 (${cloudCards.length} 张) 已在当前画廊中`);
    } catch (err: any) {
      onShowToast?.(err?.message || '从云端同步图片失败');
    } finally {
      setPullingCloud(false);
    }
  };

  const handleDeleteCard = async (card: GeneratedImageCard, alsoDeleteCloud: boolean) => {
    if (!requireAdminDraw()) return;
    if (alsoDeleteCloud && (card.savedToDb || card.savedToBucket) && onDeleteSyncedImage) {
      try {
        await onDeleteSyncedImage(card);
      } catch (err: any) {
        onShowToast?.(err?.message || '删除云端记录失败');
        return;
      }
    }
    await removeGalleryImage(card.id);
    setCards((prev) => prev.filter((c) => c.id !== card.id));
    if (lightboxCard?.id === card.id) setLightboxCard(null);
    setDeleteConfirmId(null);
    onShowToast?.(alsoDeleteCloud ? '已从本机和云端删除该图片' : '已从本机画廊移除该图片');
  };

  const handleClearLocalGallery = async () => {
    if (!requireAdminDraw()) return;
    await clearGalleryImages();
    setCards([]);
    setLightboxCard(null);
    setConfirmClearAll(false);
    onShowToast?.('已清空本机生成的图片画廊（云端已同步记录不受影响）');
  };

  const handleCopyPrompt = (id: string, text: string) => {
    navigator.clipboard?.writeText(text).then(() => {
      setCopiedPromptId(id);
      setTimeout(() => setCopiedPromptId(null), 1500);
    });
  };

  const handlePasteImages = (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (let i = 0; i < items.length; i++) {
      if (items[i].type.startsWith('image/')) {
        const f = items[i].getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      void appendReferenceFiles(files);
    }
  };

  const renderModelGroupRows = (title: string, items: CombinedModelItem[]) => {
    if (items.length === 0) return null;
    return (
      <div key={title} className="space-y-1">
        <div className="px-2.5 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wide wb-muted">
          {title}
        </div>
        {items.map((m) => {
          const st = modelStatuses[m.id] || {
            status: 'unconfigured' as ConnectionState,
            message: '待检测实时状态',
          };
          const meta = STATUS_META[st.status] || STATUS_META.unconfigured;
          const active = m.id === modelId;
          return (
            <button
              key={m.id}
              type="button"
              onClick={() => handleModelChange(m.id)}
              title={st.message}
              className={`w-full text-left px-2.5 py-2 rounded-lg flex items-start justify-between gap-2 transition-colors ${
                active ? 'wb-tint border border-blue-500/40' : 'hover:bg-black/5 dark:hover:bg-white/5 border border-transparent'
              }`}
            >
              <div className="flex items-start gap-2 min-w-0">
                <span className={`w-2.5 h-2.5 rounded-full shrink-0 mt-1 ${meta.dot}`} />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-medium wb-ink truncate">{m.name}</span>
                    {m.badge && (
                      <span className="px-1.5 py-0.2 rounded bg-black/5 dark:bg-white/10 text-[10px] wb-muted">
                        {m.badge}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] wb-muted line-clamp-1 mt-0.5">{st.message || m.quotaSummary}</div>
                </div>
              </div>
              <span className={`text-[10px] font-medium shrink-0 mt-0.5 ${meta.text}`}>
                {meta.label}
                {st.latencyMs && st.status === 'connected' ? ` · ${st.latencyMs}ms` : ''}
              </span>
            </button>
          );
        })}
      </div>
    );
  };

  const validCards = cards.filter((c) => !c.loading && !c.error && Boolean(c.url));
  const unsyncedDbCount = validCards.filter((c) => !c.savedToDb).length;
  const unsyncedBucketCount = validCards.filter((c) => !c.savedToBucket).length;
  const selStatusMeta = STATUS_META[selectedStatus.status] || STATUS_META.unconfigured;

  return (
    <div className="flex-1 overflow-y-auto px-3 sm:px-5 py-4 sm:py-6" onPaste={handlePasteImages}>
      <div className="max-w-5xl mx-auto space-y-5">
        {!isAdmin && (
          <div className="rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/70 dark:bg-blue-950/30 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-blue-900 dark:text-blue-200 min-w-0">
              <Lock className="w-4 h-4 shrink-0" />
              <span>当前处于游客只读模式：可浏览生图界面、图生图上传区与参数配置，仅管理员登录后可操作。</span>
            </div>
            {onOpenAuthModal && (
              <button
                type="button"
                onClick={onOpenAuthModal}
                className="h-7 px-2.5 rounded-lg wb-accent text-[11px] font-medium shrink-0"
              >
                管理员登录解锁
              </button>
            )}
          </div>
        )}

        {/* Prompt & Negative Prompt & Img2Img & Settings Card */}
        <div className="rounded-xl border wb-border wb-panel p-3.5 sm:p-5 space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5">
            {/* Positive Prompt */}
            <div className="lg:col-span-7 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-semibold wb-ink">正向画面描述词（Prompt）</label>
                <span className="text-[11px] wb-muted">支持中文 · 可直接 Ctrl+V 粘贴参考图</span>
              </div>
              <textarea
                value={prompt}
                readOnly={!isAdmin}
                onClick={() => {
                  if (!isAdmin) requireAdminDraw();
                }}
                onChange={(e) => {
                  if (!isAdmin) return;
                  setPrompt(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    handleGenerate();
                  }
                }}
                placeholder={
                  refImages.length >= 2
                    ? '例如：将图1的人物放到图2的海边日落场景中，采用温暖电影光影，保持人物服装与发型一致'
                    : refImages.length === 1
                    ? '例如：保留图1的主体造型，改成吉卜力动画插画风格，背景改为樱花街道'
                    : isAdmin
                    ? '描述你想要的画面，例如：清晨薄雾里的山间茶园，柔和的侧逆光，电影级光影质感'
                    : '当前为游客只读模式（请登录管理员后输入绘制提示词）'
                }
                className="w-full min-h-[104px] rounded-lg border wb-border wb-bg p-3 text-sm wb-ink placeholder:opacity-50 focus:outline-none"
              />
            </div>

            {/* Negative Prompt */}
            <div className="lg:col-span-5 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-semibold wb-ink">负向提示词（Negative Prompt · 排除元素）</label>
                <button
                  type="button"
                  onClick={() => {
                    if (!requireAdminDraw()) return;
                    setNegativePrompt((prev) => (prev ? `${prev}, ${NEGATIVE_PRESETS[0]}` : NEGATIVE_PRESETS[0]));
                  }}
                  className="text-[11px] wb-accent-text hover:underline whitespace-nowrap"
                >
                  填入常用排除词
                </button>
              </div>
              <textarea
                value={negativePrompt}
                readOnly={!isAdmin}
                onClick={() => {
                  if (!isAdmin) requireAdminDraw();
                }}
                onChange={(e) => {
                  if (!isAdmin) return;
                  setNegativePrompt(e.target.value);
                }}
                placeholder="输入不希望画面出现的元素（如：模糊, 水印, 文字, 多余手指, 畸形...）"
                className="w-full min-h-[104px] rounded-lg border wb-border wb-bg p-3 text-sm wb-ink placeholder:opacity-50 focus:outline-none"
              />
            </div>
          </div>

          {/* Multi-Image Image-to-Image Upload Zone (>=2 images up to 6) */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              if (isAdmin) setDraggingOverRef(true);
            }}
            onDragLeave={() => setDraggingOverRef(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDraggingOverRef(false);
              if (!requireAdminDraw()) return;
              if (e.dataTransfer.files?.length) {
                void appendReferenceFiles(e.dataTransfer.files);
              }
            }}
            className={`rounded-xl border border-dashed p-3 transition-colors space-y-2.5 ${
              draggingOverRef
                ? 'border-blue-500 bg-blue-50/60 dark:bg-blue-950/30'
                : 'wb-border wb-bg'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <ImagePlus className="w-4 h-4 wb-accent-text shrink-0" />
                <span className="text-xs font-semibold wb-ink">
                  图生图参考图（支持上传 2 张及以上融合，最多 {MAX_REF_IMAGES} 张）
                </span>
                {refImages.length > 0 && (
                  <span className="px-2 py-0.5 rounded bg-blue-500/15 text-blue-700 dark:text-blue-300 text-[11px] font-medium">
                    已选 {refImages.length} 张{refImages.length >= 2 ? ' · 多图融合模式' : ''}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) {
                      void appendReferenceFiles(e.target.files);
                    }
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={() => {
                    if (!requireAdminDraw()) return;
                    fileInputRef.current?.click();
                  }}
                  disabled={refImages.length >= MAX_REF_IMAGES}
                  className="h-8 px-2.5 rounded-lg border wb-border wb-panel text-xs font-medium wb-ink hover:opacity-80 inline-flex items-center gap-1.5 disabled:opacity-45"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{refImages.length > 0 ? '继续添加参考图' : '上传参考图片'}</span>
                </button>
                {refImages.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      if (!requireAdminDraw()) return;
                      setRefImages([]);
                    }}
                    className="h-8 px-2.5 rounded-lg border wb-border text-xs text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30"
                  >
                    清空
                  </button>
                )}
              </div>
            </div>

            {refImages.length === 0 ? (
              <p className="text-[11px] wb-muted leading-relaxed">
                点击「上传参考图片」、拖入图片或直接按 Ctrl+V 粘贴；上传 1 张可做图生图重绘/改风，上传 2~6 张将通过多模态视觉融合主体/人物/服装/构图/画风（Juggernaut XL、Pony V6 XL、Qwen-Image 2.1、DreamShaper XL 亦支持原生底图 img2img）。
              </p>
            ) : (
              <>
                <div className="flex flex-wrap gap-2.5">
                  {refImages.map((img, idx) => (
                    <div
                      key={img.id}
                      className="w-24 sm:w-28 rounded-lg border wb-border wb-panel overflow-hidden flex flex-col shrink-0"
                    >
                      <div className="relative h-20 sm:h-24 bg-slate-900/10 flex items-center justify-center overflow-hidden">
                        <img
                          src={img.dataUrl}
                          alt={img.name}
                          className="w-full h-full object-contain"
                        />
                        <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-slate-950/75 text-white text-[10px] font-semibold">
                          图 {idx + 1}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleRemoveRefImage(img.id)}
                          title="移除此参考图"
                          className="absolute top-1 right-1 w-5 h-5 rounded bg-slate-950/75 hover:bg-red-600 text-white flex items-center justify-center"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                      <div className="px-1.5 py-1 flex items-center justify-between gap-1 text-[10px] wb-muted border-t wb-border">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => handleMoveRefImage(idx, -1)}
                          title="左移顺序"
                          className="p-0.5 rounded hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-30"
                        >
                          <ChevronLeft className="w-3 h-3" />
                        </button>
                        <span className="truncate font-mono" title={`${img.name} (${img.width}×${img.height})`}>
                          {img.width && img.height ? `${img.width}×${img.height}` : img.name}
                        </span>
                        <button
                          type="button"
                          disabled={idx === refImages.length - 1}
                          onClick={() => handleMoveRefImage(idx, 1)}
                          title="右移顺序"
                          className="p-0.5 rounded hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-30"
                        >
                          <ChevronRight className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1.5 border-t wb-border text-xs">
                  <label className="flex items-center justify-between gap-2 wb-muted">
                    <span className="shrink-0">多图参与方式</span>
                    <select
                      value={fusionMode}
                      onChange={(e) => setFusionMode(e.target.value as 'fusion' | 'style' | 'subject')}
                      className="h-8 px-2 rounded-lg border wb-border wb-panel wb-ink text-xs flex-1 max-w-[220px]"
                    >
                      <option value="fusion">智能融合多图主体与构图（推荐）</option>
                      <option value="subject">保留参考图主体 / 换场景</option>
                      <option value="style">迁移参考图画风 / 色调质感</option>
                    </select>
                  </label>

                  <label className="flex items-center gap-2 wb-muted">
                    <span className="shrink-0 tabular-nums">重绘强度 {img2imgStrength.toFixed(2)}</span>
                    <input
                      type="range"
                      min={0.15}
                      max={1}
                      step={0.05}
                      value={img2imgStrength}
                      onChange={(e) => setImg2imgStrength(Number(e.target.value))}
                      className="flex-1 accent-blue-600"
                      title="数值越小越贴近图1底图，越大创意重构越强"
                    />
                  </label>
                </div>
              </>
            )}
          </div>

          {/* Toolbar Row: Drawing Params + AI Enhancement + External Image Endpoints */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t wb-border">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="h-9 px-2.5 rounded-lg border wb-border text-xs font-medium wb-ink hover:opacity-80 inline-flex items-center gap-1.5"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>{showAdvanced ? '收起参数区' : '展开参数区'}</span>
              </button>

              <button
                type="button"
                onClick={() => setShowExternalPanel((v) => !v)}
                className={`h-9 px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 ${
                  showExternalPanel ? 'border-blue-600 wb-tint wb-accent-text' : 'wb-border wb-ink hover:opacity-80'
                }`}
              >
                <Settings2 className="w-3.5 h-3.5" />
                <span>外接免费绘图 API ({externalImageProviders.filter((p) => p.apiKey.trim()).length}/{externalImageProviders.length})</span>
              </button>

              <button
                type="button"
                disabled={probingModels}
                onClick={() => {
                  if (!requireAdminDraw('登录后可检测各绘图引擎真实节点状态')) return;
                  void probeAllImageModels(false);
                }}
                className="h-9 px-2.5 rounded-lg border wb-border text-xs font-medium wb-ink hover:opacity-80 inline-flex items-center gap-1.5 disabled:opacity-50"
                title={lastProbedAt ? `上次检测：${formatDateTime(lastProbedAt)}` : '实时检测全部绘图引擎与节点状态'}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${probingModels ? 'animate-spin' : ''}`} />
                <span>{probingModels ? '检测中…' : '检测模型状态灯'}</span>
              </button>
            </div>

            <div className="flex items-center gap-2 text-xs">
              <span className="wb-muted inline-flex items-center gap-1">
                <Sparkles className="w-3.5 h-3.5 wb-accent-text" />
                <span>AI 精准提示词优化：</span>
              </span>
              <select
                value={enhanceMode}
                onChange={(e) => setEnhanceMode(e.target.value as 'enhance' | 'translate' | 'none')}
                className="h-9 px-2.5 rounded-lg border wb-border wb-bg text-xs wb-ink"
              >
                <option value="enhance">AI 智能润色扩展 + 英文精度翻译（推荐）</option>
                <option value="translate">仅忠实直译英文（不增改细节）</option>
                <option value="none">关闭（原词直传引擎）</option>
              </select>
            </div>
          </div>

          {/* External Image Providers Management Panel */}
          {showExternalPanel && (
            <div className="rounded-xl border border-blue-200 dark:border-blue-900/70 wb-bg p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold wb-ink">外接免费 / 兼容绘图 AI 端点配置</div>
                  <p className="text-[11px] wb-muted mt-0.5">
                    内置 Pollinations Sana / FLUX 与 Juggernaut XL / Pony Diffusion V6 XL / Qwen-Image 2.1 / DreamShaper XL 免 Key 开箱即用；也可填写硅基流动 Kolors、Hugging Face 或 OpenAI 兼容接口密钥，保存后自动加入模型选区并参与状态灯检测。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleAddExternalProvider}
                  className="h-8 px-2.5 rounded-lg wb-accent text-xs font-medium inline-flex items-center gap-1 shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>添加接口</span>
                </button>
              </div>

              <div className="space-y-2.5">
                {externalImageProviders.map((ep) => {
                  const extSt = modelStatuses[`ext:${ep.id}::${ep.modelId}`];
                  const extDot = STATUS_META[extSt?.status || (ep.apiKey.trim() ? 'unconfigured' : 'unconfigured')];
                  return (
                    <div
                      key={ep.id}
                      className="rounded-lg border wb-border wb-panel p-2.5 grid grid-cols-1 md:grid-cols-12 gap-2 items-center text-xs"
                    >
                      <div className="md:col-span-3 flex items-center gap-2 min-w-0">
                        <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${extDot.dot}`} title={extSt?.message || extDot.label} />
                        <input
                          type="checkbox"
                          checked={ep.enabled}
                          onChange={(e) => handleUpdateExternalProvider(ep.id, { enabled: e.target.checked })}
                          className="accent-blue-600 shrink-0"
                        />
                        <input
                          type="text"
                          value={ep.name}
                          onChange={(e) => handleUpdateExternalProvider(ep.id, { name: e.target.value })}
                          placeholder="渠道名称"
                          className="w-full h-8 px-2 rounded border wb-border wb-bg wb-ink font-medium"
                        />
                      </div>
                      <select
                        value={ep.providerType}
                        onChange={(e) =>
                          handleUpdateExternalProvider(ep.id, {
                            providerType: e.target.value as ExternalImageProvider['providerType'],
                          })
                        }
                        className="md:col-span-2 h-8 px-2 rounded border wb-border wb-bg wb-ink"
                      >
                        <option value="siliconflow">硅基流动 SiliconFlow</option>
                        <option value="huggingface">Hugging Face</option>
                        <option value="openai-image">OpenAI Images 兼容</option>
                      </select>
                      <input
                        type="text"
                        value={ep.modelId}
                        onChange={(e) => handleUpdateExternalProvider(ep.id, { modelId: e.target.value })}
                        placeholder="模型 ID"
                        className="md:col-span-2 h-8 px-2 rounded border wb-border wb-bg font-mono wb-ink"
                      />
                      <input
                        type="text"
                        value={ep.baseUrl}
                        onChange={(e) => handleUpdateExternalProvider(ep.id, { baseUrl: e.target.value })}
                        placeholder="接口 Base URL"
                        className="md:col-span-2 h-8 px-2 rounded border wb-border wb-bg font-mono wb-ink"
                      />
                      <div className="md:col-span-3 flex items-center gap-1.5">
                        <input
                          type="password"
                          value={ep.apiKey}
                          onChange={(e) => handleUpdateExternalProvider(ep.id, { apiKey: e.target.value })}
                          placeholder="输入免费 Token / API Key"
                          className="flex-1 min-w-0 h-8 px-2 rounded border wb-border wb-bg font-mono wb-ink"
                        />
                        {ep.id.startsWith('img-custom-') && (
                          <button
                            type="button"
                            onClick={() => handleDeleteExternalProvider(ep.id)}
                            className="w-8 h-8 rounded border wb-border flex items-center justify-center wb-muted hover:text-red-600 shrink-0"
                            title="删除"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Settings Zone */}
          {showAdvanced && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 p-3 rounded-lg wb-bg border wb-border">
              {/* Custom Rich Model Selector with Status Lights */}
              <div className="sm:col-span-2 lg:col-span-5 flex flex-col gap-1 text-xs wb-muted relative" ref={modelMenuRef}>
                <div className="flex items-center justify-between gap-2">
                  <span>绘图 AI 引擎与模型（点击展开查看全部状态灯）</span>
                  <span className={`inline-flex items-center gap-1 text-[11px] font-medium ${selStatusMeta.text}`}>
                    <span className={`w-2 h-2 rounded-full ${selStatusMeta.dot}`} />
                    <span>{selStatusMeta.label}</span>
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setModelMenuOpen((o) => !o)}
                  className="h-10 px-2.5 rounded-lg border wb-border wb-panel text-xs sm:text-sm wb-ink flex items-center justify-between gap-2 text-left hover:border-blue-500/60"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${selStatusMeta.dot}`} />
                    <span className="truncate font-medium">{selectedMeta.name}</span>
                  </div>
                  <ChevronDown className={`w-4 h-4 wb-muted shrink-0 transition-transform ${modelMenuOpen ? 'rotate-180' : ''}`} />
                </button>

                {modelMenuOpen && (
                  <div className="absolute left-0 right-0 top-[62px] z-40 rounded-xl border wb-border wb-panel shadow-2xl p-2 max-h-[380px] overflow-y-auto space-y-1">
                    {renderModelGroupRows('内置免 Key 极速引擎（Pollinations）', builtinPollinations)}
                    {renderModelGroupRows('内置旗舰大模型（支持原生图生图 · 节点实时探测）', builtinCommunity)}
                    {renderModelGroupRows('Cloudflare Workers AI 免费绘图', builtinWorkers)}
                    {renderModelGroupRows('外接免费 / 兼容绘图接口', externalModelOptions)}
                  </div>
                )}
              </div>

              <label className="lg:col-span-2 flex flex-col gap-1 text-xs wb-muted">
                <span>画面风格预设</span>
                <select
                  value={stylePreset}
                  onChange={(e) => setStylePreset(e.target.value)}
                  className="h-10 px-2.5 rounded-lg border wb-border wb-panel text-xs sm:text-sm wb-ink"
                >
                  {IMAGE_STYLE_PRESETS.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </label>

              {/* Aspect Ratio Presets & Free Pixel Size */}
              <div className="sm:col-span-2 lg:col-span-5 flex flex-col gap-1 text-xs wb-muted">
                <div className="flex items-center justify-between gap-2">
                  <span>画幅预设与自由调节像素（256~2048 px）</span>
                  {!selectedMeta.supportsCustomSize && (
                    <span className="text-[11px] text-amber-600 dark:text-amber-400">固定 1024×1024</span>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-1.5 items-center">
                  <select
                    value={isPresetSize ? `${parsedWidth}x${parsedHeight}` : '__custom__'}
                    disabled={!selectedMeta.supportsCustomSize}
                    onChange={(e) => applyPresetSize(e.target.value)}
                    className="sm:col-span-5 h-10 px-2 rounded-lg border wb-border wb-panel text-xs wb-ink disabled:opacity-50"
                  >
                    {QUICK_SIZES.map((sz) => (
                      <option key={sz.value} value={sz.value}>
                        {sz.label}
                      </option>
                    ))}
                    {!isPresetSize && (
                      <option value="__custom__">自定义 ({parsedWidth}×{parsedHeight})</option>
                    )}
                  </select>

                  <div className="sm:col-span-7 flex items-center gap-1.5">
                    <label
                      className={`flex-1 min-w-0 flex items-center h-10 px-2 rounded-lg border wb-panel gap-1 ${
                        widthOutOfRange ? 'border-amber-500' : 'wb-border'
                      }`}
                    >
                      <span className="text-[11px] wb-muted shrink-0">宽</span>
                      <input
                        type="number"
                        min={256}
                        max={2048}
                        step={8}
                        readOnly={!isAdmin || !selectedMeta.supportsCustomSize}
                        value={widthText}
                        onClick={() => {
                          if (!isAdmin) requireAdminDraw();
                        }}
                        onChange={(e) => applyCustomWidthHeight(e.target.value, heightText)}
                        onBlur={() => setWidthText(String(parsedWidth))}
                        aria-label="自定义宽度像素"
                        className="w-full min-w-0 bg-transparent text-xs font-mono wb-ink focus:outline-none text-center"
                      />
                    </label>
                    <button
                      type="button"
                      disabled={!selectedMeta.supportsCustomSize}
                      onClick={handleSwapDimensions}
                      title="互换宽高（横竖屏切换）"
                      className="w-8 h-10 rounded-lg border wb-border wb-panel flex items-center justify-center hover:opacity-80 shrink-0 disabled:opacity-40"
                    >
                      <ArrowLeftRight className="w-3.5 h-3.5" />
                    </button>
                    <label
                      className={`flex-1 min-w-0 flex items-center h-10 px-2 rounded-lg border wb-panel gap-1 ${
                        heightOutOfRange ? 'border-amber-500' : 'wb-border'
                      }`}
                    >
                      <span className="text-[11px] wb-muted shrink-0">高</span>
                      <input
                        type="number"
                        min={256}
                        max={2048}
                        step={8}
                        readOnly={!isAdmin || !selectedMeta.supportsCustomSize}
                        value={heightText}
                        onClick={() => {
                          if (!isAdmin) requireAdminDraw();
                        }}
                        onChange={(e) => applyCustomWidthHeight(widthText, e.target.value)}
                        onBlur={() => setHeightText(String(parsedHeight))}
                        aria-label="自定义高度像素"
                        className="w-full min-w-0 bg-transparent text-xs font-mono wb-ink focus:outline-none text-center"
                      />
                    </label>
                  </div>
                </div>
              </div>

              {/* Quick Aspect Ratio Chips Row */}
              <div className="sm:col-span-2 lg:col-span-12 flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="wb-muted mr-1">快捷画幅：</span>
                {QUICK_SIZES.map((sz) => {
                  const active = `${parsedWidth}x${parsedHeight}` === sz.value;
                  return (
                    <button
                      key={sz.value}
                      type="button"
                      disabled={!selectedMeta.supportsCustomSize}
                      onClick={() => {
                        if (!requireAdminDraw()) return;
                        applyPresetSize(sz.value);
                      }}
                      className={`h-7 px-2 rounded-md border font-medium transition-colors disabled:opacity-40 ${
                        active
                          ? 'border-blue-600 wb-tint wb-accent-text'
                          : 'wb-border wb-panel wb-ink hover:opacity-80'
                      }`}
                      title={sz.label}
                    >
                      {sz.short}
                    </button>
                  );
                })}
                <span className="ml-auto wb-muted tabular-nums font-mono">
                  当前目标：{parsedWidth} × {parsedHeight} px（{(parsedWidth / parsedHeight).toFixed(2)}:1）
                </span>
              </div>

              <label className="sm:col-span-1 lg:col-span-6 flex flex-col gap-1 text-xs wb-muted">
                <span className="tabular-nums">
                  {selectedMeta.supportsGuidance ? `采样步数 ${steps} · 引导系数 CFG ${guidance.toFixed(1)}` : `采样步数 Steps：${steps}`}
                </span>
                <div className="flex items-center gap-2 h-10">
                  <input
                    type="range"
                    min={1}
                    max={selectedMeta.maxSteps}
                    value={steps}
                    onChange={(e) => setSteps(Number(e.target.value))}
                    className="flex-1 accent-blue-600"
                    title={`采样步数: ${steps}`}
                  />
                  {selectedMeta.supportsGuidance && (
                    <input
                      type="number"
                      min={1}
                      max={20}
                      step={0.5}
                      value={guidance}
                      onChange={(e) => setGuidance(Number(e.target.value))}
                      className="w-16 h-9 px-1.5 rounded-lg border wb-border wb-panel text-xs font-mono wb-ink text-center"
                      title="引导系数 CFG"
                    />
                  )}
                </div>
              </label>

              <div className="sm:col-span-1 lg:col-span-6 flex flex-col gap-1 text-xs wb-muted">
                <span>随机种子 Seed（留空随机）</span>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={seed}
                    readOnly={!isAdmin}
                    onClick={() => {
                      if (!isAdmin) requireAdminDraw();
                    }}
                    onChange={(e) => {
                      if (!isAdmin) return;
                      setSeed(e.target.value.replace(/[^\d]/g, ''));
                    }}
                    placeholder="随机"
                    className="flex-1 min-w-0 h-10 px-2.5 rounded-lg border wb-border wb-panel text-xs font-mono wb-ink"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (!requireAdminDraw()) return;
                      setSeed(String(Math.floor(Math.random() * 99999999)));
                    }}
                    className="w-10 h-10 rounded-lg border wb-border wb-panel flex items-center justify-center hover:opacity-80 shrink-0"
                    title="生成随机 Seed"
                  >
                    <Dices className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          )}

          {modelHintInfo && (
            <div
              className={`rounded-lg border px-3 py-2 text-xs flex items-start gap-2 ${
                modelHintInfo.level === 'error'
                  ? 'border-red-300 dark:border-red-900/70 bg-red-50/70 dark:bg-red-950/30 text-red-700 dark:text-red-300'
                  : modelHintInfo.level === 'warn'
                  ? 'border-amber-300 dark:border-amber-900/70 bg-amber-50/70 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300'
                  : 'border-blue-200 dark:border-blue-900/60 bg-blue-50/50 dark:bg-blue-950/20 text-blue-800 dark:text-blue-200'
              }`}
            >
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{modelHintInfo.text}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <button
              type="button"
              onClick={handleGenerate}
              disabled={isAdmin && (busy || (!prompt.trim() && refImages.length === 0))}
              className="h-11 px-5 rounded-lg wb-accent text-sm font-medium inline-flex items-center gap-2 disabled:opacity-50 whitespace-nowrap"
            >
              <ImageIcon className="w-4 h-4" />
              <span>
                {busy
                  ? refImages.length > 0
                    ? `正在融合 ${refImages.length} 张参考图绘制…`
                    : '正在高质量绘制…'
                  : isAdmin
                  ? refImages.length > 0
                    ? `开始图生图绘制（${refImages.length} 张参考图）`
                    : '立即生成图像'
                  : '立即生成图像（需管理员）'}
              </span>
            </button>
            <p className="text-xs wb-muted leading-relaxed">
              <span className={`inline-block w-2 h-2 rounded-full mr-1.5 align-middle ${selStatusMeta.dot}`} />
              {selectedStatus.message || selectedMeta.quotaSummary} · {parsedWidth}×{parsedHeight} · Ctrl+Enter 生成
            </p>
          </div>
        </div>

        {/* Gallery Sync & Management Toolbar */}
        <div className="rounded-xl border wb-border wb-panel px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 wb-ink font-medium">
            <ImageIcon className="w-4 h-4 wb-accent-text shrink-0" />
            <span>生成作品画廊（{cards.length} 张 · 已本机持久化）</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {onPullCloudImages && (
              <button
                type="button"
                onClick={handlePullFromCloud}
                disabled={pullingCloud}
                className="h-8 px-2.5 rounded-lg border wb-border wb-bg wb-ink hover:opacity-80 inline-flex items-center gap-1.5 disabled:opacity-50 whitespace-nowrap"
                title="从已绑定的 D1 / Turso / Supabase / Neon 数据库拉取历史图片"
              >
                {pullingCloud ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <CloudDownload className="w-3.5 h-3.5 wb-accent-text" />}
                <span>{pullingCloud ? '拉取中…' : '从云端同步图片'}</span>
              </button>
            )}

            {validCards.length > 0 && (
              <button
                type="button"
                onClick={() => handleSyncAllUnsynced('db')}
                disabled={syncingAll || unsyncedDbCount === 0}
                className="h-8 px-2.5 rounded-lg border wb-border wb-bg wb-ink hover:opacity-80 inline-flex items-center gap-1.5 disabled:opacity-45 whitespace-nowrap"
                title="把尚未上传的图片批量写入数据库"
              >
                <CloudUpload className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>{unsyncedDbCount > 0 ? `全部同步至库 (${unsyncedDbCount})` : '已全部同步至库'}</span>
              </button>
            )}

            {validCards.length > 0 && bucketConnected && (
              <button
                type="button"
                onClick={() => handleSyncAllUnsynced('bucket')}
                disabled={syncingAll || unsyncedBucketCount === 0}
                className="h-8 px-2.5 rounded-lg border wb-border wb-bg wb-ink hover:opacity-80 inline-flex items-center gap-1.5 disabled:opacity-45 whitespace-nowrap"
                title="把尚未上传的图片批量写入对象存储桶"
              >
                <HardDrive className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                <span>{unsyncedBucketCount > 0 ? `全部存桶 (${unsyncedBucketCount})` : '已全部存桶'}</span>
              </button>
            )}

            {cards.length > 0 && (
              confirmClearAll ? (
                <div className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    onClick={handleClearLocalGallery}
                    className="h-8 px-2.5 rounded-lg bg-red-600 text-white font-medium whitespace-nowrap"
                  >
                    确认清空本机画廊
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearAll(false)}
                    className="h-8 px-2 rounded-lg border wb-border wb-muted"
                  >
                    取消
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    if (!requireAdminDraw()) return;
                    setConfirmClearAll(true);
                  }}
                  className="h-8 px-2.5 rounded-lg border wb-border text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>清空本机</span>
                </button>
              )
            )}
          </div>
        </div>

        {/* Gallery */}
        {cards.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 items-start">
            {cards.map((c) => {
              const isSynced = Boolean(c.savedToDb || c.savedToBucket);
              const confirmingDel = deleteConfirmId === c.id;
              const realDim = actualSizes[c.id] || c.actualSize;
              const ratio = parseDimRatio(realDim || c.size || c.requestedSize);
              const dlExt = getExtFromDataUrl(c.url);
              const modeBadge = c.img2imgMode && c.img2imgMode !== 'none' ? IMG2IMG_MODE_LABELS[c.img2imgMode] : '';

              return (
                <div
                  key={c.id}
                  className="rounded-xl border wb-border wb-panel overflow-hidden flex flex-col"
                >
                  <div
                    className="wb-code flex items-center justify-center overflow-hidden relative group min-h-[190px] max-h-[380px] w-full"
                    style={ratio ? { aspectRatio: String(ratio) } : { aspectRatio: '1' }}
                  >
                    {c.loading ? (
                      <div className="flex flex-col items-center gap-2 text-xs wb-muted p-4 text-center">
                        <span className="w-5 h-5 rounded-full border-2 border-blue-500 border-t-transparent animate-spin" />
                        <span>
                          {c.referenceCount && c.referenceCount > 0
                            ? `正在解析并融合 ${c.referenceCount} 张参考图绘制…`
                            : '正在优化描述词并绘制画面…'}
                        </span>
                      </div>
                    ) : c.error ? (
                      <div className="p-4 text-center text-xs text-red-600 dark:text-red-400 break-words space-y-2">
                        <div>{c.error}</div>
                        <button
                          type="button"
                          onClick={() => handleDeleteCard(c, false)}
                          className="px-2.5 py-1 rounded border border-red-400/40 text-[11px] hover:bg-red-500/10"
                        >
                          移除此记录
                        </button>
                      </div>
                    ) : (
                      <>
                        <img
                          src={c.url}
                          alt={c.finalPrompt}
                          referrerPolicy="no-referrer"
                          onClick={() => setLightboxCard(c)}
                          onLoad={(e) => {
                            const el = e.currentTarget;
                            if (el.naturalWidth && el.naturalHeight) {
                              const dimStr = `${el.naturalWidth}×${el.naturalHeight}`;
                              setActualSizes((prev) => (prev[c.id] === dimStr ? prev : { ...prev, [c.id]: dimStr }));
                            }
                          }}
                          className="w-full h-full object-contain cursor-zoom-in transition-transform duration-200 group-hover:scale-[1.015]"
                        />
                        <div className="absolute top-2 right-2 flex items-center gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
                          <button
                            type="button"
                            onClick={() => setLightboxCard(c)}
                            className="w-8 h-8 rounded-lg bg-slate-950/70 text-white flex items-center justify-center hover:bg-slate-950"
                            title="大图高清查看"
                          >
                            <Maximize2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (!requireAdminDraw()) return;
                              if (isSynced) setDeleteConfirmId(confirmingDel ? null : c.id);
                              else handleDeleteCard(c, false);
                            }}
                            className="w-8 h-8 rounded-lg bg-slate-950/70 text-white hover:bg-red-600 flex items-center justify-center"
                            title="删除图片"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        {/* Sync & Img2Img Badges */}
                        <div className="absolute bottom-2 left-2 flex flex-wrap gap-1 pointer-events-none">
                          {c.savedToDb && (
                            <span className="px-2 py-0.5 rounded bg-emerald-600/90 text-white text-[10px] font-medium">
                              已同步库
                            </span>
                          )}
                          {c.savedToBucket && (
                            <span className="px-2 py-0.5 rounded bg-sky-600/90 text-white text-[10px] font-medium">
                              已同步桶
                            </span>
                          )}
                          {modeBadge && (
                            <span className="px-2 py-0.5 rounded bg-indigo-600/90 text-white text-[10px] font-medium">
                              {modeBadge}{c.referenceCount ? ` (${c.referenceCount}图)` : ''}
                            </span>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                  <div className="p-3 space-y-2 text-xs flex-1 flex flex-col justify-between">
                    <div>
                      <p className="wb-ink line-clamp-2" title={c.finalPrompt}>
                        {c.finalPrompt}
                      </p>
                      {c.negativePrompt && (
                        <p className="wb-muted text-[11px] line-clamp-1 mt-0.5">
                          负向词: {c.negativePrompt}
                        </p>
                      )}
                      <p className="wb-muted mt-1 tabular-nums text-[11px]">
                        {formatDateTime(c.createdAt)}
                        {realDim ? ` · 实出 ${realDim}` : c.size ? ` · ${c.size}` : ''}
                        {c.seed ? ` · Seed ${c.seed}` : ''}
                      </p>
                    </div>

                    {confirmingDel && (
                      <div className="p-2 rounded-lg border border-red-400/40 bg-red-50/70 dark:bg-red-950/30 space-y-1.5">
                        <div className="text-[11px] text-red-700 dark:text-red-300 font-medium">
                          此图片已同步云端，请选择删除方式：
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleDeleteCard(c, true)}
                            className="px-2 py-1 rounded bg-red-600 text-white text-[11px] font-medium"
                          >
                            本机与云端同步删除
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteCard(c, false)}
                            className="px-2 py-1 rounded border wb-border wb-panel wb-ink text-[11px]"
                          >
                            仅删本机
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteConfirmId(null)}
                            className="px-2 py-1 text-[11px] wb-muted"
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    )}

                    {!c.loading && !c.error && (
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t wb-border">
                        <div className="flex items-center gap-2.5">
                          <a
                            href={c.url}
                            download={`bcai-${c.id.slice(0, 8)}.${dlExt}`}
                            className="inline-flex items-center gap-1 wb-accent-text hover:underline font-medium min-h-[30px]"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>下载</span>
                          </a>
                          <button
                            type="button"
                            onClick={() => handleRemixCard(c)}
                            className="inline-flex items-center gap-1 wb-ink hover:wb-accent-text font-medium min-h-[30px]"
                            title="把该图的提示词、模型、风格、比例与 Seed 一键填回上方参数区"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>复用重绘</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (!requireAdminDraw()) return;
                              if (isSynced) setDeleteConfirmId(confirmingDel ? null : c.id);
                              else handleDeleteCard(c, false);
                            }}
                            className="inline-flex items-center gap-1 text-red-600 dark:text-red-400 hover:underline font-medium min-h-[30px]"
                            title="删除该图片"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>删除</span>
                          </button>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={c.savedToDb || savingCardId === c.id}
                            onClick={() => handleSave(c, 'db')}
                            className="inline-flex items-center gap-1 wb-ink hover:wb-accent-text disabled:text-emerald-600 font-medium min-h-[30px]"
                          >
                            <Database className="w-3.5 h-3.5" />
                            <span>{savingCardId === c.id ? '同步中…' : c.savedToDb ? '已同步库' : '同步库'}</span>
                          </button>
                          {bucketConnected && (
                            <button
                              type="button"
                              disabled={c.savedToBucket || savingCardId === c.id}
                              onClick={() => handleSave(c, 'bucket')}
                              className="inline-flex items-center gap-1 wb-ink hover:wb-accent-text disabled:text-sky-600 font-medium min-h-[30px]"
                            >
                              <HardDrive className="w-3.5 h-3.5" />
                              <span>{c.savedToBucket ? '已存桶' : '存桶'}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* High-res Lightbox Modal */}
      {lightboxCard && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-3 sm:p-6"
          onClick={() => setLightboxCard(null)}
        >
          <div
            className="w-full max-w-4xl max-h-[92vh] rounded-2xl border wb-border wb-panel shadow-2xl overflow-hidden flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-3 border-b wb-border">
              <div className="text-xs sm:text-sm font-semibold wb-ink truncate">
                高清图像详情 · {lightboxCard.modelId}
                {actualSizes[lightboxCard.id] ? ` · 实出 ${actualSizes[lightboxCard.id]}` : lightboxCard.size ? ` (${lightboxCard.size})` : ''}
                {lightboxCard.referenceCount ? ` · ${lightboxCard.referenceCount}张参考图` : ''}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    handleDeleteCard(
                      lightboxCard,
                      Boolean(lightboxCard.savedToDb || lightboxCard.savedToBucket)
                    )
                  }
                  className="h-8 px-2.5 rounded-lg border border-red-400/40 text-red-600 dark:text-red-400 hover:bg-red-500/10 text-xs inline-flex items-center gap-1"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{lightboxCard.savedToDb || lightboxCard.savedToBucket ? '删除(含云端)' : '删除图片'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setLightboxCard(null)}
                  className="w-8 h-8 rounded-lg flex items-center justify-center wb-muted hover:bg-black/5 dark:hover:bg-white/5"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 min-h-0 overflow-auto bg-slate-900/90 flex items-center justify-center p-3">
              <img
                src={lightboxCard.url}
                alt={lightboxCard.finalPrompt}
                className="max-w-full max-h-[64vh] object-contain rounded-lg shadow-lg"
              />
            </div>
            <div className="p-4 border-t wb-border space-y-2 text-xs">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="wb-muted font-medium">最终生效提示词：</div>
                  <div className="wb-ink font-mono break-words">{lightboxCard.finalPrompt}</div>
                  {lightboxCard.negativePrompt && (
                    <div className="wb-muted font-mono break-words">负向词：{lightboxCard.negativePrompt}</div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => handleCopyPrompt(lightboxCard.id, lightboxCard.finalPrompt)}
                  className="h-8 px-3 rounded-lg border wb-border wb-ink inline-flex items-center gap-1 shrink-0"
                >
                  {copiedPromptId === lightboxCard.id ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedPromptId === lightboxCard.id ? '已复制' : '复制提示词'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
