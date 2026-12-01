# Navodila za serviserja in administratorja: `RosUtils`

**`RosUtils`** je servisno in administratorsko orodje z vgrajenim **AI pomočnikom (Google Gemini)** za hitro diagnostiko in vzdrževanje sistemov ROS (Gastro/Kasa, Naročila, Fakture, HIS/Recepcija, CRM) na bazah **Oracle (`EE8MSWIN1250`)** in **MS SQL Server**.

---

## 1. Prijava in varnost sej

### Kako deluje prijava (`config.json` vs. baza `OSEBJE`)
Ob prvem zagonu je privzeta začetna prijava **`admin` / `admin`**. Prijava samodejno deluje v 2 korakih brez ročnega preklapljanja:
1. **Lokalni servisni računi v `config.json` (`localAdmins` + `admin`):** Če vpisano uporabniško ime obstaja v `config.json`, se geslo preveri izključno proti `config.json` (`BCrypt` NFKC) — dostop deluje tudi takrat, ko baza še ni povezana ali ko serviser ni vpisan v strankino tabelo `OSEBJE`.
2. **Bazična prijava (`OSEBJE`):** Če uporabnika ni v `config.json`, sistem samodejno preveri tabelo `OSEBJE` v bazi, ki je nastavljena v **`/setup` → Baza za prijavo `OSEBJE` (`authDbAlias`)**.

> **Varnost sej:** Med aktivnim delom v brskalniku teče uporabniški *Keep-Alive*, ki preprečuje odjavo med delom. Ob zaprtju zavihka ali brskalnika se seja zaklene in ob ponovnem odpiranju zahteva ponovno prijavo.

---

## 2. Prva nastavitev okolja (`/setup`)

V zgornji vrstici kliknite **⚙️ Setup** (`/setup`):

### 2.1 Privzeti tip baze, Vloge baz in Gemini API
* **Privzeti tip baze:** `ORACLE` ali `MSSQL`.
* **Vloge baz:**
  * *Primarna podatkovna baza* — privzeto `GASTRO`.
  * *Baza za `ROSUTIL_SQL` (shranjene poizvedbe)* — v 1. fazi privzeto `GASTRO`, kadarkoli preklopno na `DBRECEPC`.
  * *Baza za prijavo `OSEBJE`* — privzeto `GASTRO`, nastavljivo na `DBRECEPC`.
* **Oracle Client:** Privzeto `64-bit Instant Client` (v prenosnem paketu se samodejno zazna `runtime\instantclient_19_24` za Oracle 11g; za Oracle 12c/19c+ deluje tudi `Thin` način).
  * **S `tnsnames.ora`:** Polje `TNS_ADMIN` kaže na mapo s `tnsnames.ora`, na kartici uporabite TNS alias (npr. `ROS`).
  * **Brez `tnsnames.ora` (čisti oddaljeni PC):** V polja **Direktni priklop brez `tnsnames.ora`** vpišite **`Oracle Server IP / DNS`**, **`Port` (`1521`)**, **`Service / SID`** in izberite **`SERVICE`** ali **`SID`** (ali pa neposredno na kartici v polje `Oracle TNS ali IP:1521/SERVICE` vpišite npr. `192.168.1.10:1521/ORCL`).
* **Privzeti MS SQL Server:** Vnesite skupni `Host/Instance`, `Port`, `MS SQL User` (npr. `sa`) in `MS SQL Geslo` — veljajo za vse MS SQL povezave, če na posamezni kartici niso prepisani.
* **Google Gemini API:**
  * Vnesite `GEMINI_API_KEY` (shrani se šifrirano z `AES-256-GCM` v `config.json` in nikoli ne zapusti strežnika).
  * Izberite privzeti model (npr. `gemini-3.8-flash`) in seznam hitrih modelov za preklopnik v glavi AI klepeta (`gemini-3.8-flash`, `gemini-3.8-pro`, ...).

### 2.2 Podatkovne povezave (poljubni Oracle / MS SQL uporabniki)
* Na vsaki kartici (`GASTRO`, `DBRECEPC`, `DBFAKT`, `DBGKSK` ali dodatni lastni povezavi npr. `WELLNESS`, `HIS`, `MSSQL_KASA`) lahko izberete:
  * **`sameAs`** (deli povezavo in geslo z obstoječo povezavo, npr. `GASTRO`), ali **lastnega uporabnika**,
  * **Tip te povezave (`ORACLE` ali `MSSQL`)** — hkrati lahko uporabljate več Oracle in MS SQL povezav.
