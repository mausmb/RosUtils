'use strict';

const fs = require('fs');
const path = require('path');

const OUT_DIR = path.resolve(__dirname, '..', 'data');
if (!fs.existsSync(OUT_DIR)) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
}

// 1. Parse NAVODILA_KASA_MOBINI.MD -> mobiniCatalog.json & mobileSetupColsCatalog.json
const mobiniMdPath = 'C:\\GeminiCli\\RosKasa\\docs\\NAVODILA_KASA_MOBINI.MD';
const mobiniList = [];
const mobileSetupCols = [];

if (fs.existsSync(mobiniMdPath)) {
  const md = fs.readFileSync(mobiniMdPath, 'utf8');
  let currentSection = '';
  for (const rawLine of md.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith('## ')) {
      currentSection = line.replace(/^##\s+/, '').trim();
      continue;
    }
    if (!line.startsWith('| `')) continue;
    const cells = line
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim());
    if (cells.length < 5) continue;

    const cleanCode = (s) => s.replace(/^`|`$/g, '').trim();
    if (currentSection.includes('MOBILE_SETUP')) {
      const colName = cleanCode(cells[0]);
      mobileSetupCols.push({
        sekcija: 'MOBILE_SETUP',
        kljuc: colName,
        tip: cleanCode(cells[1]),
        upostevano: cells[2],
        opis: `${cells[3]} — ${cells[4]}`.trim(),
        privzeto: ''
      });
    } else {
      const paramName = cleanCode(cells[0]);
      const platforma = cells[1];
      const defRaw = cleanCode(cells[2]);
      const opisOperater = cells[3];
      const komentarAdmin = cells[4];
      const secShort = currentSection.replace(/\(\d+\)\s*$/, '').replace(/^\d+\.\s*/, '').trim() || 'MOBINI';
      mobiniList.push({
        sekcija: secShort,
        kljuc: paramName,
        platforma,
        privzeto: defRaw,
        tip: defRaw.includes('D/N') ? 'BOOL_DN' : (defRaw.match(/število|minute|dni|ID|0 ali 1/i) ? 'INT' : 'STRING'),
        opis: `${opisOperater}${komentarAdmin ? ' [Admin: ' + komentarAdmin + ']' : ''}`
      });
    }
  }
}

fs.writeFileSync(path.join(OUT_DIR, 'mobiniCatalog.json'), JSON.stringify(mobiniList, null, 2), 'utf8');
fs.writeFileSync(path.join(OUT_DIR, 'mobileSetupColsCatalog.json'), JSON.stringify(mobileSetupCols, null, 2), 'utf8');

// 2. Export NAROCILAINI catalog from @ros/core
const { DEFAULT_INI_CATALOG } = require('../../ros-node-shared/packages/core/src/config/iniService');
const narocilaList = (DEFAULT_INI_CATALOG || []).map((x) => ({
  sekcija: x.sekcija || 'PARAMETRI',
  kljuc: x.kljuc,
  privzeto: x.vrednost ?? '',
  tip: x.tip || 'STRING',
  opis: x.opis || ''
}));
fs.writeFileSync(path.join(OUT_DIR, 'narocilaCatalog.json'), JSON.stringify(narocilaList, null, 2), 'utf8');

// 3. Export FAKTUREINI catalog from Fakture
let faktureList = [];
const faktureCatPath = 'C:\\GeminiCli\\Fakture\\src\\config\\faktureIniCatalog.js';
if (fs.existsSync(faktureCatPath)) {
  const { FAKTURE_INI_CATALOG } = require(faktureCatPath);
  faktureList = (FAKTURE_INI_CATALOG || []).map((x) => ({
    sekcija: x.sekcija || 'PARAMETRI',
    kljuc: x.kljuc,
    privzeto: x.vrednost ?? '',
    tip: x.tip || 'STRING',
    opis: x.opis || ''
  }));
}
fs.writeFileSync(path.join(OUT_DIR, 'faktureCatalog.json'), JSON.stringify(faktureList, null, 2), 'utf8');

console.log(
  `Generated catalogs: mobini=${mobiniList.length}, mobileSetupCols=${mobileSetupCols.length}, narocila=${narocilaList.length}, fakture=${faktureList.length}`
);
