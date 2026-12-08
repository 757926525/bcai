import React, { useEffect, useMemo, useRef, useState } from 'react';
import JSZip from 'jszip';
import {
  ArrowDown,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Copy,
  Download,
  FileArchive,
  FileCode2,
  FileText,
  FolderGit2,
  GitBranch,
  Image as ImageIcon,
  Link2,
  Lock,
  Mail,
  Paperclip,
  Pause,
  Play,
  Plug,
  RefreshCw,
  Rocket,
  Send,
  Sparkles,
  Square,
  StickyNote,
  Trash2,
  Unlink,
  Upload,
  UploadCloud,
  X,
} from 'lucide-react';
import { MODE_SUGGESTIONS } from '../data/models';
import {
  ChatAttachment,
  ChatMessage,
  CodingFeaturesConfig,
  ConnectorItem,
  Conversation,
  GitRepo,
  ModelOption,
  ProviderStatusInfo,
} from '../types';
import {
  analyzeProjectCompleteness,
  extractCodeBlocks,
  hasUnclosedCodeFence,
  suggestCodeFilename,
} from '../utils/codeBlocks';
import {
  buildDeployConfigTemplates,
  createProjectZipBase64,
  ProjectFileEntry,
  triggerBlobDownload,
} from '../utils/deployBundle';
import { formatBytes, formatDateTime, formatTimeShort, loadLocalJson, saveLocalJson, uid } from '../utils/format';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ProjectStatusLights, ProjectWritePhase } from './StatusIndicator';

interface ChatWorkspaceProps {
  conversation: Conversation;
  allConversations: Conversation[];
  activeModel?: ModelOption;
  providerStatus?: ProviderStatusInfo;
  isStreaming: boolean;
  writePhase: ProjectWritePhase;
  activeStreamModel?: string;
  streamStartedAt?: number | null;
  autoContinue: boolean;
  autoContinueRound?: number;
  completenessDetail?: string;
  onToggleAutoContinue: () => void;
  topInfoExpanded: boolean;
  onCopyConversation: () => void;
  isAdmin: boolean;
  codingFeatures: CodingFeaturesConfig;
  isMobileLayout: boolean;
  connectors?: ConnectorItem[];
  gitRepos?: GitRepo[];
  onSend: (text: string, attachments?: ChatAttachment[]) => void;
  onStopStream: () => void;
  onTogglePauseSession: () => void;
  onResumePartial: () => void;
  onClearAttachedFile: () => void;
  onBatchPushBlocksToRepo?: (blocks: Array<{ lang: string; filename?: string; code: string }>) => void;
  onSaveProjectToConnector?: (
    connectorId: string,
    targetDir: string,
    files: ProjectFileEntry[],
    options?: { includeZip?: boolean; zipFilename?: string; recipientEmail?: string; subject?: string }
  ) => Promise<{ message: string }>;
  onAppendLocalExchange?: (userText: string, assistantText: string) => void;
  onConnectConvRepo?: (repoFullName: string, branch?: string) => Promise<void> | void;
  onDisconnectConvRepo?: () => void;
  onInspectConvRepo?: () => Promise<void> | void;
  onConfirmPlanAndWrite?: (planContent: string, skipPlan?: boolean) => void;
  onOpenAuthModal?: () => void;
  onSwitchToChatMode?: () => void;
  onOpenImageTab?: () => void;
  repoConnected: boolean;
  onOpenRepoTab: () => void;
  onOpenConnectorsTab?: () => void;
  onOpenExportModal: () => void;
  onShowToast: (msg: string) => void;
}

const LS_SCRATCHPAD = 'bcai.scratchpad.v1';

