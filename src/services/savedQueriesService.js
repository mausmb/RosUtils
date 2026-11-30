'use strict';

const { dbManager, queryRunner, seqService } = require('@ros/core');
const { getRoleAliases, normalizeAlias } = require('./multiDbService');

const TABLE_NAME = 'ROSUTIL_SQL';
const SEQ_NAME = 'SEQ_ROSUTIL_SQL_ID';

let initializedOnAlias = new Set();

function resolveTargetDbAlias(explicitAlias = null) {
  if (explicitAlias) return normalizeAlias(explicitAlias);
  return getRoleAliases().savedQueriesDbAlias || 'GASTRO';
}

async function ensureSavedQueriesTable(explicitAlias = null) {
  if (!dbManager.isDbReady()) return false;
  const dbAlias = resolveTargetDbAlias(explicitAlias);
  const dialect = queryRunner.getActiveDialect();
  const cacheKey = `${dialect.name || (dialect.isOracle ? 'ORA' : 'MS')}::${dbAlias}`;
  if (initializedOnAlias.has(cacheKey)) return true;

  if (dialect.isOracle) {
    const check = await queryRunner.query(
      `SELECT TABLE_NAME FROM USER_TABLES WHERE TABLE_NAME = :tbl`,
      { tbl: TABLE_NAME },
      { db: dbAlias, skipAudit: true }
    );
    if (check.length === 0) {
      try {
        await queryRunner.execute(
          `CREATE TABLE ${TABLE_NAME} (
             ID        NUMBER(10)    NOT NULL,
             OSEBA_ID  NUMBER(10)    DEFAULT 0 NOT NULL,
             JAVNO     NUMBER(1)     DEFAULT 1 NOT NULL,
             TIP       VARCHAR2(20)  DEFAULT 'SQL_SELECT' NOT NULL,
             NAZIV     VARCHAR2(120) NOT NULL,
             OPIS      VARCHAR2(500) NULL,
             SQL_TEXT  CLOB          NOT NULL,
             DB_ALIAS  VARCHAR2(30)  NULL,
             DATUM     DATE          DEFAULT SYSDATE NOT NULL,
             CONSTRAINT PK_${TABLE_NAME} PRIMARY KEY (ID)
           )`,
          {},
          { db: dbAlias, skipAudit: true }
        );
      } catch (_) {}
      try {
        await queryRunner.execute(
          `CREATE SEQUENCE ${SEQ_NAME} START WITH 1 INCREMENT BY 1 NOCACHE ORDER`,
          {},
          { db: dbAlias, skipAudit: true }
        );
      } catch (_) {}
    }
  } else {
    await queryRunner.execute(
      `IF OBJECT_ID('${TABLE_NAME}', 'U') IS NULL
       CREATE TABLE ${TABLE_NAME} (
         ID        INT           NOT NULL PRIMARY KEY,
         OSEBA_ID  INT           NOT NULL DEFAULT 0,
         JAVNO     INT           NOT NULL DEFAULT 1,
         TIP       VARCHAR(20)   NOT NULL DEFAULT 'SQL_SELECT',
         NAZIV     VARCHAR(120)  NOT NULL,
         OPIS      VARCHAR(500)  NULL,
         SQL_TEXT  VARCHAR(MAX)  NOT NULL,
         DB_ALIAS  VARCHAR(30)   NULL,
         DATUM     DATETIME      NOT NULL DEFAULT GETDATE()
       )`,
      {},
      { db: dbAlias, skipAudit: true }
    );
  }

  initializedOnAlias.add(cacheKey);
  return true;
}

async function listSavedQueries({ osebaId = 0, tip = '', search = '' } = {}) {
  const targetDb = resolveTargetDbAlias();
  if (!dbManager.isDbReady()) {
    return { targetDb, items: [], dbConnected: false };
  }
  await ensureSavedQueriesTable(targetDb);

  const binds = { osebaId: Number(osebaId || 0) };
  const conds = ['(JAVNO = 1 OR OSEBA_ID = :osebaId)'];

  if (tip && ['KRONOLOGIJA', 'SQL_SELECT'].includes(String(tip).toUpperCase())) {
    conds.push('TIP = :tip');
    binds.tip = String(tip).toUpperCase();
  }
  if (search && String(search).trim()) {
    conds.push('(UPPER(NAZIV) LIKE UPPER(:q) OR UPPER(OPIS) LIKE UPPER(:q))');
    binds.q = `%${String(search).trim()}%`;
  }

  const rows = await queryRunner.query(
    `SELECT ID, OSEBA_ID, JAVNO, TIP, NAZIV, OPIS, SQL_TEXT, DB_ALIAS, DATUM
     FROM ${TABLE_NAME}
     WHERE ${conds.join(' AND ')}
     ORDER BY DATUM DESC, ID DESC`,
    binds,
    { db: targetDb, skipAudit: true }
  );

  return {
    targetDb,
    dbConnected: true,
    items: rows.map((r) => ({
      id: r.ID,
      osebaId: r.OSEBA_ID,
      javno: Number(r.JAVNO ?? 1) === 1,
      tip: r.TIP || 'SQL_SELECT',
      naziv: r.NAZIV || '',
      opis: r.OPIS || '',
      sqlText: String(r.SQL_TEXT || ''),
      dbAlias: r.DB_ALIAS || 'GASTRO',
      datum: r.DATUM
    }))
  };
}

