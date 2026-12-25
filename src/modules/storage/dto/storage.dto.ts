import { ApiProperty } from '@nestjs/swagger'
import { Type } from 'class-transformer'
import { IsInt, IsNotEmpty, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator'

/** 对象键和前缀的统一规则：不以斜杠开头，禁止反斜杠、路径穿越和控制字符。 */
const STORAGE_KEY_PATTERN = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))(?!.*\\)[^\u0000-\u001f\u007f]{1,1024}$/

/** 存储对象元数据：上传、查询对象以及列表返回的单个对象。 */
export class StorageObjectResponseDto {
    @ApiProperty({ description: '对象键', example: 'sms/sheet/10241014/20261225/3f2c1a9e-7b4d-4c2e-9f11-0d6a8b5c2e71' })
    key: string

    @ApiProperty({ description: '对象大小（字节）', example: 2048 })
    size: number

    @ApiProperty({ description: '对象内容类型', example: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
    contentType: string

    @ApiProperty({ description: '对象 ETag，已去除首尾引号', example: '9f1c6b7a2d4e8f0a' })
    etag: string

    @ApiProperty({ description: '对象最后修改时间（ISO 8601）', example: '2026-12-25T10:00:00.000Z' })
    lastModified: string
}

/** 上传对象响应：在元数据基础上附带所在存储桶。 */
export class StoragePutObjectResponseDto extends StorageObjectResponseDto {
    @ApiProperty({ description: '对象所在存储桶', example: 'web' })
    bucket: string
}

/** 经存储服务中转上传的对象内容。Feign 以 JSON base64 传递，因此有体积上限。 */
export class StoragePutObjectRequestDto {
    @ApiProperty({ description: '对象键', example: 'sms/sheet/10241014/20261225/3f2c1a9e-7b4d-4c2e-9f11-0d6a8b5c2e71' })
    @IsString({ message: '对象键必须是字符串' })
    @IsNotEmpty({ message: '对象键不能为空' })
    @MaxLength(1024, { message: '对象键不能超过1024个字符' })
    @Matches(STORAGE_KEY_PATTERN, { message: '对象键不能以斜杠开头，也不能包含反斜杠、路径穿越或控制字符' })
    key: string

    @ApiProperty({ description: '文件内容（Base64 编码）', example: 'UEsDBBQAAAAIA...' })
    @IsString({ message: '文件内容必须是字符串' })
    @IsNotEmpty({ message: '文件内容不能为空' })
    contentBase64: string

    @ApiProperty({
        description: '对象内容类型',
        required: false,
        example: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    })
    @IsOptional()
    @IsString({ message: '对象内容类型必须是字符串' })
    @MaxLength(255, { message: '对象内容类型长度不能超过255位' })
    contentType?: string
}

/** 查询、下载和删除对象共用的对象键请求。 */
export class StorageObjectKeyRequestDto {
    @ApiProperty({ description: '对象键', example: 'sms/sheet/10241014/20261225/3f2c1a9e-7b4d-4c2e-9f11-0d6a8b5c2e71' })
    @IsString({ message: '对象键必须是字符串' })
    @IsNotEmpty({ message: '对象键不能为空' })
    @MaxLength(1024, { message: '对象键不能超过1024个字符' })
    @Matches(STORAGE_KEY_PATTERN, { message: '对象键不能以斜杠开头，也不能包含反斜杠、路径穿越或控制字符' })
    key: string
}

/** 下载对象响应：Base64 编码的原始字节。 */
export class StorageObjectContentResponseDto extends StorageObjectResponseDto {
    @ApiProperty({ description: '文件内容（Base64 编码）', example: 'UEsDBBQAAAAIA...' })
    contentBase64: string
}

/** 检查对象是否存在响应。 */
export class StorageObjectExistResponseDto {
    @ApiProperty({ description: '对象键', example: 'sms/sheet/10241014/20261225/3f2c1a9e-7b4d-4c2e-9f11-0d6a8b5c2e71' })
    key: string

    @ApiProperty({ description: '对象是否存在', example: true })
    exists: boolean
}

/** 删除对象响应。 */
export class StorageObjectDeleteResponseDto {
    @ApiProperty({ description: '对象键', example: 'sms/sheet/10241014/20261225/3f2c1a9e-7b4d-4c2e-9f11-0d6a8b5c2e71' })
    key: string

    @ApiProperty({ description: '是否已删除；对象本来不存在时同样返回 true', example: true })
    deleted: boolean
}

/** 按前缀列出存储对象请求。 */
export class StorageListObjectRequestDto {
    @ApiProperty({ description: '对象键前缀；空字符串表示从桶根开始', required: false, example: 'sms/sheet/' })
    @IsOptional()
    @IsString({ message: '前缀必须是字符串' })
    @MaxLength(1024, { message: '前缀不能超过1024个字符' })
    @Matches(STORAGE_KEY_PATTERN, { message: '前缀不能以斜杠开头，也不能包含反斜杠、路径穿越或控制字符' })
    prefix?: string

    @ApiProperty({ description: '分组分隔符；不传默认按 / 分组', required: false, example: '/' })
    @IsOptional()
    @IsString({ message: '分隔符必须是字符串' })
    @MaxLength(1, { message: '分隔符长度不能超过1位' })
    delimiter?: string

    @ApiProperty({ description: '本次最多返回的对象数，默认 100，范围 1-1000', required: false, example: 100 })
    @IsOptional()
    @Type(() => Number)
    @IsInt({ message: '数量必须是整数' })
    @Min(1, { message: '数量不能小于1' })
    @Max(1000, { message: '数量不能超过1000' })
    maxKeys?: number

    @ApiProperty({ description: '上一页返回的翻页令牌；首页不传', required: false, example: 'b29iamVjdA==' })
    @IsOptional()
    @IsString({ message: '翻页令牌必须是字符串' })
    @MaxLength(1024, { message: '翻页令牌不能超过1024个字符' })
    continuationToken?: string
}

/** 列出存储对象响应：对象列表与子目录前缀。 */
export class StorageListObjectResponseDto {
    @ApiProperty({ description: '本次查询的前缀', example: 'sms/sheet/' })
    prefix: string

    @ApiProperty({ description: '本次查询使用的分组分隔符', example: '/' })
    delimiter: string

    @ApiProperty({ description: '是否还有下一页', example: false })
    isTruncated: boolean

    @ApiProperty({ description: '下一页翻页令牌；没有下一页时不返回', required: false, example: 'b29iamVjdA==' })
    nextContinuationToken?: string

    @ApiProperty({ description: '当前页对象列表', type: [StorageObjectResponseDto] })
    objects: StorageObjectResponseDto[]

    @ApiProperty({ description: '当前页子目录前缀列表', type: [String], example: ['sms/sheet/10241014/'] })
    prefixes: string[]
}

/** 生成预签名地址请求。 */
export class StoragePresignRequestDto extends StorageObjectKeyRequestDto {
    @ApiProperty({ description: '有效秒数；不传默认 900，最大 86400', required: false, example: 900 })
    @IsOptional()
    @Type(() => Number)
    @IsInt({ message: '有效秒数必须是整数' })
    @Min(1, { message: '有效秒数不能小于1' })
    @Max(86400, { message: '有效秒数不能超过86400' })
    expiresIn?: number

    @ApiProperty({ description: '上传时写入的对象内容类型；上传预签名参与签名，下载忽略', required: false, example: 'image/png' })
    @IsOptional()
    @IsString({ message: '对象内容类型必须是字符串' })
    @MaxLength(255, { message: '对象内容类型长度不能超过255位' })
    contentType?: string
}

/** 生成预签名地址响应。 */
export class StoragePresignResponseDto {
    @ApiProperty({
        description: '预签名访问地址，使用公网端点',
        example: 'https://chat-web-garage.lisfes.cn/web/sms/sheet/a.bin?X-Amz-Expires=900'
    })
    url: string

    @ApiProperty({ description: '预签名使用的 HTTP 方法', enum: ['GET', 'PUT'], example: 'GET' })
    method: 'GET' | 'PUT'

    @ApiProperty({ description: '请求必须携带的头部', type: Object, example: {} })
    headers: Record<string, string>

    @ApiProperty({ description: '过期时间（ISO 8601）', example: '2026-12-25T10:15:00.000Z' })
    expiresAt: string

    @ApiProperty({ description: '存储桶', example: 'web' })
    bucket: string

    @ApiProperty({ description: '对象键', example: 'sms/sheet/10241014/20261225/3f2c1a9e-7b4d-4c2e-9f11-0d6a8b5c2e71' })
    key: string
}
