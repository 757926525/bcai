import React, { useState } from 'react';
import {
  BookOpen,
  Check,
  Cloud,
  Copy,
  Database,
  Download,
  ExternalLink,
  FolderGit2,
  HardDrive,
  Plug,
  Rocket,
  Settings,
  X,
} from 'lucide-react';

interface DeployModalProps {
  open: boolean;
  onClose: () => void;
  targetRepoUrl: string;
  onSaveTargetRepoUrl: (url: string) => void;
  onOpenGitHubTab: () => void;
}

type GuideTabKey =
  | 'usage-repo'
  | 'usage-db-bucket'
  | 'usage-connectors'
  | 'usage-settings'
  | 'usage-free-models'
  | 'cn-pages-pull'
  | 'pages-upload'
  | 'cf-vercel-docker';

const REPO_DOWNLOAD_FILES: Array<{ key: string; name: string; desc: string }> = [
  { key: 'edgeone.json', name: 'edgeone.json', desc: '腾讯云 EdgeOne Pages 部署配置' },
  { key: 'esa.jsonc', name: 'esa.jsonc', desc: '阿里云 ESA Pages 部署配置' },
  { key: 'fly.toml', name: 'fly.toml', desc: 'Fly.io 容器与 3000 端口配置' },
  { key: 'docker.yml', name: '.github/workflows/docker.yml', desc: 'GitHub Docker 镜像工作流' },
  { key: 'wrangler.toml', name: 'wrangler.toml', desc: 'Cloudflare Pages / Workers 绑定配置' },
  { key: '_routes.json', name: '_routes.json', desc: 'Cloudflare Pages 边缘路由规则' },
  { key: 'netlify.toml', name: 'netlify.toml', desc: 'Netlify 部署与路由配置' },
  { key: 'vercel.json', name: 'vercel.json', desc: 'Vercel Serverless 配置' },
  { key: 'schema.sql', name: 'schema.sql', desc: 'D1 / Turso / Neon / Supabase 建表 SQL' },
  { key: 'DEPLOYMENT.md', name: 'docs/DEPLOYMENT.md', desc: '完整部署与使用手册文档' },
];

