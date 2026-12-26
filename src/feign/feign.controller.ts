import { ConfigService } from '@nestjs/config'
import { ApifoxController } from '@wlisfes/chat-web-base-schema/decorator'
import { FeignService } from '@/feign/feign.service'
import * as feign from '@wlisfes/chat-web-base-schema/feign'

/**
 * Storage 服务内部 Feign 接口控制器。
 *
 * 路由、凭据校验与二进制请求体（如 /object/upload 的原始字节与 x-feign-* 请求头）适配
 * 全部由共享 Storage Feign 客户端和 FeignWebClient 统一处理，这里只负责注入真实实现，
 * 只通过网关 /feign/storage 对内部服务开放。
 */
@ApifoxController('内部 Feign 接口')
export class FeignController extends feign.FeignClientStorageManager {
    constructor(feignService: FeignService, configService: ConfigService) {
        super(feignService, configService)
    }
}
