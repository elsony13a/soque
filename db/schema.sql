-- MySQL 8.0 schema (RDS MySQL 8.0+). Safe to run again: every statement is IF NOT EXISTS.
-- All timestamps are UTC (the backend sets the session time zone to +00:00).
-- Run:  mysql -h <rds-endpoint> -u souqy -p souqy < db/schema.sql

CREATE TABLE IF NOT EXISTS categories (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  slug VARCHAR(191) NOT NULL UNIQUE,
  icon VARCHAR(32)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS products (
  id INT AUTO_INCREMENT PRIMARY KEY,
  merchant_id VARCHAR(128) NOT NULL,        -- Cognito sub of the merchant
  merchant_name VARCHAR(255) NOT NULL DEFAULT 'Souqy Store',
  category_id INT NULL,
  title VARCHAR(255) NOT NULL,
  description TEXT NOT NULL,
  price_cents INT NOT NULL,
  old_price_cents INT NULL,                 -- for the crossed-out price / discount badge
  stock INT NOT NULL DEFAULT 0,
  image_key VARCHAR(1024) NULL,             -- S3 key (or full URL for seed data)
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  -- product review workflow: seed rows are 'approved', new merchant products start 'pending'
  status VARCHAR(16) NOT NULL DEFAULT 'approved',
  pending_image_key VARCHAR(1024) NULL,     -- private prefix, only admin sees it (presigned GET)
  review_comment TEXT NULL,
  reviewed_by VARCHAR(128) NULL,
  reviewed_at DATETIME(3) NULL,
  CONSTRAINT products_price_chk CHECK (price_cents >= 0),
  CONSTRAINT products_stock_chk CHECK (stock >= 0),
  CONSTRAINT products_status_chk CHECK (status IN ('pending','approved','rejected')),
  CONSTRAINT products_category_fk FOREIGN KEY (category_id) REFERENCES categories(id),
  INDEX products_title (title),
  INDEX products_category (category_id),
  INDEX products_merchant (merchant_id),
  INDEX products_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS orders (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id VARCHAR(128) NOT NULL,
  user_email VARCHAR(320) NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending',  -- pending | paid | cancelled
  total_cents INT NOT NULL,
  address TEXT NOT NULL,
  phone VARCHAR(64) NOT NULL,
  expires_at DATETIME(3) NOT NULL,                -- unpaid orders release stock after this
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  paid_at DATETIME(3) NULL,
  INDEX orders_user (user_id),
  INDEX orders_pending_expiry (status, expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS order_items (
  id INT AUTO_INCREMENT PRIMARY KEY,
  order_id INT NOT NULL,
  product_id INT NOT NULL,
  merchant_id VARCHAR(128) NOT NULL,
  title VARCHAR(255) NOT NULL,
  unit_price_cents INT NOT NULL,                  -- price frozen at purchase time
  qty INT NOT NULL,
  CONSTRAINT order_items_qty_chk CHECK (qty > 0),
  CONSTRAINT order_items_order_fk FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
  CONSTRAINT order_items_product_fk FOREIGN KEY (product_id) REFERENCES products(id),
  INDEX order_items_merchant (merchant_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Idempotency: every gateway event is processed once (PRIMARY KEY on event_id)
CREATE TABLE IF NOT EXISTS payment_events (
  event_id VARCHAR(191) PRIMARY KEY,
  order_id INT NOT NULL,
  status VARCHAR(16) NOT NULL,
  received_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT payment_events_order_fk FOREIGN KEY (order_id) REFERENCES orders(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Merchant applications: a normal user applies, an admin approves, THEN the user is added to the Cognito group "merchants".
CREATE TABLE IF NOT EXISTS merchant_applications (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id VARCHAR(128) NOT NULL,         -- Cognito sub
  username VARCHAR(128) NOT NULL,        -- cognito:username (needed for AdminAddUserToGroup)
  email VARCHAR(320) NULL,
  store_name VARCHAR(255) NOT NULL,
  business_info TEXT NOT NULL,
  commercial_reg VARCHAR(128) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending',
  review_comment TEXT NULL,
  reviewed_by VARCHAR(128) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  reviewed_at DATETIME(3) NULL,
  -- MySQL has no partial unique index. This generated column holds user_id only while pending
  -- (NULL otherwise, and NULLs never collide), so a user can have only ONE pending application.
  pending_user_id VARCHAR(128) GENERATED ALWAYS AS (IF(status = 'pending', user_id, NULL)) STORED,
  CONSTRAINT merchant_app_status_chk CHECK (status IN ('pending','approved','rejected')),
  UNIQUE INDEX merchant_app_one_pending (pending_user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS merchants (
  user_id VARCHAR(128) PRIMARY KEY,
  store_name VARCHAR(255) NOT NULL,
  banned BOOLEAN NOT NULL DEFAULT FALSE,
  ban_reason TEXT NULL,
  approved_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Returns. One active (not rejected) return per order item.
CREATE TABLE IF NOT EXISTS returns (
  id INT AUTO_INCREMENT PRIMARY KEY,
  order_id INT NOT NULL,
  order_item_id INT NOT NULL,
  user_id VARCHAR(128) NOT NULL,
  merchant_id VARCHAR(128) NOT NULL,
  product_id INT NOT NULL,
  qty INT NOT NULL,
  reason TEXT NOT NULL,
  photo_keys JSON NOT NULL DEFAULT (JSON_ARRAY()),   -- keys in the RETURNS bucket
  -- requested -> approved | rejected -> (item received & inspected) refund_pending -> refunded | refund_failed
  status VARCHAR(16) NOT NULL DEFAULT 'requested',
  team_note TEXT NULL,
  merchant_note TEXT NULL,
  resellable BOOLEAN NULL,
  refund_cents INT NOT NULL,
  refund_key VARCHAR(191) NOT NULL,                  -- idempotency key sent to the payment gateway
  refund_ref VARCHAR(191) NULL,                      -- gateway refund id
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  -- replaces the partial unique index (WHERE status NOT IN ('rejected')): NULL once rejected
  active_item_id INT GENERATED ALWAYS AS (IF(status <> 'rejected', order_item_id, NULL)) STORED,
  CONSTRAINT returns_status_chk CHECK (status IN ('requested','approved','rejected','refund_pending','refunded','refund_failed')),
  CONSTRAINT returns_order_fk FOREIGN KEY (order_id) REFERENCES orders(id),
  CONSTRAINT returns_item_fk FOREIGN KEY (order_item_id) REFERENCES order_items(id),
  UNIQUE INDEX returns_one_active_per_item (active_item_id),
  INDEX returns_user (user_id),
  INDEX returns_merchant (merchant_id),
  INDEX returns_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
