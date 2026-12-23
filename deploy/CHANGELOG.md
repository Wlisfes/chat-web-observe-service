# Observe 部署变更记录

## 2026-12-23：限制容器 CPU 与内存

- 影响机器：`chat-home-server`，Compose 项目 `chat-web-service`。
- 关联版本：仅部署配置变更，业务镜像和 `package.json` 版本不变。
- 变更内容：`deploy/compose.yml` 为 `chat-web-observe-service` 增加 `mem_limit: 512m`、`memswap_limit: 512m`、`cpus: '0.50'`，限制容器 CPU 和内存峰值，并将交换空间上限与物理内存上限设为一致。
- 机器侧操作：已同步 `/opt/chat-web-observe-service/compose.yml`，并通过 `docker update` 将相同限制即时应用到运行中的容器，无需重启或重建。
- GitHub Actions 同步：更新 `.github/workflows/deployment-files.b64` 中的 `compose.yml` 快照，确保流水线发布同一组资源限制。
- 验证命令：`docker inspect chat-web-observe-service` 的 `HostConfig.NanoCpus`、`Memory`、`MemorySwap` 与 Compose 一致；容器健康状态为 `healthy`，`/health/live` 返回 200。
- 回滚方法：删除上述三项资源限制并同步部署目录，执行 `docker compose -f /opt/chat-web-observe-service/compose.yml up -d --no-deps` 重建容器。

## 2026-12-20：下线 Porth，全量回退到本地模拟

- 变更内容：删除 `observe.porth*.ts`、Porth 回执入口、对账任务与相关测试；`sender` 驱动只剩 `simulated` 与 `script`；删除 `deploy/porth*` 编排与模板；Nacos 配置模板移除 `porth` 节点。
- 原因：Porth 的 REST/对账路径无法带回真实失败原因，故障演练价值不抵 4 容器 + Postgres 的运维成本。
- 机器侧操作：`docker compose -f porth.compose.yml down -v` 卸载容器与数据卷；线上 Nacos 移除 `porth` 节点并恢复 `sender.channels: {}`。
- 验证命令：`yarn build`、`yarn test`、`node tools/check-no404.cjs`；冒烟发送后 Observe 日志无 Porth 相关记录。

## 2026-12-20：Porth 改走 Kannel 兼容接口，回执带回真实失败原因

- 变更内容：Observe 提交 Porth 由 REST `/api/v1/sms/send` 改为 Kannel 兼容接口 `POST /cgi-bin/sendsms`（`X-Kannel-*` 请求头，`dlr-mask=19`），终态由 `dlr-url` 以 `GET /porth/webhook` 回调 Observe。回执文案不再写死，改为解析回执正文里的 `stat` 和 `err`（`UNDELIV`、`EXPIRED`、`REJECTD`、`DELETED`，提交被拒为 `REJECTED`），未知原因保留回执原文。旧 REST 接口保留为回滚路径。
- 新增对账：Kannel 回调只重试 3 次，且消息因无回执而过期时 Porth 不回调。Observe 每 5 分钟对受理超过 1 分钟仍无终态的记录查询 `porth.statusUrl` 补推回执，待终态记录存 Redis 台账（`ledger.redis` 未启用时只存进程内）。
- 默认模拟分布：`PORTH_SMSC_STATS` 由 `DELIVRD:9 UNDELIV:1` 改为 `DELIVRD:90 UNDELIV:6 EXPIRED:2 REJECTD:1 DELETED:1`，失败率仍约 10%，失败原因分为四种。
- 机器侧操作：部署新镜像后 Nacos 行为不变（未写 `porth.api` 时按 REST 运行）。切换到 Kannel 需在 Nacos `chat-web-observe-service.yaml` 的 `porth` 节点写入 `api: kannel`、`url: http://porth:13013/cgi-bin/sendsms`、`statusUrl: http://porth:8080/api/v1/sms/status`，保存后立即生效。新默认分布在机器上重建模拟器容器后生效：`docker compose -f porth.compose.yml up -d --force-recreate smsc`。
- 验证命令：`yarn test`；发送几条短信后，发送记录的 `status_message` 出现带真实 `stat` 的文案（如"运营商回执：短信未送达（UNDELIV，err:001）"）；`docker logs --tail 200 chat-web-observe-service | grep -E 'Porth 回执已转发|Porth 对账'`。
- 回滚方法：Nacos 把 `porth.api` 改为 `rest`、`porth.url` 改为 `http://porth:8080/api/v1/sms/send`，立即回到旧接口；或回退 Observe 镜像。

