'use strict';

const fs = require('fs');
const path = require('path');
const { localConfig, dbManager, queryRunner, kronologijaService } = require('@ros/core');
const { APP_ROOT, CONFIG_DIR } = require('../config/bootConfig');
const { normalizeAlias } = require('./multiDbService');
const { parseFlexibleDateTime } = require('./kronologijaExplorerService');

const TEMPLATES_FILE = path.join(CONFIG_DIR, 'sqlTemplates.json');
const CUSTOM_TEMPLATES_FILE = path.join(CONFIG_DIR, 'sqlTemplates.custom.json');
const KNOWLEDGE_FILE = path.join(APP_ROOT, 'data', 'sqlKnowledge.json');

const FORBIDDEN_KEYWORDS = [
  'INSERT',
  'UPDATE',
  'DELETE',
  'MERGE',
  'UPSERT',
  'DROP',
  'ALTER',
  'TRUNCATE',
  'CREATE',
  'RENAME',
  'GRANT',
  'REVOKE',
  'EXEC',
  'EXECUTE',
  'CALL',
  'BEGIN',
  'DECLARE',
  'COMMIT',
  'ROLLBACK',
  'SAVEPOINT',
  'LOCK',
  'SHUTDOWN',
  'XP_CMDSHELL'
];

const SUPPORTED_PARAM_TYPES = [
  'AUTO',
  'INT',
  'FLOAT',
  'STRING',
  'DATE',
  'DATETIME',
  'INT_LIST',
  'STRING_LIST',
  'NULL'
];

/**
 * Odstrani komentarje (-- in /* ... * /) ter zamenja vsebino enojnih narekovajev '...' z 'STR',
 * da npr. `WHERE OPIS LIKE '%DELETE%'` ali `'12:30:00'` ostane nedotaknjeno, dejanski ukazi in `:parametri` pa se zanesljivo prepoznajo.
 */