export const ChatWorkspace: React.FC<ChatWorkspaceProps> = ({
  conversation,
  allConversations,
  activeModel,
  providerStatus,
  isStreaming,
  writePhase,
  activeStreamModel,
  streamStartedAt,
  autoContinue,
  autoContinueRound,
  completenessDetail,
  onToggleAutoContinue,
  topInfoExpanded,
  onCopyConversation,
  isAdmin,
  codingFeatures,
  isMobileLayout,
  connectors = [],
  gitRepos = [],
  onSend,
  onStopStream,
  onTogglePauseSession,
  onResumePartial,
  onClearAttachedFile,
  onBatchPushBlocksToRepo,
  onSaveProjectToConnector,
  onAppendLocalExchange,
  onConnectConvRepo,
  onDisconnectConvRepo,
  onInspectConvRepo,
  onConfirmPlanAndWrite,
  onOpenAuthModal,
  onSwitchToChatMode,
  onOpenImageTab,
  repoConnected,
  onOpenRepoTab,
  onOpenConnectorsTab,
  onOpenExportModal,
  onShowToast,
}) => {
  const [input, setInput] = useState('');
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [trayOpen, setTrayOpen] = useState(false);
  const [trayTab, setTrayTab] = useState<'scratchpad' | 'downloads' | 'attachments'>('scratchpad');
  const [scratchpad, setScratchpad] = useState<string>(() => loadLocalJson(LS_SCRATCHPAD, ''));

  // Per-conversation repo connect/inspect UI state
  const [repoPickerOpen, setRepoPickerOpen] = useState(false);
  const [repoInput, setRepoInput] = useState('');
  const [repoBranchInput, setRepoBranchInput] = useState('');
  const [connectingRepo, setConnectingRepo] = useState(false);
  const [inspectExpanded, setInspectExpanded] = useState(false);

  // Auto-scroll management
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const stickToBottomRef = useRef(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentListRef = useRef<HTMLDivElement>(null);

  // Quick 1-click push menu (left of upload) & copy conversation status
  const [pushMenuOpen, setPushMenuOpen] = useState(false);
  const [copiedMsgId, setCopiedMsgId] = useState<string>('');

  // Project-level Connector save modal state
  const [connectorModalProject, setConnectorModalProject] = useState<{
    title: string;
    files: ProjectFileEntry[];
    preferredPreset?: string;
  } | null>(null);
  const [selectedConnectorId, setSelectedConnectorId] = useState('');
  const [saveTargetDir, setSaveTargetDir] = useState('bcai-code');
  const [includeZipWithSave, setIncludeZipWithSave] = useState(true);
  const [recipientEmailInput, setRecipientEmailInput] = useState('');
  const [savingToConnector, setSavingToConnector] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const touchStartYRef = useRef<number | null>(null);

  const readOnlyGuest = !isAdmin;
  const effectiveRepoConnected = Boolean(conversation.repoFullName || repoConnected);

  const requireAdminOp = (tip = '当前为游客只读模式，仅管理员登录后可操作'): boolean => {
    if (isAdmin) return true;
    onShowToast(tip);
    onOpenAuthModal?.();
    return false;
  };

  useEffect(() => {
    saveLocalJson(LS_SCRATCHPAD, scratchpad);
  }, [scratchpad]);

  const scrollToBottom = (smooth = false) => {
    const el = scrollRef.current;
    if (!el) return;
    if (smooth) {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    } else {
      el.scrollTop = el.scrollHeight;
    }
  };

  // Always snap to bottom on conversation switch
  useEffect(() => {
    stickToBottomRef.current = true;
    setShowScrollBottom(false);
    requestAnimationFrame(() => scrollToBottom(false));
  }, [conversation.id]);

  // Keep scrolling smoothly upward when messages update or expand if user hasn't scrolled up
  useEffect(() => {
    if (stickToBottomRef.current) {
      requestAnimationFrame(() => scrollToBottom(false));
    }
  }, [conversation.messages]);

  useEffect(() => {
    const inner = contentListRef.current;
    if (!inner || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (stickToBottomRef.current) {
        scrollToBottom(false);
      }
    });
    ro.observe(inner);
    return () => ro.disconnect();
  }, []);

  const handleViewportScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (dist <= 36) {
      stickToBottomRef.current = true;
      setShowScrollBottom(false);
    } else if (dist > 90) {
      stickToBottomRef.current = false;
      setShowScrollBottom(true);
    }
  };

  const adjustHeight = () => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  };

  const normalizeBlocksToFiles = (
    blocks: Array<{ lang: string; filename?: string; code: string }>
  ): ProjectFileEntry[] => {
    const used = new Set<string>();
    return blocks.map((b, idx) => {
      let target = suggestCodeFilename(b.lang, idx, b.filename);
      if (used.has(target)) {
        target = `module-${idx + 1}-${target.split('/').pop()}`;
      }
      used.add(target);
      return { path: target, code: b.code, lang: b.lang || 'text' };
    });
  };

  const getLatestProjectSnapshot = (): {
    files: ProjectFileEntry[];
    blocks: Array<{ lang: string; filename?: string; code: string }>;
    readmeContent: string;
  } => {
    const assistantMsgs = [...conversation.messages].reverse().filter((m) => m.role === 'assistant');
    for (const m of assistantMsgs) {
      const blks = extractCodeBlocks(m.content || '');
      if (blks.length > 0) {
        return {
          files: normalizeBlocksToFiles(blks),
          blocks: blks,
          readmeContent: m.content || '',
        };
      }
    }
    return { files: [], blocks: [], readmeContent: '' };
  };

  const openProjectConnectorPicker = (
    blocks: Array<{ lang: string; filename?: string; code: string }>,
    preferredPreset?: string
  ) => {
    const files = normalizeBlocksToFiles(blocks);
    if (files.length === 0) {
      onShowToast('当前对话暂无已生成的项目代码');
      return;
    }
    const preferred =
      (preferredPreset
        ? connectors.find((c) => c.presetKey === preferredPreset && c.status === 'connected') ||
          connectors.find((c) => c.presetKey === preferredPreset)
        : undefined) ||
      connectors.find((c) => c.status === 'connected') ||
      connectors[0];
    setSelectedConnectorId(preferred?.id || '');
    setSaveTargetDir(preferred?.presetKey === 'resend' ? 'bcai-code' : preferred?.extraConfig || 'bcai-code');
    setRecipientEmailInput(preferred?.presetKey === 'resend' ? preferred.extraConfig || preferred.usernameOrId || '' : '');
    setIncludeZipWithSave(true);
    setConnectorModalProject({
      title: preferredPreset === 'resend' ? `通过邮件发送完整项目 (${files.length} 个文件)` : `将全部项目代码存入连接器 (${files.length} 个文件)`,
      files,
      preferredPreset,
    });
  };

  const handleConfirmConnectorSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!connectorModalProject || !selectedConnectorId || !onSaveProjectToConnector) return;
    const chosen = connectors.find((c) => c.id === selectedConnectorId);
    setSavingToConnector(true);
    try {
      const res = await onSaveProjectToConnector(
        selectedConnectorId,
        saveTargetDir.trim() || 'bcai-code',
        connectorModalProject.files,
        {
          includeZip: includeZipWithSave || chosen?.presetKey === 'resend',
          zipFilename: `bcai-project-${conversation.id.slice(0, 6)}.zip`,
          recipientEmail: chosen?.presetKey === 'resend' ? recipientEmailInput.trim() : undefined,
        }
      );
      onShowToast(res.message);
      setConnectorModalProject(null);
    } catch (err: any) {
      onShowToast(err?.message || '存入连接器失败');
    } finally {
      setSavingToConnector(false);
    }
  };

  const handleDownloadDeployBundle = async (customBlocks?: Array<{ lang: string; filename?: string; code: string }>) => {
    const snap = customBlocks
      ? { files: normalizeBlocksToFiles(customBlocks), readmeContent: '' }
      : getLatestProjectSnapshot();
    const projectBaseName =
      conversation.repoFullName?.split('/')[1] ||
      conversation.title.replace(/\s+/g, '-') ||
      'bcai-app';
    const deployTemplates = buildDeployConfigTemplates(projectBaseName);
    const { blob, totalFiles } = await createProjectZipBase64(
      snap.files,
      deployTemplates,
      snap.readmeContent || undefined
    );
    const zipName = `bcai-deploy-bundle-${conversation.id.slice(0, 6)}.zip`;
    triggerBlobDownload(blob, zipName);
    onShowToast(`已生成并下载部署压缩包 ${zipName}（含 ${totalFiles} 个文件）`);
    return { zipName, totalFiles, configPaths: deployTemplates.map((t) => t.path), projectCount: snap.files.length };
  };

  const tryHandleSaveCommand = async (rawText: string): Promise<boolean> => {
    const trimmed = rawText.trim();
    const snap = getLatestProjectSnapshot();

    // 1. Chat command: generate deploy config files / deploy .zip archive
    if (
      /^\/deploy\b|^\/生成部署/i.test(trimmed) ||
      /(?:生成|打包|导出|下载).{0,8}(?:部署文件|部署配置|部署压缩包|部署包|docker部署文件)/i.test(trimmed)
    ) {
      const res = await handleDownloadDeployBundle();
      const summaryLines = res.configPaths.map((p) => `- \`${p}\``).join('\n');
      onAppendLocalExchange?.(
        rawText,
        `✅ 已为当前会话生成完整部署包 **\`${res.zipName}\`** 并触发浏览器下载（共打包 ${res.totalFiles} 个文件，含项目代码 ${res.projectCount} 个 + 8 份多云部署配置）：\n\n` +
          `${summaryLines}\n\n` +
          `> 提示：Docker 与 Fly.io 默认监听端口 \`3000\`，容器内存建议至少 **512MB**（容器内执行编译建议 **1GB**）。`
      );
      return true;
    }

    // 2. Chat command: push full project to Git Repo
    if (
      /^\/push\b|^\/推送仓库/i.test(trimmed) ||
      /(?:把|将)?(?:整个|当前|上面|刚才|这个)?项目(?:代码)?(?:保存|推送|提交)(?:到|至)(?:代码)?仓库/i.test(trimmed)
    ) {
      if (!isAdmin) {
        onAppendLocalExchange?.(rawText, '⚠️ 推送项目到代码仓库仅限管理员使用，请先在右上角登录后重试。');
        return true;
      }
      if (snap.files.length === 0) {
        onAppendLocalExchange?.(rawText, '当前对话尚未生成可推送的代码项目，请先生成项目代码后再发送「保存项目到仓库」。');
        return true;
      }
      if (!onBatchPushBlocksToRepo) return false;
      onBatchPushBlocksToRepo(snap.blocks);
      onAppendLocalExchange?.(
        rawText,
        `🚀 已提取当前项目共 **${snap.files.length}** 个文件并触发推送至仓库（${conversation.repoFullName || '当前绑定的 Git 仓库'}）：\n\n` +
          snap.files.map((f) => `- \`${f.path}\``).join('\n')
      );
      return true;
    }

    // 3. Chat command: send project via Email (Resend connector)
    if (
      /^\/email\b|^\/发送邮件/i.test(trimmed) ||
      /(?:把|将)?(?:整个|当前|上面|刚才|这个)?项目(?:代码)?发送(?:到)?邮件|发邮件给/i.test(trimmed)
    ) {
      if (!isAdmin) {
        onAppendLocalExchange?.(rawText, '⚠️ 发送项目邮件功能仅限管理员使用，请先登录管理员账号。');
        return true;
      }
      if (snap.files.length === 0) {
        onAppendLocalExchange?.(rawText, '当前对话暂无可发送的项目代码，请先生成代码后再发送邮件指令。');
        return true;
      }
      const resendConn =
        connectors.find((c) => c.presetKey === 'resend' && c.status === 'connected') ||
        connectors.find((c) => c.presetKey === 'resend');
      if (!resendConn || !onSaveProjectToConnector) {
        onAppendLocalExchange?.(
          rawText,
          '当前尚未接入 **Resend 邮件连接器**。请先前往左侧「连接器中心」添加 Resend 连接器（填写发件邮箱、API Key 与默认收件人），之后即可在对话中直接输入 `把项目发送邮件` 或 `/email 收件@example.com`。'
        );
        return true;
      }
      const emailMatch = trimmed.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
      try {
        const res = await onSaveProjectToConnector(resendConn.id, 'bcai-code', snap.files, {
          includeZip: true,
          zipFilename: `bcai-project-${conversation.id.slice(0, 6)}.zip`,
          recipientEmail: emailMatch?.[0] || resendConn.extraConfig || resendConn.usernameOrId,
        });
        onAppendLocalExchange?.(
          rawText,
          `📧 已将完整项目（共 ${snap.files.length} 个文件，并打包为 \`.zip\` 附件）通过 **${resendConn.name}** 发送邮件：\n\n- 发送结果：${res.message}`
        );
      } catch (err: any) {
        onAppendLocalExchange?.(rawText, `❌ 发送项目邮件失败：${err?.message || '请检查 Resend 连接器设置'}`);
      }
      return true;
    }

    // 4. Chat command: save full project to Cloud Disk / Connector
    const saveMatch = trimmed.match(
      /^(?:\/save|\/存入连接器|(?:请)?(?:帮我)?(?:把|将)?(?:整个|当前|上面|刚才|最新|最后|这段)?的?(?:项目|代码)(?:存入|保存到)(?:连接器|网盘|Alist|WebDAV|OneDrive|Google Drive))(?:[\s:：]+(.*))?$/i
    );
    if (!saveMatch) return false;

    if (snap.files.length === 0) {
      if (/^\/(?:save|存入连接器)\b/i.test(trimmed)) {
        onAppendLocalExchange?.(
          rawText,
          '当前对话中还没有可保存的项目代码，请先让 AI 生成代码后再发送 `/save` 或使用输入框左下方「一键推送」。'
        );
        return true;
      }
      return false;
    }

    if (!isAdmin) {
      onAppendLocalExchange?.(rawText, '⚠️ 保存项目到网盘/连接器功能仅限管理员使用，请先在右上角登录后重试。');
      return true;
    }

    const diskConns = connectors.filter((c) => c.presetKey !== 'resend');
    if (diskConns.length === 0 || !onSaveProjectToConnector) {
      onAppendLocalExchange?.(
        rawText,
        '当前尚未接入任何网盘或文件连接器。请先进入左侧「连接器中心」添加 Alist / WebDAV / OneDrive / Google Drive / Webhook 连接器并测试连通，之后即可通过「保存项目到网盘」或 `/save` 一键将全部项目文件与压缩包存入网盘。'
      );
      return true;
    }

    const arg = (saveMatch[1] || '').trim();
    const matchedConn =
      diskConns.find((c) => arg && c.name.toLowerCase().includes(arg.toLowerCase())) ||
      diskConns.find((c) => c.status === 'connected') ||
      diskConns[0];

    try {
      const res = await onSaveProjectToConnector(
        matchedConn.id,
        matchedConn.extraConfig || 'bcai-code',
        snap.files,
        {
          includeZip: true,
          zipFilename: `bcai-project-${conversation.id.slice(0, 6)}.zip`,
        }
      );
      onAppendLocalExchange?.(
        rawText,
        `✅ 已通过对话指令将当前全部项目代码（共 **${snap.files.length}** 个文件 + \`.zip\` 压缩包）保存至连接器 **${matchedConn.name}**：\n\n` +
          `- 保存结果：${res.message}\n` +
          snap.files.map((f) => `- \`${f.path}\``).join('\n')
      );
    } catch (err: any) {
      onAppendLocalExchange?.(rawText, `❌ 保存项目到连接器失败：${err?.message || '请检查连接器凭证或网络连通状态'}`);
    }
    return true;
  };

  const handleSubmit = async () => {
    if (!requireAdminOp()) return;
    if (isStreaming) {
      onStopStream();
      return;
    }
    const text = input.trim();
    if ((!text && attachments.length === 0) || conversation.status === 'paused') return;

    stickToBottomRef.current = true;
    setShowScrollBottom(false);

    if (text && attachments.length === 0) {
      const handled = await tryHandleSaveCommand(text);
      if (handled) {
        setInput('');
        if (textareaRef.current) textareaRef.current.style.height = 'auto';
        return;
      }
    }

    const sendingAttachments = [...attachments];
    setInput('');
    setAttachments([]);
    if (textareaRef.current) textareaRef.current.style.height = 'auto';
    onSend(text || (sendingAttachments.some((a) => a.kind === 'image') ? '请分析附带的图片。' : '请分析附带的文件内容。'), sendingAttachments);
  };

  const handleConnectConvRepoSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onConnectConvRepo || !repoInput.trim()) return;
    setConnectingRepo(true);
    try {
      await onConnectConvRepo(repoInput.trim(), repoBranchInput.trim() || undefined);
      setRepoPickerOpen(false);
      setInspectExpanded(true);
    } finally {
      setConnectingRepo(false);
    }
  };

  const handleSelectFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const nextList: ChatAttachment[] = [];

    for (const file of Array.from(files)) {
      const isImage = file.type.startsWith('image/');
      if (isImage) {
        if (file.size > 8 * 1024 * 1024) {
          onShowToast(`图片 ${file.name} 超过 8MB 限制`);
          continue;
        }
        const dataUrl = await new Promise<string>((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.readAsDataURL(file);
        });
        nextList.push({
          id: uid(),
          name: file.name,
          mimeType: file.type || 'image/png',
          size: file.size,
          kind: 'image',
          dataUrl,
        });
      } else {
        if (file.size > 2 * 1024 * 1024) {
          onShowToast(`文件 ${file.name} 超过 2MB 文本解析限制`);
          continue;
        }
        const textContent = await file.text();
        nextList.push({
          id: uid(),
          name: file.name,
          mimeType: file.type || 'text/plain',
          size: file.size,
          kind: 'file',
          textContent: textContent.slice(0, 60000),
        });
      }
    }

    if (nextList.length > 0) {
      setAttachments((prev) => [...prev, ...nextList]);
      setTrayTab('attachments');
      setTrayOpen(true);
      onShowToast(`已添加 ${nextList.length} 个文件/图片到对话`);
    }
  };

  const handleDownloadMessageZip = async (msg: ChatMessage) => {
    const zip = new JSZip();
    zip.file('README-reply.md', msg.content || '');
    const blocks = extractCodeBlocks(msg.content || '');
    const usedNames = new Set<string>();
    blocks.forEach((b, idx) => {
      let targetPath = suggestCodeFilename(b.lang, idx, b.filename);
      if (usedNames.has(targetPath)) {
        targetPath = `module-${idx + 1}-${targetPath.split('/').pop()}`;
      }
      usedNames.add(targetPath);
      zip.file(targetPath, b.code);
    });
    if (msg.attachments && msg.attachments.length > 0) {
      for (const att of msg.attachments) {
        if (att.kind === 'image' && att.dataUrl) {
          const base64 = att.dataUrl.split(',')[1];
          if (base64) zip.file(`attachments/${att.name}`, base64, { base64: true });
        } else if (att.textContent) {
          zip.file(`attachments/${att.name}`, att.textContent);
        }
      }
    }
    const blob = await zip.generateAsync({ type: 'blob' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `bcai-project-${msg.id.slice(0, 6)}.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    onShowToast(`已按目录结构打包下载 ${blocks.length} 个代码文件 (.zip)`);
  };

  const handleDownloadConversationZip = async () => {
    const zip = new JSZip();
    const mdLines: string[] = [`# ${conversation.title}`, `导出时间: ${new Date().toLocaleString('zh-CN')}`, ''];
    const fileMap = new Map<string, string>();
    let unnamedCounter = 0;

    for (const m of conversation.messages) {
      mdLines.push(`## ${m.role === 'user' ? '用户' : m.modelId || '助手'} (${formatDateTime(m.createdAt)})`);
      mdLines.push(m.content || '');
      mdLines.push('');

      if (m.role === 'assistant') {
        const blocks = extractCodeBlocks(m.content || '');
        for (const b of blocks) {
          if (b.filename) {
            fileMap.set(b.filename, b.code);
          } else {
            const name = suggestCodeFilename(b.lang, unnamedCounter++);
            fileMap.set(`code/${name}`, b.code);
          }
        }
      }
      if (m.attachments) {
        for (const att of m.attachments) {
          if (att.kind === 'image' && att.dataUrl) {
            const base64 = att.dataUrl.split(',')[1];
            if (base64) zip.file(`attachments/${att.name}`, base64, { base64: true });
          } else if (att.textContent) {
            zip.file(`attachments/${att.name}`, att.textContent);
          }
        }
      }
    }
    for (const [fPath, content] of fileMap.entries()) {
      zip.file(fPath, content);
    }
    zip.file('conversation.md', mdLines.join('\n'));
    const blob = await zip.generateAsync({ type: 'blob' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `bcai-session-${conversation.id.slice(0, 6)}.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    onShowToast(`已打包下载项目代码 (${fileMap.size} 个文件) 与会话记录 (.zip)`);
  };

  const handleDownloadScratchpad = () => {
    if (!scratchpad.trim()) return;
    const blob = new Blob([scratchpad], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `bcai-scratchpad-${new Date().toISOString().slice(0, 10)}.txt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    touchStartYRef.current = e.touches[0]?.clientY ?? null;
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (touchStartYRef.current === null) return;
    const endY = e.changedTouches[0]?.clientY ?? touchStartYRef.current;
    const deltaY = touchStartYRef.current - endY;
    if (deltaY > 28) {
      setTrayOpen(true);
    } else if (deltaY < -28) {
      setTrayOpen(false);
    }
    touchStartYRef.current = null;
  };

  const lastMessage = conversation.messages[conversation.messages.length - 1];
  const lastIsAssistant = lastMessage?.role === 'assistant';

  const lastCompleteness = useMemo(() => {
    if (!lastIsAssistant) return null;
    return analyzeProjectCompleteness(lastMessage?.content || '', conversation.mode, {
      truncated: lastMessage?.truncated,
      interrupted: lastMessage?.interrupted,
      finishReason: lastMessage?.finishReason,
    });
  }, [lastIsAssistant, lastMessage?.content, lastMessage?.truncated, lastMessage?.interrupted, lastMessage?.finishReason, conversation.mode]);

  const canContinuePartial =
    !isStreaming &&
    conversation.status === 'active' &&
    lastIsAssistant &&
    Boolean(lastMessage?.paused || lastCompleteness?.incomplete);

  // Live metrics for ProjectStatusLights
  const projectMetrics = useMemo(() => {
    const assistantMessages = conversation.messages.filter((m) => m.role === 'assistant');
    const latestAsst = assistantMessages[assistantMessages.length - 1];
    const latestBlocks = latestAsst ? extractCodeBlocks(latestAsst.content || '') : [];
    const sessionBlocks = assistantMessages.flatMap((m) => extractCodeBlocks(m.content || ''));
    const activeBlocks = latestBlocks.length > 0 ? latestBlocks : sessionBlocks;

    const totalCodeLines = activeBlocks.reduce(
      (sum, b) => sum + (b.code ? b.code.split('\n').length : 0),
      0
    );
    const codeFileNames = Array.from(
      new Set(activeBlocks.map((b, i) => suggestCodeFilename(b.lang, i, b.filename)))
    );
    const generatedChars = latestAsst?.content?.length || 0;
    const hasUnclosed = latestAsst ? hasUnclosedCodeFence(latestAsst.content || '') : false;

    return {
      codeBlockCount: activeBlocks.length,
      sessionBlockCount: sessionBlocks.length,
      totalCodeLines,
      codeFileNames,
      generatedChars,
      hasUnclosed,
    };
  }, [conversation.messages]);

  const isPlanTurn = (msg: ChatMessage, idx: number, blocksLen: number): boolean => {
    if (!codingFeatures.preWritePlanAsk) return false;
    if (conversation.mode !== 'code' && conversation.mode !== 'repo') return false;
    if (msg.role !== 'assistant' || idx !== conversation.messages.length - 1) return false;
    if (isStreaming || msg.paused || msg.interrupted) return false;
    if (msg.content.includes('[WAITING_PLAN_CONFIRM]')) return true;
    return blocksLen === 0 && /(?:实施计划|实现方案|确认|请问|是否需要|技术选型|模块规划|待确认)/.test(msg.content);
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0 overflow-hidden relative">
      {/* Collapsible Top Conversation Info Area (Controlled by Header "对话信息" Button) */}
      {topInfoExpanded && (
        <div className="shrink-0">
          <ProjectStatusLights
            mode={conversation.mode}
            phase={writePhase}
            isStreaming={isStreaming}
            modelId={conversation.modelId}
            activeStreamModel={activeStreamModel}
            providerStatus={providerStatus}
            streamStartedAt={streamStartedAt}
            codeBlockCount={projectMetrics.codeBlockCount}
            codeFileNames={projectMetrics.codeFileNames}
            totalCodeLines={projectMetrics.totalCodeLines}
            generatedChars={projectMetrics.generatedChars}
            hasUnclosedCode={projectMetrics.hasUnclosed}
            autoContinue={autoContinue}
            autoContinueRound={autoContinueRound}
            completenessDetail={completenessDetail || lastCompleteness?.detail}
            onToggleAutoContinue={onToggleAutoContinue}
            onExportProjectZip={handleDownloadConversationZip}
            canExportZip={projectMetrics.sessionBlockCount > 0}
          />

          {(conversation.mode === 'code' || conversation.mode === 'repo' || Boolean(conversation.repoFullName)) && (
            <div className="border-b wb-border wb-bg px-3 sm:px-4 py-1.5 text-xs">
              <div className="max-w-3xl mx-auto flex flex-wrap items-center justify-between gap-2">
                {conversation.repoFullName ? (
                  <>
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                      <GitBranch className="w-3.5 h-3.5 wb-accent-text shrink-0" />
                      <span className="font-mono font-medium wb-ink truncate">
                        {conversation.repoFullName}
                      </span>
                      <span className="text-[11px] font-mono wb-muted shrink-0">
                        @{conversation.repoBranch || 'main'}
                      </span>
                      {conversation.repoInspection && (
                        <button
                          type="button"
                          onClick={() => setInspectExpanded((v) => !v)}
                          className="px-2 py-0.5 rounded border wb-border wb-panel text-[11px] wb-accent-text inline-flex items-center gap-1 shrink-0"
                        >
                          <FolderGit2 className="w-3 h-3" />
                          <span>已检查 ({conversation.repoInspection.fileCount} 文件)</span>
                          {inspectExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                        </button>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {onInspectConvRepo && isAdmin && (
                        <button
                          type="button"
                          onClick={onInspectConvRepo}
                          className="h-7 px-2 rounded border wb-border wb-panel text-[11px] wb-ink hover:opacity-80 inline-flex items-center gap-1"
                          title="重新扫描仓库结构"
                        >
                          <RefreshCw className="w-3 h-3" />
                          <span>检查项目</span>
                        </button>
                      )}
                      {onDisconnectConvRepo && (
                        <button
                          type="button"
                          onClick={() => {
                            if (!requireAdminOp()) return;
                            onDisconnectConvRepo();
                          }}
                          className="h-7 px-2 rounded border wb-border wb-panel text-[11px] text-red-600 dark:text-red-400 hover:opacity-80 inline-flex items-center gap-1"
                          title="断开当前对话关联的仓库"
                        >
                          <Unlink className="w-3 h-3" />
                          <span>断开仓库</span>
                        </button>
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    <div className="flex items-center gap-2 min-w-0 wb-muted">
                      <span className="w-2 h-2 rounded-full bg-slate-400 shrink-0" />
                      <GitBranch className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">当前对话尚未绑定代码仓库（可单对话独立连接，连接时支持自动巡检项目结构）</span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {isAdmin && onConnectConvRepo ? (
                        <button
                          type="button"
                          onClick={() => setRepoPickerOpen((v) => !v)}
                          className="h-7 px-2.5 rounded border wb-border wb-panel text-[11px] font-medium wb-accent-text inline-flex items-center gap-1"
                        >
                          <Link2 className="w-3 h-3" />
                          <span>{repoPickerOpen ? '收起连接' : '连接仓库'}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={isAdmin ? onOpenRepoTab : onOpenAuthModal}
                          className="h-7 px-2.5 rounded border wb-border wb-panel text-[11px] wb-accent-text"
                        >
                          {isAdmin ? '去仓库授权' : '管理员登录后连接'}
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>

              {repoPickerOpen && isAdmin && onConnectConvRepo && (
                <form
                  onSubmit={handleConnectConvRepoSubmit}
                  className="max-w-3xl mx-auto mt-2 pt-2 border-t wb-border flex flex-wrap items-center gap-2"
                >
                  {gitRepos.length > 0 && (
                    <select
                      value={repoInput}
                      onChange={(e) => {
                        const val = e.target.value;
                        setRepoInput(val);
                        const found = gitRepos.find((r) => r.full_name === val);
                        if (found) setRepoBranchInput(found.default_branch);
                      }}
                      className="h-8 px-2 rounded border wb-border wb-panel text-xs font-mono wb-ink max-w-[200px]"
                    >
                      <option value="">从已授权仓库选择...</option>
                      {gitRepos.map((r) => (
                        <option key={String(r.id)} value={r.full_name}>
                          {r.full_name}
                        </option>
                      ))}
                    </select>
                  )}
                  <input
                    type="text"
                    required
                    value={repoInput}
                    onChange={(e) => setRepoInput(e.target.value)}
                    placeholder="输入仓库 owner/repo"
                    className="flex-1 min-w-[160px] h-8 px-2.5 rounded border wb-border wb-panel text-xs font-mono wb-ink"
                  />
                  <input
                    type="text"
                    value={repoBranchInput}
                    onChange={(e) => setRepoBranchInput(e.target.value)}
                    placeholder="分支 (默认 main/默认)"
                    className="w-28 h-8 px-2.5 rounded border wb-border wb-panel text-xs font-mono wb-ink"
                  />
                  <button
                    type="submit"
                    disabled={connectingRepo || !repoInput.trim()}
                    className="h-8 px-3 rounded wb-accent text-xs font-medium disabled:opacity-40"
                  >
                    {connectingRepo ? '连接检查中...' : '确认连接并巡检'}
                  </button>
                </form>
              )}

              {inspectExpanded && conversation.repoInspection && (
                <div className="max-w-3xl mx-auto mt-2 rounded-lg border wb-border wb-panel p-2.5 space-y-1.5 text-[11px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold wb-ink">
                      仓库结构巡检报告（{conversation.repoInspection.repoFullName} · @{conversation.repoInspection.branch}）
                    </span>
                    <span className="wb-muted">巡检时间：{formatTimeShort(conversation.repoInspection.inspectedAt)}</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <span className="px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-700 dark:text-blue-300 font-medium">
                      共 {conversation.repoInspection.fileCount} 个文件
                    </span>
                    {conversation.repoInspection.frameworks.map((fw) => (
                      <span key={fw} className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 font-mono">
                        {fw}
                      </span>
                    ))}
                  </div>
                  {conversation.repoInspection.topDirs.length > 0 && (
                    <div className="wb-muted font-mono truncate">
                      目录：{conversation.repoInspection.topDirs.join(' · ')}
                    </div>
                  )}
                  {conversation.repoInspection.manifestSummary && (
                    <div className="wb-muted font-mono line-clamp-2">
                      摘要：{conversation.repoInspection.manifestSummary}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Quick Session Actions inside Collapsible Top Info Area */}
          <div className="border-b wb-border wb-panel/60 px-3 sm:px-4 py-1.5 text-[11px]">
            <div className="max-w-3xl mx-auto flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 wb-muted min-w-0">
                <span className="font-medium wb-ink truncate max-w-[180px]" title={conversation.title}>
                  {conversation.title}
                </span>
                <span>· {conversation.messages.length} 条消息</span>
                {activeModel?.name && <span className="hidden sm:inline truncate">· {activeModel.name}</span>}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    if (!requireAdminOp()) return;
                    onCopyConversation();
                  }}
                  disabled={conversation.messages.length === 0}
                  className="h-7 px-2.5 rounded border wb-border wb-panel wb-ink hover:opacity-80 inline-flex items-center gap-1 disabled:opacity-40"
                  title="一键复制当前完整对话记录"
                >
                  <Copy className="w-3 h-3 wb-accent-text" />
                  <span>复制对话</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!requireAdminOp()) return;
                    onTogglePauseSession();
                  }}
                  className={`h-7 px-2.5 rounded border inline-flex items-center gap-1 ${
                    conversation.status === 'paused' || isStreaming
                      ? 'border-amber-400 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300'
                      : 'wb-border wb-panel wb-ink hover:opacity-80'
                  }`}
                >
                  {isStreaming ? (
                    <>
                      <Square className="w-3 h-3 fill-current" />
                      <span>停止输出</span>
                    </>
                  ) : conversation.status === 'paused' ? (
                    <>
                      <Play className="w-3 h-3" />
                      <span>恢复会话</span>
                    </>
                  ) : (
                    <>
                      <Pause className="w-3 h-3" />
                      <span>暂停会话</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Messages Viewport */}
      <div
        ref={scrollRef}
        onScroll={handleViewportScroll}
        className="flex-1 overflow-y-auto px-3 sm:px-4 py-3 sm:py-5 min-w-0"
      >
        <div ref={contentListRef} className="max-w-3xl mx-auto space-y-5 min-w-0">
          {readOnlyGuest && (
            <div className="rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/70 dark:bg-blue-950/30 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 text-blue-900 dark:text-blue-200 min-w-0">
                <Lock className="w-4 h-4 shrink-0" />
                <span>当前为游客浏览模式：可查看全部工作台界面与操作面板，仅管理员登录后可执行对话、编程与推送操作。</span>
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

          {conversation.attachedFilePath && (
            <div className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg border wb-border wb-panel text-xs">
              <span className="inline-flex items-center gap-1.5 wb-muted font-mono truncate">
                <FileCode2 className="w-3.5 h-3.5 wb-accent-text shrink-0" />
                <span className="truncate">已附带仓库文件：{conversation.attachedFilePath}</span>
              </span>
              <button
                type="button"
                onClick={onClearAttachedFile}
                className="wb-muted hover:text-red-600 shrink-0 p-0.5"
                title="移除当前附带的仓库文件"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {conversation.messages.length === 0 ? (
            <div className="py-6 sm:py-10 text-center space-y-5 px-1">
              <div className="space-y-1.5">
                <h1 className="text-xl sm:text-2xl font-semibold wb-ink">
                  {conversation.mode === 'code'
                    ? '编写、重构与调试完整项目代码'
                    : conversation.mode === 'repo'
                    ? '基于 Git 仓库分支协同编程'
                    : '多模态文件/图片与自由流式对话'}
                </h1>
                <p className="text-xs sm:text-sm wb-muted max-w-lg mx-auto leading-relaxed">
                  内置写前计划确认、写完自动收拢代码、项目修改报告、实时状态灯与自动续写引擎；支持 HTML 在线沙盒预览与一键保存仓库。
                </p>
              </div>
              <div className="flex flex-col gap-2 max-w-xl mx-auto">
                {MODE_SUGGESTIONS[conversation.mode].map((s, idx) => (
                  <button
                    key={idx}
                    type="button"
                    disabled={conversation.status === 'paused'}
                    onClick={() => {
                      if (!requireAdminOp()) return;
                      onSend(s);
                    }}
                    className="text-left px-3.5 sm:px-4 py-3 rounded-xl border wb-border wb-panel hover:border-blue-500 text-xs sm:text-sm wb-ink transition-colors disabled:opacity-50"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            conversation.messages.map((m, idx) => {
              const blocks = m.role === 'assistant' ? extractCodeBlocks(m.content || '') : [];
              const isStreamingThis = isStreaming && m.id === lastMessage?.id;
              const showPlanActions = isPlanTurn(m, idx, blocks.length);
              const totalBlockLines = blocks.reduce((acc, b) => acc + (b.code ? b.code.split('\n').length : 0), 0);

              return (
                <div
                  key={m.id}
                  className={`flex flex-col min-w-0 ${m.role === 'user' ? 'items-end' : 'items-start'}`}
                >
                  <div className="flex flex-wrap items-center gap-2 text-[11px] wb-muted mb-1 px-1 tabular-nums">
                    <span>{m.role === 'user' ? '我' : m.modelId || conversation.modelId}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatTimeShort(m.createdAt)}</span>
                    {m.paused && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-amber-600 dark:text-amber-400 font-medium">已暂停</span>
                      </>
                    )}
                    {m.truncated && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-amber-600 dark:text-amber-400 font-medium">达到输出上限，可续写</span>
                      </>
                    )}
                    {m.interrupted && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-red-600 dark:text-red-400 font-medium">流式意外中断，可续写</span>
                      </>
                    )}
                    {typeof m.autoContinuedRounds === 'number' && m.autoContinuedRounds > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-cyan-700 dark:text-cyan-400 font-medium">
                          已自动续写 {m.autoContinuedRounds} 轮
                        </span>
                      </>
                    )}
                    {m.completedCleanly && !isStreamingThis && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                          ✅ 项目完整已停止
                        </span>
                      </>
                    )}
                  </div>

                  {m.role === 'user' ? (
                    <div className="max-w-[92%] sm:max-w-[85%] rounded-2xl rounded-tr-sm wb-accent px-3.5 sm:px-4 py-2.5 text-sm sm:text-[15px] leading-relaxed whitespace-pre-wrap break-words space-y-2">
                      {m.attachments && m.attachments.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                          {m.attachments.map((att) =>
                            att.kind === 'image' && att.dataUrl ? (
                              <div key={att.id} className="rounded-lg overflow-hidden border border-white/20 bg-black/20">
                                <img
                                  src={att.dataUrl}
                                  alt={att.name}
                                  className="max-h-44 max-w-[220px] object-contain block"
                                />
                                <div className="px-2 py-1 flex items-center justify-between gap-2 text-[11px] bg-black/30">
                                  <span className="truncate max-w-[140px]">{att.name}</span>
                                  <a
                                    href={att.dataUrl}
                                    download={att.name}
                                    className="underline hover:opacity-80 shrink-0"
                                  >
                                    下载图片
                                  </a>
                                </div>
                              </div>
                            ) : (
                              <span
                                key={att.id}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white/15 text-xs font-mono"
                              >
                                <FileText className="w-3.5 h-3.5 shrink-0" />
                                <span className="truncate max-w-[180px]">{att.name}</span>
                              </span>
                            )
                          )}
                        </div>
                      )}
                      <div>{m.content}</div>
                    </div>
                  ) : (
                    <div className="w-full min-w-0 rounded-xl border wb-border wb-panel px-3.5 sm:px-4 py-3 sm:py-3.5 space-y-2.5">
                      <MarkdownRenderer
                        content={m.content}
                        isStreamingMessage={isStreamingThis}
                        autoCollapseCode={codingFeatures.autoCollapseCode}
                        siblingBlocks={blocks}
                      />

                      {/* Pre-write Plan Confirmation Quick Action Bar */}
                      {showPlanActions && onConfirmPlanAndWrite && (
                        <div className="rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/70 dark:bg-blue-950/30 p-3 space-y-2">
                          <div className="flex items-center gap-1.5 text-xs font-semibold text-blue-900 dark:text-blue-200">
                            <Sparkles className="w-3.5 h-3.5" />
                            <span>方案计划已拟定，请确认后开始编写完整项目代码（或在下方输入补充要求）</span>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => onConfirmPlanAndWrite(m.content, false)}
                              className="h-8 px-3 rounded-lg wb-accent text-xs font-medium inline-flex items-center gap-1"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>确认计划并生成完整代码</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => textareaRef.current?.focus()}
                              className="h-8 px-3 rounded-lg border wb-border wb-panel text-xs wb-ink"
                            >
                              补充需求 / 回答问题
                            </button>
                            <button
                              type="button"
                              onClick={() => onConfirmPlanAndWrite(m.content, true)}
                              className="h-8 px-3 rounded-lg border wb-border wb-panel text-xs wb-muted hover:wb-ink"
                            >
                              跳过计划直出代码
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Change & Output Report Card after code generation */}
                      {codingFeatures.changeReport && !isStreamingThis && blocks.length > 0 && (
                        <div className="rounded-xl border wb-border wb-bg p-3 space-y-2 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="inline-flex items-center gap-1.5 font-semibold wb-ink">
                              <ClipboardCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                              <span>代码产出与修改报告</span>
                            </div>
                            <span className="text-[11px] wb-muted tabular-nums">
                              共写入 {blocks.length} 个文件 · 合计 {totalBlockLines} 行 ·{' '}
                              {blocks.some((b) => !b.closed) ? '含未闭合模块（可点续写）' : '全部代码完整闭合'}
                            </span>
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {blocks.map((b, bIdx) => {
                              const fName = suggestCodeFilename(b.lang, bIdx, b.filename);
                              const lines = b.code ? b.code.split('\n').length : 0;
                              return (
                                <span
                                  key={bIdx}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded border wb-border wb-panel text-[11px] font-mono wb-ink"
                                >
                                  <span className={`w-1.5 h-1.5 rounded-full ${b.closed ? 'bg-emerald-500' : 'bg-amber-500'}`} />
                                  <span>{fName}</span>
                                  <span className="wb-muted">({lines}行)</span>
                                </span>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* Project-Level 1-Click Actions for the Entire Generated Project */}
                      {!isStreamingThis && blocks.length > 0 && (
                        <div className="rounded-xl border wb-border wb-bg px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="font-medium wb-ink inline-flex items-center gap-1.5">
                            <FileArchive className="w-3.5 h-3.5 wb-accent-text" />
                            <span>项目整包操作 ({blocks.length} 文件)：</span>
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                if (!requireAdminOp()) return;
                                void handleDownloadMessageZip(m);
                              }}
                              className="h-7 px-2.5 rounded-lg border wb-border wb-panel text-[11px] font-medium wb-ink hover:opacity-80 inline-flex items-center gap-1"
                            >
                              <Download className="w-3 h-3 wb-accent-text" />
                              <span>下载全部代码 (.zip)</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                if (!requireAdminOp()) return;
                                void handleDownloadDeployBundle(blocks);
                              }}
                              className="h-7 px-2.5 rounded-lg border wb-border wb-panel text-[11px] font-medium wb-ink hover:opacity-80 inline-flex items-center gap-1"
                            >
                              <Rocket className="w-3 h-3 text-blue-600 dark:text-blue-400" />
                              <span>生成部署包 (.zip)</span>
                            </button>
                            {isAdmin && onSaveProjectToConnector && (
                              <button
                                type="button"
                                onClick={() => openProjectConnectorPicker(blocks)}
                                className="h-7 px-2.5 rounded-lg border wb-border wb-panel text-[11px] font-medium wb-ink hover:opacity-80 inline-flex items-center gap-1"
                              >
                                <Plug className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                                <span>全项目存连接器</span>
                              </button>
                            )}
                            {isAdmin && effectiveRepoConnected && onBatchPushBlocksToRepo && (
                              <button
                                type="button"
                                onClick={() => onBatchPushBlocksToRepo(blocks)}
                                className="h-7 px-2.5 rounded-lg wb-accent text-[11px] font-medium inline-flex items-center gap-1"
                              >
                                <GitBranch className="w-3 h-3" />
                                <span>全项目推仓库</span>
                              </button>
                            )}
                          </div>
                        </div>
                      )}

                      {m.content && (
                        <div className="pt-2 border-t wb-border flex flex-wrap items-center justify-between gap-2 text-[11px] wb-muted">
                          <span>
                            {blocks.length > 0
                              ? `包含 ${blocks.length} 个代码文件/模块`
                              : `文本回复 · ${m.content.length} 字`}
                          </span>
                          <div className="flex items-center gap-3">
                            <button
                              type="button"
                              onClick={() => {
                                navigator.clipboard?.writeText(m.content || '').then(() => {
                                  setCopiedMsgId(m.id);
                                  onShowToast('已复制本条回复全文');
                                  setTimeout(() => setCopiedMsgId(''), 1500);
                                });
                              }}
                              className="inline-flex items-center gap-1 wb-muted hover:wb-ink"
                            >
                              {copiedMsgId === m.id ? (
                                <Check className="w-3.5 h-3.5 text-emerald-600" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                              <span>{copiedMsgId === m.id ? '已复制' : '复制回复'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDownloadMessageZip(m)}
                              className="inline-flex items-center gap-1 wb-accent-text hover:underline font-medium"
                            >
                              <FileArchive className="w-3.5 h-3.5" />
                              <span>打包下载 ZIP</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Floating Scroll-to-Bottom Button when user scrolls up */}
      {showScrollBottom && (
        <button
          type="button"
          onClick={() => {
            stickToBottomRef.current = true;
            setShowScrollBottom(false);
            scrollToBottom(true);
          }}
          className="absolute right-4 sm:right-6 bottom-36 sm:bottom-40 z-20 h-9 px-3 rounded-full border wb-border wb-panel shadow-lg text-xs font-medium wb-ink inline-flex items-center gap-1 hover:border-blue-500 transition-all"
          title="回到底部查看最新内容"
        >
          <ArrowDown className="w-3.5 h-3.5 wb-accent-text" />
          <span>回到底部</span>
        </button>
      )}

      {/* Pull-Up Handle + Composer + Bottom Action Toolbar */}
      <div className="border-t wb-border wb-bg px-2.5 sm:px-4 pb-2.5 sm:pb-3.5 pt-1 min-w-0">
        <div className="max-w-3xl mx-auto min-w-0">
          {/* Touch-friendly Pull-Up / Expand Handle */}
          <div
            onTouchStart={handleTouchStart}
            onTouchEnd={handleTouchEnd}
            className="flex items-center justify-center py-1 select-none"
          >
            <button
              type="button"
              onClick={() => setTrayOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-0.5 rounded-full text-[11px] wb-muted hover:wb-ink hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
              title="向上拉动或点击展开功能抽屉（附件、草稿板、文件与对话下载）"
            >
              <span className="w-6 h-1 rounded-full bg-current opacity-30" />
              {trayOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
              <span>
                {trayOpen
                  ? '向下收起扩展区'
                  : attachments.length > 0
                  ? `向上拉动展开 (${attachments.length} 个附件待发送)`
                  : '向上拉动展开草稿板 / 下载工具'}
              </span>
            </button>
          </div>

          {/* Expandable Pull-Up Panel */}
          {trayOpen && (
            <div className="mb-2 rounded-xl border wb-border wb-panel p-3 space-y-2.5 shadow-sm">
              <div className="flex items-center justify-between gap-2 border-b wb-border pb-2">
                <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
                  <button
                    type="button"
                    onClick={() => setTrayTab('attachments')}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap ${
                      trayTab === 'attachments' ? 'wb-tint wb-accent-text' : 'wb-muted'
                    }`}
                  >
                    已上传文件/图片 ({attachments.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setTrayTab('scratchpad')}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap ${
                      trayTab === 'scratchpad' ? 'wb-tint wb-accent-text' : 'wb-muted'
                    }`}
                  >
                    临时草稿板
                  </button>
                  <button
                    type="button"
                    onClick={() => setTrayTab('downloads')}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap ${
                      trayTab === 'downloads' ? 'wb-tint wb-accent-text' : 'wb-muted'
                    }`}
                  >
                    ZIP 与对话下载
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setTrayOpen(false)}
                  className="p-1 rounded wb-muted hover:wb-ink shrink-0"
                  aria-label="收起扩展区"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              {trayTab === 'attachments' && (
                <div className="space-y-2">
                  {attachments.length === 0 ? (
                    <div className="text-xs wb-muted py-3 text-center">
                      暂无待发送文件。点击下方「上传文件」可选择图片或代码文档一起发送给大模型。
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-2 max-h-32 overflow-y-auto">
                      {attachments.map((att) => (
                        <div
                          key={att.id}
                          className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg border wb-border wb-bg text-xs max-w-full"
                        >
                          {att.kind === 'image' && att.dataUrl ? (
                            <img src={att.dataUrl} alt={att.name} className="w-7 h-7 rounded object-cover shrink-0" />
                          ) : (
                            <FileCode2 className="w-4 h-4 wb-accent-text shrink-0" />
                          )}
                          <div className="min-w-0">
                            <div className="font-medium wb-ink truncate max-w-[140px]">{att.name}</div>
                            <div className="text-[10px] wb-muted">{formatBytes(att.size)}</div>
                          </div>
                          <button
                            type="button"
                            onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                            className="p-1 wb-muted hover:text-red-600 shrink-0"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {trayTab === 'scratchpad' && (
                <div className="space-y-2">
                  <textarea
                    rows={4}
                    value={scratchpad}
                    onChange={(e) => setScratchpad(e.target.value)}
                    placeholder="随时记录提示词草稿、临时代码片段或待提问需求（自动保存在本地）…"
                    className="w-full p-2.5 rounded-lg border wb-border wb-bg text-xs wb-ink font-mono resize-y focus:outline-none"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="wb-muted">{scratchpad.length} 字符</span>
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        disabled={!scratchpad.trim()}
                        onClick={() => {
                          setInput((prev) => (prev ? `${prev}\n${scratchpad}` : scratchpad));
                          setTrayOpen(false);
                          textareaRef.current?.focus();
                        }}
                        className="h-8 px-2.5 rounded-lg wb-accent text-xs font-medium disabled:opacity-40"
                      >
                        填入输入框
                      </button>
                      <button
                        type="button"
                        disabled={!scratchpad.trim()}
                        onClick={handleDownloadScratchpad}
                        className="h-8 px-2.5 rounded-lg border wb-border wb-ink text-xs disabled:opacity-40"
                      >
                        下载草稿 .txt
                      </button>
                      <button
                        type="button"
                        disabled={!scratchpad}
                        onClick={() => setScratchpad('')}
                        className="h-8 px-2.5 rounded-lg border wb-border wb-muted hover:text-red-600 text-xs disabled:opacity-40"
                      >
                        清空
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {trayTab === 'downloads' && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={handleDownloadConversationZip}
                    disabled={conversation.messages.length === 0}
                    className="h-9 px-3 rounded-lg wb-accent text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
                  >
                    <FileArchive className="w-3.5 h-3.5" />
                    <span>打包下载完整项目代码与图片 (.zip)</span>
                  </button>
                  <button
                    type="button"
                    onClick={onOpenExportModal}
                    disabled={allConversations.length === 0}
                    className="h-9 px-3 rounded-lg border wb-border wb-ink text-xs font-medium inline-flex items-center gap-1.5 hover:opacity-80"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>多选合并导出对话 (.txt)</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {!trayOpen && attachments.length > 0 && (
            <div className="mb-1.5 flex flex-wrap items-center gap-1.5 px-1">
              {attachments.map((att) => (
                <span
                  key={att.id}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border wb-border wb-panel text-[11px] wb-ink"
                >
                  {att.kind === 'image' ? <ImageIcon className="w-3 h-3 wb-accent-text" /> : <Paperclip className="w-3 h-3 wb-accent-text" />}
                  <span className="truncate max-w-[120px]">{att.name}</span>
                  <button
                    type="button"
                    onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                    className="wb-muted hover:text-red-600"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          {canContinuePartial && (
            <div className="mb-2 flex items-center justify-between px-3 py-1.5 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-300">
              <span className="inline-flex items-center gap-1.5 min-w-0">
                <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse shrink-0" />
                <span className="truncate">
                  {lastMessage?.paused
                    ? '上一条回复已手动暂停，完整保留已生成片段，可继续续写。'
                    : lastCompleteness?.detail || '检测到输出尚未完全收尾，已完整保留前文。'}
                </span>
              </span>
              <button
                type="button"
                onClick={onResumePartial}
                className="font-semibold underline underline-offset-2 shrink-0 ml-2"
              >
                立即续写完成
              </button>
            </div>
          )}

          {/* Main Input Box */}
          <div className="flex items-end gap-2 rounded-xl border wb-border wb-panel p-2 focus-within:border-blue-600 transition-colors">
            <textarea
              ref={textareaRef}
              rows={1}
              value={input}
              readOnly={readOnlyGuest || conversation.status === 'paused'}
              onClick={() => {
                if (readOnlyGuest) requireAdminOp();
              }}
              onChange={(e) => {
                if (readOnlyGuest) return;
                setInput(e.target.value);
                adjustHeight();
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  handleSubmit();
                }
              }}
              placeholder={
                readOnlyGuest
                  ? '当前为游客浏览模式（仅查看），请先登录管理员后输入与发送…'
                  : conversation.status === 'paused'
                  ? '当前会话已暂停，请点击右上角恢复会话继续对话'
                  : isMobileLayout
                  ? '输入编程需求、/save 存代码或上传文件提问…'
                  : '输入编程需求、/save 文件名 存入连接器，或附带文件图片提问（Enter 发送）'
              }
              className="flex-1 min-w-0 bg-transparent px-2 py-2 text-sm wb-ink placeholder:opacity-50 resize-none max-h-[180px] focus:outline-none disabled:opacity-50"
            />
            <button
              type="button"
              onClick={handleSubmit}
              disabled={!readOnlyGuest && !isStreaming && ((!input.trim() && attachments.length === 0) || conversation.status === 'paused')}
              className={`h-10 px-3.5 sm:px-4 rounded-lg text-xs sm:text-sm font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                isStreaming
                  ? 'bg-amber-600 hover:bg-amber-700 text-white'
                  : 'wb-accent disabled:opacity-40'
              }`}
            >
              {isStreaming ? (
                <>
                  <Square className="w-3.5 h-3.5 fill-current" />
                  <span>停止</span>
                </>
              ) : (
                <>
                  <Send className="w-3.5 h-3.5" />
                  <span>发送</span>
                </>
              )}
            </button>
          </div>

          {/* Bottom Toolbar Below Composer */}
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="image/*,.txt,.md,.ts,.tsx,.js,.jsx,.mjs,.cjs,.py,.go,.rs,.java,.c,.cpp,.h,.php,.rb,.vue,.svelte,.json,.jsonc,.csv,.html,.css,.scss,.sql,.toml,.yml,.yaml,.xml,.svg,.sh,.env,.log"
            onChange={(e) => {
              handleSelectFiles(e.target.files);
              e.target.value = '';
            }}
            className="hidden"
          />

          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 px-0.5 relative">
            {/* Popover Menu for Left-of-Upload 1-Click Push Button (No Chat Message Needed) */}
            {pushMenuOpen && (
              <div className="absolute left-0 bottom-12 z-30 w-72 sm:w-80 rounded-xl border wb-border wb-panel shadow-xl p-2 space-y-1 text-xs">
                <div className="flex items-center justify-between px-2 py-1 border-b wb-border">
                  <span className="font-semibold wb-ink">无需对话 · 一键项目直推</span>
                  <button
                    type="button"
                    onClick={() => setPushMenuOpen(false)}
                    className="p-0.5 wb-muted hover:wb-ink"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setPushMenuOpen(false);
                    const snap = getLatestProjectSnapshot();
                    if (snap.files.length === 0) {
                      onShowToast('当前对话尚无已生成的代码项目');
                      return;
                    }
                    if (!isAdmin) {
                      onOpenAuthModal?.();
                      return;
                    }
                    onBatchPushBlocksToRepo?.(snap.blocks);
                  }}
                  className="w-full px-2.5 py-2 rounded-lg text-left wb-ink hover:bg-black/5 dark:hover:bg-white/5 flex items-center gap-2"
                >
                  <GitBranch className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                  <span>一键推送全项目到代码仓库</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setPushMenuOpen(false);
                    const snap = getLatestProjectSnapshot();
                    if (snap.files.length === 0) {
                      onShowToast('当前对话尚无已生成的代码项目');
                      return;
                    }
                    if (!isAdmin) {
                      onOpenAuthModal?.();
                      return;
                    }
                    openProjectConnectorPicker(snap.blocks);
                  }}
                  className="w-full px-2.5 py-2 rounded-lg text-left wb-ink hover:bg-black/5 dark:hover:bg-white/5 flex items-center gap-2"
                >
                  <Plug className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span>一键保存全项目到连接器（网盘）</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setPushMenuOpen(false);
                    const snap = getLatestProjectSnapshot();
                    if (snap.files.length === 0) {
                      onShowToast('当前对话尚无已生成的代码项目');
                      return;
                    }
                    if (!isAdmin) {
                      onOpenAuthModal?.();
                      return;
                    }
                    openProjectConnectorPicker(snap.blocks, 'resend');
                  }}
                  className="w-full px-2.5 py-2 rounded-lg text-left wb-ink hover:bg-black/5 dark:hover:bg-white/5 flex items-center gap-2"
                >
                  <Mail className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                  <span>一键发送全项目邮件（Resend）</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setPushMenuOpen(false);
                    void handleDownloadDeployBundle();
                  }}
                  className="w-full px-2.5 py-2 rounded-lg text-left wb-ink hover:bg-black/5 dark:hover:bg-white/5 flex items-center gap-2"
                >
                  <Rocket className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                  <span>一键生成项目部署包 (.zip)</span>
                </button>
              </div>
            )}

            <div className="flex items-center gap-1.5 sm:gap-2 overflow-x-auto no-scrollbar max-w-full py-0.5">
              {/* 1-Click Push Button Placed Immediately to the Left of Upload Button */}
              <button
                type="button"
                onClick={() => {
                  if (!requireAdminOp()) return;
                  setPushMenuOpen((v) => !v);
                }}
                className={`h-9 px-2.5 sm:px-3 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                  pushMenuOpen ? 'border-blue-600 wb-tint wb-accent-text' : 'wb-border wb-panel wb-ink hover:opacity-80'
                }`}
                title="无需发送对话，直接一键保存或推送项目到仓库、网盘或发送邮件"
              >
                <UploadCloud className="w-3.5 h-3.5 wb-accent-text" />
                <span>一键推送</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  if (!requireAdminOp()) return;
                  fileInputRef.current?.click();
                }}
                className="h-9 px-2.5 sm:px-3 rounded-lg border wb-border wb-panel text-xs font-medium wb-ink hover:opacity-80 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Upload className="w-3.5 h-3.5 wb-accent-text" />
                <span>上传文件</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  if (!requireAdminOp()) return;
                  setTrayTab('downloads');
                  setTrayOpen((prev) => (prev && trayTab === 'downloads' ? false : true));
                }}
                className={`h-9 px-2.5 sm:px-3 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                  trayOpen && trayTab === 'downloads' ? 'border-blue-600 wb-tint wb-accent-text' : 'wb-border wb-panel wb-ink'
                }`}
              >
                <Download className="w-3.5 h-3.5 wb-accent-text" />
                <span>下载项目/文件</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  if (!requireAdminOp()) return;
                  onCopyConversation();
                }}
                disabled={conversation.messages.length === 0}
                className="h-9 px-2.5 sm:px-3 rounded-lg border wb-border wb-panel text-xs font-medium wb-ink hover:opacity-80 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-40"
                title="一键复制当前完整对话"
              >
                <Copy className="w-3.5 h-3.5 wb-accent-text" />
                <span>复制对话</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setTrayTab('scratchpad');
                  setTrayOpen((prev) => (prev && trayTab === 'scratchpad' ? false : true));
                }}
                className={`h-9 px-2.5 sm:px-3 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                  trayOpen && trayTab === 'scratchpad' ? 'border-blue-600 wb-tint wb-accent-text' : 'wb-border wb-panel wb-ink'
                }`}
              >
                <StickyNote className="w-3.5 h-3.5 wb-accent-text" />
                <span>草稿板</span>
              </button>
            </div>

            {activeModel?.quotaSummary && !isMobileLayout && (
              <span className="hidden md:inline text-[11px] wb-muted truncate max-w-[240px]">
                {activeModel.quotaSummary}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Save Full Project to Connector Modal */}
      {connectorModalProject && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-3">
          <div className="w-full max-w-md rounded-xl border wb-border wb-panel shadow-xl overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b wb-border">
              <div className="flex items-center gap-2 text-sm font-semibold wb-ink">
                <Plug className="w-4 h-4 wb-accent-text" />
                <span>{connectorModalProject.title}</span>
              </div>
              <button
                type="button"
                onClick={() => setConnectorModalProject(null)}
                className="p-1.5 rounded-lg wb-muted hover:wb-ink"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {connectors.length === 0 ? (
              <div className="p-5 space-y-3 text-xs wb-muted">
                <p>当前暂无已保存的连接器。请先在「连接器中心」添加 Alist / WebDAV / OneDrive / Google Drive / Resend 或 Webhook 连接器。</p>
                {onOpenConnectorsTab && (
                  <button
                    type="button"
                    onClick={() => {
                      setConnectorModalProject(null);
                      onOpenConnectorsTab();
                    }}
                    className="h-9 px-4 rounded-lg wb-accent text-xs font-medium"
                  >
                    前往连接器中心
                  </button>
                )}
              </div>
            ) : (
              <form onSubmit={handleConfirmConnectorSave} className="p-4 space-y-3">
                <label className="flex flex-col gap-1 text-xs wb-muted">
                  <span>选择目标连接器</span>
                  <select
                    value={selectedConnectorId}
                    onChange={(e) => {
                      setSelectedConnectorId(e.target.value);
                      const c = connectors.find((x) => x.id === e.target.value);
                      if (c?.presetKey === 'resend') {
                        setRecipientEmailInput(c.extraConfig || c.usernameOrId || '');
                      } else if (c?.extraConfig) {
                        setSaveTargetDir(c.extraConfig);
                      }
                    }}
                    className="h-10 px-3 rounded-lg border wb-border wb-bg text-xs wb-ink"
                  >
                    {connectors.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.presetKey} · {c.status === 'connected' ? '已连通' : '待探活'})
                      </option>
                    ))}
                  </select>
                </label>

                {connectors.find((c) => c.id === selectedConnectorId)?.presetKey === 'resend' ? (
                  <label className="flex flex-col gap-1 text-xs wb-muted">
                    <span>收件人邮箱</span>
                    <input
                      type="email"
                      required
                      value={recipientEmailInput}
                      onChange={(e) => setRecipientEmailInput(e.target.value)}
                      placeholder="name@example.com"
                      className="h-10 px-3 rounded-lg border wb-border wb-bg text-xs font-mono wb-ink"
                    />
                  </label>
                ) : (
                  <label className="flex flex-col gap-1 text-xs wb-muted">
                    <span>目标目录 / 路径前缀</span>
                    <input
                      type="text"
                      value={saveTargetDir}
                      onChange={(e) => setSaveTargetDir(e.target.value)}
                      placeholder="bcai-code"
                      className="h-10 px-3 rounded-lg border wb-border wb-bg text-xs font-mono wb-ink"
                    />
                  </label>
                )}

                <label className="inline-flex items-center gap-2 text-xs wb-ink cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeZipWithSave}
                    onChange={(e) => setIncludeZipWithSave(e.target.checked)}
                    className="accent-blue-600"
                  />
                  <span>同时打包完整项目 .zip 压缩包一并上传 / 发送</span>
                </label>

                <div className="rounded-lg border wb-border wb-bg p-2.5 text-[11px] font-mono wb-muted max-h-28 overflow-y-auto space-y-0.5">
                  <div className="font-sans font-medium wb-ink mb-1">
                    待写入项目文件清单（共 {connectorModalProject.files.length} 个）：
                  </div>
                  {connectorModalProject.files.map((f, i) => (
                    <div key={i} className="truncate">
                      • {f.path}
                    </div>
                  ))}
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setConnectorModalProject(null)}
                    className="h-9 px-3.5 rounded-lg border wb-border text-xs wb-ink"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    disabled={savingToConnector}
                    className="h-9 px-4 rounded-lg wb-accent text-xs font-medium disabled:opacity-50"
                  >
                    {savingToConnector ? '推送写入中...' : '确认整项目存入'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
