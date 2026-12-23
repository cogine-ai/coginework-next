import type { DatabaseSync } from 'node:sqlite'
import type { Task, TaskHit, Turn } from '../protocol/views.ts'
import type { Store } from './store.ts'
import { check } from './errors.ts'

/** A derived SQLite index. Only user-visible fields ever enter it. No model instructions, credentials or tool arguments. */
const buckets = "('turns','tasks','artifacts')"
const objects = [
  'cw_documents_v1',
  'cw_search',
  'cw_index_insert',
  'cw_index_update',
  'cw_index_delete',
]
const insertNew = `INSERT INTO cw_search(rowid,task,kind,entity,content)
  SELECT seq,task,kind,entity,content FROM cw_documents_v1 WHERE seq=new.seq;`
const schema = `
  DROP TRIGGER IF EXISTS cw_index_insert;
  DROP TRIGGER IF EXISTS cw_index_delete;
  DROP TRIGGER IF EXISTS cw_index_update;
  DROP TABLE IF EXISTS cw_search;
  DROP VIEW IF EXISTS cw_documents_v1;
  CREATE VIEW cw_documents_v1 AS SELECT seq,
    CASE WHEN bucket='tasks' THEN id ELSE parent END AS task,
    bucket AS kind,id AS entity,
    CASE bucket
    WHEN 'tasks' THEN json_extract(body,'$.title')
    WHEN 'turns' THEN json_extract(body,'$.text')||char(10)||
      coalesce((SELECT group_concat(json_extract(value,'$.text'),char(10)) FROM json_each(items.body,'$.previousCorrections'))||char(10),'')||
      coalesce(json_extract(body,'$.correction.text'),'')||char(10)||
      coalesce((SELECT group_concat(v.value,char(10)) FROM json_each(items.body,'$.requests') q,
        json_each(q.value,'$.responses') r,json_each(r.value) v
        WHERE json_extract(q.value,'$.kind')='question'),'')||char(10)||json_extract(body,'$.reply')
    WHEN 'artifacts' THEN json_extract(body,'$.name')||char(10)||
      coalesce((SELECT group_concat(json_extract(value,'$.text'),char(10)) FROM json_each(items.body,'$.notes')),'')
    END AS content
    FROM items WHERE bucket IN ${buckets} AND state!='removed';
  CREATE VIRTUAL TABLE cw_search USING fts5(task UNINDEXED,kind UNINDEXED,entity UNINDEXED,content,tokenize='trigram',detail=none,columnsize=0);
  CREATE TRIGGER cw_index_insert AFTER INSERT ON items WHEN new.bucket IN ${buckets}
    BEGIN ${insertNew} END;
  CREATE TRIGGER cw_index_delete AFTER DELETE ON items WHEN old.bucket IN ${buckets}
    BEGIN DELETE FROM cw_search WHERE rowid=old.seq; END;
  CREATE TRIGGER cw_index_update AFTER UPDATE OF state,body ON items WHEN
    (new.bucket='tasks' AND json_extract(old.body,'$.title') IS NOT json_extract(new.body,'$.title'))
    OR (new.bucket='turns' AND ((old.state='removed')!=(new.state='removed') OR
      json_extract(old.body,'$.text','$.reply','$.correction.text','$.previousCorrections','$.requests') IS NOT json_extract(new.body,'$.text','$.reply','$.correction.text','$.previousCorrections','$.requests')))
    OR (new.bucket='artifacts' AND json_extract(old.body,'$.name','$.notes') IS NOT json_extract(new.body,'$.name','$.notes'))
    BEGIN DELETE FROM cw_search WHERE rowid=old.seq; ${insertNew} END;
  INSERT INTO cw_search(rowid,task,kind,entity,content) SELECT seq,task,kind,entity,content FROM cw_documents_v1;
`
export function ensureIndex(sql: DatabaseSync, rebuild = false) {
  if (
    !rebuild &&
    sql
      .prepare(
        `SELECT count(*) n FROM sqlite_schema WHERE name IN (SELECT value FROM json_each(?))
      AND (name!='cw_documents_v1' OR instr(sql,'$.responses')>0)`,
      )
      .get(JSON.stringify(objects))?.n === objects.length
  )
    return
  sql.exec('BEGIN IMMEDIATE')
  try {
    sql.exec(schema)
    sql.exec("INSERT INTO cw_search(cw_search) VALUES('integrity-check')")
    sql.exec('COMMIT')
  } catch (e) {
    if (sql.isTransaction) sql.exec('ROLLBACK')
    throw e
  }
}
function filter(keyword: string) {
  // Trigram indexing cannot match fewer than three code points. Use the compact
  // projection for a short literal. %, _ and quotes are ordinary user input.
  return [...keyword].length >= 3 && !/[%_\0]/.test(keyword)
    ? { sql: 'content LIKE ?', arg: '%' + keyword + '%' }
    : { sql: 'instr(lower(content),lower(?))>0', arg: keyword }
}
export function excerptOf(text: string, term: string, max = 136) {
  const at = Math.max(0, text.toLowerCase().indexOf(term.toLowerCase()))
  const start = Math.max(0, at - Math.floor((max - Math.min(max, term.length)) / 3))
  const end = Math.min(text.length, start + max)
  return (
    (start ? '…' : '') + text.slice(start, end).replaceAll(/\s+/g, ' ') + (end < text.length ? '…' : '')
  )
}
export function findTasks(
  db: Store,
  keyword: string,
  archived: boolean,
  limit: number,
  offset: number,
  agent?: string,
  origin?: string,
) {
  const query = filter(keyword)
  const rows = db.sql
    .prepare(
      `WITH hits AS MATERIALIZED (
      SELECT task,max(rowid) AS last FROM cw_search WHERE ${query.sql} GROUP BY task
    )
    SELECT items.body AS body,hits.last AS last
    FROM hits JOIN items ON items.bucket='tasks' AND items.id=hits.task
    WHERE json_extract(items.body,'$.archived')=? ${agent ? 'AND items.parent=?' : ''}
    ${origin ? "AND json_extract(items.body,'$.origin')=?" : ''}
    ORDER BY json_extract(items.body,'$.pinned') DESC,items.touched DESC,items.seq DESC LIMIT ? OFFSET ?`,
    )
    .all(
      query.arg,
      Number(archived),
      ...(agent ? [agent] : []),
      ...(origin ? [origin] : []),
      limit + 1,
      offset,
    )
  const match = db.sql.prepare('SELECT kind,entity,content FROM cw_search WHERE rowid=?')
  return {
    hasMore: rows.length > limit,
    tasks: rows.slice(0, limit).map((row) => {
      const task: Task = JSON.parse(String(row.body))
      const hit = match.get(Number(row.last))!
      return {
        ...task,
        match: {
          id: String(hit.entity),
          kind: hit.kind as 'tasks' | 'turns' | 'artifacts',
          excerpt: excerptOf(String(hit.content), keyword),
        },
      } satisfies TaskHit
    }),
  }
}
export function recallTurns(db: Store, taskId: string, keyword: string): Turn[] {
  const term = keyword.trim().slice(0, 128)
  check(term, 'empty_search', '请给出要查找的原话或关键词')
  const query = filter(term)
  return db.list(
    'turns',
    `AND parent=? AND state='done' AND seq IN (
    SELECT rowid FROM cw_search WHERE ${query.sql} AND task=? AND kind='turns'
    ) ORDER BY seq DESC LIMIT 6`,
    taskId,
    query.arg,
    taskId,
  )
}
