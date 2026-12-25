const test = require('node:test')
const assert = require('node:assert/strict')
const feign = require('../dist/feign/feign.controller')
const feignService = require('../dist/feign/feign.service')
const feignModule = require('../dist/feign/feign.module')
const bootstrap = require('../deploy/bootstrap-nacos-config.cjs')

test('storage feign controller extends the shared storage client manager', () => {
    const schema = require('@wlisfes/chat-web-base-schema/feign')
    assert.equal(typeof schema.FeignClientStorageManager, 'function')
    assert.equal(Object.getPrototypeOf(feign.FeignController), schema.FeignClientStorageManager)
    assert.equal(typeof feignService.FeignService, 'function')
    assert.equal(typeof feignModule.FeignModule, 'function')
})

test('storage feign service exposes all shared storage implementation methods', () => {
    const schema = require('@wlisfes/chat-web-base-schema/feign')
    const methods = Object.getOwnPropertyNames(schema.FeignClientStorageManager.prototype).filter(name => name.startsWith('httpBase'))
    assert.equal(methods.length, 7)
    // Base64 中转上传已废弃，上传统一走封装的预签名直传方法。
    assert.equal(typeof schema.FeignClientStorageManager.prototype.uploadStorageBuffer, 'function')
    const serviceMethods = Object.getOwnPropertyNames(feignService.FeignService.prototype).filter(name => name.startsWith('httpBase'))
    assert.deepEqual(serviceMethods.sort(), methods.sort())
})

test('storage feign client posts through the gateway storage prefix', async () => {
    const schema = require('@wlisfes/chat-web-base-schema/feign')
    let request
    const config = {
        get(key, fallback) {
            const values = { 'gateway.feign.url': 'http://gateway.internal:5000', 'gateway.feign.timeout': 5000 }
            return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : fallback
        }
    }
    const factory = new schema.FeignClientFactory(config, async (url, init) => {
        request = { url: String(url), init }
        return new Response(JSON.stringify({ data: { key: 'sms/sheet/a.xlsx', deleted: true }, code: 200, message: '成功' }), {
            status: 200,
            headers: { 'content-type': 'application/json' }
        })
    })
    const client = factory.create(schema.FeignClientStorageManager)
    const result = await client.httpBaseStorageObjectDelete('Bearer token', { key: 'sms/sheet/a.xlsx' })
    assert.deepEqual(result, { key: 'sms/sheet/a.xlsx', deleted: true })
    assert.equal(request.url, 'http://gateway.internal:5000/feign/storage/object/delete')
    assert.equal(request.init.method, 'POST')
    assert.equal(request.init.headers.get('authorization'), 'Bearer token')
    assert.equal(request.init.body, JSON.stringify({ key: 'sms/sheet/a.xlsx' }))
})

test('uploadStorageBuffer uploads by directory and signs a temporary download url', async () => {
    const schema = require('@wlisfes/chat-web-base-schema/feign')
    const config = {
        get(key, fallback) {
            const values = { 'gateway.feign.url': 'http://gateway.internal:5000', 'gateway.feign.timeout': 5000 }
            return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : fallback
        }
    }
    const calls = []
    const factory = new schema.FeignClientFactory(config, async (url, init) => {
        calls.push({ url: String(url), body: init.body })
        const data = String(url).endsWith('/feign/storage/presign/upload')
            ? {
                  url: 'https://garage.example/web/sms/sheet/upload?sig=1',
                  method: 'PUT',
                  headers: { 'content-type': 'text/plain' },
                  expiresAt: 't',
                  bucket: 'web',
                  key: JSON.parse(init.body).key
              }
            : String(url).endsWith('/feign/storage/presign/download')
              ? {
                    url: `https://garage.example/web/${JSON.parse(init.body).key}?sig=2`,
                    method: 'GET',
                    headers: {},
                    expiresAt: '2026-12-25T10:15:00.000Z',
                    bucket: 'web',
                    key: JSON.parse(init.body).key
                }
              : undefined
        return new Response(JSON.stringify({ data, code: 200, message: '成功' }), {
            status: 200,
            headers: { 'content-type': 'application/json' }
        })
    })
    const client = factory.create(schema.FeignClientStorageManager)
    const originalFetch = globalThis.fetch
    let uploadedUrl
    globalThis.fetch = async (url, init) => {
        uploadedUrl = { url: String(url), method: init.method, body: init.body }
        return new Response('', { status: 200, headers: { etag: '"abc"' } })
    }
    try {
        const result = await client.uploadStorageBuffer('Bearer token', {
            directory: 'sms/sheet/',
            buffer: Buffer.from('hello'),
            contentType: 'text/plain'
        })
        assert.match(result.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
        assert.equal(result.key, `sms/sheet/${result.id}`)
        assert.equal(result.size, 5)
        assert.equal(result.contentType, 'text/plain')
        assert.equal(result.etag, 'abc')
        assert.equal(result.fileUrl, `https://garage.example/web/sms/sheet/${result.id}?sig=2`)
        assert.equal(result.fileUrlExpiresAt, '2026-12-25T10:15:00.000Z')
        assert.equal(JSON.parse(calls[0].body).key, `sms/sheet/${result.id}`)
        assert.equal(JSON.parse(calls[1].body).key, `sms/sheet/${result.id}`)
        assert.equal(uploadedUrl.url, 'https://garage.example/web/sms/sheet/upload?sig=1')
        assert.equal(uploadedUrl.method, 'PUT')
        assert.ok(uploadedUrl.body instanceof Uint8Array)
    } finally {
        globalThis.fetch = originalFetch
    }
})

test('nacos bootstrap config validates garage and gateway blocks', () => {
    const gateway = ['gateway:', '  feign:', '    service_token: "token"', '  principal:', '    secret: "secret"'].join('\n')
    const garage = [
        'garage:',
        '  endpoint: "http://chat-web-garage:3900"',
        '  region: "garage"',
        '  bucket: "web"',
        '  accessKeyId: "key"',
        '  secretAccessKey: "secret"'
    ].join('\n')
    const content = bootstrap.createStorageConfig(gateway, garage)
    const validated = bootstrap.validateStorageConfig(content)
    assert.match(validated, /port:\s*5100/)
    assert.match(validated, /^garage:/m)
    assert.throws(() => bootstrap.validateStorageConfig(validated.replace('secretAccessKey: "secret"', 'secretAccessKey: ""')), /访问密钥/)
    assert.throws(() => bootstrap.validateStorageConfig(validated.replace(/^server:/m, 'service:')), /server\.port/)
    assert.throws(() => bootstrap.validateStorageConfig(validated.replace('service_token: "token"', 'service_token: ""')), /网关凭据/)
    assert.throws(() => bootstrap.validateStorageConfig(validated.replace(/^garage:/m, 'storage:')), /garage/)
    // 缺少 garage 访问密钥字段本身
    assert.throws(() => bootstrap.validateStorageConfig(validated.replace(/^\s+accessKeyId:.*$/m, '')), /访问密钥/)
})

test('nacos bootstrap top level block extracts a single node', () => {
    const source =
        'server:\n  port: 5060\n\ngarage:\n  bucket: "web"\n  endpoint: "http://chat-web-garage:3900"\n\nredis:\n  host: chat-web-redis\n'
    assert.equal(bootstrap.topLevelBlock(source, 'garage'), 'garage:\n  bucket: "web"\n  endpoint: "http://chat-web-garage:3900"')
    assert.equal(bootstrap.topLevelBlock(source, 'missing'), undefined)
})
