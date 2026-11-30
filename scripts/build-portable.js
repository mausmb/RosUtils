'use strict';

/**
 * Zgradi prenosni Zero-Install paket `dist-portable/RosUtils` in `dist-portable/RosUtils-Portable.zip`:
 *  1. Z `esbuild` združi vso Node.js kodo in čiste JS pakete v eno samo datoteko `src/server.js` (brez 3.500 datotek v node_modules!).
 *  2. Priloži samo Windows x64 nativni vtičnik `oracledb` (`build/Release/oracledb-*.node`).
 *  3. Priloži prenosni `runtime/node.exe`.
 *  4. Priloži očiščen 64-bitni Oracle Instant Client (`runtime/instantclient_19_24` brez `.sym` in `.jar`)
 *     SKUPAJ z 64-bitnimi VC++ knjižnicami (`vcruntime140.dll`, `vcruntime140_1.dll`, `msvcp140.dll`),
 *     da na 32-bitno usmerjenih strežnikih brez skrbniških pravic deluje tudi Oracle 11g!
 *  5. Ustvari zaganjalnik `Start_RosUtils.bat`, ki odstrani Windows Mark-of-the-Web (`Zone.Identifier`),
 *     preveri že tekočo instanco na `127.0.0.1:3028` in odpre lokalni brskalnik brez Firewall okna.
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const esbuild = require('esbuild');

const ROOT = path.resolve(__dirname, '..');
const SHARED_ROOT = path.resolve(ROOT, '..', 'ros-node-shared');
const DIST_ROOT = path.join(ROOT, 'dist-portable');
const INSTALL_DIR = path.join(ROOT, 'install');
const OUT_DIR = path.join(DIST_ROOT, 'RosUtils');
const ZIP_PATH = path.join(INSTALL_DIR, 'RosUtils-Portable.zip');

const skipOracle11g = process.argv.includes('--no-oracle11g');

function copyDirRecursive(src, dest, filterFn = null) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const sPath = path.join(src, entry.name);
    const dPath = path.join(dest, entry.name);
    if (filterFn && !filterFn(sPath, entry)) continue;
    if (entry.isDirectory()) {
      copyDirRecursive(sPath, dPath, filterFn);
    } else {
      fs.copyFileSync(sPath, dPath);
    }
  }
}

async function buildPortable() {
  console.log('[1/6] Čiščenje izhodne mape dist-portable...');
  if (fs.existsSync(DIST_ROOT)) {
    fs.rmSync(DIST_ROOT, { recursive: true, force: true });
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });

  console.log('[2/6] Združevanje strežniške kode z esbuild v enotni bundle (src/server.js)...');
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'server.js')],
    bundle: true,
    platform: 'node',
    target: 'node20',
    outfile: path.join(OUT_DIR, 'src', 'server.js'),
    external: ['oracledb'],
    logLevel: 'warning'
  });

  console.log('[3/6] Kopiranje EJS pogledov (RosUtils + @ros/skupni + @ros/ai-assistant), katalogov in predlog...');
  // Združimo poglede v views/, da v prenosnem načinu ne potrebujemo zunanjih map ros-node-shared
  copyDirRecursive(path.join(SHARED_ROOT, 'packages', 'skupni', 'views'), path.join(OUT_DIR, 'views'));
  copyDirRecursive(path.join(SHARED_ROOT, 'packages', 'ai-assistant', 'views'), path.join(OUT_DIR, 'views'));
  copyDirRecursive(path.join(ROOT, 'views'), path.join(OUT_DIR, 'views'));

  // Statične datoteke: /public, /vendor, /ai-assets
  copyDirRecursive(path.join(ROOT, 'public'), path.join(OUT_DIR, 'public'));
  copyDirRecursive(path.join(SHARED_ROOT, 'packages', 'ui-assets', 'vendor'), path.join(OUT_DIR, 'vendor'));
  copyDirRecursive(path.join(SHARED_ROOT, 'packages', 'ai-assistant', 'public'), path.join(OUT_DIR, 'ai-assets'));

  // Podatkovni katalogi, navodila in konfiguracijske predloge
  copyDirRecursive(path.join(ROOT, 'data'), path.join(OUT_DIR, 'data'));
  copyDirRecursive(path.join(ROOT, 'docs'), path.join(OUT_DIR, 'docs'));
  fs.mkdirSync(path.join(OUT_DIR, 'config'), { recursive: true });
  for (const cfgFile of ['config.template.json', 'iniSources.template.json', 'sqlTemplates.json']) {
    const srcCfg = path.join(ROOT, 'config', cfgFile);
    if (fs.existsSync(srcCfg)) {
      fs.copyFileSync(srcCfg, path.join(OUT_DIR, 'config', cfgFile));
    }
  }

  // Prilagodi poti za statične mape v prenosnem paketu prek majhnega zagonskega ovitka, če teče brez ../ros-node-shared
  const oracledbSrc = path.join(ROOT, 'node_modules', 'oracledb');
  const oracledbDest = path.join(OUT_DIR, 'node_modules', 'oracledb');
  console.log('[4/6] Kopiranje oracledb (samo Windows x64 binarna knjižnica)...');
  copyDirRecursive(oracledbSrc, oracledbDest, (fullPath, entry) => {
    if (entry.name.endsWith('.node') && !entry.name.includes('win32-x64')) return false;
    return true;
  });

  console.log('[5/6] Kopiranje prenosnega node.exe in Oracle 11g / VC++ x64 knjižnic...');
  const runtimeDir = path.join(OUT_DIR, 'runtime');
  fs.mkdirSync(runtimeDir, { recursive: true });
  fs.copyFileSync(process.execPath, path.join(runtimeDir, 'node.exe'));

  const sysInstantClient = 'C:\\oracle\\instantclient_19_24';
  if (!skipOracle11g && fs.existsSync(sysInstantClient)) {
    const icDest = path.join(runtimeDir, 'instantclient_19_24');
    fs.mkdirSync(icDest, { recursive: true });
    copyDirRecursive(sysInstantClient, icDest, (_full, entry) => {
      const low = entry.name.toLowerCase();
      if (low.endsWith('.sym') || low.endsWith('.jar') || low.endsWith('.pdb') || entry.name === 'sdk' || entry.name === 'vc14') {
        return false;
      }
      return true;
    });

    // Preventivno priloži 64-bitne VC++ runtime DLL-je za strežnike, kjer je nameščen samo 32-bitni VC++
    const sys32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
    for (const vcDll of ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll']) {
      const dllPath = path.join(sys32, vcDll);
      if (fs.existsSync(dllPath)) {
        fs.copyFileSync(dllPath, path.join(icDest, vcDll));
      }
    }
  }

  // Zagonska skripta Start_RosUtils.bat (z Unblock-File in preverjanjem aktivnega porta 127.0.0.1:3028)
  const batContent = [
    '@echo off',
    'setlocal',
    'cd /d "%~dp0"',
    'title RosUtils — AI Servis in Diagnostika (127.0.0.1:3028)',
    'echo [RosUtils] Odstranjevanje morebitne Windows SmartScreen blokade (Zone.Identifier)...',
    'powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-ChildItem -Path \'%~dp0\' -Recurse -File -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue" >nul 2>&1',
    '',
    'set "NLS_LANG=SLOVENIAN_SLOVENIA.EE8MSWIN1250"',
    'set "APP_HOST=127.0.0.1"',
    'set "APP_PORT=3028"',
    'if exist "%~dp0runtime\\instantclient_19_24" set "PATH=%~dp0runtime\\instantclient_19_24;%PATH%"',
    '',
    'powershell -NoProfile -Command "try { $r = Invoke-WebRequest -Uri \'http://127.0.0.1:3028/health\' -UseBasicParsing -TimeoutSec 1; exit 0 } catch { exit 1 }"',
    'if %ERRORLEVEL% EQU 0 (',
    '  echo [RosUtils] Lokalni streznik ze tece na http://127.0.0.1:3028 — odpiram brskalnik...',
    '  start "" "http://127.0.0.1:3028"',
    '  exit /b 0',
    ')',
    '',
    'echo [RosUtils] Zaganjam lokalni prenosni streznik na http://127.0.0.1:3028 (brez Firewall sprememb)...',
    'echo [RosUtils] Ob prvem zagonu je prijava: admin / admin (nastavite povezave v Setup).',
    'echo [RosUtils] Za ustavitev streznika zaprite to okno ali pritisnite Ctrl+C.',
    'start "" powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 2; Start-Process \'http://127.0.0.1:3028\'"',
    '"%~dp0runtime\\node.exe" "%~dp0src\\server.js"',
    'endlocal'
  ].join('\r\n');

  fs.writeFileSync(path.join(OUT_DIR, 'Start_RosUtils.bat'), batContent, 'ascii');

  console.log('[6/6] Stiskanje v prenosni arhiv install\\RosUtils-Portable.zip...');
  fs.mkdirSync(INSTALL_DIR, { recursive: true });
  execSync(
    `powershell -NoProfile -Command "Compress-Archive -Path '${OUT_DIR}' -DestinationPath '${ZIP_PATH}' -Force"`,
    { stdio: 'inherit' }
  );

  const zipStat = fs.statSync(ZIP_PATH);
  console.log(`✅ Prenosni paket pripravljen: ${ZIP_PATH} (${(zipStat.size / (1024 * 1024)).toFixed(2)} MB)`);
}

buildPortable().catch((err) => {
  console.error('Napaka pri gradnji prenosnega paketa:', err);
  process.exit(1);
});
