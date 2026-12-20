import type { ObserveEnqueueResult, ObserveMessageState, ObserveSubmitResult } from '@wlisfes/chat-web-base-schema/observe'
import type { ObserveLedgerStore } from '@/modules/observe/observe.ledger.redis'

/** 设备侧发送记录保留时长：覆盖 MQ 重投和回执超时检查窗口，过期后按未收到处理。 */
export const OBSERVE_LEDGER_TTL_MS = 24 * 60 * 60 * 1000
/** 设备侧发送记录上限，超出时淘汰最早写入的记录，避免内存无限增长。 */
export const OBSERVE_LEDGER_MAX_SIZE = 100_000

/** 一条短信在设备侧的记录。 */
export interface LedgerEntry {
    /** 受理中、排队中为 queued，发送中为 sending，有结果后为 settled。 */
    state: ObserveMessageState
    /** 受理结果：同一短信ID重复提交共用这一次受理。 */
    admission: Promise<ObserveEnqueueResult>
    /** 发送结果：受理被拒绝时为拒绝原因。 */
    done: Promise<ObserveSubmitResult>
    result?: ObserveSubmitResult
    /** 是否已进入端口发送队列；发送条件不满足被拒绝时为空。 */
    accepted?: boolean
    expiredAt: number
    resolve: (result: ObserveSubmitResult) => void
    /** 由 Redis 台账快照恢复的远端记录，没有本地 Promise 等待发送完成。 */
    remote?: boolean
}

/**
 * 模拟设备侧按短信ID记录的受理和发送状态，相当于真实设备的发送日志。
 *
 * - 同一条短信重复提交时不再重复受理和发送，直接返回第一次的受理结果；
 * - Dispatch 重投或回执超时时按短信ID查询，排队中、发送中的短信不再重复提交，已发送的直接使用设备结果；
 * - 未配置 Redis 台账时只保存在本实例内存，Observe 重启后清空；
 * - 配置 `ledger.redis.enabled` 后由 Redis 原子领取做跨实例、跨重启去重，进程内 entry 只承担 Promise 等待；
 *   Redis 不可用时自动降级到内存台账，不阻塞发送。
 */
export class ObserveSendLedger {
    private readonly entries = new Map<string, LedgerEntry>()
    private lastRemoteErrorAt = 0

    constructor(
        private readonly ttlMs = OBSERVE_LEDGER_TTL_MS,
        private readonly maxSize = OBSERVE_LEDGER_MAX_SIZE,
        private readonly now: () => number = Date.now,
        private readonly remote?: () => ObserveLedgerStore | undefined,
        private readonly onRemoteError?: (message: string) => void
    ) {}

    /**
     * 同一短信ID只受理一次；并发或重复提交共用同一次受理结果。
     * 受理函数抛错或端口队列已满（retryable=true）时删除记录，允许稍后或换端口重新提交。
     */
    public async admit(
        msgId: string,
        admit: (entry: LedgerEntry) => Promise<{ admission: ObserveEnqueueResult; retryable?: boolean }>
    ): Promise<ObserveEnqueueResult> {
        const existing = this.get(msgId)
        if (existing) return existing.admission
        // 惰性取存储：Redis 在应用启动后才就绪，且断线时自动退回内存去重。
        const remote = this.remote?.()
        let claimed = false
        if (remote) {
            try {
                const claim = await remote.claim(msgId)
                if (!claim.claimed) {
                    const record = claim.record?.admission ? claim.record : await remote.waitAdmission(msgId)
                    if (record?.admission) return record.admission
                    return this.pendingAdmission(msgId)
                }
                claimed = true
            } catch (error) {
                this.remoteError(`Redis 台账领取失败，本次退回内存去重：${this.reason(error)}`)
            }
        }
        let resolve!: (result: ObserveSubmitResult) => void
        const done = new Promise<ObserveSubmitResult>(callback => (resolve = callback))
        const entry = { state: 'queued', done, expiredAt: this.now() + this.ttlMs } as LedgerEntry
        entry.resolve = result => {
            entry.state = 'settled'
            entry.result = result
            resolve(result)
            if (claimed) void this.saveRemote(remote, msgId, { state: 'settled', result })
        }
        const admission = admit(entry).then(
            ({ admission, retryable }) => {
                if (retryable) {
                    if (this.entries.get(msgId) === entry) this.entries.delete(msgId)
                    if (claimed) void this.releaseRemote(remote, msgId)
                } else if (claimed) {
                    void this.saveRemote(remote, msgId, { state: entry.state, accepted: entry.accepted, admission })
                }
                return admission
            },
            error => {
                if (this.entries.get(msgId) === entry) this.entries.delete(msgId)
                if (claimed) void this.releaseRemote(remote, msgId)
                throw error
            }
        )
        entry.admission = admission
        this.set(msgId, entry)
        return admission
    }

