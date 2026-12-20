import { Body, Get, HttpCode, Logger, Optional, Post, Query } from '@nestjs/common'
import { Type } from 'class-transformer'
import { IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator'
import { ApiProperty } from '@nestjs/swagger'
import { Public } from '@wlisfes/chat-web-base-schema/auth'
import { ApiServiceDecorator, ApifoxController } from '@wlisfes/chat-web-base-schema/decorator'
import { ObservePorthService, resolvePorthDlrReceipt, resolvePorthReceipt } from '@/modules/observe/observe.porth'
import { ObserveSubmitService } from '@/modules/observe/observe.submit'

/** Porth 终态回调请求体：只读取关心的字段，其余忽略。 */
export class PorthCallbackBodyDto {
    @ApiProperty({ description: 'Porth 短信ID', required: false })
    @IsOptional()
    @IsString()
    message_id?: string

    @ApiProperty({ description: '终态：delivered、failed 或 expired', required: false })
    @IsOptional()
    @IsString()
    @MaxLength(32)
    status?: string

    @ApiProperty({ description: '状态发生时间', required: false })
    @IsOptional()
    @IsString()
    @MaxLength(64)
    occurred_at?: string

    @ApiProperty({ description: '提交时的幂等键', required: false })
    @IsOptional()
    @IsString()
    @MaxLength(64)
    idempotency_key?: string
}

/** 回调地址上由 Observe 写入的定位参数。 */
export class PorthCallbackQueryDto {
    @ApiProperty({ description: '短信ID' })
    @IsString()
    @MaxLength(36)
    msgId: string

    @ApiProperty({ description: '发送记录主键' })
    @Type(() => Number)
    @IsInt()
    @Min(1)
    msgKeyId: number

    @ApiProperty({ description: '设备主键', required: false })
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    simbankKeyId?: number

    @ApiProperty({ description: '端口主键', required: false })
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    portKeyId?: number
}

/** Porth 回执受理响应。 */
export class PorthCallbackResponseDto {
    @ApiProperty({ description: '短信ID' })
    msgId: string

    @ApiProperty({ description: '是否已转为 SIMBANK 回执' })
    accepted: boolean
}

/** Kannel dlr-url 回调（GET）的参数：定位参数同上，其余为 Porth 按 Kannel 转义码替换后的值。 */
export class PorthDlrQueryDto extends PorthCallbackQueryDto {
    @ApiProperty({ description: '结果位：1 送达、2 未送达、16 提交被短信中心拒绝' })
    @IsOptional()
    @IsString()
    @MaxLength(8)
    type?: string

    @ApiProperty({ description: '回执正文', required: false })
    @IsOptional()
    @IsString()
    @MaxLength(1024)
    text?: string

    @ApiProperty({ description: '短信中心的消息ID', required: false })
    @IsOptional()
    @IsString()
    @MaxLength(128)
    id?: string

    @ApiProperty({ description: 'Porth 的消息ID', required: false })
    @IsOptional()
    @IsString()
    @MaxLength(64)
    porthId?: string

    @ApiProperty({ description: '终态时间戳（秒）', required: false })
    @IsOptional()
    @IsString()
    @MaxLength(32)
    ts?: string
}

/**
 * Porth 终态回调开放接口：Porth 直接调用 Observe 的 HTTP 端口，不经网关。
 * 回调地址由 Observe 提交时构造，query 中自带 SIMBANK 定位信息，无需查询映射表。
 * POST 为 REST 接口的终态回调，GET 为 Kannel 接口的 dlr-url 回执（带失败原因）。
 * 非终态或定位参数缺失时返回 200 表示已忽略；推送 Hooks 失败时返回非 2xx，让 Porth 重试。
 */
@ApifoxController('模拟发送服务-Porth 回执')
export class ObservePorthController {
    private readonly logger = new Logger(ObservePorthController.name)

    constructor(
        private readonly submitService: ObserveSubmitService,
        @Optional() private readonly porthService?: ObservePorthService
    ) {}

    /** Kannel dlr-url：成败取 type，具体原因取回执正文里的 stat 和 err。 */
    @Public()
    @HttpCode(200)
    @ApiServiceDecorator(Get('porth/webhook'), {
        operation: { summary: '接收 Porth 的 Kannel 回执并转成带失败原因的 SIMBANK 回执' },
        response: { type: PorthCallbackResponseDto, description: '回执已转发或忽略' }
    })
    public async httpBasePorthDlr(@Query() query: PorthDlrQueryDto): Promise<PorthCallbackResponseDto> {
        const receipt = resolvePorthDlrReceipt(query as unknown as Record<string, unknown>)
        if (!receipt) {
            this.logger.warn(`Porth 回执已忽略：type=${query?.type ?? '-'}，msgId=${query?.msgId ?? '-'}`)
            return { msgId: query?.msgId ?? '', accepted: false }
        }
        await this.submitService.submitNow(receipt)
        await this.porthService?.settle(receipt.msgId)
        this.logger.log(
            `Porth 回执已转发到 Hooks：msgId=${receipt.msgId}，sendStatus=${receipt.sendStatus}，statusCode=${receipt.statusCode}`
        )
        return { msgId: receipt.msgId, accepted: true }
    }

    @Public()
    @HttpCode(200)
    @ApiServiceDecorator(Post('porth/webhook'), {
        operation: { summary: '接收 Porth 终态回执并转成 SIMBANK 回执' },
        response: { type: PorthCallbackResponseDto, description: '回执已转发或忽略' }
    })
    public async httpBasePorthWebhook(
        @Body() body: PorthCallbackBodyDto,
        @Query() query: PorthCallbackQueryDto
    ): Promise<PorthCallbackResponseDto> {
        const receipt = resolvePorthReceipt(body, query as unknown as Record<string, unknown>)
        if (!receipt) {
            this.logger.warn(`Porth 回调已忽略：status=${body?.status ?? '-'}，msgId=${query?.msgId ?? '-'}`)
            return { msgId: query?.msgId ?? '', accepted: false }
        }
        await this.submitService.submitNow(receipt)
        await this.porthService?.settle(receipt.msgId)
        this.logger.log(`Porth 回执已转发到 Hooks：msgId=${receipt.msgId}，sendStatus=${receipt.sendStatus}`)
        return { msgId: receipt.msgId, accepted: true }
    }
}
