import { Module } from '@nestjs/common'
import { ObserveController } from '@/modules/observe/observe.controller'
import { ObservePorthController } from '@/modules/observe/observe.porth.controller'
import { ObservePorthService } from '@/modules/observe/observe.porth'
import { ObserveRedisLedgerStore } from '@/modules/observe/observe.ledger.redis'
import { ObserveDeliveredQueueService } from '@/modules/observe/observe.delivered.queue'
import { ObserveRabbitmqModule } from '@/modules/observe/observe.delivered.module'
import { ObserveService } from '@/modules/observe/observe.service'
import { ObserveSubmitService } from '@/modules/observe/observe.submit'

/**
 * 模拟发送模块：TCP 接收 Dispatch 请求，按端口排队发送，端口模型与 SIMBANK 链路不变。
 * 发送驱动由 Nacos sender 按通道别名选择：simulated 本地随机、porth 外部网关回调、script 可配回执剧本。
 * 终态回执统一转成 SIMBANK 格式推送 Hooks，porth 模式由 /porth/webhook 处理回调。
 */
@Module({
    imports: [ObserveRabbitmqModule],
    controllers: [ObserveController, ObservePorthController],
    providers: [ObserveSubmitService, ObserveDeliveredQueueService, ObservePorthService, ObserveRedisLedgerStore, ObserveService],
    exports: [ObserveDeliveredQueueService, ObserveSubmitService, ObservePorthService]
})
export class ObserveModule {}
