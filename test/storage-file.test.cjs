const test = require('node:test')
const assert = require('node:assert/strict')
const { StorageFileUtilsService } = require('../dist/modules/storage/storage-file.utils.service')

test('resolveCreateBy keeps operator uid and falls back to system', () => {
    const utils = new StorageFileUtilsService({})
    assert.equal(utils.resolveCreateBy('2149446185344106496'), '2149446185344106496')
    assert.equal(utils.resolveCreateBy(' 10241010 '), '10241010')
    assert.equal(utils.resolveCreateBy('12345678901234567890123'.slice(0, 19) + '9'), '1234567890123456789')
    assert.equal(utils.resolveCreateBy('feign:service-token'), 'feign:service-token')
    assert.equal(utils.resolveCreateBy(undefined), 'system')
    assert.equal(utils.resolveCreateBy(''), 'system')
})

test('createRecord stores file id from object key suffix and nullable metadata', async () => {
    const saved = []
    const repository = {
        create: value => value,
        save: async value => {
            saved.push(value)
            return { keyId: saved.length, ...value }
        }
    }
    const utils = new StorageFileUtilsService(repository)

    const full = await utils.createRecord({
        fileKey: 'sms/sheet/680b5a6e-6054-42ea-a3f7-e9032630471b',
        fileName: 'numbers.xlsx',
        fileSize: 2048,
        bucket: 'web',
        source: 'chat-web-sms-service',
        createBy: '2149446185344106496'
    })
    assert.equal(full.fileId, '680b5a6e-6054-42ea-a3f7-e9032630471b')
    assert.equal(full.fileKey, 'sms/sheet/680b5a6e-6054-42ea-a3f7-e9032630471b')
    assert.equal(full.fileName, 'numbers.xlsx')
    assert.equal(full.fileSize, 2048)
    assert.equal(full.bucket, 'web')
    assert.equal(full.source, 'chat-web-sms-service')
    assert.equal(full.createBy, '2149446185344106496')
    assert.equal(full.modifyBy, '2149446185344106496')

    const minimal = await utils.createRecord({ fileKey: 'sms/sheet/uuid-only', bucket: 'web', createBy: 'feign:service-token' })
    assert.equal(minimal.fileId, 'uuid-only')
    assert.equal(minimal.fileName, null)
    assert.equal(minimal.fileSize, undefined)
    assert.equal(minimal.source, null)
    assert.equal(minimal.createBy, 'feign:service-token')
})

/** 事务替身：记录 begin/commit/rollback/release，并暴露 manager 传给 createRecord。 */
function fakeTransaction(events, queryRunnerManager) {
    let active = true
    return {
        manager: queryRunnerManager ?? { tx: true },
        get isTransactionActive() {
            return active
        },
        isReleased: false,
        async commitTransaction() {
            events.push('commit')
            active = false
        },
        async rollbackTransaction() {
            events.push('rollback')
            active = false
        },
        async release() {
            events.push('release')
            this.isReleased = true
        }
    }
}

