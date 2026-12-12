'use strict';

const fs = require('fs');
const path = require('path');
const { dbManager, queryRunner, seqService, kronologijaService } = require('@ros/core');
const { APP_ROOT, CONFIG_DIR } = require('../config/bootConfig');
const { normalizeAlias } = require('./multiDbService');

const SOURCES_FILE = path.join(CONFIG_DIR, 'iniSources.json');
const SOURCES_TEMPLATE_FILE = path.join(CONFIG_DIR, 'iniSources.template.json');
const DATA_DIR = path.join(APP_ROOT, 'data');

let cachedCatalogs = new Map();

function sanitizeSqlIdentifier(ident) {
  const s = String(ident || '').trim().toUpperCase();
  if (!/^[A-Z0-9_$#]+$/.test(s)) {
    throw new Error(`Neveljavno SQL ime objekta: "${ident}"`);
  }
  return s;
}

function buildQualifiedTable(schemaOwner, tableName) {
  const tbl = sanitizeSqlIdentifier(tableName);
  const owner = String(schemaOwner || '').trim();
  if (!owner) return tbl;
  return `${sanitizeSqlIdentifier(owner)}.${tbl}`;
}

function stripDiacritics(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase();
}

function buildSlovenianSearchTokens(rawQuery) {
  const cleaned = stripDiacritics(rawQuery).replace(/[^a-z0-9_%\s.*-]/g, ' ').trim();
  if (!cleaned) return [];
  const words = cleaned.split(/\s+/).filter(Boolean);
  return words.map((w) => {
    const bare = w.replace(/^[%*]+|[%*]+$/g, '');
    if (bare.length >= 5) {
      const stemmed = bare.replace(/(ih|om|ov|ev|am|ah|mi|je|ji|ja|jo|em|en|na|ni|ne|no|i|e|a|o|u)$/, '');
      if (stemmed.length >= 3) return stemmed;
    }
    return bare || w;
  });
}

function loadCatalogMap(catalogFile) {
  if (!catalogFile) return new Map();
  if (cachedCatalogs.has(catalogFile)) return cachedCatalogs.get(catalogFile);
  const fullPath = path.join(DATA_DIR, path.basename(catalogFile));
  const map = new Map();
  if (fs.existsSync(fullPath)) {
    try {
      const arr = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (item && item.kljuc) {
            map.set(String(item.kljuc).trim().toUpperCase(), item);
          }
        }
      }
    } catch (_) {}
  }
  cachedCatalogs.set(catalogFile, map);
  return map;
}

function ensureSourcesRegistryFile() {
  if (!fs.existsSync(CONFIG_DIR)) {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
  }
  if (!fs.existsSync(SOURCES_FILE)) {
    if (fs.existsSync(SOURCES_TEMPLATE_FILE)) {
      fs.copyFileSync(SOURCES_TEMPLATE_FILE, SOURCES_FILE);
    } else {
      fs.writeFileSync(SOURCES_FILE, JSON.stringify({ version: 1, sources: [] }, null, 2), 'utf8');
    }
  }
}

function loadSourcesRegistry() {
  ensureSourcesRegistryFile();
  try {
    const parsed = JSON.parse(fs.readFileSync(SOURCES_FILE, 'utf8'));
    return Array.isArray(parsed.sources) ? parsed.sources : [];
  } catch (_) {
    return [];
  }
}

function saveSourcesRegistry(sources) {
  ensureSourcesRegistryFile();
  const payload = {
    version: 1,
    updatedAt: new Date().toISOString(),
    description: 'Trajni register nastavitvenih tabel (*INI in MOBINI) po Oracle / MS SQL uporabnikih',
    sources
  };
  fs.writeFileSync(SOURCES_FILE, JSON.stringify(payload, null, 2), 'utf8');
  return sources;
}

function listSources({ onlyActive = false } = {}) {
  const all = loadSourcesRegistry();
  return onlyActive ? all.filter((s) => s.active !== false) : all;
}

function getSourceById(sourceId) {
  const id = String(sourceId || '').trim();
  return loadSourcesRegistry().find((s) => s.id === id) || null;
}

function upsertSource(input) {
  const all = loadSourcesRegistry();
  const cleanTable = sanitizeSqlIdentifier(input.tableName);
  const cleanAlias = normalizeAlias(input.dbAlias, 'GASTRO');
  const id = String(input.id || `${cleanAlias.toLowerCase()}_${cleanTable.toLowerCase()}`).trim().replace(/[^a-zA-Z0-9_-]/g, '_');

  const entry = {
    id,
    naziv: String(input.naziv || `${cleanAlias} — ${cleanTable}`).trim(),
    podrocje: String(input.podrocje || 'DRUGO').trim().toUpperCase(),
    dbAlias: cleanAlias,
    schemaOwner: input.schemaOwner ? sanitizeSqlIdentifier(input.schemaOwner) : '',
    tableName: cleanTable,
    seqName: input.seqName ? sanitizeSqlIdentifier(input.seqName) : `SEQ_${cleanTable}_ID`,
    pkColumn: input.pkColumn ? sanitizeSqlIdentifier(input.pkColumn) : '',
    labelColumn: input.labelColumn ? sanitizeSqlIdentifier(input.labelColumn) : '',
    clobColumns: Array.isArray(input.clobColumns)
      ? input.clobColumns.map((c) => sanitizeSqlIdentifier(c))
      : (input.clobColumns ? String(input.clobColumns).split(',').map((c) => c.trim()).filter(Boolean).map(sanitizeSqlIdentifier) : []),
    excludeColumns: Array.isArray(input.excludeColumns) ? input.excludeColumns : [],
    adapterType: ['KEY_VALUE_INI', 'JSON_CLOB_MOBINI', 'SINGLE_ROW_COLS'].includes(input.adapterType)
      ? input.adapterType
      : 'KEY_VALUE_INI',
    catalogFile: String(input.catalogFile || '').trim(),
    active: input.active !== false,
    opomba: String(input.opomba || '').trim()
  };

  const idx = all.findIndex((s) => s.id === id);
  if (idx >= 0) {
    all[idx] = { ...all[idx], ...entry };
  } else {
    all.push(entry);
  }
  saveSourcesRegistry(all);
  return entry;
}

function deleteSource(sourceId) {
  const all = loadSourcesRegistry();
  const filtered = all.filter((s) => s.id !== sourceId);
  saveSourcesRegistry(filtered);
  return filtered.length !== all.length;
}

/**
 * Razčleni MOBINI JSON niz iz baze v seznam elementov { naziv, vrednost, opis } in ohrani izvirni ovoj.
 */
function parseMobiniJson(rawJson) {
  const txt = String(rawJson ?? '').trim();
  if (!txt) {
    return { wrapperType: 'object', rootObj: { mobini: [] }, items: [] };
  }
  try {
    const parsed = JSON.parse(txt);
    if (Array.isArray(parsed)) {
      return {
        wrapperType: 'array',
        rootObj: parsed,
        items: parsed.filter((x) => x && typeof x === 'object')
      };
    }
    if (parsed && typeof parsed === 'object') {
      const key = Object.keys(parsed).find((k) => k.toLowerCase() === 'mobini') || 'mobini';
      const arr = Array.isArray(parsed[key]) ? parsed[key] : [];
      return {
        wrapperType: 'object',
        wrapperKey: key,
        rootObj: parsed,
        items: arr.filter((x) => x && typeof x === 'object')
      };
    }
  } catch (_) {
    // Fallback za delno okvarjen JSON ali key=value vrstice
  }
  return { wrapperType: 'object', wrapperKey: 'mobini', rootObj: { mobini: [] }, items: [] };
}

function serializeMobiniJson(parsedState, updatedItems) {
  if (parsedState.wrapperType === 'array') {
    return JSON.stringify(updatedItems, null, 2);
  }
  const key = parsedState.wrapperKey || 'mobini';
  const out = { ...(parsedState.rootObj || {}), [key]: updatedItems };
  return JSON.stringify(out, null, 2);
}

/**
 * Vrne seznam profilov (npr. SETUP_ID=0,1... ali MOBILE_SETUP_ID / MOBILE_ID) za izbrani vir.
 */
