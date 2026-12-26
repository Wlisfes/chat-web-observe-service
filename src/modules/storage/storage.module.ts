import { Module } from '@nestjs/common'
import {
    storageGarageClientProvider,
    storageGarageConfigProvider,
    storageGaragePublicClientProvider
} from '@/modules/storage/storage.options'
import * as StorageConst from '@/modules/storage/storage.constants'
import { StorageService } from '@/modules/storage/storage.service'
import { StorageUtilsService } from '@/modules/storage/storage.utils.service'
import { StorageFileUtilsService } from '@/modules/storage/storage-file.utils.service'

/** 对象存储模块：对接 Garage S3，为各服务提供通用的对象存取能力。 */
/** 对象存储模块：对接 Garage S3，为各服务提供通用的对象存取能力；仅通过 Feign 对外提供服务。 */
@Module({
    providers: [
        storageGarageConfigProvider,
        storageGarageClientProvider,
        storageGaragePublicClientProvider,
        StorageService,
        StorageUtilsService,
        StorageFileUtilsService
    ],
    exports: [StorageService, StorageUtilsService, StorageConst.STORAGE_S3, StorageConst.STORAGE_S3_CONFIG, StorageConst.STORAGE_PUBLIC_S3]
})
export class StorageModule {}
