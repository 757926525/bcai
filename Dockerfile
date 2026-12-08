FROM node:22-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm install --no-audit --no-fund
COPY . .
RUN npm run build && \
  npx esbuild server.ts --bundle --platform=node --format=esm --packages=external --outfile=dist-server/server.mjs

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
COPY package*.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/dist-server ./dist-server
COPY --from=builder /app/server.ts ./server.ts
COPY --from=builder /app/functions ./functions
COPY --from=builder /app/scripts ./scripts
COPY --from=builder /app/docs ./docs
COPY --from=builder /app/schema.sql ./schema.sql
COPY --from=builder /app/wrangler.toml ./wrangler.toml
COPY --from=builder /app/_routes.json ./_routes.json
COPY --from=builder /app/edgeone.json ./edgeone.json
COPY --from=builder /app/esa.jsonc ./esa.jsonc
COPY --from=builder /app/netlify.toml ./netlify.toml
COPY --from=builder /app/vercel.json ./vercel.json
COPY --from=builder /app/fly.toml ./fly.toml
COPY --from=builder /app/README.md ./README.md
RUN mkdir -p /app/.data
EXPOSE 3000
CMD ["node", "dist-server/server.mjs"]
