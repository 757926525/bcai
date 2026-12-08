export interface NormalizedImageDimensions {
  width: number;
  height: number;
  omitSize: boolean;
  adjusted: boolean;
  note?: string;
}

export interface ImageModelCapabilityCheck {
  ok: boolean;
  code?: 'UNSUPPORTED_IMAGE_MODEL';
  error?: string;
}

const KNOWN_POLLINATIONS_IMAGE_MODELS = new Set([
  'flux',
  'flux-realism',
  'flux-anime',
  'flux-3d',
  'turbo',
  'sana',
  'kontext',
  'gptimage',
]);

const KNOWN_WORKERS_IMAGE_PATTERNS = [
  /flux-1-schnell/i,
  /lucid-origin/i,
  /phoenix/i,
  /stable-diffusion/i,
  /dreamshaper/i,
];

const TEXT_ONLY_MODEL_PATTERN =
  /^(deepseek-(chat|reasoner|coder|v\d|r\d)|gpt-(3\.5|4(?!.*image)|5|o1|o3)|claude-|grok-|moonshot-|glm-|ernie-|qwen[-/]?\d|llama[-/]?\d|mistral-|mixtral-|gemma|phi-|gemini-(?!.*image)|@cf\/(meta\/llama|qwen\/|deepseek-ai\/|ibm\/|mistral|google\/gemma)|.*-(instruct|chat|coder|reasoner|embed|embedding|whisper|tts|transcribe|live))/i;

export function validateImageModelCapability(
  model: string,
  providerType: string
): ImageModelCapabilityCheck {
  const trimmed = (model || '').trim();
  if (!trimmed) {
    return {
      ok: false,
      code: 'UNSUPPORTED_IMAGE_MODEL',
      error: '请先选择或填写有效的绘图模型 ID（当前模型 ID 为空）。',
    };
  }

  if (!['pollinations', 'workers-ai', 'siliconflow', 'huggingface', 'openai-image'].includes(providerType)) {
    return {
      ok: false,
      code: 'UNSUPPORTED_IMAGE_MODEL',
      error: `不支持的绘图引擎类型「${providerType}」，请切换至 Pollinations、CF Workers AI、硅基流动或 OpenAI Images 兼容接口。`,
    };
  }

  if (providerType === 'pollinations') {
    const sub = trimmed.replace(/^pollinations:/i, '').toLowerCase();
    if (KNOWN_POLLINATIONS_IMAGE_MODELS.has(sub)) {
      return { ok: true };
    }
    if (TEXT_ONLY_MODEL_PATTERN.test(sub)) {
      return {
        ok: false,
        code: 'UNSUPPORTED_IMAGE_MODEL',
        error: `模型「${trimmed}」属于文本对话模型，不支持图像生成。请切换至 Pollinations FLUX / Turbo 等生图模型。`,
      };
    }
    return {
      ok: false,
      code: 'UNSUPPORTED_IMAGE_MODEL',
      error: `Pollinations 暂不支持模型「${trimmed}」，请改用 flux、flux-realism、flux-anime、flux-3d 或 turbo。`,
    };
  }

  if (providerType === 'workers-ai') {
    if (KNOWN_WORKERS_IMAGE_PATTERNS.some((re) => re.test(trimmed))) {
      return { ok: true };
    }
    return {
      ok: false,
      code: 'UNSUPPORTED_IMAGE_MODEL',
      error: `Cloudflare Workers AI 模型「${trimmed}」不是受支持的图像生成模型，不支持文生图。请改用 FLUX.1 schnell、Leonardo Lucid Origin / Phoenix 或 SDXL 绘图模型。`,
    };
  }

  // External providers (siliconflow / huggingface / openai-image): catch obvious text/chat models pasted by mistake
  if (TEXT_ONLY_MODEL_PATTERN.test(trimmed)) {
    return {
      ok: false,
      code: 'UNSUPPORTED_IMAGE_MODEL',
      error: `模型「${trimmed}」看起来是文本/代码/语音模型，不支持图像生成功能。请改填 Kolors / FLUX / SDXL / DALL-E 等生图模型 ID。`,
    };
  }

  return { ok: true };
}

function snapToStep(val: number, step: number, min: number, max: number): number {
  const rounded = Math.round(val / step) * step;
  return Math.min(Math.max(rounded, min), max);
}

