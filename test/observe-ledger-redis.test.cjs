const test = require('node:test')
const assert = require('node:assert/strict')

const { ObserveSendLedger } = require('../dist/modules/observe/observe.ledger')
const {
    OBSERVE_LEDGER_REDIS_DEFAULT_KEY_PREFIX,
    OBSERVE_LEDGER_REDIS_DEFAULT_TTL_SECONDS,
    resolveObserveLedgerRedisConnection,
    resolveObserveLedgerRedisOptions
} = require('../dist/modules/observe/observe.ledger.redis')

function admission(msgId, accepted = true) {
    return { msgId, accepted, statusCode: 'QUEUED', statusMessage: '已进入端口发送队列', time: '2026-12-20T00:00:00.000Z' }
}

function result(msgId) {
    return { msgId, sendStatus: 'success', statusCode: 'OK', statusMessage: '模拟设备发送成功', sendTime: '2026-12-20T00:00:01.000Z' }
}

/** 内存版远程台账，模拟 Redis 的原子领取与状态快照。 */
function fakeStore() {
    const records = new Map()
    const saves = []
    const releases = []
    return {
        saves,
        releases,
        records,
        fail: false,
        async claim(msgId) {
            if (this.fail) throw new Error('redis down')
            const current = records.get(msgId)
            if (current?.admission) return { claimed: false, record: current }
            if (current) return { claimed: false, record: current }
            records.set(msgId, { state: 'queued' })
            return { claimed: true }
        },
        async save(msgId, patch) {
            if (this.fail) throw new Error('redis down')
            saves.push([msgId, patch])
            records.set(msgId, { ...(records.get(msgId) ?? { state: 'queued' }), ...patch })
        },
        async release(msgId) {
            if (this.fail) throw new Error('redis down')
            releases.push(msgId)
            records.delete(msgId)
        },
        async load(msgId) {
            if (this.fail) throw new Error('redis down')
            return records.get(msgId)
        },
        async waitAdmission(msgId) {
            if (this.fail) throw new Error('redis down')
            return records.get(msgId)
        }
    }
}

test('ledger.redis 配置解析：默认禁用、边界校验', () => {
    assert.deepEqual(resolveObserveLedgerRedisOptions(undefined), {
        enabled: false,
        ttlSeconds: OBSERVE_LEDGER_REDIS_DEFAULT_TTL_SECONDS,
        keyPrefix: OBSERVE_LEDGER_REDIS_DEFAULT_KEY_PREFIX
    })
    assert.deepEqual(resolveObserveLedgerRedisOptions({ redis: { enabled: true, ttlSeconds: 3600, keyPrefix: 'x:y:' } }), {
        enabled: true,
        ttlSeconds: 3600,
        keyPrefix: 'x:y:'
    })
    assert.equal(resolveObserveLedgerRedisOptions({ redis: { enabled: 'true' } }).enabled, true)
    assert.throws(() => resolveObserveLedgerRedisOptions({ redis: { ttlSeconds: 10 } }), /ttlSeconds/)
    assert.throws(() => resolveObserveLedgerRedisOptions({ redis: { keyPrefix: 'bad prefix' } }), /keyPrefix/)
})

test('Redis 连接配置复用 redis 节点并校验 database', () => {
    assert.deepEqual(resolveObserveLedgerRedisConnection({ host: 'chat-web-redis', port: 6379, database: 8, password: 'MTIzNDU2' }), {
        host: 'chat-web-redis',
        port: 6379,
        database: 8,
        password: 'MTIzNDU2',
        connectTimeoutMs: undefined
    })
    assert.equal(resolveObserveLedgerRedisConnection({ host: 'redis', port: '6379' }).database, 8)
    assert.throws(() => resolveObserveLedgerRedisConnection({ port: 6379 }), /host/)
    assert.throws(() => resolveObserveLedgerRedisConnection({ host: 'redis', port: 6379, database: 20 }), /database/)
})

test('Redis 领取后同一 msgId 只受理一次，并写入受理与终态快照', async () => {
    const store = fakeStore()
    const ledger = new ObserveSendLedger(1000, 100, Date.now, () => store)
    let calls = 0
    const admit = async entry => {
        calls++
        entry.accepted = true
        return { admission: admission('m1') }
    }
    const first = await ledger.admit('m1', admit)
    const second = await ledger.admit('m1', admit)
    assert.equal(calls, 1)
    assert.equal(first.msgId, 'm1')
    assert.equal(second, first, '重复提交共用同一个受理 Promise')
    ledger.get('m1').resolve(result('m1'))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(store.records.get('m1').result.sendStatus, 'success')
    assert.equal(store.records.get('m1').state, 'settled')
    assert.equal(store.records.get('m1').admission.statusCode, 'QUEUED')
})

