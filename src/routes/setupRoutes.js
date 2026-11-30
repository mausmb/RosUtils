'use strict';

const fs = require('fs');
const express = require('express');
const bcrypt = require('bcryptjs');
const { localConfig, dbManager } = require('@ros/core');
const { initRosUtilsConfig, getEffectiveRosUtilsConfig } = require('../config/bootConfig');
const { listConfiguredAliases, inspectDatabaseMetadata, normalizeAlias } = require('../services/multiDbService');
const { resetSavedQueriesCache } = require('../services/savedQueriesService');

const router = express.Router();

function maskApiKey(key) {
  const s = String(key || '').trim();
  if (!s) return '';
  if (s.length <= 10) return '••••••••';
  return `${s.slice(0, 4)}••••••••${s.slice(-4)}`;
}

router.get('/', async (req, res) => {
  // Vedno preberi svež config.json iz diska (tudi ob ročnem urejanju v Beležnici!)
  localConfig.loadConfig(true);
  if (!dbManager.isDbReady() && localConfig.isConfigured()) {
    await dbManager.initPools(true).catch(() => {});
  }

  const effCfg = getEffectiveRosUtilsConfig();
  const tnsAliases = localConfig.parseTnsNames(effCfg.oracle?.tnsAdmin || '');
  const aliases = listConfiguredAliases();

  res.render('setup/index', {
    title: 'Setup — Povezave, Prijava in Gemini API',
    cfg: effCfg,
    maskedGeminiKey: maskApiKey(effCfg.geminiApiKey),
    envKeyPresent: Boolean(process.env.GEMINI_API_KEY),
    tnsAliases,
    aliases,
    dbReady: dbManager.isDbReady(),
    lastDbError: dbManager.getLastDbError(),
    okMsg: req.query.ok || '',
    errMsg: req.query.err || ''
  });
});

router.post('/reload-config', async (_req, res) => {
  try {
    initRosUtilsConfig();
    localConfig.loadConfig(true);
    await dbManager.initPools(true);
    return res.redirect('/setup?ok=' + encodeURIComponent('Datoteka config.json je bila ponovno prebrana in povezave so vzpostavljene.'));
  } catch (err) {
    return res.redirect('/setup?err=' + encodeURIComponent(`Napaka pri ponovnem priklopu iz config.json: ${err.message}`));
  }
});

router.post('/save-general', async (req, res) => {
  try {
    const existing = localConfig.loadConfig(true);
    const body = req.body || {};

    const rawGlobalMsPass = String(body.mssqlGlobalPassword || '');
    const nextMssql = {
      ...(existing.mssql || {}),
      host: String(body.mssqlGlobalHost || existing.mssql?.host || 'localhost').trim(),
      port: Number(body.mssqlGlobalPort || existing.mssql?.port || 1433),
      user: String(body.mssqlGlobalUser ?? existing.mssql?.user ?? '').trim(),
      password:
        rawGlobalMsPass && rawGlobalMsPass !== '********'
          ? localConfig.encryptSecret(rawGlobalMsPass)
          : (existing.mssql?.password || ''),
      encrypt: body.mssqlEncrypt === 'on' || body.mssqlEncrypt === '1',
      trustServerCertificate: body.mssqlTrustCert !== '0'
    };

    const patch = {
      dbType: String(body.dbType || existing.dbType || 'ORACLE').toUpperCase() === 'MSSQL' ? 'MSSQL' : 'ORACLE',
      primaryDataDbAlias: normalizeAlias(body.primaryDataDbAlias, 'GASTRO'),
      savedQueriesDbAlias: normalizeAlias(body.savedQueriesDbAlias, 'GASTRO'),
      authDbAlias: normalizeAlias(body.authDbAlias, 'GASTRO'),
      geminiModel: String(body.geminiModel || existing.geminiModel || 'gemini-3.8-flash').trim(),
      aiAssistantEnabled: body.aiAssistantEnabled === 'on' || body.aiAssistantEnabled === '1' || body.aiAssistantEnabled === 'true',
      sqlMaxRowsDefault: Math.min(5000, Math.max(10, Number(body.sqlMaxRowsDefault || 500))),
      idleShutdownMin: Math.max(0, Number(body.idleShutdownMin ?? 120)),
      oracle: {
        ...(existing.oracle || {}),
        clientMode: body.oracleClientMode || existing.oracle?.clientMode || '64bit',
        clientPath64: String(body.oracleClientPath64 || existing.oracle?.clientPath64 || '').trim(),
        clientPath32: String(body.oracleClientPath32 || existing.oracle?.clientPath32 || '').trim(),
        tnsAdmin: String(body.oracleTnsAdmin || existing.oracle?.tnsAdmin || '').trim(),
        host: String(body.oracleHost ?? existing.oracle?.host ?? '').trim(),
        port: Number(body.oraclePort || existing.oracle?.port || 1521),
        serviceName: String(body.oracleServiceName ?? existing.oracle?.serviceName ?? '').trim(),
        connectBy: String(body.oracleConnectBy || existing.oracle?.connectBy || 'SERVICE_NAME').toUpperCase() === 'SID' ? 'SID' : 'SERVICE_NAME'
      },
      mssql: nextMssql
    };

    const rawApiKey = String(body.geminiApiKey || '').trim();
    if (rawApiKey && !rawApiKey.includes('••••') && rawApiKey !== '********') {
      patch.geminiApiKey = localConfig.encryptSecret(rawApiKey);
    } else if (body.clearGeminiApiKey === '1') {
      patch.geminiApiKey = '';
    }

    if (body.allowedModelsCsv) {
      const models = String(body.allowedModelsCsv)
        .split(',')
        .map((m) => m.trim())
        .filter(Boolean);
      if (models.length > 0) patch.geminiAllowedModels = models;
    }

    localConfig.saveConfig(patch);
    resetSavedQueriesCache();
    initRosUtilsConfig();
    if (localConfig.isConfigured()) {
      await dbManager.initPools(true).catch(() => {});
    }

    return res.redirect('/setup?ok=' + encodeURIComponent('Splošne nastavitve, Oracle / MS SQL parametri in Gemini model so shranjeni.'));
  } catch (err) {
    return res.redirect('/setup?err=' + encodeURIComponent(err.message));
  }
});