export function normalizeImageDimensions(
  reqWidth: unknown,
  reqHeight: unknown,
  providerType: string,
  model: string
): NormalizedImageDimensions {
  const rawW = Number(reqWidth) || 1024;
  const rawH = Number(reqHeight) || 1024;
  const clampedReqW = Math.min(Math.max(Math.round(rawW), 256), 2048);
  const clampedReqH = Math.min(Math.max(Math.round(rawH), 256), 2048);
  const lowerModel = (model || '').toLowerCase();

  // Fixed-size Workers AI FLUX.1 schnell
  if (providerType === 'workers-ai' && lowerModel.includes('flux-1-schnell')) {
    const changed = clampedReqW !== 1024 || clampedReqH !== 1024;
    return {
      width: 1024,
      height: 1024,
      omitSize: true,
      adjusted: changed,
      note: changed ? 'FLUX.1 schnell 官方固定输出 1024×1024（已自动按默认尺寸生成）' : undefined,
    };
  }

  // OpenAI DALL-E discrete dimension rules
  if (providerType === 'openai-image' && lowerModel.includes('dall-e-3')) {
    const ratio = clampedReqW / clampedReqH;
    let targetW = 1024;
    let targetH = 1024;
    if (ratio >= 1.25) {
      targetW = 1792;
      targetH = 1024;
    } else if (ratio <= 0.8) {
      targetW = 1024;
      targetH = 1792;
    }
    const changed = clampedReqW !== targetW || clampedReqH !== targetH;
    return {
      width: targetW,
      height: targetH,
      omitSize: false,
      adjusted: changed,
      note: changed ? `DALL·E 3 仅支持特定规格，已按当前比例适配为 ${targetW}×${targetH}` : undefined,
    };
  }

  if (providerType === 'openai-image' && lowerModel.includes('dall-e-2')) {
    const avg = (clampedReqW + clampedReqH) / 2;
    const sq = avg <= 384 ? 256 : avg <= 768 ? 512 : 1024;
    const changed = clampedReqW !== sq || clampedReqH !== sq;
    return {
      width: sq,
      height: sq,
      omitSize: false,
      adjusted: changed,
      note: changed ? `DALL·E 2 仅支持正方形规格，已适配为 ${sq}×${sq}` : undefined,
    };
  }

  // Determine engine-safe bounds & pixel alignment
  let minDim = 256;
  let maxDim = 1536;
  let maxPixels = 1600 * 1024;
  let align = 8;

  if (providerType === 'workers-ai') {
    if (lowerModel.includes('lucid-origin') || lowerModel.includes('phoenix')) {
      maxDim = 1120;
      maxPixels = 1120 * 1120;
      align = 8;
    } else {
      // SDXL / SDXL-Lightning / DreamShaper strictly cap <= 1024 on Workers AI
      maxDim = 1024;
      maxPixels = 1024 * 1024;
      align = 8;
    }
  } else if (providerType === 'siliconflow') {
    minDim = 512;
    maxDim = 1536;
    maxPixels = 1536 * 1280;
    align = 64;
  } else if (providerType === 'huggingface' || providerType === 'openai-image') {
    minDim = 256;
    maxDim = 1536;
    maxPixels = 1536 * 1280;
    align = 16;
  } else {
    // Pollinations free tier reliable bounds
    minDim = 256;
    maxDim = 1600;
    maxPixels = 1600 * 1024;
    align = 8;
  }

  let scale = 1;
  if (clampedReqW > maxDim || clampedReqH > maxDim) {
    scale = Math.min(maxDim / clampedReqW, maxDim / clampedReqH);
  }
  const scaledPixels = clampedReqW * scale * (clampedReqH * scale);
  if (scaledPixels > maxPixels) {
    scale *= Math.sqrt(maxPixels / scaledPixels);
  }

  const finalW = snapToStep(clampedReqW * scale, align, minDim, maxDim);
  const finalH = snapToStep(clampedReqH * scale, align, minDim, maxDim);
  const changed = finalW !== clampedReqW || finalH !== clampedReqH;

  return {
    width: finalW,
    height: finalH,
    omitSize: false,
    adjusted: changed,
    note: changed
      ? `已将自定义尺寸 ${clampedReqW}×${clampedReqH} 等比对齐适配为模型支持的 ${finalW}×${finalH}`
      : undefined,
  };
}

export function sanitizeNegativePromptForSafety(rawNeg: string): string {
  const clean = (rawNeg || '').trim();
  if (!clean) return '';
  // Remove raw explicit/sensitive keywords inside negative_prompt that frequently trigger naive keyword filters
  const riskyPattern =
    /\b(nsfw|nude|naked|nudity|porn|pornography|erotic|explicit|sex|sexual|hentai|gore|bloody|violence|violent|r18|adult)\b|色情|裸露|成人|暴力|血腥|露点/gi;
  const sanitized = clean
    .replace(riskyPattern, ' ')
    .replace(/\s*[,，]+\s*/g, ', ')
    .replace(/(^,\s*|,\s*$)/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!sanitized) {
    return 'low quality, blurry, watermark, distorted, bad anatomy';
  }
  return sanitized;
}

