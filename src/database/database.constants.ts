import { TbStorageFile } from '@wlisfes/chat-web-base-schema/chat-web-storage-mysql'

/** Nacos 中 Storage 服务 MySQL 配置的根路径。 */
export const STORAGE_MYSQL_CONFIG_KEY = 'database.chat-web-storage'

/** Storage 数据库包含的全部 TypeORM 实体。 */
export const STORAGE_MYSQL_ENTITIES = [TbStorageFile]
