'use strict';

const { listConfiguredAliases, getRoleAliases } = require('./multiDbService');
const {
  listSources,
  searchSettings,
  previewParameterUpdate,
  applyParameterUpdate
} = require('./iniSourcesService');
const { queryKronologija } = require('./kronologijaExplorerService');
const { listSavedQueries, saveQuery } = require('./savedQueriesService');
const {
  validateSelectOnlySql,
  executeReadOnlySelect,
  loadSqlTemplates,
  inspectTableSchema
} = require('./sqlReadOnlyService');

function buildRosUtilsSystemPrompt() {
  const aliases = listConfiguredAliases()
    .map((a) => `${a.alias} (${a.user || 'brez userja'}@${a.target || '-'}${a.ready ? ', POVEZANO' : ', NI POVEZANO'})`)
    .join('; ');
  const sources = listSources({ onlyActive: true })
    .map((s) => `${s.id}: "${s.naziv}" [${s.dbAlias}.${s.tableName}, tip=${s.adapterType}]`)
    .join('\n  - ');
  const roles = getRoleAliases();

  return [
    'Si strokovni servisni in administratorski AI pomočnik **RosUtils** za poslovni informacijski sistem ROS (Gastro/Kasa, Naročila, Fakture, HIS/Recepcija, CRM).',
    'Pomagaš serviserjem in administratorjem pri:',
    '1. Iskanju, razlagi in varnem urejanju sistemskih nastavitev v tabelah `*INI` (`NAROCILAINI`, `FAKTUREINI`, `CRMINI` ...) in blagajniških JSON CLOB poljih (`MOBILE_SETUP.MOBINI` s 3-stopenjskim dedovanjem `MOBINI0 -> MOBINI -> MOBINI2` ter `MOBILE.MOBINI`).',
    '2. Iskanju dogodkov v kronologiji (`KRONOLOGIJA` za Gastro/Kaso/Fakture/HIS/CRM ter `NAROC_KRONOLOGIJA` za Naročila) z vsemi filtri (`DATUM_URA` od..do z uro, `PROJEKT_ID`, `OBRAT_ID`, `OSEBA_ID`, primarni `LIKE 1` in opcijski `LIKE 2`).',
    '3. Preverjanju transakcijskih tabel (npr. `NAROCZ_GL`, `NAROCZ_VR`, `NAROC_GL`, `NAROC_VR`, `NAROC_POGODBA`, `NAROC_POGODBAVR`, `RACGLAVA`, `MOBILE_SETUP`) prek strogo bralnega **Read-Only SQL Interpreterja** (`SELECT`-only) in knjižnice naših SQL predlog (`SQL Templates`) ter shranjevanju ponavljajočih se poizvedb v tabelo `ROSUTIL_SQL`.',
    '4. Splošnih tehničnih vprašanjih serviserja (SQL optimizacija za Oracle/MS SQL `EE8MSWIN1250`, razlaga delovanja modulov).',
    '',
    `Skonfigurirane DB povezave: ${aliases || 'nobena'}.`,
    `Vloge baz: primarna=${roles.primaryDataDbAlias}, shranjene poizvedbe (ROSUTIL_SQL)=${roles.savedQueriesDbAlias}, prijava=${roles.authDbAlias}.`,
    'Registrirani viri nastavitev (`sourceId`):',
    `  - ${sources}`,
    '',
    'Pomembna pravila pri klicu orodij:',
    '- Ko uporabnik išče nastavitve (npr. "pokaži mi parametre za cenike" ali "cena2"), VEDNO pokliči `poisci_nastavitve` in poleg uporabnikovega izraza dodaj še sorodne korene v `kljucneBesede` (npr. `["cenik", "cena", "pogodba"]`), da se mu rezultati takoj prikažejo v gridu na zaslonu!',
    '- Če ima uporabnik na zaslonu izbran konkreten vir nastavitev (`selectedSourceId` != `ALL`) in profil (`SETUP_ID` / `MOBILE_SETUP_ID` / `MOBILE_ID`), išči IZKLJUČNO v tem izbranem viru in profilu (ne nastavljaj `sourceId: "ALL"`, razen če uporabnik izrecno reče "po vseh virih" / "po vseh INI").',
    '- Ko uporabnik reče "v gastru iščem...", izberi `tableName: "KRONOLOGIJA"` in `dbAlias: "GASTRO"`. Ko omeni "v naročilih" ali `NAROC_KRONOLOGIJA`, izberi `tableName: "NAROC_KRONOLOGIJA"` in `dbAlias: "GASTRO"`.',
    '- Datume in ure iz uporabnikovega besedila (npr. `25.11.2026 - 26.12.2026` ali `25.11.2026 10:00 - 25.12.2026 10:20`) posreduj v `datumOd` in `datumDo` natančno z uro, če jo je uporabnik navedel.',
    '- V SQL Interpreterju so dovoljeni IZKLJUČNO stavki `SELECT` (nikoli `DELETE`, `UPDATE`, `INSERT`, `DROP`).',
    '- Preden napišeš nov SQL SELECT po tabeli, katere stolpcev nimaš v predlogi, OBVEZNO najprej pokliči orodje `opisi_tabelo_v_bazi`, da iz prave baze in ROS slovarja znanja prebereš točna imena tabel, stolpcev in JOIN povezav (nikoli si ne izmišljuj stolpcev!).'
  ].join('\n');
}