export function isLlmRefusalText(text: string): boolean {
  const t = (text || '').trim().toLowerCase();
  if (!t) return true;
  return (
    t.startsWith("i can't") ||
    t.startsWith('i cannot') ||
    t.startsWith("i'm sorry") ||
    t.includes('cannot fulfill') ||
    t.includes('against my safety') ||
    t.includes('violates our') ||
    t.includes('inappropriate content') ||
    t.includes('无法生成') ||
    t.includes('无法协助') ||
    t.includes('违反安全') ||
    t.includes('不符合安全')
  );
}

export interface UpstreamImageErrorInfo {
  status: number;
  code: 'SENSITIVE_CONTENT_BLOCKED' | 'UNSUPPORTED_IMAGE_MODEL' | 'RATE_LIMIT_WAIT' | 'DIMENSION_ERROR' | 'UPSTREAM_ERROR';
  message: string;
}

export function classifyUpstreamImageError(
  httpStatus: number,
  rawBody: string,
  model: string,
  providerType: string
): UpstreamImageErrorInfo {
  const raw = (rawBody || '').trim();
  const low = raw.toLowerCase();

  if (
    httpStatus === 451 ||
    low.includes('safety') ||
    low.includes('nsfw') ||
    low.includes('content_filter') ||
    low.includes('content_policy') ||
    low.includes('content policy') ||
    low.includes('moderation') ||
    low.includes('sensitive') ||
    low.includes('prohibited') ||
    low.includes('inappropriate') ||
    low.includes('blocked') ||
    low.includes('敏感') ||
    low.includes('违规') ||
    low.includes('审核')
  ) {
    return {
      status: 422,
      code: 'SENSITIVE_CONTENT_BLOCKED',
      message: `上游绘图引擎内容安全审核拦截（${model}）：提示词或画面描述可能包含敏感词/受限场景。已自动清理负向词重尝试试仍被上游拦截，建议微调描述词或换用其他免费引擎。`,
    };
  }

  if (
    httpStatus === 404 ||
    low.includes('model_not_found') ||
    low.includes('no such model') ||
    low.includes('not an image') ||
    low.includes('does not support image') ||
    low.includes('unsupported model') ||
    low.includes('model is not supported') ||
    low.includes('is not a valid model') ||
    low.includes('decommissioned') ||
    (low.includes('model') && low.includes('not found'))
  ) {
    return {
      status: 400,
      code: 'UNSUPPORTED_IMAGE_MODEL',
      message: `模型「${model}」不支持图像生成或接口无法识别该模型 ID（${raw.slice(0, 140)}）。请切换至内置 FLUX / Kolors 等生图模型。`,
    };
  }

  if (
    low.includes('free_limit') ||
    low.includes('free limit') ||
    low.includes('retry after') ||
    httpStatus === 429 ||
    low.includes('rate limit') ||
    low.includes('too many requests') ||
    low.includes('neurons')
  ) {
    const retryMatch = raw.match(/retry after\s+(\d+\s*s?)/i);
    const waitHint = retryMatch ? `约 ${retryMatch[1]} 后可重试` : '请稍等片刻后重试';
    return {
      status: 429,
      code: 'RATE_LIMIT_WAIT',
      message:
        providerType === 'pollinations'
          ? `Pollinations 免费通道触发同 IP 频率限制（每 45 秒 1 张，${waitHint}），也可切换 SiliconFlow Kolors 或 Workers AI 继续生图。`
          : `绘图接口触发频率或配额限流（${waitHint}）：${raw.slice(0, 140)}`,
    };
  }

  if (
    httpStatus === 400 &&
    (low.includes('image_size') ||
      low.includes('width') ||
      low.includes('height') ||
      low.includes('dimension') ||
      low.includes('resolution') ||
      low.includes('aspect') ||
      low.includes('multiple of'))
  ) {
    return {
      status: 400,
      code: 'DIMENSION_ERROR',
      message: `当前模型（${model}）不支持所提交的像素尺寸参数：${raw.slice(0, 160)}`,
    };
  }

  return {
    status: httpStatus >= 400 ? httpStatus : 500,
    code: 'UPSTREAM_ERROR',
    message: raw ? `绘图服务返回 HTTP ${httpStatus}: ${raw.slice(0, 200)}` : `绘图服务异常 (HTTP ${httpStatus})`,
  };
}
