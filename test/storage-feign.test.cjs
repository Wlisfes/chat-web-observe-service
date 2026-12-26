const test = require('node:test')
const assert = require('node:assert/strict')
const feign = require('../dist/feign/feign.controller')
const feignService = require('../dist/feign/feign.service')
const feignModule = require('../dist/feign/feign.module')
const bootstrap = require('../deploy/bootstrap-nacos-config.cjs')
const { encodeFeignHeaderValue } = require('@wlisfes/chat-web-base-schema/feign')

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
    assert.equal(methods.length, 6)
    // 上传接口本身只声明路由与 dispatch；对象键生成、上传 Garage 与落库由 storage 服务实现。
    assert.equal(typeof schema.FeignClientStorageManager.prototype.uploadStorageBuffer, 'undefined')
    assert.ok(methods.includes('httpBaseStorageUploadObject'))
    // 按文件 ID 查询文件信息统一走 httpBaseStorageObjectResolver；已废弃的 file/resolve、presign/download、presign/upload 不再存在。
    assert.ok(methods.includes('httpBaseStorageObjectResolver'))
    assert.ok(!methods.includes('httpBaseStorageFileResolver'))
    assert.ok(!methods.includes('httpBaseStoragePresignDownload'))
    // 浏览器禁止直传 Garage，上传只保留服务间 httpBaseStorageUploadObject，预签名上传接口已移除。
    assert.ok(!methods.includes('httpBaseStoragePresignUpload'))
    const serviceMethods = Object.getOwnPropertyNames(feignService.FeignService.prototype).filter(name => name.startsWith('httpBase'))
    assert.deepEqual(serviceMethods.sort(), methods.sort())
})

