import * as topology from '@/modules/observe/observe.delivered.topology'

/**
 * 设备侧发送驱动：决定 SIMBANK 端口轮到本条短信后，成败与回执由谁产生。
 * 三者共用端口队列、sendInterval、按 msgId 去重的台账和 SIMBANK 回执格式，不改变 Dispatch/Channel/Hooks/Charge。
 *
 * - simulated：本地随机耗时 + failureRate，成功立即推 success、送达进 MQ 延迟队列（原有行为）。
 * - porth：提交 Porth，终态由 Porth 回调 /porth/webhook 转成 SIMBANK 回执。
 * - script：本地按可配剧本产生终态，不推 success，送达走 MQ 延迟队列；可造"永不回执"。
 */
export type ObserveSenderMode = 'simulated' | 'porth' | 'script'

export const OBSERVE_SENDER_MODES: readonly ObserveSenderMode[] = ['simulated', 'porth', 'script']
export const OBSERVE_SENDER_DEFAULT_MODE: ObserveSenderMode = 'simulated'

/** 剧本终态权重；none 表示不产生任何回执，用于验证超时对账。 */
export interface ObserveScriptOutcomes {
    delivered: number
    failed: number
    none: number
}

/** 送达延迟分段：权重 + 毫秒区间，抽样后对齐到已声明的整秒延迟梯度。 */
export interface ObserveScriptDelay {
    weight: number
    minMs: number
    maxMs: number
}

export interface ObserveScriptOptions {
    outcomes: ObserveScriptOutcomes
    delays: ObserveScriptDelay[]
}

/** Nacos `sender` 节点解析结果。 */
export interface ObserveSenderOptions {
    /** 未命中通道覆盖时使用的驱动。 */
    default: ObserveSenderMode
    /** 通道别名 → 驱动，用于按通道灰度，例如只让 OTP 通道走 Porth。 */
    channels: Record<string, ObserveSenderMode>
    /** script 驱动的剧本。 */
    script: ObserveScriptOptions
}

export const OBSERVE_SCRIPT_DEFAULT_OUTCOMES: ObserveScriptOutcomes = { delivered: 90, failed: 8, none: 2 }
export const OBSERVE_SCRIPT_DEFAULT_DELAYS: ObserveScriptDelay[] = [
    { weight: 80, minMs: 1_000, maxMs: 3_000 },
    { weight: 15, minMs: 10_000, maxMs: 30_000 },
    { weight: 5, minMs: 30_000, maxMs: 30_000 }
]

/**
 * 解析 Nacos `sender` 节点；未配置时回退到旧 `porth.enabled` 开关，保证已部署配置无需改动。
 * 配置写错直接抛错，由调用方回退到 simulated，避免悄悄按错误模式运行。
 */
export function resolveObserveSenderOptions(config: unknown, porthEnabled = false): ObserveSenderOptions {
    const record = config && typeof config === 'object' && !Array.isArray(config) ? (config as Record<string, unknown>) : {}
    if (!Object.keys(record).length) {
        return {
            default: porthEnabled ? 'porth' : OBSERVE_SENDER_DEFAULT_MODE,
            channels: {},
            script: { outcomes: { ...OBSERVE_SCRIPT_DEFAULT_OUTCOMES }, delays: OBSERVE_SCRIPT_DEFAULT_DELAYS.map(item => ({ ...item })) }
        }
    }
    const fallback = porthEnabled ? 'porth' : OBSERVE_SENDER_DEFAULT_MODE
    const defaultMode = mode(record.default ?? fallback, 'Nacos sender.default')
    const channels: Record<string, ObserveSenderMode> = {}
    const channelConfig = record.channels
    if (channelConfig !== undefined) {
        if (!channelConfig || typeof channelConfig !== 'object' || Array.isArray(channelConfig))
            throw new Error('Nacos sender.channels 必须是「通道别名: 驱动」对象')
        for (const [alias, value] of Object.entries(channelConfig as Record<string, unknown>)) {
            if (!alias.trim()) throw new Error('Nacos sender.channels 存在空的通道别名')
            channels[alias.trim()] = mode(value, `Nacos sender.channels.${alias}`)
        }
    }
    return { default: defaultMode, channels, script: script(record.script) }
}

/** 按通道别名选驱动，未命中时用 default；别名来自 tb_srm_simbank_message.channelAlias 快照。 */
export function resolveObserveSenderMode(options: ObserveSenderOptions, channelAlias: string | undefined): ObserveSenderMode {
    const alias = typeof channelAlias === 'string' ? channelAlias.trim() : ''
    return (alias && options.channels[alias]) || options.default
}

export type ObserveScriptOutcome = 'delivered' | 'failed' | 'none'

