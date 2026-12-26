/** Garage S3 默认值。真实密钥只放在 Nacos 或环境变量，不写入仓库。 */
/** 同机服务访问 Garage S3 的 Docker 网络地址，不是管理端口 3903。 */
export const STORAGE_GARAGE_DEFAULT_ENDPOINT = 'http://chat-web-garage:3900'
/** 预签名使用的公网地址。主机参与签名，不能换成内网地址。 */
export const STORAGE_GARAGE_DEFAULT_PUBLIC_ENDPOINT = 'https://chat-web-garage.lisfes.cn'
/** 必须与 garage.toml 的 s3_region 一致。 */
export const STORAGE_GARAGE_DEFAULT_REGION = 'garage'
/** 默认存储桶。Garage 全局别名是 web。 */
export const STORAGE_GARAGE_DEFAULT_BUCKET = 'web'
/** 预签名默认有效秒数。 */
export const STORAGE_DEFAULT_EXPIRES_IN = 900
/** 预签名允许的最长有效秒数。 */
export const STORAGE_MAX_EXPIRES_IN = 86400
/** 文件在线预览服务（kkFileView）的公网入口，checkUrl 由它按 url 参数打开下载地址预览。 */
export const STORAGE_KKFILEVIEW_PREVIEW_URL = 'https://chat-web-kkfileview.lisfes.cn/onlinePreview'
/** 对象键最大长度，与 tb_storage_file.file_key 的 varchar(512) 唯一索引保持一致（utf8mb4 下 512*4=2048 字节，未超 3072 上限）。 */
export const STORAGE_MAX_OBJECT_KEY_LENGTH = 512
/** 目录前缀最大长度：对象键为 folder/随机 UUID，需为 UUID 与斜杠预留长度。 */
export const STORAGE_MAX_FOLDER_LENGTH = 475
/** 对象键目录前缀默认值：不传时对象直接放在桶根目录。 */
export const STORAGE_DEFAULT_FOLDER = ''

/** 内部 S3 操作客户端注入标记。同机请求走 Docker 网络端点。 */
export const STORAGE_S3 = Symbol('STORAGE_S3')

/** 预签名客户端注入标记。签名主机必须是调用方和浏览器可访问的公网端点。 */
export const STORAGE_PUBLIC_S3 = Symbol('STORAGE_PUBLIC_S3')

/** 已解析的 Garage 连接配置注入标记。 */
export const STORAGE_S3_CONFIG = Symbol('STORAGE_S3_CONFIG')
