# Observe 服务运行手册

## 运行基线

| 项目                   | 基线                                                         |
| ---------------------- | ------------------------------------------------------------ |
| 容器                   | `chat-web-observe-service`                                   |
| HTTP 端口              | `5100`（主机只绑定 `127.0.0.1`，用于健康检查和 Swagger）     |
| TCP 端口               | `5101`（不映射到主机，Dispatch 经 Docker 网络访问）          |
| Nacos Data ID / 服务名 | `chat-web-observe-service.yaml` / `chat-web-observe-service` |
| 数据库配置键           | `database.chat-web-srm`（只读）                              |
| 数据库账号             | `chat_web_observe_service`                                   |
| RabbitMQ               | `/chat-sms`，账号复用 Dispatch                              |
| 部署目录               | `/opt/chat-web-observe-service`                              |

## 首次部署前准备

1. 部署主机已存在外部网络 `chat-web-infrastructure`、MySQL 容器 `chat-web-mysql`，以及 Finance 或 Gateway 的 `.env` 可供继承 Nacos 连接参数。
2. 仓库已注册带 `chat-home-server` 标签的自托管 Runner。
3. 部署时 `bootstrap-database.sh` 创建 `chat_web_observe_service` 并授予 `chat-web-srm` 中 `tb_srm_simbank_message`、`tb_srm_simbank`、`tb_srm_simbank_port` 的 `SELECT`；`bootstrap-nacos-config.cjs` 在 Nacos 缺少配置时创建，已有配置只校验。

## 流水线

推送 `main` 或手动触发 `workflow_dispatch` 后执行：

1. GitHub Hosted Runner 安装依赖、格式检查、构建并运行测试。
2. 构建 `ghcr.io/wlisfes/chat-web-observe-service:<Git SHA>` 镜像并推送 GHCR。
3. `chat-home-server` 自托管 Runner 拉取镜像，执行 `deploy/deploy.sh`，等待容器健康后检查 `/health` 和 TCP `5101`。

## 验证

```sh
docker exec chat-web-observe-service node -e "require('http').get('http://127.0.0.1:5100/health', r => process.exit(r.statusCode === 200 ? 0 : 1))"
docker logs --tail 50 chat-web-dispatch-service | grep 'Observe TCP'
```

Dispatch 启动后会调用一次 `observe.ping`，日志出现 `Observe TCP 已连通` 表示链路正常。

RabbitMQ 延迟队列验证：成功回执进入 `chat.observe.delivered.delay.*`，到期后投递到 `observe.delivered`，消费者不再等待。

```sh
docker logs --tail 100 chat-web-observe-service | grep '成功回执已进入延迟队列'
docker logs --tail 100 chat-web-observe-service | grep '送达回执已推送到 Hooks'
```

## Porth 模拟回执

Porth 只替代 Observe 里"随机造结果"那一段，端口队列、Hooks、Charge 不变。由 Nacos `porth.enabled` 切换，修改后立即生效。

Observe 经 Porth 的 Kannel 兼容接口（`/cgi-bin/sendsms`）提交短信，终态由 `dlr-url` 回调 Observe 的 `GET /porth/webhook`，**带回回执正文里的失败原因**（`stat`、`err`），不再使用写死的文案。旧的 REST 接口保留为回滚路径（Nacos `porth.api: rest`），它只带回终态、不带原因。

| 项目           | 基线                                                                     |
| -------------- | ------------------------------------------------------------------------ |
| compose 项目   | `chat-web-porth`（独立于 `chat-web-service`，`deploy.sh` 不会触碰）       |
| 编排 / 配置    | `deploy/porth.compose.yml` / `deploy/porth.config.toml`（由模板渲染）      |
| 容器           | `porth`、`chat-web-porth-smsc`、`chat-web-porth-postgres`、`chat-web-porth-migrate` |
| 提交地址       | `http://porth:13013/cgi-bin/sendsms`（Kannel 兼容接口，容器网络内访问）    |
| 状态查询地址   | `http://porth:8080/api/v1/sms/status/{message_id}`（对账补查）           |
| 回调地址       | `http://chat-web-observe-service:5100/porth/webhook`                      |
| 主机端口       | 不映射；8080 已被 `chat-web-dozzle` 占用，且多网络容器主机端口发布不稳定  |
| 模拟失败率     | `PORTH_SMSC_STATS`（默认约 10%，按 UNDELIV 6 : EXPIRED 2 : REJECTD 1 : DELETED 1 分布） |
| 回执延迟       | `PORTH_RECEIPT_DELAY`（默认 1.0 秒）                                      |
| 回调重试       | Kannel 回调固定重试 3 次（约 3 秒内）；漏掉的由 Observe 每 5 分钟对账补齐 |
| REST 回调窗口  | `PORTH_CALLBACK_RETRY_MINUTES`（默认 30 分钟，仅 `porth.api: rest` 生效）  |

### 配置分层