async function listProfilesForSource(source) {
  if (!source) return [{ id: 0, label: '0 — Privzeto' }];
  const catalogOnlyFallback = [{ id: 0, label: '0 — Katalog (brez aktivne DB povezave)' }];
  if (!dbManager.isDbReady()) return catalogOnlyFallback;

  const qualified = buildQualifiedTable(source.schemaOwner, source.tableName);
  const dbOpts = { db: source.dbAlias, skipAudit: true };

  try {
    if (source.adapterType === 'KEY_VALUE_INI') {
      const rows = await queryRunner.query(
        `SELECT DISTINCT SETUP_ID FROM ${qualified} ORDER BY SETUP_ID ASC`,
        {},
        dbOpts
      );
      const ids = new Set([0, ...rows.map((r) => Number(r.SETUP_ID || 0))]);
      return Array.from(ids).sort((a, b) => a - b).map((id) => ({
        id,
        label: id === 0 ? 'SETUP_ID = 0 (Osnovni)' : `SETUP_ID = ${id}`
      }));
    }

    const pkCol = sanitizeSqlIdentifier(source.pkColumn || 'ID');
    const lblCol = source.labelColumn ? sanitizeSqlIdentifier(source.labelColumn) : null;
    const sql = lblCol
      ? `SELECT ${pkCol} AS ID, ${lblCol} AS NAZIV FROM ${qualified} ORDER BY ${pkCol} ASC`
      : `SELECT ${pkCol} AS ID FROM ${qualified} ORDER BY ${pkCol} ASC`;
    const rows = await queryRunner.query(sql, {}, dbOpts);
    if (rows.length === 0) return [{ id: 0, label: '0 — Brez zapisov' }];
    return rows.map((r) => ({
      id: r.ID,
      label: r.NAZIV ? `[${r.ID}] ${r.NAZIV}` : `ID = ${r.ID}`
    }));
  } catch (err) {
    return [{ id: 0, label: `0 — Katalog (${err.message.slice(0, 60)})` }];
  }
}

/**
 * Prebere parametre enega vira (združi dejanske zapise v bazi + vgrajeni katalog znanja).
 */
async function readSourceParameters(source, { profileId = null, clobColumn = null, includeCatalogUnset = true } = {}) {
  const catalogMap = loadCatalogMap(source.catalogFile);
  const items = [];
  let dbConnected = false;
  let dbWarning = '';
  let resolvedProfileId = profileId;

  if (dbManager.isDbReady()) {
    const qualified = buildQualifiedTable(source.schemaOwner, source.tableName);
    const dbOpts = { db: source.dbAlias, skipAudit: true };

    try {
      if (source.adapterType === 'KEY_VALUE_INI') {
        const sId = resolvedProfileId !== null && resolvedProfileId !== undefined ? Number(resolvedProfileId) : 0;
        resolvedProfileId = sId;
        const rows = await queryRunner.query(
          `SELECT ID, SETUP_ID, SEKCIJA, KLJUC, VREDNOST, TIP, PRIVZETO, OPIS
           FROM ${qualified}
           WHERE SETUP_ID IN (0, :sId)
           ORDER BY SETUP_ID ASC`,
          { sId },
          dbOpts
        );
        dbConnected = true;

        const baseRows = new Map();
        const overrideRows = new Map();
        for (const r of rows) {
          const uKey = String(r.KLJUC || '').trim().toUpperCase();
          if (Number(r.SETUP_ID || 0) === 0) baseRows.set(uKey, r);
          else overrideRows.set(uKey, r);
        }

        const seenKeys = new Set([...baseRows.keys(), ...overrideRows.keys()]);
        if (includeCatalogUnset) {
          for (const k of catalogMap.keys()) seenKeys.add(k);
        }

        for (const uKey of seenKeys) {
          const ov = sId > 0 ? overrideRows.get(uKey) : null;
          const base = baseRows.get(uKey);
          const cat = catalogMap.get(uKey);
          const eff = ov || base;
          items.push({
            sourceId: source.id,
            sourceNaziv: source.naziv,
            podrocje: source.podrocje,
            dbAlias: source.dbAlias,
            tableName: source.tableName,
            adapterType: source.adapterType,
            profileId: sId,
            sekcija: eff?.SEKCIJA || cat?.sekcija || 'PARAMETRI',
            kljuc: eff?.KLJUC || cat?.kljuc || uKey,
            vrednost: eff ? String(eff.VREDNOST ?? '') : String(cat?.privzeto ?? ''),
            osnovnaVrednost: base ? String(base.VREDNOST ?? '') : String(cat?.privzeto ?? ''),
            privzeto: eff?.PRIVZETO ?? cat?.privzeto ?? '',
            tip: eff?.TIP || cat?.tip || 'STRING',
            opis: (eff?.OPIS && String(eff.OPIS).trim()) ? String(eff.OPIS).trim() : (cat?.opis || ''),
            vBazi: Boolean(eff),
            efektivniSloj: ov ? `SETUP_ID=${sId}` : (base ? 'SETUP_ID=0' : 'KATALOG')
          });
        }
      } else if (source.adapterType === 'JSON_CLOB_MOBINI') {
        const pkCol = sanitizeSqlIdentifier(source.pkColumn || 'MOBILE_SETUP_ID');
        const targetCols = Array.isArray(source.clobColumns) && source.clobColumns.length > 0
          ? source.clobColumns
          : ['MOBINI'];
        const chosenCol = sanitizeSqlIdentifier(
          clobColumn && targetCols.includes(clobColumn.toUpperCase()) ? clobColumn : targetCols[0]
        );

        let targetId = resolvedProfileId;
        if (targetId === null || targetId === undefined || targetId === '') {
          const firstRow = await queryRunner.query(`SELECT MIN(${pkCol}) AS MIN_ID FROM ${qualified}`, {}, dbOpts);
          targetId = firstRow[0]?.MIN_ID ?? 0;
        }
        resolvedProfileId = Number(targetId);

        const isMobileSetup = source.tableName.toUpperCase() === 'MOBILE_SETUP';
        const idsToFetch = isMobileSetup && resolvedProfileId !== 0 ? [0, resolvedProfileId] : [resolvedProfileId];
        const binds = {};
        const placeholders = idsToFetch.map((val, idx) => {
          binds[`id${idx}`] = val;
          return `:id${idx}`;
        });

        const rows = await queryRunner.query(
          `SELECT ${pkCol} AS ID, ${chosenCol} AS JSON_CLOB FROM ${qualified} WHERE ${pkCol} IN (${placeholders.join(', ')})`,
          binds,
          dbOpts
        );
        dbConnected = true;

        const mobini0Map = new Map();
        const activeMap = new Map();

        for (const r of rows) {
          const parsed = parseMobiniJson(r.JSON_CLOB);
          for (const entry of parsed.items) {
            const kName = String(entry.naziv || entry.kljuc || '').trim();
            if (!kName) continue;
            const uKey = kName.toUpperCase();
            if (isMobileSetup && Number(r.ID) === 0 && resolvedProfileId !== 0) {
              mobini0Map.set(uKey, entry);
            } else {
              activeMap.set(uKey, entry);
            }
          }
        }

        const allKeys = new Set([...mobini0Map.keys(), ...activeMap.keys()]);
        if (includeCatalogUnset) {
          for (const k of catalogMap.keys()) allKeys.add(k);
        }

        for (const uKey of allKeys) {
          const act = activeMap.get(uKey);
          const m0 = mobini0Map.get(uKey);
          const cat = catalogMap.get(uKey);
          const eff = act || m0;
          const dbOpis = String(act?.opis || m0?.opis || '').trim();
          const catOpis = cat?.opis || '';
          items.push({
            sourceId: source.id,
            sourceNaziv: source.naziv,
            podrocje: source.podrocje,
            dbAlias: source.dbAlias,
            tableName: `${source.tableName}.${chosenCol}`,
            clobColumn: chosenCol,
            adapterType: source.adapterType,
            profileId: resolvedProfileId,
            sekcija: cat?.sekcija || chosenCol,
            kljuc: act?.naziv || m0?.naziv || cat?.kljuc || uKey,
            vrednost: eff ? String(eff.vrednost ?? '') : '',
            osnovnaVrednost: m0 ? String(m0.vrednost ?? '') : (cat?.privzeto || ''),
            privzeto: cat?.privzeto || '',
            tip: cat?.tip || 'STRING',
            opis: catOpis && dbOpis && !catOpis.includes(dbOpis) ? `${dbOpis} | ${catOpis}` : (catOpis || dbOpis),
            vBazi: Boolean(act),
            efektivniSloj: act
              ? (isMobileSetup ? (resolvedProfileId === 0 ? 'MOBINI0 (ID=0)' : `MOBINI (ID=${resolvedProfileId})`) : `${chosenCol} (ID=${resolvedProfileId})`)
              : (m0 ? 'Dedovano iz MOBINI0' : 'KATALOG (ni v JSON)')
          });
        }
      } else if (source.adapterType === 'SINGLE_ROW_COLS') {
        const pkCol = sanitizeSqlIdentifier(source.pkColumn || 'ID');
        let targetId = resolvedProfileId;
        if (targetId === null || targetId === undefined || targetId === '') {
          const firstRow = await queryRunner.query(`SELECT MIN(${pkCol}) AS MIN_ID FROM ${qualified}`, {}, dbOpts);
          targetId = firstRow[0]?.MIN_ID ?? 0;
        }
        resolvedProfileId = Number(targetId);

        const rows = await queryRunner.query(
          `SELECT * FROM ${qualified} WHERE ${pkCol} = :id`,
          { id: resolvedProfileId },
          dbOpts
        );
        dbConnected = true;
        const row = rows[0] || {};
        const excluded = new Set((source.excludeColumns || []).map((c) => String(c).toUpperCase()));
        const colKeys = new Set([
          ...Object.keys(row).map((k) => k.toUpperCase()).filter((k) => !excluded.has(k)),
          ...(includeCatalogUnset ? Array.from(catalogMap.keys()) : [])
        ]);

        for (const uKey of colKeys) {
          if (excluded.has(uKey)) continue;
          const hasCol = Object.prototype.hasOwnProperty.call(row, uKey);
          const cat = catalogMap.get(uKey);
          items.push({
            sourceId: source.id,
            sourceNaziv: source.naziv,
            podrocje: source.podrocje,
            dbAlias: source.dbAlias,
            tableName: source.tableName,
            adapterType: source.adapterType,
            profileId: resolvedProfileId,
            sekcija: source.tableName,
            kljuc: cat?.kljuc || uKey,
            vrednost: hasCol && row[uKey] !== null && row[uKey] !== undefined ? String(row[uKey]) : '',
            osnovnaVrednost: '',
            privzeto: cat?.privzeto || '',
            tip: cat?.tip || 'STRING',
            opis: cat?.opis || '',
            vBazi: hasCol,
            efektivniSloj: `${source.tableName} (ID=${resolvedProfileId})`
          });
        }
      }
    } catch (err) {
      dbWarning = err.message;
    }
  } else {
    dbWarning = 'Baza trenutno ni povezana — prikazan je vgrajeni katalog parametrov.';
  }

  // Če tabela v bazi ni dosegljiva, prikaži vsaj vgrajeni katalog znanja
  if (items.length === 0 && catalogMap.size > 0) {
    for (const [uKey, cat] of catalogMap.entries()) {
      items.push({
        sourceId: source.id,
        sourceNaziv: source.naziv,
        podrocje: source.podrocje,
        dbAlias: source.dbAlias,
        tableName: source.tableName,
        adapterType: source.adapterType,
        profileId: resolvedProfileId ?? 0,
        sekcija: cat.sekcija || 'KATALOG',
        kljuc: cat.kljuc || uKey,
        vrednost: '',
        osnovnaVrednost: '',
        privzeto: cat.privzeto || '',
        tip: cat.tip || 'STRING',
        opis: cat.opis || '',
        vBazi: false,
        efektivniSloj: 'KATALOG (offline)'
      });
    }
  }

  items.sort((a, b) => String(a.sekcija).localeCompare(String(b.sekcija), 'sl') || String(a.kljuc).localeCompare(String(b.kljuc), 'sl'));

  return {
    source,
    profileId: resolvedProfileId ?? 0,
    dbConnected,
    dbWarning,
    items
  };
}

