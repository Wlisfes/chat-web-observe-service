import { createHash } from 'node:crypto'
import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown, Optional } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { type SimbankWebhookPayload } from '@wlisfes/chat-web-base-schema/observe'
import { ObserveRedisLedgerStore } from '@/modules/observe/observe.ledger.redis'
import { ObserveSubmitService } from '@/modules/observe/observe.submit'
import {
    ObservePorthMemoryPendingStore,
    type ObservePorthPendingStore,
    type PorthPendingRecord
} from '@/modules/observe/observe.porth.pending'

/** 提交到 Porth 的默认超时毫秒数。 */
export const OBSERVE_PORTH_DEFAULT_TIMEOUT_MS = 5_000
/** Porth idempotency_key 上限；超出时对短信ID取哈希。 */
export const PORTH_IDEMPOTENCY_KEY_MAX_LENGTH = 64
/** Porth 提交接口：kannel 走 /cgi-bin/sendsms 并由 dlr-url 带回回执原因；rest 为旧接口，仅用于回滚。 */
export const OBSERVE_PORTH_APIS = ['kannel', 'rest'] as const
export type ObservePorthApi = (typeof OBSERVE_PORTH_APIS)[number]
/** Kannel dlr-mask：1 送达 + 2 未送达 + 16 提交被拒。 */
export const PORTH_DLR_MASK = 19
/** 对账间隔：每 5 分钟扫描一次已受理但无终态的记录。 */
export const PORTH_RECONCILE_INTERVAL_MS = 5 * 60_000
/** 对账只处理受理超过 1 分钟仍无终态的记录，给正常回执留出时间。 */
export const PORTH_RECONCILE_MIN_AGE_MS = 60_000
/** 单次对账最多补查的记录数。 */
export const PORTH_RECONCILE_BATCH_SIZE = 200
/** 错误响应正文最多带入提示的字符数。 */
const PORTH_ERROR_TEXT_MAX_LENGTH = 200

/** Nacos `porth` 节点解析结果。 */
export interface ObservePorthOptions {
    /** 提交接口类型。 */
    api: ObservePorthApi
    /** 提交地址：kannel 为 `http://porth:13013/cgi-bin/sendsms`，rest 为 `http://porth:8080/api/v1/sms/send`。 */
    url: string
    /** 终态回调地址，Observe 的 HTTP 入口；提交时追加定位参数。 */
    callbackUrl: string
    /** 单次提交超时毫秒数。 */
    timeout: number
    /** 状态查询地址（不含消息ID），kannel 接口对账用：`http://porth:8080/api/v1/sms/status`。 */
    statusUrl?: string
}

/** 提交给 Porth 的一条短信：定位信息来自 Dispatch，号码和内容来自 SRM 发送记录。 */
export interface ObservePorthSubmitTarget {
    msgId: string
    msgKeyId: number
    simbankKeyId: number
    portKeyId: number
    fromNumber: string
    toNumber: string
    content: string
}

/** Porth REST 终态回调与状态查询的请求体。 */
export interface PorthCallbackBody {
    message_id?: string
    status?: string
    occurred_at?: string
    idempotency_key?: string
}

/** 回调地址上携带的定位参数，由 Observe 提交时写入，回调时原样带回。 */
export interface PorthCallbackTarget {
    msgId: string
    msgKeyId: number
    simbankKeyId: number
    portKeyId: number
}

/**
 * 解析 Nacos `porth` 节点。未配置或 enabled=false 时返回 undefined，Observe 继续走本地随机模拟。
 * 未写 `api` 时按 rest 处理，已部署的 Nacos 配置在新镜像上线后行为不变。
 * 配置写错时直接抛错，由调用方决定回退，避免悄悄按错误地址运行。
 */
