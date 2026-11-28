-- 混款购票只收一笔，各款票按实际张数与单价入账。旧单无需回填。
CREATE TABLE IF NOT EXISTS ticket_group_item (
  payment_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  group_id VARCHAR(64) NOT NULL,
  group_name VARCHAR(120) NOT NULL,
  product_name VARCHAR(255) NOT NULL,
  min_qty INT NOT NULL,
  quantity INT NOT NULL,
  unit_price DECIMAL(10,2) NOT NULL,
  refunded_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
  credited_at DATETIME NULL,
  PRIMARY KEY (payment_id, product_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
