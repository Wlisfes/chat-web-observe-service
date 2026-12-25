import { S3Client } from '@aws-sdk/client-s3'
import { BadRequestException, Provider, ServiceUnavailableException } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { NacosService } from '@wlisfes/chat-web-base-schema/nacos'
import * as StorageConst from '@/modules/storage/storage.constants'

/** Garage 连接配置。优先读 Nacos garage 节点，缺省项回退环境变量和默认值。 */
export interface StorageGarageConfig {
    endpoint: string
    publicEndpoint: string
    region: string
    bucket: string
    accessKeyId: string
    secretAccessKey: string
    forcePathStyle: boolean
}

/** 把 Nacos 对象、环境变量和默认值收敛成 Garage 连接配置。 */
export function resolveStorageGarageConfig(
    source: Record<string, unknown> | undefined,
    env: NodeJS.ProcessEnv = process.env
): StorageGarageConfig {
    const config = source ?? {}
    return {
        endpoint: readString(config.endpoint, env.GARAGE_ENDPOINT, StorageConst.STORAGE_GARAGE_DEFAULT_ENDPOINT),
        publicEndpoint: readString(config.publicEndpoint, env.GARAGE_PUBLIC_ENDPOINT, StorageConst.STORAGE_GARAGE_DEFAULT_PUBLIC_ENDPOINT),
        region: readString(config.region, env.GARAGE_REGION, StorageConst.STORAGE_GARAGE_DEFAULT_REGION),
        bucket: readString(config.bucket, env.GARAGE_BUCKET, StorageConst.STORAGE_GARAGE_DEFAULT_BUCKET),
        accessKeyId: readString(config.accessKeyId, env.GARAGE_ACCESS_KEY_ID, ''),
        secretAccessKey: readString(config.secretAccessKey, env.GARAGE_SECRET_ACCESS_KEY, ''),
        forcePathStyle: readBoolean(config.forcePathStyle, env.GARAGE_FORCE_PATH_STYLE, true)
    }
}

/** 创建 path-style S3 客户端。关闭默认校验和，避免 Garage 拒绝额外的 checksum 头。 */
export function createStorageGarageClient(config: StorageGarageConfig, endpoint = config.endpoint): S3Client {
    if (!config.forcePathStyle) {
        throw new BadRequestException('Garage 客户端必须使用 path-style')
    }
    if (!config.accessKeyId || !config.secretAccessKey) {
        throw new ServiceUnavailableException('Garage 访问密钥未配置，请在 Nacos garage 节点或 GARAGE_ACCESS_KEY_ID 中配置')
    }
    return new S3Client({
        region: config.region,
        endpoint,
        forcePathStyle: true,
        credentials: {
            accessKeyId: config.accessKeyId,
            secretAccessKey: config.secretAccessKey
        },
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED'
    })
}

/** 先加载 Nacos，再解析 garage 连接配置。密钥缺失时由创建客户端的工厂拒绝启动。 */
async function loadStorageGarageConfig(configService: ConfigService, nacosService: NacosService): Promise<StorageGarageConfig> {
    await nacosService.loadConfig()
    return resolveStorageGarageConfig(configService.get<Record<string, unknown>>('garage'))
}

/** 解析后的连接配置。客户端工厂从这里取端点和密钥。 */
export const storageGarageConfigProvider: Provider = {
    provide: StorageConst.STORAGE_S3_CONFIG,
    inject: [ConfigService, NacosService],
    useFactory: (configService: ConfigService, nacosService: NacosService) => loadStorageGarageConfig(configService, nacosService)
}

/** 内部 S3 客户端。注入后直接使用 send。 */
export const storageGarageClientProvider: Provider = {
    provide: StorageConst.STORAGE_S3,
    inject: [StorageConst.STORAGE_S3_CONFIG],
    useFactory: (config: StorageGarageConfig) => createStorageGarageClient(config, config.endpoint)
}

/** 预签名 S3 客户端。主机参与签名，不能和内部客户端混用。 */
export const storageGaragePublicClientProvider: Provider = {
    provide: StorageConst.STORAGE_PUBLIC_S3,
    inject: [StorageConst.STORAGE_S3_CONFIG],
    useFactory: (config: StorageGarageConfig) => createStorageGarageClient(config, config.publicEndpoint)
}

/** Nacos 字符串优先，其次环境变量，最后默认值。空白字符串视为未配置。 */
function readString(configValue: unknown, envValue: string | undefined, fallback: string): string {
    if (typeof configValue === 'string' && configValue.trim()) {
        return configValue.trim()
    }
    if (typeof envValue === 'string' && envValue.trim()) {
        return envValue.trim()
    }
    return fallback
}

/** 布尔配置。false、0、no、off 视为关闭，未配置时使用默认值。 */
function readBoolean(configValue: unknown, envValue: string | undefined, fallback: boolean): boolean {
    if (typeof configValue === 'boolean') {
        return configValue
    }
    const raw = typeof configValue === 'string' && configValue.trim() ? configValue : envValue
    if (typeof raw !== 'string' || !raw.trim()) {
        return fallback
    }
    return !['0', 'false', 'no', 'off'].includes(raw.trim().toLowerCase())
}