* Klik na **🧪 Testiraj** takoj preizkusi vrednosti, vpisane v kartici (tudi še pred klikom na **💾 Shrani**).
* Če ste `config.json` urejali ročno v urejevalniku besedila, kliknite **🔄 Osveži iz `config.json`** na vrhu strani.

### 2.3 Lokalni servisni skrbniki (`config.json`)
V 3. razdelku dodajte svoj servisni račun (uporabniško ime, geslo, privzeti `OSEBA_ID`, npr. `9999`), da niste odvisni od tabele `OSEBJE` pri naročniku. Priporočamo, da ob prvem zagonu zamenjate privzeto geslo računa `admin`.

---

## 3. Modul Nastavitve (`*INI` in Kasa `MOBINI`) — `/nastavitve`

### 3.1 Iskanje in filtriranje parametrov
* **Izbira vira:** Izberite **🌐 Vsi aktivni viri** ali posamezno tabelo:
  * `NAROCILAINI`, `FAKTUREINI`, `CRMINI`,
  * `MOBILE_SETUP.MOBINI` (Kasa prodajna mesta — prikazuje tudi 3-stopenjsko dedovanje `MOBINI0 -> MOBINI`),
  * `MOBILE.MOBINI / MOBINI2` (Kasa posamezne naprave),
  * `MOBILE_SETUP` (fizični stolpci: `TOCILNICA_ID`, `FISKALIZACIJA`, `F_POS_ID`, `POPUST99` ...).
* **Iskanje po pomenu ali ključu:** Vpišite pojem v iskalnik (npr. `cenike`, `cena2`, `furs`, `rok dobave`) — iskanje pregleda `KLJUC`, `OPIS` iz baze in vgrajeni katalog **498 opisanih parametrov** (podpira šumnike in sklanjatve).
* **AI pomočnik na desni:**
  * Ko imate izbran **konkreten vir in profil** (npr. `Kasa — Naprave JSON` in `MOBILE_ID = 5`), AI išče in predlaga spremembe **izključno za ta izbrani vir in profil**.
  * Ko je izbrano **🌐 Vsi aktivni viri**, AI išče čez vse registrirane tabele.
  * Primeri vprašanj:
    * *"Pokaži mi parametre za cenike"*
    * *"cena2"*
    * *"Na izbranem prodajnem mestu vklopi CENA2VIKEND na D"*

### 3.2 Varno urejanje parametrov (*Predogled → Potrdi*)
* Kliknite **✏️ Uredi** na vrstici (ali naročite spremembo v AI klepetu).
* Sistem vedno najprej prikaže **Predogled** (`Stara vrednost → Nova vrednost` + opozorila, npr. pri globalnem `MOBILE_SETUP_ID = 0`).
* Šele po kliku na **Potrdi** se sprememba zapiše v bazo in zabeleži v `KRONOLOGIJA`.

### 3.3 Expertni `{ } JSON (Expert)` prikaz (samo za `MOBINI` vire)
Ko je izbran katerikoli `MOBINI` vir (`MOBILE_SETUP.MOBINI` ali `MOBILE.MOBINI / MOBINI2`), se v zgornji vrstici prikaže preklopnik **`📋 Grid` | `{ } JSON (Expert)`**:
* **✨ Formatiraj** — uredi zamike in preveri JSON sintakso.
* **📋 Kopiraj JSON** — kopira celoten JSON (idealno za prenos nastavitev z enega prodajnega mesta/naprave na drugo).
* **➕ Vstavi šablono** — na vrh seznama vstavi `{ "naziv": "NOV_PARAMETER", "vrednost": "D", "opis": "" }` za hitro kopiranje in preimenovanje.
* **🔍 1. Preveri diff → 💾 2. Potrdi in shrani JSON** — pred shranjevanjem natančno prikaže vse dodane (`+`), spremenjene (`~`) in odstranjene (`-`) ključe ter opozori na morebitne podvojene ključe.

### 3.4 Trajni register INI tabel (`🗂️ Register INI tabel`)
Če pri naročniku obstajajo dodatne `*INI` ali `MOBINI` tabele (tudi na drugih Oracle/MS SQL uporabnikih):
1. Odprite **🗂️ Register INI tabel**.
2. Izberite DB uporabnika in kliknite **Preišči shemo** — čarovnik najde vse tabele `%INI` in stolpce `MOBINI`/`MOBINI2`.
3. S klikom **+ Dodaj v register** se tabela trajno shrani v `config/iniSources.json`.

---

## 4. Modul Kronologija, Več zavihkov in SQL Interpreter — `/kronologija`

