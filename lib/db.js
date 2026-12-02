'use strict';
/**
 * Camada de banco de dados.
 *  - Com TURSO_DATABASE_URL definida: usa o Turso (SQLite na nuvem) — é o modo da Vercel.
 *  - Sem ela: usa um arquivo SQLite local (Node 22.5+), bom para testar no computador.
 *
 * As duas versões oferecem a mesma interface:
 *   execute(sql, args)  -> { rows, changes, lastInsertRowid }
 *   batch([{sql,args}]) -> lista de resultados; tudo ou nada (transação)
 */
const fs = require('node:fs');
const path = require('node:path');

function criarLocal(dataDir) {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = require('node:sqlite'));
  } catch {
    throw new Error('Para rodar localmente sem o Turso é preciso Node.js 22.5 ou mais novo.');
  }
  fs.mkdirSync(dataDir, { recursive: true });
  const arquivo = path.join(dataDir, 'barbearia.db');
  const db = new DatabaseSync(arquivo);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

  const exec = (sql, args = []) => {
    const st = db.prepare(sql);
    if (/^\s*(select|with|pragma)/i.test(sql)) {
      return { rows: st.all(...args).map((r) => ({ ...r })), changes: 0, lastInsertRowid: 0 };
    }
    const r = st.run(...args);
    return { rows: [], changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
  };

  return {
    modo: `arquivo local (${arquivo})`,
    async execute(sql, args) {
      return exec(sql, args);
    },
    async batch(stmts) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const out = stmts.map((s) => exec(s.sql, s.args || []));
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    close() {
      db.close();
    },
  };
}

/** Remove espaços, quebras de linha e aspas que costumam vir junto ao colar no painel da Vercel. */
const limpar = (v) => String(v || '').trim().replace(/^["']+|["']+$/g, '').trim();

function criarRemoto(urlBruta, tokenBruto) {
  // "@libsql/client/web" fala com o Turso só por HTTP (fetch), sem módulo nativo:
  // é o que funciona de forma confiável nas funções serverless da Vercel.
  const { createClient } = require('@libsql/client/web');
  let url = limpar(urlBruta).replace(/\/+$/, '');
  if (!/^[a-z]+:\/\//i.test(url)) url = 'https://' + url; // colaram só o host
  url = url.replace(/^(libsql|wss?|http):\/\//i, 'https://');
  const authToken = limpar(tokenBruto) || undefined;
  const client = createClient({ url, authToken });
  const num = (v) => (typeof v === 'bigint' ? Number(v) : v);
  const converter = (rs) => ({
    rows: rs.rows.map((r) => Object.fromEntries(rs.columns.map((c, i) => [c, num(r[i])]))),
    changes: rs.rowsAffected,
    lastInsertRowid: rs.lastInsertRowid == null ? 0 : Number(rs.lastInsertRowid),
  });
  return {
    modo: 'Turso (nuvem)',
    async execute(sql, args = []) {
      return converter(await client.execute({ sql, args }));
    },
    async batch(stmts) {
      const rs = await client.batch(
        stmts.map((s) => ({ sql: s.sql, args: s.args || [] })),
        'write'
      );
      return rs.map(converter);
    },
    close() {
      client.close();
    },
  };
}

module.exports = { criarLocal, criarRemoto };
