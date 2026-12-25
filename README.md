# chat-web-storage-service

统一对象存储服务，对接 Garage S3（Docker 网络 `chat-web-garage:3900`，桶 `web`），通过 Feign 向其他内部服务提供对象存取能力。

原 `chat-web-observe-service`（模拟发送）已不再使用，仓库改为存储服务；原 observe 的 TCP 5101、RabbitMQ 延迟队列、Redis 台账与 SRM 只读数据库均已移除。

## 能力

Storage 服务只做对象存取，不做业务解析（号码 xlsx 的解析与模板生成仍在 SMS）。

| Feign 方法 | 路由（网关前缀 `/feign/storage`） | 说明 |
| --- | --- | --- |
| `uploadStorageBuffer` | （封装方法，非路由） | 上传统一入口：内部申请预签名地址后把内容直传 Garage，不经服务中转 |
| `httpBaseStorageObjectResolver` | `POST /object/resolve` | 查询对象元数据（HEAD） |
| `httpBaseStorageObjectExistResolver` | `POST /object/exist/resolve` | 检查对象是否存在 |
| `httpBaseStorageObjectDownload` | `POST /object/download` | 下载对象内容并返回 Base64 |
| `httpBaseStorageObjectDelete` | `POST /object/delete` | 删除对象（不存在也视为成功） |
| `httpBaseStorageColumnObject` | `POST /object/column` | 按前缀列出对象与子目录（分页） |
| `httpBaseStoragePresignDownload` | `POST /presign/download` | 生成下载预签名地址 |
| `httpBaseStoragePresignUpload` | `POST /presign/upload` | 生成上传预签名地址 |

对象键由调用方传入，按调用方前缀隔离（例如 SMS 号码文件为 `sms/sheet/{uuid}`）。共享包契约在 `@wlisfes/chat-web-base-schema/feign` 的 `chat-web-storage-service-feign`；上传统一调用客户端封装方法 `uploadStorageBuffer`（预签名直传），Base64 中转上传已废弃移除。

## 配置

Nacos `chat-web-storage-service.yaml` 需要 `gateway` 与 `garage` 节点：

```yaml
garage:
  endpoint: "http://chat-web-garage:3900"          # 同机 Docker 网络，不是管理端口 3903
  publicEndpoint: "https://chat-web-garage.lisfes.cn"  # 预签名公网地址（主机参与签名）
  region: "garage"
  bucket: "web"
  accessKeyId: "..."
  secretAccessKey: "..."
  forcePathStyle: true
```

缺省项回退环境变量 `GARAGE_*` 与代码默认值；访问密钥只放 Nacos 或环境变量，不写入仓库。

| 项目          | 生产（Docker）                     | 本地开发                                      |
| ------------- | --------------------------------- | --------------------------------------------- |
| HTTP 端口     | `5100`（健康检查、Swagger、服务间） | `5102`                                        |
| Nacos Data ID | `chat-web-storage-service.yaml`   | `chat-web-storage-service-development.yaml`   |

健康检查：`GET /health/live` 存活，`GET /health`、`/health/ready` 探测 Garage 桶（`ListObjectsV2` `MaxKeys=1`）。

## 相关项目

- `chat-web-sms-service`：号码文件上传改用 Storage Feign，移除了 `@aws-sdk/client-s3` 封装。
- `chat-web-gateway-service`：发布时在 `deploy/migrate-nacos-routes.cjs` 的 `FEIGN_ROUTES` 补充 `/feign/storage` 路由。
