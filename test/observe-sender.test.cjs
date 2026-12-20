const test = require('node:test')
const assert = require('node:assert/strict')
const {
    OBSERVE_SENDER_DEFAULT_MODE,
    OBSERVE_SCRIPT_DEFAULT_OUTCOMES,
    resolveObserveSenderOptions,
    resolveObserveSenderMode,
    pickObserveScriptOutcome,
    pickObserveScriptDelay
} = require('../dist/modules/observe/observe.sender')
const topology = require('../dist/modules/observe/observe.delivered.topology')
const { createObserveConfig } = require('../deploy/bootstrap-nacos-config.cjs')

test('发送驱动配置：默认 simulated，未配置 sender 时兼容旧 porth.enabled 开关', () => {
    const defaults = resolveObserveSenderOptions(undefined)
    assert.equal(defaults.default, OBSERVE_SENDER_DEFAULT_MODE)
    assert.deepEqual(defaults.channels, {})
    assert.deepEqual(defaults.script.outcomes, OBSERVE_SCRIPT_DEFAULT_OUTCOMES)
    assert.equal(resolveObserveSenderOptions(undefined, true).default, 'porth', '旧开关仍然生效')
    assert.equal(resolveObserveSenderOptions({}, true).default, 'porth')
})

test('发送驱动配置：按通道别名覆盖，非法模式直接报错', () => {
    const options = resolveObserveSenderOptions({
        default: 'simulated',
        channels: { '1024-460-SOTP-01': 'porth', '1024-460-MRKT-01': 'script' }
    })
    assert.equal(options.default, 'simulated')
    assert.equal(resolveObserveSenderMode(options, '1024-460-SOTP-01'), 'porth')
    assert.equal(resolveObserveSenderMode(options, '1024-460-MRKT-01'), 'script')
    assert.equal(resolveObserveSenderMode(options, '1024-460-NTFY-01'), 'simulated')
    assert.equal(resolveObserveSenderMode(options, undefined), 'simulated')
    assert.equal(resolveObserveSenderMode(options, '  '), 'simulated')
    assert.throws(() => resolveObserveSenderOptions({ default: 'smpp' }), /sender\.default/)
    assert.throws(() => resolveObserveSenderOptions({ channels: { A: 'kannel' } }), /sender\.channels\.A/)
    assert.throws(() => resolveObserveSenderOptions({ channels: [] }), /sender\.channels/)
})

test('剧本权重与延迟分段校验', () => {
    const ok = resolveObserveSenderOptions({
        script: {
            outcomes: { delivered: 80, failed: 20, none: 0 },
            delays: [{ weight: 100, minMs: 1000, maxMs: 3000 }]
        }
    })
    assert.equal(ok.script.outcomes.delivered, 80)
    assert.deepEqual(ok.script.delays, [{ weight: 100, minMs: 1000, maxMs: 3000 }])
    assert.throws(() => resolveObserveSenderOptions({ script: { outcomes: { delivered: 0, failed: 0 } } }), /权重之和/)
    assert.throws(() => resolveObserveSenderOptions({ script: { outcomes: { delivered: -1 } } }), /outcomes\.delivered/)
    assert.throws(() => resolveObserveSenderOptions({ script: { delays: [] } }), /delays/)
    assert.throws(() => resolveObserveSenderOptions({ script: { delays: [{ weight: 0, minMs: 1000, maxMs: 2000 }] } }), /权重大于 0/)
    assert.throws(() => resolveObserveSenderOptions({ script: { delays: [{ weight: 1, minMs: 500, maxMs: 2000 }] } }), /minMs\/maxMs/)
    assert.throws(() => resolveObserveSenderOptions({ script: { delays: [{ weight: 1, minMs: 3000, maxMs: 2000 }] } }), /minMs\/maxMs/)
})

test('剧本终态按权重抽样：delivered / failed / none', () => {
    const { script } = resolveObserveSenderOptions(undefined)
    assert.equal(
        pickObserveScriptOutcome(script, () => 0),
        'delivered'
    )
    assert.equal(
        pickObserveScriptOutcome(script, () => 0.95),
        'failed'
    )
    assert.equal(
        pickObserveScriptOutcome(script, () => 0.99),
        'none'
    )
    const counts = { delivered: 0, failed: 0, none: 0 }
    for (let i = 0; i < 2000; i++) counts[pickObserveScriptOutcome(script)]++
    assert.ok(counts.delivered > counts.failed && counts.failed > counts.none && counts.none > 0)
})

test('剧本延迟始终对齐已声明的 1-30 秒整秒梯度', () => {
    const { script } = resolveObserveSenderOptions(undefined)
    assert.equal(
        pickObserveScriptDelay(script, () => 0),
        topology.OBSERVE_DELIVERED_DELAY_MIN_MS
    )
    assert.equal(
        pickObserveScriptDelay(script, () => 0.9999999999),
        topology.OBSERVE_DELIVERED_DELAY_MAX_MS
    )
    for (let i = 0; i < 500; i++) {
        const delay = pickObserveScriptDelay(script)
        assert.ok(delay >= topology.OBSERVE_DELIVERED_DELAY_MIN_MS && delay <= topology.OBSERVE_DELIVERED_DELAY_MAX_MS)
        assert.equal((delay - topology.OBSERVE_DELIVERED_DELAY_MIN_MS) % topology.OBSERVE_DELIVERED_DELAY_STEP_MS, 0)
    }
    const exceeding = resolveObserveSenderOptions({ script: { delays: [{ weight: 1, minMs: 1000, maxMs: 60000 }] } })
    assert.equal(
        pickObserveScriptDelay(exceeding.script, () => 0.9999999999),
        topology.OBSERVE_DELIVERED_DELAY_MAX_MS,
        '超出梯度时收敛到上限'
    )
})

test('Nacos 配置生成包含 sender 节点且默认不改变现有行为', () => {
    const source = [
        'gateway:',
        '  feign:',
        '    url: http://chat-web-gateway-service:5000',
        '  service_token: abc',
        '  secret: def',
        'rabbitmq:',
        '  vhost: "/chat-sms"',
        '  prefetch: 1'
    ].join('\n')
    const content = createObserveConfig(source, {
        OBSERVE_MYSQL_USERNAME: 'u',
        OBSERVE_MYSQL_PASSWORD: 'p'
    })
    assert.match(content, /^sender:/m)
    assert.match(content, /default: simulated/)
    assert.match(content, /channels: \{\}/)
    assert.match(content, /delivered: 90/)
    assert.match(content, /none: 2/)
    assert.match(content, /^porth:/m)
})