test('storage feign controller inherits the upload route and binary dispatch without overriding it', () => {
    const schema = require('@wlisfes/chat-web-base-schema/feign')
    const { PATH_METADATA, METHOD_METADATA, ROUTE_ARGS_METADATA } = require('@nestjs/common/constants')
    // 上传路由与参数绑定元数据都来自共享声明，FeignController 不再覆写或复制元数据。
    assert.equal(Object.getOwnPropertyDescriptor(feign.FeignController.prototype, 'httpBaseStorageUploadObject'), undefined)
    const routePath = Reflect.getMetadata(PATH_METADATA, feign.FeignController.prototype.httpBaseStorageUploadObject)
    assert.equal(routePath, '/feign/storage/object/upload')
    assert.equal(Reflect.getMetadata(METHOD_METADATA, feign.FeignController.prototype.httpBaseStorageUploadObject), 1)
    const routeArgs = Reflect.getMetadata(ROUTE_ARGS_METADATA, feign.FeignController, 'httpBaseStorageUploadObject')
    assert.ok(routeArgs && Object.keys(routeArgs).length > 0)
    // 共享客户端声明 requestType=binary，FeignWebClient 据此在服务端还原原始字节与请求头元数据。
    assert.equal(
        schema.getFeignMethodDefinitions(schema.FeignClientStorageManager).get('httpBaseStorageUploadObject').requestType,
        'binary'
    )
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

test('storage feign client downloads raw binary content without JSON envelope', async () => {
    const schema = require('@wlisfes/chat-web-base-schema/feign')
    let request
    const config = {
        get(key, fallback) {
            const values = { 'gateway.feign.url': 'http://gateway.internal:5000', 'gateway.feign.timeout': 5000 }
            return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : fallback
        }
    }
    const payload = Buffer.from('号码,13800138000\n')
    const factory = new schema.FeignClientFactory(config, async (url, init) => {
        request = { url: String(url), init }
        return new Response(payload, { status: 200, headers: { 'content-type': 'application/octet-stream' } })
    })
    const result = await factory.create(schema.FeignClientStorageManager).httpBaseStorageObjectDownload('Bearer token', {
        key: 'sms/sheet/a.xlsx'
    })
    assert.ok(Buffer.isBuffer(result))
    assert.deepEqual(result, payload)
    assert.equal(request.url, 'http://gateway.internal:5000/feign/storage/object/download')
    assert.equal(request.init.headers.get('authorization'), 'Bearer token')
})

test('storage feign client binary download surfaces JSON errors as exceptions', async () => {
    const schema = require('@wlisfes/chat-web-base-schema/feign')
    const config = {
        get(key, fallback) {
            const values = { 'gateway.feign.url': 'http://gateway.internal:5000', 'gateway.feign.timeout': 5000 }
            return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : fallback
        }
    }
    const factory = new schema.FeignClientFactory(config, async () => {
        return new Response(JSON.stringify({ code: 404, message: '对象不存在' }), {
            status: 404,
            headers: { 'content-type': 'application/json' }
        })
    })
    await assert.rejects(
        () => factory.create(schema.FeignClientStorageManager).httpBaseStorageObjectDownload('Bearer token', { key: 'sms/sheet/x' }),
        /对象不存在/
    )
})

test('httpBaseStorageUploadObject uploads raw bytes and returns the storage file record fields', async () => {
    const schema = require('@wlisfes/chat-web-base-schema/feign')
    const config = {
        get(key, fallback) {
            const values = { 'gateway.feign.url': 'http://gateway.internal:5000', 'gateway.feign.timeout': 5000 }
            return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : fallback
        }
    }
    const calls = []
    const data = {
        fileId: '680b5a6e-6054-42ea-a3f7-e9032630471b',
        fileName: '680b5a6e-6054-42ea-a3f7-e9032630471b.xlsx',
        fileKey: 'sms/sheet/680b5a6e-6054-42ea-a3f7-e9032630471b',
        fileSize: 5,
        fileUrl: 'https://garage.example/web/sms/sheet/680b5a6e-6054-42ea-a3f7-e9032630471b?X-Amz-Expires=900',
        expire: '2026-12-26 10:15:00',
        bucket: 'web',
        source: 'chat-web-sms-service'
    }
    const factory = new schema.FeignClientFactory(config, async (url, init) => {
        calls.push({ url: String(url), init })
        return new Response(JSON.stringify({ data, code: 200, message: '成功' }), {
            status: 200,
            headers: { 'content-type': 'application/json' }
        })
    })
    const client = factory.create(schema.FeignClientStorageManager)
    const result = await client.httpBaseStorageUploadObject('Bearer token', {
        folder: 'sms/sheet',
        fileName: '1000条号码文件.xlsx',
        buffer: Buffer.from('hello'),
        contentType: 'text/plain',
        source: 'chat-web-sms-service',
        createBy: '2149446185344106496'
    })
    assert.deepEqual(result, data)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, 'http://gateway.internal:5000/feign/storage/object/upload')
    assert.equal(calls[0].init.method, 'POST')
    assert.equal(calls[0].init.headers.get('authorization'), 'Bearer token')
    // 元数据由框架层自动编码后放入 x-feign-* 请求头，调用方不手工编码请求头。
    assert.equal(calls[0].init.headers.get('x-feign-folder'), encodeURIComponent('sms/sheet'))
    assert.equal(calls[0].init.headers.get('x-feign-filename'), encodeURIComponent('1000条号码文件.xlsx'))
    assert.equal(calls[0].init.headers.get('x-feign-contenttype'), encodeURIComponent('text/plain'))
    assert.equal(calls[0].init.headers.get('x-feign-source'), encodeURIComponent('chat-web-sms-service'))
    assert.equal(calls[0].init.headers.get('x-feign-createby'), encodeURIComponent('2149446185344106496'))
    // 文件内容走原始字节请求体，不是 JSON。
    assert.equal(calls[0].init.headers.get('content-type'), 'application/octet-stream')
    assert.equal(calls[0].init.headers.get('x-feign-raw-body'), '1')
    assert.ok(calls[0].init.body instanceof Uint8Array)
    assert.deepEqual(Buffer.from(calls[0].init.body), Buffer.from('hello'))

    // fileName 是 Feign 上传的必填元数据，缺失时调用端直接拒绝，不发出请求。
    await assert.rejects(
        () =>
            client.httpBaseStorageUploadObject('Bearer token', {
                folder: 'sms/sheet',
                buffer: Buffer.from('hello'),
                contentType: 'text/plain'
            }),
        /fileName/
    )
    assert.equal(calls.length, 1)
})

test('storage feign controller dispatches upload with the collected raw body and decoded headers', async () => {
    const schema = require('@wlisfes/chat-web-base-schema/feign')
    const { RAW_BODY_SYMBOL } = require('@wlisfes/chat-web-base-schema/utils')
    const serviceConfig = {
        get(key, fallback) {
            const values = {
                'gateway.feign.url': 'http://gateway.internal:5000',
                'gateway.feign.timeout': 5000,
                'gateway.feign.service_token': 'service-token-1234567890'
            }
            return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : fallback
        }
    }
    const received = []
    const feignService = {
        httpBaseStorageUploadObject: async (authorization, input) => {
            received.push({ authorization, input })
            return {
                fileId: 'fid',
                fileName: 'fid.xlsx',
                fileKey: 'sms/sheet/fid',
                fileSize: input.buffer.byteLength,
                fileUrl: 'https://garage.example/web/sms/sheet/fid',
                bucket: 'web',
                source: input.source
            }
        }
    }
    // 服务端 Controller 和普通宿主服务一样只在构造函数里注入实现，路由与参数绑定全部继承共享声明。
    const controller = new feign.FeignController(feignService, serviceConfig)
    // 服务端实际收到的入参：业务字段由 FeignWebClient 从 x-feign-* 请求头解码后拼回入参对象。
    const request = {
        headers: {
            'x-feign-raw-body': schema.FEIGN_RAW_BODY_HEADER_VALUE,
            'x-feign-folder': schema.encodeFeignHeaderValue('sms/sheet'),
            'x-feign-filename': schema.encodeFeignHeaderValue('1000条号码文件.xlsx'),
            'x-feign-contenttype': schema.encodeFeignHeaderValue('application/vnd.ms-excel'),
            'x-feign-source': schema.encodeFeignHeaderValue('chat-web-sms-service'),
            'x-feign-createby': schema.encodeFeignHeaderValue('2149446185344106496')
        }
    }
    request[RAW_BODY_SYMBOL] = Buffer.from('号码文件')
    const result = await controller.httpBaseStorageUploadObject('Bearer service-token-1234567890', request)
    assert.equal(result.fileId, 'fid')
    assert.deepEqual(received[0].authorization, 'Bearer service-token-1234567890')
    assert.equal(received[0].input.folder, 'sms/sheet')
    assert.equal(received[0].input.fileName, '1000条号码文件.xlsx')
    assert.equal(received[0].input.contentType, 'application/vnd.ms-excel')
    assert.equal(received[0].input.source, 'chat-web-sms-service')
    assert.equal(received[0].input.createBy, '2149446185344106496')
    assert.deepEqual(received[0].input.buffer, Buffer.from('号码文件'))

    // 请求头未带 createBy 时，FeignService 按鉴权凭据前段回退为 feign:<摘要>。
    const withoutCreateBy = { ...request, headers: { ...request.headers } }
    delete withoutCreateBy.headers['x-feign-createby']
    withoutCreateBy[RAW_BODY_SYMBOL] = request[RAW_BODY_SYMBOL]
    await controller.httpBaseStorageUploadObject('Bearer service-token-1234567890', withoutCreateBy)
    assert.equal(received[1].input.createBy, undefined)

    // 真实 FeignService 处理：未传 createBy 时回退为 feign:<凭据前段>，并拼出 StorageService 的普通入参。
    const uploadCalls = []
    const { FeignService: StorageFeignService } = require('../dist/feign/feign.service')
    const realFeignService = new StorageFeignService({
        uploadObject: async (input, content, createBy) => {
            uploadCalls.push({ input, content, createBy })
            return {
                fileId: 'fid',
                fileKey: 'sms/sheet/fid',
                fileSize: content.byteLength,
                fileUrl: 'https://garage.example/web/sms/sheet/fid',
                bucket: 'web',
                source: input.source
            }
        }
    })
    const realController = new feign.FeignController(realFeignService, serviceConfig)
    await realController.httpBaseStorageUploadObject('Bearer service-token-1234567890', withoutCreateBy)
    assert.equal(uploadCalls[0].createBy, 'feign:service-token')
    assert.deepEqual(uploadCalls[0].content, Buffer.from('号码文件'))
    assert.deepEqual(uploadCalls[0].input, {
        folder: 'sms/sheet',
        fileName: '1000条号码文件.xlsx',
        contentType: 'application/vnd.ms-excel',
        source: 'chat-web-sms-service',
        createBy: 'feign:service-token'
    })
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
