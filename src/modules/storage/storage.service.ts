import { BadRequestException, Injectable } from '@nestjs/common'
import { randomUUID } from 'node:crypto'
import { DataBaseService } from '@wlisfes/chat-web-base-schema/database'
import type * as Schema from '@wlisfes/chat-web-base-schema/chat-web-storage-mysql'
import { StorageUtilsService, stripFileExtension } from '@/modules/storage/storage.utils.service'
import { StorageFileUtilsService } from '@/modules/storage/storage-file.utils.service'
import * as StorageConst from '@/modules/storage/storage.constants'
import type * as StorageDto from '@/modules/storage/dto/storage.dto'

/** 下载对象返回的原始字节与内容类型。 */
export interface StorageDownloadContent {
    buffer: Buffer
    contentType: string
    key: string
    size: number
}

/** Storage 服务用例。只转调已注入客户端的工具方法，不直接创建 S3Client。 */
@Injectable()
export class StorageService {
    constructor(
        private readonly storageUtilsService: StorageUtilsService,
        private readonly storageFileUtilsService: StorageFileUtilsService,
        private readonly database: DataBaseService
    ) {}

    /**
     * 查询对象元数据，并带上 storage 文件表记录的文件字段。
     *
     * 对象键本身定位桶里的对象，文件字段由 storage 文件表按对象键查出（fileId、fileName、fileSize、bucket、source），
     * 表里没有记录时只保留对象键末尾推断的 fileId 与对象键本身，其余文件字段为空。
     */
    public async resolveObject(input: StorageDto.StorageObjectKeyRequestDto): Promise<StorageDto.StorageObjectInfoResponseDto> {
        const object = await this.storageUtilsService.headObject(input.key)
        const record = await this.storageFileUtilsService.findByFileKey(input.key)
        return {
            ...object,
            ...this.buildFileInfo(record, input.key)
        }
    }

    /** 检查对象是否存在。 */
    public async existObject(input: StorageDto.StorageObjectKeyRequestDto): Promise<StorageDto.StorageObjectExistResponseDto> {
        return this.storageUtilsService.existObject(input.key)
    }

    /** 下载对象原始字节。 */
    public async downloadObject(input: StorageDto.StorageObjectKeyRequestDto): Promise<StorageDownloadContent> {
        const read = await this.storageUtilsService.getObject(input.key)
        return { ...read }
    }

    /** 删除对象。 */
    public async deleteObject(input: StorageDto.StorageObjectKeyRequestDto): Promise<StorageDto.StorageObjectDeleteResponseDto> {
        return this.storageUtilsService.removeObject(input.key)
    }

    /** 按前缀列出对象和子目录。 */
    public async columnObject(input: StorageDto.StorageListObjectRequestDto): Promise<StorageDto.StorageListObjectResponseDto> {
        return this.storageUtilsService.listObjects(input)
    }

    /**
     * 按文件 ID 查询存储文件信息。
     *
     * 文件 ID 即对象键末尾的随机 UUID；查不到记录时返回 undefined，由调用方决定是否报错。
     */
    public async resolveFile(input: StorageDto.StorageFileIdRequestDto): Promise<StorageDto.StorageFileInfoResponseDto | undefined> {
        const record = await this.storageFileUtilsService.findByFileId(input.fileId)
        if (!record) return undefined
        return this.buildFileInfo(record)
    }

    /**
     * 把 storage 文件记录整理成统一返回结构：上传、获取文件信息、获取下载地址三个接口共用。
     *
     * 空值统一归一成 undefined；表里没有记录时（如历史对象或对象键不存在），fileId 取对象键末尾一段，其余文件字段为空。
     */
    private buildFileInfo(record?: Schema.TbStorageFile, fileKey?: string): StorageDto.StorageFileInfoResponseDto {
        const key = record?.fileKey ?? fileKey ?? ''
        return {
            fileId: record?.fileId ?? stripFileExtension(key.split('/').pop() ?? ''),
            fileName: record?.fileName ?? undefined,
            fileKey: key,
            fileSize: record?.fileSize ?? undefined,
            bucket: record?.bucket ?? '',
            source: record?.source ?? undefined
        }
    }

    /**
     * 生成下载预签名地址，并按对象键查 storage 文件表，把 fileId、fileName 等文件记录字段一并返回。
     *
     * 文件字段与「上传对象」「按文件 ID 查询文件信息」使用同一份结构；表里没有记录时 fileId 取对象键末尾一段，其余文件字段为空。
     */
    public async presignDownload(input: StorageDto.StoragePresignRequestDto): Promise<StorageDto.StoragePresignDownloadResponseDto> {
        const presigned = await this.storageUtilsService.presign('GET', input)
        const record = await this.storageFileUtilsService.findByFileKey(presigned.key)
        return {
            ...presigned,
            ...this.buildFileInfo(record, presigned.key)
        }
    }