Porth 是第三方镜像，只读 `/opt/porth/config/config.toml`，**不支持环境变量覆盖或 TOML 插值**；因此容器侧参数不能放 Nacos，只能由部署时注入并重建容器。

| 层级 | 参数 | 位置 | 生效方式 |
| ---- | ---- | ---- | -------- |
| Nacos（业务侧） | `porth.enabled`、`porth.api`、`porth.url`、`porth.callbackUrl`、`porth.statusUrl`、`porth.timeout` | `chat-web-observe-service.yaml` 的 `porth` 节点 | **热更新**，Observe 每次读取最新配置 |
| Nacos（发送驱动） | `sender.default`、`sender.channels`、`sender.script.outcomes/delays` | 同上 `sender` 节点 | **热更新**，可按通道灰度 |
| 容器（compose 插值） | `PORTH_SMSC_STATS`、`PORTH_RECEIPT_DELAY` | `porth.compose.yml` 的 `smsc.command` | 需 `up -d --force-recreate smsc` |
| 容器（渲染 TOML） | `PORTH_CALLBACK_RETRY_MINUTES`、`PORTH_DELIVERY_WORKER_COUNT`、`PORTH_DLR_TIMEOUT_HOURS`、`PORTH_RETENTION_DAYS` | `porth.config.toml.tpl` → `porth.config.toml` | 先跑渲染脚本，再 `up -d --force-recreate porth` |
| 代码常量（不外置） | `dlr-mask=19`、对账间隔 5 分钟、最短受理 1 分钟、单批 200 条、回执文案 | `observe.porth.ts` | 需改代码并重新构建镜像 |
| 固定（不外置） | DB/SMSC 账号密码、端口、镜像 tag、网络别名 | `porth.compose.yml` / 模板 | 需改文件 |

变量清单、默认值和取值示例见 `deploy/porth.env.example`。

### 部署

```sh
cd /opt/chat-web-observe-service/deploy
./bootstrap-porth-config.sh                  # 幂等渲染 porth.config.toml，不传变量即基线值
docker compose -f porth.compose.yml up -d
docker compose -f porth.compose.yml ps -a    # migrate 应为 Exited (0)
```

需要覆盖默认值时，把 `porth.env.example` 复制成 `.env` 并修改，然后**同一组变量同时供渲染脚本与 compose 使用**：

```sh
cp porth.env.example .env      # 按需修改；值含空格时要加引号，便于 source 与 --env-file 都正确解析
set -a; . ./.env; set +a
./bootstrap-porth-config.sh
docker compose -f porth.compose.yml up -d --force-recreate porth smsc
# 或只给 compose 指定：docker compose --env-file .env -f porth.compose.yml config
```

`PORTH_SMSC_STATS` 用 `${VAR-default}` 语义：**不设置该变量**走默认的约 10% 送达失败，**显式设为空字符串**（`PORTH_SMSC_STATS=""`）才是全部送达；`PORTH_RECEIPT_DELAY` 用 `${VAR:-default}`，空值回退 1.0 秒。

渲染脚本会校验整数参数为正整数、拒绝未替换的占位符，并在内容未变化时保持 `porth.config.toml` 不动；`porth.config.toml.tpl` 是模板，**不要直接挂载到容器**（占位标记不是合法 TOML 值）。

编排自带 Postgres、一次性 alembic 迁移、模拟 SMSC 和 Porth；镜像 `ghcr.io/codcod/porth:latest` 拉不下来时需自行构建该镜像。`porth` 容器同时加入 `chat-web-porth_porth` 和 `chat-web-infrastructure`，只有后者对业务服务可见。

### 验证

不映射主机端口，从同网络的 Observe 容器发起（已验证可用）：

```sh
# 1. 就绪
docker exec chat-web-observe-service node -e "require('http').get('http://porth:8080/ready',r=>{console.log(r.statusCode);r.resume()})"

# 2. 经 Kannel 兼容接口提交一条短信（模拟 Observe 的提交形态；%d 等转义码由 Porth 回调时替换）
docker exec chat-web-observe-service node -e "
const http=require('http');
const dlr='http://chat-web-observe-service:5100/porth/webhook?msgId=smoke-001&msgKeyId=1&simbankKeyId=1&portKeyId=1&type=%d&text=%A&id=%F&porthId=%I&ts=%T';
const r=http.request('http://porth:13013/cgi-bin/sendsms',{method:'POST',headers:{'content-type':'text/plain; charset=UTF-8','x-kannel-from':'ACME','x-kannel-to':'8613900000000','x-kannel-dlr-url':dlr,'x-kannel-dlr-mask':'19'}},res=>{let d='';res.on('data',c=>d+=c);res.on('end',()=>console.log(res.statusCode,d))});r.end('smoke')"

# 3. 约 1 秒后查终态，并确认回调到达 Observe
docker exec chat-web-observe-service node -e "require('http').get('http://porth:8080/api/v1/sms/status/<message_id>',r=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>console.log(r.statusCode,d))})"
docker logs --tail 50 porth | grep -E 'sent through SMSC|delivered \(receipt\)'
docker logs --tail 50 chat-web-observe-service | grep 'Porth 回执已转发到 Hooks'
```