## 2026-12-20：Porth 容器侧参数外置为环境变量

- 变更内容：`porth.compose.yml` 的 `smsc.command` 改用 Compose 变量插值，`PORTH_SMSC_STATS`（可重复的 `--stat`）、`PORTH_RECEIPT_DELAY` 可直接注入；`porth.config.toml.tpl` + 幂等渲染脚本 `bootstrap-porth-config.sh` 支持 `PORTH_CALLBACK_RETRY_MINUTES`、`PORTH_DELIVERY_WORKER_COUNT`、`PORTH_DLR_TIMEOUT_HOURS`、`PORTH_RETENTION_DAYS`。新增 `porth.env.example`。不设置任何变量时生成结果与部署基线完全一致。
- 原因：Porth 是第三方镜像，`load_settings` 只读 TOML（`tomllib.load`），不做环境变量插值或覆盖，所以容器侧参数不放 Nacos；业务侧 `porth.*` / `sender.*` 仍在 Nacos 且热更新。
- 机器侧操作：部署前先跑 `./bootstrap-porth-config.sh`；改容器侧变量后 `docker compose -f porth.compose.yml up -d --force-recreate porth smsc`。`PORTH_SMSC_STATS` 用 `${VAR-default}` 语义，不设置走默认 10% 失败、显式设空字符串才全部送达。
- 验证命令：`docker compose -f porth.compose.yml config --format json` 看 `smsc.command` 展开；`grep callback_retry_minutes porth.config.toml` 看渲染值；`docker compose -f porth.compose.yml up -d` 后从 Observe 容器 `GET http://porth:8080/ready` 应返回 200。
- 回滚方法：删除 `PORTH_*` 环境变量并重跑渲染脚本，恢复默认基线；`porth.config.toml` 仍是可直接挂载的完整配置。

## 2026-10-30：延迟回执改为已送达状态

- 变更内容：发送成功仍立即推送 `success`。延迟队列中的回执改为 `sendStatus=delivered`，到期后由 Hooks 写成已送达。此前只改了路由键，消息体仍是 `success`，所以不会产生已送达数据。
- 机器侧操作：仍需 Nacos `chat-web-observe-service.yaml` 包含 `rabbitmq`（vhost `/chat-sms`，`prefetch: 10`）。已写成 success 的历史记录不会自动补成 delivered。
- 验证命令：`yarn test`；发送成功后 1-30 秒，发送记录 `send_status` 变为 `delivered`。
- 回滚方法：回退 Observe 镜像；已写入的已送达状态保留。

## 2026-10-30：成功回执改为 MQ 延迟队列

- 变更内容：路由键从 `observe.receipt` 改为 `observe.delivered`。成功回执不再由消费者等待，而是进入按整秒划分的 TTL 延迟队列，到期后死信投递到 `chat.observe.delivered`，消费者立即推送 Hooks。推送失败重新进入延迟队列，最多 5 次，耗尽后进入 `chat.observe.delivered.dead`。
- 机器侧操作：无需改 Nacos。若环境里已有旧队列 `chat.observe.receipt`，部署后不再消费，确认无积压后可删除。
- 验证命令：`yarn test`；发送成功后日志出现“成功回执已进入延迟队列”，1-30 秒后出现“送达回执已推送到 Hooks”。
- 回滚方法：回退 Observe 镜像；新延迟队列中的未到期消息不会被旧消费者处理。

