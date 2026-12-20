# chat-web-observe-service

模拟发送服务。Dispatch 通过 TCP 异步提交（`observe.sms.enqueue`），Observe 只读 SRM 库校验发送条件后按端口排队发送（同一端口间隔通道 `sendInterval`）。Observe 不写库。

发送驱动由 Nacos `sender` 按通道别名选择，修改后立即生效，无需重启。业务上仍只有 SIMBANK 端口发送这一条链路，驱动只决定"端口轮到本条短信后，由谁产生成败与回执"。

| 驱动 | 谁决定成败 | 回执路径 | 用途 |
| --- | --- | --- | --- |
| `simulated`（默认） | `simulate.failureRate` 随机 | 成功立即推 `success`；送达进 1-30 秒 RabbitMQ 延迟队列后推 `delivered`；失败立即推 | 原有行为，零改动 |
| `porth` | Porth 模拟 SMSC | 终态回调 `POST /porth/webhook`，转成 SIMBANK 回执后推 Hooks | 外部协议栈产生的真实回执、重试、重启演练 |
| `script` | 可配权重剧本 | 只推终态：`failed` 立即、`delivered` 按分段延迟进现有延迟队列、`none` 不回执 | 可复现的回执分布、超时对账、批量模拟 |

三者共用端口队列、`sendInterval`、按 `msgId` 去重的台账和同一条 Hooks 回执链路；`porth` 与 `script` 都**不推 `success`**：Hooks 的 `failed` 只能覆盖 `submitted`，`delivered` 可从 `submitted` 写入并触发扣费。

通道别名取自发送记录 `tb_srm_simbank_message.channelAlias` 快照，不扩展 Dispatch 的 TCP 契约。`sender` 缺失时兼容旧的 `porth.enabled` 开关；配置写错会记日志并回退 `simulated`。

| 项目          | 生产（Docker）                  | 本地开发                                    |
| ------------- | ------------------------------- | ------------------------------------------- |
| HTTP 端口     | `5100`（健康检查、Swagger、Porth 回调） | `5102`                                      |
| TCP 端口      | `5101`（只在 Docker 网络内）    | `5103`                                      |
| Nacos Data ID | `chat-web-observe-service.yaml` | `chat-web-observe-service-development.yaml` |
| 数据库配置键  | `database.chat-web-srm`（只读） | 同左                                        |
| RabbitMQ      | `/chat-sms`，`observe.delivered` 延迟队列 | 同左                                        |

TCP 消息模式和请求/响应类型定义在 `@wlisfes/chat-web-base-schema/observe`，Dispatch 和 Observe 共用。

Dispatch 在 Nacos 中配置 `observe.host`、`observe.port`、`observe.timeout` 连接 Observe：Docker 内为 `chat-web-observe-service:5101`，本地开发为 `127.0.0.1:5103`。

## 启用发送驱动

1. 在部署目录先执行 `./bootstrap-porth-config.sh` 渲染配置，再执行 `docker compose -f porth.compose.yml up -d` 启动 Porth（Postgres、迁移、模拟 SMSC、Porth 四个容器），编排已接入 `chat-web-infrastructure` 网络，无需运营商。模拟 SMSC 默认约 10% 送达失败，用 `PORTH_SMSC_STATS`、`PORTH_RECEIPT_DELAY` 调整，无需改文件；变量清单见 `deploy/porth.env.example`。
2. 部署含 Porth 回调入口和发送驱动的 Observe 镜像（新增了 `POST /porth/webhook` 与 `observe.sender.ts`）；旧镜像会把回调打成 404。
3. 在**应用实际连接的 Nacos** 的 `chat-web-observe-service.yaml` 用 `sender` 选择驱动。

⚠️ 配置生效源：`NACOS_SERVER=chat-web-nacos.lisfes.cn:8848` 在容器内解析到公网地址，与本机 `chat-web-nacos` 容器（172.20.0.x）是两套。改本地容器里的配置**不会生效**；Observe 的本地快照在 `~/.node-diamond-client-cache/snapshot/config/`，可用于核对当前生效内容。远程 Nacos 需要鉴权（`POST /nacos/v1/auth/login` 取 `accessToken`，读写都要带）。配置发布后客户端长轮询热更新，约数秒到十几秒生效，无需重启；`docker restart` 不会让它改用另一套 Nacos。

```yaml
sender:
  default: simulated          # 默认仍走本地随机模拟
  channels:                   # 按通道别名灰度（别名见 tb_srm_channel.alias）
    TSK1233-SOTP-A001: porth
    TSK1233-NTFY-A001: script
  script:                     # default 或某通道设为 script 时生效
    outcomes:
      delivered: 90
      failed: 8
      none: 2                 # 永不回执，记录停在 submitted，用于验证超时对账
    delays:                   # 必须落在已声明的 1-30 秒整秒梯度内
      - { weight: 80, minMs: 1000, maxMs: 3000 }
      - { weight: 15, minMs: 10000, maxMs: 30000 }
      - { weight: 5, minMs: 30000, maxMs: 30000 }

porth:
  enabled: true               # 必须开，否则 porth 驱动回退到本地模拟
  url: http://porth:8080/api/v1/sms/send
  callbackUrl: http://chat-web-observe-service:5100/porth/webhook
  timeout: 5000
```

