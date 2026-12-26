import { Readable } from 'node:stream'
import { BadGatewayException, BadRequestException, Inject, Injectable, NotFoundException, PayloadTooLargeException } from '@nestjs/common'
import {
    DeleteObjectCommand,
    GetObjectCommand,
    HeadObjectCommand,
    ListObjectsV2Command,
    PutObjectCommand,
    S3Client,
    type S3ServiceException
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { moment } from '@wlisfes/chat-web-base-schema/utils'
import type { StorageGarageConfig } from '@/modules/storage/storage.options'
import * as StorageConst from '@/modules/storage/storage.constants'
import type * as StorageDto from '@/modules/storage/dto/storage.dto'

/** 对外返回的时间统一格式：与项目其它服务接口保持一致，不使用 ISO 8601。 */
const STORAGE_TIME_FORMAT = 'YYYY-MM-DD HH:mm:ss'

/** 把 Date 或时间字符串格式化为 `YYYY-MM-DD HH:mm:ss`；空值返回空串。 */
export function formatStorageTime(value?: Date | string | number | null): string {
    if (value === undefined || value === null || value === '') return ''
    return moment(value).format(STORAGE_TIME_FORMAT)
}

/** 对象元数据。etag 已去掉首尾引号。 */
export interface StorageObjectMetadata {
    key: string
    /** 文件 ID，取对象键末尾一段。 */
    id: string
    size: number
    contentType: string
    etag: string
    lastModified: string
}

/** 读取到字节内容的对象。 */
export interface StorageObjectRead extends StorageObjectMetadata {
    buffer: Buffer
}

/** 写入对象、查询、下载、删除、列表的原始入参。 */
export interface StorageObjectKeyInput {
    key: string
}

export interface StorageListObjectInput {
    prefix?: string
    delimiter?: string
    maxKeys?: number
    continuationToken?: string
}

export interface StoragePresignInput extends StorageObjectKeyInput {
    expiresIn?: number
    contentType?: string
    responseContentDisposition?: string
}

/**
 * 把临时下载地址拼成 kkFileView 在线预览地址（checkUrl）。
 *
 * kkFileView 的 url 参数约定：目标地址整体 Base64 后再 encodeURIComponent 拼进查询串。
 * 不能再对目标地址先做一层 encodeURIComponent：编码串里的 `%2F` 会被 kkFileView 4.4 的
 * TrustHostFilter 当成路径分隔符截断域名解析结果（实测抛 NullPointerException 返回 500）；
 * 直接 Base64 原始地址可正常进入 officeweb.ftl 的 LuckySheet 流程。
 * 也不能省掉最外层 encodeURIComponent：Base64 里可能出现 `+`、`/`、`=`，需保证作为查询参数完整传递。
 *
 * 目标地址的末段必须带扩展名：kkFileView 4.1.0 的 WebUtils.encodeUrlFileName 用
 * `substring(lastIndexOf('/') + 1, lastIndexOf('.'))` 从去掉 query 的 URL 截文件名，
 * 对象键没有扩展名时最后一个 `.` 会落到域名里、下标为负抛 StringIndexOutOfBoundsException（500）。
 * 因此上传侧的对象键已改为带扩展名；这里的入参约定同样是「末段带扩展名」。
 * 注意不能改用追加 `fullfilename` 参数的办法兜底：该参数会被拼进签名地址，
 * 破坏 S3 预签名（实测 Garage 返回 403），历史无扩展名对象只能靠迁移或重新上传解决。
 */
export function buildStorageCheckUrl(downloadUrl: string): string {
    const base64 = Buffer.from(downloadUrl, 'utf8').toString('base64')
    return `${StorageConst.STORAGE_KKFILEVIEW_PREVIEW_URL}?url=${encodeURIComponent(base64)}`
}

/** 去掉文件名里的扩展名；没有扩展名（或只有前导点）时原样返回。 */
export function stripFileExtension(name: string): string {
    const dotIndex = name.lastIndexOf('.')
    return dotIndex > 0 ? name.slice(0, dotIndex) : name
}

/** 校验对象键，拒绝空键、斜杠开头、反斜杠、路径穿越和控制字符。 */
export function normalizeObjectKey(value: string): string {
    const key = value?.trim() ?? ''
    if (!key) {
        throw new BadRequestException('对象键不能为空')
    }
    if (key.length > StorageConst.STORAGE_MAX_OBJECT_KEY_LENGTH) {
        throw new BadRequestException(`对象键不能超过${StorageConst.STORAGE_MAX_OBJECT_KEY_LENGTH}个字符`)
    }
    if (key.startsWith('/') || key.includes('\\') || key.split('/').includes('..')) {
        throw new BadRequestException('对象键不能以斜杠开头，也不能包含路径穿越')
    }
    if (hasControlCharacter(key)) {
        throw new BadRequestException('对象键包含非法字符')
    }
    return key
}

/** 校验列表前缀。空前缀表示从桶根开始。 */
export function normalizePrefix(value?: string): string {
    if (value == null || value.trim() === '') {
        return ''
    }
    return normalizeObjectKey(value)
}

/** 拒绝 ASCII 控制字符，避免对象键被截断或注入。 */
function hasControlCharacter(value: string): boolean {
    for (let index = 0; index < value.length; index += 1) {
        const code = value.charCodeAt(index)
        if (code <= 31 || code === 127) {
            return true
        }
    }
    return false
}

/** 把 S3 SDK 返回的流读成 Buffer。 */
async function readBodyBuffer(body: unknown): Promise<Buffer> {
    if (!body) {
        return Buffer.alloc(0)
    }
    const bodyWithBytes = body as { transformToByteArray?: () => Promise<Uint8Array>; transformToString?: () => Promise<string> }
    if (typeof bodyWithBytes.transformToByteArray === 'function') {
        return Buffer.from(await bodyWithBytes.transformToByteArray())
    }
    if (body instanceof Readable) {
        const chunks: Buffer[] = []
        for await (const chunk of body) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array))
        }
        return Buffer.concat(chunks)
    }
    if (typeof (body as AsyncIterable<Uint8Array>)[Symbol.asyncIterator] === 'function') {
        const chunks: Buffer[] = []
        for await (const chunk of body as AsyncIterable<Uint8Array>) {
            chunks.push(Buffer.from(chunk))
        }
        return Buffer.concat(chunks)
    }
    return Buffer.from(String(body))
}

