const test = require('node:test')
const assert = require('node:assert/strict')
const {
    resolveObservePorthOptions,
    porthIdempotencyKey,
    porthCallbackUrl,
    resolvePorthReceipt,
    resolvePorthDlrReceipt,
    parsePorthDlrText,
    ObservePorthService,
    OBSERVE_PORTH_DEFAULT_TIMEOUT_MS,
    PORTH_DLR_MASK,
    PORTH_RECONCILE_MIN_AGE_MS
} = require('../dist/modules/observe/observe.porth')
const { ObservePorthMemoryPendingStore } = require('../dist/modules/observe/observe.porth.pending')
const { ObservePorthController } = require('../dist/modules/observe/observe.porth.controller')

const restOptions = {
    api: 'rest',
    url: 'http://porth:8080/api/v1/sms/send',
    callbackUrl: 'http://chat-web-observe-service:5100/porth/webhook',
    timeout: 3000
}
const kannelOptions = {
    api: 'kannel',
    url: 'http://porth:13013/cgi-bin/sendsms',
    callbackUrl: 'http://chat-web-observe-service:5100/porth/webhook',
    timeout: 3000,
    statusUrl: 'http://porth:8080/api/v1/sms/status'
}

const target = { msgId: 'm1', msgKeyId: 99, simbankKeyId: 3001, portKeyId: 2001 }
const query = { msgId: 'm1', msgKeyId: '99', simbankKeyId: '3001', portKeyId: '2001' }
const message = { ...target, fromNumber: 'ACME', toNumber: '8613900000000', content: 'hello' }
const dlr = (type, text) => ({ ...query, type, text, id: 'smsc-1', porthId: 'p1', ts: '1797601200' })

test('Porth 配置：未启用返回 undefined，未写 api 按 rest，启用时读取地址与超时', () => {
    assert.equal(resolveObservePorthOptions(undefined), undefined)
    assert.equal(resolveObservePorthOptions({ enabled: false, ...kannelOptions }), undefined)
    const { api, ...legacy } = restOptions
    assert.deepEqual(resolveObservePorthOptions({ enabled: true, ...legacy }), restOptions)
    assert.deepEqual(resolveObservePorthOptions({ enabled: true, ...kannelOptions }), kannelOptions)
    assert.equal(
        resolveObservePorthOptions({ enabled: true, url: restOptions.url, callbackUrl: restOptions.callbackUrl }).timeout,
        OBSERVE_PORTH_DEFAULT_TIMEOUT_MS
    )
    assert.throws(() => resolveObservePorthOptions({ enabled: true, ...restOptions, api: 'smpp' }), /porth\.api/)
    assert.throws(() => resolveObservePorthOptions({ enabled: true, url: 'not-a-url', callbackUrl: restOptions.callbackUrl }), /porth\.url/)
    assert.throws(() => resolveObservePorthOptions({ enabled: true, url: restOptions.url, callbackUrl: '127.0.0.1' }), /porth\.callbackUrl/)
    assert.throws(() => resolveObservePorthOptions({ enabled: true, ...restOptions, statusUrl: 'porth' }), /porth\.statusUrl/)
    assert.throws(() => resolveObservePorthOptions({ enabled: true, ...restOptions, timeout: 1 }), /porth\.timeout/)
})

test('幂等键：短短信ID原样使用，超长取稳定哈希且不超过 64 位', () => {
    assert.equal(porthIdempotencyKey('m1'), 'm1')
    const long = 'x'.repeat(100)
    const key = porthIdempotencyKey(long)
    assert.equal(key.length, 64)
    assert.equal(key, porthIdempotencyKey(long))
})

test('回调地址携带定位参数并正确编码；Kannel 回调地址原样保留转义码', () => {
    const url = new URL(porthCallbackUrl(restOptions.callbackUrl, { ...target, msgId: 'a b&c' }))
    assert.equal(url.pathname, '/porth/webhook')
    assert.equal(url.searchParams.get('msgId'), 'a b&c')
    assert.equal(url.searchParams.get('msgKeyId'), '99')
    assert.equal(url.searchParams.get('simbankKeyId'), '3001')
    assert.equal(url.searchParams.get('portKeyId'), '2001')
    assert.equal(url.searchParams.has('type'), false)

    const kannel = porthCallbackUrl(kannelOptions.callbackUrl, target, true)
    assert.equal(
        kannel,
        `${kannelOptions.callbackUrl}?msgId=m1&msgKeyId=99&simbankKeyId=3001&portKeyId=2001&type=%d&text=%A&id=%F&porthId=%I&ts=%T`
    )
})

