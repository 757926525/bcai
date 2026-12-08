# BCAI AI 工作台 — 全平台部署与使用手册

本文档覆盖 **Cloudflare Pages / 腾讯云 EdgeOne Pages / 阿里云 ESA Pages / Vercel / Netlify / Fly.io / Docker / GitHub Actions 工作流 / Linux VPS** 的构建参数、关键环境变量、端口与容器规格要求，以及工作台五大模块最新操作指南。

---

## 一、仓库内置部署文件清单

| 文件名 | 适用平台 | 用途说明 |
| --- | --- | --- |
| `esa.jsonc` | **阿里云 ESA Pages** | 官方规范 `entry` (`./functions/_worker-entry.ts`)、构建命令 `npm run build:pages`、静态目录 `dist-pages` 与 SPA 回退 |
| `edgeone.json` | **腾讯云 EdgeOne Pages** | 安装命令 `npm install --no-audit --no-fund`、构建命令 `npm run build:pages`、输出目录 `dist-pages` |
| `wrangler.toml` | Cloudflare Pages / Workers | 声明 `AI`（Workers AI）、`DB`（D1）、`BUCKET`（R2）绑定与兼容标志 |
| `_routes.json` | Cloudflare Pages Functions | 路由转发规则（`/api/*` 与 `/auth/callback` 走边缘函数） |
| `fly.toml` | **Fly.io** | 指定 `internal_port = 3000`、`PORT = '3000'`、健康检查 `/api/health` 与 `512mb` 稳定内存配置 |
| `Dockerfile` / `.dockerignore` | **Docker / Fly.io / 云容器** | 多阶段构建（`npm install` + Vite + `esbuild server.ts`），无运行时 `tsx` 依赖，暴露 `3000` 端口 |
| `.github/workflows/docker.yml` | **GitHub Actions** | 推送自动构建 Docker 镜像并发布至 GHCR (`ghcr.io/<owner>/<repo>`) |
| `docker-compose.yml` | Docker Compose | 一键拉起 `3000` 端口容器并挂载 `.data/` 持久化卷 |
| `netlify.toml` / `vercel.json` | Netlify / Vercel | 自动识别构建 `npm run build` 与路由转发 |
| `schema.sql` | D1 / Turso / Neon / Supabase | `conversations`、`media_assets`、`admin_settings` 初始化建表 SQL |
| `scripts/build-pages-bundle.mjs` | Pages 上传打包脚本 | `npm run build:pages` 生成 `dist-pages/` 完整可上传包（含 `_worker.js` 与 `dist-pages/esa.jsonc`） |

---

## 二、多平台部署详情（含失败排查）

### 1. Fly.io & 通用 Docker 部署指南（重点）

#### 核心疑问解答：端口、环境变量与内存大小
- **正确监听端口号**：**`3000`**（服务绑定在 `0.0.0.0:3000`）。
  - **为什么此前 Fly.io 等平台部署成功却打不开网页？** Fly.io 等托管平台默认将流量转发至 `8080`，而本应用监听 `3000`。仓库现已提供 `fly.toml`，显式设定 `internal_port = 3000` 与 `PORT = '3000'`；如在其他 Docker 平台手动建应用，请务必将容器端口 / Target Port 设为 **`3000`**。
- **是否需要 1GB 内存才能正常打开网页？**
  - **结论：不需要强制 1GB 才能打开网页，但千万不能用 256MB。**
  - Fly.io 默认微实例为 `256MB`，在运行 Node.js 服务端 + ZIP 压缩包或长上下文对话时极易触发 OOM（直接 502 / 进程被杀，表现为“构建成功却打不开网页”）。
  - **最低稳定运行内存：`512MB`**（`fly.toml` 已设定 `memory = '512mb'`），足以正常打开网页、运行对话与绘图。
  - **推荐内存：`1GB (1024MB)`** —— 如果你要在容器内部执行 `npm run build`、频繁打包大型项目 `.zip`，或同时有多名用户并发请求，使用 1GB 会非常充裕稳妥。