export const DeployModal: React.FC<DeployModalProps> = ({
  open,
  onClose,
  targetRepoUrl,
  onSaveTargetRepoUrl,
  onOpenGitHubTab,
}) => {
  const [platform, setPlatform] = useState<GuideTabKey>('usage-repo');
  const [copied, setCopied] = useState(false);
  const [repoInput, setRepoInput] = useState(targetRepoUrl || 'https://github.com/757926525/bcai');

  if (!open) return null;

  const cleanRepoUrl = (targetRepoUrl || 'https://github.com/757926525/bcai').replace(/\/+$/, '');
  const repoSlug = (() => {
    try {
      return new URL(cleanRepoUrl).pathname.replace(/^\/+|\/+$/g, '') || '757926525/bcai';
    } catch {
      return '757926525/bcai';
    }
  })();

  const GUIDES: Record<
    GuideTabKey,
    {
      title: string;
      summary: string;
      commands: string;
      notes: string[];
    }
  > = {
    'usage-repo': {
      title: '仓库连接 GITHUB（含 GitLab / Gitee OAuth 与站点 ID 说明）',
      summary: '支持 GitHub、GitLab（含私有部署实例）与 Gitee 码云三平台连接，界面采用分隔线划分为「区域一：OAuth 授权与站点 ID」与「区域二：保存目标仓库地址和 Token 直连」。',
      commands: `# 1. 目标开源仓库默认地址（可随时修改并持久化保存）:
${cleanRepoUrl}

# 2. 区域一 — 连接仓库站点（OAuth 授权与仓库站点 ID）:
- 授权回调地址 (Callback URL): <你的域名>/auth/callback
- 环境变量可选预设:
  APP_URL="https://your-domain.com"
  GITHUB_CLIENT_ID="..."  GITHUB_CLIENT_SECRET="..."
  GITLAB_CLIENT_ID="..."  GITLAB_CLIENT_SECRET="..."
  GITEE_CLIENT_ID="..."   GITEE_CLIENT_SECRET="..."
- 也可直接在「仓库连接 -> 区域一 -> 配置 OAuth 站点凭证」表单填写 Site ID 与 Client ID/Secret 保存即时生效。

# 3. 区域二 — 保存目标仓库地址和 Token 直连:
- 填入仓库地址与平台 Personal Access Token (PAT) 保存连接后，即可读取文件树、切换/新建分支、编辑提交与一键推送整库。`,
      notes: [
        '仓库站点 ID 可用于记录当前工作台绑定的 OAuth App ID 或腾讯云/阿里云/CF 部署站点 ID，方便跨云统一管理。',
        '支持在分支浏览器中点击「进入仓库分支对话」，携带当前文件路径与代码上下文提问 AI，并一键回传推送至目标分支。',
      ],
    },
    'usage-db-bucket': {
      title: '数据库与文件 (D1) — 多数据库与多对象存储桶指南',
      summary: '支持 Cloudflare D1、Turso (libSQL)、Supabase (Postgres)、Neon (Postgres) 与 Upstash Redis 五类数据库，以及 Cloudflare R2、阿里云 OSS、腾讯云 COS、AWS S3、MinIO 等多品牌存储桶。',
      commands: `# 1. 远程多数据库环境变量示例（任选其一，或在「数据库与文件」面板直接填写）:
# Cloudflare D1 HTTP API:
CF_ACCOUNT_ID="32位账号ID"  CF_D1_DATABASE_ID="UUID"  CF_API_TOKEN="含D1:Edit"
# Turso / libSQL:
TURSO_URL="libsql://your-db.turso.io"  TURSO_AUTH_TOKEN="..."
# Supabase (需先执行仓库 schema.sql):
SUPABASE_URL="https://xxx.supabase.co"  SUPABASE_KEY="service_role_or_anon_key"
# Neon Serverless Postgres / Upstash Redis REST:
NEON_CONNECTION_STRING="postgresql://..."
UPSTASH_REDIS_REST_URL="https://xxx.upstash.io"  UPSTASH_REDIS_REST_TOKEN="..."

# 2. 多对象存储桶环境变量示例（面板可直接选厂商预设）:
S3_ENDPOINT="https://oss-cn-hangzhou.aliyuncs.com"   # 或 cos.ap-guangzhou.myqcloud.com / <acc>.r2.cloudflarestorage.com
S3_REGION="cn-hangzhou"                              # R2 填 auto
S3_BUCKET="your-bucket-name"
S3_ADDRESSING_STYLE="virtual"                        # 阿里云OSS/腾讯云COS/AWS 用 virtual；R2/MinIO 用 path`,
      notes: [
        '左侧边栏「新建会话」上方实时显示「数据库 · 存储桶 · 同步历史」三个真实状态灯（手机竖屏也能一眼查看与点击）。',
        '文件列表清晰标注存储位置（Cloudflare D1 / Turso / Supabase / Neon / Upstash / 对象存储桶 / 本地存储），支持上传、下载与删除。',
      ],
    },
    'usage-connectors': {
      title: '连接器中心 & 一键推送 / 对话保存网盘与发邮件',
      summary: '支持全项目代码一键存至连接器或下载打包，去掉了单个代码文件的零碎保存按键；并可在上传按钮左侧点击「一键推送」，或直接发送对话指令保存到仓库/网盘、发送邮件、生成部署包。',
      commands: `# 1. 整项目级操作栏（每条含代码的 AI 回复底部 + 输入区「一键推送」按钮）:
- 下载全部代码 (.zip) / 生成部署包 (.zip): 整库打包 + 自动附带 Fly.io / Docker / ESA / EdgeOne / CF 配置
- 全项目存连接器: 一键将全部项目文件（可选压缩为 .zip）写入 WebDAV / Alist / 网盘，或直接通过 Resend 附件发邮件
- 全项目推仓库: 批量原子提交至已绑定的 GitHub / GitLab / Gitee 分支

# 2. 对话框直接触发指令（无需手动翻菜单）:
- /deploy 或 "生成部署压缩包"    -> 生成完整部署压缩包（含 Dockerfile / fly.toml / esa.jsonc 等）并弹出下载
- /push [分支] 或 "把项目保存到仓库" -> 将当前对话最新完整项目推送至绑定仓库
- /save [目录] 或 "把项目保存到网盘" -> 写入主网盘/WebDAV 连接器并回复目录路径
- /email a@b.com 或 "把项目发送到邮箱" -> 通过 Resend 连接器将项目作为代码附件或 .zip 发出`,
      notes: [
        '单个代码块仅保留「收起/展开」「HTML预览」「复制」，页面更清爽；全部保存/下载统一收敛至项目级操作。',
        '输入框底部与顶部对话信息栏均提供「复制对话」按键，支持一键复制完整对话记录。',
      ],
    },
    'usage-settings': {
      title: '外接 API 与系统设置（默认仅管理员可用 + 游客只读模式 + 绘图增强）',
      summary: '工作台默认仅限管理员登录后可使用全部功能；管理员可在设置中开启「游客模式」供非管理员免登录查看界面（不可操作），并支持任意自定义宽高与模型兼容性实时提示。',
      commands: `# 1. 全站访问权限与「游客模式开关」（无需后台变量，管理员密码直控）:
- 默认策略: 仅管理员登录后可使用全部功能（未登录访客默认显示管理员登录门禁，前后端同步拦截）
- 首次无需设置后台 ACCESS_PASSWORD：输入密码即可初始化管理员密码
- 开启「游客模式开关」后: 非管理员免登录即可进入并查看主界面与操作界面（编程区/绘图区/对话区），但除管理员外任何人不可执行操作（发送、生图、保存、同步等均在前端和后端拦截）

# 2. AI 绘图区增强（自定义数字宽高 + 模型识别 + 敏感词安全过滤）:
- 灵活尺寸: 支持直接输入数值调节宽度与高度（256~2048px）及宽高一键互换，后端自动按目标引擎步长等比对齐，杜绝自定义分辨率失败
- 准确性与安全: Pollinations 关闭隐式改写（enhance=false）并启用宽松策略（safe=false），自动剔除负向词高频误杀词并拦截仅文本模型报错提示

# 3. 顶部「对话信息」收拢开关（替代旧版右上角暂停按键）:
- 点击页眉右上角「对话信息」按键，可自由展开或收拢对话框上方的状态灯、仓库绑定与会话快捷操作栏
- 手机端默认收拢，最大化对话写作与阅读视野`,
      notes: [
        'Docker / Fly.io 等普通 HTTP 环境下 Cookie 会自动切换为 Lax（不再强加 Secure），避免本地/IP 登录状态丢失。',
        '外接 API 支持客户端 CORS SSE 直连与服务端环境变量安全代理双通道，状态灯实时反映真实连通性。',
      ],
    },
    'usage-free-models': {
      title: '免费模型与接入指南（CF Workers AI / Gemini / Groq / OpenRouter）',
      summary: '内置工作台优先模型与免费扩展区，支持无卡零成本部署与极速推理。',
      commands: `# 1. Cloudflare Workers AI（原生免费）:
- 免费额度: 每日 10,000 Neurons
- 推荐模型: @cf/meta/llama-4-scout-17b-16e-instruct (支持看图)
            @cf/qwen/qwen2.5-coder-32b-instruct (编程专精)
            @cf/black-forest-labs/flux-1-schnell (免费文生图)

# 2. Google Gemini Free Tier:
- 推荐模型: gemini-3.1-flash-lite / gemini-2.5-flash (1M 上下文)

# 3. 免费 OpenAI 兼容端点（可直接填入「新增外接 API」）:
- Groq Cloud:   https://api.groq.com/openai/v1 (最高 14,400 RPD)
- OpenRouter:   https://openrouter.ai/api/v1 (选择带 :free 后缀模型)
- Cerebras:     https://api.cerebras.ai/v1
- 硅基流动:     https://api.siliconflow.cn/v1 (免费 7B/9B 开源模型)
- GitHub Models: https://models.inference.ai.azure.com`,
      notes: [
        '所有模型端点在下拉选单均显示实时真实连接状态灯（绿/红/灰），绝不虚假显示连通。',
        '在「设置 -> 免费模型与接入指南」标签页可直接点击对应平台官网链接申请免费 API Key。',
      ],
    },
    'cn-pages-pull': {
      title: '阿里云 ESA Pages & 腾讯云 EdgeOne Pages 拉取部署（已修复拉取失败问题）',
      summary: `仓库根目录已修复 esa.jsonc 与 edgeone.json，解决此前阿里云 ESA 拉取部署报错与静态资源回退问题。推送至 ${cleanRepoUrl} 即可直接导入自动构建。`,
      commands: `# 一、阿里云 ESA Pages 拉取部署（已修复 esa.jsonc 规范与 env.Assets 绑定）:
1. 登录 阿里云控制台 -> 边缘安全加速 ESA -> Pages -> 创建项目 -> 导入 Git 仓库 (${repoSlug})
2. 构建参数（默认自动识别 esa.jsonc）:
   - 安装命令 (Install): npm install --no-audit --no-fund
   - 构建命令 (Build):   npm run build:pages
   - 静态资源目录:       dist-pages
   - 函数入口 (Entry):   ./functions/_worker-entry.ts（esa.jsonc 已自动指定）
3. 此前拉取失败原因与已修复项:
   - 已移除 esa.jsonc 不识别的无效 routes 字段，改为官方标准 entry + assets.directory + notFoundStrategy: singlePageApplication
   - 已在 _worker-entry.ts 兼容 ESA 运行时大小写绑定的 env.Assets 与 Cloudflare env.ASSETS

# 二、腾讯云 EdgeOne Pages 拉取部署（已修复 npm ci 无 lock 文件失败）:
1. 登录 腾讯云控制台 -> EdgeOne Pages -> 导入 Git 仓库 (${repoSlug})
2. 构建参数（自动读取 edgeone.json）:
   - 安装命令: npm install --no-audit --no-fund
   - 构建命令: npm run build:pages
   - 输出目录: dist-pages`,
      notes: [
        '因为仓库使用 bun.lock 而非 package-lock.json，所有构建配置已将 npm ci 替换为 npm install，彻底避免拉取安装阶段报 EUSAGE 退出。',
        '若在 ESA Pages 控制台手动覆盖填写参数，请保持静态输出目录为 dist-pages，或直接使用 esa.jsonc 自动解析。',
      ],
    },
    'pages-upload': {
      title: '上传 Pages 部署（直接下载仓库内可用部署文件）',
      summary: '无需自行手动编写配置，可直接下载下方仓库内置的各云厂商部署文件，或在本地执行 npm run build:pages 生成 dist-pages/ 目录后上传至 Cloudflare / 腾讯云 EdgeOne / 阿里云 ESA Pages。',
      commands: `# 本地生成多平台上传部署包目录 (dist-pages/):
npm install
npm run build:pages

# 产物内容（已自动打包全部所需文件）:
#   dist-pages/index.html + assets/   -> 前端静态资源
#   dist-pages/_worker.js             -> 全栈边缘后端（含多DB/多S3/OAuth/AI代理）
#   dist-pages/edgeone.json           -> 腾讯云 EdgeOne Pages 配置
#   dist-pages/esa.jsonc              -> 阿里云 ESA Pages 成品上传配置
#   dist-pages/wrangler.toml          -> Cloudflare Pages 绑定配置
#   dist-pages/_routes.json           -> Cloudflare 路由规则
#   dist-pages/schema.sql             -> 数据库建表 SQL

# Cloudflare Wrangler CLI 直接上传示例:
npx wrangler pages deploy dist-pages --project-name=bcai`,
      notes: [
        '腾讯云 EdgeOne Pages / 阿里云 ESA Pages「直接上传」入口支持上传 dist-pages/ 目录或其打包后的压缩包。',
        '下方包含 fly.toml 与 .github/workflows/docker.yml，也可在对话输入 /deploy 直接生成含当前项目的部署包 (.zip)。',
      ],
    },
    'cf-vercel-docker': {
      title: 'Fly.io / Docker / GitHub Actions 工作流 & CF / Vercel 部署（附端口与内存说明）',
      summary: '已彻底修复 Fly.io / Docker 部署失败及部署成功后网页打不开的问题。精确监听端口为 3000，最小稳定运行内存为 512MB（不建议 256MB），构建镜像或高并发建议 1GB。',
      commands: `# ★ 核心参数说明（Fly.io / Render / Railway / Docker 通用）:
- 正确监听端口号: 3000（容器固定监听 0.0.0.0:3000，环境变量 PORT=3000）
- 此前打不开网页的原因:
  1) 原 Dockerfile 使用 npm ci 但仓库无 package-lock.json 导致构建失败（已改为 npm install）
  2) Fly.io 默认探测 internal_port = 8080 而本应用监听 3000，导致 502/无法打开（已内置 fly.toml 锁定 3000）
  3) 原 Fly 默认 256MB 内存运行 Node + 大文件打包易 OOM 崩溃；无需强制 1GB 才能打开，512MB 即可正常打开使用（fly.toml 已设 512mb），若需容器内编译或高并发推荐 1GB
- Docker 环境变量（全部可选；无任何环境变量也可启动进入页面）:
  PORT=3000  NODE_ENV=production
  （按需可选: ACCESS_PASSWORD / GEMINI_API_KEY / CF_ACCOUNT_ID / APP_URL）

# 1. Fly.io 一键部署（自动读取 fly.toml）:
fly launch --no-deploy   # 已有 fly.toml 时直接执行下一行
fly scale memory 512     # 512MB 起步可正常打开网页；重度使用可设为 1024 (1GB)
fly deploy

# 2. 标准 Docker 命令部署（本地/云主机）:
git clone ${cleanRepoUrl}.git && cd ${repoSlug.split('/').pop() || 'bcai'}
docker build -t bcai:latest .
docker run -d --name bcai -p 3000:3000 -e PORT=3000 -v $(pwd)/.data:/app/.data bcai:latest
# 访问地址: http://<服务器IP>:3000 （健康检查 /api/health）

# 3. Docker Compose 部署:
cp .env.example .env && docker compose up -d --build

# 4. GitHub Actions Docker 自动构建工作流:
# 已内置 .github/workflows/docker.yml（推送代码到 main/master 自动构建并推送 ghcr.io 镜像）`,
      notes: [
        '内存要求结论：256MB 会大概率 OOM 崩溃打不开网页；512MB 可正常部署、打开网页与日常对话/绘图；若要在 1 台机器上兼顾本地 docker build 或多人高并发 ZIP 打包，建议配置 1GB（1024MB）内存。',
        'Nginx 反代请配置 proxy_pass http://127.0.0.1:3000; 与 proxy_buffering off; 以确保流式 SSE 实时输出。',
      ],
    },
  };

  const active = GUIDES[platform];

  const copyCommands = () => {
    navigator.clipboard?.writeText(active.commands).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-2 sm:p-4">
      <div className="w-full max-w-5xl max-h-[92vh] flex flex-col rounded-xl border wb-border wb-panel shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-4 sm:px-6 py-4 border-b wb-border gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Rocket className="w-5 h-5 wb-accent-text shrink-0" />
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-semibold wb-ink">部署和使用中心</h2>
              <p className="text-xs wb-muted truncate">
                目标开源仓库：<span className="font-mono">{cleanRepoUrl}</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-10 h-10 rounded-lg flex items-center justify-center wb-muted hover:bg-black/5 dark:hover:bg-white/5 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5">
          {/* Custom Saveable Target Repo Bar */}
          <div className="rounded-xl border wb-border wb-bg p-3.5 flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium wb-ink whitespace-nowrap">目标仓库地址：</span>
            <input
              type="text"
              value={repoInput}
              onChange={(e) => setRepoInput(e.target.value)}
              placeholder="https://github.com/757926525/bcai"
              className="flex-1 min-w-[200px] h-9 px-3 rounded-lg border wb-border wb-panel text-xs font-mono wb-ink"
            />
            <button
              type="button"
              onClick={() => onSaveTargetRepoUrl(repoInput.trim() || 'https://github.com/757926525/bcai')}
              className="h-9 px-3.5 rounded-lg wb-accent text-xs font-medium whitespace-nowrap"
            >
              保存仓库地址
            </button>
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenGitHubTab();
              }}
              className="h-9 px-3.5 rounded-lg border wb-border wb-panel text-xs font-medium wb-ink inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <FolderGit2 className="w-3.5 h-3.5" />
              <span>打开仓库协同</span>
            </button>
          </div>

          {/* Guide Section Switcher */}
          <div className="flex flex-wrap gap-1.5 p-1.5 rounded-xl wb-bg border wb-border">
            {(
              [
                ['usage-repo', '仓库连接 GITHUB', FolderGit2],
                ['usage-db-bucket', '数据库与文件 (D1)', Database],
                ['usage-connectors', '连接器中心', Plug],
                ['usage-settings', '外接 API 与系统设置', Settings],
                ['usage-free-models', '免费模型与接入指南', BookOpen],
                ['cn-pages-pull', '腾讯/阿里 Pages 拉取', Cloud],
                ['pages-upload', '上传 Pages 部署', HardDrive],
                ['cf-vercel-docker', 'CF/Vercel/Docker/VPS', Rocket],
              ] as Array<[GuideTabKey, string, React.ComponentType<{ className?: string }>]>
            ).map(([key, label, Icon]) => (
              <button
                key={key}
                type="button"
                onClick={() => setPlatform(key)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors inline-flex items-center gap-1.5 whitespace-nowrap ${
                  platform === key ? 'wb-panel wb-ink shadow-sm' : 'wb-muted hover:wb-ink'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{label}</span>
              </button>
            ))}
          </div>

          {/* Active Guide */}
          <div className="rounded-xl border wb-border p-4 space-y-3.5">
            <h3 className="text-sm font-semibold wb-ink">{active.title}</h3>
            <p className="text-xs wb-muted leading-relaxed">{active.summary}</p>

            <div className="rounded-lg border wb-border wb-bg overflow-hidden">
              <div className="flex items-center justify-between px-3 py-1.5 border-b wb-border text-xs wb-muted">
                <span>详细步骤、配置参数与参考命令</span>
                <button
                  type="button"
                  onClick={copyCommands}
                  className="inline-flex items-center gap-1 wb-ink hover:wb-accent-text"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copied ? '已复制' : '复制内容'}</span>
                </button>
              </div>
              <pre className="p-3.5 text-xs font-mono wb-ink overflow-x-auto leading-relaxed whitespace-pre-wrap">
                <code>{active.commands}</code>
              </pre>
            </div>

            <ul className="space-y-1.5 text-xs wb-muted">
              {active.notes.map((n, i) => (
                <li key={i}>• {n}</li>
              ))}
            </ul>

            {/* Repository Ready-to-Deploy Downloadable Files inside Upload Pages Tab */}
            {platform === 'pages-upload' && (
              <div className="pt-3 border-t wb-border space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-semibold wb-ink">
                    仓库内直接可用部署文件下载（适用于上传 Pages / 初始化数据库）
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <a
                      href="/api/deploy/pages-package.zip"
                      download="bcai-pages-upload-bundle.zip"
                      className="h-8 px-3 rounded-lg wb-accent text-xs font-medium inline-flex items-center gap-1.5"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>下载 Pages 上传成品包 (.zip)</span>
                    </a>
                    <a
                      href="/api/deploy/source-package.zip"
                      download="bcai-full-source.zip"
                      className="h-8 px-3 rounded-lg border wb-border wb-panel text-xs font-medium wb-ink inline-flex items-center gap-1.5"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>下载完整源码 (.zip)</span>
                    </a>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                  {REPO_DOWNLOAD_FILES.map((f) => (
                    <a
                      key={f.key}
                      href={`/api/deploy/repo-file?name=${encodeURIComponent(f.key)}`}
                      download={f.name.split('/').pop()}
                      className="p-2.5 rounded-lg border wb-border wb-bg hover:border-blue-500 transition-colors flex items-start justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-mono font-medium wb-ink truncate">{f.name}</div>
                        <div className="text-[11px] wb-muted truncate mt-0.5">{f.desc}</div>
                      </div>
                      <Download className="w-3.5 h-3.5 wb-accent-text shrink-0 mt-0.5" />
                    </a>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs wb-muted pt-1">
            <span>完整部署文档已同步保存在仓库 README.md 与 docs/DEPLOYMENT.md。</span>
            <a
              href={cleanRepoUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 wb-accent-text hover:underline"
            >
              <span>打开目标仓库 {repoSlug}</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>
      </div>
    </div>
  );
};