test('REST 终态转成 SIMBANK 回执，非终态和缺少定位参数时忽略', () => {
    const delivered = resolvePorthReceipt({ message_id: 'p1', status: 'delivered', occurred_at: '2026-12-20T03:00:00Z' }, query)
    assert.equal(delivered.sendStatus, 'delivered')
    assert.equal(delivered.statusCode, 'DELIVERED')
    assert.equal(delivered.msgId, 'm1')
    assert.equal(delivered.msgKeyId, 99)
    assert.equal(delivered.portKeyId, 2001)
    assert.equal(delivered.sendTime, '2026-12-20T03:00:00Z')
    assert.equal(resolvePorthReceipt({ status: 'failed' }, query).sendStatus, 'failed')
    assert.equal(resolvePorthReceipt({ status: 'expired' }, query).statusCode, 'EXPIRED')
    // REST 回调不带失败原因，文案不猜测是哪一种。
    assert.equal(delivered.statusMessage, '运营商回执：短信已送达')
    assert.equal(resolvePorthReceipt({ status: 'failed' }, query).statusMessage, '运营商回执：短信未送达')
    assert.equal(resolvePorthReceipt({ status: 'sent' }, query), undefined)
    assert.equal(resolvePorthReceipt({ status: 'delivered' }, { ...query, msgKeyId: '0' }), undefined)
    assert.equal(resolvePorthReceipt({ status: 'delivered' }, { ...query, msgId: '' }), undefined)
})

test('Kannel 回执按回执正文里的 stat 和 err 生成真实原因', () => {
    const text = 'id:abc sub:001 dlvrd:000 submit date:2612201000 done date:2612201001 stat:UNDELIV err:001 text:hello'
    assert.deepEqual(parsePorthDlrText(text), { stat: 'UNDELIV', err: '001' })
    assert.deepEqual(parsePorthDlrText(undefined), { stat: '', err: '' })

    const delivered = resolvePorthDlrReceipt(dlr('1', 'stat:DELIVRD err:000 text:hello'))
    assert.equal(delivered.sendStatus, 'delivered')
    assert.equal(delivered.statusCode, 'DELIVERED')
    assert.equal(delivered.statusMessage, '运营商回执：短信已送达（DELIVERED，err:000）')
    assert.equal(delivered.sendTime, new Date(1797601200 * 1000).toISOString())
    assert.equal(delivered.msgKeyId, 99)
    assert.equal(delivered.simbankKeyId, 3001)

    const expect = (type, receiptText, sendStatus, statusCode, statusMessage) => {
        const receipt = resolvePorthDlrReceipt(dlr(type, receiptText))
        assert.equal(receipt.sendStatus, sendStatus)
        assert.equal(receipt.statusCode, statusCode)
        assert.equal(receipt.statusMessage, statusMessage)
    }
    expect('2', text, 'failed', 'UNDELIV', '运营商回执：短信未送达（UNDELIV，err:001）')
    expect('2', 'stat:EXPIRED err:001', 'failed', 'EXPIRED', '运营商回执：消息已过期，未在有效期内送达（EXPIRED，err:001）')
    expect('2', 'stat:REJECTD err:001', 'failed', 'REJECTD', '运营商回执：短信被短信中心拒绝（REJECTD，err:001）')
    expect('2', 'stat:DELETED err:001', 'failed', 'DELETED', '运营商回执：短信已被删除（DELETED，err:001）')
    // 未知原因保留回执原文，不套用固定文案。
    expect('2', 'stat:WHATEVER err:042', 'failed', 'FAILED', '运营商回执：短信未送达（stat:WHATEVER err:042）')
    expect('2', '', 'failed', 'FAILED', '运营商回执：短信未送达')
    // 16：短信中心拒绝接收，没有回执正文。
    expect('16', '', 'failed', 'REJECTED', '运营商回执：短信提交被短信中心拒绝（REJECTD）')

    assert.equal(resolvePorthDlrReceipt({ ...dlr('1', ''), msgId: '' }), undefined)
    assert.equal(resolvePorthDlrReceipt({ ...dlr('1', ''), msgKeyId: 'x' }), undefined)
    assert.equal(resolvePorthDlrReceipt(dlr('4', '')), undefined)
    assert.equal(resolvePorthDlrReceipt(query), undefined)
})

