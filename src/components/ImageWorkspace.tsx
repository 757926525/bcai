import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Check,
  CloudDownload,
  CloudUpload,
  Copy,
  Database,
  Dices,
  Download,
  HardDrive,
  Image as ImageIcon,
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
  ExternalImageProvider,
  ExternalProvider,
  GeneratedImageCard,
  ImageProviderType,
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
  onLimitAlert?: (alert: ModelLimitAlert, handlers?: { onRetry?: () => void; onSwitchModel?: (nextModelId: string) => void }) => void;
}

const LS_IMG_PROVIDERS = 'bcai.imageProviders.v1';

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result || ''));
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

const NEGATIVE_PRESETS = [
  'low quality, blurry, watermark, text, deformed, bad anatomy',
  '模糊, 低分辨率, 水印, 文字, 多余手指, 畸形肢体, 过曝',
];

const QUICK_SIZES: Array<{ value: string; label: string }> = [
  { value: '1024x1024', label: '1:1 方图 (1024×1024)' },
  { value: '1280x720', label: '16:9 横屏高清 (1280×720)' },
  { value: '720x1280', label: '9:16 竖屏海报 (720×1280)' },
  { value: '1024x768', label: '4:3 标准横图 (1024×768)' },
  { value: '768x1024', label: '3:4 标准竖图 (768×1024)' },
  { value: '1200x800', label: '3:2 摄影横幅 (1200×800)' },
  { value: '800x1200', label: '2:3 人像摄影 (800×1200)' },
  { value: '1344x576', label: '21:9 超宽银幕 (1344×576)' },
  { value: '512x512', label: '1:1 极速预览 (512×512)' },
];

