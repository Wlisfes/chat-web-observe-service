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

test('base64 content is decoded and blank values are rejected', () => {
    assert.equal(utils.decodeObjectContent(Buffer.from('hello').toString('base64')).toString(), 'hello')
    assert.equal(messageOf(() => utils.decodeObjectContent('')).length > 0, true)
    assert.equal(messageOf(() => utils.decodeObjectContent(undefined)).length > 0, true)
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

test('put object rejects payloads over the transfer limit', async () => {
    const service = new utils.StorageUtilsService(new S3Client({ region: 'garage' }), new S3Client({ region: 'garage' }), config)
    const oversized = Buffer.alloc(constants.STORAGE_MAX_UPLOAD_BYTES + 1).toString('base64')
    await assert.rejects(
        () => service.putObject({ key: 'a/b.bin', contentBase64: oversized }),
        error => error.getStatus() === 413
    )
})
