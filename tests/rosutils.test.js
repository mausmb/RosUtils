'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const bcrypt = require('bcryptjs');

const { dbManager, localConfig, authService } = require('@ros/core');
const { initRosUtilsConfig } = require('../src/config/bootConfig');
const {
  extractSqlParameters,
  prepareSqlAndBinds,
  validateSelectOnlySql,
  executeReadOnlySelect,
  loadSqlTemplates,
  upsertSqlTemplate,
  deleteSqlTemplate,
  exportSqlTemplates,
  importSqlTemplates,
  CUSTOM_TEMPLATES_FILE
} = require('../src/services/sqlReadOnlyService');
const {
  parseFlexibleDateTime,
  queryKronologija
} = require('../src/services/kronologijaExplorerService');
const {
  parseMobiniJson,
  serializeMobiniJson,
  searchSettings,
  previewParameterUpdate,
  applyParameterUpdate,
  previewRawMobiniJson,
  saveRawMobiniJson,
  listSources,
  readMobileRecord,
  saveMobileRecord
} = require('../src/services/iniSourcesService');
const {
  listSavedQueries,
  saveQuery,
  deleteSavedQuery,
  resetSavedQueriesCache
} = require('../src/services/savedQueriesService');
const { createRosUtilsTools } = require('../src/services/aiToolsRegistry');
const { createApp } = require('../src/app');

// 1. Testi strogega Read-Only SQL Interpreterja (Samo SELECT!)
test('1. sqlReadOnlyService: dovoli čiste SELECT in CTE poizvedbe ter nize s besedo DELETE', () => {
  const valid1 = validateSelectOnlySql('SELECT * FROM NAROCZ_VR WHERE NAROCZ_ID = 1050 ORDER BY POZICIJA');
  assert.equal(valid1.ok, true);

  const valid2 = validateSelectOnlySql(`
    -- komentar z besedo DROP TABLE
    WITH zadnji AS (SELECT NAROCZ_ID FROM NAROCZ_GL)
    SELECT * FROM KRONOLOGIJA WHERE OPIS_OPERACIJE LIKE '%DELETE%' AND KRONOLOG_AI > 10;
  `);
  assert.equal(valid2.ok, true);

  // Zaznava parametrov, avtomatska določitev tipa (INT, DATE, DATETIME, STRING, INT_LIST) in vezava
  const params = extractSqlParameters(
    "SELECT * FROM RACGLAVA WHERE RACUN_ID=:racun_id AND DATUM_URA >= :datum_ura_od AND NAZIV LIKE :iskanje AND OBRAT_ID IN (:obrati) AND OPOMBA <> '12:30:00'"
  );
  assert.deepEqual(
    params.map((p) => ({ name: p.name, type: p.inferredType })),
    [
      { name: 'racun_id', type: 'INT' },
      { name: 'datum_ura_od', type: 'DATETIME' },
      { name: 'iskanje', type: 'STRING' },
      { name: 'obrati', type: 'INT_LIST' }
    ]
  );

  const prep = prepareSqlAndBinds(
    'SELECT * FROM RACGLAVA WHERE RACUN_ID = :racun_id AND OBRAT_ID IN (:obrati)',
    { racun_id: '4679859', obrati: '1, 2, 5' },
    { racun_id: 'INT', obrati: 'INT_LIST' }
  );
  assert.equal(prep.binds.racun_id, 4679859);
  assert.equal(prep.binds.obrati_0, 1);
  assert.equal(prep.binds.obrati_2, 5);
  assert.ok(prep.sql.includes('IN (:obrati_0, :obrati_1, :obrati_2)'));
});

test('2. sqlReadOnlyService: strogo blokira DELETE, UPDATE, INSERT, DROP, EXEC, FOR UPDATE, SELECT INTO in več stavkov', () => {
  const badStatements = [
    'DELETE FROM NAROCZ_VR WHERE NAROCZ_ID = 1',
    'UPDATE NAROCILAINI SET VREDNOST = \'1\'',
    'INSERT INTO KRONOLOGIJA VALUES (1, 1, 1, SYSDATE, 1, \'x\')',
    'DROP TABLE ROSUTIL_SQL',
    'TRUNCATE TABLE KRONOLOGIJA',
    'EXEC sp_who2',
    'BEGIN NULL; END;',
    'SELECT * FROM NAROCZ_VR; DELETE FROM NAROCZ_VR',
    'SELECT * FROM NAROCZ_VR FOR UPDATE',
    'SELECT * INTO kopija_tabele FROM NAROCZ_VR',
    'SELECT DBMS_LOCK.SLEEP(5) FROM DUAL'
  ];

  for (const sql of badStatements) {
    const res = validateSelectOnlySql(sql);
    assert.equal(res.ok, false, `Pričakovana blokada za: ${sql}`);
  }
});

