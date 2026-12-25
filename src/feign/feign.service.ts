import { Injectable } from '@nestjs/common'
import * as FeignSchema from '@wlisfes/chat-web-base-schema/feign'
import { StorageService } from '@/modules/storage/storage.service'
import * as StorageDto from '@/modules/storage/dto/storage.dto'

/** Storage 服务对内 Feign 接口实现；凭据由共享客户端在分发前校验。 */
@Injectable()
export class FeignService implements FeignSchema.FeignClientStorageImplementation {
    constructor(private readonly storageService: StorageService) {}

    /** 经存储服务中转上传对象，内容以 Base64 传递。 */
    public async httpBaseStoragePutObject(
        _authorization: string,
        input: FeignSchema.StoragePutObjectInput
    ): Promise<FeignSchema.StorageObject> {
        return this.storageService.putObject(input as StorageDto.StoragePutObjectRequestDto)
    }

    /** 查询对象元数据。 */
    public async httpBaseStorageObjectResolver(
        _authorization: string,
        input: FeignSchema.StorageObjectKeyInput
    ): Promise<FeignSchema.StorageObject> {
        return this.storageService.resolveObject(input as StorageDto.StorageObjectKeyRequestDto)
    }

    /** 检查对象是否存在。 */
    public async httpBaseStorageObjectExistResolver(
        _authorization: string,
        input: FeignSchema.StorageObjectKeyInput
    ): Promise<FeignSchema.StorageObjectExist> {
        return this.storageService.existObject(input as StorageDto.StorageObjectKeyRequestDto)
    }

    /** 下载对象内容，以 Base64 返回。 */
    public async httpBaseStorageObjectDownload(
        _authorization: string,
        input: FeignSchema.StorageObjectKeyInput
    ): Promise<FeignSchema.StorageObjectContent> {
        return this.storageService.downloadObject(input as StorageDto.StorageObjectKeyRequestDto)
    }

    /** 删除对象，对象不存在时同样返回成功。 */
    public async httpBaseStorageObjectDelete(
        _authorization: string,
        input: FeignSchema.StorageObjectKeyInput
    ): Promise<FeignSchema.StorageObjectDeleteResult> {
        return this.storageService.deleteObject(input as StorageDto.StorageObjectKeyRequestDto)
    }

    /** 按前缀列出对象和子目录。 */
    public async httpBaseStorageColumnObject(
        _authorization: string,
        input: FeignSchema.StorageListObjectInput
    ): Promise<FeignSchema.StorageListObjectResult> {
        return this.storageService.columnObject(input as StorageDto.StorageListObjectRequestDto)
    }

    /** 生成对象下载的预签名地址。 */
    public async httpBaseStoragePresignDownload(
        _authorization: string,
        input: FeignSchema.StoragePresignInput
    ): Promise<FeignSchema.StoragePresignResult> {
        return this.storageService.presignDownload(input as StorageDto.StoragePresignRequestDto)
    }

    /** 生成对象上传的预签名地址。 */
    public async httpBaseStoragePresignUpload(
        _authorization: string,
        input: FeignSchema.StoragePresignInput
    ): Promise<FeignSchema.StoragePresignResult> {
        return this.storageService.presignUpload(input as StorageDto.StoragePresignRequestDto)
    }
}