### 4.1 Iskanje po kronologiji (`KRONOLOGIJA` in `NAROC_KRONOLOGIJA`)
* Izberite **DB Uporabnika** in tabelo (**`KRONOLOGIJA`** za Gastro/Kaso/Fakture/HIS/CRM ali **`NAROC_KRONOLOGIJA`** za Naročila).
* Vnesite filtre:
  * **`DATUM_URA` od .. do:** Podpira samo datum (`25.11.2026` → samodejno `00:00:00` do `23:59:59`) ali točen datum in uro (`25.11.2026 10:00` – `25.12.2026 10:20`). Na voljo so hitri gumbi *Danes*, *Zadnja 1h*, *7 dni*.
  * **`PROJEKT_ID`**, **`OBRAT_ID`**, **`OSEBA`** (vnos `OSEBA_ID` ali tipka **`F2`** za iskalnik osebja).
  * **1. `LIKE` pogoj** (npr. `4679859` ali `PARADIŽNIK`) in opcijski **2. `LIKE` pogoj** (`AND LIKE`, `OR LIKE`, `NOT LIKE`).
* Pritisnite **`F9`** (ali kliknite **🔍 Išči** / **➕ V nov tab** za vzporedno analizo v več zavihkih).
* Primeri za AI pomočnika:
  * *"v gastru iščem vse zapise za račun št. 4679859 v datumskem obdobju: 25.11.2026 - 26.12.2026"*
  * *"v gastru iščem vse zapise za račun št. 4679859 v datumskem obdobju: 25.11.2026 10:00 - 25.12.2026 10:20"*
  * *"v naročilih (NAROC_KRONOLOGIJA) iščem vse podatke za PARADIŽNIK in oseboId: 9999"*

### 4.2 Read-Only SQL Interpreter (`🔒 SELECT ONLY`) in parametri (`:param`)
Odprite nov zavihek **➕ SQL Interpreter (`SELECT`)** ali izberite predlogo v **📚 SQL Predloge** (npr. `RACGLAVA`, `NAROCZ_GL + NAROCZ_VR`, `NAROC_GL + NAROC_VR`, `NAROC_POGODBA` ...):
* **Varnostna zaščita:** Dovoljeni so izključno bralni stavki `SELECT` (in `WITH ... SELECT`). Vsi `DELETE`, `UPDATE`, `INSERT`, `DROP`, `ALTER`, `EXEC`, `FOR UPDATE` in `SELECT ... INTO` so strogo blokirani.
* **SQL Parametri (`:param` ali `@param`):**
  * Če poizvedba vsebuje parametre (npr. `SELECT * FROM RACGLAVA WHERE RACUN_ID = :racun_id`), se ob pritisku **`F9`** samodejno odpre okno **Vnos SQL parametrov**.
  * Sistem samodejno predlaga tip (`INT`, `FLOAT`, `STRING`, `DATE`, `DATETIME`, `SEZNAM ŠTEVIL (IN)` za `IN (:seznam)` ali `NULL`), tip pa lahko kadarkoli spremenite ročno.
  * Vnesene vrednosti se na zavihku zapomnijo za hitro ponavljanje z `F9`.

### 4.3 Shranjene poizvedbe (`💾 ROSUTIL_SQL`) in izvoz
* Ponavljajoče se poizvedbe kronologije ali SQL Interpreterja shranite s klikom **💾 Shrani** v tabelo `ROSUTIL_SQL` (javno za vse serviserje ali zasebno) in jih kadarkoli prikličete v nov zavihek prek **💾 Shranjeni SQL**.
* Rezultate vsakega zavihka lahko takoj filtrirate po stolpcih (`🔍...` pod glavo tabele) ali izvozite v **📊 XLSX** in **📄 CSV (`EE8MSWIN1250`)**.

---

## 5. Širjenje interne baze SQL znanja (za AI pomočnika in SQL Interpreter)

Serviserji lahko nabor znanja in preverjenih `SELECT` poizvedb širijo sproti brez programiranja na tri načine:

### 5.1 Dodajanje, iskanje, izvoz in uvoz SQL predlog (`sqlTemplates.json` + `sqlTemplates.custom.json`)
Sistem loči med dvema datotekama predlog:
* **`config/sqlTemplates.json` (`🌐 ROS`):** Sistemske ROS predloge, ki so del uradnega paketa `RosUtils` (GitHub / `RosUtils-Portable.zip`).
* **`config/sqlTemplates.custom.json` (`⭐ Lokalna`):** Lokalne predloge, ki jih dodate pri naročniku. Ta datoteka **ni vključena v ZIP paket**, zato je nadgradnja `RosUtils` **nikoli ne prepiše**.