/** 使用已注入的 S3 客户端执行 Garage 操作。 */
@Injectable()
export class StorageUtilsService {
    constructor(
        @Inject(StorageConst.STORAGE_S3) private readonly s3: S3Client,
        @Inject(StorageConst.STORAGE_PUBLIC_S3) private readonly publicS3: S3Client,
        @Inject(StorageConst.STORAGE_S3_CONFIG) private readonly config: StorageGarageConfig
    ) {}

    /** 当前使用的存储桶。 */
    public getBucket(): string {
        return this.config.bucket
    }

    /** 查询对象元数据。不存在时抛出 404。 */
    public async headObject(key: string): Promise<StorageObjectMetadata> {
        const objectKey = normalizeObjectKey(key)
        try {
            const result = await this.s3.send(new HeadObjectCommand({ Bucket: this.config.bucket, Key: objectKey }))
            return this.metadata(
                objectKey,
                result.ContentLength ?? 0,
                result.ContentType || 'application/octet-stream',
                result.ETag || '',
                formatStorageTime(result.LastModified)
            )
        } catch (error) {
            throw this.toException(error)
        }
    }

    /** 查询对象是否存在。不存在返回 false，不抛异常。 */
    public async existObject(key: string): Promise<{ key: string; exists: boolean }> {
        const objectKey = normalizeObjectKey(key)
        try {
            await this.s3.send(new HeadObjectCommand({ Bucket: this.config.bucket, Key: objectKey }))
            return { key: objectKey, exists: true }
        } catch (error) {
            const sdkError = error as S3ServiceException
            const status = sdkError.$metadata?.httpStatusCode
            if (status === 404 || sdkError.name === 'NotFound' || sdkError.name === 'NoSuchKey') {
                return { key: objectKey, exists: false }
            }
            throw this.toException(error)
        }
    }

    /** 读取对象完整字节内容。 */
    public async getObject(key: string): Promise<StorageObjectRead> {
        const objectKey = normalizeObjectKey(key)
        try {
            const result = await this.s3.send(new GetObjectCommand({ Bucket: this.config.bucket, Key: objectKey }))
            const buffer = await readBodyBuffer(result.Body)
            return {
                ...this.metadata(
                    objectKey,
                    result.ContentLength ?? buffer.length,
                    result.ContentType || 'application/octet-stream',
                    result.ETag || '',
                    formatStorageTime(result.LastModified)
                ),
                buffer
            }
        } catch (error) {
            throw this.toException(error)
        }
    }

    /** 上传对象内容，返回对象元数据。内容为原始字节，按 contentType 写入对象头。 */
    public async putObject(key: string, buffer: Buffer, contentType?: string): Promise<StorageObjectMetadata> {
        const objectKey = normalizeObjectKey(key)
        const resolvedContentType = contentType?.trim() || 'application/octet-stream'
        try {
            const result = await this.s3.send(
                new PutObjectCommand({
                    Bucket: this.config.bucket,
                    Key: objectKey,
                    Body: buffer,
                    ContentType: resolvedContentType,
                    ContentLength: buffer.byteLength
                })
            )
            return this.metadata(objectKey, buffer.byteLength, resolvedContentType, result.ETag || '', formatStorageTime(new Date()))
        } catch (error) {
            throw this.toException(error)
        }
    }

