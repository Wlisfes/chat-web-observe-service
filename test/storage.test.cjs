const test = require('node:test')
const assert = require('node:assert/strict')
const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3')
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner')
const utils = require('../dist/modules/storage/storage.utils.service')
const options = require('../dist/modules/storage/storage.options')
const constants = require('../dist/modules/storage/storage.constants')

const config = {
    endpoint: 'http://chat-web-garage:3900',
    publicEndpoint: 'https://chat-web-garage.lisfes.cn',
    region: 'garage',
    bucket: 'web',
    accessKeyId: 'GKEXAMPLE',
    secretAccessKey: 'secret-example',
    forcePathStyle: true
}

function messageOf(fn) {
    try {
        fn()
    } catch (error) {
        return error.message
    }
    return ''
}

test('object key rejects traversal and blank values', () => {
    assert.equal(utils.normalizeObjectKey(' sms/sheet/1/20261225/abc '), 'sms/sheet/1/20261225/abc')
    assert.equal(messageOf(() => utils.normalizeObjectKey('')).length > 0, true)
    assert.equal(messageOf(() => utils.normalizeObjectKey('../secret')).length > 0, true)
    assert.equal(messageOf(() => utils.normalizeObjectKey('/root')).length > 0, true)
    assert.equal(messageOf(() => utils.normalizeObjectKey('a\\b')).length > 0, true)
    assert.equal(messageOf(() => utils.normalizeObjectKey('a\nb')).length > 0, true)
    assert.equal(messageOf(() => utils.normalizeObjectKey('a/../b')).length > 0, true)
    assert.equal(messageOf(() => utils.normalizeObjectKey('a'.repeat(1025))).length > 0, true)
    assert.equal(utils.normalizePrefix(''), '')
    assert.equal(utils.normalizePrefix(undefined), '')
    assert.equal(utils.normalizePrefix('sms/sheet/1/'), 'sms/sheet/1/')
})

test('aws sdk presigned url uses the public path-style endpoint', async () => {
    const client = options.createStorageGarageClient(config, config.publicEndpoint)
    const url = new URL(
        await getSignedUrl(
            client,
            new PutObjectCommand({
                Bucket: config.bucket,
                Key: 'sms/sheet/a b.xlsx',
                ContentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
            }),
            { expiresIn: 900, signableHeaders: new Set(['content-type']) }
        )
    )
    assert.equal(url.origin, 'https://chat-web-garage.lisfes.cn')
    assert.equal(url.pathname, '/web/sms/sheet/a%20b.xlsx')
    assert.equal(url.searchParams.get('X-Amz-Algorithm'), 'AWS4-HMAC-SHA256')
    assert.equal(url.searchParams.get('X-Amz-Expires'), '900')
    assert.match(url.searchParams.get('X-Amz-SignedHeaders'), /content-type/)
    assert.match(url.searchParams.get('X-Amz-SignedHeaders'), /host/)
    assert.match(url.searchParams.get('X-Amz-Signature'), /^[0-9a-f]{64}$/)
    client.destroy()
})

test('storage time values are formatted as yyyy-MM-dd HH:mm:ss', () => {
    const { formatStorageTime } = utils
    // 原始时间仍按 ISO 传入，输出统一成和响应包装 timestamp 一致的格式。
    assert.match(formatStorageTime('2026-12-25T10:00:00.000Z'), /^2026-12-25 \d{2}:00:00$/)
    assert.match(formatStorageTime(new Date('2026-12-25T10:00:00.000Z')), /^2026-12-25 \d{2}:00:00$/)
    assert.equal(formatStorageTime(undefined), '')
    assert.equal(formatStorageTime(null), '')
})