test('uploadObject uploads bytes, writes the file record and signs a download url', async () => {
    const { StorageService } = require('../dist/modules/storage/storage.service')
    const uploaded = []
    const recorded = []
    const signed = []
    const events = []
    const txManager = { tx: true }
    const service = new StorageService(
        {
            getBucket: () => 'web',
            putObject: async (key, buffer, contentType) => {
                uploaded.push({ key, buffer, contentType })
                return { key, id: key.split('/').pop(), size: buffer.byteLength, contentType, etag: 'abc', lastModified: 't' }
            },
            presign: async (method, input) => {
                signed.push({ method, input })
                return {
                    url: `https://garage.example/web/${input.key}?sig=GET`,
                    checkUrl: `https://kkfileview.example/onlinePreview?url=mock-${input.key}`,
                    method,
                    headers: {},
                    expire: '2026-12-26T10:15:00.000Z',
                    bucket: 'web',
                    key: input.key
                }
            }
        },
        {
            createRecord: async (input, manager) => {
                recorded.push({ input, manager })
                return { fileId: input.fileKey.split('/').pop(), ...input }
            }
        },
        { transaction: async () => fakeTransaction(events, txManager) }
    )
    const content = Buffer.from('hello')
    const result = await service.uploadObject(
        {
            folder: '/sms/sheet/',
            fileName: 'numbers.csv',
            contentType: 'text/csv',
            source: 'chat-web-sms-service'
        },
        content,
        '2149446185344106496'
    )
    assert.equal(uploaded.length, 1)
    // 对象键带扩展名：kkFileView 4.1.0 的 encodeUrlFileName 需要路径末段有 `.`，否则下标为负 500。
    assert.match(uploaded[0].key, /^sms\/sheet\/[0-9a-f-]{36}\.csv$/)
    assert.deepEqual(uploaded[0].buffer, content)
    assert.equal(uploaded[0].contentType, 'text/csv')
    // 调用方传了原始文件名时落库与返回都用原始文件名，不再用 fileId 覆盖。
    const expectedFileName = 'numbers.csv'
    // 记录在事务 manager 内写入，并先于上传；之后才提交事务并释放连接。
    assert.equal(recorded[0].manager, txManager)
    assert.deepEqual(recorded[0].input, {
        fileKey: uploaded[0].key,
        fileName: expectedFileName,
        fileSize: 5,
        bucket: 'web',
        source: 'chat-web-sms-service',
        createBy: '2149446185344106496'
    })
    assert.deepEqual(events, ['commit', 'release'])
    assert.deepEqual(signed, [{ method: 'GET', input: { key: uploaded[0].key } }])
    assert.equal(result.fileKey, uploaded[0].key)
    assert.equal(result.fileId, uploaded[0].key.split('/').pop())
    assert.equal(result.fileName, expectedFileName)
    assert.equal(result.fileSize, 5)
    assert.equal(result.bucket, 'web')
    assert.equal(result.source, 'chat-web-sms-service')
    assert.equal(result.fileUrl, `https://garage.example/web/${uploaded[0].key}?sig=GET`)
    // checkUrl 与 fileUrl 配套返回，由同一个下载预签名地址拼出。
    assert.equal(result.checkUrl, `https://kkfileview.example/onlinePreview?url=mock-${uploaded[0].key}`)
    // 过期时间来自 server 下载预签名的 expire，不由业务层自行计算。
    assert.equal(result.expire, '2026-12-26T10:15:00.000Z')
})

test('uploadObject rejects empty content and supports bucket root', async () => {
    const { StorageService } = require('../dist/modules/storage/storage.service')
    const events = []
    const service = new StorageService(
        {
            getBucket: () => 'web',
            putObject: async key => ({ key, id: key, size: 1, contentType: 'application/octet-stream', etag: '', lastModified: 't' }),
            presign: async (method, input) => ({
                url: `https://garage.example/web/${input.key}`,
                method,
                headers: {},
                expire: 't',
                bucket: 'web',
                key: input.key
            })
        },
        { createRecord: async input => ({ fileId: input.fileKey.split('/').pop(), ...input }) },
        { transaction: async () => fakeTransaction(events) }
    )
    await assert.rejects(() => service.uploadObject({}, Buffer.alloc(0), 'u'), /不能为空/)
    const result = await service.uploadObject({}, Buffer.from('x'), 'u')
    assert.match(result.fileKey, /^[0-9a-f-]{36}$/)
    // 未传 fileName 时回退为「fileId + 扩展名」，保持历史调用方行为。
    assert.equal(result.fileName, result.fileId)
})

test('uploadObject keeps the caller original file name and strips path and control characters', async () => {
    const { StorageService } = require('../dist/modules/storage/storage.service')
    const recorded = []
    const service = new StorageService(
        {
            getBucket: () => 'web',
            putObject: async key => ({ key, id: key, size: 1, contentType: 'application/vnd.ms-excel', etag: '', lastModified: 't' }),
            presign: async (method, input) => ({
                url: `https://garage.example/web/${input.key}`,
                method,
                headers: {},
                expire: 't',
                bucket: 'web',
                key: input.key
            })
        },
        {
            createRecord: async input => {
                recorded.push(input)
                return { fileId: input.fileKey.split('/').pop(), ...input }
            }
        },
        { transaction: async () => fakeTransaction([]) }
    )
    const result = await service.uploadObject(
        { folder: 'sms/sheet', fileName: 'C:\\fakepath\\1000条86方向号码文件.xlsx', contentType: 'application/vnd.ms-excel' },
        Buffer.from('x'),
        'u'
    )
    assert.equal(recorded[0].fileName, '1000条86方向号码文件.xlsx')
    assert.equal(result.fileName, '1000条86方向号码文件.xlsx')
    // 文件名超出表字段 255 位时截断，避免写库失败。
    const longName = `${'a'.repeat(300)}.xlsx`
    const longResult = await service.uploadObject({ fileName: longName }, Buffer.from('x'), 'u')
    assert.equal(longResult.fileName.length, 255)
})