/**
 * Semantično in ključno iskanje po enem viru ali čez vse aktivne vire nastavitev.
 */
async function searchSettings({
  queryText = '',
  keywords = [],
  sourceId = '',
  podrocje = '',
  profileId = null,
  clobColumn = null,
  limit = 200
} = {}) {
  const activeSources = sourceId && sourceId !== 'ALL'
    ? [getSourceById(sourceId)].filter(Boolean)
    : listSources({ onlyActive: true }).filter((s) => !podrocje || s.podrocje === String(podrocje).toUpperCase());

  const combinedTerms = [
    ...buildSlovenianSearchTokens(queryText),
    ...(Array.isArray(keywords) ? keywords.flatMap((k) => buildSlovenianSearchTokens(k)) : [])
  ].filter(Boolean);

  const allMatches = [];
  const warnings = [];

  for (const src of activeSources) {
    const res = await readSourceParameters(src, {
      profileId: activeSources.length === 1 ? profileId : null,
      clobColumn: activeSources.length === 1 ? clobColumn : null,
      includeCatalogUnset: true
    });
    if (res.dbWarning) {
      warnings.push(`${src.naziv}: ${res.dbWarning}`);
    }

    for (const item of res.items) {
      if (combinedTerms.length === 0) {
        allMatches.push({ ...item, _score: 1 });
        continue;
      }
      const normKey = stripDiacritics(item.kljuc);
      const normSec = stripDiacritics(item.sekcija);
      const normDesc = stripDiacritics(item.opis);
      const normVal = stripDiacritics(item.vrednost);

      let score = 0;
      let matchedCount = 0;
      for (const term of combinedTerms) {
        let hit = false;
        if (normKey === term) { score += 50; hit = true; }
        else if (normKey.includes(term)) { score += 25; hit = true; }
        if (normSec.includes(term)) { score += 10; hit = true; }
        if (normDesc.includes(term)) { score += 12; hit = true; }
        if (normVal && normVal === term) { score += 8; hit = true; }
        if (hit) matchedCount++;
      }

      // Če uporabnik poda več besed (npr. iz naravnega vprašanja), zahtevaj zadetek vsaj glavnega pojma
      if (matchedCount > 0) {
        score += matchedCount * 15;
        allMatches.push({ ...item, _score: score });
      }
    }
  }

  allMatches.sort((a, b) => b._score - a._score || String(a.kljuc).localeCompare(String(b.kljuc), 'sl'));
  const sliced = allMatches.slice(0, Math.max(1, Number(limit || 200))).map(({ _score, ...rest }) => rest);

  return {
    totalFound: allMatches.length,
    items: sliced,
    warnings
  };
}

/**
 * Predogled spremembe parametra pred dejansko potrditvijo.
 */
async function previewParameterUpdate({ sourceId, profileId = 0, sekcija = 'PARAMETRI', kljuc, novaVrednost, opis = null, clobColumn = null }) {
  const source = getSourceById(sourceId);
  if (!source) {
    throw new Error(`Vir nastavitev "${sourceId}" ne obstaja v registru.`);
  }
  const cleanKey = String(kljuc || '').trim();
  if (!cleanKey) {
    throw new Error('Ključ parametra ne sme biti prazen.');
  }

  const state = await readSourceParameters(source, { profileId, clobColumn, includeCatalogUnset: true });
  const existing = state.items.find((x) => x.kljuc.toUpperCase() === cleanKey.toUpperCase());

  const warnings = [];
  if (!dbManager.isDbReady()) {
    warnings.push('Baza trenutno ni povezana — zapis bo mogoč šele po vzpostavitvi povezave v /setup.');
  }
  if (source.adapterType === 'JSON_CLOB_MOBINI' && Number(state.profileId) === 0 && source.tableName === 'MOBILE_SETUP') {
    warnings.push('Spreminjate globalni zapis MOBILE_SETUP_ID = 0 (MOBINI0), ki vpliva na vsa prodajna mesta brez lastne preglasitve.');
  }

  return {
    source,
    profileId: state.profileId,
    clobColumn: clobColumn || (source.clobColumns && source.clobColumns[0]) || 'MOBINI',
    sekcija: existing?.sekcija || sekcija || 'PARAMETRI',
    kljuc: existing?.kljuc || cleanKey,
    staraVrednost: existing ? existing.vrednost : '(še ni vpisano)',
    novaVrednost: String(novaVrednost ?? ''),
    opis: opis !== null && opis !== undefined ? String(opis) : (existing?.opis || ''),
    vBazi: Boolean(existing?.vBazi),
    warnings
  };
}

/**
 * Dejansko shrani parameter v izbrano tabelo (*INI vrstica, MOBINI JSON CLOB ali fizični stolpec) in zapiše revizijsko sled.
 */