const TEXT_ONLY_HINT_PATTERN =
  /^(deepseek-(chat|reasoner|coder|v\d|r\d)|gpt-(3\.5|4(?!.*image)|5|o1|o3)|claude-|grok-|moonshot-|glm-|ernie-|qwen[-/]?\d|llama[-/]?\d|mistral-|mixtral-|gemma|phi-|gemini-(?!.*image)|@cf\/(meta\/llama|qwen\/|deepseek-ai\/)|.*-(instruct|chat|coder|reasoner|embed|whisper|tts))/i;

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
  const [busy, setBusy] = useState(false);
  const [syncingAll, setSyncingAll] = useState(false);
  const [pullingCloud, setPullingCloud] = useState(false);
  const [savingCardId, setSavingCardId] = useState<string | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [cards, setCards] = useState<GeneratedImageCard[]>([]);
  const [lightboxCard, setLightboxCard] = useState<GeneratedImageCard | null>(null);
  const [copiedPromptId, setCopiedPromptId] = useState<string | null>(null);
  const galleryLoadedRef = useRef(false);

  const [externalImageProviders, setExternalImageProviders] = useState<ExternalImageProvider[]>(() => {
    const saved = loadLocalJson<ExternalImageProvider[]>(LS_IMG_PROVIDERS, []);
    return saved.length > 0 ? saved : DEFAULT_EXTERNAL_IMAGE_PROVIDERS;
  });

  useEffect(() => {
    saveLocalJson(LS_IMG_PROVIDERS, externalImageProviders);
  }, [externalImageProviders]);

  // Load persisted generated images from IndexedDB on mount so switching tabs never loses images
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

  // Combined model options (built-in Pollinations zero-key + CF Workers AI + external endpoints)
  const externalModelOptions = useMemo(
    () =>
      externalImageProviders
        .filter((p) => p.enabled && p.modelId.trim())
        .map((p) => ({
          id: `ext:${p.id}::${p.modelId}`,
          rawModelId: p.modelId,
          provider: p,
          name: `${p.name} · ${p.modelId}`,
          providerType: p.providerType,
          defaultSteps: p.providerType === 'siliconflow' ? 20 : 24,
          maxSteps: 40,
          supportsCustomSize: true,
          supportsNegativePrompt: true,
          supportsGuidance: p.providerType !== 'openai-image',
          requiresKey: true,
          quotaSummary: p.apiKey ? '外接凭证已填写 · 直接可用' : '需在上方「外接绘图 API 配置」中填写免费 Key',
        })),
    [externalImageProviders]
  );

  const builtinPollinations = useMemo(
    () => ORIGINAL_IMAGE_MODELS.filter((m) => m.providerType === 'pollinations'),
    []
  );
  const builtinWorkers = useMemo(
    () => ORIGINAL_IMAGE_MODELS.filter((m) => m.providerType === 'workers-ai'),
    []
  );

  const selectedBuiltin = ORIGINAL_IMAGE_MODELS.find((m) => m.id === modelId);
  const selectedExternal = externalModelOptions.find((m) => m.id === modelId);
  const selectedMeta = selectedExternal || selectedBuiltin || ORIGINAL_IMAGE_MODELS[0];

  const parsedWidth = Math.min(Math.max(Number.parseInt(widthText, 10) || 1024, 256), 2048);
  const parsedHeight = Math.min(Math.max(Number.parseInt(heightText, 10) || 1024, 256), 2048);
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

  const requireAdminDraw = (tip = '当前为游客只读模式，仅管理员登录后可操作绘图'): boolean => {
    if (isAdmin) return true;
    onShowToast?.(tip);
    onOpenAuthModal?.();
    return false;
  };

  // Live capability & custom dimension note for selected model
  const modelHintInfo = useMemo(() => {
    const rawId = selectedExternal ? selectedExternal.rawModelId : selectedMeta.id;
    const pType = selectedMeta.providerType;
    if (TEXT_ONLY_HINT_PATTERN.test(rawId.trim())) {
      return {
        level: 'error' as const,
        text: `模型「${rawId}」属于文本/代码模型，不支持图像生成，请更换为 FLUX / Kolors / SDXL 等生图模型。`,
      };
    }
    if (selectedExternal && !selectedExternal.provider.apiKey.trim()) {
      return {
        level: 'warn' as const,
        text: `外接绘图渠道「${selectedExternal.provider.name}」尚未填写 API Key，点击生成前请先在「外接免费绘图 API」中配置密钥（或切回免 Key 的 Pollinations FLUX）。`,
      };
    }
    if (!selectedMeta.supportsCustomSize) {
      return {
        level: 'info' as const,
        text: '当前模型固定输出 1024×1024；若需要任意比例/自定义分辨率，请使用 Pollinations FLUX、Leonardo 或 SDXL / Kolors。',
      };
    }
    if (pType === 'workers-ai' && (parsedWidth > 1024 || parsedHeight > 1024 || parsedWidth % 8 !== 0 || parsedHeight % 8 !== 0)) {
      return {
        level: 'info' as const,
        text: `Cloudflare Workers AI 将在后端自动把 ${parsedWidth}×${parsedHeight} 等比对齐缩放至模型支持上限，避免自定义尺寸生成失败。`,
      };
    }
    if (pType === 'siliconflow' && (parsedWidth % 64 !== 0 || parsedHeight % 64 !== 0 || parsedWidth < 512 || parsedHeight < 512)) {
      return {
        level: 'info' as const,
        text: `硅基流动 Kolors 要求分辨率为 64 的倍数且 >=512，生成时后端会自动等比对齐至最接近的合法规格。`,
      };
    }
    return null;
  }, [selectedExternal, selectedMeta, parsedWidth, parsedHeight]);

  const handleModelChange = (id: string) => {
    setModelId(id);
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
      modelId: 'dall-e-3',
      enabled: true,
    };
    setExternalImageProviders((prev) => [...prev, next]);
  };

  const handleDeleteExternalProvider = (id: string) => {
    if (!requireAdminDraw()) return;
    setExternalImageProviders((prev) => prev.filter((p) => p.id !== id));
    if (selectedExternal?.provider.id === id) {
      setModelId(ORIGINAL_IMAGE_MODELS[0].id);
    }
  };

  const generateWithParams = async (overrideModelId?: string) => {
    if (!requireAdminDraw()) return;
    const clean = prompt.trim();
    if (!clean || busy) return;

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
    const effectiveModelName = extOption ? extOption.rawModelId : activeMeta.id;
    const effectiveProviderType: ImageProviderType = extOption
      ? extOption.providerType
      : activeMeta.providerType;

    const reqWidth = parsedWidth;
    const reqHeight = parsedHeight;
    const requestedSizeStr = `${reqWidth}x${reqHeight}`;

    setCards((prev) => [
      {
        id: cardId,
        prompt: clean,
        negativePrompt: negativePrompt.trim(),
        finalPrompt: clean,
        modelId: targetModelId,
        providerType: effectiveProviderType,
        stylePreset,
        size: requestedSizeStr,
        guidance,
        seed: seed.trim() || undefined,
        url: '',
        createdAt: now,
        loading: true,
      },
      ...prev,
    ]);

    const w = reqWidth;
    const h = reqHeight;

    try {
      const res = await fetch('/api/image', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          prompt: clean,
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
          width: w,
          height: h,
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
      let finalPrompt = clean;
      let finalNegative = negativePrompt.trim();
      let appliedSize = requestedSizeStr;
      try {
        finalPrompt = decodeURIComponent(res.headers.get('x-final-prompt') || clean);
        const negHdr = res.headers.get('x-final-negative');
        if (negHdr) finalNegative = decodeURIComponent(negHdr);
        const sizeHdr = res.headers.get('x-applied-size');
        if (sizeHdr) appliedSize = sizeHdr;
        const sizeNoteHdr = res.headers.get('x-size-note');
        if (sizeNoteHdr) {
          onShowToast?.(decodeURIComponent(sizeNoteHdr));
        }
      } catch {
        // keep clean
      }

      const completedCard: GeneratedImageCard = {
        id: cardId,
        prompt: clean,
        negativePrompt: finalNegative,
        finalPrompt,
        modelId: targetModelId,
        providerType: effectiveProviderType,
        stylePreset,
        size: appliedSize,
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
        const rec = pickFallbackImageModel(targetModelId, ORIGINAL_IMAGE_MODELS);
        if (rec) {
          alert.recommendedModelId = rec.id;
          alert.recommendedModelLabel = rec.name;
        }
        onLimitAlert(alert, {
          onRetry: () => {
            setCards((prev) => prev.filter((c) => c.id !== cardId));
            generateWithParams(targetModelId);
          },
          onSwitchModel: (nextModelId) => {
            handleModelChange(nextModelId);
            setCards((prev) => prev.filter((c) => c.id !== cardId));
            generateWithParams(nextModelId);
          },
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleGenerate = () => generateWithParams();

  const handleRemixCard = (c: GeneratedImageCard) => {
    if (!requireAdminDraw()) return;
    setPrompt(c.prompt);
    setNegativePrompt(c.negativePrompt || '');
    if (c.modelId) handleModelChange(c.modelId);
    if (c.stylePreset) setStylePreset(c.stylePreset);
    if (c.size) applyPresetSize(c.size);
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
        const merged = [...toAdd, ...prev].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
        return merged;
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

  const validCards = cards.filter((c) => !c.loading && !c.error && Boolean(c.url));
  const unsyncedDbCount = validCards.filter((c) => !c.savedToDb).length;
  const unsyncedBucketCount = validCards.filter((c) => !c.savedToBucket).length;

  return (
    <div className="flex-1 overflow-y-auto px-3 sm:px-5 py-4 sm:py-6">
      <div className="max-w-5xl mx-auto space-y-5">
        {!isAdmin && (
          <div className="rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/70 dark:bg-blue-950/30 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-blue-900 dark:text-blue-200 min-w-0">
              <Lock className="w-4 h-4 shrink-0" />
              <span>当前处于游客只读模式：可浏览生图界面与参数配置，仅管理员登录后可点击绘制、删除或云端同步。</span>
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

        {/* Prompt & Negative Prompt & Settings Card */}
        <div className="rounded-xl border wb-border wb-panel p-3.5 sm:p-5 space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5">
            {/* Positive Prompt */}
            <div className="lg:col-span-7 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-semibold wb-ink">正向画面描述词（Prompt）</label>
                <span className="text-[11px] wb-muted">支持中文输入，自动英文摄影/插画精度增强</span>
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
                  isAdmin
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
                    内置 Pollinations FLUX 系列免 Key 开箱即用；也可在此填写硅基流动 Kolors（免费中文绘图）、Hugging Face FLUX.1-dev 或 Together/OpenAI 兼容接口密钥，保存后自动加入下方模型选区。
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
                {externalImageProviders.map((ep) => (
                  <div
                    key={ep.id}
                    className="rounded-lg border wb-border wb-panel p-2.5 grid grid-cols-1 md:grid-cols-12 gap-2 items-center text-xs"
                  >
                    <div className="md:col-span-3 flex items-center gap-2 min-w-0">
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
                ))}
              </div>
            </div>
          )}

          {/* Settings Zone */}
          {showAdvanced && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 p-3 rounded-lg wb-bg border wb-border">
              <label className="sm:col-span-2 lg:col-span-4 flex flex-col gap-1 text-xs wb-muted">
                <span>绘图 AI 引擎与模型</span>
                <select
                  value={modelId}
                  onChange={(e) => handleModelChange(e.target.value)}
                  className="h-10 px-2.5 rounded-lg border wb-border wb-panel text-xs sm:text-sm wb-ink"
                >
                  <optgroup label="内置免 Key 免费引擎（无需密钥 · 即开即用）">
                    {builtinPollinations.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="Cloudflare Workers AI 免费绘图（需配置 CF 凭证或 Pages env.AI）">
                    {builtinWorkers.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </optgroup>
                  {externalModelOptions.length > 0 && (
                    <optgroup label="外接免费 / 兼容绘图接口">
                      {externalModelOptions.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </label>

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

              <div className="sm:col-span-2 lg:col-span-6 flex flex-col gap-1 text-xs wb-muted">
                <div className="flex items-center justify-between gap-2">
                  <span>画幅预设与自由调节像素尺寸（256~2048 px）</span>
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
                    <label className="flex-1 min-w-0 flex items-center h-10 px-2 rounded-lg border wb-border wb-panel gap-1">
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
                    <label className="flex-1 min-w-0 flex items-center h-10 px-2 rounded-lg border wb-border wb-panel gap-1">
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
              disabled={isAdmin && (busy || !prompt.trim())}
              className="h-11 px-5 rounded-lg wb-accent text-sm font-medium inline-flex items-center gap-2 disabled:opacity-50 whitespace-nowrap"
            >
              <ImageIcon className="w-4 h-4" />
              <span>{busy ? '正在高质量绘制…' : isAdmin ? '立即生成图像' : '立即生成图像（需管理员）'}</span>
            </button>
            <p className="text-xs wb-muted leading-relaxed">
              {selectedMeta.quotaSummary} · 当前尺寸 {parsedWidth}×{parsedHeight} · Ctrl+Enter 生成
            </p>
          </div>
        </div>

        {/* Gallery Sync & Management Toolbar */}
        <div className="rounded-xl border wb-border wb-panel px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 wb-ink font-medium">
            <ImageIcon className="w-4 h-4 wb-accent-text shrink-0" />
            <span>
              生成作品画廊（{cards.length} 张 · 已本机持久化）
            </span>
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
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {cards.map((c) => {
              const isSynced = Boolean(c.savedToDb || c.savedToBucket);
              const confirmingDel = deleteConfirmId === c.id;
              return (
                <div
                  key={c.id}
                  className="rounded-xl border wb-border wb-panel overflow-hidden flex flex-col"
                >
                  <div className="aspect-square wb-code flex items-center justify-center overflow-hidden relative group">
                    {c.loading ? (
                      <div className="flex flex-col items-center gap-2 text-xs wb-muted">
                        <span className="w-5 h-5 rounded-full border-2 border-blue-500 border-t-transparent animate-spin" />
                        <span>正在优化描述词并绘制画面…</span>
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
                          className="w-full h-full object-cover cursor-zoom-in transition-transform duration-200 group-hover:scale-[1.02]"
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
                        {/* Sync Status Badge */}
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
                        {c.size ? ` · ${c.size}` : ''}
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
                            download={`bcai-${c.id.slice(0, 8)}.png`}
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
                高清图像详情 · {lightboxCard.modelId} {lightboxCard.size ? `(${lightboxCard.size})` : ''}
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