test('uploadObject rolls back the file record when uploading to garage fails', async () => {
    const { StorageService } = require('../dist/modules/storage/storage.service')
    const events = []
    const recorded = []
    const service = new StorageService(
        {
            getBucket: () => 'web',
            putObject: async () => {
                throw new Error('garage down')
            },
            presign: async () => ({ url: 'x', method: 'GET', headers: {}, expire: 't', bucket: 'web', key: 'x' })
        },
        {
            createRecord: async input => {
                recorded.push(input)
                return { fileId: input.fileKey.split('/').pop(), ...input }
            }
        },
        { transaction: async () => fakeTransaction(events) }
    )
    await assert.rejects(
        () => service.uploadObject({ folder: 'sms/sheet', contentType: 'text/plain', source: 'sms' }, Buffer.from('x'), 'u'),
        /garage down/
    )
    // 先落库、再上传；上传失败回滚事务，数据库不会留下指向不存在对象的记录。
    assert.equal(recorded.length, 1)
    assert.deepEqual(events, ['rollback', 'release'])
})

test('uploadObject rolls back and skips garage upload when writing the file record fails', async () => {
    const { StorageService } = require('../dist/modules/storage/storage.service')
    const events = []
    let putCalled = false
    const service = new StorageService(
        {
            getBucket: () => 'web',
            putObject: async () => {
                putCalled = true
            }
        },
        {
            createRecord: async () => {
                throw new Error('db down')
            }
        },
        { transaction: async () => fakeTransaction(events) }
    )
    await assert.rejects(() => service.uploadObject({ contentType: 'text/plain' }, Buffer.from('x'), 'u'), /db down/)
    // 落库失败直接回滚，不会上传对象，也不会产生孤儿对象。
    assert.equal(putCalled, false)
    assert.deepEqual(events, ['rollback', 'release'])
})

test('storage service only exposes feign interfaces and no public HTTP controller', () => {
    const { StorageService } = require('../dist/modules/storage/storage.service')
    const { FeignService } = require('../dist/feign/feign.service')
    const { FeignController } = require('../dist/feign/feign.controller')
    // 浏览器禁止直传 Garage，上传预签名接口整体移除，只保留服务间 httpBaseStorageUploadObject。
    assert.equal(typeof StorageService.prototype.presignUpload, 'undefined')
    assert.equal(typeof FeignService.prototype.httpBaseStoragePresignUpload, 'undefined')
    assert.equal(typeof FeignController.prototype.httpBaseStoragePresignUpload, 'undefined')
    assert.equal(typeof StorageService.prototype.uploadObject, 'function')
    assert.equal(typeof FeignService.prototype.httpBaseStorageUploadObject, 'function')
    // Storage 只对内部服务提供 Feign 接口，不再暴露业务 HTTP Controller。
    assert.throws(() => require('../dist/modules/storage/storage.controller'))
})

test('resolveObject normalizes null fields to undefined and returns undefined when the record is missing', async () => {
    const { StorageService } = require('../dist/modules/storage/storage.service')
    const { StorageFileUtilsService } = require('../dist/modules/storage/storage-file.utils.service')
    const record = {
        fileId: '680b5a6e-6054-42ea-a3f7-e9032630471b',
        fileKey: 'sms/sheet/680b5a6e-6054-42ea-a3f7-e9032630471b',
        fileName: null,
        fileSize: null,
        bucket: 'web',
        source: null
    }
    const fileUtils = new StorageFileUtilsService({
        findOne: async ({ where }) => (where.fileId === record.fileId ? record : null)
    })
    const service = new StorageService(
        {
            presign: async (method, input) => ({
                url: 'https://garage.example/web/' + input.key,
                checkUrl: 'https://kkfileview.example/onlinePreview?url=mock',
                method,
                headers: {},
                expire: '2026-12-25 10:15:00',
                bucket: 'web',
                key: input.key
            })
        },
        fileUtils,
        { transaction: async () => fakeTransaction([]) }
    )
    const found = await service.resolveObject({ fileId: record.fileId })
    assert.equal(found.fileId, record.fileId)
    assert.equal(found.fileName, undefined)
    assert.equal(found.fileSize, undefined)
    assert.equal(found.source, undefined)
    assert.equal(found.bucket, 'web')
    assert.equal(found.fileUrl, 'https://garage.example/web/sms/sheet/680b5a6e-6054-42ea-a3f7-e9032630471b')
    // 表里没有记录时返回 undefined，由调用方决定是否报错。
    assert.equal(await service.resolveObject({ fileId: 'missing' }), undefined)
})