test('Kannel 提交：参数放 X-Kannel 请求头，正文是短信内容，响应取 Message-ID', async () => {
    const calls = []
    const service = new ObservePorthService({ get: () => ({ enabled: true, ...kannelOptions }) })
    service.fetch = async (url, init) => {
        calls.push({ url, init })
        return { ok: true, status: 202, text: async () => '0: Accepted for delivery\nMessage-ID: p1\n' }
    }
    const id = await service.submit(message, kannelOptions)
    assert.equal(id, 'p1')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, kannelOptions.url)
    assert.equal(calls[0].init.method, 'POST')
    assert.equal(calls[0].init.headers['content-type'], 'text/plain; charset=UTF-8')
    assert.equal(calls[0].init.headers['x-kannel-from'], 'ACME')
    assert.equal(calls[0].init.headers['x-kannel-to'], '8613900000000')
    assert.equal(calls[0].init.headers['x-kannel-dlr-mask'], String(PORTH_DLR_MASK))
    assert.equal(PORTH_DLR_MASK, 19)
    assert.equal(calls[0].init.headers['x-kannel-dlr-url'], porthCallbackUrl(kannelOptions.callbackUrl, target, true))
    assert.equal(calls[0].init.body, 'hello')
    assert.ok(calls[0].init.signal)
})

test('Kannel 提交被拒或响应缺少 Message-ID 时抛错，并带上 Porth 的拒绝原因', async () => {
    const service = new ObservePorthService({ get: () => ({ enabled: true, ...kannelOptions }) })
    service.fetch = async () => ({ ok: false, status: 403, text: async () => 'Not routable. Do not try again.' })
    await assert.rejects(() => service.submit(message, kannelOptions), /HTTP 403：Not routable\. Do not try again\./)
    service.fetch = async () => ({ ok: true, status: 202, text: async () => '0: Accepted for delivery' })
    await assert.rejects(() => service.submit(message, kannelOptions), /Message-ID/)
})

test('提交失败不记入待终态记录；成功后记录，收到回执即移除', async () => {
    const service = new ObservePorthService({ get: () => ({ enabled: true, ...kannelOptions }) })
    service.fetch = async () => ({ ok: false, status: 503, text: async () => 'Temporal failure, try again later.' })
    await assert.rejects(() => service.submit(message, kannelOptions), /HTTP 503/)
    assert.equal(await service.pendingCount(), 0)

    service.fetch = async () => ({ ok: true, status: 202, text: async () => 'Message-ID: p2' })
    await service.submit(message, kannelOptions)
    assert.equal(await service.pendingCount(), 1)
    await service.settle('m1')
    assert.equal(await service.pendingCount(), 0)
})

test('REST 提交保持旧形态：请求体包含号码内容、幂等键和回调地址', async () => {
    const calls = []
    const service = new ObservePorthService({ get: () => ({ enabled: true, ...restOptions }) })
    service.fetch = async (url, init) => {
        calls.push({ url, init })
        return { ok: true, status: 200, json: async () => ({ message_id: 'p1', status: 'queued' }) }
    }
    const id = await service.submit(message, restOptions)
    assert.equal(id, 'p1')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, restOptions.url)
    assert.equal(calls[0].init.method, 'POST')
    const body = JSON.parse(calls[0].init.body)
    assert.equal(body.from_number, 'ACME')
    assert.equal(body.to_number, '8613900000000')
    assert.equal(body.message, 'hello')
    assert.equal(body.idempotency_key, 'm1')
    assert.equal(new URL(body.callback_url).searchParams.get('msgId'), 'm1')
    assert.ok(calls[0].init.signal)
    assert.equal(await service.pendingCount(), 0)
})

test('Porth 不可用或响应缺少 message_id 时抛错，配置无效时回退本地模拟', async () => {
    const service = new ObservePorthService({ get: () => ({ enabled: true, ...restOptions }) })
    service.fetch = async () => ({ ok: false, status: 503, text: async () => '' })
    await assert.rejects(() => service.submit(message, restOptions), /HTTP 503/)
    service.fetch = async () => ({ ok: true, json: async () => ({}) })
    await assert.rejects(() => service.submit(message, restOptions), /message_id/)
    const invalid = new ObservePorthService({ get: () => ({ enabled: true, url: 'bad' }) })
    assert.equal(invalid.safeOptions(), undefined)
})

