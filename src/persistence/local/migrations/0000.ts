export const initialSchema = `
CREATE TABLE IF NOT EXISTS vault_migrations (version INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS entities (
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  value TEXT NOT NULL CHECK(json_valid(value)),
  PRIMARY KEY(kind,id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS entity_file ON entities(kind,json_extract(value,'$.fileId'));
INSERT OR IGNORE INTO vault_migrations(version) VALUES(1);
`;