test('resolveObject queries the file record by fileId and returns the six file fields plus freshly signed download url', async () => {
    const { StorageService } = require('../dist/modules/storage/storage.service')
    const queried = []
    const record = {
        fileId: '680b5a6e-6054-42ea-a3f7-e9032630471b',
        fileName: 'numbers.xlsx',
        fileKey: 'sms/sheet/680b5a6e-6054-42ea-a3f7-e9032630471b',
        fileSize: 2048,
        bucket: 'web',
        source: 'chat-web-sms-service'
    }
    const { StorageFileUtilsService } = require('../dist/modules/storage/storage-file.utils.service')
    const fileUtils = new StorageFileUtilsService({
        findOne: async ({ where }) => {
            queried.push(where)
            return where.fileId === record.fileId ? record : null
        }
    })
    const service = new StorageService(
        {
            presign: async (method, input) => ({
                url: 'https://garage.example/web/' + input.key,
                checkUrl: 'https://kkfileview.example/onlinePreview?url=mock',
                method,
                headers: {},
                expire: '2026-12-25 10:15:00',
                bucket: 'web',
                key: input.key
            })
        },
        fileUtils,
        { transaction: async () => fakeTransaction([]) }
    )
    const found = await service.resolveObject({ fileId: '680b5a6e-6054-42ea-a3f7-e9032630471b' })
    assert.deepEqual(queried[0], { fileId: '680b5a6e-6054-42ea-a3f7-e9032630471b' })
    assert.deepEqual(found, {
        fileId: '680b5a6e-6054-42ea-a3f7-e9032630471b',
        fileName: 'numbers.xlsx',
        fileKey: 'sms/sheet/680b5a6e-6054-42ea-a3f7-e9032630471b',
        fileSize: 2048,
        bucket: 'web',
        source: 'chat-web-sms-service',
        fileUrl: 'https://garage.example/web/sms/sheet/680b5a6e-6054-42ea-a3f7-e9032630471b',
        checkUrl: 'https://kkfileview.example/onlinePreview?url=mock',
        expire: '2026-12-25 10:15:00'
    })
    assert.equal(await service.resolveObject({ fileId: 'missing' }), undefined)
})

test('uploadObject returns the same file fields as the file info interface', async () => {
    const { StorageService } = require('../dist/modules/storage/storage.service')
    const service = new StorageService(
        {
            getBucket: () => 'web',
            putObject: async (key, buffer, contentType) => ({
                key,
                id: key.split('/').pop(),
                size: buffer.byteLength,
                contentType,
                etag: '',
                lastModified: 't'
            }),
            presign: async (method, input) => ({
                url: 'https://garage.example/web/' + input.key,
                checkUrl: 'https://kkfileview.example/onlinePreview?url=mock',
                method,
                headers: {},
                expire: '2026-12-25 10:15:00',
                bucket: 'web',
                key: input.key
            })
        },
        {
            // 真实 createRecord 会去掉对象键末段的扩展名（fileId 是纯 UUID），这里保持一致。
            createRecord: async input => ({
                fileId: input.fileKey
                    .split('/')
                    .pop()
                    .replace(/\.[^.]+$/, ''),
                ...input
            })
        },
        { transaction: async () => fakeTransaction([]) }
    )
    const result = await service.uploadObject({ folder: 'sms/sheet', contentType: 'text/csv', source: 'sms' }, Buffer.from('hello'), 'u')
    // 与 resolveObject 一致的文件字段集合。
    for (const field of ['fileId', 'fileName', 'fileKey', 'fileSize', 'bucket', 'source']) {
        assert.ok(field in result, `uploadObject result should contain ${field}`)
    }
    // 文件 ID 是纯 UUID，对象键末段带扩展名：前者用于按 fileId 查询，后者用于 kkFileView 截文件名。
    assert.match(result.fileId, /^[0-9a-f-]{36}$/)
    assert.equal(result.fileKey, `sms/sheet/${result.fileId}.csv`)
    assert.equal(result.fileName, `${result.fileId}.csv`)
    assert.equal(result.fileSize, 5)
    assert.equal(result.bucket, 'web')
    assert.equal(result.source, 'sms')
})