async function applyParameterUpdate({
  sourceId,
  profileId = 0,
  sekcija = 'PARAMETRI',
  kljuc,
  novaVrednost,
  opis = null,
  clobColumn = null,
  osebaId = 0
}) {
  if (!dbManager.isDbReady()) {
    throw new Error('Podatkovna baza ni povezana.');
  }
  const preview = await previewParameterUpdate({ sourceId, profileId, sekcija, kljuc, novaVrednost, opis, clobColumn });
  const { source } = preview;
  const qualified = buildQualifiedTable(source.schemaOwner, source.tableName);
  const dbOpts = { db: source.dbAlias, skipAudit: true };
  const valStr = String(novaVrednost ?? '');

  if (source.adapterType === 'KEY_VALUE_INI') {
    const sId = Number(preview.profileId || 0);
    const existingRows = await queryRunner.query(
      `SELECT ID FROM ${qualified} WHERE SETUP_ID = :sId AND UPPER(KLJUC) = UPPER(:klj)`,
      { sId, klj: preview.kljuc },
      dbOpts
    );
    if (existingRows.length > 0) {
      if (opis !== null && opis !== undefined && String(opis).trim() !== '') {
        await queryRunner.execute(
          `UPDATE ${qualified} SET VREDNOST = :val, OPIS = :opis WHERE ID = :id`,
          { val: valStr, opis: String(opis), id: existingRows[0].ID },
          dbOpts
        );
      } else {
        await queryRunner.execute(
          `UPDATE ${qualified} SET VREDNOST = :val WHERE ID = :id`,
          { val: valStr, id: existingRows[0].ID },
          dbOpts
        );
      }
    } else {
      const seqName = source.seqName || `SEQ_${source.tableName}_ID`;
      const nextId = await seqService.getNextVal(seqName, { db: source.dbAlias, customAllowed: seqName, skipAudit: true });
      await queryRunner.execute(
        `INSERT INTO ${qualified} (ID, SETUP_ID, SEKCIJA, KLJUC, VREDNOST, TIP, PRIVZETO, OPIS)
         VALUES (:id, :sId, :sek, :klj, :val, 'STRING', :val, :opis)`,
        {
          id: nextId,
          sId,
          sek: preview.sekcija || 'PARAMETRI',
          klj: preview.kljuc,
          val: valStr,
          opis: String(preview.opis || '').slice(0, 480)
        },
        dbOpts
      );
    }
  } else if (source.adapterType === 'JSON_CLOB_MOBINI') {
    const pkCol = sanitizeSqlIdentifier(source.pkColumn || 'MOBILE_SETUP_ID');
    const targetCol = sanitizeSqlIdentifier(preview.clobColumn || 'MOBINI');
    const rows = await queryRunner.query(
      `SELECT ${targetCol} AS JSON_CLOB FROM ${qualified} WHERE ${pkCol} = :id`,
      { id: preview.profileId },
      dbOpts
    );
    if (rows.length === 0) {
      throw new Error(`Zapis ${pkCol}=${preview.profileId} v tabeli ${qualified} ne obstaja.`);
    }
    const parsedState = parseMobiniJson(rows[0].JSON_CLOB);
    const updatedItems = [...parsedState.items];
    const idx = updatedItems.findIndex(
      (x) => String(x.naziv || x.kljuc || '').trim().toUpperCase() === preview.kljuc.toUpperCase()
    );
    if (idx >= 0) {
      updatedItems[idx] = {
        ...updatedItems[idx],
        naziv: updatedItems[idx].naziv || preview.kljuc,
        vrednost: valStr,
        ...(opis !== null && opis !== undefined && String(opis).trim() ? { opis: String(opis).trim() } : {})
      };
    } else {
      updatedItems.push({
        naziv: preview.kljuc,
        vrednost: valStr,
        opis: String(preview.opis || '').slice(0, 300)
      });
    }
    const newJson = serializeMobiniJson(parsedState, updatedItems);
    await queryRunner.execute(
      `UPDATE ${qualified} SET ${targetCol} = :jsonVal WHERE ${pkCol} = :id`,
      { jsonVal: newJson, id: preview.profileId },
      dbOpts
    );
  } else if (source.adapterType === 'SINGLE_ROW_COLS') {
    const pkCol = sanitizeSqlIdentifier(source.pkColumn || 'ID');
    const colName = sanitizeSqlIdentifier(preview.kljuc);
    await queryRunner.execute(
      `UPDATE ${qualified} SET ${colName} = :val WHERE ${pkCol} = :id`,
      { val: valStr, id: preview.profileId },
      dbOpts
    );
  }

  await kronologijaService.logKronologija({
    osebaId: Number(osebaId || 0),
    opis: `[RosUtils INI] ${source.dbAlias}.${source.tableName} (ID=${preview.profileId}) ${preview.kljuc}: "${preview.staraVrednost}" -> "${valStr}"`,
    force: true
  }).catch(() => {});

  return {
    ok: true,
    summary: `Parameter **${preview.kljuc}** v **${source.naziv}** (ID=${preview.profileId}) posodobljen z \`${preview.staraVrednost}\` na \`${valStr}\`.`,
    preview
  };
}

/**
 * Prebere surovi JSON niz iz MOBINI / MOBINI2 CLOB stolpca za izbrani vir in ID.
 */
async function readRawMobiniJson({ sourceId, profileId = 0, clobColumn = null }) {
  const source = getSourceById(sourceId);
  if (!source || source.adapterType !== 'JSON_CLOB_MOBINI') {
    throw new Error('JSON prikaz je na voljo samo za MOBINI vire (JSON_CLOB_MOBINI).');
  }
  if (!dbManager.isDbReady()) {
    return {
      ok: true,
      dbConnected: false,
      source,
      profileId: Number(profileId || 0),
      clobColumn: clobColumn || (source.clobColumns && source.clobColumns[0]) || 'MOBINI',
      rawJson: JSON.stringify({ mobini: [] }, null, 2),
      itemCount: 0,
      warning: 'Baza ni povezana — prikazana je prazna JSON predloga.'
    };
  }

  const qualified = buildQualifiedTable(source.schemaOwner, source.tableName);
  const pkCol = sanitizeSqlIdentifier(source.pkColumn || 'MOBILE_SETUP_ID');
  const targetCols = Array.isArray(source.clobColumns) && source.clobColumns.length > 0 ? source.clobColumns : ['MOBINI'];
  const chosenCol = sanitizeSqlIdentifier(
    clobColumn && targetCols.includes(clobColumn.toUpperCase()) ? clobColumn : targetCols[0]
  );

  const rows = await queryRunner.query(
    `SELECT ${chosenCol} AS JSON_CLOB FROM ${qualified} WHERE ${pkCol} = :id`,
    { id: Number(profileId || 0) },
    { db: source.dbAlias, skipAudit: true }
  );
  if (rows.length === 0) {
    throw new Error(`Zapis ${pkCol}=${profileId} v tabeli ${qualified} ne obstaja.`);
  }

  const raw = String(rows[0].JSON_CLOB ?? '').trim();
  let formatted = raw;
  let itemCount = 0;
  if (!raw) {
    formatted = JSON.stringify({ mobini: [] }, null, 2);
  } else {
    try {
      const parsedObj = JSON.parse(raw);
      formatted = JSON.stringify(parsedObj, null, 2);
      itemCount = parseMobiniJson(raw).items.length;
    } catch (_) {
      formatted = raw;
    }
  }

  return {
    ok: true,
    dbConnected: true,
    source,
    profileId: Number(profileId || 0),
    clobColumn: chosenCol,
    rawJson: formatted,
    itemCount
  };
}

/**
 * Validira uporabnikov JSON in izračuna natančen diff (dodani, spremenjeni, odstranjeni ključi) glede na bazo.
 */
