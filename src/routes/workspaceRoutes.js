'use strict';

const express = require('express');
const rosSkupni = require('@ros/skupni');
const { listConfiguredAliases, getRoleAliases } = require('../services/multiDbService');
const { queryKronologija } = require('../services/kronologijaExplorerService');
const { listSavedQueries, saveQuery, deleteSavedQuery } = require('../services/savedQueriesService');
const {
  validateSelectOnlySql,
  executeReadOnlySelect,
  loadSqlTemplates,
  upsertSqlTemplate,
  deleteSqlTemplate,
  exportSqlTemplates,
  importSqlTemplates
} = require('../services/sqlReadOnlyService');

const router = express.Router();

router.get('/', (_req, res) => res.redirect('/kronologija'));

router.get('/kronologija', (req, res) => {
  const aliases = listConfiguredAliases();
  const roles = getRoleAliases();
  const templates = loadSqlTemplates();

  res.render('workspace/index', {
    title: 'Kronologija & Read-Only SQL Interpreter',
    activeModule: 'kronologija',
    initialTabType: req.query.mode === 'sql' ? 'sql' : 'krono',
    aliases,
    roles,
    templates,
    aiQuickPrompts: [
      'v gastru iščem vse zapise za račun št. 4679859 v datumskem obdobju: 25.11.2026 - 26.12.2026',
      'v gastru iščem vse zapise za račun št. 4679859 v datumskem obdobju: 25.11.2026 10:00 - 25.12.2026 10:20',
      'v naročilih (NAROC_KRONOLOGIJA) iščem vse podatke za "PARADIŽNIK" v datumskem obdobju: 25.11.2026 - 26.12.2026',
      'v naročilih (NAROC_KRONOLOGIJA) iščem vse podatke za "PARADIŽNIK" in oseboId: 9999',
      'v SQL interpreter odpri SQL predlogo za NAROCZ_VR za pregled postavk zahtevka'
    ]
  });
});

router.get('/sql', (_req, res) => res.redirect('/kronologija?mode=sql'));

router.post('/api/kronologija/search', async (req, res) => {
  try {
    const result = await queryKronologija(req.body || {});
    return res.json(result);
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message });
  }
});

router.post('/api/sql/execute', async (req, res) => {
  try {
    const osebaId = req.session?.user?.osebaId || req.session?.user?.id || 0;
    const result = await executeReadOnlySelect({
      sql: req.body?.sql || '',
      dbAlias: req.body?.dbAlias || 'GASTRO',
      maxRows: req.body?.maxRows || null,
      binds: req.body?.binds || {},
      paramTypes: req.body?.paramTypes || {},
      osebaId
    });
    return res.json(result);
  } catch (err) {
    return res.status(err.statusCode || 400).json({
      ok: false,
      code: err.code || 'SQL_ERROR',
      parameters: err.parameters || undefined,
      error: err.message
    });
  }
});

router.post('/api/sql/validate', (req, res) => {
  const check = validateSelectOnlySql(req.body?.sql || '');
  return res.status(check.ok ? 200 : 403).json(check);
});

router.get('/api/templates', (_req, res) => {
  res.json({ ok: true, templates: loadSqlTemplates() });
});

router.post('/api/templates/save', (req, res) => {
  try {
    const saved = upsertSqlTemplate(req.body || {});
    return res.json({ ok: true, template: saved, templates: loadSqlTemplates() });
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message });
  }
});

router.post('/api/templates/delete', (req, res) => {
  try {
    const removed = deleteSqlTemplate(req.body?.id);
    return res.json({ ok: true, removed, templates: loadSqlTemplates() });
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message });
  }
});

router.get('/api/templates/export', (req, res) => {
  try {
    const scope = String(req.query.scope || 'custom').toLowerCase() === 'all' ? 'all' : 'custom';
    const data = exportSqlTemplates({ scope });
    const filename = scope === 'all' ? 'sqlTemplates_vse.json' : 'sqlTemplates_lokalne.json';
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(JSON.stringify(data, null, 2));
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

router.post('/api/templates/import', (req, res) => {
  try {
    const payload = req.body?.payload || req.body;
    const result = importSqlTemplates(payload);
    return res.json({ ok: true, ...result, templates: loadSqlTemplates() });
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message });
  }
});

router.get('/api/saved-queries', async (req, res) => {
  try {
    const osebaId = req.session?.user?.osebaId || req.session?.user?.id || 0;
    const data = await listSavedQueries({
      osebaId,
      tip: req.query.tip || '',
      search: req.query.q || ''
    });
    return res.json({ ok: true, ...data });
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message });
  }
});

router.post('/api/saved-queries/save', async (req, res) => {
  try {
    const body = req.body || {};
    if (body.tip !== 'KRONOLOGIJA') {
      const check = validateSelectOnlySql(body.sqlText || '');
      if (!check.ok) return res.status(403).json({ ok: false, error: check.error });
    }
    const osebaId = req.session?.user?.osebaId || req.session?.user?.id || 0;
    const out = await saveQuery({
      id: body.id || null,
      osebaId,
      javno: body.javno !== false,
      tip: body.tip || 'SQL_SELECT',
      naziv: body.naziv,
      opis: body.opis || '',
      sqlText: body.sqlText,
      dbAlias: body.dbAlias || 'GASTRO'
    });
    return res.json({ ok: true, ...out });
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message });
  }
});

router.post('/api/saved-queries/delete', async (req, res) => {
  try {
    const osebaId = req.session?.user?.osebaId || req.session?.user?.id || 0;
    const isAdmin = Boolean(req.session?.isAdmin || req.session?.user?.isAdmin);
    const out = await deleteSavedQuery({ id: req.body?.id, osebaId, isAdmin });
    return res.json(out);
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message });
  }
});

router.post('/api/export-rows', async (req, res) => {
  try {
    const format = String(req.body?.format || 'csv').toLowerCase();
    const filenameBase = String(req.body?.filename || 'izvoz_podatkov').replace(/[^a-zA-Z0-9_-]/g, '_');
    const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
    const colKeys = rows.length > 0 ? Object.keys(rows[0]) : [];
    const columns = colKeys.map((k) => ({ key: k, header: k }));

    if (format === 'xlsx' && rosSkupni.exportService?.sendXlsx) {
      return await rosSkupni.exportService.sendXlsx(res, {
        filename: `${filenameBase}.xlsx`,
        sheetName: 'Rezultati',
        columns,
        rows
      });
    }
    if (rosSkupni.exportService?.sendCsvWin1250) {
      return rosSkupni.exportService.sendCsvWin1250(res, {
        filename: `${filenameBase}.csv`,
        columns,
        rows
      });
    }
    const iconv = require('iconv-lite');
    const lines = [
      colKeys.join(';'),
      ...rows.map((r) => colKeys.map((k) => `"${String(r[k] ?? '').replace(/"/g, '""')}"`).join(';'))
    ].join('\r\n');
    res.setHeader('Content-Type', 'text/csv; charset=windows-1250');
    res.setHeader('Content-Disposition', `attachment; filename="${filenameBase}.csv"`);
    return res.send(iconv.encode(lines, 'win1250'));
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

module.exports = router;
