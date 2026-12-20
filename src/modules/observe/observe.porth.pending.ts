/**
 * Porth 待终态记录：Kannel 接口的 dlr-url 只重试 3 次，且消息因无回执而过期时不会回调。
 * Observe 按短信ID记下已受理的提交，收到终态或对账补齐后移除。
 */
export interface PorthPendingRecord {
    msgId: string
    porthMessageId: string
    msgKeyId: number
    simbankKeyId: number
    portKeyId: number
    /** 提交受理时间戳（毫秒），对账只处理超过最短时长的记录。 */
    submittedAt: number
}

/** 待终态记录存储；Redis 台账启用时跨实例、跨重启保留，否则退回进程内。 */
export interface ObservePorthPendingStore {
    add(record: PorthPendingRecord): Promise<void>
    remove(msgId: string): Promise<void>
    /** 取提交时间早于 before 的记录，最多 limit 条。 */
    due(before: number, limit: number): Promise<PorthPendingRecord[]>
}

/** 进程内实现：Observe 重启后清空，仅在 Redis 台账未启用或不可用时使用。 */
export class ObservePorthMemoryPendingStore implements ObservePorthPendingStore {
    private readonly records = new Map<string, PorthPendingRecord>()

    public async add(record: PorthPendingRecord): Promise<void> {
        this.records.set(record.msgId, record)
    }

    public async remove(msgId: string): Promise<void> {
        this.records.delete(msgId)
    }

    public async due(before: number, limit: number): Promise<PorthPendingRecord[]> {
        return [...this.records.values()]
            .filter(record => record.submittedAt < before)
            .sort((a, b) => a.submittedAt - b.submittedAt)
            .slice(0, limit)
    }

    public get size(): number {
        return this.records.size
    }
}
