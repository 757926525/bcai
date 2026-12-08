# BCAI AI 工作台（AIMX 升级版）

集 **AI 编程区**、**AI 绘图区（含负向提示词与多免费模型）**、**多模态图文/文件流式对话**、**项目级一键打包下载与部署压缩包生成**、**多数据库（D1 / Turso / Supabase / Neon / Upstash）与多存储桶（R2 / 阿里云 OSS / 腾讯云 COS / S3 / MinIO）**、**GitHub / GitLab / Gitee OAuth 与分支协同**、**连接器中心（网盘/邮箱发代码）** 与 **多云 Pages / Fly.io / Docker 一键部署** 于一体的开源全栈工作台。

默认开源目标仓库：`https://github.com/757926525/bcai`（支持界面实时修改并持久化保存）。

> 完整图文与命令行运维步骤请查阅：[`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md)

---

## 最新核心功能说明

1. **项目级一键保存 / 下载 / 生成部署包 / 复制对话**
   - 去掉每个小代码块的零碎保存按键，保留简洁的「收起/展开」「HTML 预览」「复制」；所有产出统一在回复底部提供 **「下载全部代码 (.zip)」「生成部署包 (.zip)」「全项目存连接器」「全项目推仓库」**。
   - 输入框左侧提供 **「一键推送」**（位于上传文件按键左侧），无需发对话即可直推仓库、存入网盘、发邮件或生成部署包；同时提供 **「复制对话」** 一键复制完整对话记录。
   - 支持直接通过对话指令完成工程动作：`/deploy`（生成部署文件压缩包）、`/push`（保存项目到仓库）、`/save`（保存项目到网盘/连接器）、`/email 邮箱`（把项目发送到邮件）。

2. **仅管理员可使用（默认）+「游客模式开关」**
   - 取消「非管理员可使用编程功能」与「普通用户免登录使用权限」两项旧开关，全站统一修改为**默认仅管理员登录后可使用全部功能**：
     - **默认（关闭游客模式）**：未登录访客直接进入全屏管理员登录界面；无需预先配置服务器变量即可设密解锁。
     - **开启「游客模式」**：非管理员免登录可查看主界面与操作界面（编程区、绘图区、对话区），但**除管理员外任何人不可执行发送、生图、保存、推送或设置操作**，前后端（含 `/api/chat`、`/api/image`、`/api/providers/probe`、`/api/deploy/*`）同步拦截。

3. **AI 绘图准确性、安全过滤与自定义数字宽高增强**
   - 支持直接输入数值调节绘图 **宽度与高度（`256 ~ 2048px`）** 与宽高一键互换，并新增 `3:2` / `2:3` / `21:9` 等常用比例预设；后端自动按生图引擎规范等比对齐并支持超限回退，彻底解决自定义尺寸生成失败问题。
   - 对接提示词精准翻译/增强（Pollinations 原样透传不改写）、自动清洗误触安全审核的负向词、拦截不支持图像生成的文本模型并提供明确错误提示。

4. **移动端大视野优化（可收拢「对话信息」）**
   - 移除页眉右上角暂停会话按键，替换为 **「对话信息」** 开关按键：点击可随时收拢或展开对话框上方的状态灯、仓库绑定栏与会话快捷控制区，显著释放手机端对话视野。

5. **双区仓库协同 + 连接器直连**
   - 使用分隔线将「连接仓库站点（OAuth 授权与站点 ID）」与「保存目标仓库地址和 Token 实现直连」清晰划分为两大区域；支持每个独立对话按需连接或断开指定仓库。
   - 连接器支持 WebDAV、Alist、OneDrive、Google Drive、Resend 邮箱（可直接附带代码或 `.zip` 压缩包发送）与自定义 Webhook。

---

## 快速部署与构建参数一览

| 部署平台 | 安装命令 (`Install`) | 构建命令 (`Build`) | 输出目录 (`Output`) | 关键说明 / 入口 |
| --- | --- | --- | --- | --- |
| **阿里云 ESA Pages（拉取）** | `npm install --no-audit --no-fund` | `npm run build:pages` | `dist-pages` | 自动读取已修复的 `esa.jsonc`（入口 `./functions/_worker-entry.ts`） |
| **腾讯云 EdgeOne Pages（拉取）** | `npm install --no-audit --no-fund` | `npm run build:pages` | `dist-pages` | 自动读取 `edgeone.json` |
| **Cloudflare Pages（拉取）** | `npm install` | `npm run build` | `dist` | Functions 自动读取 `/functions`，可绑定 `AI`/`DB`/`BUCKET` |
| **本地生成上传 Pages 包** | `npm install` | `npm run build:pages` | `dist-pages` | 生成可直接上传的 `dist-pages/`（含 `_worker.js`、`esa.jsonc` 等） |
| **Fly.io / Docker 容器** | Dockerfile 内置 `npm install` | `npm run build` + `esbuild server.ts` | 镜像内 `dist/` + `dist-server/` | **端口 `3000`**，推荐内存 **≥ 512MB**（构建/高并发建议 **1GB**） |
| **Vercel / Netlify** | `npm install` | `npm run build` | `dist` | 自动读取 `vercel.json` / `netlify.toml` |

---

## 一、Fly.io 与 Docker 部署完全指南（解决无法部署或打不开网页）

### 1. 为什么此前 Fly.io / Docker 部署会失败或打不开网页？
1. **构建失败（`npm ci` 报错）**：本仓库采用 `bun.lock` 管理锁定，不包含 `package-lock.json`，旧版 Dockerfile 运行 `npm ci` 会直接失败。现已修正为 `npm install --no-audit --no-fund` 并使用 `esbuild` 预打包后端，不再依赖运行时 `tsx`。
2. **端口不匹配导致 502 / 打不开网页**：本服务固定监听 **`3000`** 端口（`0.0.0.0:3000`），而 Fly.io 等平台默认反代 `8080`。现已在仓库根目录新增 [`fly.toml`](./fly.toml)，明确指定 `internal_port = 3000` 与 `PORT = '3000'`。
3. **内存不足（256MB OOM 崩溃）**：**打开网页需要 1GB 吗？不需要强制 1GB，但不能用默认的 256MB。** Node.js 运行时 + 大项目 ZIP 打包在 256MB 极易 OOM 闪退；**最小稳定内存为 `512MB`**（`fly.toml` 已锁定 `memory = '512mb'`），如同时需要在容器内构建或面对高并发多用户，建议配置 **`1GB (1024MB)`**。
4. **HTTP 访问登录失效**：旧版在非 HTTPS 下强制输出 `Secure; SameSite=None` Cookie。现已改为自动识别 HTTPS/HTTP，Docker 本地/IP 访问也可正常保存管理员登录状态。

### 2. Docker 容器必需与可选变量
- **运行必需（Dockerfile 与 `fly.toml` 已内置默认值）**：
  - `PORT=3000`（监听端口，务必与容器端口映射 `-p 3000:3000` 或 `internal_port = 3000` 一致）
  - `NODE_ENV=production`
- **常用可选变量（不配置任何密钥也能正常打开网页；管理员密码亦可在网页端免变量直接设置）**：
  - `ACCESS_PASSWORD`（可选固定后台管理员密码）
  - `GEMINI_API_KEY` / `DEEPSEEK_API_KEY` / `GROQ_API_KEY` / `OPENROUTER_API_KEY`
  - `APP_URL`（公网地址，使用 Git OAuth 回调时填写）
  - 持久化卷：建议挂载 `/app/.data` 以保存本地数据库和动态管理员设置。

### 3. Docker 命令部署 & GitHub Actions 工作流
```bash
# 方式 A：标准 Docker 命令直接部署（监听 3000 端口）
git clone https://github.com/757926525/bcai.git && cd bcai
docker build -t bcai:latest .
docker run -d \
  --name bcai \
  -p 3000:3000 \
  -e PORT=3000 \
  -v "$(pwd)/.data:/app/.data" \
  --restart unless-stopped \
  bcai:latest
# 启动后访问 http://<服务器IP>:3000 ，健康检查接口为 /api/health

# 方式 B：Docker Compose 一键部署
cp .env.example .env
docker compose up -d --build

# 方式 C：Fly.io 部署（使用仓库内置 fly.toml：端口 3000、512MB 内存）
fly launch --copy-config --no-deploy
# 如需 1GB 内存可执行: fly scale memory 1024
fly deploy
```
- **仓库内置 Docker 自动构建工作流**：已添加 [`.github/workflows/docker.yml`](./.github/workflows/docker.yml)，推送代码至 `main` / `master` 或手动点击 **Actions → Build and Push Docker Image**，会自动构建镜像并推送至 `ghcr.io/<你的用户名>/bcai:latest`，无需服务器本机编译即可直接 `docker pull` 运行：
```bash
docker run -d --name bcai -p 3000:3000 -v bcai_data:/app/.data ghcr.io/757926525/bcai:latest
```

---

## 二、阿里云 ESA Pages 与腾讯云 EdgeOne Pages 拉取部署说明

### 1. 阿里云 ESA Pages（已修复拉取部署失败问题）
- **此前拉取失败原因**：原 `esa.jsonc` 使用了 ESA Pages 不识别的 `"routes"` 字段，且边缘入口 `_worker-entry.ts` 未兼容 ESA 注入的小写/首字母大写静态资源绑定 `env.Assets`。
- **现已修复**：
  - `esa.jsonc` 已按阿里云 ESA 官方规范重写为 `entry` + `installCommand` + `buildCommand` + `assets.directory` + `assets.notFoundStrategy: "singlePageApplication"`。
  - `_worker-entry.ts` 同时兼容 `env.ASSETS` 与 `env.Assets`。
- **拉取参数**（绑定 Git 仓库后通常自动读取 `esa.jsonc`）：
  - **安装命令**：`npm install --no-audit --no-fund`
  - **构建命令**：`npm run build:pages`
  - **输出目录 / 静态资源目录**：`dist-pages`

### 2. 腾讯云 EdgeOne Pages
- 已修复 `edgeone.json` 安装命令为 `npm install --no-audit --no-fund`，构建命令 `npm run build:pages`，输出目录 `dist-pages`。

### 3. 本地构建后直接上传 Pages（无需连 Git 仓库）
```bash
npm install
npm run build:pages
```
执行后会在根目录生成 `dist-pages/`（含前端静态资源、`_worker.js`、`esa.jsonc`、`edgeone.json`、`wrangler.toml`、`_routes.json`、`schema.sql`），可直接整目录上传至 Cloudflare / EdgeOne / ESA Pages，或在工作台右上角 **「部署和使用 → 上传 Pages 部署」** 单独下载各配置文件或成品 `.zip`。

---

## 三、关键环境变量汇总表（`.env.example`）

> 全部环境变量均为可选；无环境变量亦可直接启动页面，并在前端面板填写 API Key、数据库、存储桶及管理员密码。

| 变量名 | 说明 |
| --- | --- |
| `PORT` / `NODE_ENV` | Docker/Node 服务端口（固定推荐 `3000`）与运行模式（`production`） |
| `ACCESS_PASSWORD` | 可选后台管理员密码（不填也可在前端直接设置密码；默认全站仅管理员登录可用） |
| `GUEST_MODE` | 可选默认游客只读开关（`true` 开启免登录只读浏览界面，默认 `false` 仅管理员登录可见；也可在网页设置中随时切换） |
| `APP_URL` | 站点公网访问地址（用于 GitHub / GitLab / Gitee OAuth 回调 `<APP_URL>/auth/callback`） |
| `TARGET_REPO_URL` | 默认开源目标仓库（默认 `https://github.com/757926525/bcai`） |
| `GEMINI_API_KEY` | Google Gemini 服务端密钥 |
| `POLLINATIONS_API_KEY` | 可选 Pollinations.ai Bearer 密钥（提升免费绘图并发与限额） |
| `CF_ACCOUNT_ID` / `CF_API_TOKEN` / `CF_D1_DATABASE_ID` | Cloudflare Workers AI 与 D1 HTTP API 凭证 |
| `TURSO_URL` / `TURSO_AUTH_TOKEN` | Turso / libSQL 远程数据库 |
| `SUPABASE_URL` / `SUPABASE_KEY` | Supabase PostgREST 数据库 |
| `NEON_CONNECTION_STRING` | Neon Serverless Postgres 连接串 |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | Upstash Redis REST 数据库 |
| `S3_ENDPOINT` / `S3_REGION` / `S3_BUCKET` / `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` / `S3_ADDRESSING_STYLE` | R2 / 阿里云 OSS / 腾讯云 COS / AWS S3 / MinIO 对象存储配置 |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` / `GITHUB_TOKEN` | GitHub OAuth 应用凭证或 PAT |
| `GITLAB_CLIENT_ID` / `GITLAB_CLIENT_SECRET` / `GITLAB_TOKEN` | GitLab OAuth 应用凭证或 PAT |
| `GITEE_CLIENT_ID` / `GITEE_CLIENT_SECRET` / `GITEE_TOKEN` | Gitee 码云 OAuth 应用凭证或 PAT |
| `DEEPSEEK_API_KEY` / `GROQ_API_KEY` / `OPENROUTER_API_KEY` / `OPENAI_API_KEY` | 免费及外接大模型 API Key |