Kannel 回调是 `GET /porth/webhook`，query 里带 Observe 写入的定位参数（`msgId`、`msgKeyId`、`simbankKeyId`、`portKeyId`）和 Porth 替换后的转义码：`type`（`%d`：1 送达、2 未送达、16 提交被短信中心拒绝）、`text`（`%A` 回执正文）、`id`（`%F`）、`porthId`（`%I`）、`ts`（`%T`）。成败取 `type`，原因取 `text` 里的 `stat` 和 `err`：

| `stat`              | sendStatus | statusCode | statusMessage                                             |
| ------------------- | ---------- | ---------- | --------------------------------------------------------- |
| DELIVRD             | delivered  | DELIVERED  | 运营商回执：短信已送达（DELIVERED，err:000）               |
| UNDELIV             | failed     | UNDELIV    | 运营商回执：短信未送达（UNDELIV，err:001）                 |
| EXPIRED             | failed     | EXPIRED    | 运营商回执：消息已过期，未在有效期内送达（EXPIRED，err:001） |
| REJECTD             | failed     | REJECTD    | 运营商回执：短信被短信中心拒绝（REJECTD，err:001）          |
| DELETED             | failed     | DELETED    | 运营商回执：短信已被删除（DELETED，err:001）                |
| （无正文，type=16） | failed     | REJECTED   | 运营商回执：短信提交被短信中心拒绝（REJECTD）               |
| 其他                | failed     | FAILED     | 运营商回执：短信未送达（回执原文）                           |

模拟器对所有失败都写 `err:001`，所以 `err` 目前是固定值；`stat` 是模拟器真实抽到的结果。**不推 `success`**，因为 Hooks 的 `failed` 只能覆盖 `submitted`。

### 对账

Kannel 回调只重试 3 次，且消息因一直没有回执而过期时 Porth 不会回调。Observe 把每次已受理的提交记入台账（Redis 键 `chat-web-observe:ledger:porth:pending` 与 `porth:<msgId>`，未启用 `ledger.redis` 时只存进程内），**每 5 分钟**对受理超过 1 分钟仍无终态的记录调用状态查询接口补推回执，单批最多 200 条。补查到的回执只有终态、没有原因，文案为"运营商回执：短信已送达"或"运营商回执：短信未送达"。

```sh
docker logs --tail 200 chat-web-observe-service | grep -E 'Porth 对账'
```

### 启用开关

1. 部署同时支持 `GET /porth/webhook` 和 `POST /porth/webhook` 的 Observe 镜像。此时 Nacos 未写 `porth.api`，按旧的 REST 接口运行，行为不变。
2. 在 Nacos `chat-web-observe-service.yaml` 把 `porth` 节点改为下面这样（部署脚本只校验已有配置、不覆盖人工修改），保存后立即生效，无需重启：

```yaml
porth:
  enabled: true
  api: kannel
  url: http://porth:13013/cgi-bin/sendsms
  callbackUrl: http://chat-web-observe-service:5100/porth/webhook
  statusUrl: http://porth:8080/api/v1/sms/status
  timeout: 5000
```

3. 冒烟：发几条短信，发送记录的 `status_message` 应出现上表中的真实 `stat`；Observe 日志出现 `Porth 回执已转发到 Hooks`。
4. 回滚：把 `porth.api` 改为 `rest`、`porth.url` 改为 `http://porth:8080/api/v1/sms/send`，立即回到旧接口。

### 调整与下线

- 全部送达：`PORTH_SMSC_STATS=""`（空字符串，Porth 默认全部 DELIVRD）；回执延迟用 `PORTH_RECEIPT_DELAY`（秒，浮点）。改完 `docker compose -f porth.compose.yml up -d --force-recreate smsc`，无需重启 Porth。
- 永不回执（验证超时对账）：`PORTH_SMSC_STATS="--stat none:1"`。
- 对账日志出现 `Nacos porth.statusUrl 未配置` 时补上该键，否则 kannel 模式下漏掉的回执不会补推。
- REST 回调重试窗口/投递并发/留存：`PORTH_CALLBACK_RETRY_MINUTES` 等，改完先 `./bootstrap-porth-config.sh` 再 `docker compose -f porth.compose.yml up -d --force-recreate porth`。
- 确认展开结果：`docker compose -f porth.compose.yml config --format json | jq '.services.smsc.command'`，以及 `grep callback_retry_minutes porth.config.toml`。
- 关闭链路：Nacos 把 `porth.enabled` 改回 `false`，即回退到本地随机模拟，无需停 Porth。
- 下线：`docker compose -f porth.compose.yml down` 保留 `postgres-data` 卷；加 `-v` 连模拟记录一起删除。
