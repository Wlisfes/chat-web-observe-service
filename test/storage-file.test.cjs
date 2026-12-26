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
                    expiresAt: '2026-12-26T10:15:00.000Z',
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
    assert.match(uploaded[0].key, /^sms\/sheet\/[0-9a-f-]{36}$/)
    assert.deepEqual(uploaded[0].buffer, content)
    assert.equal(uploaded[0].contentType, 'text/csv')
    const expectedFileName = `${uploaded[0].key.split('/').pop()}.csv`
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
                expiresAt: 't',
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
            presign: async () => ({ url: 'x', method: 'GET', headers: {}, expiresAt: 't', bucket: 'web', key: 'x' })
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

test('presignUpload writes the file record with the resolved operator', async () => {
    const { StorageService } = require('../dist/modules/storage/storage.service')
    const recorded = []
    const service = new StorageService(
        {
            presign: async (method, input) => ({
                url: 'https://garage.example/web/' + input.key,
                method,
                headers: {},
                expiresAt: '2026-12-25T10:15:00.000Z',
                bucket: 'web',
                key: input.key
            })
        },
        {
            createRecord: async input => {
                recorded.push(input)
                return input
            }
        },
        { transaction: async () => fakeTransaction([]) }
    )
    const result = await service.presignUpload(
        {
            key: 'sms/sheet/uuid',
            fileName: 'numbers.xlsx',
            fileSize: 1024,
            contentType: 'application/vnd.ms-excel',
            source: 'chat-web-sms-service'
        },
        '2149446185344106496'
    )
    assert.equal(result.key, 'sms/sheet/uuid')
    assert.deepEqual(recorded, [
        {
            fileKey: 'sms/sheet/uuid',
            fileName: 'numbers.xlsx',
            fileSize: 1024,
            bucket: 'web',
            source: 'chat-web-sms-service',
            createBy: '2149446185344106496'
        }
    ])
})