function createRosUtilsTools() {
  return [
    {
      name: 'poisci_nastavitve',
      label: 'Iskanje INI in MOBINI nastavitev',
      mode: 'read',
      description:
        'Poišče in filtrira nastavitvene parametre po pomenu (OPIS) in imenu ključa (KLJUC) v tabelah NAROCILAINI, FAKTUREINI, CRMINI, MOBILE_SETUP.MOBINI, MOBILE.MOBINI itd. ter samodejno posodobi prikaz v gridu na zaslonu.',
      parameters: {
        type: 'OBJECT',
        properties: {
          iskalniNiz: {
            type: 'STRING',
            description: 'Glavni iskalni niz uporabnika (npr. "cenik", "cena2", "fiskalizacija").'
          },
          kljucneBesede: {
            type: 'ARRAY',
            items: { type: 'STRING' },
            description: 'Dodatni sinonimi in koreni besed za širše semantično ujemanje po poljih KLJUC in OPIS.'
          },
          sourceId: {
            type: 'STRING',
            description: 'Opcijski ID konkretnega vira iz registra (npr. "gastro_narocilaini", "kasa_mobile_setup_mobini", "fakt_faktureini" ali "ALL" za vse vire).'
          },
          podrocje: {
            type: 'STRING',
            description: 'Opcijsko področje: KASA, NAROCILA, FAKTURE, CRM.'
          },
          profileId: {
            type: 'INTEGER',
            description: 'Opcijski SETUP_ID ali MOBILE_SETUP_ID / MOBILE_ID (če ni podan, se samodejno uporabi izbrani profil na zaslonu).'
          },
          clobColumn: {
            type: 'STRING',
            description: 'Opcijski CLOB stolpec za Kasa MOBINI (MOBINI ali MOBINI2; če ni podan, se uporabi izbrani stolpec na zaslonu).'
          },
          vsiViri: {
            type: 'BOOLEAN',
            description: 'Nastavi na true samo, če uporabnik izrecno zahteva iskanje po vseh virih kljub izbranemu posameznemu viru na zaslonu.'
          }
        }
      },
      async execute(args = {}, context = {}) {
        const sc = context?.screenContext || {};
        const screenHasSpecificSource = Boolean(sc.selectedSourceId && sc.selectedSourceId !== 'ALL');

        let effectiveSourceId = args.sourceId || '';
        if (args.vsiViri === true) {
          effectiveSourceId = 'ALL';
        } else if (screenHasSpecificSource) {
          // Če ima uporabnik izbran konkreten vir na zaslonu, ga spoštuj tudi če model ni podal sourceId ali je podal 'ALL'
          effectiveSourceId = (!effectiveSourceId || effectiveSourceId === 'ALL') ? sc.selectedSourceId : effectiveSourceId;
        } else {
          effectiveSourceId = effectiveSourceId || 'ALL';
        }

        const effectiveProfileId =
          args.profileId !== undefined && args.profileId !== null
            ? Number(args.profileId)
            : (screenHasSpecificSource && effectiveSourceId === sc.selectedSourceId && sc.selectedProfileId !== undefined && sc.selectedProfileId !== null && sc.selectedProfileId !== ''
                ? Number(sc.selectedProfileId)
                : null);

        const effectiveClobCol =
          args.clobColumn ||
          (screenHasSpecificSource && effectiveSourceId === sc.selectedSourceId && sc.selectedClobCol
            ? sc.selectedClobCol
            : null);

        const rawQuery = String(args.iskalniNiz || '').trim();
        const isShowAllQuery = /^(\*|vse|vsi|all|vsi parametri|vse nastavitve)$/i.test(rawQuery);
        const effectiveQueryText = isShowAllQuery ? '' : rawQuery;
        const effectiveKeywords = isShowAllQuery ? [] : (Array.isArray(args.kljucneBesede) ? args.kljucneBesede : []);

        const res = await searchSettings({
          queryText: effectiveQueryText,
          keywords: effectiveKeywords,
          sourceId: effectiveSourceId,
          podrocje: effectiveSourceId === 'ALL' ? (args.podrocje || '') : '',
          profileId: effectiveProfileId,
          clobColumn: effectiveClobCol,
          limit: 120
        });

        return {
          summary: `Najdenih ${res.totalFound} parametrov (vir: ${effectiveSourceId}${effectiveProfileId !== null ? ', ID=' + effectiveProfileId : ''}).`,
          sourceId: effectiveSourceId,
          profileId: effectiveProfileId,
          clobColumn: effectiveClobCol,
          totalFound: res.totalFound,
          warnings: res.warnings,
          topMatches: res.items.slice(0, 25).map((x) => ({
            sourceId: x.sourceId,
            vir: x.sourceNaziv,
            sekcija: x.sekcija,
            kljuc: x.kljuc,
            vrednost: x.vrednost,
            privzeto: x.privzeto,
            sloj: x.efektivniSloj,
            opis: x.opis
          })),
          uiEffect: {
            type: 'NASTAVITVE_FILTER',
            queryText: effectiveQueryText || effectiveKeywords.join(' '),
            sourceId: effectiveSourceId,
            profileId: effectiveProfileId,
            clobColumn: effectiveClobCol,
            podrocje: effectiveSourceId === 'ALL' ? (args.podrocje || '') : '',
            totalFound: res.totalFound,
            warnings: res.warnings || [],
            items: res.items
          }
        };
      }
    },

    {
      name: 'predlagaj_spremembo_parametra',
      label: 'Sprememba nastavitvenega parametra',
      mode: 'confirm',
      description:
        'Pripravi varen predogled spremembe (ali dodajanja) nastavitvenega parametra v *INI tabeli ali MOBINI JSON polju. Dejanski zapis se izvede šele, ko serviser klikne Potrdi.',
      parameters: {
        type: 'OBJECT',
        required: ['sourceId', 'kljuc', 'novaVrednost'],
        properties: {
          sourceId: {
            type: 'STRING',
            description: 'ID vira iz registra (npr. "gastro_narocilaini", "fakt_faktureini", "kasa_mobile_setup_mobini", "kasa_mobile_naprave_mobini").'
          },
          profileId: {
            type: 'INTEGER',
            description: 'SETUP_ID (0 za osnovni) oz. MOBILE_SETUP_ID / MOBILE_ID.'
          },
          sekcija: {
            type: 'STRING',
            description: 'Sekcija v *INI tabeli (npr. PARAMETRI, POGODBE, OBDELAVA).'
          },
          kljuc: {
            type: 'STRING',
            description: 'Točno ime parametra / ključa (npr. CENA2VIKEND, ModelCeniki).'
          },
          novaVrednost: {
            type: 'STRING',
            description: 'Nova vrednost parametra.'
          },
          opis: {
            type: 'STRING',
            description: 'Opcijski opis parametra.'
          },
          clobColumn: {
            type: 'STRING',
            description: 'Pri Kasi ime CLOB stolpca (MOBINI ali MOBINI2).'
          }
        }
      },
      async preview(args = {}, context = {}) {
        const sc = context?.screenContext || {};
        const resolved = {
          ...args,
          sourceId: args.sourceId || (sc.selectedSourceId && sc.selectedSourceId !== 'ALL' ? sc.selectedSourceId : ''),
          profileId: args.profileId !== undefined && args.profileId !== null ? args.profileId : (sc.selectedProfileId ?? 0),
          clobColumn: args.clobColumn || sc.selectedClobCol || null
        };
        const p = await previewParameterUpdate(resolved);
        return {
          title: `Posodobitev parametra ${p.kljuc}`,
          summary: `Vir: **${p.source.naziv}** (\`${p.source.dbAlias}.${p.source.tableName}\`, ID=\`${p.profileId}\`)`,
          rows: [
            { label: 'Ključ', value: p.kljuc },
            { label: 'Sekcija / Stolpec', value: p.sekcija },
            { label: 'Stara vrednost', value: String(p.staraVrednost) },
            { label: 'Nova vrednost', value: String(p.novaVrednost) }
          ],
          warnings: p.warnings
        };
      },
      async execute(args = {}, context = {}) {
        const sc = context?.screenContext || {};
        const osebaId = context.user?.osebaId || context.user?.id || 0;
        const resolved = {
          ...args,
          sourceId: args.sourceId || (sc.selectedSourceId && sc.selectedSourceId !== 'ALL' ? sc.selectedSourceId : ''),
          profileId: args.profileId !== undefined && args.profileId !== null ? args.profileId : (sc.selectedProfileId ?? 0),
          clobColumn: args.clobColumn || sc.selectedClobCol || null,
          osebaId
        };
        const out = await applyParameterUpdate(resolved);
        return {
          ...out,
          uiEffect: {
            type: 'NASTAVITVE_REFRESH',
            sourceId: resolved.sourceId,
            profileId: resolved.profileId ?? 0
          }
        };
      }
    },

    {
      name: 'poisci_kronologijo',
      label: 'Iskanje po kronologiji (KRONOLOGIJA / NAROC_KRONOLOGIJA)',
      mode: 'read',
      description:
        'Izvede iskanje po tabeli KRONOLOGIJA (Gastro/Kasa, Fakture, HIS, CRM) ali NAROC_KRONOLOGIJA (Naročila) s parametri DATUM_URA od..do, PROJEKT_ID, OBRAT_ID, OSEBA_ID, LIKE 1 in opcijskim LIKE 2 ter odpre/posodobi zavihek z rezultati na zaslonu.',
      parameters: {
        type: 'OBJECT',
        properties: {
          dbAlias: {
            type: 'STRING',
            description: 'Ciljna DB povezava (privzeto "GASTRO", lahko "DBRECEPC", "DBFAKT" ali drug skonfiguriran user).'
          },
          tableName: {
            type: 'STRING',
            enum: ['KRONOLOGIJA', 'NAROC_KRONOLOGIJA'],
            description: 'KRONOLOGIJA za Gastro/Kaso/HIS/Fakture/CRM, NAROC_KRONOLOGIJA za Naročila.'
          },
          datumOd: {
            type: 'STRING',
            description: 'Začetni datum ali datum z uro (npr. "25.11.2026" ali "25.11.2026 10:00").'
          },
          datumDo: {
            type: 'STRING',
            description: 'Končni datum ali datum z uro (npr. "26.12.2026" ali "25.12.2026 10:20").'
          },
          projektId: {
            type: 'INTEGER',
            description: 'Opcijski filter PROJEKT_ID.'
          },
          obratId: {
            type: 'INTEGER',
            description: 'Opcijski filter OBRAT_ID.'
          },
          osebaId: {
            type: 'INTEGER',
            description: 'Opcijski filter OSEBA_ID (npr. 9999).'
          },
          like1: {
            type: 'STRING',
            description: 'Primarni iskalni niz v OPIS_OPERACIJE (npr. "4679859" ali "PARADIŽNIK").'
          },
          like2: {
            type: 'STRING',
            description: 'Opcijski drugi LIKE pogoj v OPIS_OPERACIJE.'
          },
          like2Op: {
            type: 'STRING',
            enum: ['AND', 'OR', 'NOT'],
            description: 'Logični operator za drugi LIKE pogoj (privzeto AND).'
          },
          limit: {
            type: 'INTEGER',
            description: 'Največje število vrstic (privzeto 500).'
          },
          odpriNovZavihek: {
            type: 'BOOLEAN',
            description: 'Če je true, rezultat odpre v novem zavihku za primerjalno analizo.'
          },
          nazivZavihka: {
            type: 'STRING',
            description: 'Kratek naziv zavihka z rezultati (npr. "Gastro: 4679859").'
          }
        }
      },
      async execute(args = {}) {
        const res = await queryKronologija({
          dbAlias: args.dbAlias || 'GASTRO',
          tableName: args.tableName || 'KRONOLOGIJA',
          datumOd: args.datumOd || '',
          datumDo: args.datumDo || '',
          projektId: args.projektId !== undefined && args.projektId !== null ? args.projektId : '',
          obratId: args.obratId !== undefined && args.obratId !== null ? args.obratId : '',
          osebaId: args.osebaId !== undefined && args.osebaId !== null ? args.osebaId : '',
          like1: args.like1 || '',
          like2: args.like2 || '',
          like2Op: args.like2Op || 'AND',
          limit: args.limit || 500
        });

        const autoTitle =
          args.nazivZavihka ||
          `${res.tableName === 'NAROC_KRONOLOGIJA' ? 'Naročila' : res.dbAlias}: ${args.like1 || args.osebaId || 'Kronologija'}`;

        return {
          ok: res.ok,
          warning: res.error || null,
          summary: res.ok
            ? `V tabeli ${res.tableName} (${res.dbAlias}) najdenih ${res.rowCount} zapisov (${res.durationMs} ms).`
            : `Filter kronologije pripravljen (${res.error}).`,
          filters: res.filters,
          generatedSql: res.generatedSql,
          rowCount: res.rowCount,
          sampleRows: (res.rows || []).slice(0, 15).map((r) => ({
            kronologAi: r.KRONOLOG_AI,
            datumUra: r.DATUM_URA_FMT,
            projektId: r.PROJEKT_ID,
            obratId: r.OBRAT_ID,
            osebaId: r.OSEBA_ID,
            oseba: r.OSEBA_NAZIV || '',
            opis: r.OPIS_OPERACIJE
          })),
          uiEffect: {
            type: 'KRONOLOGIJA_TAB_RESULT',
            openNewTab: Boolean(args.odpriNovZavihek),
            tabTitle: autoTitle,
            payload: res
          }
        };
      }
    },

    {
      name: 'odpri_ali_izvedi_sql_select',
      label: 'Read-Only SQL Interpreter / SQL Predloga',
      mode: 'read',
      description:
        'Odpre SQL predlogo (npr. za NAROCZ_VR, NAROCN_VR, cenike, račune) ali po meri sestavljen SELECT stavek v novem zavihku SQL Interpreterja in ga po želji takoj varno izvede (dovoljen je izključno SELECT!).',
      parameters: {
        type: 'OBJECT',
        properties: {
          templateId: {
            type: 'STRING',
            description: 'Opcijski ID SQL predloge iz naše knjižnice (npr. "narocz_vr_pregled", "narocz_vr_iskanje_artikla", "narocn_pregled", "naroc_pogodba_ceniki").'
          },
          sql: {
            type: 'STRING',
            description: 'Prilagojen SELECT stavek (če ni podan, se uporabi izvirni SQL iz predloge templateId).'
          },
          dbAlias: {
            type: 'STRING',
            description: 'Ciljni DB uporabnik (npr. "GASTRO", "DBFAKT", "DBRECEPC").'
          },
          izvediTakoj: {
            type: 'BOOLEAN',
            description: 'Če je true, SELECT takoj izvede na bazi; če je false, stavek naloži v urejevalnik SQL Interpreterja za ročni pregled in urejanje.'
          },
          nazivZavihka: {
            type: 'STRING',
            description: 'Kratek naziv SQL zavihka (npr. "SQL: NAROCZ_VR").'
          },
          maxRows: {
            type: 'INTEGER',
            description: 'Največje število vrstic (privzeto 500).'
          }
        }
      },
      async execute(args = {}, context = {}) {
        const templates = loadSqlTemplates();
        const tpl = args.templateId ? templates.find((t) => t.id === args.templateId) : null;
        const sqlToUse = String(args.sql || tpl?.sql || '').trim();
        const alias = args.dbAlias || tpl?.dbAlias || 'GASTRO';

        const check = validateSelectOnlySql(sqlToUse);
        if (!check.ok) {
          throw new Error(check.error);
        }

        const tabTitle = args.nazivZavihka || (tpl ? `SQL: ${tpl.naziv.slice(0, 26)}` : 'SQL Interpreter');

        if (!args.izvediTakoj) {
          return {
            summary: `SQL predloga pripravljena v zavihku "${tabTitle}" za pregled in urejanje.`,
            sql: check.cleanSql,
            dbAlias: alias,
            uiEffect: {
              type: 'SQL_TAB_OPEN',
              tabTitle,
              dbAlias: alias,
              sql: check.cleanSql,
              executed: false,
              result: null
            }
          };
        }

        try {
          const osebaId = context.user?.osebaId || context.user?.id || 0;
          const execRes = await executeReadOnlySelect({
            sql: check.cleanSql,
            dbAlias: alias,
            maxRows: args.maxRows || 500,
            osebaId
          });
          return {
            summary: `SELECT na ${alias} vrnil ${execRes.rowCount} vrstic (${execRes.durationMs} ms).`,
            dbAlias: alias,
            columns: execRes.columns,
            rowCount: execRes.rowCount,
            sampleRows: execRes.rows.slice(0, 15),
            uiEffect: {
              type: 'SQL_TAB_OPEN',
              tabTitle,
              dbAlias: alias,
              sql: check.cleanSql,
              executed: true,
              result: execRes
            }
          };
        } catch (err) {
          return {
            summary: `SQL stavek je pripravljen v zavihku "${tabTitle}" (izvedba ni uspela: ${err.message}).`,
            sql: check.cleanSql,
            dbAlias: alias,
            error: err.message,
            uiEffect: {
              type: 'SQL_TAB_OPEN',
              tabTitle,
              dbAlias: alias,
              sql: check.cleanSql,
              executed: false,
              error: err.message,
              result: null
            }
          };
        }
      }
    },

    {
      name: 'opisi_tabelo_v_bazi',
      label: 'Branje stolpcev tabele in ROS SQL znanja',
      mode: 'read',
      description:
        'Prebere dejanska imena stolpcev in podatkovne tipe izbrane tabele neposredno iz baze (USER_TAB_COLUMNS / INFORMATION_SCHEMA), poišče tabele po vzorcu (npr. "%RAC%") ter vrne poslovna JOIN pravila iz interne baze znanja sqlKnowledge.json. Vedno pokliči pred sestavljanjem novega SELECT stavka!',
      parameters: {
        type: 'OBJECT',
        properties: {
          tabela: {
            type: 'STRING',
            description: 'Točno ime tabele za branje stolpcev (npr. "RACGLAVA", "NAROCZ_VR", "NAROC_GL").'
          },
          vzorecTabel: {
            type: 'STRING',
            description: 'Opcijski vzorec za iskanje imen tabel v shemi (npr. "%RAC%", "%NAROC%", "%FAKT%").'
          },
          dbAlias: {
            type: 'STRING',
            description: 'Ciljni DB uporabnik (privzeto "GASTRO").'
          }
        }
      },
      async execute(args = {}, context = {}) {
        const sc = context?.screenContext || {};
        const res = await inspectTableSchema({
          tableName: args.tabela || '',
          tablePattern: args.vzorecTabel || '',
          dbAlias: args.dbAlias || sc.dbAlias || 'GASTRO'
        });
        return {
          summary: res.tableName
            ? `Tabela ${res.tableName} (${res.dbAlias}): ${res.columns.length} stolpcev, ${res.knowledge.length} pravil znanja.`
            : `Najdenih ${res.tables.length} tabel in ${res.knowledge.length} sklopov znanja.`,
          ...res
        };
      }
    },

    {
      name: 'seznam_sql_predlog_in_shranjenih',
      label: 'Seznam SQL predlog in shranjenih poizvedb',
      mode: 'read',
      description:
        'Vrne vse razpoložljive vgrajene SQL predloge (npr. NAROCZ_VR, ceniki, kasa) in shranjene uporabniške poizvedbe iz tabele ROSUTIL_SQL.',
      parameters: {
        type: 'OBJECT',
        properties: {
          iskanje: {
            type: 'STRING',
            description: 'Opcijski iskalni filter po nazivu ali opisu.'
          }
        }
      },
      async execute(args = {}, context = {}) {
        const templates = loadSqlTemplates();
        const saved = await listSavedQueries({
          osebaId: context.user?.osebaId || 0,
          search: args.iskanje || ''
        }).catch(() => ({ items: [] }));

        const q = String(args.iskanje || '').trim().toLowerCase();
        const filteredTpl = q
          ? templates.filter(
              (t) =>
                t.id.toLowerCase().includes(q) ||
                t.naziv.toLowerCase().includes(q) ||
                t.opis.toLowerCase().includes(q) ||
                t.sql.toLowerCase().includes(q)
            )
          : templates;

        return {
          summary: `Na voljo ${filteredTpl.length} SQL predlog in ${saved.items.length} shranjenih poizvedb.`,
          templates: filteredTpl.map((t) => ({
            id: t.id,
            kategorija: t.kategorija,
            naziv: t.naziv,
            dbAlias: t.dbAlias,
            opis: t.opis,
            sql: t.sql
          })),
          savedQueries: saved.items.slice(0, 30)
        };
      }
    },

    {
      name: 'shrani_sql_poizvedbo',
      label: 'Shranjevanje poizvedbe v ROSUTIL_SQL',
      mode: 'confirm',
      description:
        'Pripravi predogled in po potrditvi shrani ponavljajočo se SQL ali kronološko poizvedbo v tabelo ROSUTIL_SQL.',
      parameters: {
        type: 'OBJECT',
        required: ['naziv', 'sqlText'],
        properties: {
          naziv: { type: 'STRING', description: 'Kratek naziv poizvedbe.' },
          opis: { type: 'STRING', description: 'Podrobnejši opis poizvedbe.' },
          sqlText: { type: 'STRING', description: 'SELECT stavek za shranjevanje.' },
          dbAlias: { type: 'STRING', description: 'Ciljna baza (npr. GASTRO).' },
          tip: { type: 'STRING', enum: ['KRONOLOGIJA', 'SQL_SELECT'] },
          javno: { type: 'BOOLEAN', description: 'Ali je poizvedba vidna vsem serviserjem (privzeto true).' }
        }
      },
      async preview(args = {}) {
        const check = validateSelectOnlySql(args.sqlText || '');
        if (!check.ok) throw new Error(check.error);
        const roles = getRoleAliases();
        return {
          title: `Shrani poizvedbo: ${args.naziv}`,
          summary: `Tabela: \`${roles.savedQueriesDbAlias}.ROSUTIL_SQL\``,
          rows: [
            { label: 'Naziv', value: args.naziv },
            { label: 'Ciljna baza', value: args.dbAlias || 'GASTRO' },
            { label: 'Vidnost', value: args.javno !== false ? 'Javno (vsi serviserji)' : 'Zasebno' }
          ],
          warnings: []
        };
      },
      async execute(args = {}, context = {}) {
        const osebaId = context.user?.osebaId || context.user?.id || 0;
        const saved = await saveQuery({
          osebaId,
          javno: args.javno !== false,
          tip: args.tip || 'SQL_SELECT',
          naziv: args.naziv,
          opis: args.opis || '',
          sqlText: args.sqlText,
          dbAlias: args.dbAlias || 'GASTRO'
        });
        return {
          ok: true,
          summary: `Poizvedba **${args.naziv}** shranjena v \`${saved.targetDb}.ROSUTIL_SQL\` (ID=${saved.id}).`,
          uiEffect: { type: 'SAVED_QUERIES_REFRESH' }
        };
      }
    }
  ];
}

module.exports = {
  buildRosUtilsSystemPrompt,
  createRosUtilsTools
};