function stripCommentsAndMaskStrings(rawSql) {
  let out = '';
  const s = String(rawSql || '');
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    const next = s[i + 1];

    if (ch === '-' && next === '-') {
      i += 2;
      while (i < s.length && s[i] !== '\n') i++;
      out += ' ';
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i++;
      i += 2;
      out += ' ';
      continue;
    }

    if (ch === "'") {
      out += "'STR'";
      i++;
      while (i < s.length) {
        if (s[i] === "'" && s[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (s[i] === "'") {
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    if (ch === '"') {
      out += '"ID"';
      i++;
      while (i < s.length && s[i] !== '"') i++;
      i++;
      continue;
    }

    out += ch;
    i++;
  }
  return out;
}

/**
 * Pametno ugane tip SQL parametra glede na ime parametra in SQL kontekst pred njim (npr. LIKE, IN, =, >=).
 */
function inferParameterType(paramName, beforeSqlSnippet = '') {
  const lowName = String(paramName || '').toLowerCase();
  const prevTokens = String(beforeSqlSnippet || '').trim().toUpperCase();

  // 1. Kontekst IN (:param)
  if (/\bIN\s*\(\s*$/.test(prevTokens)) {
    if (/(id|ai|st|stev|obr|proj|oseb|sif)/i.test(lowName)) return 'INT_LIST';
    return 'STRING_LIST';
  }

  // 2. Kontekst LIKE :param -> vedno STRING
  if (/\bLIKE(?:\s+(?:UPPER|LOWER)\s*\()?\s*$/.test(prevTokens)) {
    return 'STRING';
  }

  // 3. Prepoznava po imenu stolpca levo od operatorja (npr. `RACUN_ID = :p1` ali `DATUM_URA >= :od`)
  const colMatch = prevTokens.match(/([A-Z0-9_.]+)\s*(?:=|<>|!=|>=|<=|>|<|\bBETWEEN\b|\bAND\b)\s*$/);
  const colHint = colMatch ? colMatch[1].split('.').pop().toLowerCase() : '';
  const combinedHint = `${lowName} ${colHint}`;

  if (/(datum_ura|cas|timestamp|datetime|ura)/i.test(combinedHint)) {
    return 'DATETIME';
  }
  if (/(datum|date|rok_dobave|velja_od|velja_do|rojstvo)/i.test(combinedHint) || /^(od|do|d_od|d_do)$/i.test(lowName)) {
    return 'DATE';
  }
  if (/(^id$|_id$|id$|_ai$|ai$|^leto$|^obrat|^projekt|^oseba|^pozicija|^status_id|^tip_id|^st_|stevilka_id)/i.test(lowName) ||
      /(^id$|_id$|_ai$|^leto$|^obrat_id$|^projekt_id$|^oseba_id$|^pozicija$)/i.test(colHint)) {
    return 'INT';
  }
  if (/(znesek|cena|kolicina|popust|davek|vrednost_num|teza|procent|stopnja)/i.test(combinedHint)) {
    return 'FLOAT';
  }
  if (/(naziv|opis|ime|opomba|sifra|konto|email|barkoda|bar_code|kljuc|vzorec|tekst)/i.test(combinedHint)) {
    return 'STRING';
  }

  return 'AUTO';
}

/**
 * Izlušči vse vezane parametre (`:param` ali `@param`, razen `::` in sistemskih `@@SPID`) iz SQL stavka,
 * ohrani vrstni red in predlaga tip za vsak parameter.
 */
function extractSqlParameters(rawSql) {
  const masked = stripCommentsAndMaskStrings(rawSql);
  const found = new Map();
  let i = 0;

  while (i < masked.length) {
    const ch = masked[i];
    const next = masked[i + 1];

    // Preskoči :: (cast) in @@ (MS SQL globalne spremenljivke npr. @@VERSION)
    if ((ch === ':' && next === ':') || (ch === '@' && next === '@')) {
      i += 2;
      continue;
    }

    if ((ch === ':' || ch === '@') && /[A-Za-z_]/.test(next || '')) {
      let j = i + 1;
      while (j < masked.length && /[A-Za-z0-9_]/.test(masked[j])) j++;
      const name = masked.slice(i + 1, j);
      const keyUpper = name.toUpperCase();
      if (!found.has(keyUpper)) {
        const beforeSnippet = masked.slice(Math.max(0, i - 60), i);
        const inferredType = inferParameterType(name, beforeSnippet);
        found.set(keyUpper, {
          name,
          syntax: ch + name,
          inferredType
        });
      }
      i = j;
      continue;
    }
    i++;
  }

  return Array.from(found.values());
}

/**
 * Pretvori surovo uporabniško vrednost v ustrezni JS/DB tip za vezavo (`oracledb` / `mssql`).
 */
function coerceSingleBindValue(rawVal, explicitType = 'AUTO', paramName = '') {
  const type = SUPPORTED_PARAM_TYPES.includes(String(explicitType || 'AUTO').toUpperCase())
    ? String(explicitType || 'AUTO').toUpperCase()
    : 'AUTO';

  if (type === 'NULL' || rawVal === null) {
    return null;
  }

  const str = String(rawVal ?? '');
  const trimmed = str.trim();

  if (type === 'STRING') {
    return str;
  }

  if (type === 'INT') {
    if (trimmed === '') return null;
    const n = Number.parseInt(trimmed, 10);
    if (Number.isNaN(n)) {
      throw new Error(`Parameter :${paramName} zahteva celo število (INT), vneseno je "${rawVal}".`);
    }
    return n;
  }

  if (type === 'FLOAT') {
    if (trimmed === '') return null;
    const n = Number.parseFloat(trimmed.replace(',', '.'));
    if (Number.isNaN(n)) {
      throw new Error(`Parameter :${paramName} zahteva decimalno število (FLOAT), vneseno je "${rawVal}".`);
    }
    return n;
  }

  if (type === 'DATE' || type === 'DATETIME') {
    if (trimmed === '') return null;
    const isEndHint = /(_do|do$|end|to$)/i.test(paramName) && type === 'DATETIME';
    const d = parseFlexibleDateTime(trimmed, { isEnd: isEndHint });
    if (!d) {
      throw new Error(`Parameter :${paramName} zahteva veljaven datum (npr. 25.11.2026 ali 25.11.2026 10:20), vneseno je "${rawVal}".`);
    }
    return d;
  }

  // AUTO zaznava iz dejansko vpisane vrednosti
  if (trimmed === '') return '';
  if (trimmed.toUpperCase() === 'NULL') return null;

  // Ali izgleda kot celo število brez vodilne ničle (npr. 4679859, -5, 0 — a NE črtna koda '00123'!)
  if (/^-?(0|[1-9]\d*)$/.test(trimmed) && trimmed.length <= 15) {
    return Number.parseInt(trimmed, 10);
  }
  // Decimalno število z piko
  if (/^-?\d+\.\d+$/.test(trimmed)) {
    return Number.parseFloat(trimmed);
  }
  // Slovenski ali ISO datum
  if (/^\d{1,2}\.\s*\d{1,2}\.\s*\d{4}(\s+\d{1,2}:\d{1,2}(:\d{1,2})?)?$/.test(trimmed) ||
      /^\d{4}-\d{2}-\d{2}([T\s]\d{1,2}:\d{1,2}(:\d{1,2})?)?$/.test(trimmed)) {
    const d = parseFlexibleDateTime(trimmed, { isEnd: false });
    if (d) return d;
  }

  return str;
}

/**
 * Pripravi končni SQL (normalizira `@param` -> `:param`, uskladi velika/mala imena ter razširi `IN (:seznam)`)
 * in objekt vezanih spremenljivk `resolvedBinds`.
 */
function prepareSqlAndBinds(cleanSql, rawBinds = {}, paramTypes = {}) {
  const detected = extractSqlParameters(cleanSql);
  if (detected.length === 0) {
    return { sql: cleanSql, binds: {} };
  }

  // Mapa po UPPERCASE imenu za neobčutljivost na velikost črk (:racun_id vs :RACUN_ID)
  const rawBindByUpper = new Map();
  for (const [k, v] of Object.entries(rawBinds || {})) {
    rawBindByUpper.set(k.replace(/^[:@]/, '').toUpperCase(), v);
  }
  const typeByUpper = new Map();
  for (const [k, v] of Object.entries(paramTypes || {})) {
    typeByUpper.set(k.replace(/^[:@]/, '').toUpperCase(), String(v || 'AUTO').toUpperCase());
  }

  const missingParams = [];
  for (const p of detected) {
    if (!rawBindByUpper.has(p.name.toUpperCase())) {
      missingParams.push(p);
    }
  }

  if (missingParams.length > 0) {
    const err = new Error(
      `Manjkajo vrednosti SQL parametrov: ${missingParams.map((p) => ':' + p.name).join(', ')}`
    );
    err.code = 'MISSING_SQL_PARAMS';
    err.statusCode = 422;
    err.parameters = detected;
    throw err;
  }

  const resolvedBinds = {};
  const listExpansions = new Map(); // UPPER_NAME -> ':p_0, :p_1'

  for (const p of detected) {
    const uKey = p.name.toUpperCase();
    const chosenType = typeByUpper.get(uKey) || p.inferredType || 'AUTO';
    const rawVal = rawBindByUpper.get(uKey);

    if (chosenType === 'INT_LIST' || chosenType === 'STRING_LIST') {
      const parts = String(rawVal ?? '')
        .split(/[;,]/)
        .map((s) => s.trim())
        .filter((s) => s !== '');
      if (parts.length === 0) {
        throw new Error(`Seznam za parameter :${p.name} ne sme biti prazen (vnesite vrednosti ločene z vejico).`);
      }
      const placeholders = parts.map((item, idx) => {
        const subName = `${p.name}_${idx}`;
        resolvedBinds[subName] = chosenType === 'INT_LIST'
          ? coerceSingleBindValue(item, 'INT', p.name)
          : String(item);
        return `:${subName}`;
      });
      listExpansions.set(uKey, placeholders.join(', '));
    } else {
      resolvedBinds[p.name] = coerceSingleBindValue(rawVal, chosenType, p.name);
    }
  }

  // Varno prepiši `@param` / `:PARAM` (zunaj narekovajev in komentarjev) na točno kanonično ime `:paramName` ali razširjen seznam
  let rewritten = '';
  let i = 0;
  const s = cleanSql;
  const canonicalByUpper = new Map(detected.map((d) => [d.name.toUpperCase(), d.name]));

  while (i < s.length) {
    const ch = s[i];
    const next = s[i + 1];

    if (ch === '-' && next === '-') {
      const start = i;
      i += 2;
      while (i < s.length && s[i] !== '\n') i++;
      rewritten += s.slice(start, i);
      continue;
    }
    if (ch === '/' && next === '*') {
      const start = i;
      i += 2;
      while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i++;
      i += 2;
      rewritten += s.slice(start, i);
      continue;
    }
    if (ch === "'") {
      const start = i;
      i++;
      while (i < s.length) {
        if (s[i] === "'" && s[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (s[i] === "'") {
          i++;
          break;
        }
        i++;
      }
      rewritten += s.slice(start, i);
      continue;
    }
    if (ch === '"') {
      const start = i;
      i++;
      while (i < s.length && s[i] !== '"') i++;
      i++;
      rewritten += s.slice(start, i);
      continue;
    }
    if ((ch === ':' && next === ':') || (ch === '@' && next === '@')) {
      rewritten += ch + next;
      i += 2;
      continue;
    }
    if ((ch === ':' || ch === '@') && /[A-Za-z_]/.test(next || '')) {
      let j = i + 1;
      while (j < s.length && /[A-Za-z0-9_]/.test(s[j])) j++;
      const tokenName = s.slice(i + 1, j);
      const uKey = tokenName.toUpperCase();
      if (listExpansions.has(uKey)) {
        rewritten += listExpansions.get(uKey);
      } else if (canonicalByUpper.has(uKey)) {
        rewritten += `:${canonicalByUpper.get(uKey)}`;
      } else {
        rewritten += s.slice(i, j);
      }
      i = j;
      continue;
    }

    rewritten += ch;
    i++;
  }

  return { sql: rewritten, binds: resolvedBinds };
}

/**
 * Strogo preveri, da je SQL poizvedba izključno bralni SELECT (ali WITH ... SELECT).
 */
function validateSelectOnlySql(rawSql) {
  const trimmedOrig = String(rawSql || '').trim().replace(/;+\s*$/, '').trim();
  if (!trimmedOrig) {
    return { ok: false, error: 'SQL stavek ne sme biti prazen.' };
  }

  const masked = stripCommentsAndMaskStrings(trimmedOrig).trim().replace(/;+\s*$/, '').trim();
  if (!masked) {
    return { ok: false, error: 'SQL stavek vsebuje samo komentarje.' };
  }

  if (masked.includes(';')) {
    return {
      ok: false,
      error: 'Varnostna blokada: Izvajanje več SQL stavkov hkrati (podpičje `;`) ni dovoljeno.'
    };
  }

  const upper = masked.toUpperCase();

  if (!/^(SELECT|WITH)\b/.test(upper)) {
    return {
      ok: false,
      error: 'Varnostna blokada: SQL Interpreter dovoljuje izključno bralne poizvedbe `SELECT` (ali `WITH ... SELECT`).'
    };
  }

  for (const kw of FORBIDDEN_KEYWORDS) {
    const re = new RegExp(`\\b${kw}\\b`, 'i');
    if (re.test(upper)) {
      return {
        ok: false,
        error: `Varnostna blokada: Ukaz \`${kw}\` v Read-Only SQL Interpreterju ni dovoljen (dovoljen je samo SELECT).`
      };
    }
  }

  if (/\b(DBMS_|UTL_)[A-Z0-9_]+/i.test(upper)) {
    return {
      ok: false,
      error: 'Varnostna blokada: Klic sistemskih paketov `DBMS_*` / `UTL_*` ni dovoljen.'
    };
  }
  if (/\bFOR\s+UPDATE\b/i.test(upper)) {
    return {
      ok: false,
      error: 'Varnostna blokada: Zaklepanje vrstic `FOR UPDATE` ni dovoljeno.'
    };
  }

  if (/\bINTO\s+[A-Z0-9_#@[\].]+\s+FROM\b/i.test(upper)) {
    return {
      ok: false,
      error: 'Varnostna blokada: Stavek `SELECT ... INTO` (ustvarjanje tabele) ni dovoljen.'
    };
  }

  return {
    ok: true,
    cleanSql: trimmedOrig,
    parameters: extractSqlParameters(trimmedOrig)
  };
}

/**
 * Varno ovije uporabnikov SELECT z omejitvijo števila vrstic za Oracle (11g+) in MS SQL.
 */
function wrapSelectWithRowLimit(cleanSql, maxRows, isOracle) {
  const safeMax = Math.max(1, Number(maxRows || 500));
  if (isOracle) {
    return `SELECT * FROM (\n${cleanSql}\n) ROS_READONLY_Q WHERE ROWNUM <= ${safeMax}`;
  }
  const maskedUpper = stripCommentsAndMaskStrings(cleanSql).trim().toUpperCase();
  if (maskedUpper.startsWith('SELECT') && !/^SELECT\s+(DISTINCT\s+)?TOP\b/.test(maskedUpper) && !/\bOFFSET\s+\d+\s+ROWS\b/.test(maskedUpper)) {
    if (/^SELECT\s+DISTINCT\b/i.test(cleanSql.trim())) {
      return cleanSql.trim().replace(/^SELECT\s+DISTINCT\b/i, `SELECT DISTINCT TOP (${safeMax})`);
    }
    return cleanSql.trim().replace(/^SELECT\b/i, `SELECT TOP (${safeMax})`);
  }
  return cleanSql;
}

/**
 * Izvede preverjen Read-Only SELECT na izbranem DB uporabniku z vezanimi parametri, omejitvijo vrstic in časovno varovalko.
 */
async function executeReadOnlySelect({
  sql,
  dbAlias = 'GASTRO',
  maxRows = null,
  binds = {},
  paramTypes = {},
  osebaId = 0
} = {}) {
  const check = validateSelectOnlySql(sql);
  if (!check.ok) {
    const err = new Error(check.error);
    err.statusCode = 403;
    throw err;
  }

  const prepared = prepareSqlAndBinds(check.cleanSql, binds, paramTypes);

  if (!dbManager.isDbReady()) {
    throw new Error('Podatkovna baza trenutno ni povezana. Nastavite povezave v /setup.');
  }

  const cfg = localConfig.loadConfig();
  const limitCap = Number(cfg.sqlMaxRowsLimit || 5000);
  const defaultRows = Number(cfg.sqlMaxRowsDefault || 500);
  const effectiveMaxRows = Math.min(limitCap, Math.max(1, Number(maxRows || defaultRows)));
  const timeoutMs = Math.max(2000, Number(cfg.sqlTimeoutMs || 15000));
  const alias = normalizeAlias(dbAlias, 'GASTRO');
  const dialect = dbManager.getActiveDialect(alias);

  const wrappedSql = wrapSelectWithRowLimit(prepared.sql, effectiveMaxRows, Boolean(dialect.isOracle));

  const t0 = Date.now();
  let timer = null;
  const queryPromise = queryRunner.query(wrappedSql, prepared.binds, { db: alias, skipAudit: true });
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Časovna omejitev SQL poizvedbe (${Math.round(timeoutMs / 1000)} s) je potekla. Dodajte ožji WHERE pogoj.`));
    }, timeoutMs);
  });

  let rows;
  try {
    rows = await Promise.race([queryPromise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
  const durationMs = Date.now() - t0;

  const finalRows = Array.isArray(rows) ? rows.slice(0, effectiveMaxRows) : [];
  const columns = finalRows.length > 0 ? Object.keys(finalRows[0]) : [];

  await kronologijaService.logKronologija({
    osebaId: Number(osebaId || 0),
    opis: `[RosUtils SQL ${alias} ${durationMs}ms rows=${finalRows.length}] ${check.cleanSql.replace(/\s+/g, ' ').slice(0, 180)}`,
    level: 1
  }).catch(() => {});

  return {
    ok: true,
    dbAlias: alias,
    columns,
    rows: finalRows,
    rowCount: finalRows.length,
    maxRows: effectiveMaxRows,
    truncated: finalRows.length >= effectiveMaxRows,
    durationMs
  };
}

function readTemplatesFile(filePath, origin) {
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.templates) ? parsed.templates : []);
    return list
      .filter((t) => t && t.id && t.sql)
      .map((t) => ({ ...t, origin }));
  } catch (_) {
    return [];
  }
}

function loadSqlTemplates() {
  const sysList = readTemplatesFile(TEMPLATES_FILE, 'system');
  const customList = readTemplatesFile(CUSTOM_TEMPLATES_FILE, 'custom');
  const merged = new Map();
  for (const t of sysList) merged.set(t.id, t);
  for (const t of customList) merged.set(t.id, t);
  return Array.from(merged.values());
}

function saveCustomTemplatesArray(list) {
  if (!fs.existsSync(CONFIG_DIR)) {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
  }
  const clean = list.map(({ origin, ...rest }) => rest);
  fs.writeFileSync(
    CUSTOM_TEMPLATES_FILE,
    JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), templates: clean }, null, 2),
    'utf8'
  );
}

function upsertSqlTemplate(input) {
  const check = validateSelectOnlySql(input.sql || '');
  if (!check.ok) {
    throw new Error(check.error);
  }
  const cleanNaziv = String(input.naziv || '').trim();
  if (!cleanNaziv) throw new Error('Naziv SQL predloge je obvezen.');

  const id = String(input.id || cleanNaziv.toLowerCase().replace(/[^a-z0-9]+/g, '_')).replace(/^_+|_+$/g, '') || `tpl_${Date.now()}`;
  const entry = {
    id,
    kategorija: String(input.kategorija || 'Po meri').trim(),
    naziv: cleanNaziv,
    dbAlias: normalizeAlias(input.dbAlias, 'GASTRO'),
    opis: String(input.opis || '').trim(),
    sql: check.cleanSql
  };

  // Nove / uporabniške predloge se vedno shranijo v ločeno datoteko sqlTemplates.custom.json,
  // da jih nadgradnja RosUtils-Portable.zip nikoli ne prepiše!
  const customList = readTemplatesFile(CUSTOM_TEMPLATES_FILE, 'custom');
  const idx = customList.findIndex((t) => t.id === id);
  if (idx >= 0) customList[idx] = { ...entry, origin: 'custom' };
  else customList.push({ ...entry, origin: 'custom' });

  saveCustomTemplatesArray(customList);
  return { ...entry, origin: 'custom' };
}

function deleteSqlTemplate(id) {
  const customList = readTemplatesFile(CUSTOM_TEMPLATES_FILE, 'custom');
  const nextCustom = customList.filter((t) => t.id !== id);
  if (nextCustom.length !== customList.length) {
    saveCustomTemplatesArray(nextCustom);
    return true;
  }
  return false;
}

function exportSqlTemplates({ scope = 'custom' } = {}) {
  const list = scope === 'all'
    ? loadSqlTemplates()
    : readTemplatesFile(CUSTOM_TEMPLATES_FILE, 'custom');
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    scope,
    templates: list.map(({ origin, ...rest }) => rest)
  };
}

function importSqlTemplates(payload) {
  const rawList = Array.isArray(payload) ? payload : (Array.isArray(payload?.templates) ? payload.templates : []);
  if (rawList.length === 0) {
    throw new Error('Datoteka ne vsebuje nobene veljavne SQL predloge (pričakovano polje "templates": [...]).');
  }
  const customList = readTemplatesFile(CUSTOM_TEMPLATES_FILE, 'custom');
  const byId = new Map(customList.map((t) => [t.id, t]));
  let imported = 0;
  const skipped = [];

  for (const item of rawList) {
    if (!item || !item.sql || !item.naziv) {
      skipped.push(item?.naziv || '(brez naziva)');
      continue;
    }
    const check = validateSelectOnlySql(item.sql);
    if (!check.ok) {
      skipped.push(`${item.naziv} (${check.error})`);
      continue;
    }
    const id = String(item.id || item.naziv.toLowerCase().replace(/[^a-z0-9]+/g, '_')).replace(/^_+|_+$/g, '') || `tpl_${Date.now()}_${imported}`;
    byId.set(id, {
      id,
      kategorija: String(item.kategorija || 'Uvoženo').trim(),
      naziv: String(item.naziv).trim(),
      dbAlias: normalizeAlias(item.dbAlias, 'GASTRO'),
      opis: String(item.opis || '').trim(),
      sql: check.cleanSql,
      origin: 'custom'
    });
    imported++;
  }

  saveCustomTemplatesArray(Array.from(byId.values()));
  return { imported, skipped, totalTemplates: loadSqlTemplates().length };
}

function loadSqlKnowledge() {
  if (!fs.existsSync(KNOWLEDGE_FILE)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(KNOWLEDGE_FILE, 'utf8'));
    return Array.isArray(parsed.domains) ? parsed.domains : [];
  } catch (_) {
    return [];
  }
}

function searchSqlKnowledge(queryText = '') {
  const domains = loadSqlKnowledge();
  const q = String(queryText || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
  if (!q) return domains;
  const tokens = q.split(/\s+/).filter(Boolean);
  return domains.filter((d) => {
    const hay = [
      d.id,
      d.kategorija,
      ...(d.kljucneBesede || []),
      ...(d.tabele || []),
      ...(d.povezave || []),
      ...(d.pravila || [])
    ]
      .join(' ')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
    return tokens.some((tok) => hay.includes(tok));
  });
}

/**
 * Živa introspekcija sheme baze za AI pomočnika:
 *  - če je podan `tableName`, vrne dejanske stolpce in tipe te tabele (brez ugibanja!);
 *  - če je podan `tablePattern` (npr. `%RAC%`), vrne seznam ujemajočih tabel v shemi.
 */
async function inspectTableSchema({ tableName = '', tablePattern = '', dbAlias = 'GASTRO' } = {}) {
  const alias = normalizeAlias(dbAlias, 'GASTRO');
  const knowledge = searchSqlKnowledge(tableName || tablePattern);

  if (!dbManager.isDbReady()) {
    return {
      ok: true,
      dbConnected: false,
      dbAlias: alias,
      tables: [],
      columns: [],
      knowledge,
      note: 'Baza ni povezana — vrnjena je samo lokalna baza znanja sqlKnowledge.json.'
    };
  }

  const dialect = dbManager.getActiveDialect(alias);
  const cleanTbl = String(tableName || '').trim().toUpperCase().replace(/[^A-Z0-9_$#]/g, '');
  const cleanPat = String(tablePattern || '').trim().toUpperCase();

  let columns = [];
  let tables = [];

  if (cleanTbl) {
    if (dialect.isOracle) {
      columns = await queryRunner.query(
        `SELECT COLUMN_NAME, DATA_TYPE, DATA_LENGTH, NULLABLE
         FROM USER_TAB_COLUMNS
         WHERE TABLE_NAME = :tbl
         ORDER BY COLUMN_ID`,
        { tbl: cleanTbl },
        { db: alias, skipAudit: true }
      );
      if (columns.length === 0) {
        // Fallback za sinonime / poglede iz drugih shem (npr. OSEBJE, PARTNER)
        const synRows = await queryRunner.query(
          `SELECT TABLE_OWNER, TABLE_NAME FROM ALL_SYNONYMS WHERE SYNONYM_NAME = :tbl AND ROWNUM = 1`,
          { tbl: cleanTbl },
          { db: alias, skipAudit: true }
        ).catch(() => []);
        if (synRows.length > 0) {
          columns = await queryRunner.query(
            `SELECT COLUMN_NAME, DATA_TYPE, DATA_LENGTH, NULLABLE
             FROM ALL_TAB_COLUMNS
             WHERE OWNER = :own AND TABLE_NAME = :tbl
             ORDER BY COLUMN_ID`,
            { own: synRows[0].TABLE_OWNER, tbl: synRows[0].TABLE_NAME },
            { db: alias, skipAudit: true }
          );
        }
      }
    } else {
      columns = await queryRunner.query(
        `SELECT COLUMN_NAME, DATA_TYPE, CHARACTER_MAXIMUM_LENGTH AS DATA_LENGTH, IS_NULLABLE AS NULLABLE
         FROM INFORMATION_SCHEMA.COLUMNS
         WHERE UPPER(TABLE_NAME) = :tbl
         ORDER BY ORDINAL_POSITION`,
        { tbl: cleanTbl },
        { db: alias, skipAudit: true }
      );
    }
  }

  if (cleanPat) {
    const likePat = cleanPat.includes('%') ? cleanPat : `%${cleanPat}%`;
    if (dialect.isOracle) {
      tables = await queryRunner.query(
        `SELECT * FROM (
           SELECT TABLE_NAME, NUM_ROWS
           FROM USER_TABLES
           WHERE TABLE_NAME LIKE :pat
           ORDER BY TABLE_NAME
         ) WHERE ROWNUM <= 50`,
        { pat: likePat },
        { db: alias, skipAudit: true }
      );
    } else {
      tables = await queryRunner.query(
        `SELECT TOP (50) TABLE_NAME
         FROM INFORMATION_SCHEMA.TABLES
         WHERE TABLE_TYPE = 'BASE TABLE' AND UPPER(TABLE_NAME) LIKE :pat
         ORDER BY TABLE_NAME`,
        { pat: likePat },
        { db: alias, skipAudit: true }
      );
    }
  }

  return {
    ok: true,
    dbConnected: true,
    dbAlias: alias,
    tableName: cleanTbl || null,
    columns: columns.map((c) => ({
      name: c.COLUMN_NAME,
      type: c.DATA_TYPE,
      length: c.DATA_LENGTH,
      nullable: c.NULLABLE
    })),
    tables: tables.map((t) => ({ tableName: t.TABLE_NAME, numRows: t.NUM_ROWS ?? null })),
    knowledge
  };
}

module.exports = {
  SUPPORTED_PARAM_TYPES,
  extractSqlParameters,
  inferParameterType,
  coerceSingleBindValue,
  prepareSqlAndBinds,
  validateSelectOnlySql,
  wrapSelectWithRowLimit,
  executeReadOnlySelect,
  loadSqlTemplates,
  upsertSqlTemplate,
  deleteSqlTemplate,
  exportSqlTemplates,
  importSqlTemplates,
  CUSTOM_TEMPLATES_FILE,
  loadSqlKnowledge,
  searchSqlKnowledge,
  inspectTableSchema
};
