'use strict';

const fs = require('fs');
const path = require('path');
const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const compression = require('compression');
const ejs = require('ejs');

const { initRosUtilsConfig, getEffectiveRosUtilsConfig, APP_ROOT } = require('./config/bootConfig');
const {
  localConfig,
  dbManager,
  authMiddleware,
  sessionMiddleware,
  fileSessionStore,
  kronologijaService,
  readinessService,
  errorHandler,
  securityMiddleware
} = require('@ros/core');
const rosSkupni = require('@ros/skupni');
const rosUiAssets = require('@ros/ui-assets');
const rosAiAssistant = require('@ros/ai-assistant');

const setupRoutes = require('./routes/setupRoutes');
const nastavitveRoutes = require('./routes/nastavitveRoutes');
const workspaceRoutes = require('./routes/workspaceRoutes');
const { listConfiguredAliases, getRoleAliases } = require('./services/multiDbService');
const { buildRosUtilsSystemPrompt, createRosUtilsTools } = require('./services/aiToolsRegistry');

function resolveMultiRootView(viewName, roots) {
  const rel = path.extname(viewName) ? viewName : `${viewName}.ejs`;
  for (const root of roots) {
    const candidate = path.resolve(root, rel);
    if (fs.existsSync(candidate)) return candidate;
  }
  return path.resolve(roots[0], rel);
}

