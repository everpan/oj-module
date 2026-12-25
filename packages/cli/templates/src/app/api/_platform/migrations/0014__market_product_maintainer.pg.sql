-- 0014__market_product_maintainer（pg 方言）：同 sqlite 版，自增列 BIGSERIAL。
CREATE TABLE IF NOT EXISTS market_product_maintainer (
  id BIGSERIAL PRIMARY KEY,
  product TEXT NOT NULL,
  user_id BIGINT NOT NULL,
  role TEXT NOT NULL DEFAULT 'maintainer',
  added_by BIGINT,
  created_at BIGINT NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_market_product_maintainer ON market_product_maintainer (product, user_id);
CREATE INDEX IF NOT EXISTS idx_market_product_maintainer_user ON market_product_maintainer (user_id);
