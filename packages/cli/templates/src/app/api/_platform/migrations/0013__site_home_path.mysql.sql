-- 首页路由设置（MySQL 方言）：保留字 key/group 反引号。
INSERT IGNORE INTO sys_setting (`key`, module, `group`, type, value, default_value, label_key, secret, update_time) VALUES ('framework.home_path', 'framework', 'general', 'string', '/home', '/home', 'system:setting.home_path', 0, 0);
