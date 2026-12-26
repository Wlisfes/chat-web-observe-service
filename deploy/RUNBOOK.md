# Storage 服务运行手册

## 运行基线

| 项目                   | 基线                                                         |
| ---------------------- | ------------------------------------------------------------ |
| 容器                   | `chat-web-storage-service`                                   |
| HTTP 端口              | `5100`（主机只绑定 `127.0.0.1`，用于健康检查、Swagger 和服务间调用） |
| Nacos Data ID / 服务名 | `chat-web-storage-service.yaml` / `chat-web-storage-service` |
| Nacos 配置依赖         | `garage`（Garage S3 连接）、`gateway`（服务间调用与网关验签）、`database.chat-web-storage`（文件记录库连接） |
| 部署目录               | `/opt/chat-web-storage-service`                              |

## 首次部署前准备

1. 部署主机已存在外部网络 `chat-web-infrastructure`、Nacos 容器 `chat-web-nacos`，以及 Finance 或 Gateway 的 `.env` 可供继承 Nacos 连接参数。
2. 仓库已注册带 `chat-home-server` 标签的自托管 Runner。
3. 部署时 `bootstrap-nacos-config.cjs` 在 Nacos 缺少配置时从 SMS/Skyline 的 `garage` 节点和 `gateway` 节点复制生成；已有配置只校验。
4. 数据库 `chat-web-storage` 与单库账号需在 MySQL 预先创建，并在 Nacos 配置中补 `database.chat-web-storage` 节点。`deploy.sh` 在切换容器前运行 `dist/cli/apply-schema-bootstrap.js`，按 `chat-web-storage-mysql/sql/changes` 幂等执行增量 SQL，记录在 `tb_storage_schema_migration`；TypeORM 保持 `synchronize: false`。

## 流水线

推送 `main` 或手动触发 `workflow_dispatch` 后执行：

1. GitHub Hosted Runner 安装依赖、格式检查、构建并运行测试。
2. 构建 `ghcr.io/wlisfes/chat-web-storage-service:<Git SHA>` 镜像并推送 GHCR。
3. `chat-home-server` 自托管 Runner 拉取镜像，执行 `deploy/deploy.sh`，等待容器健康后检查 `/health`。

## 验证

```sh
docker exec chat-web-storage-service node -e "require('http').get('http://127.0.0.1:5100/health', r => process.exit(r.statusCode === 200 ? 0 : 1))"
docker logs --tail 100 chat-web-storage-service | grep 'Chat Web Storage 服务启动'
```

服务间调用通过网关 `/feign/storage/*` 暴露，由调用方服务的 Feign 客户端使用 `gateway.feign.service_token` 调用。

## 相关服务

- SMS 号码文件上传改用 `/feign/storage/object/put`（Base64 传送），对象键保持 `sms/sheet/` 前缀兼容历史文件。
- 网关 `deploy/migrate-nacos-routes.cjs` 发布时需补充 `feign-storage` 路由。
