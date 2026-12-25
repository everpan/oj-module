-- 首页路由设置（PostgreSQL 方言）：ON CONFLICT 幂等。
INSERT INTO sys_setting (key, module, "group", type, value, default_value, label_key, secret, update_time) VALUES ('framework.home_path', 'framework', 'general', 'string', '/home', '/home', 'system:setting.home_path', 0, 0) ON CONFLICT (key) DO NOTHING;