router.post('/save-connection', async (req, res) => {
  try {
    const existing = localConfig.loadConfig(true);
    const body = req.body || {};
    const alias = normalizeAlias(body.alias, '');
    if (!alias) throw new Error('Vnesite ime povezave (npr. GASTRO, DBFAKT, MSSQL_KASA).');

    const prevConn = existing.connections?.[alias] || {};
    const sameAs = body.sameAs ? normalizeAlias(body.sameAs, '') : '';
    const connDbTypeRaw = String(body.connDbType || '').trim().toUpperCase();
    const connDbType = ['ORACLE', 'MSSQL'].includes(connDbTypeRaw) ? connDbTypeRaw : '';

    const newOraPass = String(body.password || '');
    const newMsPass = String(body.mssqlPassword || '');

    const updatedConn = {
      dbType: connDbType,
      sameAs: sameAs === alias ? '' : sameAs,
      connectString: String(body.connectString ?? prevConn.connectString ?? '').trim(),
      user: String(body.user ?? prevConn.user ?? '').trim(),
      password:
        newOraPass && newOraPass !== '********'
          ? localConfig.encryptSecret(newOraPass)
          : (prevConn.password || ''),
      host: String(body.host ?? prevConn.host ?? 'localhost').trim(),
      port: Number(body.port || prevConn.port || 1433),
      database: String(body.database ?? prevConn.database ?? '').trim(),
      mssqlUser: String(body.mssqlUser ?? prevConn.mssqlUser ?? '').trim(),
      mssqlPassword:
        newMsPass && newMsPass !== '********'
          ? localConfig.encryptSecret(newMsPass)
          : (prevConn.mssqlPassword || ''),
      poolMin: Number(body.poolMin || 1),
      poolMax: Number(body.poolMax || 8)
    };

    const nextConnections = { ...(existing.connections || {}), [alias]: updatedConn };
    localConfig.saveConfig({ connections: nextConnections });
    initRosUtilsConfig();

    try {
      await dbManager.initPools(true);
      return res.redirect('/setup?ok=' + encodeURIComponent(`Povezava ${alias} je shranjena in uspešno povezana.`));
    } catch (poolErr) {
      return res.redirect('/setup?err=' + encodeURIComponent(`Povezava ${alias} je shranjena, vendar priklop ni uspel: ${poolErr.message}`));
    }
  } catch (err) {
    return res.redirect('/setup?err=' + encodeURIComponent(err.message));
  }
});

router.post('/delete-connection', async (req, res) => {
  try {
    const alias = normalizeAlias(req.body?.alias, '');
    if (['GASTRO', 'DBRECEPC', 'DBFAKT', 'DBGKSK'].includes(alias)) {
      throw new Error(`Standardnega aliasa ${alias} ni mogoče izbrisati (lahko ga nastavite na sameAs).`);
    }
    const cfgPath = localConfig.CONFIG_PATH;
    if (fs.existsSync(cfgPath)) {
      const diskObj = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      if (diskObj.connections) delete diskObj.connections[alias];
      fs.writeFileSync(cfgPath, JSON.stringify(diskObj, null, 2), 'utf8');
    }
    localConfig.loadConfig(true);
    await dbManager.initPools(true).catch(() => {});
    return res.redirect('/setup?ok=' + encodeURIComponent(`Dodatna povezava ${alias} odstranjena.`));
  } catch (err) {
    return res.redirect('/setup?err=' + encodeURIComponent(err.message));
  }
});