export function resolveObservePorthOptions(config: unknown): ObservePorthOptions | undefined {
    const record = config && typeof config === 'object' && !Array.isArray(config) ? (config as Record<string, unknown>) : {}
    if (record.enabled !== true && record.enabled !== 'true') return undefined
    const api = record.api ?? 'rest'
    if (!OBSERVE_PORTH_APIS.includes(api as ObservePorthApi)) throw new Error('Nacos porth.api 必须是 kannel 或 rest')
    const url = text(record.url)
    const callbackUrl = text(record.callbackUrl)
    if (!url || !/^https?:\/\//i.test(url) || !hostOf(url)) throw new Error('Nacos porth.url 必须是带主机的 http(s) 地址')
    if (!callbackUrl || !/^https?:\/\//i.test(callbackUrl) || !hostOf(callbackUrl))
        throw new Error('Nacos porth.callbackUrl 必须是带主机的 http(s) 地址')
    const statusUrl = text(record.statusUrl)
    if (statusUrl && (!/^https?:\/\//i.test(statusUrl) || !hostOf(statusUrl)))
        throw new Error('Nacos porth.statusUrl 必须是带主机的 http(s) 地址')
    const timeout = Number(record.timeout ?? OBSERVE_PORTH_DEFAULT_TIMEOUT_MS)
    if (!Number.isInteger(timeout) || timeout < 100) throw new Error('Nacos porth.timeout 必须是不小于 100 的整数毫秒数')
    return { api: api as ObservePorthApi, url, callbackUrl, timeout, ...(statusUrl ? { statusUrl } : {}) }
}

/** Porth 的幂等键：短信ID不超过 64 位时直接用，超长取 sha256 保证长度和稳定性。 */
export function porthIdempotencyKey(msgId: string): string {
    return msgId.length <= PORTH_IDEMPOTENCY_KEY_MAX_LENGTH ? msgId : createHash('sha256').update(msgId).digest('hex')
}

/**
 * 构造回调地址：定位信息放进 query，回调时无需查映射表。
 * kannel 接口再追加 Kannel 转义码，由 Porth 回调时替换：
 * %d 结果位（1 送达、2 未送达、16 提交被拒）、%A 回执正文、%F 短信中心消息ID、%I Porth 消息ID、%T 终态时间戳。
 */
export function porthCallbackUrl(base: string, target: PorthCallbackTarget, kannel = false): string {
    const url = new URL(base)
    url.searchParams.set('msgId', target.msgId)
    url.searchParams.set('msgKeyId', String(target.msgKeyId))
    url.searchParams.set('simbankKeyId', String(target.simbankKeyId))
    url.searchParams.set('portKeyId', String(target.portKeyId))
    // 转义码必须原样保留：Porth 在未解码的地址上做替换，不能经过 URL 编码。
    return kannel ? `${url.toString()}&type=%d&text=%A&id=%F&porthId=%I&ts=%T` : url.toString()
}

/**
 * REST 终态 → SIMBANK 回执。REST 回调只有终态、没有失败原因，文案不猜测具体原因。
 * 文案按运营商 DLR 回执口径书写，不暴露模拟器与"模拟设备"等实现细节：它会随 status_message
 * 写回发送记录并展示在业务界面上。回执来源靠 statusCode 与 Observe 日志区分。
 */
const PORTH_TERMINAL_STATUS: Record<string, { sendStatus: 'delivered' | 'failed'; statusCode: string; statusMessage: string }> = {
    delivered: { sendStatus: 'delivered', statusCode: 'DELIVERED', statusMessage: '运营商回执：短信已送达' },
    failed: { sendStatus: 'failed', statusCode: 'FAILED', statusMessage: '运营商回执：短信未送达' },
    expired: { sendStatus: 'failed', statusCode: 'EXPIRED', statusMessage: '运营商回执：消息已过期，未在有效期内送达' }
}

/**
 * 把 Porth REST 终态回调或状态查询结果转换成现有 SIMBANK 回执。
 * 只推终态，不推 success：Hooks 的 failed 只能覆盖 submitted，delivered 可从 submitted 写入并触发扣费。
 * 定位参数缺失或状态不是终态时返回 undefined。
 */
export function resolvePorthReceipt(
    body: PorthCallbackBody | undefined,
    query: Record<string, unknown>
): SimbankWebhookPayload | undefined {
    const terminal = PORTH_TERMINAL_STATUS[String(body?.status ?? '').toLowerCase()]
    if (!terminal) return undefined
    const target = porthCallbackTarget(query)
    if (!target) return undefined
    const sendTime = typeof body?.occurred_at === 'string' && body.occurred_at.trim() ? body.occurred_at.trim() : new Date().toISOString()
    return {
        ...target,
        sendStatus: terminal.sendStatus,
        statusCode: terminal.statusCode as SimbankWebhookPayload['statusCode'],
        statusMessage: terminal.statusMessage,
        sendTime
    }
}

/** Kannel dlr-url 回调上的参数：定位参数由 Observe 写入，其余为 Porth 替换后的转义码。 */
export interface PorthDlrQuery {
    msgId?: unknown
    msgKeyId?: unknown
    simbankKeyId?: unknown
    portKeyId?: unknown
    /** %d：1 送达、2 未送达、16 提交被短信中心拒绝。 */
    type?: unknown
    /** %A：回执正文，形如 `id:… sub:001 dlvrd:000 submit date:… stat:UNDELIV err:001 text:…`。 */
    text?: unknown
    /** %F：短信中心的消息ID。 */
    id?: unknown
    /** %I：Porth 的消息ID。 */
    porthId?: unknown
    /** %T：终态时间戳（秒）。 */
    ts?: unknown
}

/** 回执正文里各终态对应的回执码和文案。 */
const PORTH_DLR_STAT: Record<string, { statusCode: string; statusMessage: string }> = {
    DELIVRD: { statusCode: 'DELIVERED', statusMessage: '短信已送达' },
    UNDELIV: { statusCode: 'UNDELIV', statusMessage: '短信未送达' },
    EXPIRED: { statusCode: 'EXPIRED', statusMessage: '消息已过期，未在有效期内送达' },
    REJECTD: { statusCode: 'REJECTD', statusMessage: '短信被短信中心拒绝' },
    DELETED: { statusCode: 'DELETED', statusMessage: '短信已被删除' }
}

/** 从回执正文取出 stat 和 err；取不到时返回空字符串。 */
export function parsePorthDlrText(text: unknown): { stat: string; err: string } {
    const value = typeof text === 'string' ? text : ''
    return {
        stat: /\bstat:([A-Za-z]{1,8})\b/.exec(value)?.[1]?.toUpperCase() ?? '',
        err: /\berr:(\d{1,3})\b/.exec(value)?.[1] ?? ''
    }
}

/**
 * 把 Kannel dlr-url 回调转换成现有 SIMBANK 回执。成败取自 %d，具体原因取自 %A 里的 stat 和 err。
 * %d=16 表示短信中心拒绝接收、短信没有发出去，此时没有回执正文。
 * 只处理 %d 为 1、2、16 的回调；缺少定位参数或其他取值时返回 undefined。 */
export function resolvePorthDlrReceipt(query: PorthDlrQuery): SimbankWebhookPayload | undefined {
    const target = porthCallbackTarget(query as Record<string, unknown>)
    if (!target) return undefined
    const type = text(query.type)
    if (!['1', '2', '16'].includes(type)) return undefined
    const delivered = type === '1'
    const ts = Number(query.ts)
    const sendTime = Number.isInteger(ts) && ts > 0 ? new Date(ts * 1000).toISOString() : new Date().toISOString()
    if (type === '16') {
        return {
            ...target,
            sendStatus: 'failed',
            statusCode: 'REJECTED' as SimbankWebhookPayload['statusCode'],
            statusMessage: '运营商回执：短信提交被短信中心拒绝（REJECTD）',
            sendTime
        }
    }
    const { stat, err } = parsePorthDlrText(query.text)
    const known = PORTH_DLR_STAT[stat]
    // 成败以 %d 为准；正文里的 stat 只决定具体原因。
    const statusCode = known ? known.statusCode : delivered ? 'DELIVERED' : 'FAILED'
    // 认识的 stat 用固定称呼并带上回执里的 err；不认识的保留回执原文，不套用固定文案。
    const raw = text(query.text).slice(0, PORTH_ERROR_TEXT_MAX_LENGTH)
    const statusMessage = known
        ? `运营商回执：${known.statusMessage}（${known.statusCode}${err ? `，err:${err}` : ''}）`
        : `运营商回执：${delivered ? '短信已送达' : '短信未送达'}${raw ? `（${raw}）` : ''}`
    return {
        ...target,
        sendStatus: delivered ? 'delivered' : 'failed',
        statusCode: statusCode as SimbankWebhookPayload['statusCode'],
        statusMessage,
        sendTime
    }
}

function porthCallbackTarget(query: Record<string, unknown>): PorthCallbackTarget | undefined {
    const msgId = text(query.msgId)
    const msgKeyId = positiveInt(query.msgKeyId)
    if (!msgId || msgKeyId === undefined) return undefined
    return {
        msgId,
        msgKeyId,
        simbankKeyId: positiveInt(query.simbankKeyId) ?? 0,
        portKeyId: positiveInt(query.portKeyId) ?? 0
    }
}

/** 对账单条记录的处理结果：补推回执，或记录已不存在。 */
type ReconcileOutcome = { receipt: SimbankWebhookPayload } | { gone: true }

/**
 * Porth 客户端：把一条短信提交给 Porth，终态回执由 Porth 回调 Observe 的 HTTP 入口。
 * kannel 接口没有幂等键，重复提交由 ObserveSendLedger 按短信ID去重拦截。
 */
@Injectable()
export class ObservePorthService implements OnApplicationBootstrap, OnApplicationShutdown {
    private readonly logger = new Logger(ObservePorthService.name)
    /** HTTP 实现；测试时可替换。 */
    public fetch: typeof fetch = (input, init) => fetch(input, init)
    /** 对账定时器；测试时可替换时间来源。 */
    public now: () => number = Date.now
    private readonly memoryPending = new ObservePorthMemoryPendingStore()
    private reconcileTimer?: NodeJS.Timeout
    private reconciling = false
    private statusUrlWarned = false

    constructor(
        private readonly configService: ConfigService,
        @Optional() private readonly submitService?: ObserveSubmitService,
        @Optional() private readonly remoteStore?: ObserveRedisLedgerStore
    ) {}

    public onApplicationBootstrap(): void {
        this.reconcileTimer = setInterval(() => void this.reconcile(), PORTH_RECONCILE_INTERVAL_MS)
        this.reconcileTimer.unref()
    }

    public onApplicationShutdown(): void {
        if (this.reconcileTimer) clearInterval(this.reconcileTimer)
        this.reconcileTimer = undefined
    }

    /** 每次读取最新配置，Nacos 修改 porth 后无需重启。 */
    public options(): ObservePorthOptions | undefined {
        return resolveObservePorthOptions(this.configService.get('porth'))
    }

    /** 提交一条短信；Porth 返回非 2xx 或不可达时抛错，由 Observe 记为设备失败并推送 failed 回执。 */
    public async submit(target: ObservePorthSubmitTarget, options: ObservePorthOptions): Promise<string> {
        const porthMessageId = options.api === 'kannel' ? await this.submitKannel(target, options) : await this.submitRest(target, options)
        if (options.api === 'kannel') await this.track(target, porthMessageId)
        return porthMessageId
    }

    /** 收到终态回执后移除待终态记录；之后不再对账这条短信。 */
    public async settle(msgId: string): Promise<void> {
        await this.memoryPending.remove(msgId)
        await this.remotePending()?.remove(msgId)
    }

    /** 当前待终态记录数，用于测试和巡检。 */
    public async pendingCount(): Promise<number> {
        const remote = this.remotePending()
        return remote ? (await remote.due(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)).length : this.memoryPending.size
    }

    /** 对账一轮：补查已受理超过最短时长仍无终态的记录，返回补推的回执数。 */
    public async reconcileOnce(): Promise<number> {
        const options = this.options()
        if (!options || options.api !== 'kannel' || !this.submitService) return 0
        if (!options.statusUrl) {
            if (!this.statusUrlWarned) this.logger.warn('Nacos porth.statusUrl 未配置，Porth 对账跳过')
            this.statusUrlWarned = true
            return 0
        }
        const store = this.remotePending() ?? this.memoryPending
        const due = await store.due(this.now() - PORTH_RECONCILE_MIN_AGE_MS, PORTH_RECONCILE_BATCH_SIZE)
        let pushed = 0
        for (const record of due) {
            const outcome = await this.reconcileRecord(record, options.statusUrl)
            // undefined：查询失败或仍未到终态，保留到下一轮。
            if (!outcome) continue
            if ('gone' in outcome) {
                await this.settle(record.msgId)
                continue
            }
            await this.submitService.submitNow(outcome.receipt)
            await this.settle(record.msgId)
            pushed += 1
            this.logger.log(
                `Porth 对账补推回执：msgId=${record.msgId}，sendStatus=${outcome.receipt.sendStatus}，statusCode=${outcome.receipt.statusCode}`
            )
        }
        if (due.length) this.logger.log(`Porth 对账完成：检查 ${due.length} 条，补推 ${pushed} 条`)
        return pushed
    }

    /**
     * 按消息ID查询终态。返回 receipt 表示需要补推；gone 表示记录已被 Porth 清理，不可能再有终态；
     * undefined 表示查询失败或仍未到终态，保留到下一轮。
     */
    private async reconcileRecord(record: PorthPendingRecord, statusUrl: string): Promise<ReconcileOutcome> {
        let body: PorthCallbackBody | undefined
        try {
            const response = await this.fetch(`${statusUrl}/${encodeURIComponent(record.porthMessageId)}`, {
                signal: AbortSignal.timeout(OBSERVE_PORTH_DEFAULT_TIMEOUT_MS)
            })
            // 404：记录已被 Porth 按留存期清理，不可能再有终态。
            if (response.status === 404) return { gone: true }
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            body = (await response.json().catch(() => undefined)) as PorthCallbackBody | undefined
        } catch (error) {
            this.logger.warn(`Porth 对账查询失败：msgId=${record.msgId}，原因=${error instanceof Error ? error.message : String(error)}`)
            return undefined
        }
        const receipt = resolvePorthReceipt(body, { ...record })
        return receipt ? { receipt } : undefined
    }

    /** kannel 接口：POST /cgi-bin/sendsms，参数放在 X-Kannel-* 请求头，正文是短信内容。 */
    private async submitKannel(target: ObservePorthSubmitTarget, options: ObservePorthOptions): Promise<string> {
        const response = await this.fetch(options.url, {
            method: 'POST',
            headers: {
                'content-type': 'text/plain; charset=UTF-8',
                'x-kannel-from': target.fromNumber,
                'x-kannel-to': target.toNumber,
                'x-kannel-dlr-url': porthCallbackUrl(options.callbackUrl, target, true),
                'x-kannel-dlr-mask': String(PORTH_DLR_MASK)
            },
            body: target.content,
            signal: AbortSignal.timeout(options.timeout)
        })
        const text = await response.text().catch(() => '')
        if (!response.ok) throw new Error(`HTTP ${response.status}：${text.trim().slice(0, PORTH_ERROR_TEXT_MAX_LENGTH)}`)
        const messageId = /^Message-ID:\s*(\S+)/im.exec(text)?.[1] ?? ''
        if (!messageId) throw new Error('响应缺少 Message-ID')
        return messageId
    }

    /** rest 接口（旧）：POST JSON，回调体只带终态、不带原因。 */
    private async submitRest(target: ObservePorthSubmitTarget, options: ObservePorthOptions): Promise<string> {
        const body = {
            from_number: target.fromNumber,
            to_number: target.toNumber,
            message: target.content,
            idempotency_key: porthIdempotencyKey(target.msgId),
            callback_url: porthCallbackUrl(options.callbackUrl, target)
        }
        const response = await this.fetch(options.url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(options.timeout)
        })
        if (!response.ok) throw new Error(`Porth 返回 HTTP ${response.status}`)
        const result = (await response.json().catch(() => ({}))) as { message_id?: string; status?: string }
        if (typeof result.message_id !== 'string' || !result.message_id) throw new Error('Porth 响应缺少 message_id')
        return result.message_id
    }

    /** 记下已受理的提交供对账；记账失败只记日志，不影响已成功的提交。 */
    private async track(target: ObservePorthSubmitTarget, porthMessageId: string): Promise<void> {
        const record: PorthPendingRecord = {
            msgId: target.msgId,
            porthMessageId,
            msgKeyId: target.msgKeyId,
            simbankKeyId: target.simbankKeyId,
            portKeyId: target.portKeyId,
            submittedAt: this.now()
        }
        try {
            const remote = this.remotePending()
            if (remote) await remote.add(record)
            else await this.memoryPending.add(record)
        } catch (error) {
            this.logger.error(
                `Porth 待终态记录写入失败：msgId=${target.msgId}，原因=${error instanceof Error ? error.message : String(error)}`
            )
        }
    }

    private async reconcile(): Promise<void> {
        if (this.reconciling) return
        this.reconciling = true
        try {
            await this.reconcileOnce()
        } catch (error) {
            this.logger.error(`Porth 对账异常：${error instanceof Error ? error.message : String(error)}`)
        } finally {
            this.reconciling = false
        }
    }

    private remotePending(): ObservePorthPendingStore | undefined {
        return this.remoteStore?.isEnabled() ? this.remoteStore : undefined
    }

    /** 配置无效时记录日志并回退到本地模拟，不让单条短信卡在端口队列里。 */
    public safeOptions(): ObservePorthOptions | undefined {
        try {
            return this.options()
        } catch (error) {
            this.logger.error(`Nacos porth 配置无效，回退到本地模拟：${error instanceof Error ? error.message : String(error)}`)
            return undefined
        }
    }
}

function hostOf(value: string): string {
    try {
        return new URL(value).hostname
    } catch {
        return ''
    }
}

function text(value: unknown): string {
    return typeof value === 'string' && value.trim() ? value.trim() : ''
}

function positiveInt(value: unknown): number | undefined {
    const number = Number(value)
    return Number.isInteger(number) && number > 0 ? number : undefined
}