- **Docker 部署必须配置的变量**：
  - 镜像内部已预设 `PORT=3000` 与 `NODE_ENV=production`；**不配置任何第三方 API 密钥也能成功打开页面**（之后可直接在网页设置中添加模型与密码）。
  - 强烈建议持久化挂载：`-v <宿主机目录>:/app/.data`，否则容器重启会丢失本地文件库与网页端修改的动态管理员密码。
  - 常用可选变量：`ACCESS_PASSWORD`（固定后台管理员密码）、`APP_URL`（站点公网域名，OAuth 回调需要）、`GEMINI_API_KEY` 等模型密钥。

#### Fly.io 部署命令
```bash
# 1. 在仓库根目录执行（已包含 fly.toml）
fly auth login
fly launch --copy-config --no-deploy

# 2. 确保内存至少 512MB（如需要 1GB 改为 1024）
fly scale memory 512

# 3. 可选：设置环境变量（不设也能直接启动）
fly secrets set APP_URL="https://<your-app>.fly.dev"

# 4. 构建并部署
fly deploy
```

#### 标准 Docker 命令部署（VPS / 群晖 NAS / Cloud Run / Render）
```bash
git clone https://github.com/757926525/bcai.git
cd bcai

# 构建镜像
docker build -t bcai:latest .

# 启动容器（映射宿主机 3000 -> 容器 3000，持久化 .data 目录）
docker run -d \
  --name bcai \
  -p 3000:3000 \
  -e PORT=3000 \
  -e NODE_ENV=production \
  -v "$(pwd)/.data:/app/.data" \
  --restart unless-stopped \
  bcai:latest
```
查看运行状态：`docker logs -f bcai`，正常启动会输出 `Server listening on http://0.0.0.0:3000`。

#### GitHub Actions Docker 工作流说明（`.github/workflows/docker.yml`）
1. 仓库已自带 `.github/workflows/docker.yml`：每当推送代码到 `main` / `master` 分支或推送 `v*` 标签时，GitHub Actions 会自动使用 Buildx 编译容器镜像，并推送到 GitHub Container Registry（`ghcr.io/<你的用户名>/<仓库名>:latest`）。
2. 你也可以在 GitHub 仓库的 **Actions → Build and Push Docker Image → Run workflow** 手动触发一次构建。
3. 构建完成后，低配服务器无需自己耗时耗内存 `docker build`，直接拉取现成镜像运行即可：
   ```bash
   docker pull ghcr.io/<你的用户名>/bcai:latest
   docker run -d --name bcai -p 3000:3000 -v bcai_data:/app/.data ghcr.io/<你的用户名>/bcai:latest
   ```

---

### 2. 阿里云 ESA Pages 拉取与上传部署（已修复拉取失败问题）

#### 此前拉取失败的原因与修复点
1. **无 `package-lock.json` 导致 `npm ci` 报错**：仓库使用 `bun.lock`，所有构建脚本现统一使用 `npm install --no-audit --no-fund`。
2. **`esa.jsonc` 字段规范问题**：移除了旧版中 ESA 不识别的 `"routes"` 字段，改用 ESA 官方标准字段：
   - `"entry": "./functions/_worker-entry.ts"`
   - `"installCommand": "npm install --no-audit --no-fund"`
   - `"buildCommand": "npm run build:pages"`
   - `"assets": { "directory": "./dist-pages", "notFoundStrategy": "singlePageApplication" }`
3. **静态资源绑定名差异**：`functions/_worker-entry.ts` 已同时兼容 `env.Assets`（阿里云 ESA）与 `env.ASSETS`（Cloudflare）。

