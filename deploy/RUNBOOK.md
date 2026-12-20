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

| 项目           | 基线                                                                     |
| -------------- | ------------------------------------------------------------------------ |
| compose 项目   | `chat-web-porth`（独立于 `chat-web-service`，`deploy.sh` 不会触碰）       |
| 编排 / 配置    | `deploy/porth.compose.yml` / `deploy/porth.config.toml`（由模板渲染）      |
| 容器           | `porth`、`chat-web-porth-smsc`、`chat-web-porth-postgres`、`chat-web-porth-migrate` |
| 业务访问地址   | `http://porth:8080`（`chat-web-infrastructure` 网络别名 `porth`）         |
| 回调地址       | `http://chat-web-observe-service:5100/porth/webhook`                      |
| 主机端口       | 不映射；8080 已被 `chat-web-dozzle` 占用，且多网络容器主机端口发布不稳定  |
| 模拟失败率     | `PORTH_SMSC_STATS`（默认约 10% UNDELIV）                                  |
| 回执延迟       | `PORTH_RECEIPT_DELAY`（默认 1.0 秒）                                      |
| 回调重试窗口   | `PORTH_CALLBACK_RETRY_MINUTES`（默认 30 分钟）                             |

### 配置分层

Porth 是第三方镜像，只读 `/opt/porth/config/config.toml`，**不支持环境变量覆盖或 TOML 插值**；因此容器侧参数不能放 Nacos，只能由部署时注入并重建容器。

| 层级 | 参数 | 位置 | 生效方式 |
| ---- | ---- | ---- | -------- |
| Nacos（业务侧） | `porth.enabled`、`porth.url`、`porth.callbackUrl`、`porth.timeout` | `chat-web-observe-service.yaml` 的 `porth` 节点 | **热更新**，Observe 每次读取最新配置 |
| Nacos（发送驱动） | `sender.default`、`sender.channels`、`sender.script.outcomes/delays` | 同上 `sender` 节点 | **热更新**，可按通道灰度 |
| 容器（compose 插值） | `PORTH_SMSC_STATS`、`PORTH_RECEIPT_DELAY` | `porth.compose.yml` 的 `smsc.command` | 需 `up -d --force-recreate smsc` |
| 容器（渲染 TOML） | `PORTH_CALLBACK_RETRY_MINUTES`、`PORTH_DELIVERY_WORKER_COUNT`、`PORTH_DLR_TIMEOUT_HOURS`、`PORTH_RETENTION_DAYS` | `porth.config.toml.tpl` → `porth.config.toml` | 先跑渲染脚本，再 `up -d --force-recreate porth` |
| 代码常量（不外置） | 幂等键长度 64、终态映射 `delivered/failed/expired`、默认超时 5000 | `observe.porth.ts` | 需改代码并重新构建镜像 |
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

`PORTH_SMSC_STATS` 用 `${VAR-default}` 语义：**不设置该变量**走默认的 10% 送达失败，**显式设为空字符串**（`PORTH_SMSC_STATS=""`）才是全部送达；`PORTH_RECEIPT_DELAY` 用 `${VAR:-default}`，空值回退 1.0 秒。

渲染脚本会校验整数参数为正整数、拒绝未替换的占位符，并在内容未变化时保持 `porth.config.toml` 不动；`porth.config.toml.tpl` 是模板，**不要直接挂载到容器**（占位标记不是合法 TOML 值）。

编排自带 Postgres、一次性 alembic 迁移、模拟 SMSC 和 Porth；镜像 `ghcr.io/codcod/porth:latest` 拉不下来时需自行构建该镜像。`porth` 容器同时加入 `chat-web-porth_porth` 和 `chat-web-infrastructure`，只有后者对业务服务可见。

### 验证

不映射主机端口，从同网络的 Observe 容器发起（已验证可用）：

```sh
# 1. 就绪
docker exec chat-web-observe-service node -e "require('http').get('http://porth:8080/ready',r=>{console.log(r.statusCode);r.resume()})"

# 2. 提交一条带 callback_url 的短信（模拟 Observe 的提交形态）
docker exec chat-web-observe-service node -e "
const body=JSON.stringify({from_number:'ACME',to_number:'8613900000000',message:'smoke',idempotency_key:'smoke-001',callback_url:'http://chat-web-observe-service:5100/porth/webhook?msgId=smoke-001&msgKeyId=1&simbankKeyId=1&portKeyId=1'});
const r=require('http').request('http://porth:8080/api/v1/sms/send',{method:'POST',headers:{'content-type':'application/json','content-length':Buffer.byteLength(body)}},res=>{let d='';res.on('data',c=>d+=c);res.on('end',()=>console.log(res.statusCode,d))});r.end(body)"

# 3. 约 1 秒后查终态，并确认回调到达 Observe
docker exec chat-web-observe-service node -e "require('http').get('http://porth:8080/api/v1/sms/status/<message_id>',r=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>console.log(r.statusCode,d))})"
docker logs --tail 50 porth | grep -E 'sent through SMSC|delivered \(receipt\)'
docker logs --tail 50 chat-web-observe-service | grep 'Porth 回执已转发到 Hooks'
```

Porth 回调体为 `{ message_id, status, occurred_at, idempotency_key }`，query 原样带回定位参数；`delivered` 转 `delivered`，`failed` / `expired` 转 `failed`。**不推 `success`**，因为 Hooks 的 `failed` 只能覆盖 `submitted`。

### 启用开关

1. 部署含 `POST /porth/webhook` 的 Observe 镜像；旧镜像会把回调打成 404，Porth 会重试到窗口结束。
2. 在 Nacos `chat-web-observe-service.yaml` 把 `porth.enabled` 改为 `true`（部署脚本只校验已有配置、不覆盖人工修改）：

```yaml
porth:
  enabled: true
  url: http://porth:8080/api/v1/sms/send
  callbackUrl: http://chat-web-observe-service:5100/porth/webhook
  timeout: 5000
```

### 调整与下线

- 全部送达：`PORTH_SMSC_STATS=""`（空字符串，Porth 默认全部 DELIVRD）；回执延迟用 `PORTH_RECEIPT_DELAY`（秒，浮点）。改完 `docker compose -f porth.compose.yml up -d --force-recreate smsc`，无需重启 Porth。
- 永不回执（验证超时对账）：`PORTH_SMSC_STATS="--stat none:1"`。
- 回调重试窗口/投递并发/留存：`PORTH_CALLBACK_RETRY_MINUTES` 等，改完先 `./bootstrap-porth-config.sh` 再 `docker compose -f porth.compose.yml up -d --force-recreate porth`。
- 确认展开结果：`docker compose -f porth.compose.yml config --format json | jq '.services.smsc.command'`，以及 `grep callback_retry_minutes porth.config.toml`。
- 关闭链路：Nacos 把 `porth.enabled` 改回 `false`，即回退到本地随机模拟，无需停 Porth。
- 下线：`docker compose -f porth.compose.yml down` 保留 `postgres-data` 卷；加 `-v` 连模拟记录一起删除。
