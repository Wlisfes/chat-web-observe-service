# Storage 部署变更记录

## 2026-12-26（更新）：下载预签名与上传响应新增 checkUrl 在线预览地址

- 变更内容：`storage.utils.service.ts` 新增 `buildStorageCheckUrl(url)`，按 kkFileView 约定把下载地址拼成预览入口（`encodeURIComponent → Base64 → encodeURIComponent`，预览入口常量为 `https://chat-web-kkfileview.lisfes.cn/onlinePreview`）。`presign('GET', ...)` 响应新增 `checkUrl`（上传 `PUT` 预签名不返回）；`StorageService.uploadObject` 把该字段透传到 `StorageUploadObjectResponseDto.checkUrl`。共享包 `feign-storage.dto.ts` 同步新增字段，依赖 `@wlisfes/chat-web-base-schema` 升级 1.7.66。
- 机器侧操作：升级共享包版本后重新部署 storage 服务。
- 验证命令：`yarn build`、`yarn test`（24 项）；部署后调用上传/下载预签名接口，响应应同时带 `fileUrl` 与 `checkUrl`。

## 2026-12-26（更新）：file_key 缩短到 varchar(512)，修复唯一索引超长

- 变更内容：共享包 `tb_storage_file.file_key` 由 `varchar(1024)` 改为 `varchar(512)`（InnoDB utf8mb4 唯一索引上限 3072 字节，1024×4=4096 超限导致建表报 `Specified key was too long`）。`STORAGE_MAX_OBJECT_KEY_LENGTH` 同步降为 512、`STORAGE_MAX_FOLDER_LENGTH` 降为 475（对象键为 `folder/随机 UUID`，需预留 UUID 与斜杠）；对象键/前缀/目录前缀 DTO 与错误提示同步更新。依赖 `@wlisfes/chat-web-base-schema` 升级 1.7.65。
- 机器侧操作：重新部署 storage 服务（首次迁移会建 `tb_storage_file` 表）。
- 验证命令：`yarn build`、`yarn test`（23 项）、`yarn format:check`；部署后 `/health` 返回 200。

## 2026-12-26（更新）：修复部署迁移脚本无法解析 MySQL 主机名

- 变更内容：`deploy.sh` 执行 `apply-schema-bootstrap.js` 时由 `--network host` 改为 `--network "$DOCKER_NETWORK"`（从 `.env` 读取，缺省 `chat-web-infrastructure`，并校验网络存在）。host 网络无法解析 Docker 网络别名 `mysql`，导致部署报 `getaddrinfo ENOTFOUND mysql`；Nacos 配置引导脚本仍需访问公网 Nacos，保持 `--network host`。同步刷新 `.github/workflows/deployment-files.b64` 快照。
- 机器侧操作：在 Nacos `chat-web-storage-service.yaml` 补 `database.chat-web-storage` 节点（MySQL 库 `chat-web-storage`、单库账号），重新部署 storage 服务。
- 验证命令：`sh -n deploy/deploy.sh`；部署后 `docker logs chat-web-storage-service` 应出现服务启动日志，`/health` 返回 200。

## 2026-12-26（更新）：uploadObject 改为事务内先落库后上传

- 变更内容：`StorageService.uploadObject` 改用 `DataBaseService.transaction()`：在事务内先 `createRecord` 写入 `tb_storage_file`（`createRecord` 新增可选 `manager` 参数，传入时在事务管理器内写库），再 `putObject` 上传 Garage，成功才 `commitTransaction`；上传失败回滚事务，数据库不留下指向不存在对象的记录，未提交前记录对其它连接不可见。落库失败直接回滚，不会上传对象。`StorageService` 注入 `DataBaseService`（由全局 `DatabaseModule` 提供）。
- 机器侧操作：重新部署 storage 服务。
- 验证命令：`yarn test`（23 项）。

## 2026-12-26（更新）：落库失败时补偿删除已上传对象

- 变更内容：`StorageService.uploadObject` 仍按「先上传 Garage、再写 `tb_storage_file`」顺序执行；新增落库失败补偿，`createRecord` 抛错时调用 `removeObject(fileKey)` 删除刚上传的对象，补偿失败只记录错误日志并保留原始异常，避免留下无文件记录指向的孤儿对象。Garage 不参与 MySQL 事务，故用补偿删除而非数据库事务。
- 机器侧操作：重新部署 storage 服务。
- 验证命令：`yarn test`（23 项）。