test('对账：受理 1 分钟内不查，终态补推回执并移除记录，未到终态保留，404 移除', async () => {
    const pushed = []
    const statuses = new Map([
        ['p1', { status: 'delivered' }],
        ['p2', { status: 'failed' }],
        ['p3', { status: 'sent' }]
    ])
    let clock = 1_000_000
    const service = new ObservePorthService(
        { get: () => ({ enabled: true, ...kannelOptions }) },
        { submitNow: async payload => pushed.push(payload) },
        undefined
    )
    service.now = () => clock
    let seq = 0
    service.fetch = async url => {
        if (url === kannelOptions.url) return { ok: true, status: 202, text: async () => `Message-ID: p${++seq}` }
        const id = url.slice(url.lastIndexOf('/') + 1)
        const body = statuses.get(id)
        if (id === 'p4') return { ok: false, status: 404, json: async () => ({}) }
        return { ok: true, status: 200, json: async () => body }
    }
    for (const msgId of ['a', 'b', 'c', 'd']) {
        await service.submit({ ...message, msgId }, kannelOptions)
    }
    assert.equal(await service.pendingCount(), 4)
    clock += PORTH_RECONCILE_MIN_AGE_MS - 1
    assert.equal(await service.reconcileOnce(), 0)
    assert.equal(pushed.length, 0)

    clock += 2
    assert.equal(await service.reconcileOnce(), 2)
    assert.equal(pushed.length, 2)
    assert.equal(pushed[0].msgId, 'a')
    assert.equal(pushed[0].sendStatus, 'delivered')
    assert.equal(pushed[0].msgKeyId, 99)
    assert.equal(pushed[1].msgId, 'b')
    assert.equal(pushed[1].sendStatus, 'failed')
    assert.equal(pushed[1].statusMessage, '运营商回执：短信未送达')
    assert.equal(await service.pendingCount(), 1)

    // 第二轮：只剩未到终态的记录，404 的已移除。
    statuses.set('p3', { status: 'expired' })
    assert.equal(await service.reconcileOnce(), 1)
    assert.equal(pushed[2].statusCode, 'EXPIRED')
    assert.equal(await service.pendingCount(), 0)
})

test('对账：查询失败保留记录；未配 statusUrl 或使用 rest 接口时跳过', async () => {
    const pushed = []
    const service = new ObservePorthService({ get: () => ({ enabled: true, ...kannelOptions }) }, { submitNow: async p => pushed.push(p) })
    service.now = () => 1_000_000 + PORTH_RECONCILE_MIN_AGE_MS + 1
    await service.track({ ...message, msgId: 'x' }, 'px')
    service.fetch = async () => {
        throw new Error('connect ECONNREFUSED')
    }
    assert.equal(await service.reconcileOnce(), 0)
    assert.equal(await service.pendingCount(), 1)
    assert.equal(pushed.length, 0)

    const noStatusUrl = new ObservePorthService({ get: () => ({ enabled: true, ...kannelOptions, statusUrl: undefined }) })
    assert.equal(await noStatusUrl.reconcileOnce(), 0)
    const rest = new ObservePorthService({ get: () => ({ enabled: true, ...restOptions }) })
    assert.equal(await rest.reconcileOnce(), 0)
})

test('进程内待终态记录：按受理时间排序取最早的一批', async () => {
    const store = new ObservePorthMemoryPendingStore()
    for (const msgId of ['a', 'b', 'c']) await store.add({ msgId, submittedAt: msgId.charCodeAt(0) })
    assert.deepEqual(
        (await store.due(99, 10)).map(record => record.msgId),
        ['a', 'b']
    )
    assert.deepEqual(
        (await store.due(999, 1)).map(record => record.msgId),
        ['a']
    )
    await store.remove('a')
    assert.equal(store.size, 2)
})

test('HTTP 回调入口：GET 回执带失败原因，POST 回执为旧形态，非终态忽略', async () => {
    const pushed = []
    const settled = []
    const controller = new ObservePorthController(
        { submitNow: async payload => pushed.push(payload) },
        { settle: async msgId => settled.push(msgId) }
    )
    const result = await controller.httpBasePorthDlr(dlr('2', 'stat:UNDELIV err:001'))
    assert.deepEqual(result, { msgId: 'm1', accepted: true })
    assert.equal(pushed.length, 1)
    assert.equal(pushed[0].sendStatus, 'failed')
    assert.equal(pushed[0].statusCode, 'UNDELIV')
    assert.equal(pushed[0].statusMessage, '运营商回执：短信未送达（UNDELIV，err:001）')
    assert.deepEqual(settled, ['m1'])

    const ignored = await controller.httpBasePorthDlr({ ...dlr('4', '') })
    assert.equal(ignored.accepted, false)
    assert.equal(pushed.length, 1)

    const rest = await controller.httpBasePorthWebhook({ status: 'delivered', message_id: 'p1' }, query)
    assert.equal(rest.accepted, true)
    assert.equal(pushed[1].sendStatus, 'delivered')
    const restIgnored = await controller.httpBasePorthWebhook({ status: 'sent' }, query)
    assert.equal(restIgnored.accepted, false)
    assert.equal(pushed.length, 2)
})