    /** 从 Redis 台账恢复一条本进程没有的记录，使重启后 query 仍能查到受理和终态。 */
    public async hydrate(msgId: string): Promise<void> {
        const remote = this.remote?.()
        if (!remote || this.get(msgId)) return
        try {
            const record = await remote.load(msgId)
            if (!record) return
            const admission = record.admission ?? this.pendingAdmission(msgId)
            const done = record.result ? Promise.resolve(record.result) : new Promise<ObserveSubmitResult>(() => undefined)
            const entry = {
                state: record.state,
                admission: Promise.resolve(admission),
                done,
                result: record.result,
                accepted: record.accepted,
                expiredAt: this.now() + this.ttlMs,
                remote: true,
                resolve: () => undefined
            } as LedgerEntry
            this.set(msgId, entry)
        } catch (error) {
            this.remoteError(`Redis 台账读取失败，按未收到处理：${this.reason(error)}`)
        }
    }

    /** 查询短信ID的设备侧记录，不等待发送完成；没有记录时返回 undefined。 */
    public get(msgId: string): LedgerEntry | undefined {
        const entry = this.entries.get(msgId)
        if (!entry) return undefined
        if (entry.expiredAt <= this.now()) {
            this.entries.delete(msgId)
            return undefined
        }
        return entry
    }

    public get size(): number {
        return this.entries.size
    }

    private set(msgId: string, entry: LedgerEntry): void {
        this.entries.set(msgId, entry)
        // Map 按写入顺序迭代，超出上限时淘汰最早的记录。
        while (this.entries.size > this.maxSize) {
            const oldest = this.entries.keys().next().value
            if (oldest === undefined) break
            this.entries.delete(oldest)
        }
    }

    private pendingAdmission(msgId: string): ObserveEnqueueResult {
        return {
            msgId,
            accepted: false,
            statusCode: 'QUEUED' as ObserveEnqueueResult['statusCode'],
            statusMessage: '设备侧已受理，正在处理',
            time: new Date().toISOString()
        }
    }

    private async saveRemote(
        remote: ObserveLedgerStore | undefined,
        msgId: string,
        patch: Parameters<ObserveLedgerStore['save']>[1]
    ): Promise<void> {
        try {
            await remote?.save(msgId, patch)
        } catch (error) {
            this.remoteError(`Redis 台账写入失败：${this.reason(error)}`)
        }
    }

    private async releaseRemote(remote: ObserveLedgerStore | undefined, msgId: string): Promise<void> {
        try {
            await remote?.release(msgId)
        } catch (error) {
            this.remoteError(`Redis 台账释放失败：${this.reason(error)}`)
        }
    }

    private remoteError(message: string): void {
        const now = this.now()
        if (now - this.lastRemoteErrorAt < 5_000) return
        this.lastRemoteErrorAt = now
        this.onRemoteError?.(message)
    }

    private reason(error: unknown): string {
        return error instanceof Error ? error.message : String(error)
    }
}
