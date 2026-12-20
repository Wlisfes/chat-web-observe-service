const test = require('node:test')
const assert = require('node:assert/strict')
const {
    resolveObservePorthOptions,
    porthIdempotencyKey,
    porthCallbackUrl,
    resolvePorthReceipt,
    ObservePorthService,
    OBSERVE_PORTH_DEFAULT_TIMEOUT_MS
} = require('../dist/modules/observe/observe.porth')
const { ObservePorthController } = require('../dist/modules/observe/observe.porth.controller')

const options = {
    url: 'http://porth:8080/api/v1/sms/send',
    callbackUrl: 'http://chat-web-observe-service:5100/porth/webhook',
    timeout: 3000
}

const target = { msgId: 'm1', msgKeyId: 99, simbankKeyId: 3001, portKeyId: 2001 }
const query = { msgId: 'm1', msgKeyId: 99, simbankKeyId: 3001, portKeyId: 2001 }

test('Porth 配置：未启用返回 undefined，启用时读取地址与超时', () => {
    assert.equal(resolveObservePorthOptions(undefined), undefined)
    assert.equal(resolveObservePorthOptions({ enabled: false, ...options }), undefined)
    assert.deepEqual(resolveObservePorthOptions({ enabled: true, ...options }), options)
    assert.equal(
        resolveObservePorthOptions({ enabled: true, url: options.url, callbackUrl: options.callbackUrl }).timeout,
        OBSERVE_PORTH_DEFAULT_TIMEOUT_MS
    )
    assert.throws(() => resolveObservePorthOptions({ enabled: true, url: 'not-a-url', callbackUrl: options.callbackUrl }), /porth\.url/)
    assert.throws(() => resolveObservePorthOptions({ enabled: true, url: options.url, callbackUrl: '127.0.0.1' }), /porth\.callbackUrl/)
    assert.throws(() => resolveObservePorthOptions({ enabled: true, ...options, timeout: 1 }), /porth\.timeout/)
})

test('幂等键：短短信ID原样使用，超长取稳定哈希且不超过 64 位', () => {
    assert.equal(porthIdempotencyKey('m1'), 'm1')
    const long = 'x'.repeat(100)
    const key = porthIdempotencyKey(long)
    assert.equal(key.length, 64)
    assert.equal(key, porthIdempotencyKey(long))
})

test('回调地址携带定位参数并正确编码', () => {
    const url = new URL(porthCallbackUrl(options.callbackUrl, { ...target, msgId: 'a b&c' }))
    assert.equal(url.pathname, '/porth/webhook')
    assert.equal(url.searchParams.get('msgId'), 'a b&c')
    assert.equal(url.searchParams.get('msgKeyId'), '99')
    assert.equal(url.searchParams.get('simbankKeyId'), '3001')
    assert.equal(url.searchParams.get('portKeyId'), '2001')
})

test('Porth 终态转成 SIMBANK 回执，非终态和缺少定位参数时忽略', () => {
    const delivered = resolvePorthReceipt({ message_id: 'p1', status: 'delivered', occurred_at: '2026-12-20T03:00:00Z' }, query)
    assert.equal(delivered.sendStatus, 'delivered')
    assert.equal(delivered.statusCode, 'DELIVERED')
    assert.equal(delivered.msgId, 'm1')
    assert.equal(delivered.msgKeyId, 99)
    assert.equal(delivered.portKeyId, 2001)
    assert.equal(delivered.sendTime, '2026-12-20T03:00:00Z')
    assert.equal(resolvePorthReceipt({ status: 'failed' }, query).sendStatus, 'failed')
    assert.equal(resolvePorthReceipt({ status: 'expired' }, query).statusCode, 'EXPIRED')
    assert.equal(resolvePorthReceipt({ status: 'sent' }, query), undefined)
    assert.equal(delivered.statusMessage, '运营商回执：短信已送达（DELIVRD）')
    assert.equal(resolvePorthReceipt({ status: 'failed' }, query).statusMessage, '运营商回执：短信未送达（UNDELIV）')
    assert.equal(resolvePorthReceipt({ status: 'expired' }, query).statusMessage, '运营商回执：消息已过期，未在有效期内送达（EXPIRED）')
    for (const status of ['delivered', 'failed', 'expired']) {
        const message = resolvePorthReceipt({ status }, query).statusMessage
        assert.doesNotMatch(message, /Porth|模拟/)
        assert.match(message, /运营商回执/)
    }
    assert.equal(resolvePorthReceipt({ status: 'queued' }, query), undefined)
    assert.equal(resolvePorthReceipt({ status: 'delivered' }, { ...query, msgKeyId: 0 }), undefined)
    assert.equal(resolvePorthReceipt({ status: 'delivered' }, { ...query, msgId: '' }), undefined)
})

test('提交 Porth：请求体包含号码内容、幂等键和带定位参数的回调地址', async () => {
    const calls = []
    const service = new ObservePorthService({ get: () => ({ enabled: true, ...options }) })
    service.post = async (url, init) => {
        calls.push({ url, init })
        return { ok: true, json: async () => ({ message_id: 'p1', status: 'queued' }) }
    }
    const id = await service.submit({ ...target, fromNumber: 'ACME', toNumber: '8613900000000', content: 'hello' }, options)
    assert.equal(id, 'p1')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, options.url)
    assert.equal(calls[0].init.method, 'POST')
    const body = JSON.parse(calls[0].init.body)
    assert.equal(body.from_number, 'ACME')
    assert.equal(body.to_number, '8613900000000')
    assert.equal(body.message, 'hello')
    assert.equal(body.idempotency_key, 'm1')
    assert.equal(new URL(body.callback_url).searchParams.get('msgId'), 'm1')
    assert.ok(calls[0].init.signal)
    assert.equal(service.options().timeout, 3000)
})

test('Porth 不可用或响应缺少 message_id 时抛错，配置无效时回退本地模拟', async () => {
    const service = new ObservePorthService({ get: () => ({ enabled: true, ...options }) })
    service.post = async () => ({ ok: false, status: 503 })
    await assert.rejects(() => service.submit({ ...target, fromNumber: '', toNumber: '', content: '' }, options), /HTTP 503/)
    service.post = async () => ({ ok: true, json: async () => ({}) })
    await assert.rejects(() => service.submit({ ...target, fromNumber: '', toNumber: '', content: '' }, options), /message_id/)
    const invalid = new ObservePorthService({ get: () => ({ enabled: true, url: 'bad' }) })
    assert.equal(invalid.safeOptions(), undefined)
})

test('HTTP 回调入口：终态推送 Hooks，非终态忽略', async () => {
    const pushed = []
    const controller = new ObservePorthController({ submitNow: async payload => pushed.push(payload) })
    const result = await controller.httpBasePorthWebhook({ status: 'delivered', message_id: 'p1' }, query)
    assert.deepEqual(result, { msgId: 'm1', accepted: true })
    assert.equal(pushed.length, 1)
    assert.equal(pushed[0].sendStatus, 'delivered')
    assert.equal(pushed[0].msgKeyId, 99)
    const ignored = await controller.httpBasePorthWebhook({ status: 'sent' }, query)
    assert.equal(ignored.accepted, false)
    assert.equal(pushed.length, 1)
})
