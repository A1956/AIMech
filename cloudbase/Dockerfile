FROM node:20-alpine

WORKDIR /app

# 仅安装生产依赖（pg + bcryptjs，均为纯 JS，无需编译）
COPY package.json ./
RUN npm config set registry https://registry.npmmirror.com \
 && npm install --omit=dev --no-audit --no-fund --loglevel=error

# 仅拷贝运行所需代码（不含 db/、scripts/）
COPY server.mjs safety.mjs pg-store.mjs rest-store.mjs ./
COPY web ./web
# mock 已脱敏（仅 bcrypt 哈希，无明文口令），仅作无 PG 配置时的降级数据
COPY mock ./mock

ENV PORT=3000
ENV NODE_ENV=production
EXPOSE 3000

CMD ["node", "server.mjs"]
