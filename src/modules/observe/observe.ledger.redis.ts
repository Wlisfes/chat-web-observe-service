import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { createClient, type RedisClientType } from 'redis'
import { NacosService } from '@wlisfes/chat-web-base-schema/nacos'
import type { ObserveEnqueueResult, ObserveMessageState, ObserveSubmitResult } from '@wlisfes/chat-web-base-schema/observe'
import type { ObservePorthPendingStore, PorthPendingRecord } from '@/modules/observe/observe.porth.pending'

/** Redis 台账默认保留 48 小时：覆盖 MQ 重投、回执超时和跨天批量模拟的去重窗口。 */
export const OBSERVE_LEDGER_REDIS_DEFAULT_TTL_SECONDS = 48 * 60 * 60
/** 台账键前缀，Redis 逻辑库由 Nacos `redis.database` 隔离。 */
export const OBSERVE_LEDGER_REDIS_DEFAULT_KEY_PREFIX = 'chat-web-observe:ledger:'
/** 别的实例正在受理时，等待其写入受理结果的最长时间。 */
export const OBSERVE_LEDGER_REDIS_WAIT_MS = 1_000
/** 等待受理结果的轮询间隔。 */
export const OBSERVE_LEDGER_REDIS_POLL_MS = 50
/** 台账连接使用的 Redis 逻辑库缺省值；Nacos redis 节点显式配置时以其为准。 */
export const OBSERVE_LEDGER_REDIS_DEFAULT_DATABASE = 8

/** Nacos `ledger.redis` 节点解析结果。 */
export interface ObserveLedgerRedisOptions {
    enabled: boolean
    ttlSeconds: number
    keyPrefix: string
}

/** Nacos `redis` 节点中台账连接需要的字段。 */
export interface ObserveLedgerRedisConnection {
    host: string
    port: number
    database: number
    password?: string
    connectTimeoutMs?: number
}

/** 台账在 Redis 中的纯 JSON 快照；Promise 和 resolve 仍留在进程内。 */
export interface ObserveLedgerRecord {
    state: ObserveMessageState
    accepted?: boolean
    admission?: ObserveEnqueueResult
    result?: ObserveSubmitResult
}

/** 原子领取结果。claimed=false 时 record 可能只带 state，表示别的实例正在受理。 */
export interface ObserveLedgerClaim {
    claimed: boolean
    record?: ObserveLedgerRecord
}

/** 台账外置存储接口，便于测试替换和 Redis 不可用时降级。 */
export interface ObserveLedgerStore {
    claim(msgId: string): Promise<ObserveLedgerClaim>
    save(msgId: string, patch: Partial<ObserveLedgerRecord>): Promise<void>
    release(msgId: string): Promise<void>
    load(msgId: string): Promise<ObserveLedgerRecord | undefined>
    waitAdmission(msgId: string): Promise<ObserveLedgerRecord | undefined>
}

/** 解析 Nacos `ledger.redis` 节点；未配置时返回禁用配置，配置写错直接抛错。 */
export function resolveObserveLedgerRedisOptions(ledgerConfig: unknown): ObserveLedgerRedisOptions {
    const ledger =
        ledgerConfig && typeof ledgerConfig === 'object' && !Array.isArray(ledgerConfig) ? (ledgerConfig as Record<string, unknown>) : {}
    const record =
        ledger.redis && typeof ledger.redis === 'object' && !Array.isArray(ledger.redis) ? (ledger.redis as Record<string, unknown>) : {}
    const enabled = record.enabled === true || record.enabled === 'true'
    const ttl = Number(record.ttlSeconds ?? OBSERVE_LEDGER_REDIS_DEFAULT_TTL_SECONDS)
    if (!Number.isInteger(ttl) || ttl < 3600 || ttl > 7 * 24 * 3600)
        throw new Error('Nacos ledger.redis.ttlSeconds 必须是 3600-604800 之间的整数秒')
    const prefix =
        typeof record.keyPrefix === 'string' && record.keyPrefix.trim() ? record.keyPrefix.trim() : OBSERVE_LEDGER_REDIS_DEFAULT_KEY_PREFIX
    if (!/^[A-Za-z0-9:_.-]+$/.test(prefix)) throw new Error('Nacos ledger.redis.keyPrefix 只能包含字母、数字和 :_.-')
    return { enabled, ttlSeconds: ttl, keyPrefix: prefix }
}