async function saveQuery({
  id = null,
  osebaId = 0,
  javno = true,
  tip = 'SQL_SELECT',
  naziv,
  opis = '',
  sqlText,
  dbAlias = 'GASTRO'
}) {
  if (!dbManager.isDbReady()) {
    throw new Error('Podatkovna baza ni povezana — shranjevanje v ROSUTIL_SQL trenutno ni mogoče.');
  }
  const cleanNaziv = String(naziv || '').trim();
  const cleanSql = String(sqlText || '').trim();
  if (!cleanNaziv) throw new Error('Vnesite naziv shranjene poizvedbe.');
  if (!cleanSql) throw new Error('SQL vsebina poizvedbe ne sme biti prazna.');

  const targetDb = resolveTargetDbAlias();
  await ensureSavedQueriesTable(targetDb);
  const dialect = queryRunner.getActiveDialect();
  const resolvedTip = String(tip || 'SQL_SELECT').toUpperCase() === 'KRONOLOGIJA' ? 'KRONOLOGIJA' : 'SQL_SELECT';

  if (id && Number(id) > 0) {
    await queryRunner.execute(
      `UPDATE ${TABLE_NAME}
       SET NAZIV = :naziv,
           OPIS = :opis,
           SQL_TEXT = :sqlText,
           DB_ALIAS = :dbAlias,
           JAVNO = :javno,
           TIP = :tip,
           DATUM = ${dialect.nowExpr()}
       WHERE ID = :id`,
      {
        id: Number(id),
        naziv: cleanNaziv.slice(0, 120),
        opis: String(opis || '').slice(0, 500),
        sqlText: cleanSql,
        dbAlias: normalizeAlias(dbAlias, 'GASTRO'),
        javno: javno ? 1 : 0,
        tip: resolvedTip
      },
      { db: targetDb, skipAudit: true }
    );
    return { id: Number(id), updated: true, targetDb };
  }

  const nextId = await seqService.getNextVal(SEQ_NAME, {
    db: targetDb,
    customAllowed: SEQ_NAME,
    skipAudit: true
  });

  await queryRunner.execute(
    `INSERT INTO ${TABLE_NAME}
       (ID, OSEBA_ID, JAVNO, TIP, NAZIV, OPIS, SQL_TEXT, DB_ALIAS, DATUM)
     VALUES
       (:id, :osebaId, :javno, :tip, :naziv, :opis, :sqlText, :dbAlias, ${dialect.nowExpr()})`,
    {
      id: nextId,
      osebaId: Number(osebaId || 0),
      javno: javno ? 1 : 0,
      tip: resolvedTip,
      naziv: cleanNaziv.slice(0, 120),
      opis: String(opis || '').slice(0, 500),
      sqlText: cleanSql,
      dbAlias: normalizeAlias(dbAlias, 'GASTRO')
    },
    { db: targetDb, skipAudit: true }
  );

  return { id: nextId, updated: false, targetDb };
}

async function deleteSavedQuery({ id, osebaId = 0, isAdmin = false }) {
  if (!dbManager.isDbReady()) {
    throw new Error('Podatkovna baza ni povezana.');
  }
  const targetDb = resolveTargetDbAlias();
  await ensureSavedQueriesTable(targetDb);
  const numId = Number(id);
  if (!numId) throw new Error('Neveljaven ID poizvedbe.');

  if (isAdmin) {
    await queryRunner.execute(`DELETE FROM ${TABLE_NAME} WHERE ID = :id`, { id: numId }, { db: targetDb, skipAudit: true });
  } else {
    await queryRunner.execute(
      `DELETE FROM ${TABLE_NAME} WHERE ID = :id AND OSEBA_ID = :osebaId`,
      { id: numId, osebaId: Number(osebaId || 0) },
      { db: targetDb, skipAudit: true }
    );
  }
  return { ok: true, targetDb };
}

function resetSavedQueriesCache() {
  initializedOnAlias.clear();
}

module.exports = {
  TABLE_NAME,
  SEQ_NAME,
  resolveTargetDbAlias,
  ensureSavedQueriesTable,
  listSavedQueries,
  saveQuery,
  deleteSavedQuery,
  resetSavedQueriesCache
};