    /** 删除对象。Garage 对不存在的键通常仍返回成功。 */
    public async removeObject(key: string): Promise<{ key: string; deleted: boolean }> {
        const objectKey = normalizeObjectKey(key)
        try {
            await this.s3.send(new DeleteObjectCommand({ Bucket: this.config.bucket, Key: objectKey }))
            return { key: objectKey, deleted: true }
        } catch (error) {
            throw this.toException(error)
        }
    }

    /** 按前缀列出对象和子目录。 */
    public async listObjects(input: StorageListObjectInput): Promise<{
        prefix: string
        delimiter: string
        isTruncated: boolean
        nextContinuationToken?: string
        objects: StorageObjectMetadata[]
        prefixes: string[]
    }> {
        const prefix = normalizePrefix(input.prefix)
        const delimiter = input.delimiter == null ? '/' : input.delimiter
        try {
            const result = await this.s3.send(
                new ListObjectsV2Command({
                    Bucket: this.config.bucket,
                    Prefix: prefix || undefined,
                    Delimiter: delimiter || undefined,
                    MaxKeys: input.maxKeys ?? 100,
                    ContinuationToken: input.continuationToken || undefined
                })
            )
            return {
                prefix,
                delimiter,
                isTruncated: result.IsTruncated === true,
                nextContinuationToken: result.NextContinuationToken || undefined,
                objects: (result.Contents ?? []).map(item =>
                    this.metadata(
                        item.Key || '',
                        item.Size ?? 0,
                        'application/octet-stream',
                        item.ETag || '',
                        formatStorageTime(item.LastModified)
                    )
                ),
                prefixes: (result.CommonPrefixes ?? []).map(item => item.Prefix || '').filter(Boolean)
            }
        } catch (error) {
            throw this.toException(error)
        }
    }

    /** 用公网客户端生成预签名。上传时把 content-type 纳入签名。 */
    /**
     * 用公网客户端生成预签名。上传时把 content-type 纳入签名。
     *
     * GET（下载）签名地址额外返回 checkUrl：把 url 交给 kkFileView 的在线预览入口，
     * 调用方拿 fileUrl 直接下载、拿 checkUrl 直接预览，不必各自再拼编码。
     */
    public async presign(
        method: 'GET' | 'PUT',
        input: StoragePresignInput
    ): Promise<{
        url: string
        checkUrl?: string
        method: 'GET' | 'PUT'
        headers: Record<string, string>
        expire: string
        bucket: string
        key: string
    }> {
        const objectKey = normalizeObjectKey(input.key)
        const expiresIn = Math.min(
            input.expiresIn == null ? StorageConst.STORAGE_DEFAULT_EXPIRES_IN : input.expiresIn,
            StorageConst.STORAGE_MAX_EXPIRES_IN
        )
        const contentType = method === 'PUT' ? input.contentType?.trim() || undefined : undefined
        const responseContentDisposition = method === 'GET' ? input.responseContentDisposition?.trim() || undefined : undefined
        const command =
            method === 'PUT'
                ? new PutObjectCommand({ Bucket: this.config.bucket, Key: objectKey, ContentType: contentType })
                : new GetObjectCommand({
                      Bucket: this.config.bucket,
                      Key: objectKey,
                      ResponseContentDisposition: responseContentDisposition
                  })
        const url = await getSignedUrl(this.publicS3, command, {
            expiresIn,
            signableHeaders: contentType ? new Set(['content-type']) : undefined
        })
        return {
            url,
            checkUrl: method === 'GET' ? buildStorageCheckUrl(url) : undefined,
            method,
            headers: contentType ? { 'content-type': contentType } : {},
            expire: formatStorageTime(new Date(Date.now() + expiresIn * 1000)),
            bucket: this.config.bucket,
            key: objectKey
        }
    }

    /** 去掉 ETag 引号，统一成对外元数据。文件 ID 取对象键末尾一段（去扩展名），上传时即随机 UUID。 */
    private metadata(key: string, size: number, contentType: string, etag: string, lastModified: string): StorageObjectMetadata {
        const id = stripFileExtension(key.split('/').pop() ?? '')
        return { key, id, size, contentType, etag: etag.replace(/^"|"$/g, ''), lastModified }
    }

    /** 把 S3 SDK 错误转成中文 HTTP 异常。已是业务异常的原样抛出。 */
    public toException(error: unknown): Error {
        if (
            error instanceof BadRequestException ||
            error instanceof NotFoundException ||
            error instanceof PayloadTooLargeException ||
            error instanceof BadGatewayException
        ) {
            return error
        }
        const sdkError = error as S3ServiceException
        const status = sdkError.$metadata?.httpStatusCode
        const name = sdkError.name
        const message = sdkError.message || 'Garage 请求失败'
        if (status === 404 || name === 'NotFound' || name === 'NoSuchKey') {
            return new NotFoundException('Garage 对象不存在')
        }
        if (status != null && status >= 400 && status < 500) {
            return new BadRequestException(message)
        }
        if (status != null && status >= 500) {
            return new BadGatewayException('Garage 暂时不可用：' + message)
        }
        return new BadGatewayException('Garage 请求失败：' + message)
    }
}
