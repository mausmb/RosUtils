'use strict';

const express = require('express');
const rosSkupni = require('@ros/skupni');
const { listConfiguredAliases } = require('../services/multiDbService');
const {
  listSources,
  getSourceById,
  upsertSource,
  deleteSource,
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
} = require('../services/iniSourcesService');

const router = express.Router();

router.get('/', (req, res) => {
  const sources = listSources({ onlyActive: false });
  const aliases = listConfiguredAliases();
  res.render('nastavitve/index', {
    title: 'Nastavitve (*INI in MOBINI)',
    activeModule: 'nastavitve',
    sources,
    aliases,
    aiQuickPrompts: [
      'Pokaži mi parametre za cenike',
      'cena2',
      'Kateri parametri v Kasi urejajo davčno potrjevanje FURS in popuste?',
      'Pokaži parametre za obdelavo zahtevkov in odstopanje polnjenja v Naročilih'
    ]
  });
});

router.get('/api/sources', (_req, res) => {
  res.json({ ok: true, sources: listSources({ onlyActive: false }) });
});

router.get('/api/profiles', async (req, res) => {
  try {
    const sourceId = String(req.query.sourceId || '');
    if (!sourceId || sourceId === 'ALL') {
      return res.json({ ok: true, profiles: [{ id: 0, label: 'Vsi profili' }] });
    }
    const src = getSourceById(sourceId);
    if (!src) return res.status(404).json({ ok: false, error: 'Vir ne obstaja.' });
    const profiles = await listProfilesForSource(src);
    return res.json({ ok: true, source: src, profiles });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

router.get('/api/parameters', async (req, res) => {
  try {
    const sourceId = String(req.query.sourceId || 'ALL').trim();
    const podrocje = String(req.query.podrocje || '').trim();
    const q = String(req.query.q || '').trim();
    const profileId = req.query.profileId !== undefined && req.query.profileId !== '' ? Number(req.query.profileId) : null;
    const clobColumn = req.query.clobColumn ? String(req.query.clobColumn) : null;

    if (q || sourceId === 'ALL') {
      const searchRes = await searchSettings({
        queryText: q,
        sourceId,
        podrocje,
        profileId,
        clobColumn,
        limit: 600
      });
      return res.json({ ok: true, ...searchRes });
    }

    const src = getSourceById(sourceId);
    if (!src) return res.status(404).json({ ok: false, error: 'Izbrani vir nastavitev ne obstaja.' });
    const singleRes = await readSourceParameters(src, { profileId, clobColumn, includeCatalogUnset: true });
    return res.json({
      ok: true,
      totalFound: singleRes.items.length,
      items: singleRes.items,
      profileId: singleRes.profileId,
      warnings: singleRes.dbWarning ? [singleRes.dbWarning] : []
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

router.post('/api/parameter/preview', async (req, res) => {
  try {
    const preview = await previewParameterUpdate(req.body || {});
    return res.json({ ok: true, preview });
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message });
  }
});

router.post('/api/parameter/update', async (req, res) => {
  try {
    const osebaId = req.session?.user?.osebaId || req.session?.user?.id || 0;
    const result = await applyParameterUpdate({ ...(req.body || {}), osebaId });
    return res.json(result);
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message });
  }
});

router.get('/api/mobini-json', async (req, res) => {
  try {
    const result = await readRawMobiniJson({
      sourceId: req.query.sourceId,
      profileId: req.query.profileId !== undefined && req.query.profileId !== '' ? Number(req.query.profileId) : 0,
      clobColumn: req.query.clobColumn || null
    });
    return res.json(result);
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message });
  }
});

router.post('/api/mobini-json/preview', async (req, res) => {
  try {
    const result = await previewRawMobiniJson(req.body || {});
    return res.json(result);
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message });
  }
});

router.post('/api/mobini-json/save', async (req, res) => {
  try {
    const osebaId = req.session?.user?.osebaId || req.session?.user?.id || 0;
    const result = await saveRawMobiniJson({ ...(req.body || {}), osebaId });
    return res.json(result);
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message });
  }
});

router.get('/api/mobile-record', async (req, res) => {
  try {
    const result = await readMobileRecord({
      sourceId: req.query.sourceId,
      profileId: req.query.profileId !== undefined && req.query.profileId !== '' ? Number(req.query.profileId) : null,
      isNew: req.query.isNew === '1'
    });
    return res.json(result);
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message });
  }
});

router.post('/api/mobile-record/save', async (req, res) => {
  try {
    const osebaId = req.session?.user?.osebaId || req.session?.user?.id || 0;
    const result = await saveMobileRecord({ ...(req.body || {}), osebaId });
    return res.json(result);
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message });
  }
});

router.get('/api/mobile-lookup', async (req, res) => {
  try {
    const items = await lookupMobileRefs({
      sourceId: req.query.sourceId,
      kind: req.query.kind,
      q: req.query.q || ''
    });
    return res.json({ ok: true, items });
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message, items: [] });
  }
});

router.post('/api/sources/save', (req, res) => {
  try {
    const entry = upsertSource(req.body || {});
    return res.json({ ok: true, source: entry, sources: listSources({ onlyActive: false }) });
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message });
  }
});

router.post('/api/sources/delete', (req, res) => {
  try {
    const removed = deleteSource(req.body?.id);
    return res.json({ ok: true, removed, sources: listSources({ onlyActive: false }) });
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message });
  }
});

router.post('/api/sources/discover', async (req, res) => {
  try {
    const alias = String(req.body?.dbAlias || 'GASTRO');
    const tables = await discoverIniTablesOnAlias(alias);
    return res.json({ ok: true, dbAlias: alias, tables });
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message });
  }
});

router.post('/api/export', async (req, res) => {
  try {
    const format = String(req.body?.format || 'csv').toLowerCase();
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    const columns = [
      { key: 'sourceNaziv', header: 'Vir' },
      { key: 'dbAlias', header: 'DB User' },
      { key: 'sekcija', header: 'Sekcija' },
      { key: 'kljuc', header: 'Ključ' },
      { key: 'vrednost', header: 'Vrednost' },
      { key: 'privzeto', header: 'Privzeto' },
      { key: 'efektivniSloj', header: 'Sloj' },
      { key: 'opis', header: 'Opis' }
    ];
    if (format === 'xlsx' && rosSkupni.exportService?.sendXlsx) {
      return await rosSkupni.exportService.sendXlsx(res, {
        filename: 'nastavitve_ini.xlsx',
        sheetName: 'Nastavitve',
        columns,
        rows: items
      });
    }
    if (rosSkupni.exportService?.sendCsvWin1250) {
      return rosSkupni.exportService.sendCsvWin1250(res, {
        filename: 'nastavitve_ini.csv',
        columns,
        rows: items
      });
    }
    const iconv = require('iconv-lite');
    const lines = [
      columns.map((c) => c.header).join(';'),
      ...items.map((r) => columns.map((c) => `"${String(r[c.key] ?? '').replace(/"/g, '""')}"`).join(';'))
    ].join('\r\n');
    res.setHeader('Content-Type', 'text/csv; charset=windows-1250');
    res.setHeader('Content-Disposition', 'attachment; filename="nastavitve_ini.csv"');
    return res.send(iconv.encode(lines, 'win1250'));
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

module.exports = router;
