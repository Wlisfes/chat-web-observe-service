import { Body, Post, Res } from '@nestjs/common'
import type { Response } from 'express'
import { ApiServiceDecorator, ApifoxController } from '@wlisfes/chat-web-base-schema/decorator'
import { CurrentPrincipal, type AuthPrincipal } from '@wlisfes/chat-web-base-schema/auth'
import { StorageService } from '@/modules/storage/storage.service'
import * as StorageDto from '@/modules/storage/dto/storage.dto'

@ApifoxController('存储服务-对象存储', 'storage', { bearerAuth: true })
export class StorageController {
    constructor(private readonly storageService: StorageService) {}

    @ApiServiceDecorator(Post('object/resolve'), {
        operation: { summary: '查询对象元数据' },
        request: { source: 'body', type: StorageDto.StorageObjectKeyRequestDto },
        response: {
            type: StorageDto.StorageObjectInfoResponseDto,
            description: '对象元数据与 storage 文件表记录的文件字段（fileId、fileName、fileKey、fileSize、bucket、source）'
        }
    })
    public async httpBaseStorageObjectResolver(@Body() input: StorageDto.StorageObjectKeyRequestDto) {
        return this.storageService.resolveObject(input)
    }

    @ApiServiceDecorator(Post('file/resolve'), {
        operation: { summary: '按文件 ID 查询文件信息' },
        request: { source: 'body', type: StorageDto.StorageFileIdRequestDto },
        response: {
            type: StorageDto.StorageFileInfoResponseDto,
            description: '文件信息（fileId、fileName、fileKey、fileSize、bucket、source）'
        }
    })
    public async httpBaseStorageFileResolver(@Body() input: StorageDto.StorageFileIdRequestDto) {
        return this.storageService.resolveFile(input)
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
        response: { envelope: false, contentType: 'application/octet-stream', description: '对象原始字节' }
    })
    public async httpBaseStorageObjectDownload(
        @Body() input: StorageDto.StorageObjectKeyRequestDto,
        @Res() response: Response
    ): Promise<void> {
        const content = await this.storageService.downloadObject(input)
        // 直接输出原始字节，不经过统一 JSON 响应包装。
        response.set({
            'Content-Type': content.contentType,
            'Content-Length': String(content.buffer.byteLength)
        })
        response.send(content.buffer)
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
        response: {
            type: StorageDto.StoragePresignDownloadResponseDto,
            description: '下载预签名地址与 storage 文件表记录（fileId、fileName、fileSize、source）'
        }
    })
    public async httpBaseStoragePresignDownload(@Body() input: StorageDto.StoragePresignRequestDto) {
        return this.storageService.presignDownload(input)
    }

    @ApiServiceDecorator(Post('presign/upload'), {
        operation: { summary: '生成上传预签名地址' },
        request: { source: 'body', type: StorageDto.StoragePresignRequestDto },
        response: { type: StorageDto.StoragePresignResponseDto, description: '上传预签名地址' }
    })
    public async httpBaseStoragePresignUpload(
        @CurrentPrincipal() principal: AuthPrincipal,
        @Body() input: StorageDto.StoragePresignRequestDto
    ) {
        return this.storageService.presignUpload(input, principal?.uid)
    }
}
