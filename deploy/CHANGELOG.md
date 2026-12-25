# Storage 部署变更记录

## 2026-12-25（更新）：对象元数据增加 id

- 变更内容：`StorageObjectResponseDto` / 对象元数据增加 `id`（对象键末尾一段）；`uploadStorageBuffer` 改为按 `directory` 由调用方拼键后直传并签临时下载地址，`id` 即返回的文件 ID。依赖 `@wlisfes/chat-web-base-schema` 升级 1.7.58。
- 验证命令：`yarn test`（11 项）。

## 2026-12-25（更新）：废弃 Base64 中转上传

- 变更内容：移除 `/storage/object/put` 与 `/feign/storage/object/put` 中转端点及 `STORAGE_MAX_UPLOAD_BYTES`；上传统一走共享包封装方法 `uploadStorageBuffer`（内部 `presign/upload` + 直传 Garage）。`main.ts` 请求体限制恢复默认。依赖 `@wlisfes/chat-web-base-schema` 升级 1.7.57。
- 验证命令：`yarn test`（10 项）。

## 2026-12-25（更新）：放宽中转上传请求体限制

- 变更内容：`main.ts` 将 JSON/urlencoded 请求体限制由默认 100KB 放宽到 50MB，修复 Base64 中转上传触发 `413 PayloadTooLargeError`。Base64 中转仍限 20MB 文件（编码后约 28MB）；大文件推荐使用 `/storage/presign/upload` 预签名直传 Garage（SMS 号码文件已切换）。

## 2026-12-25：由 Observe 改造为存储服务

- 影响机器：`chat-home-server`，Compose 项目 `chat-web-service`。
- 变更内容：仓库由 `chat-web-observe-service` 改名为 `chat-web-storage-service`，并改造为统一对象存储服务：移除 Observe TCP 5101、RabbitMQ 延迟队列、Redis 台账与 SRM 只读数据库；新增与 Garage S3 交互的 Storage 模块（对象上传/下载/删除/存在性检查/列表/预签名），通过网关 `/feign/storage/*` 向其他服务提供 Feign 接口。SMS 号码文件上传同步迁移到 Storage Feign。
- 依赖：包含 Storage Feign 契约的 `@wlisfes/chat-web-base-schema`（≥1.7.56）。
- 机器侧操作：首次部署前需在 Nacos 创建 `chat-web-storage-service.yaml`（含 `gateway` 与 `garage` 节点，`bootstrap-nacos-config.cjs` 会从 SMS/Skyline 配置复制生成）；Gateway 路由需补充 `/feign/storage`；部署目录迁到 `/opt/chat-web-storage-service`；旧 `chat-web-observe-service` 容器、部署目录与 observe 只读数据库账号可下线清理。
- 验证命令：`yarn test`；`docker exec chat-web-storage-service node -e "require('http').get('http://127.0.0.1:5100/health', r => process.exit(r.statusCode === 200 ? 0 : 1))"`；SMS 上传号码文件走 `/feign/storage/object/put` 后 Garage 出现对应对象。
- 回滚方法：回滚到旧 `chat-web-observe-service` 镜像与部署目录；SMS 回退到使用 `@aws-sdk/client-s3` 直连 Garage 的版本。