async function previewRawMobiniJson({ sourceId, profileId = 0, clobColumn = null, rawJson = '' }) {
  const txt = String(rawJson || '').trim();
  if (!txt) {
    throw new Error('JSON vsebina ne sme biti prazna.');
  }
  let parsedObj;
  try {
    parsedObj = JSON.parse(txt);
  } catch (err) {
    throw new Error(`Neveljavna JSON sintaksa: ${err.message}`);
  }

  let newItems = [];
  if (Array.isArray(parsedObj)) {
    newItems = parsedObj;
  } else if (parsedObj && typeof parsedObj === 'object') {
    const k = Object.keys(parsedObj).find((x) => x.toLowerCase() === 'mobini');
    if (!k || !Array.isArray(parsedObj[k])) {
      throw new Error('JSON objekt mora vsebovati polje "mobini": [ ... ].');
    }
    newItems = parsedObj[k];
  } else {
    throw new Error('JSON mora biti objekt {"mobini": [...]} ali seznam [...].');
  }

  const warnings = [];
  const newMap = new Map();
  const duplicates = [];

  for (let i = 0; i < newItems.length; i++) {
    const el = newItems[i];
    if (!el || typeof el !== 'object') {
      throw new Error(`Element #${i + 1} v seznamu "mobini" ni veljaven JSON objekt.`);
    }
    const name = String(el.naziv || el.kljuc || '').trim();
    if (!name) {
      throw new Error(`Element #${i + 1} v seznamu "mobini" nima polja "naziv".`);
    }
    const uKey = name.toUpperCase();
    if (newMap.has(uKey)) duplicates.push(name);
    newMap.set(uKey, {
      naziv: name,
      vrednost: String(el.vrednost ?? ''),
      opis: String(el.opis ?? '')
    });
  }

  if (duplicates.length > 0) {
    warnings.push(`Podvojeni ključi v JSON-u: ${Array.from(new Set(duplicates)).join(', ')} (blagajna upošteva zadnjega).`);
  }

  const current = await readRawMobiniJson({ sourceId, profileId, clobColumn });
  const oldItems = parseMobiniJson(current.rawJson).items;
  const oldMap = new Map();
  for (const el of oldItems) {
    const name = String(el.naziv || el.kljuc || '').trim();
    if (name) {
      oldMap.set(name.toUpperCase(), {
        naziv: name,
        vrednost: String(el.vrednost ?? ''),
        opis: String(el.opis ?? '')
      });
    }
  }

  if (current.source.tableName.toUpperCase() === 'MOBILE_SETUP' && Number(profileId) === 0) {
    warnings.push('Urejate globalni zapis MOBILE_SETUP_ID = 0 (MOBINI0), ki velja za vsa prodajna mesta!');
  }

  const added = [];
  const changed = [];
  const removed = [];

  for (const [uKey, item] of newMap.entries()) {
    if (!oldMap.has(uKey)) {
      added.push(item);
    } else {
      const old = oldMap.get(uKey);
      if (old.vrednost !== item.vrednost || old.opis !== item.opis) {
        changed.push({
          naziv: item.naziv,
          staraVrednost: old.vrednost,
          novaVrednost: item.vrednost,
          opisChanged: old.opis !== item.opis
        });
      }
    }
  }
  for (const [uKey, old] of oldMap.entries()) {
    if (!newMap.has(uKey)) {
      removed.push(old);
    }
  }

  return {
    ok: true,
    source: current.source,
    profileId: current.profileId,
    clobColumn: current.clobColumn,
    formattedJson: JSON.stringify(parsedObj, null, 2),
    totalKeys: newMap.size,
    added,
    changed,
    removed,
    warnings
  };
}

/**
 * Shrani preverjen MOBINI JSON neposredno v CLOB stolpec in zapiše povzetek v KRONOLOGIJA.
 */
async function saveRawMobiniJson({ sourceId, profileId = 0, clobColumn = null, rawJson = '', osebaId = 0 }) {
  if (!dbManager.isDbReady()) {
    throw new Error('Podatkovna baza ni povezana.');
  }
  const diff = await previewRawMobiniJson({ sourceId, profileId, clobColumn, rawJson });
  const { source } = diff;
  const qualified = buildQualifiedTable(source.schemaOwner, source.tableName);
  const pkCol = sanitizeSqlIdentifier(source.pkColumn || 'MOBILE_SETUP_ID');
  const targetCol = sanitizeSqlIdentifier(diff.clobColumn || 'MOBINI');

  await queryRunner.execute(
    `UPDATE ${qualified} SET ${targetCol} = :jsonVal WHERE ${pkCol} = :id`,
    { jsonVal: diff.formattedJson, id: diff.profileId },
    { db: source.dbAlias, skipAudit: true }
  );

  const summaryParts = [];
  if (diff.added.length) summaryParts.push(`+${diff.added.length} (${diff.added.slice(0, 4).map((x) => x.naziv).join(',')})`);
  if (diff.changed.length) summaryParts.push(`~${diff.changed.length} (${diff.changed.slice(0, 4).map((x) => x.naziv).join(',')})`);
  if (diff.removed.length) summaryParts.push(`-${diff.removed.length} (${diff.removed.slice(0, 4).map((x) => x.naziv).join(',')})`);

  await kronologijaService.logKronologija({
    osebaId: Number(osebaId || 0),
    opis: `[RosUtils MOBINI JSON] ${source.dbAlias}.${source.tableName}.${targetCol} (ID=${diff.profileId}): ${summaryParts.join(' ') || 'brez sprememb'}`,
    force: true
  }).catch(() => {});

  return {
    ok: true,
    summary: `JSON uspešno shranjen v ${source.tableName}.${targetCol} (ID=${diff.profileId}): ${summaryParts.join(', ') || 'brez vsebinskih sprememb'}.`,
    diff
  };
}

/**
 * Avtomatsko preišče izbrani DB alias za tabele *INI ali tabele s stolpcem MOBINI, ki še niso v registru.
 */
async function discoverIniTablesOnAlias(dbAlias) {
  if (!dbManager.isDbReady()) {
    throw new Error('Podatkovna baza ni povezana.');
  }
  const alias = normalizeAlias(dbAlias, 'GASTRO');
  const dialect = dbManager.getActiveDialect(alias);
  const existing = loadSourcesRegistry();
  const discovered = [];

  if (dialect.isOracle) {
    const rows = await queryRunner.query(
      `SELECT OWNER, TABLE_NAME, COLUMN_NAME, DATA_TYPE
       FROM ALL_TAB_COLUMNS
       WHERE (TABLE_NAME LIKE '%INI' OR COLUMN_NAME IN ('MOBINI', 'MOBINI2'))
         AND OWNER NOT IN ('SYS', 'SYSTEM', 'XDB', 'CTXSYS', 'MDSYS')
       ORDER BY OWNER, TABLE_NAME, COLUMN_ID`,
      {},
      { db: alias, skipAudit: true }
    );
    const grouped = new Map();
    for (const r of rows) {
      const k = `${r.OWNER}.${r.TABLE_NAME}`;
      if (!grouped.has(k)) grouped.set(k, { owner: r.OWNER, tableName: r.TABLE_NAME, cols: [] });
      grouped.get(k).cols.push({ name: r.COLUMN_NAME.toUpperCase(), type: r.DATA_TYPE });
    }
    for (const entry of grouped.values()) {
      const colNames = entry.cols.map((c) => c.name);
      let adapterType = 'SINGLE_ROW_COLS';
      let clobColumns = [];
      let pkColumn = colNames.find((c) => c.endsWith('_ID') || c === 'ID') || '';
      if (colNames.includes('KLJUC') && colNames.includes('VREDNOST')) {
        adapterType = 'KEY_VALUE_INI';
      } else if (colNames.includes('MOBINI') || colNames.includes('MOBINI2')) {
        adapterType = 'JSON_CLOB_MOBINI';
        clobColumns = colNames.filter((c) => c === 'MOBINI' || c === 'MOBINI2');
      }
      const alreadyRegistered = existing.some(
        (s) => s.dbAlias === alias && s.tableName.toUpperCase() === entry.tableName.toUpperCase() && s.adapterType === adapterType
      );
      discovered.push({
        dbAlias: alias,
        schemaOwner: entry.owner,
        tableName: entry.tableName,
        adapterType,
        pkColumn,
        clobColumns,
        columnCount: colNames.length,
        alreadyRegistered
      });
    }
  } else {
    const rows = await queryRunner.query(
      `SELECT TABLE_SCHEMA AS OWNER, TABLE_NAME, COLUMN_NAME, DATA_TYPE
       FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_NAME LIKE '%INI' OR COLUMN_NAME IN ('MOBINI', 'MOBINI2')
       ORDER BY TABLE_SCHEMA, TABLE_NAME, ORDINAL_POSITION`,
      {},
      { db: alias, skipAudit: true }
    );
    const grouped = new Map();
    for (const r of rows) {
      const k = `${r.OWNER}.${r.TABLE_NAME}`;
      if (!grouped.has(k)) grouped.set(k, { owner: r.OWNER, tableName: r.TABLE_NAME, cols: [] });
      grouped.get(k).cols.push({ name: String(r.COLUMN_NAME).toUpperCase(), type: r.DATA_TYPE });
    }
    for (const entry of grouped.values()) {
      const colNames = entry.cols.map((c) => c.name);
      let adapterType = 'SINGLE_ROW_COLS';
      let clobColumns = [];
      let pkColumn = colNames.find((c) => c.endsWith('_ID') || c === 'ID') || '';
      if (colNames.includes('KLJUC') && colNames.includes('VREDNOST')) {
        adapterType = 'KEY_VALUE_INI';
      } else if (colNames.includes('MOBINI') || colNames.includes('MOBINI2')) {
        adapterType = 'JSON_CLOB_MOBINI';
        clobColumns = colNames.filter((c) => c === 'MOBINI' || c === 'MOBINI2');
      }
      const alreadyRegistered = existing.some(
        (s) => s.dbAlias === alias && s.tableName.toUpperCase() === entry.tableName.toUpperCase() && s.adapterType === adapterType
      );
      discovered.push({
        dbAlias: alias,
        schemaOwner: entry.owner,
        tableName: entry.tableName,
        adapterType,
        pkColumn,
        clobColumns,
        columnCount: colNames.length,
        alreadyRegistered
      });
    }
  }

  return discovered;
}

