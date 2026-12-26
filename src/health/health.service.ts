import { Inject, Injectable } from '@nestjs/common'
import { ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3'
import { formatStorageTime } from '@/modules/storage/storage.utils.service'
import type { StorageGarageConfig } from '@/modules/storage/storage.options'
import * as StorageConst from '@/modules/storage/storage.constants'
import * as HealthDto from '@/health/dto/health.dto'

/** 存储服务健康检查：进程存活，以及 Garage 存储桶是否可访问。 */
@Injectable()
export class HealthService {
    constructor(
        @Inject(StorageConst.STORAGE_S3) private readonly s3: S3Client,
        @Inject(StorageConst.STORAGE_S3_CONFIG) private readonly config: StorageGarageConfig
    ) {}

    /** 存储服务存活状态。 */
    public async getLiveness(): Promise<HealthDto.ServiceLivenessResponseDto> {
        return { status: 'UP', timestamp: formatStorageTime(new Date()) }
    }

    /** 存储服务就绪状态：探测 Garage 存储桶是否可列出。 */
    public async getReadiness(): Promise<HealthDto.ServiceReadinessResponseDto> {
        let storageReady = false
        let storage: HealthDto.ServiceDependencyResponseDto
        try {
            await this.s3.send(new ListObjectsV2Command({ Bucket: this.config.bucket, MaxKeys: 1 }))
            storageReady = true
            storage = { connected: true }
        } catch (error) {
            storage = { connected: false, error: error instanceof Error ? error.message : String(error) }
        }
        return {
            status: storageReady ? 'UP' : 'DOWN',
            storage,
            auth: { mode: 'gateway-principal' },
            timestamp: formatStorageTime(new Date())
        }
    }
}