test('presign and object metadata return yyyy-MM-dd HH:mm:ss times', async () => {
    const signed = options.createStorageGarageClient(config, config.publicEndpoint)
    const service = new utils.StorageUtilsService(
        {
            send: async () => ({
                ContentLength: 12,
                ContentType: 'application/vnd.ms-excel',
                ETag: '"abc"',
                LastModified: new Date('2026-12-25T10:00:00.000Z')
            })
        },
        signed,
        config
    )
    const meta = await service.headObject('sms/sheet/a.xlsx')
    assert.match(meta.lastModified, /^2026-12-25 \d{2}:00:00$/)
    assert.equal(meta.lastModified.includes('T'), false)
    const presigned = await service.presign('GET', { key: 'sms/sheet/a.xlsx', expiresIn: 900 })
    assert.match(presigned.expire, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
    assert.equal(presigned.expire.includes('T'), false)
    // 下载预签名配套返回 checkUrl；上传预签名没有可预览的下载地址，不返回。
    assert.equal(presigned.checkUrl, utils.buildStorageCheckUrl(presigned.url))
    const uploadPresign = await service.presign('PUT', { key: 'sms/sheet/a.xlsx', contentType: 'image/png' })
    assert.equal(uploadPresign.checkUrl, undefined)
    signed.destroy()
})

test('missing credentials are rejected before creating a client', () => {
    assert.equal(messageOf(() => options.createStorageGarageClient({ ...config, accessKeyId: '', secretAccessKey: '' })).length > 0, true)
    assert.equal(messageOf(() => options.createStorageGarageClient({ ...config, forcePathStyle: false })).length > 0, true)
})

test('config resolves nacos value, env fallback and defaults', () => {
    const resolved = options.resolveStorageGarageConfig(
        { bucket: 'custom-bucket', endpoint: 'http://garage:3900' },
        { GARAGE_ACCESS_KEY_ID: 'env-key', GARAGE_SECRET_ACCESS_KEY: 'env-secret', GARAGE_REGION: 'env-region' }
    )
    assert.equal(resolved.bucket, 'custom-bucket')
    assert.equal(resolved.endpoint, 'http://garage:3900')
    assert.equal(resolved.publicEndpoint, constants.STORAGE_GARAGE_DEFAULT_PUBLIC_ENDPOINT)
    assert.equal(resolved.region, 'env-region')
    assert.equal(resolved.accessKeyId, 'env-key')
    assert.equal(resolved.secretAccessKey, 'env-secret')
    assert.equal(resolved.forcePathStyle, true)

    const defaults = options.resolveStorageGarageConfig(undefined, {})
    assert.equal(defaults.endpoint, constants.STORAGE_GARAGE_DEFAULT_ENDPOINT)
    assert.equal(defaults.bucket, constants.STORAGE_GARAGE_DEFAULT_BUCKET)
    assert.equal(defaults.region, constants.STORAGE_GARAGE_DEFAULT_REGION)
})

test('buildStorageCheckUrl encodes the download url for kkFileView', () => {
    const downloadUrl = 'https://chat-web-garage.lisfes.cn/web/sms/sheet/a.bin?X-Amz-Expires=900&X-Amz-Signature=abc'
    const checkUrl = utils.buildStorageCheckUrl(downloadUrl)
    const parsed = new URL(checkUrl)
    assert.equal(parsed.origin + parsed.pathname, 'https://chat-web-kkfileview.lisfes.cn/onlinePreview')
    // kkFileView 的 url 参数是「原始地址 Base64 → encodeURIComponent」两步出来的：
    // 取 query 原始值再解一层 URI 编码应得到 Base64 文本，解码 Base64 得到的应是原始目标地址。
    // 注意不能对目标地址先做 encodeURIComponent：其 %2F 会被 kkFileView 4.4 的 TrustHostFilter
    // 当成路径分隔符导致域名解析为空并 500（实测 4.4.0）。
    const rawQuery = checkUrl.split('?url=')[1]
    const base64 = decodeURIComponent(rawQuery)
    assert.equal(base64, Buffer.from(downloadUrl, 'utf8').toString('base64'))
    assert.equal(Buffer.from(base64, 'base64').toString('utf8'), downloadUrl)
    // 原地址里的 & 必须被编码进 url 参数，不能被预览服务当成自己的查询参数。
    assert.equal(rawQuery.includes('&'), false)
})

test('buildStorageCheckUrl keeps the target url extension visible to kkFileView', () => {
    // 回归：kkFileView 4.1.0 的 encodeUrlFileName 用 substring(lastIndexOf('/')+1, lastIndexOf('.'))
    // 从去掉 query 的 url 截文件名，末段没有扩展名时下标为负抛 StringIndexOutOfBoundsException（500）。
    // 所以 checkUrl 里的目标地址末段必须带扩展名，且不能再追加 fullfilename 等额外 query
    // （追加会破坏 S3 预签名，Garage 会返回 403）。
    const downloadUrl = 'https://chat-web-garage.lisfes.cn/web/sms/sheet/189b6195-f2f2-4347-9c83-1c106407ac96.xlsx?X-Amz-Expires=900'
    const checkUrl = utils.buildStorageCheckUrl(downloadUrl)
    const rawQuery = checkUrl.split('?url=')[1]
    const decodedTarget = Buffer.from(decodeURIComponent(rawQuery), 'base64').toString('utf8')
    assert.equal(decodedTarget, downloadUrl)
    // 末段必须含 `.`，否则 kkFileView 会 500。
    const path = decodedTarget.split('?')[0]
    assert.ok(path.lastIndexOf('.') > path.lastIndexOf('/') + 1)
    // 除了 kkFileView 自己的 url 参数，不能再带任何外露参数。
    assert.equal(checkUrl.split('?').length, 2)
})

test('stripFileExtension removes the trailing extension and keeps extension-less names', () => {
    assert.equal(utils.stripFileExtension('189b6195-f2f2-4347-9c83-1c106407ac96.xlsx'), '189b6195-f2f2-4347-9c83-1c106407ac96')
    assert.equal(utils.stripFileExtension('189b6195-f2f2-4347-9c83-1c106407ac96'), '189b6195-f2f2-4347-9c83-1c106407ac96')
    assert.equal(utils.stripFileExtension('.gitignore'), '.gitignore')
})

test('storage utils maps garage errors to business exceptions', () => {
    const service = new utils.StorageUtilsService(new S3Client({ region: 'garage' }), new S3Client({ region: 'garage' }), config)
    const notFound = service.toException({ name: 'NotFound', $metadata: { httpStatusCode: 404 } })
    assert.equal(notFound.getStatus(), 404)
    const badRequest = service.toException({ name: 'AccessDenied', message: 'denied', $metadata: { httpStatusCode: 403 } })
    assert.equal(badRequest.getStatus(), 400)
    const badGateway = service.toException({ name: 'InternalError', message: 'boom', $metadata: { httpStatusCode: 500 } })
    assert.equal(badGateway.getStatus(), 502)
    const passthrough = service.toException(notFound)
    assert.equal(passthrough, notFound)
})
