# Navodila za namestitev `RosUtils` na Windows brez Node.js (*Zero-Install Portable*)

Ta navodila opisujejo prenos in zagon orodja **`RosUtils`** na servisnem ali aplikacijskem Windows strežniku pri naročniku, kjer **Node.js ni nameščen** in kjer pogosto **nimate skrbniških pravic (`Local Administrator`)** za nameščanje programov ali spreminjanje požarnega zidu.

---

## 1. Kaj vsebuje prenosni paket `install\RosUtils-Portable.zip`

Prenosni paket je popolnoma samostojen (*Zero-Install*) in že vsebuje vse potrebne komponente:
* **`runtime\node.exe`** — prenosni 64-bitni Node.js (brez `.msi` inštalacije in brez vpisov v Windows Register).
* **`src\server.js`** — celotna strežniška koda in knjižnice, združene z `esbuild` v **eno samo datoteko** (hitro razpakiranje prek RDP).
* **`runtime\instantclient_19_24\`** — očiščen 64-bitni Oracle Instant Client (za podporo starejšemu **Oracle 11g**) + priložene 64-bitne Visual C++ knjižnice (`vcruntime140.dll`, `vcruntime140_1.dll`, `msvcp140.dll`), da povezava deluje tudi na strežnikih, kjer je nameščen samo 32-bitni Oracle/VC++ za Delphi programe.
* **`public\vendor\` in `vendor\`** — lokalne offline UI skripte (`alpine.min.js`, `tailwindcss.js`, `ros-grid-filter.js`, `ros-pickers.js`), zato vmesnik deluje tudi brez dostopa do zunanjih CDN-jev.
* **`data\` in `config\`** — katalog 498 opisanih ROS parametrov (`MOBINI`, `MOBILE_SETUP`, `NAROCILAINI`, `FAKTUREINI`) ter predloge SQL poizvedb (`sqlTemplates.json`).
* **`Start_RosUtils.bat`** — enoklikni zaganjalnik.

### Zahteve na ciljnem Windows strežniku
* **OS:** 64-bitni Windows 10/11 ali Windows Server 2016 / 2019 / 2022.
* **Brskalnik:** Sodoben brskalnik na strežniku (**Microsoft Edge (Chromium)**, **Google Chrome** ali **Firefox**). *(Internet Explorer 11 ni podprt).*
* **Windows pravice:** **Skrbniške pravice NISO potrebne.** Zadostuje navadna pisalna in zagonska pravica (`Modify` / `Read & Execute`) na mapi, kamor razpakirate paket.
* **Požarni zid (Firewall):** **Sprememb v Windows Firewallu NI.** Strežnik posluša strogo na lokalnem naslovu **`127.0.0.1:3028`** (loopback — ni viden navzven v omrežje in ne sproži UAC okna).
* **Internet (samo za AI klepet):** Izhodni HTTPS (`port 443`) do `generativelanguage.googleapis.com`. Če strežnik nima interneta, vsa ročna orodja (Kronologija, `*INI`/`MOBINI` z 498 opisi, JSON urejevalnik, `ROSUTIL_SQL` in SQL Interpreter) delujejo 100 % offline.

---

## 2. Postopek namestitve (korak za korakom)

### Korak 1: Priprava in prenos ZIP paketa
1. Na razvojnem računalniku ustvarite svež prenosni paket z zagonom:
   * `install\01_build_portable_zip.bat` (ali `npm run build:portable` v korenu projekta).
   * Nastane datoteka **`install\RosUtils-Portable.zip`** (~65 MB z vključenim Oracle 11g odjemalcem).
2. Datoteko `RosUtils-Portable.zip` prenesite na servisni aplikacijski strežnik naročnika (prek RDP kopiranja ali interne mape).

### Korak 2: Odklepanje ZIP-a (*Unblock*) in razpakiranje
> **Pomembno za Windows SmartScreen:** Pred razpakiranjem priporočamo, da na datoteki `RosUtils-Portable.zip` kliknete z **desnim gumbom miške → Lastnosti (*Properties*) → obkljukate *Odkleni (Unblock)* → V redu**, ali jo razpakirate s `7-Zip`. *(Zaganjalnik `Start_RosUtils.bat` sicer samodejno požene tudi `Unblock-File`).*

1. Razpakirajte vsebino arhiva v poljubno mapo s pisalnimi pravicami, npr.:
   ```text
   C:\ROS\RosUtils\
   ```
   *(ali `D:\Servis\RosUtils\`)*.
2. Preverite, da se v mapi nahaja datoteka **`Start_RosUtils.bat`** ter podmapi `runtime\` in `src\`.

### Korak 3: Prvi zagon
1. Dvakrat kliknite **`Start_RosUtils.bat`**.
2. Odpre se črno konzolno okno z napisom:
   ```text
   [ROSUTILS] Strežnik posluša na http://127.0.0.1:3028
   ```
   in čez 2 sekundi se samodejno odpre lokalni brskalnik na naslovu **`http://127.0.0.1:3028`**.
