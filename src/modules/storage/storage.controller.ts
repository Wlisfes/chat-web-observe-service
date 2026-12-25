import { Body, Post } from '@nestjs/common'
import { ApiServiceDecorator, ApifoxController } from '@wlisfes/chat-web-base-schema/decorator'
import { StorageService } from '@/modules/storage/storage.service'
import * as StorageDto from '@/modules/storage/dto/storage.dto'

@ApifoxController('存储服务-对象存储', 'storage', { bearerAuth: true })
export class StorageController {
    constructor(private readonly storageService: StorageService) {}

    @ApiServiceDecorator(Post('object/put'), {
        operation: { summary: '经存储服务上传对象' },
        request: { source: 'body', type: StorageDto.StoragePutObjectRequestDto },
        response: { type: StorageDto.StoragePutObjectResponseDto, description: '上传后的对象元数据' }
    })
    public async httpBaseStoragePutObject(@Body() input: StorageDto.StoragePutObjectRequestDto) {
        return this.storageService.putObject(input)
    }

    @ApiServiceDecorator(Post('object/resolve'), {
        operation: { summary: '查询对象元数据' },
        request: { source: 'body', type: StorageDto.StorageObjectKeyRequestDto },
        response: { type: StorageDto.StorageObjectResponseDto, description: '对象元数据' }
    })
    public async httpBaseStorageObjectResolver(@Body() input: StorageDto.StorageObjectKeyRequestDto) {
        return this.storageService.resolveObject(input)
    }

    @ApiServiceDecorator(Post('object/exist/resolve'), {
        operation: { summary: '检查对象是否存在' },
        request: { source: 'body', type: StorageDto.StorageObjectKeyRequestDto },
        response: { type: StorageDto.StorageObjectExistResponseDto, description: '对象存在性' }
    })
    public async httpBaseStorageObjectExistResolver(@Body() input: StorageDto.StorageObjectKeyRequestDto) {
        return this.storageService.existObject(input)
    }

    @ApiServiceDecorator(Post('object/download'), {
        operation: { summary: '下载对象内容' },
        request: { source: 'body', type: StorageDto.StorageObjectKeyRequestDto },
        response: { type: StorageDto.StorageObjectContentResponseDto, description: '对象内容与元数据' }
    })
    public async httpBaseStorageObjectDownload(@Body() input: StorageDto.StorageObjectKeyRequestDto) {
        return this.storageService.downloadObject(input)
    }

    @ApiServiceDecorator(Post('object/delete'), {
        operation: { summary: '删除对象' },
        request: { source: 'body', type: StorageDto.StorageObjectKeyRequestDto },
        response: { type: StorageDto.StorageObjectDeleteResponseDto, description: '删除结果' }
    })
    public async httpBaseStorageObjectDelete(@Body() input: StorageDto.StorageObjectKeyRequestDto) {
        return this.storageService.deleteObject(input)
    }

    @ApiServiceDecorator(Post('object/column'), {
        operation: { summary: '按前缀列出对象和子目录' },
        request: { source: 'body', type: StorageDto.StorageListObjectRequestDto },
        response: { type: StorageDto.StorageListObjectResponseDto, description: '对象与子目录列表' }
    })
    public async httpBaseStorageColumnObject(@Body() input: StorageDto.StorageListObjectRequestDto) {
        return this.storageService.columnObject(input)
    }

    @ApiServiceDecorator(Post('presign/download'), {
        operation: { summary: '生成下载预签名地址' },
        request: { source: 'body', type: StorageDto.StoragePresignRequestDto },
        response: { type: StorageDto.StoragePresignResponseDto, description: '下载预签名地址' }
    })
    public async httpBaseStoragePresignDownload(@Body() input: StorageDto.StoragePresignRequestDto) {
        return this.storageService.presignDownload(input)
    }

    @ApiServiceDecorator(Post('presign/upload'), {
        operation: { summary: '生成上传预签名地址' },
        request: { source: 'body', type: StorageDto.StoragePresignRequestDto },
        response: { type: StorageDto.StoragePresignResponseDto, description: '上传预签名地址' }
    })
    public async httpBaseStoragePresignUpload(@Body() input: StorageDto.StoragePresignRequestDto) {
        return this.storageService.presignUpload(input)
    }
}
