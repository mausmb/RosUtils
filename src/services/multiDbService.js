'use strict';

const { localConfig, dbManager, queryRunner } = require('@ros/core');

function normalizeAlias(alias, fallback = 'GASTRO') {
  const clean = String(alias || fallback).trim().toUpperCase().replace(/[^A-Z0-9_]/g, '');
  return clean || fallback;
}

function listConfiguredAliases() {
  const cfg = localConfig.loadConfig();
  const conns = cfg.connections || {};
  const poolStats = dbManager.getPoolStatus();
  const statusMap = new Map(poolStats.map((p) => [String(p.alias).toUpperCase(), p]));

  const keys = Object.keys(conns);
  const ordered = Array.from(new Set(['GASTRO', 'DBRECEPC', 'DBFAKT', 'DBGKSK', ...keys.map((k) => k.toUpperCase())]))
    .filter((k) => conns[k] || conns[k.toLowerCase()]);

  return ordered.map((alias) => {
    const raw = conns[alias] || conns[alias.toLowerCase()] || {};
    const st = statusMap.get(alias);
    const sameAs = raw.sameAs ? String(raw.sameAs).toUpperCase() : '';
    const refRaw = sameAs ? (conns[sameAs] || {}) : raw;
    const eff = dbManager.resolveEffectiveConnection
      ? dbManager.resolveEffectiveConnection(sameAs ? refRaw : raw, cfg)
      : raw;
    return {
      alias,
      dbType: st?.dbType || eff?.dbType || cfg.dbType || 'ORACLE',
      sameAs,
      user: st?.user || eff?.user || raw.user || refRaw.user || '',
      mssqlUser: raw.mssqlUser || cfg.mssql?.user || '',
      connectString: raw.connectString || refRaw.connectString || '',
      host: raw.host || cfg.mssql?.host || refRaw.host || 'localhost',
      port: raw.port || cfg.mssql?.port || refRaw.port || 1433,
      database: raw.database || refRaw.database || '',
      target: st?.target || (eff?.dbType === 'MSSQL' ? `${eff.host}:${eff.port}/${eff.database}` : (raw.connectString || refRaw.connectString || '')),
      ready: Boolean(st?.ready),
      error: st?.error || '',
      configured: Boolean((eff?.user || sameAs))
    };
  });
}

function getRoleAliases() {
  const cfg = localConfig.loadConfig();
  return {
    primaryDataDbAlias: normalizeAlias(cfg.primaryDataDbAlias, 'GASTRO'),
    savedQueriesDbAlias: normalizeAlias(cfg.savedQueriesDbAlias, 'GASTRO'),
    authDbAlias: normalizeAlias(cfg.authDbAlias, 'GASTRO')
  };
}

async function inspectDatabaseMetadata(dbAlias) {
  const alias = normalizeAlias(dbAlias);
  if (!dbManager.isDbReady()) {
    return { ok: false, error: 'Baza ni povezana.' };
  }
  const dialect = dbManager.getActiveDialect(alias);
  try {
    if (dialect.isOracle) {
      const verRows = await queryRunner.query(
        `SELECT
           SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA') AS CURRENT_SCHEMA,
           SYS_CONTEXT('USERENV', 'SESSION_USER') AS SESSION_USER,
           SYS_CONTEXT('USERENV', 'DB_NAME') AS DB_NAME,
           (SELECT VALUE FROM NLS_DATABASE_PARAMETERS WHERE PARAMETER = 'NLS_CHARACTERSET') AS DB_CHARSET
         FROM DUAL`,
        {},
        { db: alias, skipAudit: true }
      );
      return { ok: true, dbType: 'ORACLE', alias, info: verRows[0] || {} };
    }
    const verRows = await queryRunner.query(
      `SELECT
         DB_NAME() AS DB_NAME,
         SYSTEM_USER AS SESSION_USER,
         SCHEMA_NAME() AS CURRENT_SCHEMA,
         CAST(DATABASEPROPERTYEX(DB_NAME(), 'Collation') AS VARCHAR(128)) AS DB_CHARSET`,
      {},
      { db: alias, skipAudit: true }
    );
    return { ok: true, dbType: 'MSSQL', alias, info: verRows[0] || {} };
  } catch (err) {
    return { ok: false, alias, error: err.message };
  }
}

module.exports = {
  normalizeAlias,
  listConfiguredAliases,
  getRoleAliases,
  inspectDatabaseMetadata
};