/** 按权重抽一个终态。 */
export function pickObserveScriptOutcome(options: ObserveScriptOptions, random: () => number = Math.random): ObserveScriptOutcome {
    const weights: Array<[ObserveScriptOutcome, number]> = [
        ['delivered', options.outcomes.delivered],
        ['failed', options.outcomes.failed],
        ['none', options.outcomes.none]
    ]
    return weighted(weights, random, 'delivered')
}

/**
 * 按权重抽一段延迟，再在区间内取整秒，最后对齐到拓扑已声明的 1-30 秒梯度。
 * 不对齐会命中未声明的延迟队列，publishDelayed 会直接抛错。
 */
export function pickObserveScriptDelay(options: ObserveScriptOptions, random: () => number = Math.random): number {
    const picked = weighted(
        options.delays.map(item => [item, item.weight] as [ObserveScriptDelay, number]),
        random,
        options.delays[0]
    )
    const span = Math.floor(random() * (Math.floor((picked.maxMs - picked.minMs) / topology.OBSERVE_DELIVERED_DELAY_STEP_MS) + 1))
    const raw = picked.minMs + span * topology.OBSERVE_DELIVERED_DELAY_STEP_MS
    const clamped = Math.min(topology.OBSERVE_DELIVERED_DELAY_MAX_MS, Math.max(topology.OBSERVE_DELIVERED_DELAY_MIN_MS, raw))
    return (
        topology.OBSERVE_DELIVERED_DELAY_MIN_MS +
        Math.floor((clamped - topology.OBSERVE_DELIVERED_DELAY_MIN_MS) / topology.OBSERVE_DELIVERED_DELAY_STEP_MS) *
            topology.OBSERVE_DELIVERED_DELAY_STEP_MS
    )
}

function script(config: unknown): ObserveScriptOptions {
    const record = config && typeof config === 'object' && !Array.isArray(config) ? (config as Record<string, unknown>) : {}
    const outcomes = outcomesOf(record.outcomes)
    const delays = delaysOf(record.delays)
    return { outcomes, delays }
}

function outcomesOf(config: unknown): ObserveScriptOutcomes {
    if (config === undefined) return { ...OBSERVE_SCRIPT_DEFAULT_OUTCOMES }
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Nacos sender.script.outcomes 必须是对象')
    const record = config as Record<string, unknown>
    const result = {} as ObserveScriptOutcomes
    for (const key of ['delivered', 'failed', 'none'] as const) {
        const value = Number(record[key] ?? 0)
        if (!Number.isFinite(value) || value < 0) throw new Error(`Nacos sender.script.outcomes.${key} 必须是不小于 0 的数字`)
        result[key] = value
    }
    if (result.delivered + result.failed + result.none <= 0) throw new Error('Nacos sender.script.outcomes 权重之和必须大于 0')
    return result
}

function delaysOf(config: unknown): ObserveScriptDelay[] {
    if (config === undefined) return OBSERVE_SCRIPT_DEFAULT_DELAYS.map(item => ({ ...item }))
    if (!Array.isArray(config) || !config.length) throw new Error('Nacos sender.script.delays 必须是非空数组')
    const result = config.map((item, index) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`Nacos sender.script.delays[${index}] 必须是对象`)
        const record = item as Record<string, unknown>
        const weight = Number(record.weight)
        const minMs = Number(record.minMs)
        const maxMs = Number(record.maxMs)
        if (!Number.isFinite(weight) || weight < 0) throw new Error(`Nacos sender.script.delays[${index}].weight 必须是不小于 0 的数字`)
        if (!Number.isInteger(minMs) || !Number.isInteger(maxMs) || minMs < topology.OBSERVE_DELIVERED_DELAY_MIN_MS || maxMs < minMs)
            throw new Error(
                `Nacos sender.script.delays[${index}] 的 minMs/maxMs 必须是不小于 ${topology.OBSERVE_DELIVERED_DELAY_MIN_MS} 的整数且 maxMs >= minMs`
            )
        return { weight, minMs, maxMs }
    })
    if (!result.some(item => item.weight > 0)) throw new Error('Nacos sender.script.delays 至少要有一段权重大于 0')
    return result
}

function mode(value: unknown, label: string): ObserveSenderMode {
    const text = typeof value === 'string' ? value.trim() : ''
    if (!OBSERVE_SENDER_MODES.includes(text as ObserveSenderMode))
        throw new Error(`${label} 必须是 ${OBSERVE_SENDER_MODES.join(' / ')} 之一`)
    return text as ObserveSenderMode
}

function weighted<T>(items: Array<[T, number]>, random: () => number, fallback: T): T {
    const total = items.reduce((sum, [, weight]) => sum + Math.max(0, weight), 0)
    if (total <= 0) return fallback
    let cursor = Math.min(0.9999999999, Math.max(0, random())) * total
    for (const [item, weight] of items) {
        cursor -= Math.max(0, weight)
        if (cursor < 0) return item
    }
    return items[items.length - 1][0]
}
