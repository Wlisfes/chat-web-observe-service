import { Injectable } from '@nestjs/common'
import { InjectRepository, Repository } from '@wlisfes/chat-web-base-schema/database'
import type { EntityManager } from '@wlisfes/chat-web-base-schema/database'
import * as Schema from '@wlisfes/chat-web-base-schema/chat-web-storage-mysql'

/** 写入存储文件记录的入参：对象键、桶和上传元数据。 */
export interface StorageFileRecordInput {
    fileKey: string
    fileName?: string
    fileSize?: number
    bucket: string
    /** 来源服务：记录文件由哪个服务的接口存入。 */
    source?: string
    createBy?: string
}

/** 存储文件记录的读写工具：创建记录、按对象键查记录。 */
@Injectable()
export class StorageFileUtilsService {
    constructor(@InjectRepository(Schema.TbStorageFile) private readonly repository: Repository<Schema.TbStorageFile>) {}

    /**
     * 解析记录创建人。
     *
     * 业务服务经网关身份鉴权进入时，传入网关身份主体 uid（操作人账号）；
     * 服务间 Feign 预签名没有身份上下文，上层传入已摘要的调用者标识（feign:<凭据前段>）；
     * 两者都没有时回退 system。账号 UID 最长 19 位，超出部分截断以满足字段长度。
     */
    public resolveCreateBy(createBy?: string): string {
        const operator = createBy?.trim()
        if (operator) {
            return operator.length > 19 ? operator.slice(0, 19) : operator
        }
        return 'system'
    }

    /**
     * 写入一条存储文件记录：文件 ID 取对象键末尾的 UUID；文件名、大小未知时为空。
     *
     * 传入 `manager` 时在调用方事务内写库，未提交前对其它连接不可见；不传时直接走默认仓库。
     */
    public async createRecord(input: StorageFileRecordInput, manager?: EntityManager): Promise<Schema.TbStorageFile> {
        const createBy = this.resolveCreateBy(input.createBy)
        const payload = {
            fileId: input.fileKey.split('/').pop() ?? '',
            fileKey: input.fileKey,
            fileName: input.fileName?.trim() ?? null,
            fileSize: input.fileSize,
            bucket: input.bucket,
            source: input.source?.trim() || null,
            createBy,
            modifyBy: createBy
        }
        if (manager) {
            const record = manager.create(Schema.TbStorageFile, payload)
            return await manager.save(record)
        }
        const record = this.repository.create(payload)
        return await this.repository.save(record)
    }

    /** 按对象键查询存储文件记录；不存在时返回 undefined。 */
    public async findByFileKey(fileKey: string): Promise<Schema.TbStorageFile | undefined> {
        return await this.repository.findOne({ where: { fileKey } })
    }
}