Kako upravljate predloge v oknu **`📚 SQL Predloge`**:
1. **Iskanje in filtriranje:** V vrhu okna lahko iščete po nazivu, opisu, kategoriji, imenu tabele ali SQL stavku ter filtrirate po **Kategoriji** ali **Viru** (`Vsi viri`, `🌐 ROS sistemske`, `⭐ Lokalne (naročnik)`).
2. **Dodajanje nove predloge:** Ko v SQL Interpreterju sestavite uporaben `SELECT` stavek (po želji s parametri `:racun_id`, `:narocz_id`, `:datum_od` ...), kliknite **`📚 + Kot predloga`** (ali **`📚 SQL Predloge` → `➕ Nova predloga`**). Vnesite **Kategorijo**, **Naziv** in jasen **Opis s ključnimi besedami** (npr. *"storno računa, blagajna, FURS, natakar"*). Predloga se shrani v `config/sqlTemplates.custom.json` in je takoj na voljo tako v SQL Interpreterju kot AI pomočniku.
3. **Varnostna kopija in prenos na novo instalacijo (`⬇ Izvozi` / `⬆ Uvozi JSON`):**
   * S klikom **`⬇ Izvozi lokalne`** (ali **`⬇ Izvozi vse`**) prenesete JSON datoteko z vsemi predlogami.
   * Po novi namestitvi ali na drugem strežniku kliknete **`⬆ Uvozi JSON`** in izberete izvoženo JSON datoteko — sistem preveri, da so vsi stavki varni `SELECT` stavki, in jih uvozi v `config/sqlTemplates.custom.json`.
   * Lokalne predloge lahko kadarkoli izbrišete z gumbom **`🗑️ Briši`**.

**Primeri iskanja predloge prek AI Chat Bota:**
* *"Katere SQL predloge imaš za naročila?"* → AI pokliče orodje `poisci_sql_predloge` in izpiše seznam ustreznih predlog z opisi.
* *"Poišči predlogo za naročila strank (`NAROCZ_GL`) in mi jo odpri v SQL zavihku."* → AI najde predlogo in jo odpre neposredno v novem zavihku SQL Interpreterja.
* *"Imaš predlogo za pogodbe dobaviteljev ali za zadnje račune v GASTRO?"* → AI poišče ujemajoče predloge (tudi med lokalnimi v `sqlTemplates.custom.json`) in ponudi zagon ali odprtje.
* *"Poišči predlogo za storno račune in jo odpri za datum od 01.11.2026."* → AI poišče vašo lokalno predlogo po ključnih besedah iz opisa in pripravi `SELECT` stavek v SQL zavihku.

### 5.2 Živo branje stolpcev baze (`opisi_tabelo_v_bazi`) in ROS slovar (`data/sqlKnowledge.json`)
* Kadar od AI pomočnika zahtevate nov `SELECT`, za katerega predloge še ni, AI samodejno pokliče bralno orodje **`opisi_tabelo_v_bazi`**, ki v bazi sproti preveri točna imena tabel (`USER_TABLES`) in stolpcev (`USER_TAB_COLUMNS` / `ALL_SYNONYMS` na Oracle, `INFORMATION_SCHEMA` na MS SQL) — zato si ne izmišljuje neobstoječih stolpcev.
* V datoteki **`data/sqlKnowledge.json`** lahko servisna ekipa dodatno zapisuje poslovna pravila, `JOIN` povezave in pomene šifer/statusov po področjih (npr. `STATUS_NAROCILA`, `RACGLAVA`, `FAKTGL`). AI si ob vsakem vprašanju prebere le relevanten sklop iz te datoteke.

### 5.3 Deljenje znanja med serviserji (GitHub)
* Po dodajanju novih SQL predlog v `config/sqlTemplates.json` ali pravil v `data/sqlKnowledge.json` poženite **`git_commit.bat`**; ostali serviserji pa s **`git_pull.bat`** (oz. novim `install\RosUtils-Portable.zip`) takoj prejmejo vse posodobitve.

---

## 6. Preklop Gemini modela v AI klepetu
V glavi desnega AI predala lahko kadarkoli med delom preklopite model (npr. iz hitrega `gemini-3.8-flash` na zmogljivejši `gemini-3.8-pro` ali novejši model). Gumb **↻** poleg izbirnika osveži seznam vseh modelov, ki so na voljo na vašem `GEMINI_API_KEY`.