// 2. Testi fleksibilnega razčlenjevanja slovenskih datumov in ur za KRONOLOGIJO
test('3. kronologijaExplorerService: razčleni slovenske datume z in brez ure (primeri 1–4)', () => {
  const dStart = parseFlexibleDateTime('25.11.2026', { isEnd: false });
  assert.equal(dStart.getFullYear(), 2026);
  assert.equal(dStart.getMonth(), 10);
  assert.equal(dStart.getDate(), 25);
  assert.equal(dStart.getHours(), 0);
  assert.equal(dStart.getMinutes(), 0);

  const dEnd = parseFlexibleDateTime('26.12.2026', { isEnd: true });
  assert.equal(dEnd.getHours(), 23);
  assert.equal(dEnd.getMinutes(), 59);
  assert.equal(dEnd.getSeconds(), 59);

  const dWithTimeOd = parseFlexibleDateTime('25.11.2026 10:00', { isEnd: false });
  assert.equal(dWithTimeOd.getHours(), 10);
  assert.equal(dWithTimeOd.getMinutes(), 0);
  assert.equal(dWithTimeOd.getSeconds(), 0);

  const dWithTimeDo = parseFlexibleDateTime('25.12.2026 10:20', { isEnd: true });
  assert.equal(dWithTimeDo.getHours(), 10);
  assert.equal(dWithTimeDo.getMinutes(), 20);
  assert.equal(dWithTimeDo.getSeconds(), 59);
});

// 3. Testi iskanja in 3-stopenjskega dedovanja v Nastavitvah (*INI in MOBINI)
test('4. iniSourcesService: iskanje "cenike" in "cena2" ter varna posodobitev MOBINI JSON CLOB-a', async () => {
  initRosUtilsConfig();
  assert.ok(listSources().length >= 6);

  // Primer 1: "cenike" (sklanjatev -> koren "cenik")
  const cenikiRes = await searchSettings({ queryText: 'cenike', sourceId: 'ALL' });
  assert.ok(cenikiRes.totalFound > 5, 'Mora najti parametre za cenike po ključu in opisu');
  assert.ok(
    cenikiRes.items.some((x) => x.kljuc === 'ModelCeniki' || x.kljuc === 'CENIKLOKALNO'),
    'Mora vsebovati ModelCeniki ali CENIKLOKALNO'
  );

  // Primer 2: "cena2"
  const cena2Res = await searchSettings({ queryText: 'cena2', sourceId: 'ALL' });
  assert.ok(cena2Res.items.some((x) => x.kljuc === 'CENA2VIKEND'));
  assert.ok(cena2Res.items.some((x) => x.kljuc === 'CENA2PREKLOPOFF'));

  // Razčlenjevanje in posodabljanje MOBINI JSON formata
  const rawMobini = JSON.stringify({
    mobini: [
      { naziv: 'CENA2VIKEND', vrednost: 'N', opis: 'Stari opis' },
      { naziv: 'FISKALNOENAKO', vrednost: 'D', opis: '' }
    ]
  });
  const parsed = parseMobiniJson(rawMobini);
  assert.equal(parsed.items.length, 2);
  parsed.items[0].vrednost = 'D';
  const serialized = serializeMobiniJson(parsed, parsed.items);
  const reparsed = JSON.parse(serialized);
  assert.equal(reparsed.mobini[0].vrednost, 'D');
  assert.equal(reparsed.mobini[1].naziv, 'FISKALNOENAKO');
});

