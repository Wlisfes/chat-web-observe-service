import { ApiProperty } from '@nestjs/swagger'

/** 存储服务存活检查响应：GET /health/live。 */
export class ServiceLivenessResponseDto {
    @ApiProperty({ description: '服务状态', enum: ['UP'], example: 'UP' })
    status: 'UP'

    @ApiProperty({ description: '检查时间（yyyy-MM-dd HH:mm:ss）', example: '2026-08-23 12:00:00' })
    timestamp: string
}

/** 依赖状态结构：ServiceReadinessResponseDto 使用。 */
export class ServiceDependencyResponseDto {
    @ApiProperty({ description: '依赖是否连接成功', example: true })
    connected: boolean

    @ApiProperty({ description: '检查失败原因', required: false, example: '连接超时' })
    error?: string
}

/** 鉴权模式结构。 */
export class ServiceAuthModeResponseDto {
    @ApiProperty({ description: '鉴权模式', example: 'gateway-principal' })
    mode: 'gateway-principal'
}

/** 存储服务就绪检查响应：GET /health、GET /health/ready。 */
export class ServiceReadinessResponseDto {
    @ApiProperty({ description: '服务就绪状态', enum: ['UP', 'DOWN'], example: 'UP' })
    status: 'UP' | 'DOWN'

    @ApiProperty({ description: '检查时间（yyyy-MM-dd HH:mm:ss）', example: '2026-08-23 12:00:00' })
    timestamp: string

    @ApiProperty({ description: 'Garage 存储状态', type: ServiceDependencyResponseDto })
    storage: ServiceDependencyResponseDto
    @ApiProperty({ description: '鉴权模式', type: ServiceAuthModeResponseDto })
    auth: ServiceAuthModeResponseDto
}