// ===========================================================================
// UREJANJE FIZIČNIH POLJ TABEL MOBILE_SETUP IN MOBILE (USKLAJENO S ŠIFRANTI)
// ===========================================================================

function toNullableIntVal(val) {
  if (val === undefined || val === null || String(val).trim() === '') return null;
  const n = parseInt(String(val).trim(), 10);
  return Number.isFinite(n) ? n : null;
}

function cleanStrVal(val, maxLen = 0) {
  const s = String(val ?? '').trim();
  if (!s) return null;
  return maxLen > 0 ? s.slice(0, maxLen) : s;
}

function cleanFlagVal(val, maxLen = 1, defaultVal = null) {
  const s = String(val ?? '').trim().toUpperCase();
  if (!s) return defaultVal;
  return s.slice(0, maxLen);
}

function getMobileRecordKind(source) {
  const tbl = String(source?.tableName || '').trim().toUpperCase();
  if (tbl === 'MOBILE_SETUP') return 'MOBILE_SETUP';
  if (tbl === 'MOBILE') return 'MOBILE';
  return null;
}

function createDefaultMobileRecord(kind, nextId = 1) {
  if (kind === 'MOBILE') {
    return {
      MOBILE_ID: nextId,
      NAZIV: '',
      MOBILE_SETUP_ID: '',
      SETUP_NAZIV: '',
      POSPRINTER_ID: '',
      PRINTER_NAZIV: '',
      OPOMBA: '',
      AKTIVNOST: 'A',
      KOMANDA: ''
    };
  }
  return {
    MOBILE_SETUP_ID: nextId,
    NAZIV: '',
    TOCILNICA_ID: '',
    TOCILNICA_NAZIV: '',
    KUHINJA_ID: '',
    KUHINJA_NAZIV: '',
    TIPKE_POS_ID: '',
    TIPKE_POS_NAZIV: '',
    F_POS_ID: '',
    F_POSLOVNI_PROSTOR_ID: '',
    FISKALIZACIJA: 1,
    FIRMA: '',
    FIRMA_NAZIV: '',
    DAVCNA_ZAFURS: '',
    ZOI_LOKALNO: 'D',
    HIS_DESTINACIJA: '',
    HIS_OBRAT: '',
    NAZIVPODJETJA: '',
    NASLOVPODJETJA: '',
    DDVPODJETJA: '',
    NAZIVPRODAJNEGAMESTA: '',
    NAZIVSTREGELVASJE: '',
    NAZIVZAHVALA1: '',
    NAZIVZAHVALA2: '',
    NAZIVZAHVALA3: '',
    NAZIVZAHVALA4: '',
    CERTIFIKAT: '',
    HTSTYLENAME: '',
    HTCOLOR: '',
    VNOSPOGRINJKOV: 'N',
    OBRATPRODAJNEGAMESTA: '',
    NASLOVPRODAJNEGA: '',
    POPUST99: 'D',
    POPUSTLOJALNOST: 'N',
    KKARTICEVPLACILIH: 'D',
    POPUSTIZPIS: 'D',
    NFCPRIJAVA: 'N',
    SET_TISKALNIKOV: 1
  };
}

async function readMobileRecord({ sourceId, profileId = null, isNew = false }) {
  const source = getSourceById(sourceId);
  if (!source) throw new Error(`Vir nastavitev "${sourceId}" ne obstaja.`);
  const kind = getMobileRecordKind(source);
  if (!kind) {
    throw new Error(`Vir "${source.tableName}" ni tabela MOBILE ali MOBILE_SETUP.`);
  }
  if (!dbManager.isDbReady()) {
    return {
      ok: true,
      dbConnected: false,
      kind,
      source,
      isNew: Boolean(isNew),
      record: createDefaultMobileRecord(kind, Number(profileId || 1)),
      extraCols: { hasSetTiskalnikov: kind === 'MOBILE_SETUP', hasKomanda: kind === 'MOBILE' }
    };
  }

  const dbOpts = { db: source.dbAlias, skipAudit: true };
  const qualified = buildQualifiedTable(source.schemaOwner, source.tableName);
  const pkCol = kind === 'MOBILE' ? 'MOBILE_ID' : 'MOBILE_SETUP_ID';

  if (isNew) {
    const maxRows = await queryRunner.query(
      `SELECT COALESCE(MAX(${pkCol}), 0) AS MAXID FROM ${qualified}`,
      {},
      dbOpts
    );
    const nextId = Number(maxRows?.[0]?.MAXID || 0) + 1;
    // Preveri ali obstaja SET_TISKALNIKOV / KOMANDA v vzorčni vrstici
    const sampleRows = await queryRunner.query(
      `SELECT * FROM ${qualified} WHERE 1=0`,
      {},
      dbOpts
    ).catch(() => []);
    const probeRows = sampleRows.length ? sampleRows : await queryRunner.query(
      `SELECT * FROM ${qualified} WHERE ${pkCol} = (SELECT MIN(${pkCol}) FROM ${qualified})`,
      {},
      dbOpts
    ).catch(() => []);
    const sampleKeys = probeRows[0] ? Object.keys(probeRows[0]).map((k) => k.toUpperCase()) : [];
    return {
      ok: true,
      dbConnected: true,
      kind,
      source,
      isNew: true,
      record: createDefaultMobileRecord(kind, nextId),
      extraCols: {
        hasSetTiskalnikov: sampleKeys.length === 0 ? true : sampleKeys.includes('SET_TISKALNIKOV'),
        hasKomanda: sampleKeys.length === 0 ? true : sampleKeys.includes('KOMANDA')
      }
    };
  }

  const id = toNullableIntVal(profileId);
  if (id === null || id < 0) {
    throw new Error(`Neveljaven ID zapisa (${pkCol}).`);
  }

  if (kind === 'MOBILE') {
    const rows = await queryRunner.query(
      `SELECT
         M.*,
         MS.NAZIV AS SETUP_NAZIV,
         PP.LOKACIJA AS PRINTER_NAZIV
       FROM ${qualified} M
       LEFT JOIN MOBILE_SETUP MS ON MS.MOBILE_SETUP_ID = M.MOBILE_SETUP_ID
       LEFT JOIN POSPRINTER PP ON PP.POSPRINTER_ID = M.POSPRINTER_ID
       WHERE M.MOBILE_ID = :id`,
      { id },
      dbOpts
    );
    if (!rows.length) {
      throw new Error(`Naprava MOBILE_ID=${id} ne obstaja.`);
    }
    const r = rows[0];
    const hasKomanda = Object.prototype.hasOwnProperty.call(r, 'KOMANDA');
    return {
      ok: true,
      dbConnected: true,
      kind,
      source,
      isNew: false,
      record: {
        MOBILE_ID: r.MOBILE_ID,
        NAZIV: r.NAZIV ?? '',
        MOBILE_SETUP_ID: r.MOBILE_SETUP_ID ?? '',
        SETUP_NAZIV: r.SETUP_NAZIV ?? '',
        POSPRINTER_ID: r.POSPRINTER_ID ?? '',
        PRINTER_NAZIV: r.PRINTER_NAZIV ?? '',
        OPOMBA: r.OPOMBA ?? '',
        AKTIVNOST: r.AKTIVNOST ?? 'A',
        KOMANDA: hasKomanda ? (r.KOMANDA ?? '') : ''
      },
      extraCols: { hasKomanda }
    };
  }

  // MOBILE_SETUP
  const rows = await queryRunner.query(
    `SELECT
       MS.*,
       SM_TOC.NAZIV AS TOCILNICA_NAZIV,
       SM_KUH.NAZIV AS KUHINJA_NAZIV,
       SM_TIP.NAZIV AS TIPKE_POS_NAZIV,
       F.NAZIV AS FIRMA_NAZIV
     FROM ${qualified} MS
     LEFT JOIN STR_MESTO SM_TOC ON SM_TOC.STR_MESTO_ID = MS.TOCILNICA_ID
     LEFT JOIN STR_MESTO SM_KUH ON SM_KUH.STR_MESTO_ID = MS.KUHINJA_ID
     LEFT JOIN STR_MESTO SM_TIP ON SM_TIP.STR_MESTO_ID = MS.TIPKE_POS_ID
     LEFT JOIN FIRME F ON F.FIRMA = MS.FIRMA
     WHERE MS.MOBILE_SETUP_ID = :id`,
    { id },
    dbOpts
  );
  if (!rows.length) {
    throw new Error(`Prodajno mesto MOBILE_SETUP_ID=${id} ne obstaja.`);
  }
  const r = rows[0];
  const hasSetTiskalnikov = Object.prototype.hasOwnProperty.call(r, 'SET_TISKALNIKOV');
  const rec = createDefaultMobileRecord('MOBILE_SETUP', r.MOBILE_SETUP_ID);
  for (const k of Object.keys(rec)) {
    if (Object.prototype.hasOwnProperty.call(r, k)) {
      rec[k] = r[k] === null || r[k] === undefined ? '' : r[k];
    }
  }
  rec.MOBILE_SETUP_ID = r.MOBILE_SETUP_ID;
  rec.TOCILNICA_NAZIV = r.TOCILNICA_NAZIV ?? '';
  rec.KUHINJA_NAZIV = r.KUHINJA_NAZIV ?? '';
  rec.TIPKE_POS_NAZIV = r.TIPKE_POS_NAZIV ?? '';
  rec.FIRMA_NAZIV = r.FIRMA_NAZIV ?? '';
  if (hasSetTiskalnikov) {
    rec.SET_TISKALNIKOV = r.SET_TISKALNIKOV ?? 1;
  }

  return {
    ok: true,
    dbConnected: true,
    kind,
    source,
    isNew: false,
    record: rec,
    extraCols: { hasSetTiskalnikov }
  };
}

