'use strict'

/**
 * 存储服务部署前 Nacos 配置校准。
 *
 * 存储服务只依赖 Nacos 中的 `garage`（Garage S3 连接）与 `gateway`（服务间调用与网关身份验签）节点。
 * `garage` 从现有服务配置（SMS/Skyline）复制；已有配置只校验不覆盖，避免部署过程改掉人工维护的连接参数。
 */

const DEFAULT_DATA_ID = 'chat-web-storage-service.yaml'
const DEFAULT_SERVER_PORT = 5100
const DEFAULT_PUBLIC_ENDPOINT = 'https://chat-web-garage.lisfes.cn'
/** garage 节点来源：SMS 与 Skyline 已接入 Garage 的对象存储，配置里有完整连接参数。 */
const GARAGE_SOURCE_DATA_IDS = ['chat-web-sms-service.yaml', 'chat-web-skyline-service.yaml', 'chat-web-sms-service-development.yaml']

function required(name, environment = process.env) {
    const value = environment[name]
    if (typeof value !== 'string' || !value.trim()) throw new Error(`缺少环境变量：${name}`)
    return value.trim()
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

function createStorageConfig(gateway, garage) {
    return `# 服务监听配置。
server:
  # 容器内 HTTP 监听端口：健康检查、Swagger 和服务间调用。
  port: ${DEFAULT_SERVER_PORT}

# 服务间调用与网关身份上下文验签配置；从现有服务复制，必须与 Gateway 保持一致。
${gateway}

# Garage S3 连接配置：存储服务统一对接 Garage，并向其他服务提供对象存取能力。
# endpoint 同机走 Docker 网络，publicEndpoint 用于预签名（主机参与签名，不能换成内网地址）。
${garage}
`
}

function validateStorageConfig(content) {
    const serverBlock = topLevelBlock(content, 'server')
    if (!serverBlock || !new RegExp(`^\\s+port:\\s*${DEFAULT_SERVER_PORT}\\s*$`, 'm').test(serverBlock)) {
        throw new Error(`Storage Nacos 配置缺少 server.port: ${DEFAULT_SERVER_PORT}`)
    }
    const token = content.match(/^\s+service_token:\s*(.*)$/m)?.[1]?.trim()
    const gatewaySecret = content.match(/^\s+secret:\s*(.*)$/m)?.[1]?.trim()
    if (!token || !gatewaySecret || token === '""' || gatewaySecret === '""') {
        throw new Error('Storage Nacos 配置缺少网关凭据')
    }
    if (!/^garage:/m.test(content)) {
        throw new Error('Storage Nacos 配置缺少 garage 节点')
    }
    const accessKey = content.match(/^\s+accessKeyId:\s*(.*)$/m)?.[1]?.trim()
    const secretKey = content.match(/^\s+secretAccessKey:\s*(.*)$/m)?.[1]?.trim()
    if (!accessKey || !secretKey || accessKey === '""' || secretKey === '""') {
        throw new Error('Storage Nacos 配置 garage 缺少访问密钥')
    }
    return content
}

async function findGarageSource(environment) {
    for (const dataId of GARAGE_SOURCE_DATA_IDS) {
        try {
            const source = await readConfig(dataId, environment)
            if (!source) continue
            const garage = topLevelBlock(source, 'garage')
            if (garage) return { dataId, source, garage }
        } catch (error) {
            // 读取来源失败时继续尝试下一个 Data ID；最终都失败再报错。
        }
    }
    throw new Error(`未找到包含 garage 节点的 Nacos 配置（已尝试：${GARAGE_SOURCE_DATA_IDS.join('、')}）`)
}

/** 来源配置里的 garage 节点可能缺少 publicEndpoint（旧配置未带该字段），补齐为公网预签名地址。 */
function createGarageBlock(garage) {
    let block = garage
        .replace(/^\s+public_endpoint:.*$/m, '')
        .replace(/\n{2,}/g, '\n')
        .trimEnd()
    if (!/^\s+publicEndpoint:/m.test(block)) {
        block += `\n  publicEndpoint: ${JSON.stringify(DEFAULT_PUBLIC_ENDPOINT)}`
    }
    return block
}

async function ensureStorageConfig(environment = process.env) {
    const dataId = environment.NACOS_CONFIG_DATA_ID?.trim() || DEFAULT_DATA_ID
    const existing = await readConfig(dataId, environment)
    if (existing) {
        validateStorageConfig(existing)
        return false
    }
    const { source, garage } = await findGarageSource(environment)
    const gateway = topLevelBlock(source, 'gateway')
    if (!gateway) throw new Error('来源服务 Nacos 配置缺少 gateway 节点，无法生成 Storage 配置')
    const content = createStorageConfig(gateway, createGarageBlock(garage))
    await writeConfig(dataId, validateStorageConfig(content), environment)
    return true
}

async function main() {
    const created = await ensureStorageConfig()
    process.stdout.write(created ? 'Storage Nacos 配置已创建\n' : 'Storage Nacos 配置已存在且校验通过\n')
}

if (require.main === module) {
    main().catch(error => {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
        process.exitCode = 1
    })
}

module.exports = { createStorageConfig, validateStorageConfig, ensureStorageConfig, topLevelBlock }
