#!/bin/sh
# 容器入口：保证数据目录存在且归 node 可写，然后降权运行。
#
# 为什么需要它：compose 默认把 ./data bind mount 到 /data。宿主机目录可能是
# root 创建的（Docker 自动建目录时就是这样），而容器里的应用以 node（uid 1000）
# 运行。启动时以 root 修正属主，再用 su-exec 降权，应用就永远不会以 root 跑。
set -eu

data_dir="${DATA_DIR:-/data}"

if [ "$(id -u)" = "0" ]; then
  mkdir -p "$data_dir" "$data_dir/backup" "$data_dir/keys"
  # 只读挂载或 NFS root squash 时 chown 会失败；交给应用在启动时大声报错。
  chown -R node:node "$data_dir" 2>/dev/null || true
  exec su-exec node:node "$@"
fi

# 调用方已经用 --user 指定了非 root 用户，直接运行。
exec "$@"