也可只把 `porth.enabled` 改为 `true`（不写 `sender`），效果等价于全通道走 Porth。`callbackUrl` 必须是 Porth 容器可访问的 Observe HTTP 地址，不能写 `127.0.0.1`。已有的 Nacos 配置不会被部署脚本覆盖，需要人工加节点；回退时把 `sender.channels` 清空、`default` 改回 `simulated` 即可，无需下线 Porth。

`script` 的 `delivered` 复用 `observe.delivered` 延迟队列，不需新增进程；`none` 会暴露当前"记录永远停在 `submitted`"的缺口，补对账任务时可直接用它验证。Porth 模式下提交失败会立即推 `failed`（`PORTH_REJECTED`），号码和内容取自 `tb_srm_simbank_message`，`idempotency_key` 用短信ID，`callback_url` 的 query 带上 `msgId / msgKeyId / simbankKeyId / portKeyId`。

Porth 回调重试窗口由 `PORTH_CALLBACK_RETRY_MINUTES` 控制（默认 30 分钟，经 `bootstrap-porth-config.sh` 渲染进 `deploy/porth.config.toml`）；Observe 在该窗口内返回非 2xx 时 Porth 会重试。Porth 是第三方镜像，只读 TOML、不支持环境变量覆盖，因此容器侧参数改完必须重建容器；业务侧的 `porth.*` 与 `sender.*` 在 Nacos 中改完立即生效。Observe 仍受端口串行和 `sendInterval` 限制，此模式用于让回执更真实，不提升吞吐。配置分层、部署与验证命令见 `deploy/RUNBOOK.md`。

## 台账去重外置到 Redis

进程内 `ObserveSendLedger` 上限 10 万条、Observe 重启即清空；按 100 万条/天（约 11.6 条/秒）计算，按 `msgId` 去重的有效窗口只有约 2.4 小时，超期重复提交会被当成新短信重新发送。开启外置后由 Redis 原子领取，去重窗口由 TTL 决定，与进程内存和重启无关。

```yaml
redis:                       # 复用其他服务的 Redis 节点，database 固定为 8
  host: chat-web-redis
  port: 6379
  database: 8
  password: <同其他服务>

ledger:
  redis:
    enabled: true            # 唯一开关，默认 false 时行为零变化
    ttlSeconds: 172800       # 48 小时，允许 3600-604800
    keyPrefix: "chat-web-observe:ledger:"
```

键是 `chat-web-observe:ledger:<msgId>` 的 Hash，只存 `state / accepted / admission / result` 等纯 JSON 快照；进程内 entry 仍承担 Promise 等待。领取用 Lua 保证原子：`SET NX` 语义 + TTL 续期，重复提交直接返回第一次的受理结果，Redis 不可用时自动降级到内存台账并限频告警，不阻塞发送。`observe.sms.query` 会先从 Redis 恢复记录，因此 Observe 重启后仍能查到受理和终态。

台账连接由 `ObserveRedisLedgerStore` 自建（`redis@6.2.1`），不装配共享 `RedisModule`；连接信息读 Nacos `redis` 节点，开关读 `ledger.redis`。共享包 1.7.43 的 `RedisService` 没有 `eval`/`SET NX` 封装，所以没有复用它。

## 批量模拟入口

`POST /dispatch/submit/simulate/batch`（SMS 服务，经网关 `/api/sms/dispatch/submit/simulate/batch`，需要 Bearer）：

```json
{ "count": 1000, "type": "SOTP", "batchSize": 200 }
```

`count` 1–10000，`type` 可选（不传则逐条随机 MRKT/NTFY/SOTP），`batchSize` 1–1000（默认 200）控制单批并发投递。响应返回 `count / submitted / elapsedMs`，以及前 100 个 `msgIds`（超出时 `msgIdsTruncated=true`）。批量与单条共用 `createSimulatePayload()` 和同一条 `chat.sms.submit` 链路，下游 Channel 选路、Dispatch 落库、Observe 端口队列都不变；批量时不逐条打日志，只记录一条汇总。

多批次调用即可累积到百万级；配合上面的 Redis 台账，重启后重复投递同一批 `msgId` 不会重复发送。

## 回执提交地址（百万级关键）

`gateway.hooks.simbank` 是 Observe 推送 success / delivered / failed 回执的地址，`ObserveSubmitService` 每次读取最新配置，改 Nacos 后无需重启。**默认直连 `http://chat-web-hooks-service:5110/simbank/webhook`**（绝对地址直接生效，不拼 `gateway.feign.url`）。

原因：批量压测时 200 条短信会产生约 400 次回执，若经网关 `/api/observe/simbank/webhook`，网关每次代理都要查 Nacos 实例列表，公网 Nacos 5 秒超时会让 Observe 的 `gateway.feign.timeout`（3000ms）大批超时，回执丢失或反复重试。实测 200 条批量时经网关的回执推送失败 423 次，改直连后降到 29 次，Hooks 入队失败 0；200 并发直压 Hooks 接口 p95 约 310ms。外部设备回执仍走网关 `/api/observe/simbank/webhook`，两条路径互不冲突。

需要回到统一入口时把该值改回 `http://chat-web-gateway-service:5000/api/observe/simbank/webhook` 即可（热更新）。Hooks 侧并发度由 `rabbitmq.prefetch` 控制，见 Hooks 服务 README。

## 本地启动

生产部署由 main 分支流水线构建镜像并部署到 chat-home-server，详见 `deploy/RUNBOOK.md`。
