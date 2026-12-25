import { Injectable, ServiceUnavailableException } from '@nestjs/common'
import { HealthService } from '@/health/health.service'
import * as HealthDto from '@/health/dto/health.dto'

@Injectable()
export class AppService {
    constructor(private readonly healthService: HealthService) {}

    /** 存储服务信息。 */
    public async httpBaseStorageResolverService(): Promise<string> {
        return 'Chat Web Storage Service'
    }

    /** 存储服务存活状态。 */
    public async httpBaseStorageLiveHealth(): Promise<HealthDto.ServiceLivenessResponseDto> {
        return this.healthService.getLiveness()
    }

    /** 存储服务就绪状态。 */
    public async httpBaseStorageReadyHealth(): Promise<HealthDto.ServiceReadinessResponseDto> {
        const result = await this.healthService.getReadiness()
        if (result.status !== 'UP') {
            throw new ServiceUnavailableException({ message: '存储服务尚未就绪', data: result })
        }
        return result
    }
}
