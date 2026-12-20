# Observe 部署变更记录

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
