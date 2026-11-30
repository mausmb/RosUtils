'use strict';

const { dbManager, queryRunner } = require('@ros/core');
const { normalizeAlias } = require('./multiDbService');

const ALLOWED_KRONO_TABLES = new Set(['KRONOLOGIJA', 'NAROC_KRONOLOGIJA']);

/**
 * Razčleni slovenski ali ISO datum/uro:
 * - "25.11.2026" -> začetek dneva (00:00:00) ali konec dneva (23:59:59) glede na isEnd
 * - "25.11.2026 10:20" -> 10:20:00 (ali 10:20:59 za isEnd)
 * - "2026-11-25" ali "2026-11-25T10:20"
 */
function parseFlexibleDateTime(input, { isEnd = false } = {}) {
  if (input instanceof Date && !Number.isNaN(input.getTime())) {
    return input;
  }
  const raw = String(input || '').trim();
  if (!raw) return null;

  // 1. Slovenski format: DD.MM.YYYY [HH:MM[:SS]]
  const slMatch = raw.match(
    /^(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})(?:\s+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/
  );
  if (slMatch) {
    const day = Number(slMatch[1]);
    const month = Number(slMatch[2]) - 1;
    const year = Number(slMatch[3]);
    const hasTime = slMatch[4] !== undefined;
    const hour = hasTime ? Number(slMatch[4]) : (isEnd ? 23 : 0);
    const min = hasTime ? Number(slMatch[5]) : (isEnd ? 59 : 0);
    const sec = slMatch[6] !== undefined ? Number(slMatch[6]) : (isEnd ? 59 : 0);
    const d = new Date(year, month, day, hour, min, sec, isEnd ? 999 : 0);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  // 2. ISO format: YYYY-MM-DD[T ali presledek HH:MM[:SS]]
  const isoMatch = raw.match(
    /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/
  );
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]) - 1;
    const day = Number(isoMatch[3]);
    const hasTime = isoMatch[4] !== undefined;
    const hour = hasTime ? Number(isoMatch[4]) : (isEnd ? 23 : 0);
    const min = hasTime ? Number(isoMatch[5]) : (isEnd ? 59 : 0);
    const sec = isoMatch[6] !== undefined ? Number(isoMatch[6]) : (isEnd ? 59 : 0);
    const d = new Date(year, month, day, hour, min, sec, isEnd ? 999 : 0);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function formatDateTimeForDisplay(dateObj) {
  if (!(dateObj instanceof Date) || Number.isNaN(dateObj.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(dateObj.getDate())}.${pad(dateObj.getMonth() + 1)}.${dateObj.getFullYear()} ${pad(dateObj.getHours())}:${pad(dateObj.getMinutes())}:${pad(dateObj.getSeconds())}`;
}

function formatForSqlLiteral(dateObj, isOracle = true) {
  const pad = (n) => String(n).padStart(2, '0');
  const iso = `${dateObj.getFullYear()}-${pad(dateObj.getMonth() + 1)}-${pad(dateObj.getDate())} ${pad(dateObj.getHours())}:${pad(dateObj.getMinutes())}:${pad(dateObj.getSeconds())}`;
  return isOracle ? `TO_DATE('${iso}', 'YYYY-MM-DD HH24:MI:SS')` : `'${iso}'`;
}

function normalizeLikePattern(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.includes('%') || s.includes('_')) return s;
  return `%${s}%`;
}

function resolveKronologijaTable(tableInput) {
  const clean = String(tableInput || 'KRONOLOGIJA').trim().toUpperCase();
  if (ALLOWED_KRONO_TABLES.has(clean)) return clean;
  if (clean.includes('NAROC')) return 'NAROC_KRONOLOGIJA';
  return 'KRONOLOGIJA';
}

/**
 * Zgradi berljiv SQL stavek (za prikaz uporabniku in shranjevanje v ROSUTIL_SQL).
 */
function buildReadableKronologijaSql({
  tableName,
  dOd,
  dDo,
  projektId,
  obratId,
  osebaId,
  like1Pattern,
  like2Pattern,
  like2Op,
  limit,
  isOracle
}) {
  const esc = (s) => String(s || '').replace(/'/g, "''");
  const conds = [
    `K.DATUM_URA >= ${formatForSqlLiteral(dOd, isOracle)}`,
    `K.DATUM_URA <= ${formatForSqlLiteral(dDo, isOracle)}`
  ];
  if (projektId !== null) conds.push(`K.PROJEKT_ID = ${Number(projektId)}`);
  if (obratId !== null) conds.push(`K.OBRAT_ID = ${Number(obratId)}`);
  if (osebaId !== null) conds.push(`K.OSEBA_ID = ${Number(osebaId)}`);
  if (like1Pattern && like2Pattern) {
    if (like2Op === 'OR') {
      conds.push(`(UPPER(K.OPIS_OPERACIJE) LIKE UPPER('${esc(like1Pattern)}') OR UPPER(K.OPIS_OPERACIJE) LIKE UPPER('${esc(like2Pattern)}'))`);
    } else if (like2Op === 'NOT') {
      conds.push(`UPPER(K.OPIS_OPERACIJE) LIKE UPPER('${esc(like1Pattern)}')`);
      conds.push(`UPPER(K.OPIS_OPERACIJE) NOT LIKE UPPER('${esc(like2Pattern)}')`);
    } else {
      conds.push(`UPPER(K.OPIS_OPERACIJE) LIKE UPPER('${esc(like1Pattern)}')`);
      conds.push(`UPPER(K.OPIS_OPERACIJE) LIKE UPPER('${esc(like2Pattern)}')`);
    }
  } else if (like1Pattern) {
    conds.push(`UPPER(K.OPIS_OPERACIJE) LIKE UPPER('${esc(like1Pattern)}')`);
  } else if (like2Pattern) {
    conds.push(
      like2Op === 'NOT'
        ? `UPPER(K.OPIS_OPERACIJE) NOT LIKE UPPER('${esc(like2Pattern)}')`
        : `UPPER(K.OPIS_OPERACIJE) LIKE UPPER('${esc(like2Pattern)}')`
    );
  }

  const coreSelect = isOracle
    ? `SELECT\n  K.KRONOLOG_AI,\n  K.DATUM_URA,\n  K.PROJEKT_ID,\n  K.OBRAT_ID,\n  K.OSEBA_ID,\n  O.NAZIV AS OSEBA_NAZIV,\n  K.OPIS_OPERACIJE\nFROM ${tableName} K\nLEFT JOIN OSEBJE O ON O.OSEBA_ID = K.OSEBA_ID\nWHERE ${conds.join('\n  AND ')}\nORDER BY K.KRONOLOG_AI DESC`
    : `SELECT TOP (${limit})\n  K.KRONOLOG_AI,\n  K.DATUM_URA,\n  K.PROJEKT_ID,\n  K.OBRAT_ID,\n  K.OSEBA_ID,\n  O.NAZIV AS OSEBA_NAZIV,\n  K.OPIS_OPERACIJE\nFROM ${tableName} K\nLEFT JOIN OSEBJE O ON O.OSEBA_ID = K.OSEBA_ID\nWHERE ${conds.join('\n  AND ')}\nORDER BY K.KRONOLOG_AI DESC`;

  return isOracle ? `SELECT * FROM (\n${coreSelect}\n) WHERE ROWNUM <= ${limit}` : coreSelect;
}

/**
 * Izvede napredno poizvedbo po KRONOLOGIJA ali NAROC_KRONOLOGIJA z vsemi filtri in 2x LIKE.
 */
async function queryKronologija({
  dbAlias = 'GASTRO',
  tableName = 'KRONOLOGIJA',
  datumOd = '',
  datumDo = '',
  projektId = '',
  obratId = '',
  osebaId = '',
  like1 = '',
  like2 = '',
  like2Op = 'AND',
  limit = 500
} = {}) {
  const alias = normalizeAlias(dbAlias, 'GASTRO');
  const resolvedTable = resolveKronologijaTable(tableName);
  const now = new Date();
  const defaultStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7, 0, 0, 0, 0);
  const defaultEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

  const dOd = parseFlexibleDateTime(datumOd, { isEnd: false }) || defaultStart;
  const dDo = parseFlexibleDateTime(datumDo, { isEnd: true }) || defaultEnd;

  const cleanProjekt = String(projektId ?? '').trim() !== '' ? Number(projektId) : null;
  const cleanObrat = String(obratId ?? '').trim() !== '' ? Number(obratId) : null;
  const cleanOseba = String(osebaId ?? '').trim() !== '' ? Number(osebaId) : null;

  const like1Pattern = normalizeLikePattern(like1);
  const like2Pattern = normalizeLikePattern(like2);
  const op2 = ['AND', 'OR', 'NOT'].includes(String(like2Op || 'AND').toUpperCase())
    ? String(like2Op || 'AND').toUpperCase()
    : 'AND';
  const safeLimit = Math.min(5000, Math.max(1, Number(limit || 500)));

  const dialect = dbManager.getActiveDialect(alias);
  const readableSql = buildReadableKronologijaSql({
    tableName: resolvedTable,
    dOd,
    dDo,
    projektId: Number.isFinite(cleanProjekt) ? cleanProjekt : null,
    obratId: Number.isFinite(cleanObrat) ? cleanObrat : null,
    osebaId: Number.isFinite(cleanOseba) ? cleanOseba : null,
    like1Pattern,
    like2Pattern,
    like2Op: op2,
    limit: safeLimit,
    isOracle: Boolean(dialect.isOracle)
  });

  if (!dbManager.isDbReady()) {
    return {
      ok: false,
      error: 'Podatkovna baza trenutno ni povezana. Preverite povezave v /setup.',
      dbAlias: alias,
      tableName: resolvedTable,
      generatedSql: readableSql,
      filters: {
        dbAlias: alias,
        tableName: resolvedTable,
        datumOd: formatDateTimeForDisplay(dOd),
        datumDo: formatDateTimeForDisplay(dDo),
        projektId: Number.isFinite(cleanProjekt) ? String(cleanProjekt) : '',
        obratId: Number.isFinite(cleanObrat) ? String(cleanObrat) : '',
        osebaId: Number.isFinite(cleanOseba) ? String(cleanOseba) : '',
        like1: String(like1 || '').trim(),
        like2: String(like2 || '').trim(),
        like2Op: op2,
        limit: safeLimit
      },
      rows: [],
      rowCount: 0,
      durationMs: 0
    };
  }

  const binds = {
    datumOd: dOd,
    datumDo: dDo
  };
  const whereParts = [
    'K.DATUM_URA >= :datumOd',
    'K.DATUM_URA <= :datumDo'
  ];

  if (Number.isFinite(cleanProjekt)) {
    whereParts.push('K.PROJEKT_ID = :projektId');
    binds.projektId = cleanProjekt;
  }
  if (Number.isFinite(cleanObrat)) {
    whereParts.push('K.OBRAT_ID = :obratId');
    binds.obratId = cleanObrat;
  }
  if (Number.isFinite(cleanOseba)) {
    whereParts.push('K.OSEBA_ID = :osebaId');
    binds.osebaId = cleanOseba;
  }

  if (like1Pattern && like2Pattern) {
    binds.like1 = like1Pattern;
    binds.like2 = like2Pattern;
    if (op2 === 'OR') {
      whereParts.push('(UPPER(K.OPIS_OPERACIJE) LIKE UPPER(:like1) OR UPPER(K.OPIS_OPERACIJE) LIKE UPPER(:like2))');
    } else if (op2 === 'NOT') {
      whereParts.push('UPPER(K.OPIS_OPERACIJE) LIKE UPPER(:like1)');
      whereParts.push('UPPER(K.OPIS_OPERACIJE) NOT LIKE UPPER(:like2)');
    } else {
      whereParts.push('UPPER(K.OPIS_OPERACIJE) LIKE UPPER(:like1)');
      whereParts.push('UPPER(K.OPIS_OPERACIJE) LIKE UPPER(:like2)');
    }
  } else if (like1Pattern) {
    binds.like1 = like1Pattern;
    whereParts.push('UPPER(K.OPIS_OPERACIJE) LIKE UPPER(:like1)');
  } else if (like2Pattern) {
    binds.like2 = like2Pattern;
    whereParts.push(
      op2 === 'NOT'
        ? 'UPPER(K.OPIS_OPERACIJE) NOT LIKE UPPER(:like2)'
        : 'UPPER(K.OPIS_OPERACIJE) LIKE UPPER(:like2)'
    );
  }

  const buildSelectWithJoin = (withOsebjeJoin) => {
    const inner = withOsebjeJoin
      ? `SELECT
           K.KRONOLOG_AI,
           K.DATUM_URA,
           K.PROJEKT_ID,
           K.OBRAT_ID,
           K.OSEBA_ID,
           O.NAZIV AS OSEBA_NAZIV,
           O.UPORABNISKO_IME,
           K.OPIS_OPERACIJE
         FROM ${resolvedTable} K
         LEFT JOIN OSEBJE O ON O.OSEBA_ID = K.OSEBA_ID
         WHERE ${whereParts.join(' AND ')}
         ORDER BY K.KRONOLOG_AI DESC`
      : `SELECT
           K.KRONOLOG_AI,
           K.DATUM_URA,
           K.PROJEKT_ID,
           K.OBRAT_ID,
           K.OSEBA_ID,
           NULL AS OSEBA_NAZIV,
           NULL AS UPORABNISKO_IME,
           K.OPIS_OPERACIJE
         FROM ${resolvedTable} K
         WHERE ${whereParts.join(' AND ')}
         ORDER BY K.KRONOLOG_AI DESC`;

    if (dialect.isOracle) {
      return `SELECT * FROM (${inner}) WHERE ROWNUM <= ${safeLimit}`;
    }
    return inner.replace(/^SELECT/, `SELECT TOP (${safeLimit})`);
  };

  const t0 = Date.now();
  let rows = [];
  try {
    rows = await queryRunner.query(buildSelectWithJoin(true), binds, { db: alias, skipAudit: true });
  } catch (err) {
    // Če v izbranem Oracle/MSSQL userju tabela OSEBJE ni vidna, ponovi brez LEFT JOIN OSEBJE
    if (String(err.message || '').toUpperCase().includes('OSEBJE')) {
      rows = await queryRunner.query(buildSelectWithJoin(false), binds, { db: alias, skipAudit: true });
    } else {
      throw err;
    }
  }
  const durationMs = Date.now() - t0;

  const formattedRows = rows.map((r) => ({
    ...r,
    DATUM_URA_FMT: r.DATUM_URA instanceof Date ? formatDateTimeForDisplay(r.DATUM_URA) : String(r.DATUM_URA ?? '')
  }));

  return {
    ok: true,
    dbAlias: alias,
    tableName: resolvedTable,
    generatedSql: readableSql,
    filters: {
      dbAlias: alias,
      tableName: resolvedTable,
      datumOd: formatDateTimeForDisplay(dOd),
      datumDo: formatDateTimeForDisplay(dDo),
      projektId: Number.isFinite(cleanProjekt) ? String(cleanProjekt) : '',
      obratId: Number.isFinite(cleanObrat) ? String(cleanObrat) : '',
      osebaId: Number.isFinite(cleanOseba) ? String(cleanOseba) : '',
      like1: String(like1 || '').trim(),
      like2: String(like2 || '').trim(),
      like2Op: op2,
      limit: safeLimit
    },
    rows: formattedRows,
    rowCount: formattedRows.length,
    truncated: formattedRows.length >= safeLimit,
    durationMs
  };
}

module.exports = {
  parseFlexibleDateTime,
  formatDateTimeForDisplay,
  normalizeLikePattern,
  resolveKronologijaTable,
  queryKronologija
};
