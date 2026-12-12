'use strict';

const fs = require('fs');
const path = require('path');

require('dotenv').config();
require('dotenv').config({ path: path.resolve(__dirname, '..', '..', 'RosWebApps', '.env') });

// Obvezno globalno pravilo za slovenske šumnike (č, š, ž) na Oracle EE8MSWIN1250
if (!process.env.NLS_LANG) {
  process.env.NLS_LANG = 'SLOVENIAN_SLOVENIA.EE8MSWIN1250';
}

const { initRosUtilsConfig, APP_ROOT } = require('./config/bootConfig');
const { localConfig, dbManager, readinessService } = require('@ros/core');
const rosAiAssistant = require('@ros/ai-assistant');
const { createApp } = require('./app');

// V prenosnem (Zero-Install) paketu najprej preveri priloženi runtime/instantclient_19_24
function applyPortableOracleFallback() {
  const portableInstantClient = path.join(APP_ROOT, 'runtime', 'instantclient_19_24');
  if (fs.existsSync(path.join(portableInstantClient, 'oci.dll'))) {
    const cfg = localConfig.loadConfig();
    const configured64 = cfg.oracle?.clientPath64 || '';
    if (!configured64 || !fs.existsSync(path.join(configured64, 'oci.dll'))) {
      localConfig.saveConfig({
        oracle: {
          ...(cfg.oracle || {}),
          clientMode: '64bit',
          clientPath64: portableInstantClient
        }
      });
    }
  }
}

async function start() {
  readinessService.beginBoot('RosUtils');
  initRosUtilsConfig();
  applyPortableOracleFallback();
  const cfg = localConfig.loadConfig(true);

  if (localConfig.isConfigured()) {
    readinessService.setPhase('CONNECTING_DB', 'Povezovanje z bazo podatkov (Oracle / MS SQL)...');
    try {
      await dbManager.initPools(true);
      await rosAiAssistant.aiRulesService.loadRulesForApp('ROSUTILS').catch(() => {});
      const statuses = dbManager.getPoolStatus();
      console.log(
        `[ROSUTILS] DB povezave (${dbManager.getDbType()}): ` +
          statuses
            .map((s) => `${s.alias}=${s.ready ? 'OK' : 'ERR'}${s.sharedWith ? `(->${s.sharedWith})` : `(${s.user}@${s.target})`}`)
            .join(', ')
      );
    } catch (err) {
      console.warn('[ROSUTILS] Opozorilo: inicializacija DB povezav ni uspela (nastavite v /setup):', err.message);
    }
  } else {
    console.log('[ROSUTILS] Podatkovna povezava še ni nastavljena — odprite /setup v brskalniku.');
  }
  readinessService.markReady('RosUtils je pripravljen.');

  let lastActivityTs = Date.now();
  const app = createApp({
    skipConfigInit: true,
    onActivity: () => {
      lastActivityTs = Date.now();
    }
  });

  const port = Number(process.env.PORT || process.env.APP_PORT || cfg.appPort || 3028);
  // Privzeto strogo 127.0.0.1 (loopback), da na Windows Serverju nikoli ne zahteva Firewall Admin pravic!
  const host = process.env.APP_HOST || cfg.appHost || '127.0.0.1';

  const server = app.listen(port, host, () => {
    console.log(`[ROSUTILS] Strežnik posluša na http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
  });

  // Samodejni izklop ob dolgi neaktivnosti (npr. ob odklopljeni RDP seji na Terminal Serverju)
  const idleShutdownMin = Number(process.env.IDLE_SHUTDOWN_MIN ?? cfg.idleShutdownMin ?? 120);
  let idleTimer = null;
  if (idleShutdownMin > 0) {
    idleTimer = setInterval(() => {
      const idleMs = Date.now() - lastActivityTs;
      if (idleMs >= idleShutdownMin * 60 * 1000) {
        console.log(`[ROSUTILS] Samodejni izklop po ${idleShutdownMin} min neaktivnosti.`);
        shutdown();
      }
    }, 60 * 1000);
    if (typeof idleTimer.unref === 'function') idleTimer.unref();
  }

  let shuttingDown = false;
  async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    if (idleTimer) clearInterval(idleTimer);
    console.log('[ROSUTILS] Zapiranje strežnika in DB povezav...');
    server.close(async () => {
      await dbManager.closePools().catch(() => {});
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 4000).unref();
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

start().catch((err) => {
  console.error('[ROSUTILS] Kritična napaka zagona:', err);
  process.exit(1);
});
