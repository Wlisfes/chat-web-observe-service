import { Injectable } from '@nestjs/common'
import { StorageUtilsService } from '@/modules/storage/storage.utils.service'
import type * as StorageDto from '@/modules/storage/dto/storage.dto'

/** Storage 服务用例。只转调已注入客户端的工具方法，不直接创建 S3Client。 */
@Injectable()
export class StorageService {
    constructor(private readonly storageUtilsService: StorageUtilsService) {}

    /** 经存储服务中转上传对象。 */
    public async putObject(input: StorageDto.StoragePutObjectRequestDto): Promise<StorageDto.StoragePutObjectResponseDto> {
        const object = await this.storageUtilsService.putObject(input)
        return { ...object, bucket: this.storageUtilsService.getBucket() }
    }

    /** 查询对象元数据。 */
    public async resolveObject(input: StorageDto.StorageObjectKeyRequestDto): Promise<StorageDto.StorageObjectResponseDto> {
        return this.storageUtilsService.headObject(input.key)
    }

    /** 检查对象是否存在。 */
    public async existObject(input: StorageDto.StorageObjectKeyRequestDto): Promise<StorageDto.StorageObjectExistResponseDto> {
        return this.storageUtilsService.existObject(input.key)
    }

    /** 下载对象内容，以 Base64 返回。 */
    public async downloadObject(input: StorageDto.StorageObjectKeyRequestDto): Promise<StorageDto.StorageObjectContentResponseDto> {
        const read = await this.storageUtilsService.getObject(input.key)
        const { buffer, ...metadata } = read
        return { ...metadata, contentBase64: buffer.toString('base64') }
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

    /** 生成上传预签名地址。 */
    public async presignUpload(input: StorageDto.StoragePresignRequestDto): Promise<StorageDto.StoragePresignResponseDto> {
        return this.storageUtilsService.presign('PUT', input)
    }
}
