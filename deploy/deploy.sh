#!/bin/sh
set -eu

IMAGE=${1:?Usage: deploy.sh IMAGE [COMPOSE_FILE]}
SERVICE_VERSION=${SERVICE_VERSION:-${IMAGE##*:}}
COMPOSE_FILE=${2:-compose.yml}
SERVICE=storage-service
CONTAINER=chat-web-storage-service
HEALTH_TIMEOUT=${HEALTH_TIMEOUT:-180}
PULL_ATTEMPTS=${PULL_ATTEMPTS:-8}

test -f "$COMPOSE_FILE"
test -f .env

# 数据库迁移脚本需要解析 Nacos 配置里的 MySQL 主机名（如 mysql），必须加入部署网络；host 网络无法解析 Docker 别名。
network=$(sed -n 's/^DOCKER_NETWORK=//p' .env | tail -n 1 | tr -d '\r')
network=${network:-chat-web-infrastructure}
case "$network" in
    *[!A-Za-z0-9_.-]*|'')
        echo "Invalid DOCKER_NETWORK in .env" >&2
        exit 1
        ;;
esac
if ! docker network inspect "$network" >/dev/null 2>&1; then
    echo "Required Docker network is unavailable: $network" >&2
    exit 1
fi

old_image=$(docker inspect --format '{{.Config.Image}}' "$CONTAINER" 2>/dev/null || true)

compose() {
    IMAGE="$IMAGE" SERVICE_VERSION="$SERVICE_VERSION" docker compose -f "$COMPOSE_FILE" "$@"
}

rollback() {
    docker logs --tail 100 "$CONTAINER" 2>&1 || true
    if [ -n "$old_image" ] && [ "$old_image" != "$IMAGE" ]; then
        IMAGE="$old_image" SERVICE_VERSION="${old_image##*:}" docker compose -f "$COMPOSE_FILE" up -d --no-deps "$SERVICE"
    fi
}

attempt=1
until docker pull "$IMAGE"; do
    [ "$attempt" -lt "$PULL_ATTEMPTS" ] || exit 1
    sleep $((attempt * 5))
    attempt=$((attempt + 1))
done

# 部署前准备 Nacos 配置（garage 连接从 Nacos garage 节点读取）；已有配置只校验，不覆盖人工修改。
script_dir=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
docker run --rm --network host --env-file .env \
    -v "$script_dir/bootstrap-nacos-config.cjs:/app/bootstrap-nacos-config.cjs:ro" \
    -w /app node:22-alpine node bootstrap-nacos-config.cjs

# 旧 Observe 服务已下线并改造成 Storage；同机同名端口 5100 会被旧容器占用，首次部署前先停止旧容器。
if docker inspect chat-web-observe-service >/dev/null 2>&1; then
    echo 'Stopping legacy chat-web-observe-service container'
    docker rm -f chat-web-observe-service >/dev/null 2>&1 || true
fi

# 先以临时的单库账号执行共享包提供的增量 SQL，确保新镜像启动时实体结构已经就绪。
# Nacos 数据库账号若已是 Storage 单库账号则直接执行；否则创建仅能访问 Storage 数据库的临时账号，迁移结束后立即回收。
if ! docker run --rm --network "$network" --env-file .env --entrypoint node "$IMAGE" dist/cli/apply-schema-bootstrap.js; then
    echo "Storage 数据库 Schema 更新失败，保留当前运行版本。" >&2
    exit 1
fi

if ! compose up -d --no-deps "$SERVICE"; then
    rollback
    exit 1
fi

elapsed=0
while [ "$elapsed" -lt "$HEALTH_TIMEOUT" ]; do
    state=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$CONTAINER" 2>/dev/null || true)
    case "$state" in
        healthy)
            if ! docker exec "$CONTAINER" node -e "require('http').get('http://127.0.0.1:5100/health', response => process.exit(response.statusCode === 200 ? 0 : 1)).on('error', () => process.exit(1))"; then
                echo "Storage health endpoint failed after the container became healthy." >&2
                rollback
                exit 1
            fi
            echo "Deployment succeeded: $IMAGE"
            exit 0
            ;;
        exited|dead|unhealthy)
            rollback
            exit 1
            ;;
    esac
    sleep 3
    elapsed=$((elapsed + 3))
done

rollback
exit 1
