'use strict'

/** 部署前准备 Observe Nacos 配置。已有配置只校验，不覆盖人工修改；Observe 只走 TCP，不追加网关路由。 */

function required(name, environment = process.env) {
    const value = environment[name]
    if (typeof value !== 'string' || !value.trim()) throw new Error(`缺少环境变量：${name}`)
    return value.trim()
}

function scalar(value) {
    return JSON.stringify(value)
}

function getBaseUrl(environment = process.env) {
    const server = required('NACOS_SERVER', environment)
    return (/^https?:\/\//i.test(server) ? server : `http://${server}`).replace(/\/$/, '')
}

async function getNacosAccessToken(environment = process.env) {
    const username = environment.NACOS_USERNAME?.trim()
    const password = environment.NACOS_PASSWORD
    if (!username || password === undefined) return undefined
    const response = await fetch(`${getBaseUrl(environment)}/nacos/v1/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ username, password })
    })
    if (!response.ok) throw new Error(`Nacos 鉴权失败：HTTP ${response.status}`)
    const result = await response.json()
    if (typeof result.accessToken !== 'string' || !result.accessToken.trim()) throw new Error('Nacos 鉴权响应缺少 accessToken')
    return result.accessToken
}

async function configUrl(dataId, environment = process.env) {
    const parameters = new URLSearchParams({
        dataId,
        group: environment.NACOS_CONFIG_GROUP?.trim() || 'DEFAULT_GROUP',
        tenant: environment.NACOS_NAMESPACE?.trim() || 'public'
    })
    const accessToken = await getNacosAccessToken(environment)
    if (accessToken) parameters.set('accessToken', accessToken)
    return `${getBaseUrl(environment)}/nacos/v1/cs/configs?${parameters}`
}

async function readConfig(dataId, environment = process.env) {
    const response = await fetch(await configUrl(dataId, environment))
    if (response.status === 404) return undefined
    if (!response.ok) throw new Error(`读取 Nacos 配置失败：${dataId} HTTP ${response.status}`)
    const content = await response.text()
    return content.trim() ? content.replace(/\r\n?/g, '\n') : undefined
}

async function writeConfig(dataId, content, environment = process.env) {
    const response = await fetch(await configUrl(dataId, environment), {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ content })
    })
    if (!response.ok) throw new Error(`写入 Nacos 配置失败：${dataId} HTTP ${response.status}`)
}

function topLevelBlock(content, name) {
    const lines = content.replace(/\r\n?/g, '\n').split('\n')
    const start = lines.findIndex(line => line === `${name}:`)
    if (start < 0) return undefined
    let end = lines.findIndex((line, index) => index > start && line.trim() && !line.startsWith(' ') && !line.startsWith('#'))
    if (end < 0) end = lines.length
    return lines.slice(start, end).join('\n').trimEnd()
}

function createObserveConfig(source, environment = process.env) {
    const gateway = topLevelBlock(source, 'gateway')
    const rabbitmq = topLevelBlock(source, 'rabbitmq')
    const redis = topLevelBlock(source, 'redis')
    if (!gateway || !rabbitmq) throw new Error('来源 Nacos 配置缺少 gateway 或 rabbitmq，无法生成 Observe 配置')
    if (!/vhost:\s*"?\/chat-sms"?/.test(rabbitmq)) throw new Error('来源 RabbitMQ 配置 vhost 必须为 /chat-sms')
    return `# 服务监听配置。
server:
  # 容器内 HTTP 监听端口：健康检查和 Swagger。
  port: 5100

# TCP 监听配置：Dispatch 通过 Docker 网络调用 chat-web-observe-service:5101。
tcp:
  host: "0.0.0.0"
  port: 5101

# 模拟发送参数：设备耗时区间（毫秒）和随机失败比例（0-1）；修改后立即生效。
simulate:
  delayMin: 100
  delayMax: 500
  failureRate: 0

# 端口发送队列：每个端口最多排队的短信数，超过时 Dispatch 换端口提交。
queue:
  maxSize: 100

# 发送驱动：端口轮到本条短信后，由谁决定成败与回执。三者共用端口队列、sendInterval 和台账，SIMBANK 链路不变。
# simulated=本地随机（旧行为）；porth=提交 Porth 由外部回调产生终态；script=按剧本产生终态。
# channels 可按通道别名灰度覆盖，例如只让 OTP 通道走 porth，其余通道仍走本地模拟。
# script.delays 必须落在已声明的 1-30 秒整秒梯度内；none 表示永不回执，用于验证超时对账。
sender:
  default: simulated
  channels: {}
  script:
    outcomes:
      delivered: 90
      failed: 8
      none: 2
    delays:
      - weight: 80
        minMs: 1000
        maxMs: 3000
      - weight: 15
        minMs: 10000
        maxMs: 30000
      - weight: 5
        minMs: 30000
        maxMs: 30000

# Porth 模拟回执：sender 选择 porth 时使用；旧的「只开 porth.enabled」方式仍然兼容。
# callbackUrl 必须是 Porth 容器可访问的 Observe HTTP 地址，不能写 127.0.0.1。
# api=kannel：经 Kannel 兼容接口提交，dlr-url 回调带回回执正文里的失败原因；api=rest：旧接口，只带回终态，用于回滚。
# 未写 api 时按 rest 处理。statusUrl 是 REST 状态查询地址，kannel 模式下对账补查用，不带消息ID。
porth:
  enabled: false
  api: kannel
  url: http://porth:13013/cgi-bin/sendsms
  callbackUrl: http://chat-web-observe-service:5100/porth/webhook
  statusUrl: http://porth:8080/api/v1/sms/status
  timeout: 5000

# 服务间调用与网关身份上下文验签配置；从现有服务复制，必须与 Gateway 保持一致。
# gateway.hooks.simbank 是绝对地址时直连 Hooks 容器：回执突发时不必每次经网关查 Nacos 实例，避免 3s 超时。
# 外部设备回执仍走网关 /api/observe/simbank/webhook，两条路径互不冲突。
${withSimbankWebhook(gateway)}

# 成功回执先写入 /chat-sms 的延迟队列，到期后由 Observe 推送到 Hooks；账号从 Dispatch 复制。
${withPrefetchTen(rabbitmq)}

# 台账外置用的 Redis 连接：复用其他服务的 redis 节点，但固定使用 Observe 自己的逻辑库 8。
${withObserveRedis(redis)}

# 设备侧去重台账：enabled=true 时按 msgId 在 Redis 原子领取，跨重启、跨实例不重复发送；关闭时只用进程内台账。
ledger:
  redis:
    enabled: false
    ttlSeconds: 172800
    keyPrefix: "chat-web-observe:ledger:"

# Observe 只读 SRM 设备短信记录、设备和端口；账号只授权这三张表的 SELECT。
database:
  chat-web-srm:
    host: ${scalar(environment.OBSERVE_MYSQL_HOST?.trim() || 'mysql')}
    port: ${Number(environment.OBSERVE_MYSQL_PORT || 3306)}
    database: "chat-web-srm"
    username: ${scalar(required('OBSERVE_MYSQL_USERNAME', environment))}
    password: ${scalar(required('OBSERVE_MYSQL_PASSWORD', environment))}
    charset: "utf8mb4"
    timezone: "+08:00"
`
}

function withPrefetchTen(rabbitmq) {
    if (/^\s+prefetch:/m.test(rabbitmq)) return rabbitmq.replace(/prefetch:\s*\d+/, 'prefetch: 10')
    return `${rabbitmq.trimEnd()}` + "\n  prefetch: 10"
}

function withObserveRedis(redis) {
    let block = redis ?? 'redis:\n  host: chat-web-redis'
    if (!/^\s+port:/m.test(block)) block += '\n  port: 6379'
    if (/^\s+database:/m.test(block)) block = block.replace(/^\s+database:.*$/m, '  database: 8')
    else block += '\n  database: 8'
    return block
}

function withSimbankWebhook(gateway) {
    if (/^\s+hooks:/m.test(gateway) && /simbank:/.test(gateway)) return gateway
    return `${gateway.trimEnd()}\n  hooks:\n    simbank: http://chat-web-hooks-service:5110/simbank/webhook\n`
}

function validateObserveConfig(content) {
    if (!/^\s+port:\s*5100\s*$/m.test(content)) throw new Error('Observe Nacos 配置缺少 server.port: 5100')
    if (!/^tcp:/m.test(content) || !/^\s+port:\s*5101\s*$/m.test(content)) throw new Error('Observe Nacos 配置缺少 tcp.port: 5101')
    if (!content.includes('chat-web-srm:')) throw new Error('Observe Nacos 配置缺少 database.chat-web-srm')
    if (!/^rabbitmq:/m.test(content) || !content.includes('/chat-sms')) throw new Error('Observe Nacos 配置缺少 rabbitmq（vhost /chat-sms）')
    if (!/prefetch:\s*10\b/.test(content)) throw new Error('Observe RabbitMQ prefetch 必须为 10')
    if (!content.includes('service_token:') || !content.includes('secret:')) throw new Error('Observe Nacos 配置缺少网关凭据')
    return content
}

async function ensureObserveConfig(environment = process.env) {
    const dataId = environment.NACOS_CONFIG_DATA_ID?.trim() || 'chat-web-observe-service.yaml'
    const existing = await readConfig(dataId, environment)
    if (existing) {
        validateObserveConfig(existing)
        return false
    }
    const source = await readConfig('chat-web-srm-service.yaml', environment)
    if (!source) throw new Error('未找到 chat-web-srm-service.yaml，无法复制网关配置')
    await writeConfig(dataId, validateObserveConfig(createObserveConfig(source, environment)), environment)
    return true
}

async function main() {
    const created = await ensureObserveConfig()
    process.stdout.write(created ? 'Observe Nacos 配置已创建\n' : 'Observe Nacos 配置已存在且校验通过\n')
}

if (require.main === module) {
    main().catch(error => {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
        process.exitCode = 1
    })
}

module.exports = { createObserveConfig, validateObserveConfig }
