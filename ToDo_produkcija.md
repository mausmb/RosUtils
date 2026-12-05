# ToDo — Produkcijske dodelave za ROS Web aplikacije

> Velja za celotno paleto ROS spletnih aplikacij na osnovi `@ros/core` in `@ros/skupni` (**Naročila**, **Naročila Zahtevki**, **CRM**, **Fakture**, **RosUtils**).
> Priporočena produkcijska arhitektura: **Windows Service (vgrajeni/prenosni Node.js LTS + Oracle Instant Client `EE8MSWIN1250`) za sprednjim Reverse Proxy strežnikom (IIS / Nginx / Caddy)** ali **Docker Compose** na Linuxu.

---

## 1. Gostovanje, storitve in nadzor delovanja

- [x] **Windows Service namestitev (`NSSM` predloga)** — pripravljeno v `deploy/windows-service/install_service.bat` (z rotacijo logov `AppRotateFiles=1`, 10 MB, samodejni restart).
- [x] **Enoten `/health` in `/api/ready` + zaslon *"Nalaga..."* v `@ros/core`** — `readinessService.js` + `partials/loadingReady.ejs` (čaka na DB poole, INI in module pred izrisom strani).
- [x] **Pripravljene Reverse Proxy predloge (IIS, Nginx)** — `deploy/iis/web.config` in `deploy/nginx/ros-web.conf`.
- [ ] **Docker / Podman paket (opcijsko za Linux strežnike)**
  - Pripraviti enoten `Dockerfile` + `docker-compose.yml` z vgrajenim Node.js LTS, Oracle Instant Client 19/23, nastavljenim `NLS_LANG=SLOVENIAN_SLOVENIA.EE8MSWIN1250` in trajnim volumnom za `config/` ter `sessions/`.

---

## 2. Varnost, stabilnost več zavihkov in UX zaščita

- [x] **Rate-limiting na prijavni poti (`/login`)** — `securityMiddleware.createLoginRateLimiter()` v `@ros/core`.
- [x] **Varnostne HTTP glave** — `securityMiddleware.createSecurityHeadersMiddleware()` v `@ros/core`.
- [x] **Večzavihčna stabilnost sej (`FileSessionStore`)** — per-SID zaklepna vrsta + retry ob Windows `EBUSY`/`EPERM` (odprava izgubljenih sej pri dveh odprtih zavihkih, npr. dvojne Fakture / Naročila).
- [x] **Globalni Error Handler + modalni dialog za napake** — `errorHandler.js`, `partials/errorPage.ejs` in prestrezniki v `uiDialogs.ejs` (`ros:error`, `htmx:responseError`, `window.onerror`, `unhandledrejection`).
- [x] **Zaščita pred izgubo neshranjenega vnosa (`RosDirtyGuard`)** — `/vendor/ros-dirty-guard.js` + 3-gumbni dialog (*Shrani in nadaljuj / Zavrzi vnos / Ostani na strani*) + `RosMultiTabGuard` opozorilo pri istem odprtem dokumentu.
- [ ] **Windows Integrated Authentication (SSO / Kerberos) prek IIS / Nginx**
  - Poleg obstoječe Active Directory LDAP prijave podpreti samodejno prijavo v intranetu prek varnega proxy headerja (ko IIS/Nginx preveri domenskega uporabnika prek Kerberosa/NTLM in ga uskladi z `OSEBJE.UPORABNISKO_IME`).
- [ ] **Zaščita občutljivih datotek**
  - Preveriti NTFS pravice na mapi `config/` (`config.json`, `sqlTemplates.custom.json`) in `sessions/`, da ima dostop le servisni račun Windows storitve.

---

## 3. Skaliranje in upravljanje sej

- [ ] **Centralna shramba sej (DB ali Redis — za več instanc / HA)**
  - Za enojni strežnik zadostuje obstoječi `FileSessionStore` z aktivnim Keep-Alive.
  - Za Load Balancing (več vzporednih instanc iste aplikacije) ali Kubernetes/Docker replike dodati opcijski `DbSessionStore` (tabela v Oracle/MS SQL) ali `RedisSessionStore` v `@ros/core`.

---

## 4. Logiranje, vzdrževanje in nadgradnje

- [x] **Rotacija logov za Windows Service** — vključeno v `deploy/windows-service/install_service.bat` (NSSM `AppRotateFiles=1`, 10 MB).
- [x] **Enotna skripta za varno nadgradnjo in backup (`upgrade.bat`)** — pripravljeno v `deploy/windows-service/upgrade.bat`.
- [ ] **Enotni `RosWebApps` nadzorni panel (opcijsko)**
  - Pregled vseh nameščenih ROS spletnih modulov na strežniku (status, port, različica, hiter pregled zadnjih napak in gumb za ponovni zagon).