// 4. End-to-End integracijski test z Mock DB adapterjem (Kronologija, MOBINI update, ROSUTIL_SQL, SELECT-only, Prijava)
test('5. Integracijski test: Mock Oracle baza + Kronologija primeri + MOBINI zapis + ROSUTIL_SQL + HTTP avtentikacija', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rosutils-test-'));
  const adminHash = await bcrypt.hash('ServisGesloČŠŽ!26'.normalize('NFKC'), 10);

  localConfig.configureAppConfig({
    configDir: tmpDir,
    configPath: path.join(tmpDir, 'config.json'),
    templatePath: path.resolve(__dirname, '..', 'config', 'config.template.json'),
    defaultPort: 3028
  });

  localConfig.saveConfig({
    dbType: 'ORACLE',
    primaryDataDbAlias: 'GASTRO',
    savedQueriesDbAlias: 'GASTRO',
    authDbAlias: 'GASTRO',
    auth: {
      localAdmins: [
        {
          username: 'rosservis',
          passwordHash: adminHash,
          naziv: 'ROS Serviser',
          defaultOsebaId: 9999
        }
      ]
    },
    connections: {
      GASTRO: { connectString: 'ROS', user: 'GASTS', plainPassword: 'secret' },
      DBRECEPC: { sameAs: 'GASTRO' }
    }
  });

  const savedSqlStore = [];
  let mobiniRowJson = JSON.stringify({
    mobini: [{ naziv: 'CENA2VIKEND', vrednost: 'N', opis: '' }]
  });
  const executedSqlLog = [];

  dbManager.setMockAdapter(
    {
      async execute(sql, binds = {}) {
        const up = String(sql).toUpperCase();
        executedSqlLog.push({ sql, binds });

        if (up.includes('FROM USER_TABLES') && binds.tbl === 'ROSUTIL_SQL') {
          return { rows: [{ TABLE_NAME: 'ROSUTIL_SQL' }] };
        }
        if (up.includes('NEXTVAL')) {
          return { rows: [{ NEXT_ID: savedSqlStore.length + 101 }] };
        }
        if (up.includes('INSERT INTO ROSUTIL_SQL')) {
          savedSqlStore.push({
            ID: binds.id,
            OSEBA_ID: binds.osebaId,
            JAVNO: binds.javno,
            TIP: binds.tip,
            NAZIV: binds.naziv,
            OPIS: binds.opis,
            SQL_TEXT: binds.sqlText,
            DB_ALIAS: binds.dbAlias,
            DATUM: new Date()
          });
          return { rowsAffected: 1 };
        }
        if (up.includes('FROM ROSUTIL_SQL')) {
          return { rows: [...savedSqlStore] };
        }
        if (up.includes('DELETE FROM ROSUTIL_SQL')) {
          const idx = savedSqlStore.findIndex((x) => x.ID === binds.id);
          if (idx >= 0) savedSqlStore.splice(idx, 1);
          return { rowsAffected: 1 };
        }
        if (up.includes('FROM MOBILE_SETUP') && up.includes('JSON_CLOB')) {
          if (binds.id !== undefined) {
            return { rows: [{ ID: binds.id, JSON_CLOB: mobiniRowJson }] };
          }
          return {
            rows: [
              { ID: 0, JSON_CLOB: JSON.stringify({ mobini: [{ naziv: 'CENIKLOKALNO', vrednost: 'D', opis: '' }] }) },
              { ID: 2, JSON_CLOB: mobiniRowJson }
            ]
          };
        }
        if (up.startsWith('UPDATE MOBILE_SETUP SET MOBINI')) {
          mobiniRowJson = binds.jsonVal;
          return { rowsAffected: 1 };
        }
        if (up.includes('FROM NAROC_KRONOLOGIJA')) {
          return {
            rows: [
              {
                KRONOLOG_AI: 5501,
                DATUM_URA: new Date(2026, 10, 26, 11, 15, 0),
                PROJEKT_ID: 92,
                OBRAT_ID: 1,
                OSEBA_ID: 9999,
                OSEBA_NAZIV: 'Test Operater',
                OPIS_OPERACIJE: 'Dodan artikel PARADIŽNIK ČEŠNJEVEC 10 KG'
              }
            ]
          };
        }
        if (up.includes('FROM KRONOLOGIJA')) {
          return {
            rows: [
              {
                KRONOLOG_AI: 8801,
                DATUM_URA: new Date(2026, 10, 25, 10, 12, 0),
                PROJEKT_ID: 12,
                OBRAT_ID: 3,
                OSEBA_ID: 42,
                OSEBA_NAZIV: 'Natakar 1',
                OPIS_OPERACIJE: 'Izpis računa št. 4679859 znesek 24,50 EUR'
              }
            ]
          };
        }
        if (up.includes('FROM NAROCZ_VR')) {
          return {
            rows: [{ NAROCZ_ID: 1000, POZICIJA: 1, NAZIV_ARTIKLA: 'PARADIŽNIK', KOLICINA: 15 }]
          };
        }
        return { rows: [], rowsAffected: 0 };
      }
    },
    'ORACLE'
  );

  try {
    resetSavedQueriesCache();

    // A) Preizkus AI orodja za Kronologijo (Primer 2 in Primer 4)
    const tools = createRosUtilsTools();
    const iniTool = tools.find((t) => t.name === 'poisci_nastavitve');
    const scopedRes = await iniTool.execute(
      { iskalniNiz: 'cenike' },
      { screenContext: { selectedSourceId: 'kasa_mobile_setup_mobini', selectedProfileId: 2, selectedClobCol: 'MOBINI' } }
    );
    assert.equal(scopedRes.sourceId, 'kasa_mobile_setup_mobini');
    assert.equal(scopedRes.profileId, 2);
    assert.ok(scopedRes.topMatches.length > 0);
    assert.ok(scopedRes.topMatches.every((m) => m.sourceId === 'kasa_mobile_setup_mobini'));

    const allRes = await iniTool.execute(
      { iskalniNiz: 'cenike' },
      { screenContext: { selectedSourceId: 'ALL' } }
    );
    assert.equal(allRes.sourceId, 'ALL');
    assert.ok(new Set(allRes.topMatches.map((m) => m.sourceId)).size >= 2);

    const kronoTool = tools.find((t) => t.name === 'poisci_kronologijo');
    const rGastro = await kronoTool.execute({
      dbAlias: 'GASTRO',
      tableName: 'KRONOLOGIJA',
      datumOd: '25.11.2026 10:00',
      datumDo: '25.12.2026 10:20',
      like1: '4679859'
    });
    assert.equal(rGastro.ok, true);
    assert.equal(rGastro.rowCount, 1);
    assert.equal(rGastro.uiEffect.type, 'KRONOLOGIJA_TAB_RESULT');

    const rNaroc = await queryKronologija({
      dbAlias: 'GASTRO',
      tableName: 'NAROC_KRONOLOGIJA',
      like1: 'PARADIŽNIK',
      osebaId: 9999
    });
    assert.equal(rNaroc.ok, true);
    assert.equal(rNaroc.rows[0].OSEBA_ID, 9999);

    // B) Preizkus MOBINI 3-stopenjskega predogleda in zapisa
    const prev = await previewParameterUpdate({
      sourceId: 'kasa_mobile_setup_mobini',
      profileId: 2,
      kljuc: 'CENA2VIKEND',
      novaVrednost: 'D'
    });
    assert.equal(prev.staraVrednost, 'N');
    await applyParameterUpdate({
      sourceId: 'kasa_mobile_setup_mobini',
      profileId: 2,
      kljuc: 'CENA2VIKEND',
      novaVrednost: 'D',
      osebaId: 9999
    });
    assert.equal(JSON.parse(mobiniRowJson).mobini[0].vrednost, 'D');

    // B2) Preizkus Expertnega MOBINI JSON urejevalnika (copy-paste + preimenovanje + diff + zapis)
    const editedJson = JSON.stringify({
      mobini: [
        { naziv: 'CENA2VIKEND', vrednost: 'D', opis: '' },
        { naziv: 'CENA2PREKLOPOFF', vrednost: 'D', opis: 'Kopiran in preimenovan' }
      ]
    });
    const jsonDiff = await previewRawMobiniJson({
      sourceId: 'kasa_mobile_setup_mobini',
      profileId: 2,
      clobColumn: 'MOBINI',
      rawJson: editedJson
    });
    assert.equal(jsonDiff.added.length, 1);
    assert.equal(jsonDiff.added[0].naziv, 'CENA2PREKLOPOFF');
    await saveRawMobiniJson({
      sourceId: 'kasa_mobile_setup_mobini',
      profileId: 2,
      clobColumn: 'MOBINI',
      rawJson: editedJson,
      osebaId: 9999
    });
    assert.equal(JSON.parse(mobiniRowJson).mobini.length, 2);

    // C) Preizkus tabele ROSUTIL_SQL in preklopa savedQueriesDbAlias na DBRECEPC
    const saved = await saveQuery({
      osebaId: 9999,
      naziv: 'Preveri NAROCZ_VR paradižnik',
      opis: 'Ponavljajoča servisna poizvedba',
      sqlText: 'SELECT * FROM NAROCZ_VR WHERE NAROCZ_ID = 1000',
      dbAlias: 'GASTRO'
    });
    assert.equal(saved.targetDb, 'GASTRO');
    const listed = await listSavedQueries({ osebaId: 9999 });
    assert.equal(listed.items.length, 1);

    localConfig.saveConfig({ savedQueriesDbAlias: 'DBRECEPC' });
    resetSavedQueriesCache();
    const listedRcps = await listSavedQueries({ osebaId: 9999 });
    assert.equal(listedRcps.targetDb, 'DBRECEPC');
    await deleteSavedQuery({ id: saved.id, osebaId: 9999, isAdmin: true });

    // D) Preizkus Read-Only SQL Interpreterja in predlog (Primer 5: NAROCZ_VR)
    const templates = loadSqlTemplates();
    const naroczTpl = templates.find((t) => t.id === 'narocz_vr_pregled');
    assert.ok(naroczTpl);
    assert.equal(naroczTpl.origin, 'system');
    const sqlRes = await executeReadOnlySelect({ sql: 'SELECT * FROM NAROCZ_VR WHERE NAROCZ_ID = 1000', dbAlias: 'GASTRO' });
    assert.equal(sqlRes.rowCount, 1);

    // D2) Lokalne predloge (sqlTemplates.custom.json) + Izvoz/Uvoz JSON
    const hadCustom = fs.existsSync(CUSTOM_TEMPLATES_FILE);
    const customBackup = hadCustom ? fs.readFileSync(CUSTOM_TEMPLATES_FILE, 'utf8') : null;
    try {
      const savedEntry = upsertSqlTemplate({
        id: 'test_lokalna_predloga',
        kategorija: 'Test',
        naziv: 'Testna lokalna predloga',
        opis: 'testna lokalna za storno',
        dbAlias: 'GASTRO',
        sql: 'SELECT * FROM RACGLAVA WHERE RACUN_ID = :racun_id'
      });
      assert.equal(savedEntry.id, 'test_lokalna_predloga');
      assert.equal(savedEntry.origin, 'custom');
      assert.ok(loadSqlTemplates().some((t) => t.id === 'test_lokalna_predloga' && t.origin === 'custom'));

      const exported = exportSqlTemplates({ scope: 'custom' });
      assert.ok(exported.templates.some((t) => t.id === 'test_lokalna_predloga'));

      deleteSqlTemplate('test_lokalna_predloga');
      assert.equal(loadSqlTemplates().some((t) => t.id === 'test_lokalna_predloga'), false);

      const imp = importSqlTemplates({
        templates: [
          ...exported.templates,
          { id: 'bad_delete', naziv: 'Bad', sql: 'DELETE FROM RACGLAVA' }
        ]
      });
      assert.ok(imp.imported >= 1);
      assert.equal(imp.skipped.length, 1);
      assert.ok(loadSqlTemplates().some((t) => t.id === 'test_lokalna_predloga' && t.origin === 'custom'));
    } finally {
      if (hadCustom) fs.writeFileSync(CUSTOM_TEMPLATES_FILE, customBackup, 'utf8');
      else if (fs.existsSync(CUSTOM_TEMPLATES_FILE)) fs.unlinkSync(CUSTOM_TEMPLATES_FILE);
    }

    // E) Preizkus HTTP strežnika in prijave prek localAdmins v config.json (s šumniki v geslu!)
    const app = createApp({ skipConfigInit: true, sessionDir: path.join(tmpDir, 'sessions') });
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    try {
      const loginResp = await fetch(`http://127.0.0.1:${port}/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ username: 'rosservis', password: 'ServisGesloČŠŽ!26' }),
        redirect: 'manual'
      });
      assert.equal(loginResp.status, 302);
      assert.equal(loginResp.headers.get('location'), '/kronologija');
      const cookie = loginResp.headers.get('set-cookie').split(';')[0];

      // Zavrni DELETE klic prek HTTP API-ja s statusom 403
      const blockResp = await fetch(`http://127.0.0.1:${port}/api/sql/execute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ sql: 'DELETE FROM NAROCZ_VR', dbAlias: 'GASTRO' })
      });
      assert.equal(blockResp.status, 403);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    dbManager.setMockAdapter(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('6. Legacy XOR prijava (Btrieve + Zrinski, CP1250 in HEX FNovaPrijava) ter fallback iz OSEBJE.GESLO', async () => {
  // Preverba Delphi TdmBazeRos.KodiranoGeslo ('Zrinski') + GesloToHex / HexToGeslo
  const zrinskiRaw = authService.encodeLegacyZrinski('test123', true, false);
  const zrinskiHex = authService.encodeLegacyZrinski('test123', true, true);
  assert.equal(authService.gesloToHex(zrinskiRaw), zrinskiHex);
  assert.equal(authService.hexToGeslo(zrinskiHex), zrinskiRaw);

  const btrieveRaw = authService.encodeLegacyBtrieve('gesločšž', true);
  const btrieveHex = authService.encodeLegacyXor('gesločšž', { key: 'Btrieve', caseInsensitive: true, toHex: true });

  assert.equal(authService.verifyLegacyXorPassword('test123', zrinskiRaw), true);
  assert.equal(authService.verifyLegacyXorPassword('TEST123', zrinskiHex), true);
  assert.equal(authService.verifyLegacyXorPassword('gesločšž', btrieveRaw), true);
  assert.equal(authService.verifyLegacyXorPassword('GESLOČŠŽ', btrieveHex), true);
  assert.equal(authService.verifyLegacyXorPassword('narobe', zrinskiHex), false);

  // geslomix = 0 (useBcrypt=false): privzeto OSEBJE.GESLO + fallback na OSEBJE.BGESLO
  assert.equal(
    await authService.verifyOsebjePassword('JOZE', 'test123', { BGESLO: '', GESLO: zrinskiHex }, false),
    true
  );
  assert.equal(
    await authService.verifyOsebjePassword('JOZE', 'gesločšž', { BGESLO: null, GESLO: btrieveRaw }, false),
    true
  );
  // geslomix = 1 (useBcrypt=true): strogo BGESLO brez fallbacka na OSEBJE.GESLO
  assert.equal(
    await authService.verifyOsebjePassword('JOZE', 'test123', { BGESLO: '', GESLO: zrinskiHex }, true),
    false
  );
});

test('7. MOBILE in MOBILE_SETUP urejanje ostalih polj (poleg MOBINI) ne prepiše MOBINI CLOB-a', async () => {
  const mobileRows = [
    {
      MOBILE_ID: 6,
      NAZIV: 'Marjan PC home',
      MOBILE_SETUP_ID: 1,
      POSPRINTER_ID: 10,
      OPOMBA: 'Testna blagajna',
      AKTIVNOST: 'A',
      KOMANDA: '',
      MOBINI: '{"mobini":[{"naziv":"AI_ENABLED","vrednost":"D","opis":""}]}',
      SETUP_NAZIV: 'Kavarna Center',
      PRINTER_NAZIV: 'Šank tiskalnik'
    }
  ];
  const setupRows = [
    {
      MOBILE_SETUP_ID: 1,
      NAZIV: 'Kavarna Center',
      TOCILNICA_ID: 100,
      KUHINJA_ID: 200,
      TIPKE_POS_ID: 100,
      F_POS_ID: 1,
      F_POSLOVNI_PROSTOR_ID: 1,
      FISKALIZACIJA: 1,
      FIRMA: '01',
      DAVCNA_ZAFURS: '12345678',
      ZOI_LOKALNO: 'D',
      SET_TISKALNIKOV: 1,
      POPUST99: 'D',
      POPUSTIZPIS: 'D',
      MOBINI: '{"mobini":[{"naziv":"CENA2VIKEND","vrednost":"D","opis":""}]}',
      TOCILNICA_NAZIV: 'Točilnica 1',
      KUHINJA_NAZIV: 'Kuhinja 1',
      TIPKE_POS_NAZIV: 'Tipke 1',
      FIRMA_NAZIV: 'Podjetje d.o.o.'
    }
  ];
  const executedSqls = [];

  dbManager.setMockAdapter({
    dbType: 'ORACLE',
    async execute(sql, binds = {}) {
      const up = String(sql).trim().toUpperCase();
      executedSqls.push({ sql: String(sql), binds });
      if (up.startsWith('SELECT')) {
        if (up.includes('MAX(MOBILE_ID)')) return { rows: [{ MAXID: 6 }] };
        if (up.includes('MAX(MOBILE_SETUP_ID)')) return { rows: [{ MAXID: 1 }] };
        if (up.includes('FROM MOBILE M') || up.includes('FROM MOBILE WHERE')) {
          return { rows: mobileRows.filter((r) => Number(r.MOBILE_ID) === Number(binds.id ?? binds.origId)) };
        }
        if (up.includes('FROM MOBILE_SETUP MS') || up.includes('FROM MOBILE_SETUP WHERE')) {
          return { rows: setupRows.filter((r) => Number(r.MOBILE_SETUP_ID) === Number(binds.id ?? binds.origId)) };
        }
        return { rows: [] };
      }
      return { rowsAffected: 1 };
    }
  });

  try {
    // 1. Preberi in posodobi MOBILE zapis
    const mobRead = await readMobileRecord({ sourceId: 'kasa_mobile_naprave_mobini', profileId: 6 });
    assert.equal(mobRead.ok, true);
    assert.equal(mobRead.kind, 'MOBILE');
    assert.equal(mobRead.record.NAZIV, 'Marjan PC home');
    assert.equal(mobRead.extraCols.hasKomanda, true);

    const mobSave = await saveMobileRecord({
      sourceId: 'kasa_mobile_naprave_mobini',
      origId: 6,
      isNew: false,
      data: { ...mobRead.record, NAZIV: 'Marjan PC home 2', KOMANDA: 'RELOAD', _hasKomanda: true },
      osebaId: 9999
    });
    assert.equal(mobSave.ok, true);
    const mobUpdateSql = executedSqls.find((x) => x.sql.includes('UPDATE MOBILE'));
    assert.ok(mobUpdateSql, 'Pričakovan UPDATE MOBILE');
    assert.equal(mobUpdateSql.sql.includes('MOBINI'), false, 'UPDATE MOBILE ne sme prepisati CLOB stolpca MOBINI');
    assert.equal(mobUpdateSql.binds.KOMANDA, 'RELOAD');

    // 2. Preberi in posodobi MOBILE_SETUP zapis
    const msRead = await readMobileRecord({ sourceId: 'kasa_mobile_setup_mobini', profileId: 1 });
    assert.equal(msRead.ok, true);
    assert.equal(msRead.kind, 'MOBILE_SETUP');
    assert.equal(msRead.record.TOCILNICA_NAZIV, 'Točilnica 1');
    assert.equal(msRead.extraCols.hasSetTiskalnikov, true);

    const msSave = await saveMobileRecord({
      sourceId: 'kasa_mobile_setup_mobini',
      origId: 1,
      isNew: false,
      data: { ...msRead.record, NAZIVPODJETJA: 'Nova Kavarna d.o.o.', SET_TISKALNIKOV: 2, _hasSetTiskalnikov: true },
      osebaId: 9999
    });
    assert.equal(msSave.ok, true);
    const msUpdateSql = executedSqls.find((x) => x.sql.includes('UPDATE MOBILE_SETUP'));
    assert.ok(msUpdateSql, 'Pričakovan UPDATE MOBILE_SETUP');
    assert.equal(msUpdateSql.sql.includes('MOBINI'), false, 'UPDATE MOBILE_SETUP ne sme prepisati CLOB stolpca MOBINI');
    assert.equal(msUpdateSql.binds.SET_TISKALNIKOV, 2);
  } finally {
    dbManager.setMockAdapter(null);
  }
});
