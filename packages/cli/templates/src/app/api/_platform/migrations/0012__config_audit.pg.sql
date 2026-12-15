-- 0012__config_audit（pg 方言）：同 sqlite 版，仅自增列方言差异（BIGSERIAL）。
CREATE TABLE sys_config_audit (
  id BIGSERIAL PRIMARY KEY,
  username TEXT NOT NULL,
  action TEXT NOT NULL,
  generation BIGINT NOT NULL DEFAULT 0,
  sha256_before TEXT NOT NULL DEFAULT '',
  sha256_after TEXT NOT NULL DEFAULT '',
  patch_keys TEXT NOT NULL DEFAULT '[]',
  doc_snapshot TEXT NOT NULL,
  created_at BIGINT NOT NULL DEFAULT 0
);