/** 从共享的 Nacos `redis` 节点解析连接信息；与其他服务使用同一个 Redis 实例。 */
export function resolveObserveLedgerRedisConnection(config: unknown): ObserveLedgerRedisConnection {
    const record = config && typeof config === 'object' && !Array.isArray(config) ? (config as Record<string, unknown>) : {}
    const host = typeof record.host === 'string' && record.host.trim() ? record.host.trim() : ''
    if (!host) throw new Error('Nacos redis.host 必须是非空字符串')
    const port = Number(record.port)
    if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('Nacos redis.port 必须是 1-65535 之间的整数')
    const database = Number(record.database ?? OBSERVE_LEDGER_REDIS_DEFAULT_DATABASE)
    if (!Number.isInteger(database) || database < 0 || database > 15) throw new Error('Nacos redis.database 必须是 0-15 之间的整数')
    const password = typeof record.password === 'string' && record.password.trim() ? record.password.trim() : undefined
    const timeout = record.connectTimeoutMs === undefined ? undefined : Number(record.connectTimeoutMs)
    if (timeout !== undefined && (!Number.isInteger(timeout) || timeout < 100))
        throw new Error('Nacos redis.connectTimeoutMs 必须是不小于 100 的整数')
    return { host, port, database, password, connectTimeoutMs: timeout }
}

/**
 * 原子领取：键不存在时写入 queued 状态并设 TTL，返回 claimed=true；
 * 已有 admission 时直接带回，表示重复提交；只有 state 没有 admission 表示别的实例正在受理。
 */
const CLAIM_SCRIPT = `
local admission = redis.call('HGET', KEYS[1], 'admission')
if admission then return admission end
if redis.call('EXISTS', KEYS[1]) == 1 then return 'PENDING' end
redis.call('HSET', KEYS[1], 'state', 'queued')
redis.call('EXPIRE', KEYS[1], ARGV[1])
return ''
`

/** 更新字段并续期，保证受理到终态之间键不会过期。 */
const SAVE_SCRIPT = `
redis.call('EXPIRE', KEYS[1], ARGV[1])
for i = 2, #ARGV, 2 do redis.call('HSET', KEYS[1], ARGV[i], ARGV[i+1]) end
return 1
`

/**
 * Redis 台账存储：只存幂等状态，进程内 entry 仍承担 Promise 等待。
 * 连接信息复用 Nacos `redis` 节点，`ledger.redis.enabled` 为唯一开关；未启用时不建立连接。
 * 同时保存 Porth 的待终态记录（ObservePorthPendingStore），供 Observe 对账补查。
 */
