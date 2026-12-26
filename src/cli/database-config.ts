import { loadEnvFile } from 'node:process'
import yaml from 'js-yaml'

/** Storage 服务 MySQL 连接配置。 */
export type StorageDatabaseConfig = {
    host: string
    port?: number | string
    username: string
    password: string
    database?: string
    name?: string
    charset?: string
    timezone?: string
}

/** Storage Schema 增量 SQL 对应的 Nacos 配置键。 */
const STORAGE_DATABASE_CONFIG_KEY = 'database.chat-web-storage'

/** 尝试加载当前目录的本地环境变量文件。 */
export function loadLocalEnvironment(): void {
    try {
        loadEnvFile()
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw error
        }
    }
}

/** 读取必填环境变量。 */
function required(key: string): string {
    const value = process.env[key]?.trim()
    if (!value) {
        throw new Error(`缺少环境变量：${key}`)
    }
    return value
}

/** 读取 Nacos 校验码。 */
async function getNacosAccessToken(baseUrl: string): Promise<string | undefined> {
    const username = process.env.NACOS_USERNAME?.trim()
    const password = process.env.NACOS_PASSWORD
    if (!username || password === undefined) {
        return undefined
    }
    const response = await fetch(`${baseUrl.replace(/\/$/, '')}/nacos/v1/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ username, password })
    })
    if (!response.ok) {
        throw new Error(`Nacos 鉴权失败：HTTP ${response.status}`)
    }
    const result = (await response.json()) as { accessToken?: unknown }
    if (typeof result.accessToken !== 'string' || !result.accessToken.trim()) {
        throw new Error('Nacos 鉴权响应缺少 accessToken')
    }
    return result.accessToken
}

/** 校验数据库名，避免把配置值拼接进 SQL 时产生注入风险。 */
export function identifier(value: string, label: string): string {
    if (!/^[A-Za-z0-9_-]+$/.test(value)) {
        throw new Error(`${label}只能包含字母、数字、下划线和连字符`)
    }
    return value
}

/** 读取配置中的数据库名；缺省时回退 name 字段。 */
export function getDatabaseName(config: StorageDatabaseConfig): string {
    const database = config.database?.trim() || config.name?.trim() || ''
    if (!database) {
        throw new Error('数据库配置缺少 database 名称')
    }
    return identifier(database, '数据库名')
}

/** 解析 Nacos YAML 中的 database.chat-web-storage 节点。 */
function pickStorageConfig(nacos: unknown): StorageDatabaseConfig {
    const database = (nacos as { database?: Record<string, unknown> } | undefined)?.database
    const node = database?.[STORAGE_DATABASE_CONFIG_KEY.split('.').slice(1).join('.')] as StorageDatabaseConfig | undefined
    if (!node) {
        throw new Error(`Nacos 配置缺少 ${STORAGE_DATABASE_CONFIG_KEY} 节点`)
    }
    return node
}

/** 读取 Storage 数据库配置；本地显式覆盖优先于 Nacos。 */
export async function loadStorageDatabaseConfig(): Promise<StorageDatabaseConfig> {
    const directHost = process.env.STORAGE_MYSQL_HOST?.trim()
    const directUser = process.env.STORAGE_MYSQL_USERNAME?.trim()
    const directPassword = process.env.STORAGE_MYSQL_PASSWORD
    const directDatabase = process.env.STORAGE_MYSQL_DATABASE?.trim()
    if (directHost && directUser && directPassword !== undefined && directDatabase) {
        return {
            host: directHost,
            port: process.env.STORAGE_MYSQL_PORT || 3306,
            username: directUser,
            password: directPassword,
            database: directDatabase,
            charset: process.env.STORAGE_MYSQL_CHARSET || 'utf8mb4',
            timezone: process.env.STORAGE_MYSQL_TIMEZONE || '+08:00'
        }
    }

    const server = required('NACOS_SERVER')
    const baseUrl = /^https?:\/\//i.test(server) ? server : `http://${server}`
    const params = new URLSearchParams({
        dataId: required('NACOS_CONFIG_DATA_ID'),
        group: process.env.NACOS_CONFIG_GROUP?.trim() || process.env.NACOS_GROUP?.trim() || 'DEFAULT_GROUP',
        tenant: process.env.NACOS_NAMESPACE?.trim() || 'public'
    })
    const accessToken = await getNacosAccessToken(baseUrl)
    if (accessToken) {
        params.set('accessToken', accessToken)
    }
    const response = await fetch(`${baseUrl.replace(/\/$/, '')}/nacos/v1/cs/configs?${params}`)
    if (!response.ok) {
        throw new Error(`读取 Nacos 配置失败：${params.get('dataId')} HTTP ${response.status}`)
    }
    const content = await response.text()
    const nacos = yaml.load(content) as { database?: Record<string, unknown> } | undefined
    const node = pickStorageConfig(nacos)
    return {
        host: node.host,
        port: node.port,
        username: node.username,
        password: node.password,
        database: node.database || node.name,
        charset: node.charset || 'utf8mb4',
        timezone: node.timezone || '+08:00'
    }
}
