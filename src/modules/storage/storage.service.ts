import { BadRequestException, Injectable } from '@nestjs/common'
import { randomUUID } from 'node:crypto'
import { DataBaseService } from '@wlisfes/chat-web-base-schema/database'
import { StorageUtilsService } from '@/modules/storage/storage.utils.service'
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

    /** 查询对象元数据。 */
    public async resolveObject(input: StorageDto.StorageObjectKeyRequestDto): Promise<StorageDto.StorageObjectResponseDto> {
        return this.storageUtilsService.headObject(input.key)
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

    /** 生成下载预签名地址。 */
    public async presignDownload(input: StorageDto.StoragePresignRequestDto): Promise<StorageDto.StoragePresignResponseDto> {
        return this.storageUtilsService.presign('GET', input)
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
     * 对象键为「folder/随机 UUID」，文件 ID 即该 UUID；文件名由 storage 按内容类型生成，不进入对象键。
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
        const fileKey = folder ? `${folder}/${fileId}` : fileId
        const contentType = input.contentType?.trim() || 'application/octet-stream'
        const queryRunner = await this.database.transaction()
        let record: Awaited<ReturnType<StorageFileUtilsService['createRecord']>>
        try {
            // 文件记录先写进事务，未提交前不影响其它连接；上传对象失败时随事务一起回滚。
            record = await this.storageFileUtilsService.createRecord(
                {
                    fileKey,
                    fileName: `${fileId}${this.resolveFileExtension(contentType)}`,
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
        return {
            fileId: record.fileId,
            fileName: record.fileName ?? undefined,
            fileKey: record.fileKey,
            fileSize: content.byteLength,
            fileUrl: download.url,
            checkUrl: download.checkUrl,
            bucket: record.bucket,
            source: record.source ?? undefined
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
