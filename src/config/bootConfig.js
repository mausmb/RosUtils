'use strict';

const fs = require('fs');
const path = require('path');
const { initCore, localConfig } = require('@ros/core');

function resolveAppRoot() {
  if (process.env.ROSUTILS_ROOT) {
    return path.resolve(process.env.ROSUTILS_ROOT);
  }
  const oneUp = path.resolve(__dirname, '..');
  if (fs.existsSync(path.join(oneUp, 'views')) && fs.existsSync(path.join(oneUp, 'config'))) {
    return oneUp;
  }
  return path.resolve(__dirname, '..', '..');
}

const APP_ROOT = resolveAppRoot();
const CONFIG_DIR = path.join(APP_ROOT, 'config');

function initRosUtilsConfig() {
  localConfig.configureAppConfig({
    configDir: CONFIG_DIR,
    configPath: path.join(CONFIG_DIR, 'config.json'),
    templatePath: path.join(CONFIG_DIR, 'config.template.json'),
    fallbackConfigPath: null,
    defaultPort: 3028
  });

  const cfg = localConfig.loadConfig(true);
  const authDb = String(cfg.authDbAlias || 'GASTRO').trim().toUpperCase();
  const dataDb = String(cfg.primaryDataDbAlias || 'GASTRO').trim().toUpperCase();

  initCore({
    authDb,
    dataDb,
    iniTable: 'NAROCILAINI',
    iniSeq: 'SEQ_NAROCILAINI_ID',
    kronologijaTable: 'KRONOLOGIJA',
    kronologijaSeq: 'KRONOLOG_AI',
    defaultProjektId: 99,
    defaultObratId: 1,
    enforcePasswordPolicy: false,
    allowedSequences: [
      'KRONOLOG_AI',
      'NAROC_KRONOLOG_AI',
      'SEQ_ROSUTIL_SQL_ID',
      'SEQ_NAROCILAINI_ID',
      'SEQ_FAKTUREINI_ID',
      'SEQ_CRMINI_ID'
    ]
  });

  return cfg;
}

function getEffectiveRosUtilsConfig() {
  const cfg = localConfig.loadConfig();
  const rawKey = cfg.geminiApiKey || '';
  const decryptedKey = rawKey ? localConfig.decryptSecret(rawKey) : '';
  return {
    ...cfg,
    geminiApiKey: process.env.GEMINI_API_KEY || decryptedKey || '',
    hasStoredGeminiKey: Boolean(decryptedKey || process.env.GEMINI_API_KEY)
  };
}

module.exports = {
  APP_ROOT,
  CONFIG_DIR,
  initRosUtilsConfig,
  getEffectiveRosUtilsConfig
};
