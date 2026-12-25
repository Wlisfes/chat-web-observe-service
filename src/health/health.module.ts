import { Module } from '@nestjs/common'
import { StorageModule } from '@/modules/storage/storage.module'
import { HealthService } from '@/health/health.service'

@Module({ imports: [StorageModule], providers: [HealthService], exports: [HealthService] })
export class HealthModule {}
