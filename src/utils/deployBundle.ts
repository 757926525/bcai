import JSZip from 'jszip';
import { suggestCodeFilename } from './codeBlocks';

export interface ProjectFileEntry {
  path: string;
  code: string;
  lang: string;
}

export function buildDeployConfigTemplates(projectName = 'bcai-app'): ProjectFileEntry[] {
  const safeName = projectName
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'bcai-app';

  return [
    {
      path: 'Dockerfile',
      lang: 'dockerfile',
      code: `FROM node:22-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm install --no-audit --no-fund
COPY . .
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
COPY --from=builder /app ./
EXPOSE 3000
CMD ["npm", "start"]
`,
    },
    {
      path: 'fly.toml',
      lang: 'toml',
      code: `app = '${safeName}'
primary_region = 'sin'

[env]
  NODE_ENV = 'production'
  PORT = '3000'

[http_service]
  internal_port = 3000
  force_https = true
  auto_stop_machines = 'off'
  auto_start_machines = true
  min_machines_running = 1

[[vm]]
  memory = '512mb'
  cpu_kind = 'shared'
  cpus = 1
`,
    },
    {
      path: 'esa.jsonc',
      lang: 'jsonc',
      code: `{
  "name": "${safeName}",
  "installCommand": "npm install --no-audit --no-fund",
  "buildCommand": "npm run build",
  "assets": {
    "directory": "./dist",
    "notFoundStrategy": "singlePageApplication"
  }
}
`,
    },
    {
      path: 'edgeone.json',
      lang: 'json',
      code: `{
  "name": "${safeName}",
  "installCommand": "npm install --no-audit --no-fund",
  "buildCommand": "npm run build",
  "outputDirectory": "dist"
}
`,
    },
    {
      path: 'wrangler.toml',
      lang: 'toml',
      code: `name = "${safeName}"
compatibility_date = "2025-02-01"
pages_build_output_dir = "dist"
`,
    },
    {
      path: 'vercel.json',
      lang: 'json',
      code: `{
  "rewrites": [
    { "source": "/(.*)", "destination": "/index.html" }
  ]
}
`,
    },
    {
      path: 'netlify.toml',
      lang: 'toml',
      code: `[build]
  command = "npm run build"
  publish = "dist"

[[redirects]]
  from = "/*"
  to = "/index.html"
  status = 200
`,
    },
    {
      path: 'DEPLOY-GUIDE.md',
      lang: 'markdown',
      code: `# ${safeName} 多平台部署说明

- **默认服务端口**：\`3000\`（支持通过环境变量 \`PORT\` 覆盖）
- **Docker 运行**：
  \`\`\`bash
  docker build -t ${safeName} .
  docker run -d -p 3000:3000 --name ${safeName} ${safeName}
  \`\`\`
- **Fly.io 部署**：已内置 \`fly.toml\`（\`internal_port = 3000\`，内存 \`512mb\` 起步；若需容器内编译建议 \`1gb\`），执行 \`fly launch --copy-config && fly deploy\`
- **阿里云 ESA Pages**：已内置 \`esa.jsonc\`
- **腾讯云 EdgeOne Pages**：已内置 \`edgeone.json\`
- **Cloudflare Pages / Vercel / Netlify**：已内置 \`wrangler.toml\` / \`vercel.json\` / \`netlify.toml\`
`,
    },
  ];
}

export async function createProjectZipBase64(
  files: ProjectFileEntry[],
  extraFiles: ProjectFileEntry[] = [],
  readmeText?: string
): Promise<{ blob: Blob; base64: string; totalFiles: number }> {
  const zip = new JSZip();
  const written = new Set<string>();

  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    let target = f.path || suggestCodeFilename(f.lang, i);
    if (written.has(target)) {
      target = `module-${i + 1}-${target.split('/').pop()}`;
    }
    written.add(target);
    zip.file(target, f.code);
  }

  for (const ef of extraFiles) {
    if (!written.has(ef.path)) {
      written.add(ef.path);
      zip.file(ef.path, ef.code);
    }
  }

  if (readmeText && !written.has('README-reply.md')) {
    zip.file('README-reply.md', readmeText);
  }

  const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  const base64 = await zip.generateAsync({ type: 'base64', compression: 'DEFLATE' });
  return { blob, base64, totalFiles: written.size };
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1200);
}
