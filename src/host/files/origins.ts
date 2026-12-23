import type { DatabaseSync } from 'node:sqlite'

// Index every generated edition, including updates of older deliverables.
// The canonical records stay in items. Branch copies get new origin rows.
export function ensureOrigins(db: DatabaseSync, rebuild = false) {
  if (
    !rebuild &&
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cw_origins'").get()
  )
    return
  const columns = "json_extract(e.value,'$.turnId'),json_extract(e.value,'$.version')"
  const known = "json_type(e.value,'$.turnId')='text'"
  const insert = `INSERT INTO cw_origins SELECT new.id,${columns} FROM json_each(new.body,'$.editions') e WHERE ${known};`
  db.exec(`BEGIN IMMEDIATE;
    DROP TRIGGER IF EXISTS origin_add;
    DROP TRIGGER IF EXISTS origin_change;
    DROP TRIGGER IF EXISTS origin_delete;
    DROP TABLE IF EXISTS cw_origins;
    DROP INDEX IF EXISTS by_origin;
    CREATE TABLE cw_origins(artifact TEXT NOT NULL,turn TEXT NOT NULL,version INTEGER NOT NULL,
      PRIMARY KEY(artifact,version)) STRICT, WITHOUT ROWID;
    CREATE INDEX origins_turn ON cw_origins(turn,artifact);
    CREATE TRIGGER origin_add AFTER INSERT ON items WHEN new.bucket='artifacts' BEGIN ${insert} END;
    CREATE TRIGGER origin_change AFTER UPDATE OF body ON items WHEN new.bucket='artifacts' AND
      json_extract(old.body,'$.editions') IS NOT json_extract(new.body,'$.editions')
      BEGIN DELETE FROM cw_origins WHERE artifact=old.id; ${insert} END;
    CREATE TRIGGER origin_delete AFTER DELETE ON items WHEN old.bucket='artifacts'
      BEGIN DELETE FROM cw_origins WHERE artifact=old.id; END;
    INSERT INTO cw_origins SELECT i.id,${columns} FROM items i,json_each(i.body,'$.editions') e
      WHERE i.bucket='artifacts' AND ${known};
    COMMIT;`)
}