async function saveMobileRecord({ sourceId, origId = null, isNew = false, data = {}, osebaId = 0 }) {
  if (!dbManager.isDbReady()) {
    throw new Error('Podatkovna baza ni povezana.');
  }
  const source = getSourceById(sourceId);
  if (!source) throw new Error(`Vir nastavitev "${sourceId}" ne obstaja.`);
  const kind = getMobileRecordKind(source);
  if (!kind) throw new Error(`Vir "${source.tableName}" ni tabela MOBILE ali MOBILE_SETUP.`);

  const dbOpts = { db: source.dbAlias, skipAudit: true };
  const qualified = buildQualifiedTable(source.schemaOwner, source.tableName);
  const pkCol = kind === 'MOBILE' ? 'MOBILE_ID' : 'MOBILE_SETUP_ID';
  const payload = data && typeof data === 'object' ? data : {};

  const parsedId = toNullableIntVal(payload[pkCol]);
  const naziv = String(payload.NAZIV || '').trim();
  if (parsedId === null || parsedId < 0) {
    throw new Error(`Šifra (${pkCol}) mora biti število >= 0.`);
  }
  if (!naziv) {
    throw new Error('Polje NAZIV je obvezno.');
  }
  if (naziv.length > 80) {
    throw new Error('Polje NAZIV sme imeti največ 80 znakov.');
  }

  const parsedOrigId = isNew ? null : toNullableIntVal(origId);
  const isEdit = !isNew && parsedOrigId !== null && parsedOrigId >= 0;

  if (!isEdit || parsedOrigId !== parsedId) {
    const existing = await queryRunner.query(
      `SELECT ${pkCol} AS ID FROM ${qualified} WHERE ${pkCol} = :id`,
      { id: parsedId },
      dbOpts
    );
    if (existing.length > 0) {
      throw new Error(`Zapis ${pkCol}=${parsedId} v tabeli ${source.tableName} že obstaja.`);
    }
  }

  let beforeRow = null;
  if (isEdit) {
    const beforeRows = await queryRunner.query(
      `SELECT * FROM ${qualified} WHERE ${pkCol} = :origId`,
      { origId: parsedOrigId },
      dbOpts
    ).catch(() => []);
    beforeRow = beforeRows[0] || null;
  }

  if (kind === 'MOBILE') {
    const values = {
      MOBILE_ID: parsedId,
      NAZIV: cleanStrVal(payload.NAZIV, 80),
      MOBILE_SETUP_ID: toNullableIntVal(payload.MOBILE_SETUP_ID),
      POSPRINTER_ID: toNullableIntVal(payload.POSPRINTER_ID),
      OPOMBA: cleanStrVal(payload.OPOMBA, 200),
      AKTIVNOST: cleanFlagVal(payload.AKTIVNOST, 1, 'A')
    };
    const includeKomanda = (beforeRow && Object.prototype.hasOwnProperty.call(beforeRow, 'KOMANDA'))
      || Boolean(payload._hasKomanda);
    if (includeKomanda) {
      values.KOMANDA = cleanStrVal(payload.KOMANDA, 200);
    }

    if (isEdit) {
      const cols = Object.keys(values);
      await queryRunner.execute(
        `UPDATE ${qualified}
         SET ${cols.map((c) => `${c} = :${c}`).join(', ')}
         WHERE MOBILE_ID = :origId`,
        { ...values, origId: parsedOrigId },
        dbOpts
      );
    } else {
      const insertVals = { ...values, MOBINI: JSON.stringify({ mobini: [] }, null, 2) };
      const cols = Object.keys(insertVals);
      await queryRunner.execute(
        `INSERT INTO ${qualified} (${cols.join(', ')})
         VALUES (${cols.map((c) => `:${c}`).join(', ')})`,
        insertVals,
        dbOpts
      );
    }

    if (isEdit && typeof kronologijaService.logDetailedDiff === 'function') {
      await kronologijaService.logDetailedDiff({
        osebaId: Number(osebaId || 0),
        prefix: `[RosUtils MOBILE] EDIT #${parsedId} (${values.NAZIV})`,
        beforeRow,
        afterRow: values,
        priorityFields: ['NAZIV', 'MOBILE_SETUP_ID', 'POSPRINTER_ID', 'AKTIVNOST', 'OPOMBA', 'KOMANDA'],
        force: true
      }).catch(() => {});
    } else {
      await kronologijaService.logKronologija({
        osebaId: Number(osebaId || 0),
        opis: `[RosUtils MOBILE] ${isEdit ? 'Posodobljena' : 'Nova'} naprava #${parsedId} (${values.NAZIV})`,
        force: true
      }).catch(() => {});
    }

    return {
      ok: true,
      kind,
      id: parsedId,
      summary: `Naprava [${parsedId}] ${values.NAZIV} uspešno ${isEdit ? 'posodobljena' : 'dodana'}.`
    };
  }

  // MOBILE_SETUP
  const values = {
    MOBILE_SETUP_ID: parsedId,
    NAZIV: cleanStrVal(payload.NAZIV, 80),
    TOCILNICA_ID: toNullableIntVal(payload.TOCILNICA_ID),
    KUHINJA_ID: toNullableIntVal(payload.KUHINJA_ID),
    TIPKE_POS_ID: toNullableIntVal(payload.TIPKE_POS_ID),
    F_POS_ID: toNullableIntVal(payload.F_POS_ID) ?? 0,
    F_POSLOVNI_PROSTOR_ID: toNullableIntVal(payload.F_POSLOVNI_PROSTOR_ID) ?? 0,
    FISKALIZACIJA: toNullableIntVal(payload.FISKALIZACIJA),
    FIRMA: cleanStrVal(payload.FIRMA, 15),
    DAVCNA_ZAFURS: cleanStrVal(payload.DAVCNA_ZAFURS, 25),
    ZOI_LOKALNO: cleanFlagVal(payload.ZOI_LOKALNO, 1, null),
    HIS_DESTINACIJA: toNullableIntVal(payload.HIS_DESTINACIJA),
    HIS_OBRAT: toNullableIntVal(payload.HIS_OBRAT),
    NAZIVPODJETJA: cleanStrVal(payload.NAZIVPODJETJA, 30),
    NASLOVPODJETJA: cleanStrVal(payload.NASLOVPODJETJA, 30),
    DDVPODJETJA: cleanStrVal(payload.DDVPODJETJA, 25),
    NAZIVPRODAJNEGAMESTA: cleanStrVal(payload.NAZIVPRODAJNEGAMESTA, 30),
    NAZIVSTREGELVASJE: cleanStrVal(payload.NAZIVSTREGELVASJE, 30),
    NAZIVZAHVALA1: cleanStrVal(payload.NAZIVZAHVALA1, 30),
    NAZIVZAHVALA2: cleanStrVal(payload.NAZIVZAHVALA2, 30),
    NAZIVZAHVALA3: cleanStrVal(payload.NAZIVZAHVALA3, 30),
    NAZIVZAHVALA4: cleanStrVal(payload.NAZIVZAHVALA4, 30),
    CERTIFIKAT: cleanStrVal(payload.CERTIFIKAT, 25),
    HTSTYLENAME: cleanStrVal(payload.HTSTYLENAME, 10),
    HTCOLOR: cleanFlagVal(payload.HTCOLOR, 1, null),
    VNOSPOGRINJKOV: cleanFlagVal(payload.VNOSPOGRINJKOV, 1, null),
    OBRATPRODAJNEGAMESTA: cleanStrVal(payload.OBRATPRODAJNEGAMESTA, 30),
    NASLOVPRODAJNEGA: cleanStrVal(payload.NASLOVPRODAJNEGA, 30),
    POPUST99: cleanFlagVal(payload.POPUST99, 1, 'D'),
    POPUSTLOJALNOST: cleanFlagVal(payload.POPUSTLOJALNOST, 1, null),
    KKARTICEVPLACILIH: cleanFlagVal(payload.KKARTICEVPLACILIH, 1, null),
    POPUSTIZPIS: cleanFlagVal(payload.POPUSTIZPIS, 1, 'D'),
    NFCPRIJAVA: cleanFlagVal(payload.NFCPRIJAVA, 1, null)
  };
  const includeSetTisk = (beforeRow && Object.prototype.hasOwnProperty.call(beforeRow, 'SET_TISKALNIKOV'))
    || Boolean(payload._hasSetTiskalnikov);
  if (includeSetTisk) {
    values.SET_TISKALNIKOV = toNullableIntVal(payload.SET_TISKALNIKOV) ?? 1;
  }

  if (isEdit) {
    const cols = Object.keys(values);
    await queryRunner.execute(
      `UPDATE ${qualified}
       SET ${cols.map((c) => `${c} = :${c}`).join(', ')}
       WHERE MOBILE_SETUP_ID = :origId`,
      { ...values, origId: parsedOrigId },
      dbOpts
    );
  } else {
    const insertVals = { ...values, MOBINI: JSON.stringify({ mobini: [] }, null, 2) };
    const cols = Object.keys(insertVals);
    await queryRunner.execute(
      `INSERT INTO ${qualified} (${cols.join(', ')})
       VALUES (${cols.map((c) => `:${c}`).join(', ')})`,
      insertVals,
      dbOpts
    );
  }

  if (isEdit && typeof kronologijaService.logDetailedDiff === 'function') {
    await kronologijaService.logDetailedDiff({
      osebaId: Number(osebaId || 0),
      prefix: `[RosUtils MOBILE_SETUP] EDIT #${parsedId} (${values.NAZIV})`,
      beforeRow,
      afterRow: values,
      priorityFields: ['NAZIV', 'TOCILNICA_ID', 'KUHINJA_ID', 'TIPKE_POS_ID', 'FIRMA', 'FISKALIZACIJA'],
      force: true
    }).catch(() => {});
  } else {
    await kronologijaService.logKronologija({
      osebaId: Number(osebaId || 0),
      opis: `[RosUtils MOBILE_SETUP] ${isEdit ? 'Posodobljeno' : 'Novo'} prodajno mesto #${parsedId} (${values.NAZIV})`,
      force: true
    }).catch(() => {});
  }

  return {
    ok: true,
    kind,
    id: parsedId,
    summary: `Prodajno mesto [${parsedId}] ${values.NAZIV} uspešno ${isEdit ? 'posodobljeno' : 'dodano'}.`
  };
}

