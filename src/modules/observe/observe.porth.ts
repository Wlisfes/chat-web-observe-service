import { createHash } from 'node:crypto'
import { Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { type SimbankWebhookPayload } from '@wlisfes/chat-web-base-schema/observe'

/** 提交到 Porth 的默认超时毫秒数。 */
export const OBSERVE_PORTH_DEFAULT_TIMEOUT_MS = 5_000
/** Porth idempotency_key 上限；超出时对短信ID取哈希。 */
export const PORTH_IDEMPOTENCY_KEY_MAX_LENGTH = 64

/** Nacos `porth` 节点解析结果。 */
export interface ObservePorthOptions {
    /** Porth 短信提交地址。 */
    url: string
    /** Porth 终态回调地址，Observe 的 HTTP 入口；提交时追加定位参数。 */
    callbackUrl: string
    /** 单次提交超时毫秒数。 */
    timeout: number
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

/** Porth 终态回调的请求体。 */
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
 * 配置写错时直接抛错，由调用方决定回退，避免悄悄按错误地址运行。
 */
export function resolveObservePorthOptions(config: unknown): ObservePorthOptions | undefined {
    const record = config && typeof config === 'object' && !Array.isArray(config) ? (config as Record<string, unknown>) : {}
    if (record.enabled !== true && record.enabled !== 'true') return undefined
    const url = text(record.url)
    const callbackUrl = text(record.callbackUrl)
    if (!url || !/^https?:\/\//i.test(url) || !hostOf(url)) throw new Error('Nacos porth.url 必须是带主机的 http(s) 地址')
    if (!callbackUrl || !/^https?:\/\//i.test(callbackUrl) || !hostOf(callbackUrl))
        throw new Error('Nacos porth.callbackUrl 必须是带主机的 http(s) 地址')
    const timeout = Number(record.timeout ?? OBSERVE_PORTH_DEFAULT_TIMEOUT_MS)
    if (!Number.isInteger(timeout) || timeout < 100) throw new Error('Nacos porth.timeout 必须是不小于 100 的整数毫秒数')
    return { url, callbackUrl, timeout }
}

/** Porth 的幂等键：短信ID不超过 64 位时直接用，超长取 sha256 保证长度和稳定性。 */
export function porthIdempotencyKey(msgId: string): string {
    return msgId.length <= PORTH_IDEMPOTENCY_KEY_MAX_LENGTH ? msgId : createHash('sha256').update(msgId).digest('hex')
}

/** 构造 Porth 的 callback_url：定位信息放进 query，回调时无需查映射表。 */
export function porthCallbackUrl(base: string, target: PorthCallbackTarget): string {
    const url = new URL(base)
    url.searchParams.set('msgId', target.msgId)
    url.searchParams.set('msgKeyId', String(target.msgKeyId))
    url.searchParams.set('simbankKeyId', String(target.simbankKeyId))
    url.searchParams.set('portKeyId', String(target.portKeyId))
    return url.toString()
}

/**
 * Porth 终态 → SIMBANK 回执状态；其余状态返回 undefined，不产生回执。
 * 文案按运营商 DLR 回执口径书写，不暴露模拟器与"模拟设备"等实现细节：它会随 status_message
 * 写回发送记录并展示在业务界面上。回执来源靠 statusCode 与 Observe 日志区分。
 */
const PORTH_TERMINAL_STATUS: Record<string, { sendStatus: 'delivered' | 'failed'; statusCode: string; statusMessage: string }> = {
    delivered: { sendStatus: 'delivered', statusCode: 'DELIVERED', statusMessage: '运营商回执：短信已送达（DELIVRD）' },
    failed: { sendStatus: 'failed', statusCode: 'FAILED', statusMessage: '运营商回执：短信未送达（UNDELIV）' },
    expired: { sendStatus: 'failed', statusCode: 'EXPIRED', statusMessage: '运营商回执：消息已过期，未在有效期内送达（EXPIRED）' }
}

/**
 * 把 Porth 终态回调转换成现有 SIMBANK 回执。
 * 只推终态，不推 success：Hooks 的 failed 只能覆盖 submitted，delivered 可从 submitted 写入并触发扣费。
 * 定位参数缺失或状态不是终态时返回 undefined。
 */
export function resolvePorthReceipt(
    body: PorthCallbackBody | undefined,
    query: Record<string, unknown>
): SimbankWebhookPayload | undefined {
    const terminal = PORTH_TERMINAL_STATUS[String(body?.status ?? '').toLowerCase()]
    if (!terminal) return undefined
    const msgId = text(query.msgId)
    const msgKeyId = positiveInt(query.msgKeyId)
    if (!msgId || msgKeyId === undefined) return undefined
    const sendTime = typeof body?.occurred_at === 'string' && body.occurred_at.trim() ? body.occurred_at.trim() : new Date().toISOString()
    return {
        msgId,
        msgKeyId,
        simbankKeyId: positiveInt(query.simbankKeyId) ?? 0,
        portKeyId: positiveInt(query.portKeyId) ?? 0,
        sendStatus: terminal.sendStatus,
        statusCode: terminal.statusCode as SimbankWebhookPayload['statusCode'],
        statusMessage: terminal.statusMessage,
        sendTime
    }
}

/** Porth 提交客户端：把一条短信提交给 Porth，终态回执由 Porth 回调 Observe 的 HTTP 入口。 */
@Injectable()
export class ObservePorthService {
    private readonly logger = new Logger(ObservePorthService.name)
    /** HTTP 提交实现；测试时可替换。 */
    public post: typeof fetch = (input, init) => fetch(input, init)

    constructor(private readonly configService: ConfigService) {}

    /** 每次读取最新配置，Nacos 修改 porth 后无需重启。 */
    public options(): ObservePorthOptions | undefined {
        return resolveObservePorthOptions(this.configService.get('porth'))
    }

    /** 提交一条短信；Porth 返回非 2xx 或不可达时抛错，由 Observe 记为设备失败并推送 failed 回执。 */
    public async submit(target: ObservePorthSubmitTarget, options: ObservePorthOptions): Promise<string> {
        const body = {
            from_number: target.fromNumber,
            to_number: target.toNumber,
            message: target.content,
            idempotency_key: porthIdempotencyKey(target.msgId),
            callback_url: porthCallbackUrl(options.callbackUrl, target)
        }
        const response = await this.post(options.url, {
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
