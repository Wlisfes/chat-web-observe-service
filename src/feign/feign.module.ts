import { Module } from '@nestjs/common'
import { FeignController } from '@/feign/feign.controller'
import { FeignService } from '@/feign/feign.service'
import { StorageModule } from '@/modules/storage/storage.module'

@Module({
    imports: [StorageModule],
    controllers: [FeignController],
    providers: [FeignService]
})
export class FeignModule {}