router.post('/test-connection', async (req, res) => {
  try {
    // Vedno osveži config.json iz diska (če je uporabnik ročno uredil geslo v config.json!)
    const cfg = localConfig.loadConfig(true);
    const body = req.body || {};
    const alias = normalizeAlias(body.alias, 'GASTRO');

    // Če ima kartica izbran sameAs (npr. DBRECEPC -> GASTRO), preizkusi ciljno povezavo!
    const requestedSameAs = body.sameAs !== undefined ? String(body.sameAs || '').trim().toUpperCase() : (cfg.connections?.[alias]?.sameAs || '');
    if (requestedSameAs && requestedSameAs !== alias) {
      const targetRes = await dbManager.testConnectionConfig(cfg, requestedSameAs);
      return res.json({
        ok: true,
        alias,
        viaSameAs: requestedSameAs,
        result: targetRes
      });
    }

    const prev = cfg.connections?.[alias] || {};
    const connDbTypeRaw = String(body.connDbType ?? prev.dbType ?? '').trim().toUpperCase();
    const effDbType = ['ORACLE', 'MSSQL'].includes(connDbTypeRaw)
      ? connDbTypeRaw
      : (String(body.dbType || cfg.dbType || 'ORACLE').toUpperCase() === 'MSSQL' ? 'MSSQL' : 'ORACLE');

    const typedOraPass = String(body.password || '');
    const plainPassword =
      typedOraPass && typedOraPass !== '********'
        ? typedOraPass
        : (prev.plainPassword || '');

    const typedMsPass = String(body.mssqlPassword || '');
    const plainMssqlPassword =
      typedMsPass && typedMsPass !== '********'
        ? typedMsPass
        : (prev.plainMssqlPassword || cfg.mssql?.plainPassword || plainPassword || '');

    const testCfg = {
      ...cfg,
      dbType: effDbType,
      connections: {
        ...cfg.connections,
        [alias]: {
          ...prev,
          dbType: effDbType,
          sameAs: '',
          connectString: String(body.connectString ?? prev.connectString ?? '').trim(),
          user: String(body.user ?? prev.user ?? '').trim(),
          plainPassword,
          host: String(body.host ?? prev.host ?? cfg.mssql?.host ?? 'localhost').trim(),
          port: Number(body.port || prev.port || cfg.mssql?.port || 1433),
          database: String(body.database ?? prev.database ?? '').trim(),
          mssqlUser: String(body.mssqlUser ?? prev.mssqlUser ?? cfg.mssql?.user ?? '').trim(),
          plainMssqlPassword
        }
      }
    };

    const testRes = await dbManager.testConnectionConfig(testCfg, alias);

    // Če baza še ni bila povezana v glavnem procesu, poskusi samodejno vzpostaviti poole
    if (!dbManager.isDbReady() && localConfig.isConfigured()) {
      await dbManager.initPools(true).catch(() => {});
    }

    return res.json({ ok: true, alias, dbType: effDbType, result: testRes });
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message });
  }
});

router.post('/save-local-admin', async (req, res) => {
  try {
    const existing = localConfig.loadConfig(true);
    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');
    const naziv = String(req.body?.naziv || username).trim();
    const defaultOsebaId = Number(req.body?.defaultOsebaId ?? 9999);

    if (!username) throw new Error('Uporabniško ime servisnega računa je obvezno.');

    const list = Array.isArray(existing.auth?.localAdmins) ? [...existing.auth.localAdmins] : [];
    const idx = list.findIndex((a) => String(a.username || '').toLowerCase() === username.toLowerCase());

    if (!password && idx < 0) {
      throw new Error('Pri dodajanju novega lokalnega skrbnika vnesite geslo.');
    }

    const passwordHash = password
      ? await bcrypt.hash(password.normalize('NFKC'), 11)
      : list[idx].passwordHash;

    const entry = { username, passwordHash, naziv, defaultOsebaId };
    if (idx >= 0) list[idx] = entry;
    else list.push(entry);

    const authPatch = { ...(existing.auth || {}), localAdmins: list };
    if (username.toLowerCase() === 'admin' && passwordHash) {
      authPatch.adminSetupPasswordHash = passwordHash;
    }

    localConfig.saveConfig({ auth: authPatch });
    return res.redirect('/setup?ok=' + encodeURIComponent(`Lokalni servisni skrbnik "${username}" je shranjen v config.json (BCrypt NFKC).`));
  } catch (err) {
    return res.redirect('/setup?err=' + encodeURIComponent(err.message));
  }
});

router.post('/delete-local-admin', (req, res) => {
  try {
    const username = String(req.body?.username || '').trim().toLowerCase();
    const cfgPath = localConfig.CONFIG_PATH;
    if (fs.existsSync(cfgPath)) {
      const diskObj = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      if (Array.isArray(diskObj.auth?.localAdmins)) {
        diskObj.auth.localAdmins = diskObj.auth.localAdmins.filter(
          (a) => String(a.username || '').toLowerCase() !== username
        );
        fs.writeFileSync(cfgPath, JSON.stringify(diskObj, null, 2), 'utf8');
        localConfig.loadConfig(true);
      }
    }
    return res.redirect('/setup?ok=' + encodeURIComponent('Lokalni skrbnik odstranjen.'));
  } catch (err) {
    return res.redirect('/setup?err=' + encodeURIComponent(err.message));
  }
});

module.exports = router;
