-- 0014__market_product_maintainer（mysql 方言）：同 sqlite 版，自增列 BIGINT AUTO_INCREMENT。
CREATE TABLE IF NOT EXISTS market_product_maintainer (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  product VARCHAR(64) NOT NULL,
  user_id BIGINT NOT NULL,
  role VARCHAR(32) NOT NULL DEFAULT 'maintainer',
  added_by BIGINT,
  created_at BIGINT NOT NULL DEFAULT 0,
  UNIQUE KEY ux_market_product_maintainer (product, user_id),
  KEY idx_market_product_maintainer_user (user_id)
);