3. Če `RosUtils` na tem strežniku že teče (npr. v drugi RDP seji), `Start_RosUtils.bat` to samodejno zazna in le odpre brskalnik na obstoječo instanco brez napake.

### Korak 4: Prva prijava in konfiguracija baz (`/setup`)
1. Ob prvem zagonu kliknite **⚙️ Setup** (ali se prijavite z začetnim računom **`admin` / `admin`** in nato odprite `/setup`).
2. **Oracle povezava:**
   * `RosUtils` samodejno uporabi priloženi 64-bitni `runtime\instantclient_19_24` (deluje na Oracle 11g, 12c, 19c+).
   * **Če na računalniku NI nameščenega `tnsnames.ora`:** V 1. sklopu pod **Oracle Client nastavitve → Direktni priklop brez `tnsnames.ora`** vnesite **`Oracle Server IP / DNS`**, **`Port` (`1521`)**, **`Service / SID`** (npr. `ORCL` ali `ROS`) ter izberite `SERVICE` ali `SID` in kliknite **Shrani splošne nastavitve** — ali pa neposredno v polje `Oracle TNS ali IP:1521/SERVICE` na kartici vpišite `192.168.x.y:1521/ORCL`.
   * **Če `tnsnames.ora` že obstaja:** V polju `TNS_ADMIN` preverite pot do mape (npr. `C:\app\client\pc\product\12.1.0\client_1\network\admin`) in uporabite TNS alias (npr. `ROS`).
   * Na kartici `GASTRO` vnesite `Oracle User` (npr. `GASTS`) in `Oracle Geslo`, kliknite **🧪 Testiraj** ter **💾 Shrani**.
3. **MS SQL povezava:**
   * V 1. razdelku izberite `MSSQL` (ali na posamezni kartici izberite tip `MSSQL`), vnesite `MS SQL Host`, `Port`, `MS SQL User`, `MS SQL Geslo` in `Database`, kliknite **🧪 Testiraj** ter **💾 Shrani**.
4. **Varnost na strežniku naročnika:**
   * V 3. razdelku (`/setup`) nastavite močno geslo za `admin` oz. dodajte svoj servisni račun v `localAdmins`.
   * V 1. razdelku vnesite `GEMINI_API_KEY` (shrani se šifrirano v `config\config.json`).

---

## 3. Zaustavitev, posodobitev in odstranitev

* **Zaustavitev:** Preprosto zaprite konzolno okno `Start_RosUtils.bat` (ali pritisnite `Ctrl+C`). Če RDP sejo pozabite zapreti, se proces po privzetih **120 minutah neaktivnosti** samodejno ugasne (*Idle Shutdown*).
* **Posodobitev na novejšo verzijo:** Ohranite datoteki `config\config.json` in `config\iniSources.json`, preostale datoteke v mapi pa prepišite iz novega `RosUtils-Portable.zip`.
* **Popolna odstranitev:** Ugasnite program in izbrišite mapo `C:\ROS\RosUtils\` — na strežniku ne ostane nobena sled v registru ali Windows servisih.

---

## 4. Najpogostejši zapleti in hitre rešitve

| Težava | Vzrok | Rešitev |
|---|---|---|
| Modro okno *Windows SmartScreen* ob zagonu | Windows zastavica *Mark-of-the-Web* na ZIP datoteki | Desni klik na ZIP → Lastnosti → *Odkleni (Unblock)*, nato ponovno razpakiraj. |
| `DPI-1047: Cannot locate a 64-bit Oracle Client library` | Manjka `instantclient_19_24` ali `vcruntime140.dll` | Uporabite polni `RosUtils-Portable.zip` (vsebuje `runtime\instantclient_19_24\` + VC++ x64 DLL) ali za Oracle 12c+ v `/setup` izberite `Thin` način. |
| `ORA-12154: TNS:could not resolve the connect identifier` | Napačna pot `TNS_ADMIN` | V `/setup` vnesite točno pot do mape s `tnsnames.ora` (ali v polje ConnectString vnesite neposreden zapis `streznik:1521/ORCL`). |
| AI klepet javi napako povezave | Strežnik nima izhodnega HTTPS dostopa (port 443) do Googla | Vsa ročna orodja (Kronologija, `*INI`/`MOBINI`, JSON urejevalnik, SQL Interpreter) delujejo normalno brez AI-ja. |
| Brskalnik na strežniku prikaže prazen zaslon | Odprlo se je v starem Internet Explorerju 11 | Kopirajte naslov `http://127.0.0.1:3028` v **Microsoft Edge** ali **Google Chrome**. |
