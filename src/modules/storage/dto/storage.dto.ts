import { ApiProperty } from '@nestjs/swagger'
import { Type } from 'class-transformer'
import { IsInt, IsNotEmpty, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator'

/** 对象键和前缀的统一规则：不以斜杠开头，禁止反斜杠、路径穿越和控制字符。 */
const STORAGE_KEY_PATTERN = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))(?!.*\\)[^\u0000-\u001f\u007f]{1,512}$/

/** 存储对象元数据：上传、查询对象以及列表返回的单个对象。 */
export class StorageObjectResponseDto {
    @ApiProperty({ description: '对象键', example: 'sms/sheet/10241014/20261225/3f2c1a9e-7b4d-4c2e-9f11-0d6a8b5c2e71' })
    key: string

    @ApiProperty({ description: '文件 ID，取对象键末尾一段', example: '3f2c1a9e-7b4d-4c2e-9f11-0d6a8b5c2e71' })
    id: string

    @ApiProperty({ description: '对象大小（字节）', example: 2048 })
    size: number

    @ApiProperty({ description: '对象内容类型', example: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
    contentType: string

    @ApiProperty({ description: '对象 ETag，已去除首尾引号', example: '9f1c6b7a2d4e8f0a' })
    etag: string

    @ApiProperty({ description: '对象最后修改时间（yyyy-MM-dd HH:mm:ss）', example: '2026-12-25 18:00:00' })
    lastModified: string
}

/** 查询、下载和删除对象共用的对象键请求。 */
export class StorageObjectKeyRequestDto {
    @ApiProperty({ description: '对象键', example: 'sms/sheet/10241014/20261225/3f2c1a9e-7b4d-4c2e-9f11-0d6a8b5c2e71' })
    @IsString({ message: '对象键必须是字符串' })
    @IsNotEmpty({ message: '对象键不能为空' })
    @MaxLength(512, { message: '对象键不能超过512个字符' })
    @Matches(STORAGE_KEY_PATTERN, { message: '对象键不能以斜杠开头，也不能包含反斜杠、路径穿越或控制字符' })
    key: string
}

/** 下载对象响应：Base64 编码的原始字节。 */
export class StorageObjectContentResponseDto extends StorageObjectResponseDto {
    @ApiProperty({ description: '文件内容（Base64 编码）', example: 'UEsDBBQAAAAIA...' })
    contentBase64: string
}

/** 查询对象元数据响应：对象元数据 + storage 文件表记录的文件字段（fileId、fileName、fileKey、fileSize、bucket、source）。 */
export class StorageObjectInfoResponseDto extends StorageObjectResponseDto {
    @ApiProperty({ description: '文件 ID：对象键末尾的随机 UUID', example: '3f2c1a9e-7b4d-4c2e-9f11-0d6a8b5c2e71' })
    fileId: string

    @ApiProperty({ description: '文件名：文件表记录的文件名，未记录时为空', required: false, example: 'numbers.xlsx' })
    fileName?: string

    @ApiProperty({ description: '对象键：目录前缀加随机 UUID', example: 'sms/sheet/3f2c1a9e-7b4d-4c2e-9f11-0d6a8b5c2e71' })
    fileKey: string

    @ApiProperty({ description: '文件字节数：文件表记录的大小，未记录时为空', required: false, example: 20480 })
    fileSize?: number

    @ApiProperty({ description: '存储桶', example: 'web' })
    bucket: string

    @ApiProperty({ description: '来源服务：记录文件由哪个服务的接口存入；未记录时为空', required: false, example: 'chat-web-sms-service' })
    source?: string
}

/** 按文件 ID 查询文件信息请求。 */
export class StorageFileIdRequestDto {
    @ApiProperty({ description: '文件 ID：对象键末尾的随机 UUID', example: '3f2c1a9e-7b4d-4c2e-9f11-0d6a8b5c2e71' })
    @IsString({ message: '文件 ID 必须是字符串' })
    @IsNotEmpty({ message: '文件 ID 不能为空' })
    @MaxLength(36, { message: '文件 ID 不能超过36个字符' })
    fileId: string
}

/** 文件信息响应：上传、获取文件信息、获取下载地址三个接口共用的文件字段。 */
export class StorageFileInfoResponseDto {
    @ApiProperty({ description: '文件 ID：对象键末尾的随机 UUID', example: '3f2c1a9e-7b4d-4c2e-9f11-0d6a8b5c2e71' })
    fileId: string

    @ApiProperty({ description: '文件名：文件表记录的文件名，未记录时为空', required: false, example: 'numbers.xlsx' })
    fileName?: string

    @ApiProperty({ description: '对象键：目录前缀加随机 UUID', example: 'sms/sheet/3f2c1a9e-7b4d-4c2e-9f11-0d6a8b5c2e71' })
    fileKey: string

    @ApiProperty({ description: '文件字节数：文件表记录的大小，未记录时为空', required: false, example: 20480 })
    fileSize?: number

    @ApiProperty({ description: '存储桶', example: 'web' })
    bucket: string

    @ApiProperty({ description: '来源服务：记录文件由哪个服务的接口存入；未记录时为空', required: false, example: 'chat-web-sms-service' })
    source?: string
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
    @MaxLength(512, { message: '前缀不能超过512个字符' })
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
    @ApiProperty({
        description: '上传文件原始文件名；写入 storage 文件表，不参与对象键；下载预签名忽略',
        required: false,
        example: 'numbers.xlsx'
    })
    @IsOptional()
    @IsString({ message: '文件名必须是字符串' })
    @MaxLength(255, { message: '文件名长度不能超过255位' })
    fileName?: string

    @ApiProperty({
        description: '上传文件字节数；写入 storage 文件表；下载预签名忽略',
        required: false,
        example: 20480
    })
    @IsOptional()
    @Type(() => Number)
    @IsInt({ message: '文件字节数必须是整数' })
    @Min(0, { message: '文件字节数不能小于0' })
    fileSize?: number

    @ApiProperty({
        description: '来源服务：记录文件由哪个服务的接口存入，写入 storage 文件表；下载预签名忽略',
        required: false,
        example: 'chat-web-sms-service'
    })
    @IsOptional()
    @IsString({ message: '来源服务必须是字符串' })
    @MaxLength(64, { message: '来源服务长度不能超过64位' })
    source?: string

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

    @ApiProperty({
        description: '下载时覆盖响应头 Content-Disposition；传 inline 让浏览器直接打开预览，不传按对象默认（附件下载）',
        required: false,
        example: 'inline'
    })
    @IsOptional()
    @IsString({ message: '响应头 Content-Disposition 必须是字符串' })
    @MaxLength(255, { message: '响应头 Content-Disposition 长度不能超过255位' })
    @Matches(/^(?:inline|attachment)(?:;\s*filename\*=?UTF-8''[^;\r\n]{1,200})?$/i, {
        message: '响应头 Content-Disposition 只能是 inline 或 attachment，可带 UTF-8 文件名'
    })
    responseContentDisposition?: string
}

/**
 * 服务间上传对象请求：文件内容在 HTTP 请求体中以原始字节发送，不在 JSON 内 Base64 编码。
 *
 * 对象键由 Storage 按 folder + 随机 UUID 生成；内容类型、来源服务、创建人通过请求头传递。
 * 文件名由 Storage 根据来源信息生成，不在入参中接收。
 */
export class StorageUploadObjectRequestDto {
    @ApiProperty({
        description: '对象目录前缀；不传时使用桶根目录。Storage 会在其后拼上随机 UUID 生成对象键',
        required: false,
        example: 'sms/sheet'
    })
    @IsOptional()
    @IsString({ message: '目录前缀必须是字符串' })
    @MaxLength(475, { message: '目录前缀不能超过475个字符' })
    @Matches(STORAGE_KEY_PATTERN, { message: '目录前缀不能以斜杠开头，也不能包含反斜杠、路径穿越或控制字符' })
    folder?: string

    @ApiProperty({ description: '对象内容类型；不传默认 application/octet-stream', required: false, example: 'image/png' })
    @IsOptional()
    @IsString({ message: '对象内容类型必须是字符串' })
    @MaxLength(255, { message: '对象内容类型长度不能超过255位' })
    contentType?: string

    @ApiProperty({
        description: '来源服务：记录文件由哪个服务的接口存入，写入 storage 文件表；如 chat-web-sms-service',
        required: false,
        example: 'chat-web-sms-service'
    })
    @IsOptional()
    @IsString({ message: '来源服务必须是字符串' })
    @MaxLength(64, { message: '来源服务长度不能超过64位' })
    source?: string

    @ApiProperty({
        description: '文件创建人（操作人账号或已摘要的服务调用者）',
        required: false,
        example: '2149446185344106496'
    })
    @IsOptional()
    @IsString({ message: '创建人必须是字符串' })
    @MaxLength(64, { message: '创建人长度不能超过64位' })
    createBy?: string
}

/** 服务间上传对象响应：文件信息（fileId、fileName、fileKey、fileSize、bucket、source）+ 即时可用的临时下载地址。 */
export class StorageUploadObjectResponseDto extends StorageFileInfoResponseDto {
    @ApiProperty({
        description: '临时下载预签名地址，默认 900 秒过期，只用于即时返回前端，不能落库',
        example: 'https://chat-web-garage.lisfes.cn/web/sms/sheet/a.bin?X-Amz-Expires=900'
    })
    fileUrl: string

    @ApiProperty({
        description: '在线预览地址（checkUrl）：由 fileUrl 拼成 kkFileView 预览入口，与 fileUrl 同时过期，不能落库',
        example:
            'https://chat-web-kkfileview.lisfes.cn/onlinePreview?url=aHR0cHMlM0ElMkYlMkZjaGF0LXdlYi1nYXJhZ2UubGlzZmVzLmNuJTJGd2ViJTJGc21zJTJGc2hlZXQlMkZhLmJpbiUzRlgtQW16LUV4cGlyZXMlM0Q5MDA%3D'
    })
    checkUrl: string

    @ApiProperty({
        description: '临时下载地址过期时间，与 fileUrl、checkUrl 同时过期，格式 yyyy-MM-dd HH:mm:ss，不能落库',
        example: '2026-12-25 18:15:00'
    })
    expire: string
}

/** 生成预签名地址响应。 */
export class StoragePresignResponseDto {
    @ApiProperty({
        description: '预签名访问地址，使用公网端点',
        example: 'https://chat-web-garage.lisfes.cn/web/sms/sheet/a.bin?X-Amz-Expires=900'
    })
    url: string

    @ApiProperty({
        description: '在线预览地址（checkUrl），仅下载预签名返回：由 url 拼成 kkFileView 预览入口，与 url 同时过期',
        required: false,
        example:
            'https://chat-web-kkfileview.lisfes.cn/onlinePreview?url=aHR0cHMlM0ElMkYlMkZjaGF0LXdlYi1nYXJhZ2UubGlzZmVzLmNuJTJGd2ViJTJGc21zJTJGc2hlZXQlMkZhLmJpbiUzRlgtQW16LUV4cGlyZXMlM0Q5MDA%3D'
    })
    checkUrl?: string

    @ApiProperty({ description: '预签名使用的 HTTP 方法', enum: ['GET', 'PUT'], example: 'GET' })
    method: 'GET' | 'PUT'

    @ApiProperty({ description: '请求必须携带的头部', type: Object, example: {} })
    headers: Record<string, string>

    @ApiProperty({ description: '过期时间（yyyy-MM-dd HH:mm:ss）', example: '2026-12-25 18:15:00' })
    expire: string

    @ApiProperty({ description: '存储桶', example: 'web' })
    bucket: string

    @ApiProperty({ description: '对象键', example: 'sms/sheet/10241014/20261225/3f2c1a9e-7b4d-4c2e-9f11-0d6a8b5c2e71' })
    key: string
}

/** 下载预签名地址响应：预签名地址 + 文件信息（fileId、fileName、fileKey、fileSize、bucket、source）；表里没有记录时文件字段为空。 */
export class StoragePresignDownloadResponseDto extends StoragePresignResponseDto {
    @ApiProperty({ description: '文件 ID：对象键末尾的随机 UUID', example: '3f2c1a9e-7b4d-4c2e-9f11-0d6a8b5c2e71' })
    fileId: string

    @ApiProperty({ description: '文件名：文件表记录的文件名，未记录时为空', required: false, example: 'numbers.xlsx' })
    fileName?: string

    @ApiProperty({ description: '对象键：目录前缀加随机 UUID', example: 'sms/sheet/3f2c1a9e-7b4d-4c2e-9f11-0d6a8b5c2e71' })
    fileKey: string

    @ApiProperty({ description: '文件字节数：文件表记录的大小，未记录时为空', required: false, example: 20480 })
    fileSize?: number

    @ApiProperty({ description: '来源服务：记录文件由哪个服务的接口存入；未记录时为空', required: false, example: 'chat-web-sms-service' })
    source?: string
}