    /** 生成上传预签名地址，并把本次上传的对象信息写入 storage 文件表。createBy 为操作人账号，由上层传入。 */
    public async presignUpload(
        input: StorageDto.StoragePresignRequestDto,
        createBy?: string
    ): Promise<StorageDto.StoragePresignResponseDto> {
        const presigned = await this.storageUtilsService.presign('PUT', input)
        await this.storageFileUtilsService.createRecord({
            fileKey: presigned.key,
            fileName: input.fileName,
            fileSize: input.fileSize,
            bucket: presigned.bucket,
            source: input.source,
            createBy
        })
        return presigned
    }

    /**
     * 上传对象：按目录生成对象键，在数据库事务内先写入 storage 文件表、再把内容上传到 Garage，成功后才提交事务。
     *
     * 对象键为「folder/随机 UUID.扩展名」，文件 ID 即该 UUID；文件名由 storage 按内容类型生成。
     * 对象键必须带扩展名：kkFileView 4.1.0 的 WebUtils.encodeUrlFileName 会用
     * `substring(lastIndexOf('/')+1, lastIndexOf('.'))` 从无 query 的 URL 里截文件名，
     * 无扩展名时最后一个 `.` 会落到域名里、算出的下标为负导致 StringIndexOutOfBoundsException（500）。
     * fileUrl 是临时下载签名地址，只用于即时返回调用方，不落库。
     *
     * 先落库再上传，上传失败时事务回滚，数据库不会留下指向不存在对象的记录；
     * 未提交前记录对其它连接不可见，其它服务查不到未上传成功的文件。
     */
    public async uploadObject(
        input: StorageDto.StorageUploadObjectRequestDto,
        content: Buffer,
        createBy?: string
    ): Promise<StorageDto.StorageUploadObjectResponseDto> {
        if (!Buffer.isBuffer(content) || content.byteLength === 0) {
            throw new BadRequestException('上传文件内容不能为空')
        }
        const folder = this.normalizeFolder(input.folder)
        const fileId = randomUUID()
        const contentType = input.contentType?.trim() || 'application/octet-stream'
        const fileExtension = this.resolveFileExtension(contentType)
        const fileKey = `${folder ? `${folder}/${fileId}` : fileId}${fileExtension}`
        const queryRunner = await this.database.transaction()
        let record: Awaited<ReturnType<StorageFileUtilsService['createRecord']>>
        try {
            // 文件记录先写进事务，未提交前不影响其它连接；上传对象失败时随事务一起回滚。
            record = await this.storageFileUtilsService.createRecord(
                {
                    fileKey,
                    fileName: `${fileId}${fileExtension}`,
                    fileSize: content.byteLength,
                    bucket: this.storageUtilsService.getBucket(),
                    source: input.source,
                    createBy: createBy ?? input.createBy
                },
                queryRunner.manager
            )
            await this.storageUtilsService.putObject(fileKey, content, contentType)
            await queryRunner.commitTransaction()
        } catch (error) {
            if (queryRunner.isTransactionActive) {
                await queryRunner.rollbackTransaction()
            }
            throw error
        } finally {
            if (!queryRunner.isReleased) {
                await queryRunner.release()
            }
        }
        const download = await this.storageUtilsService.presign('GET', { key: fileKey })
        // 文件字段与「获取文件信息」「获取下载地址」使用同一份结构，避免三个接口字段漂移。
        const info = this.buildFileInfo(record, fileKey)
        return {
            ...info,
            fileUrl: download.url,
            checkUrl: download.checkUrl,
            expire: download.expire
        }
    }

    /** 根据内容类型推断文件扩展名；未知类型不拼接扩展名。 */
    private resolveFileExtension(contentType: string): string {
        const normalized = contentType.split(';')[0].trim().toLowerCase()
        const extensions: Record<string, string> = {
            'application/json': '.json',
            'application/pdf': '.pdf',
            'application/vnd.ms-excel': '.xls',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
            'application/zip': '.zip',
            'image/gif': '.gif',
            'image/jpeg': '.jpg',
            'image/png': '.png',
            'image/webp': '.webp',
            'text/csv': '.csv',
            'text/plain': '.txt'
        }
        return extensions[normalized] ?? ''
    }

    /** 归一化目录前缀：去掉首尾斜杠并校验对象键规则；空串表示桶根目录。 */
    private normalizeFolder(folder?: string): string {
        const value = folder?.trim().replace(/^\/+|\/+$/g, '') ?? ''
        if (!value) return ''
        if (value.length > StorageConst.STORAGE_MAX_FOLDER_LENGTH) {
            throw new BadRequestException(`目录前缀不能超过${StorageConst.STORAGE_MAX_FOLDER_LENGTH}个字符`)
        }
        return value
    }
}