## 2026-12-26（更新）：对外时间字段统一为 yyyy-MM-dd HH:mm:ss

- 变更内容：`storage.utils.service.ts` 新增 `formatStorageTime`，对象元数据 `lastModified`、预签名响应 `expiresAt`、健康检查 `timestamp` 由 ISO 8601 改为 `yyyy-MM-dd HH:mm:ss`（与响应包装 `timestamp` 格式一致）；对应 DTO 的 Swagger 描述与示例同步更新。存储/SDK 内部仍用 ISO 计算，仅对外输出格式化。
- 机器侧操作：重新部署 storage 服务。
- 验证命令：`yarn test`（21 项）；部署后查看 `/storage/presign/download` 与 `/health/ready` 的时间字段。

## 2026-12-26（更新）：服务间上传改由 Storage 上传并落库

- 变更内容：新增 `POST /feign/storage/object/upload`（Feign `httpBaseStorageUploadObject(authorization, { folder, buffer, contentType, source, createBy })`，二进制请求体，文件内容为原始字节，不走 JSON/Base64）；元数据字段由框架层自动编码后放入 `x-feign-*` 请求头，不再接收 `fileName`。服务端 `FeignController` 读取已收集的原始请求体、解码请求头拼成普通业务入参（`createBy` 缺省回退 `feign:<凭据前段>`）；`StorageService.uploadObject` 生成 `folder/随机 UUID` 对象键 → `putObject` 上传 Garage → 按内容类型生成文件名 `${fileId}${扩展名}` → `createRecord` 写 `tb_storage_file`（fileId、fileName、fileKey、fileSize、bucket、source、createBy）→ 签发临时下载地址，返回 `fileId、fileName、fileKey、fileSize、fileUrl、bucket、source`。`uploadObject` 空内容抛 400。
- 机器侧操作：升级共享包版本后重新部署 storage 服务。
- 验证命令：`yarn test`（19 项）；部署后访问 `/health/ready`。
- 回滚方法：回退共享包版本与 storage/sms 代码；旧预签名直传接口 `presign/upload` 仍保留。

## 2026-12-26：新增文件记录表

- 变更内容：新增 `database.chat-web-storage` MySQL 连接与 `tb_storage_file` 文件记录表（`file_id`、`file_name`、`file_key`、`file_size`、`bucket`、`create_by`、`create_time` 等）；`presignUpload`（Controller 与 Feign 入口）在签发上传预签名时写入文件记录，`createBy` 为网关身份 uid，服务间调用取 `feign:<凭据前段>`。新增 `src/cli/apply-schema-bootstrap.ts`，`deploy.sh` 部署前执行增量 SQL。依赖 `@wlisfes/chat-web-base-schema` 升级 1.7.60。
- 机器侧操作：在 MySQL 创建 `chat-web-storage` 库与单库账号，并在 Nacos `chat-web-storage-service*.yaml` 补 `database.chat-web-storage` 节点。
- 验证命令：`yarn test`（14 项）；部署后访问 `/health/ready`。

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

## 2026-12-26（更新）：checkUrl 的 url 参数改为「原始地址 Base64 → encodeURIComponent」

- 变更内容：`buildStorageCheckUrl` 去掉对目标地址的 encodeURIComponent 预处理，改为原始地址直接 Base64 后再 encodeURIComponent 拼进 `?url=`。原三步编码在 kkFileView 4.4.0 下会被 TrustHostFilter 把编码串里的 `%2F` 当成路径分隔符、域名解析为空并抛 NullPointerException 返回 500（实测）；直接 Base64 原始地址可正常进入 `officeweb.ftl` 的 LuckySheet 预览。`test/storage.test.cjs` 同步更新断言。
- 机器侧操作：升级 kkFileView 到 4.4.0（`chat-web-kkfileview`，`forcemeter/kkfileview:v4.4.0`），并重新部署 storage 服务使 checkUrl 生效。
- 验证命令：`yarn test`（32 项）；部署后调用 `/storage/presign/download`，用返回 `checkUrl` 打开应返回 title 为「<文件名>预览」的 LuckySheet 页面（含 `luckysheet.umd.js`）。