@Injectable()
export class ObserveRedisLedgerStore
    implements ObserveLedgerStore, ObservePorthPendingStore, OnApplicationBootstrap, OnApplicationShutdown
{
    private readonly logger = new Logger(ObserveRedisLedgerStore.name)
    private client?: RedisClientType
    private options: ObserveLedgerRedisOptions = {
        enabled: false,
        ttlSeconds: OBSERVE_LEDGER_REDIS_DEFAULT_TTL_SECONDS,
        keyPrefix: OBSERVE_LEDGER_REDIS_DEFAULT_KEY_PREFIX
    }

    constructor(
        private readonly configService: ConfigService,
        private readonly nacosService?: NacosService
    ) {}

    public async onApplicationBootstrap(): Promise<void> {
        await this.nacosService?.loadConfig()
        this.options = resolveObserveLedgerRedisOptions(this.configService.get('ledger'))
        if (!this.options.enabled) {
            this.logger.log('设备侧台账使用进程内去重（ledger.redis.enabled=false）')
            return
        }
        const connection = resolveObserveLedgerRedisConnection(this.configService.get('redis'))
        const credentials = connection.password ? `:${encodeURIComponent(connection.password)}@` : ''
        const url = `redis://${credentials}${connection.host}:${connection.port}/${connection.database}`
        const client = createClient({
            url,
            socket: {
                ...(connection.connectTimeoutMs === undefined ? {} : { connectTimeout: connection.connectTimeoutMs }),
                reconnectStrategy: retries => Math.min(retries * 200, 3000)
            }
        }) as RedisClientType
        client.on('error', error => this.logger.error(`台账 Redis 连接错误：${error instanceof Error ? error.message : String(error)}`))
        await client.connect()
        await client.ping()
        this.client = client
        this.logger.log(
            `设备侧台账已外置到 Redis：database=${connection.database}，ttlSeconds=${this.options.ttlSeconds}，keyPrefix=${this.options.keyPrefix}`
        )
    }

    public async onApplicationShutdown(): Promise<void> {
        if (this.client?.isOpen) await this.client.quit()
    }

    /** 台账是否真正启用；未启用或连接未就绪时 ObserveSendLedger 会退回内存去重。 */
    public isEnabled(): boolean {
        return this.options.enabled && Boolean(this.client?.isReady)
    }

    public async claim(msgId: string): Promise<ObserveLedgerClaim> {
        const reply = await this.getClient().eval(CLAIM_SCRIPT, { keys: [this.key(msgId)], arguments: [String(this.options.ttlSeconds)] })
        const value = typeof reply === 'string' ? reply : String(reply ?? '')
        if (value === '') return { claimed: true }
        if (value === 'PENDING') return { claimed: false, record: { state: 'queued' } }
        return { claimed: false, record: { state: 'queued', admission: this.parse<ObserveEnqueueResult>(value) } }
    }

    public async save(msgId: string, patch: Partial<ObserveLedgerRecord>): Promise<void> {
        const args: string[] = [String(this.options.ttlSeconds)]
        if (patch.state) args.push('state', patch.state)
        if (patch.accepted !== undefined) args.push('accepted', patch.accepted ? '1' : '0')
        if (patch.admission) args.push('admission', JSON.stringify(patch.admission))
        if (patch.result) args.push('result', JSON.stringify(patch.result))
        if (args.length === 1) return
        await this.getClient().eval(SAVE_SCRIPT, { keys: [this.key(msgId)], arguments: args })
    }

    public async release(msgId: string): Promise<void> {
        await this.getClient().del(this.key(msgId))
    }

    public async load(msgId: string): Promise<ObserveLedgerRecord | undefined> {
        const raw = await this.getClient().hGetAll(this.key(msgId))
        if (!raw.state) return undefined
        return {
            state: raw.state as ObserveMessageState,
            accepted: raw.accepted === '1',
            admission: raw.admission ? this.parse<ObserveEnqueueResult>(raw.admission) : undefined,
            result: raw.result ? this.parse<ObserveSubmitResult>(raw.result) : undefined
        }
    }

    public async waitAdmission(msgId: string): Promise<ObserveLedgerRecord | undefined> {
        const deadline = Date.now() + OBSERVE_LEDGER_REDIS_WAIT_MS
        while (Date.now() < deadline) {
            const record = await this.load(msgId)
            if (record?.admission) return record
            await new Promise(resolve => setTimeout(resolve, OBSERVE_LEDGER_REDIS_POLL_MS))
        }
        return this.load(msgId)
    }

    private getClient(): RedisClientType {
        if (!this.client?.isReady) throw new Error('台账 Redis 客户端未就绪')
        return this.client
    }

    /** 记下一条已受理、等待终态的 Porth 提交：有序集合按受理时间排队，详情单独存一条并随台账 TTL 过期。 */
    public async add(record: PorthPendingRecord): Promise<void> {
        await this.getClient()
            .multi()
            .zAdd(this.pendingKey(), { score: record.submittedAt, value: record.msgId })
            .set(this.porthKey(record.msgId), JSON.stringify(record), { EX: this.options.ttlSeconds })
            .exec()
    }

    public async remove(msgId: string): Promise<void> {
        const client = this.getClient()
        await client.multi().zRem(this.pendingKey(), msgId).del(this.porthKey(msgId)).exec()
    }

    /** 取受理时间早于 before 的记录；详情已过期的不完整成员顺手移除。 */
    public async due(before: number, limit: number): Promise<PorthPendingRecord[]> {
        const client = this.getClient()
        const msgIds = await client.zRangeByScore(this.pendingKey(), '-inf', before, { LIMIT: { offset: 0, count: limit } })
        if (!msgIds.length) return []
        const details = (await client.mGet(msgIds.map(msgId => this.porthKey(msgId)))) as unknown[]
        const records: PorthPendingRecord[] = []
        const stale: string[] = []
        msgIds.forEach((msgId, index) => {
            const detail = typeof details[index] === 'string' ? (details[index] as string) : null
            if (!detail) stale.push(msgId)
            else records.push(JSON.parse(detail) as PorthPendingRecord)
        })
        if (stale.length) await client.zRem(this.pendingKey(), stale)
        return records
    }

    private pendingKey(): string {
        return `${this.options.keyPrefix}porth:pending`
    }

    private porthKey(msgId: string): string {
        return `${this.options.keyPrefix}porth:${msgId}`
    }

    private key(msgId: string): string {
        return `${this.options.keyPrefix}${msgId}`
    }

    private parse<T>(value: string): T | undefined {
        try {
            return JSON.parse(value) as T
        } catch {
            return undefined
        }
    }
}
