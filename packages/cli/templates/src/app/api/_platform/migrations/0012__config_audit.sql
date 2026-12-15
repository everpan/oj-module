-- 0012__config_audit（sqlite 方言）：页面侧配置写动作审计 + 脱敏 doc 快照（计划 20261215-1540 §6.1）。
-- 共享表（tenant: false，与 sys_setting / market_release 同口径）：站点级配置留痕，仅 superadmin 读写。
-- 边界：本表为页面侧留痕（CLI / SQL / curl 直调不经此链路），仅追加、不随配置回滚删除。
CREATE TABLE sys_config_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL,
  action TEXT NOT NULL,
  generation INTEGER NOT NULL DEFAULT 0,
  sha256_before TEXT NOT NULL DEFAULT '',
  sha256_after TEXT NOT NULL DEFAULT '',
  patch_keys TEXT NOT NULL DEFAULT '[]',
  doc_snapshot TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT 0
);
