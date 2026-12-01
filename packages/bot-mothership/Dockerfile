# bot-mothership 镜像：docker build -t bot-mothership .
# 运行：docker run -d --name mothership -p 127.0.0.1:18700:18700 -v mothership-data:/data bot-mothership
# 数据（SQLite、产物、审计、配置）都在 /data/.bot-mothership/ 下；容器内监听 0.0.0.0，对外只绑本机端口，
# 对外端口要和容器内端口一样（Host 头里的端口要对得上），或者用环境变量 MOTHERSHIP_EXTRA_HOSTS（逗号分隔）补上访问用的 host:port；
# 要给别的机器用，前面放一个做 TLS 的反向代理。
FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN pnpm build && pnpm prune --prod

FROM node:24-bookworm-slim
ENV NODE_ENV=production NODE_NO_WARNINGS=1 HOME=/data
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/lib ./lib
COPY package.json ./
COPY bin ./bin
COPY admin-ui/public ./admin-ui/public
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 18700
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:18700/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
ENTRYPOINT ["node", "bin/bot-mothership.js"]
CMD ["serve", "--host", "0.0.0.0", "--port", "18700"]
