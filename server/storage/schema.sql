-- 1. ワールド全体の設定・進行状態
CREATE TABLE IF NOT EXISTS world_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- 2. 地形データ（16x16マスを1チャンクとして管理）
CREATE TABLE IF NOT EXISTS chunks (
  cx         INTEGER NOT NULL,
  cy         INTEGER NOT NULL,
  tiles_blob BLOB NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (cx, cy)
);

-- 3. 状態を持つ設置物（チェスト・かまど・作業台など）
CREATE TABLE IF NOT EXISTS containers (
  id        TEXT PRIMARY KEY,
  cx        INTEGER NOT NULL,
  cy        INTEGER NOT NULL,
  x         INTEGER NOT NULL,
  y         INTEGER NOT NULL,
  type      TEXT NOT NULL,
  data_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_containers_chunk ON containers(cx, cy);

-- 4. プレイヤーの永続データ（切断後も持ち物と位置を保持）
CREATE TABLE IF NOT EXISTS players (
  player_id      TEXT PRIMARY KEY,
  nickname       TEXT NOT NULL,
  token_hash     TEXT NOT NULL,
  x              REAL NOT NULL,
  y              REAL NOT NULL,
  hp             INTEGER NOT NULL,
  inventory_json TEXT NOT NULL,
  last_seen_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_players_token_hash ON players(token_hash);

-- 5. 永続化対象の地上ドロップ（重要ドロップ）
CREATE TABLE IF NOT EXISTS world_drops (
  id         INTEGER PRIMARY KEY,
  item_id    TEXT NOT NULL,
  count      INTEGER NOT NULL,
  x          REAL NOT NULL,
  y          REAL NOT NULL,
  meta_json  TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_world_drops_pos ON world_drops(x, y);

