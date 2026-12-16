// 逐 key 配置文档字典（R7，docs/prd/20261216-1030 §R7）：`${section}.${path}` →
// system:config.doc* i18n 键。LeafRow 在每个配置行上方渲染说明行（该键的作用与
// 配置方式），便于用户确认后再改。缺位 = 无说明行（如 vars 用户自定义键——
// 由部署方自释义，框架不臆测）。文案事实源：oj 仓库 config.yaml 注释 + api-manual
// （改 oj 配置语义时同步此处与双语 locales）。
// 与 config-view 同域拆出（react-refresh 要求非组件导出独立文件）。

export const CONFIG_KEY_DOCS: Record<string, string> = {
	// ---- auth ----
	"auth.jwt_secret": "docAuthJwtSecret",
	"auth.access_token_duration": "docAuthAccessTokenDuration",
	"auth.refresh_token_duration": "docAuthRefreshTokenDuration",
	"auth.anonymous_paths": "docAuthAnonymousPaths",
	// ---- db ----
	"db.default": "docDbDefault",
	// ---- blob ----
	"blob.driver": "docBlobDriver",
	"blob.root": "docBlobRoot",
	"blob.backends": "docBlobBackends",
	// ---- platform ----
	"platform.modules": "docPlatformModules",
	"platform.root": "docPlatformRoot",
	"platform.exec": "docPlatformExec",
	// ---- server ----
	"server.host": "docServerHost",
	"server.port": "docServerPort",
	"server.public_key_path": "docServerPublicKeyPath",
	"server.certificate_path": "docServerCertificatePath",
	"server.migrate_on_start": "docServerMigrateOnStart",
	"server.schema_validation": "docServerSchemaValidation",
	"server.js_heap_limit_bytes": "docServerJsHeapLimitBytes",
	"server.route_timeouts": "docServerRouteTimeouts",
	"server.response_headers": "docServerResponseHeaders",
	"server.content_security_policy": "docServerContentSecurityPolicy",
	"server.cors": "docServerCors",
	"server.reload_api": "docServerReloadApi",
	"server.mcp": "docServerMcp",
	"server.blob_upload_max_bytes": "docServerBlobUploadMaxBytes",
	// ---- tenant ----
	"tenant.enable": "docTenantEnable",
	"tenant.header_key": "docTenantHeaderKey",
	"tenant.sql_guard": "docTenantSqlGuard",
	"tenant.allow_as_tenant": "docTenantAllowAsTenant",
	"tenant.anonymous_paths": "docTenantAnonymousPaths",
	"tenant.shared_allow": "docTenantSharedAllow",
	"tenant.require_signed_claim": "docTenantRequireSignedClaim",
};

// 可添加段（R8）：表配置模式下 doc 缺席的部署形态段，经「添加段」以最小合法骨架落库。
// 骨架文案源 = oj sample/config.yaml（多数段「块存在即启用」，骨架即最小启用形态）；
// 不在骨架表的段不进入选择列表（形状未证，宁缺毋滥——reload 装配校验失败会整段回滚）。
export const ADDABLE_SECTIONS: Record<string, unknown> = {
	redis: { default: "redis://127.0.0.1:6379/1" },
	es: { endpoint: "http://127.0.0.1:9200" },
	// blob 用命名 backends 自包含形态（平铺换 driver 需跨键联动易漏配成无效配置）：
	// 切 local→s3 只改 default 后端对象（driver/endpoint/bucket/region/access_key/
	// secret_key/path_style 一起改）；平铺与 backends 并存且平铺非默认 = 歧义报错。
	blob: { backends: { default: { driver: "local", root: "uploads" } } },
	smtp: { workers: 4, queue_capacity: 256 },
	kafkas: { default: { brokers: ["127.0.0.1:9092"], group: "default" } },
	rabbits: { default: { url: "amqp://guest:guest@127.0.0.1:5672" } },
};
