-- 0014__market_product_maintainer（sqlite 方言）：产品维护人清单（20261225-1630 四方评审修正裁决）。
-- 一行 = (产品, 站点用户) 的发布授权声明，替代 market_release.key_id「首发 key 绑定」。
-- 铁律：
--   · 授权真源是 user_id 清单（可多人、可换人、可离职交接），签名 key 只证明包来源；
--   · 共享表（tenant: false，与 market_release 同口径）——产品维护权是站点级事实；
--   · 纯 DDL：存量从 market_release.key_id 经 market_owner_key(key_id, public_key)
--     反查 user_id 的播种在运行时一次性幂等对账完成（跨表反查非纯 SQL 可表达），
--     播种失败 fail-closed 阻断发布，不静默留空清单。
CREATE TABLE IF NOT EXISTS market_product_maintainer (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  role TEXT NOT NULL DEFAULT 'maintainer',
  added_by INTEGER,
  created_at INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_market_product_maintainer ON market_product_maintainer (product, user_id);
CREATE INDEX IF NOT EXISTS idx_market_product_maintainer_user ON market_product_maintainer (user_id);