test('已有远端 admission 时直接返回，不执行本地受理函数', async () => {
    const store = fakeStore()
    await store.save('m2', { state: 'queued', admission: admission('m2') })
    const ledger = new ObserveSendLedger(1000, 100, Date.now, () => store)
    let calls = 0
    const got = await ledger.admit('m2', async () => {
        calls++
        return { admission: admission('m2') }
    })
    assert.equal(calls, 0)
    assert.equal(got.statusCode, 'QUEUED')
    assert.equal(ledger.size, 0, '远端命中不占用本地台账')
})

test('retryable 或受理抛错时释放 Redis 键，允许换端口重试', async () => {
    const store = fakeStore()
    const ledger = new ObserveSendLedger(1000, 100, Date.now, () => store)
    await ledger.admit('m3', async () => ({ admission: admission('m3', false), retryable: true }))
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(store.releases, ['m3'])
    assert.equal(store.records.has('m3'), false)
    await assert.rejects(
        ledger.admit('m4', async () => {
            throw new Error('boom')
        }),
        /boom/
    )
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(store.releases.includes('m4'))
})

test('Redis 不可用时降级到内存台账，不阻塞发送', async () => {
    const store = fakeStore()
    store.fail = true
    const warnings = []
    const ledger = new ObserveSendLedger(
        1000,
        100,
        Date.now,
        () => store,
        message => warnings.push(message)
    )
    let calls = 0
    const admit = async () => {
        calls++
        return { admission: admission('m5') }
    }
    await ledger.admit('m5', admit)
    await ledger.admit('m5', admit)
    assert.equal(calls, 1, '降级后仍按内存去重')
    assert.equal(warnings.length, 1, '错误日志限频')
    assert.match(warnings[0], /退回内存去重/)
})

test('hydrate 从远端恢复记录，使重启后 query 能查到终态', async () => {
    const store = fakeStore()
    await store.save('m6', { state: 'settled', accepted: true, admission: admission('m6'), result: result('m6') })
    const ledger = new ObserveSendLedger(1000, 100, Date.now, () => store)
    assert.equal(ledger.get('m6'), undefined)
    await ledger.hydrate('m6')
    const entry = ledger.get('m6')
    assert.equal(entry.remote, true)
    assert.equal(entry.state, 'settled')
    assert.equal(entry.accepted, true)
    assert.equal((await entry.done).sendStatus, 'success')
    assert.equal((await entry.admission).msgId, 'm6')
})

test('惰性 getter：Redis 启动后才就绪也能外置，断线后自动退回内存', async () => {
    const store = fakeStore()
    let ready = false
    const ledger = new ObserveSendLedger(1000, 100, Date.now, () => (ready ? store : undefined))
    await ledger.admit('m7', async () => ({ admission: admission('m7') }))
    assert.equal(store.records.size, 0, '未就绪时使用内存台账')
    ready = true
    await ledger.admit('m8', async () => ({ admission: admission('m8') }))
    assert.equal(store.records.has('m8'), true, '就绪后新短信走 Redis 领取')
    ready = false
    let calls = 0
    const admit = async () => {
        calls++
        return { admission: admission('m9') }
    }
    await ledger.admit('m9', admit)
    await ledger.admit('m9', admit)
    assert.equal(calls, 1, '断线期间仍按内存去重')
})

test('惰性 getter：Redis 启动后才就绪也能外置，断线后自动退回内存', async () => {
    const store = fakeStore()
    let ready = false
    const ledger = new ObserveSendLedger(1000, 100, Date.now, () => (ready ? store : undefined))
    await ledger.admit('m7', async () => ({ admission: admission('m7') }))
    assert.equal(store.records.size, 0, '未就绪时使用内存台账')
    ready = true
    await ledger.admit('m8', async () => ({ admission: admission('m8') }))
    assert.equal(store.records.has('m8'), true, '就绪后新短信走 Redis 领取')
    ready = false
    let calls = 0
    const admit = async () => {
        calls++
        return { admission: admission('m9') }
    }
    await ledger.admit('m9', admit)
    await ledger.admit('m9', admit)
    assert.equal(calls, 1, '断线期间仍按内存去重')
})