function createApp({ skipConfigInit = false, sessionDir = null, onActivity = null } = {}) {
  if (!skipConfigInit) {
    initRosUtilsConfig();
  }

  const app = express();
  const localViewsRoot = path.join(APP_ROOT, 'views');
  const viewRoots = Array.from(
    new Set([localViewsRoot, rosAiAssistant.VIEWS_DIR, rosSkupni.VIEWS_DIR].filter((d) => fs.existsSync(d)))
  );
  const layoutFile = path.join(localViewsRoot, 'layouts', 'main.ejs');

  app.set('trust proxy', 1);
  app.set('views', viewRoots);
  app.set('view engine', 'ejs');
  app.set('view cache', false);

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      crossOriginOpenerPolicy: false,
      strictTransportSecurity: false,
      originAgentCluster: false
    })
  );
  app.use(compression());
  app.use(express.urlencoded({ extended: true, limit: '10mb' }));
  app.use(express.json({ limit: '10mb' }));

  if (typeof onActivity === 'function') {
    app.use((_req, _res, next) => {
      onActivity();
      next();
    });
  }

  app.use(securityMiddleware.createSecurityHeadersMiddleware());
  app.use(securityMiddleware.createLoginRateLimiter());

  app.get('/favicon.ico', (_req, res) => res.status(204).end());

  app.get('/health', (_req, res) => {
    res.json({
      ok: true,
      app: 'ros-utils',
      configured: localConfig.isConfigured(),
      dbReady: dbManager.isDbReady(),
      dbType: dbManager.getDbType(),
      pools: dbManager.getPoolStatus(),
      roles: getRoleAliases(),
      timestamp: new Date().toISOString()
    });
  });

  app.use(readinessService.createReadinessMiddleware({ appTitle: 'RosUtils', requireDb: false }));

  const vendorDir = fs.existsSync(path.join(APP_ROOT, 'vendor'))
    ? path.join(APP_ROOT, 'vendor')
    : rosUiAssets.VENDOR_DIR;
  const aiAssetsDir = fs.existsSync(path.join(APP_ROOT, 'ai-assets'))
    ? path.join(APP_ROOT, 'ai-assets')
    : rosAiAssistant.PUBLIC_DIR;

  app.use('/public', express.static(path.join(APP_ROOT, 'public')));
  app.use('/vendor', express.static(vendorDir));
  app.use('/ai-assets', express.static(aiAssetsDir));

  const cfg = localConfig.loadConfig();
  const effectiveSessionDir = sessionDir || path.join(localConfig.getConfigDir(), 'sessions');
  const store = fileSessionStore.createFileSessionStore(session, {
    dir: effectiveSessionDir,
    ttlMs: Math.max(300, Number(cfg.sessionTimeoutMin || 480) * 60) * 1000
  });

  // Sejni piškotek brez trajnega maxAge + strežniška shramba sej (ob zaprtju brskalnika se ponovno prikaže /login)
  app.use(
    session({
      name: 'ros.utils.sid',
      secret: cfg.sessionSecret || 'ros-utils-session-secret-2026',
      resave: false,
      saveUninitialized: false,
      store,
      cookie: {
        httpOnly: true,
        sameSite: 'lax',
        secure: false
      }
    })
  );

  if (typeof sessionMiddleware?.enforceSessionIdleTimeout === 'function') {
    app.use(sessionMiddleware.enforceSessionIdleTimeout());
  }

  app.use((req, res, next) => {
    const effCfg = getEffectiveRosUtilsConfig();
    res.locals.currentPath = req.path;
    res.locals.currentUser = req.session?.user || null;
    res.locals.basePath = localConfig.getBasePath() || '';
    res.locals.dbType = dbManager.getDbType();
    res.locals.dbReady = dbManager.isDbReady();
    res.locals.configuredAliases = listConfiguredAliases();
    res.locals.roleAliases = getRoleAliases();
    res.locals.tabStorageKey = 'rosutils_tab_active';
    res.locals.aiAssistantEnabled = effCfg.aiAssistantEnabled !== false;
    res.locals.aiAssistantConfigured = Boolean(effCfg.geminiApiKey);
    res.locals.aiAllowModelSwitch = true;

    res.render = (view, options = {}, callback) => {
      const renderOpts = { ...res.locals, ...options };
      const isStandalone =
        renderOpts.layout === false ||
        String(view).startsWith('auth/') ||
        req.headers['hx-request'] === 'true';

      const viewPath = resolveMultiRootView(view, viewRoots);
      ejs.renderFile(viewPath, renderOpts, { views: viewRoots }, (err, bodyHtml) => {
        if (err) {
          if (typeof callback === 'function') return callback(err);
          return next(err);
        }
        if (isStandalone) {
          if (typeof callback === 'function') return callback(null, bodyHtml);
          return res.send(bodyHtml);
        }
        ejs.renderFile(
          layoutFile,
          { ...renderOpts, body: bodyHtml },
          { views: viewRoots },
          (layoutErr, fullHtml) => {
            if (layoutErr) {
              if (typeof callback === 'function') return callback(layoutErr);
              return next(layoutErr);
            }
            if (typeof callback === 'function') return callback(null, fullHtml);
            return res.send(fullHtml);
          }
        );
      });
    };
    next();
  });

  // Setup dostopen tudi pred prijavo (za prvo nastavitev baze, skrbnika in API ključa)
  app.use('/setup', setupRoutes);

  // Skupne poti za prijavo (localAdmins + admin bootstrap + OSEBJE), odjavo in Keep-Alive
  app.use(
    '/',
    rosSkupni.createSharedAuthRoutes({
      appBadge: 'ROSUTILS',
      appTitle: 'Prijava — RosUtils AI & Diagnostika',
      appSubtitle: 'Servisno in administratorsko orodje (Nastavitve, Kronologija, SQL)',
      defaultRedirect: '/kronologija',
      tabStorageKey: 'rosutils_tab_active'
    })
  );

  // Zaščita vseh delovnih modulov z obvezno prijavo
  app.use(authMiddleware.requireAuth);

  // Skupni F2 iskalniki iz @ros/skupni (/lookup/osebje, /lookup/strm, /lookup/partners, ...)
  if (typeof rosSkupni.createSkupniLookupRoutes === 'function') {
    const roles = getRoleAliases();
    const lookupRouter = rosSkupni.createSkupniLookupRoutes({
      partnerService: rosSkupni.partnerService.createPartnerService({ defaultDb: roles.primaryDataDbAlias }),
      osebjeService: rosSkupni.osebjeService.createOsebjeService({
        authDb: roles.authDbAlias,
        defaultDb: roles.primaryDataDbAlias
      }),
      firmeService: rosSkupni.firmeService.createFirmeService({ defaultDb: roles.primaryDataDbAlias }),
      nivoService: rosSkupni.nivoService.createNivoService({ defaultDb: roles.primaryDataDbAlias }),
      gastroDb: roles.primaryDataDbAlias
    });
    app.use('/lookup', lookupRouter);
    app.use('/api/skupni', lookupRouter);
  }

  // AI Pomočnik (@ros/ai-assistant) z Gemini Function Calling orodji in dinamično izbiro modela
  const tools = createRosUtilsTools();
  const rosUtilsWizardConfig = {
    appCode: 'ROSUTILS',
    appName: 'RosUtils AI & Diagnostika',
    screens: [
      { id: 'kronologija', match: /^\/kronologija/i, title: 'Kronologija aktivnosti', hint: 'Uporabnik pregleduje kronologijo in išče zapise po operaterjih ali opisih.', defaultFilterColumn: 'Opis' },
      { id: 'sql', match: /^\/sql/i, title: 'SQL Read-Only konzola', hint: 'Uporabnik izvaja SELECT poizvedbe in shranjene SQL poglede.', defaultFilterColumn: 'Naziv' },
      { id: 'nastavitve', match: /^\/nastavitve/i, title: 'Nastavitve (*INI / MOBINI)', hint: 'Uporabnik pregleduje ali ureja INI nastavitve aplikacij.', defaultFilterColumn: 'Parameter' }
    ],
    flows: []
  };
  const rosUtilsTutorialDocsDirs = [path.resolve(__dirname, '..', 'docs', 'navodila', 'rosutils')];
  const rosUtilsWizard = rosAiAssistant.createAiWizardEngine(rosUtilsWizardConfig);
  const allRosUtilsTools = [
    ...tools,
    ...rosAiAssistant.createTutorialAiTools({
      docsDirs: rosUtilsTutorialDocsDirs,
      appName: 'RosUtils AI & Diagnostika',
      matchScreenFn: rosUtilsWizard.matchScreen
    })
  ];
  const requireRosUtilsAdmin = (req, res, next) => {
    const u = req.session?.user;
    if (u && (u.isAdmin || u.isXXL)) return next();
    return res.status(403).send('Dostop do AI pravil je dovoljen samo skrbnikom.');
  };
  app.use(
    '/admin/ai-pravila',
    requireRosUtilsAdmin,
    rosAiAssistant.createSharedAiAdminRoutes({
      appCode: 'ROSUTILS',
      appTitle: 'RosUtils AI & Diagnostika',
      basePath: '/admin/ai-pravila',
      db: getRoleAliases().authDbAlias || 'DBRECEPC',
      systemPrompt: () => buildRosUtilsSystemPrompt(),
      wizardConfig: rosUtilsWizardConfig,
      tutorialDocsDirs: rosUtilsTutorialDocsDirs,
      getTools: () => allRosUtilsTools
    })
  );

  app.use(
    '/ai',
    rosAiAssistant.createAiRoutes({
      appName: 'ros-utils',
      defaultEnabled: true,
      getConfig: () => getEffectiveRosUtilsConfig(),
      systemPrompt: () => rosAiAssistant.aiRulesService.resolveSystemPrompt('ROSUTILS', buildRosUtilsSystemPrompt()),
      formatScreenContext: rosUtilsWizard.formatScreenContext,
      tutorialDocsDirs: rosUtilsTutorialDocsDirs,
      getTools: () => allRosUtilsTools,
      logTurn: async ({ user, inputType, prompt, toolLogs }) => {
        const toolSummary = toolLogs.map((t) => t.name).join(',');
        await kronologijaService.logKronologija({
          osebaId: user?.osebaId || user?.id || 0,
          opis: `RosUtils AI [${inputType}] ${toolSummary ? '(' + toolSummary + ') ' : ''}${String(prompt || '').slice(0, 140)}`,
          level: 1
        }).catch(() => {});
      },
      enableDecisionRouter: true,
      decisionIntents: {
        ini_lookup: 'Pregled ali iskanje nastavitev v INI tabelah (*INI, MOBINI)',
        kronologija_search: 'Iskanje in analiza zapisov kronologije, napak ali aktivnosti uporabnikov',
        sql_readonly: 'Sestavljanje ali analiza read-only SQL diagnostičnih poizvedb',
        diagnostics: 'Diagnostika Oracle/MS SQL povezav, TNS nastavitev, pravic ali sistemskega stanja',
        out_of_scope: 'Nepovezana tema, nevarni zapisovalni ukazi ali poskus zlorabe'
      }
    })
  );

  // Glavni delovni moduli
  app.use('/nastavitve', nastavitveRoutes);
  app.use('/', workspaceRoutes);

  app.use((req, res) => {
    res.status(404).render('errors/404', { title: 'Stran ne obstaja', url: req.originalUrl });
  });

  app.use(errorHandler.createErrorHandler({ homeHref: '/kronologija' }));

  return app;
}

module.exports = { createApp };
