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
import type { StorageGarageConfig } from '@/modules/storage/storage.options'
import * as StorageConst from '@/modules/storage/storage.constants'
import type * as StorageDto from '@/modules/storage/dto/storage.dto'

/** 对象元数据。etag 已去掉首尾引号。 */
export interface StorageObjectMetadata {
    key: string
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

export interface StoragePutObjectInput extends StorageObjectKeyInput {
    contentBase64: string
    contentType?: string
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
}

/** 校验对象键，拒绝空键、斜杠开头、反斜杠、路径穿越和控制字符。 */
export function normalizeObjectKey(value: string): string {
    const key = value?.trim() ?? ''
    if (!key) {
        throw new BadRequestException('对象键不能为空')
    }
    if (key.length > StorageConst.STORAGE_MAX_OBJECT_KEY_LENGTH) {
        throw new BadRequestException('对象键不能超过1024个字符')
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

/** 校验 Base64 后的文件内容，并转回原始字节。 */
export function decodeObjectContent(value: string | undefined): Buffer {
    if (typeof value !== 'string' || !value.trim()) {
        throw new BadRequestException('文件内容不能为空')
    }
    const buffer = Buffer.from(value, 'base64')
    if (buffer.length === 0) {
        throw new BadRequestException('文件内容不能为空')
    }
    return buffer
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

    /** 写入对象字节，返回对象元数据。 */
    public async putObject(input: StoragePutObjectInput): Promise<StorageObjectMetadata> {
        const key = normalizeObjectKey(input.key)
        const buffer = decodeObjectContent(input.contentBase64)
        if (buffer.length > StorageConst.STORAGE_MAX_UPLOAD_BYTES) {
            throw new PayloadTooLargeException('经存储服务上传的对象不能超过20MB，请改用预签名上传')
        }
        const contentType = input.contentType?.trim() || 'application/octet-stream'
        try {
            const result = await this.s3.send(
                new PutObjectCommand({
                    Bucket: this.config.bucket,
                    Key: key,
                    Body: buffer,
                    ContentType: contentType
                })
            )
            return this.metadata(key, buffer.length, contentType, result.ETag || '', new Date().toISOString())
        } catch (error) {
            throw this.toException(error)
        }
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
                result.LastModified?.toISOString() || ''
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
                    result.LastModified?.toISOString() || ''
                ),
                buffer
            }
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
                        item.LastModified?.toISOString() || ''
                    )
                ),
                prefixes: (result.CommonPrefixes ?? []).map(item => item.Prefix || '').filter(Boolean)
            }
        } catch (error) {
            throw this.toException(error)
        }
    }

    /** 用公网客户端生成预签名。上传时把 content-type 纳入签名。 */
    public async presign(
        method: 'GET' | 'PUT',
        input: StoragePresignInput
    ): Promise<{ url: string; method: 'GET' | 'PUT'; headers: Record<string, string>; expiresAt: string; bucket: string; key: string }> {
        const objectKey = normalizeObjectKey(input.key)
        const expiresIn = Math.min(
            input.expiresIn == null ? StorageConst.STORAGE_DEFAULT_EXPIRES_IN : input.expiresIn,
            StorageConst.STORAGE_MAX_EXPIRES_IN
        )
        const contentType = method === 'PUT' ? input.contentType?.trim() || undefined : undefined
        const command =
            method === 'PUT'
                ? new PutObjectCommand({ Bucket: this.config.bucket, Key: objectKey, ContentType: contentType })
                : new GetObjectCommand({ Bucket: this.config.bucket, Key: objectKey })
        const url = await getSignedUrl(this.publicS3, command, {
            expiresIn,
            signableHeaders: contentType ? new Set(['content-type']) : undefined
        })
        return {
            url,
            method,
            headers: contentType ? { 'content-type': contentType } : {},
            expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
            bucket: this.config.bucket,
            key: objectKey
        }
    }

    /** 去掉 ETag 引号，统一成对外元数据。 */
    private metadata(key: string, size: number, contentType: string, etag: string, lastModified: string): StorageObjectMetadata {
        return { key, size, contentType, etag: etag.replace(/^"|"$/g, ''), lastModified }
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
