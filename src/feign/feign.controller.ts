import { ConfigService } from '@nestjs/config'
import { ApifoxController } from '@wlisfes/chat-web-base-schema/decorator'
import {
    FeignClientStorageManager,
    FEIGN_BINARY_HEADER_PREFIX,
    decodeFeignHeaderValue,
    type StorageUploadBufferInput,
    type StorageUploadObjectResult
} from '@wlisfes/chat-web-base-schema/feign'
import { getRawBody } from '@wlisfes/chat-web-base-schema/utils'
import { FeignService } from '@/feign/feign.service'

/**
 * Storage 服务内部 Feign 接口控制器。
 *
 * 路由与凭据校验全部继承共享 Storage Feign 客户端，只通过网关 /feign/storage 对内部服务开放。
 * 二进制请求体接口（如 /object/upload）由请求上下文中间件按 x-feign-raw-body 头收集原始字节，
 * 控制器内通过 `getRawBody(request)` 读取，避免 JSON 解析器体积上限与编码问题。
 */
@ApifoxController('内部 Feign 接口')
export class FeignController extends FeignClientStorageManager {
    constructor(
        private readonly feignService: FeignService,
        configService: ConfigService
    ) {
        super(feignService, configService)
    }

    /**
     * 服务间上传对象：接收原始请求体与请求头里的元数据，拼成普通业务入参后交给 FeignService 上传并落库。
     *
     * 文件名不在请求参数中传递，由 storage 按内容类型生成；下载地址由存储层签发。
     */
    public async httpBaseStorageUploadObject(authorization: string, input: StorageUploadBufferInput): Promise<StorageUploadObjectResult> {
        const meta = this.readUploadMetaHeaders(input)
        // 入参里的 Buffer 只用于调用端组装请求体；服务端按请求上下文里收集到的原始字节处理。
        return this.feignService.httpBaseStorageUploadObject(authorization, {
            ...input,
            ...meta,
            buffer: getRawBody(input),
            createBy: meta.createBy ?? input.createBy
        })
    }

    /**
     * 从 `x-feign-<字段>` 请求头读取并解码二进制请求体接口的元数据。
     *
     * 请求头是二进制请求的物理传输载体，服务端统一在这里解码成普通业务入参；
     * 入参里已带值的字段不覆盖，避免调用端显式传值时被请求头旧值干扰。
     */
    private readUploadMetaHeaders(
        input: StorageUploadBufferInput
    ): Partial<Pick<StorageUploadBufferInput, 'folder' | 'contentType' | 'source' | 'createBy'>> {
        const headers = (input as unknown as { headers?: Record<string, unknown> }).headers ?? {}
        const meta: { folder?: string; contentType?: string; source?: string; createBy?: string } = {}
        for (const field of ['folder', 'contentType', 'source', 'createBy'] as const) {
            if (input[field] !== undefined) continue
            const raw = headers[`${FEIGN_BINARY_HEADER_PREFIX}${field.toLowerCase()}`]
            const value = Array.isArray(raw) ? raw[0] : raw
            if (typeof value !== 'string') continue
            const decoded = decodeFeignHeaderValue(value)
            if (decoded !== undefined && decoded !== '') meta[field] = decoded
        }
        return meta
    }
}
