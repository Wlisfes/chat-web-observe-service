import { Injectable } from '@nestjs/common'
import * as FeignSchema from '@wlisfes/chat-web-base-schema/feign'
import { StorageService } from '@/modules/storage/storage.service'
import * as StorageDto from '@/modules/storage/dto/storage.dto'

/** Storage 服务对内 Feign 接口实现；凭据由共享客户端在分发前校验。 */
@Injectable()
export class FeignService implements FeignSchema.FeignClientStorageImplementation {
    constructor(private readonly storageService: StorageService) {}

    /** 查询对象元数据，并带上 storage 文件表记录的文件字段（fileId、fileName 等）。 */
    public async httpBaseStorageObjectResolver(
        _authorization: string,
        input: FeignSchema.StorageObjectKeyInput
    ): Promise<FeignSchema.StorageObjectInfo> {
        return this.storageService.resolveObject(input as StorageDto.StorageObjectKeyRequestDto)
    }

    /** 按文件 ID 查询存储文件信息；文件 ID 即对象键末尾的随机 UUID。 */
    public async httpBaseStorageFileResolver(
        _authorization: string,
        input: FeignSchema.StorageFileIdInput
    ): Promise<FeignSchema.StorageFileInfoResult | undefined> {
        return this.storageService.resolveFile(input as StorageDto.StorageFileIdRequestDto)
    }

    /** 检查对象是否存在。 */
    public async httpBaseStorageObjectExistResolver(
        _authorization: string,
        input: FeignSchema.StorageObjectKeyInput
    ): Promise<FeignSchema.StorageObjectExist> {
        return this.storageService.existObject(input as StorageDto.StorageObjectKeyRequestDto)
    }

    /** 下载对象内容，返回原始字节。 */
    public async httpBaseStorageObjectDownload(_authorization: string, input: FeignSchema.StorageObjectKeyInput): Promise<Buffer> {
        const content = await this.storageService.downloadObject(input as StorageDto.StorageObjectKeyRequestDto)
        return content.buffer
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

    /** 生成对象下载的预签名地址，并返回 storage 文件表记录（fileId、fileName 等）。 */
    public async httpBaseStoragePresignDownload(
        _authorization: string,
        input: FeignSchema.StoragePresignInput
    ): Promise<FeignSchema.StoragePresignDownloadResult> {
        return this.storageService.presignDownload(input as StorageDto.StoragePresignRequestDto)
    }

    /** 生成对象上传的预签名地址。服务间调用没有网关身份，记录创建人取鉴权凭据的服务标识摘要。 */
    public async httpBaseStoragePresignUpload(
        authorization: string,
        input: FeignSchema.StoragePresignInput
    ): Promise<FeignSchema.StoragePresignResult> {
        const token = authorization?.trim().replace(/^Bearer\s+/i, '')
        return this.storageService.presignUpload(
            input as StorageDto.StoragePresignRequestDto,
            token ? `feign:${token.slice(0, 13)}` : undefined
        )
    }

    /**
     * 服务间上传对象：与共享 Feign 声明一致，入参为 authorization + 普通业务入参（含文件 Buffer）。
     *
     * 文件字节由二进制请求体传入，元数据字段由框架层从请求头解码后拼成入参；
     * 服务间调用没有网关身份，记录创建人优先取入参 createBy，缺省时取鉴权凭据的服务标识摘要。
     */
    public async httpBaseStorageUploadObject(
        authorization: string,
        input: FeignSchema.StorageUploadBufferInput
    ): Promise<FeignSchema.StorageUploadObjectResult> {
        const token = authorization?.trim().replace(/^Bearer\s+/i, '')
        const createBy = input.createBy ?? (token ? `feign:${token.slice(0, 13)}` : undefined)
        return this.storageService.uploadObject(
            {
                folder: input.folder,
                contentType: input.contentType,
                source: input.source,
                createBy
            },
            input.buffer,
            createBy
        )
    }
}
