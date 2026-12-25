-- 首页路由设置（站点管理页可改）：空串 = 恢复默认首页 /home。幂等，供存量站点升级补行。
INSERT OR IGNORE INTO sys_setting (key, module, "group", type, value, default_value, label_key, secret, update_time) VALUES ('framework.home_path', 'framework', 'general', 'string', '/home', '/home', 'system:setting.home_path', 0, 0);