#### 拉取部署步骤
1. 登录 **阿里云控制台 → 边缘安全加速 ESA → Pages → 创建项目 → 绑定 Git 仓库**。
2. 构建参数会自动从 `esa.jsonc` 读取；如控制台需要手动确认，请保持以下一致：
   - **安装命令**：`npm install --no-audit --no-fund`
   - **构建命令**：`npm run build:pages`
   - **静态资源目录**：`dist-pages`
   - **边缘函数入口**：`./functions/_worker-entry.ts`
3. 环境变量按需配置：`APP_URL`、`GEMINI_API_KEY`、外接数据库（Turso / Supabase / Neon）或阿里云 OSS（`S3_ENDPOINT=https://oss-cn-hangzhou.aliyuncs.com`、`S3_ADDRESSING_STYLE=virtual`）。

---

### 3. 腾讯云 EdgeOne Pages 拉取与上传部署

1. 登录 **腾讯云控制台 → EdgeOne Pages** → 导入 Git 仓库。
2. `edgeone.json` 自动设置：
   - **安装命令**：`npm install --no-audit --no-fund`
   - **构建命令**：`npm run build:pages`
   - **输出目录**：`dist-pages`
   - **Node.js 版本**：推荐 `20.x` 或 `22.x`
3. 上传部署方式：在本地执行 `npm install && npm run build:pages`，将生成的 `dist-pages/` 文件夹上传即可（或在工作台「部署和使用 → 上传 Pages 部署」直接下载成品压缩包）。

---

### 4. Cloudflare Pages / Vercel / Netlify 部署

- **Cloudflare Pages（Git 拉取）**：Framework 选 `Vite`，Build command 填 `npm run build`，Output directory 填 `dist`；绑定原生 `AI`（Workers AI）、`DB`（D1）与 `BUCKET`（R2）。
- **Cloudflare Pages（Direct Upload）**：执行 `npm install && npm run build:pages && npx wrangler pages deploy dist-pages --project-name=bcai`。
- **Vercel / Netlify**：直接导入仓库即可自动读取 `vercel.json` 与 `netlify.toml`。
- **Linux VPS 原生运行**：
  ```bash
  npm install && npm run build
  PORT=3000 NODE_ENV=production node server.ts
  ```
  Nginx 反向代理请加上 `proxy_buffering off;` 与 `proxy_cache off;` 以免缓冲流式 SSE 输出。

---

## 三、最新功能使用要点

1. **仅管理员可使用（默认）+ 游客模式开关（只读浏览）**
   - 无需在服务器配置 `ACCESS_PASSWORD`：默认未登录访客将被管理员登录界面阻挡，首次输入密码即可设定管理员密码并解锁全站。
   - 管理员在「设置 / 管理员面板」可随时开启 **「游客模式开关」**（也可通过环境变量 `GUEST_MODE=true` 默认开启）：开启后非管理员免登录可查看主界面与操作界面（编程区、绘图区、对话），但除管理员外任何人不可执行生成、保存、同步或配置操作。
2. **AI 绘图自定义数字尺寸 & 准确性/安全增强**
   - 支持直接填入宽度与高度数字（`256 ~ 2048px`）及一键互换，后端自动按目标生图模型步长对齐并在必要时安全回退；明确拦截不支持生图的文本模型并弹出友好提示；自动净化负向词与启用宽松安全策略减少误拦截。
3. **「对话信息」折叠与「复制对话」**
   - 页眉右上角的 **「对话信息」** 按键可展开或收拢对话框上方信息区（手机端默认收拢让出视野）；点击 **「复制对话」** 可一键复制当前完整会话。
4. **「一键推送」& 对话直接生部署包/推仓库/存网盘/发邮件**
   - 输入框「上传文件」按键左侧新增 **「一键推送」** 按钮；无需发对话即可直推仓库、保存全项目至网盘连接器、发送项目邮件或生成完整部署压缩包。
   - 也可直接在对话中发送 `/deploy`、`/push`、`/save`、`/email <收件人>` 触发对应操作。
