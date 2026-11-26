# 周会系统的运行镜像。构建与运行都由 docker compose 驱动：
#   docker compose up -d --build
FROM node:22-alpine

# 容器内固定监听 1366、数据固定写 /data；宿主侧由 compose 覆盖。
ENV NODE_ENV=production \
    PORT=1366 \
    DATA_DIR=/data

WORKDIR /app

# su-exec 只做一件事：以 node 身份 exec 应用。Alpine 自带的 busybox setpriv
# 不支持 --reuid，不能用来降权。
RUN apk add --no-cache su-exec

# 让 node 拥有 /app，后续 COPY --chown 的文件和 npm ci 写入的内容都归 node；
# 否则最后 chown 整个 node_modules 会多出一层几十 MB 的镜像层。
COPY --chown=node:node package.json package-lock.json ./
RUN mkdir -p /data/backup /data/keys \
    && chown node:node /app /data
USER node

# --ignore-scripts 是故意的：better-sqlite3 自带 linux-musl-x64 预编译，不需要
# node-gyp；但 npm 仍会尝试执行默认的 node-gyp rebuild，Alpine 上会因缺 python/g++
# 失败。跳过安装脚本后原生模块直接走 prebuilds，下面的 RUN 会验证它能加载。
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    && npm cache clean --force \
    && node -e "const D=require('better-sqlite3'); const db=new D(':memory:'); db.exec('create table t(x)'); db.close(); console.log('better-sqlite3 prebuild ok')"

COPY --chown=node:node server ./server
COPY --chown=node:node web ./web
COPY --chown=node:node scripts ./scripts

# 和裸机部署同一条上线前自检；失败就不产出镜像。
# 构建上下文里没有 .git，build.json 的版本号会退化成时间戳，这是预期行为。
RUN npm run build

USER root
COPY --chmod=0755 deploy/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

EXPOSE 1366

# 入口脚本以 root 启动，只为了修正 bind mount 数据目录的属主；
# 随后用 su-exec 降权到 node 再运行应用。
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "server/index.js"]