/**
 * Enotni F2 lookup za polja v MOBILE_SETUP / MOBILE (STR_MESTO, FIRME, MOBILE_SETUP, POSPRINTER).
 */
async function lookupMobileRefs({ sourceId, kind, q = '' }) {
  const source = sourceId ? getSourceById(sourceId) : null;
  const dbAlias = source?.dbAlias || 'GASTRO';
  if (!dbManager.isDbReady()) return [];
  const dbOpts = { db: dbAlias, skipAudit: true };
  const dialect = dbManager.getActiveDialect(dbAlias);
  const cv = (expr, len = 30) => (typeof dialect?.castVarchar === 'function' ? dialect.castVarchar(expr, len) : `CAST(${expr} AS VARCHAR(${len}))`);
  const cleanQ = String(q || '').trim();
  const qLike = cleanQ ? `%${cleanQ.toUpperCase()}%` : null;
  const k = String(kind || '').trim().toLowerCase();

  if (k === 'strm') {
    const sql = qLike
      ? `SELECT STR_MESTO_ID AS ID, NAZIV, COALESCE(MESTO, '') AS EXTRA
         FROM STR_MESTO
         WHERE UPPER(NAZIV) LIKE :qLike OR ${cv('STR_MESTO_ID', 30)} LIKE :qLike
         ORDER BY STR_MESTO_ID ASC`
      : `SELECT STR_MESTO_ID AS ID, NAZIV, COALESCE(MESTO, '') AS EXTRA
         FROM STR_MESTO
         ORDER BY STR_MESTO_ID ASC`;
    return (await queryRunner.query(sql, qLike ? { qLike } : {}, dbOpts)).slice(0, 150);
  }
  if (k === 'firma' || k === 'firme') {
    const sql = qLike
      ? `SELECT FIRMA AS ID, NAZIV, COALESCE(MESTO, '') AS EXTRA
         FROM FIRME
         WHERE UPPER(FIRMA) LIKE :qLike OR UPPER(NAZIV) LIKE :qLike
         ORDER BY FIRMA ASC`
      : `SELECT FIRMA AS ID, NAZIV, COALESCE(MESTO, '') AS EXTRA
         FROM FIRME
         ORDER BY FIRMA ASC`;
    return (await queryRunner.query(sql, qLike ? { qLike } : {}, dbOpts)).slice(0, 150);
  }
  if (k === 'mobile-setup') {
    const sql = qLike
      ? `SELECT MOBILE_SETUP_ID AS ID, NAZIV, COALESCE(FIRMA, '') AS EXTRA
         FROM MOBILE_SETUP
         WHERE UPPER(COALESCE(NAZIV, '')) LIKE :qLike OR ${cv('MOBILE_SETUP_ID', 30)} LIKE :qLike
         ORDER BY MOBILE_SETUP_ID ASC`
      : `SELECT MOBILE_SETUP_ID AS ID, NAZIV, COALESCE(FIRMA, '') AS EXTRA
         FROM MOBILE_SETUP
         ORDER BY MOBILE_SETUP_ID ASC`;
    return (await queryRunner.query(sql, qLike ? { qLike } : {}, dbOpts)).slice(0, 150);
  }
  if (k === 'pos-printer') {
    const sql = qLike
      ? `SELECT POSPRINTER_ID AS ID, COALESCE(LOKACIJA, '') AS NAZIV, COALESCE(OPOMBA, '') AS EXTRA
         FROM POSPRINTER
         WHERE UPPER(COALESCE(LOKACIJA, '')) LIKE :qLike OR ${cv('POSPRINTER_ID', 30)} LIKE :qLike
         ORDER BY POSPRINTER_ID ASC`
      : `SELECT POSPRINTER_ID AS ID, COALESCE(LOKACIJA, '') AS NAZIV, COALESCE(OPOMBA, '') AS EXTRA
         FROM POSPRINTER
         ORDER BY POSPRINTER_ID ASC`;
    return (await queryRunner.query(sql, qLike ? { qLike } : {}, dbOpts)).slice(0, 150);
  }
  return [];
}

module.exports = {
  listSources,
  getSourceById,
  upsertSource,
  deleteSource,
  parseMobiniJson,
  serializeMobiniJson,
  buildSlovenianSearchTokens,
  listProfilesForSource,
  readSourceParameters,
  searchSettings,
  previewParameterUpdate,
  applyParameterUpdate,
  readRawMobiniJson,
  previewRawMobiniJson,
  saveRawMobiniJson,
  discoverIniTablesOnAlias,
  readMobileRecord,
  saveMobileRecord,
  lookupMobileRefs
};