## 2026-10-30：成功回执延迟 1-30 秒推送

- 变更内容：Observe 新增 RabbitMQ 成功回执队列 `chat.observe.receipt`，发送成功后先入队；消费者随机等待 1-30 秒再推送到 Hooks `/observe/simbank/webhook`。推送失败最多重试 5 次，耗尽后进入死信 `chat.observe.receipt.dead`。
- 机器侧操作：Observe Nacos 增加 `rabbitmq`（复用 Dispatch 的 `/chat-sms` 账号）并设置 `prefetch: 10`；无需修改 Hooks 或 Dispatch。
- 验证命令：`yarn test`；发送成功后日志出现“成功回执已入队列”，1-30 秒后出现“延迟回执已推送到 Hooks”。
- 回滚方法：回退 Observe 镜像并删除 Nacos `rabbitmq` 节点；队列消息保留，可在恢复后继续消费。

## 2026-10-27：新增模拟发送服务

- 影响机器：`chat-home-server`。
- 变更内容：新增 `chat-web-observe-service` 容器，HTTP `5100`、TCP `5101`；Dispatch 通过 TCP 调用 `observe.ping` 检查连通性。
- 机器侧操作：创建数据库账号 `chat_web_observe_service`，只读 `chat-web-srm` 的 `tb_srm_simbank_message`、`tb_srm_simbank`、`tb_srm_simbank_port`；创建 Nacos `chat-web-observe-service.yaml`；Dispatch 的 Nacos 增加 `observe` 节点。
- 验证命令：`yarn test`；部署后容器 `/health` 返回 200，Dispatch 日志出现 `Observe TCP 已连通`。
- 回滚方法：停止并删除 `chat-web-observe-service` 容器；Dispatch 连接失败只记录告警，不影响启动。

## 2026-10-27：新增模拟发送接口

- 变更内容：新增 TCP 消息 `observe.sms.submit`。Observe 按 Dispatch 提交的发送记录、设备、端口主键读取 SRM 库，校验设备在线启用、端口启用插卡激活在线后模拟设备耗时并返回结果；Dispatch 把结果写回发送记录。
- 机器侧操作：Nacos `chat-web-observe-service.yaml` 增加 `simulate` 节点（`delayMin`、`delayMax`、`failureRate`），修改后立即生效。
- 回滚方法：回退 Observe 与 Dispatch 镜像；已写回的发送结果保留。

## 2026-10-28：按端口排队发送、异步回执

- 变更内容：新增 TCP 消息 `observe.sms.enqueue`：校验发送条件后进入端口发送队列立即返回受理结果；每个端口串行发送，相邻两条间隔通道 `sendInterval`；端口队列已满返回 `PORT_BUSY`。发送完成后 HTTP 推送回执到 Hooks（HMAC 签名，失败退避重试），Observe 不写库。`observe.sms.query` 立即返回 `queued`、`sending`、`settled` 状态。旧的同步 `observe.sms.submit` 保留兼容。
- 机器侧操作：Nacos `chat-web-observe-service.yaml` 增加 `hooks.url: http://chat-web-hooks-service:5110/observe/receipt`、`hooks.secret`（与 Hooks `simbank.secret` 一致），可选 `queue.maxSize`（默认 100）。修改后立即生效。
- 回滚方法：回退 Observe 镜像前先回退 Dispatch。

### 本机部署网络边界

- GitHub 托管任务负责源码检出、验证、镜像构建和部署文件编码，构建状态保留在 GitHub Actions。
- `chat-home-server` 自托管部署任务禁止使用 `actions/checkout`，也不得从 `codeload.github.com` 下载源码或 Action。
- 本机部署任务只接收 GitHub 构建任务输出的镜像引用和部署文件内容，然后从 GHCR 拉取镜像并执行本机 Docker 部署。
- 本机任务权限固定为 `contents: none`、`packages: read`，避免 Actions 为读取仓库隐式准备源码。
