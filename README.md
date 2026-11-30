# `RosUtils` — Servisni in administratorski AI pomočnik

Prenosno (*Zero-Install*) spletno orodje za servisno in administratorsko podporo na ekosistemu ROS (`ros-node-shared` + Google Gemini Function Calling).

## Funkcionalnosti

1. **Večbazni Setup in Gemini modeli (`/setup`):**
   - Priklop na poljubno število Oracle (`EE8MSWIN1250`, 11g/12c/19c+) ali MS SQL uporabnikov/shem (`GASTRO`, `DBRECEPC`, `DBFAKT`, `DBGKSK` ter poljubni dodatni aliasi).
   - Nastavljiva ciljna baza za shranjene poizvedbe `ROSUTIL_SQL` (privzeto `GASTRO`, enostaven preklop na `DBRECEPC`).
   - Dvojna avtentikacija: lokalni servisni skrbniki v `config.json` (`localAdmins` z `BCrypt` NFKC) **in** prijava prek tabele `OSEBJE`.
   - Dinamična izbira modela (`gemini-3.8-flash`, `gemini-3.8-pro` ali novejši modeli prek Gemini API).

2. **Nastavitve `*INI` in Kasa `MOBINI` (`/nastavitve`):**
   - Trajni register nastavitvenih tabel `config/iniSources.json` + čarovnik za avtomatsko odkrivanje `*INI` in `MOBINI` tabel na izbranem DB uporabniku.
   - Podpira relacijske tabele (`NAROCILAINI`, `FAKTUREINI`, `CRMINI`), blagajniške JSON CLOB stolpce (`MOBILE_SETUP.MOBINI` s 3-stopenjskim dedovanjem `MOBINI0 -> MOBINI -> MOBINI2` ter `MOBILE.MOBINI`) in fizične stolpce `MOBILE_SETUP`.
   - Vgrajen slovar znanja za **498 parametrov** (`MOBINI` 270 + `MOBILE_SETUP` 35 + `NAROCILAINI` 97 + `FAKTUREINI` 96) s semantičnim in korenskim iskanjem (npr. `"pokaži mi parametre za cenike"`, `"cena2"`).
   - Varno urejanje parametrov po načelu **Predogled → Potrdi** z revizijskim zapisom v `KRONOLOGIJA`.

3. **Kronologija z več zavihki, `ROSUTIL_SQL` in Read-Only SQL Interpreter (`/kronologija`):**
   - Iskanje po `KRONOLOGIJA` in `NAROC_KRONOLOGIJA` z vsemi parametri: `DATUM_URA` od..do (datum ali datum + ura), `PROJEKT_ID`, `OBRAT_ID`, `OSEBA` (`F2` iskalnik), `LIKE 1` in opcijski `LIKE 2` (`AND` / `OR` / `NOT`).
   - Več zavihkov (*Multi-Tab*) za vzporedno analizo in izvoz v `.xlsx` ter `EE8MSWIN1250` `.csv`.
   - Shranjevanje ponavljajočih se poizvedb v tabelo `ROSUTIL_SQL`.
   - **Read-Only SQL Interpreter** (strogo dovoljen samo `SELECT`, blokirani vsi `DELETE`, `UPDATE`, `INSERT`, `DROP`, `EXEC`, `FOR UPDATE`, `SELECT INTO`) s knjižnico predlog `config/sqlTemplates.json` (vključno z `NAROCZ_VR`).

## Razvojni zagon in gradnja prenosnega *Zero-Install* paketa

```powershell
# Avtomatski testi
npm test

# Lokalni razvojni zagon (http://127.0.0.1:3028)
npm start

# Gradnja prenosnega Zero-Install ZIP paketa (esbuild + node.exe + Oracle 11g / VC++ x64 DLL)
npm run build:portable
```

Na servisnem strežniku naročnika razpakirajte `dist-portable\RosUtils-Portable.zip` v poljubno mapo (npr. `C:\ROS\RosUtils\`) in zaženite **`Start_RosUtils.bat`** (brez Admin pravic in brez Windows Firewall sprememb).
