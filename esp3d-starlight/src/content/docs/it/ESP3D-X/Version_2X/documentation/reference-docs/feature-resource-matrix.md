---
title: "Matrice di compatibilità delle funzionalità e delle risorse"
---

**Destinatari:** sviluppatori di firmware  
**Ultimo aggiornamento:** 21 marzo 2026  

Questo documento completa [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md), [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) e i flag di funzionalità CMake in `CMakeLists.txt` / `cmake/sanity_check.cmake`. Mappa **quali funzionalità possono coesistere**, quali sono **mutuamente esclusive a tempo di build** e quali dovrebbero **limitarsi o mettersi in pausa** a vicenda a runtime quando condividono la radio, lwIP, l'heap o il bus della flash.

---

## 1. Legenda (significato delle celle)

| Simbolo | Significato |
|--------|---------|
| **OK** | Supportate insieme; nessuna coordinazione speciale oltre al normale design dei task. |
| **BUILD⊥** | **Opzioni CMake** mutuamente esclusive — configura una o l'altra (il sanity check fallisce se entrambe sono attive). |
| **RISK** | Consentite in linea di principio, ma la **contesa** (CPU, buffer lwIP, frammentazione dell'heap) può causare latenza, `EAGAIN` o OOM — vedi le note. |
| **THROTTLE** | Un lato dovrebbe **cedere banda o CPU** mentre l'altro mantiene la priorità (policy, non sempre imposta nel codice). |
| **PAUSE** | Un lato dovrebbe **rinviare il lavoro** finché l'altro non ha terminato (spirito simile a FS `accessFS` / `releaseFS`). |
| **NO (runtime)** | Non praticabile con questa configurazione di prodotto (ad es. DRAM insufficiente) anche se i flag a tempo di compilazione potessero essere forzati. |
| **POLICY** | **Configurazione di prodotto target**: la combinazione è sconsigliata o dovrebbe essere disabilitata da una futura guardia di build/runtime; oggi potrebbe ancora compilare. |

---

## 2. Trasporto CNC vs ruolo WiFi (modello di prodotto previsto)

Il **collegamento CNC** (esattamente un percorso logico verso il controller della macchina) è uno tra:

- **Socket client** — TCP su **WiFi** STA verso il CNC (FluidNC, ecc.).
- **WebSocket client** — `ws://` su **WiFi** STA verso il CNC quando `WS_CLIENT_SERVICE` è ON (`SOCKET_CLIENT_SERVICE` deve essere OFF). Vedi [websocket_client.md](../codewiki/websocket_client.md).
- **Seriale** — UART verso il CNC.
- **Seriale USB** — USB CDC verso il CNC (quando abilitato).
- **Bluetooth** — SPP o BLE GATT verso il CNC (quando `BT_SERVICE` è usato al posto di WiFi).

### 2.1 WiFi non deve essere “condiviso” quando il CNC usa il socket client

**Regola di prodotto:** se il **socket client** è il trasporto CNC, **WiFi STA dovrebbe essere riservato a quella sessione TCP** e non usato contemporaneamente come canale **remote** generale (HTTP server, WebUI, WebDAV, discovery, upload pesanti). Altrimenti la contesa su lwIP, CPU ed heap entra in conflitto con il canale GCode realtime (vedi §4.2 nella matrice qui sotto).

**SKU preferita:**

| Trasporto CNC | Scopo di WiFi STA | Postura CMake tipica |
|---------------|------------------|----------------------|
| **Socket client** | **Solo CNC** (TCP in uscita) | `SOCKET_CLIENT_SERVICE=ON`, **`WEB_SERVICES=OFF`** (e opzioni dipendenti disattivate): nessun “remote su WiFi” in parallelo sullo stesso firmware. |
| **Seriale o seriale USB** | **Remote** (browser, strumenti) | `WIFI_SERVICE=ON`, `WEB_SERVICES=ON`, **`SOCKET_CLIENT_SERVICE=OFF`** (opzionale **`WS_CLIENT_SERVICE=ON`** se il CNC parla WebSocket invece di TCP grezzo — resta **BUILD⊥** con `SOCKET_CLIENT_SERVICE`). |
| **Bluetooth** | Non applicabile su questa scheda con WiFi | **BUILD⊥** con `WIFI_SERVICE` (nessuna PSRAM). Il CNC su BT implica **nessuno** stack WiFi concorrente per il remote sulla stessa immagine. |

Quindi: **o** WiFi trasporta il collegamento CNC **o** WiFi trasporta i servizi remote — **non entrambi** a livello di prodotto, anche se il codebase potrebbe ancora consentire entrambi i flag per il bring-up e i test.

### 2.2 Build vs runtime

- **`sanity_check.cmake` (imposto):** con `SOCKET_CLIENT_SERVICE` **ON**, **`SSDP_SERVICE`**, **`WEBUI_SERVER`**, **`WS_SERVER_SERVICE`** e **`WS_CLIENT_SERVICE`** (WebSocket in uscita verso il CNC) devono essere **OFF** (`FATAL_ERROR` di CMake se anche solo uno è attivo).
- **Ancora consentiti insieme:** `SOCKET_CLIENT_SERVICE` + `WEB_SERVICES` solo con percorsi HTTP leggeri (niente bundle WebUI, niente SSDP, niente WS data server) — soggetti a **RISK** in §4.2; preferire `WEB_SERVICES OFF` per lo SKU CNC-only rigoroso.
- **Runtime:** risposte “busy” opzionali e future su HTTP quando la modalità CNC socket è attiva — non implementate qui.
- **Documentazione / revisioni:** le nuove funzionalità che aggiungono traffico WiFi dovrebbero presupporre **CNC seriale/USB + WiFi remote** *oppure* **WiFi solo CNC**, a meno che la PSRAM o un prodotto diverso non separi le radio.

---

## 3. Esclusioni reciproche a tempo di build (sanity_check / regole di prodotto)

Queste sono imposte o presupposte dalla build; la matrice qui sotto non ripete ogni coppia.

| Coppia | Motivo |
|------|--------|
| **WiFi** vs **BT** (`WIFI_SERVICE` vs `BT_SERVICE`) | Nessuna PSRAM sul target: gli stack WiFi + BT non possono coesistere nella DRAM interna. Inoltre complessità radio/coesistenza. Vedi [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) §1. |
| **Socket server** vs **Socket client** | Stesso conflitto di ruolo di prodotto: server TCP in ingresso vs TCP in uscita verso il CNC. |
| **Upload di file su BT** | **NO** a runtime: un budget di ~10 KB di DRAM rende non sicuri i buffer grandi per POST/multipart; gli upload sono disattivati/evitati sui percorsi BT. |
| **Socket client** + **SSDP / WEBUI_SERVER / WS_SERVER_SERVICE / WS_CLIENT_SERVICE** | **BUILD⊥** (`sanity_check.cmake`): non possono essere abilitati con `SOCKET_CLIENT_SERVICE`. |
| **Socket client** + **WEB_SERVICES** (solo HTTP, senza server WebUI/SSDP/WS) | **POLICY** / **RISK** (§2.1, §4.2): consentite a tempo di configurazione; competono comunque su lwIP/heap. |

---

## 4. Matrice trasversale delle funzionalità (alto livello)

Righe e colonne sono **sottosistemi principali**. Leggi l'intersezione; la diagonale vuota è **OK** con se stesso.

### 4.1 Radio / trasporto (chi può essere “attivo”)

|  | **WiFi STA** | **BT (SPP/BLE)** | **Seriale / seriale USB** |
|--|:------------:|:----------------:|:-----------------------:|
| **WiFi STA** | — | **BUILD⊥** | **OK** (hardware indipendente) |
| **BT (SPP/BLE)** | **BUILD⊥** | — | **OK** |
| **Seriale / seriale USB** | **OK** | **OK** | — |

### 4.2 Stack WiFi: consumatori di rete concorrenti (runtime)

Tutti questi condividono **lwIP**, la **CPU** e spesso l'**heap** per i buffer. Tecnicamente possono essere abilitati insieme; **§2.1** contrassegna **socket client + HTTP/WS/WebDAV** come **POLICY** (non dovrebbe essere distribuito come SKU predefinito della pulsantiera). La matrice usa **RISK** per la contesa tecnica se entrambi restano attivi.

|  | **mDNS** | **SSDP** | **HTTP server** | **WebSocket server** | **WebDAV** | **Socket client (CNC)** | **NTP / notifiche** |
|--|:--------:|:--------:|:---------------:|:--------------------:|:----------:|:----------------------:|:------------------------:|
| **mDNS** | — | **OK** | **OK** | **OK** | **OK** | **OK** | **OK** |
| **SSDP** | **OK** | — | **OK** | **OK** | **OK** | **OK** | **OK** |
| **HTTP server** | **OK** | **OK** | — | **RISK** | **RISK** | **RISK** | **OK** |
| **WebSocket server** | **OK** | **OK** | **RISK** | — | **RISK** | **RISK** | **OK** |
| **WebDAV** | **OK** | **OK** | **RISK** | **RISK** | — | **RISK** | **OK** |
| **Socket client (CNC)** | **OK** | **OK** | **RISK** | **RISK** | **RISK** | — | **OK** |
| **NTP / notifiche** | **OK** | **OK** | **OK** | **OK** | **OK** | **OK** | — |

**RISK** qui significa: **upload** pesanti (HTTP POST multipart, WebDAV PUT) più traffico **WebSocket binario** più **TX del socket client** possono produrre tratti lunghi di **`EAGAIN`**, pacing perso o frammentazione sotto carico — non è un errore di compilazione, ma un problema di **pianificazione e buffer**.

### 4.3 Storage e bus

|  | **File system su flash (LittleFS)** | **Scheda SD** | **Servizio di file HTTP** | **Upload firmware / OTA** |
|--|:----------------------:|:-------------:|:---------------------:|:--------------------------:|
| **File system su flash** | — | **OK** (bus diversi sulle schede tipiche) | **RISK** (bus flash + cache) | **PAUSE** degli altri writer su flash |
| **Scheda SD** | **OK** | — | **OK** / **RISK** | **OK** |
| **Servizio di file HTTP** | **RISK** | **OK** / **RISK** | — | **THROTTLE** |
| **Upload firmware** | **PAUSE** | varia | **THROTTLE** | — |

Dettagli sulla contesa della flash: [ESP32_Flash_Conflict_Management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ESP32_Flash_Conflict_Management.md).  
Stile **single-writer** a livello applicativo per la flash: `ESP3DFlash::accessFS` / `releaseFS` in `main/modules/filesystem/esp3d_flash.cpp` (contatore di nidificazione + hook BSP opzionale).

---

## 5. “Ticket” — policy di arbitraggio (obiettivo di design)

Questa sezione descrive il comportamento **previsto**, così che le future modifiche al codice restino coerenti. Riprende l'idea dell'**accesso FS**: un **lease** logico su una risorsa condivisa, non necessariamente un unico mutex globale per tutto.

### 5.1 Classi di risorsa

1. **NET_BULK_IN** — trasferimenti in ingresso di grandi dimensioni (upload HTTP POST, WebDAV PUT, bulk WebSocket binario dal client).  
2. **NET_BULK_OUT** — in uscita di grandi dimensioni (download di file, stream a chunk della WebUI).  
3. **NET_REALTIME** — stream del socket client CNC, GCode / stato sensibili al tempo (quando il prodotto è in modalità “streaming” o “job attivo”).  
4. **FS_FLASH** — già coperto da `accessFS` / `releaseFS` per i file system su flash.

### 5.2 Priorità quando *non* si trasmettono dati CNC

Quando **non c'è uno stream realtime ad alta priorità attivo** dal/al CNC tramite il socket client:

| Detentore | Altri |
|--------|--------|
| **NET_BULK_IN** (upload) | Il socket client può **THROTTLE** (fette più piccole, backoff più lungo su `EAGAIN`); i **broadcast** WebSocket possono **THROTTLE** o essere aggregati. |
| **NET_BULK_OUT** (download) | Stessa classe di **RISK** con gli upload; preferire **un bulk grande** alla volta dove possibile. |

Motivazione: gli upload di manutenzione (WebUI, macro) dovrebbero **completarsi**; il socket client può tollerare un throughput leggermente inferiore quando non è in streaming.

### 5.3 Priorità durante lo *streaming* (realtime tipo job)

Quando **NET_REALTIME** è attivo (traffico CNC continuo o a tasso elevato):

| Regola | Dettaglio |
|------|--------|
| **PAUSE** | **NET_BULK_IN** (upload HTTP/WS/WebDAV) **non dovrebbe essere eseguito** in parallelo — respingere con 503 / busy, oppure mettere in coda finché lo stream non termina. |
| **THROTTLE** | **NET_BULK_OUT** (download grandi) dovrebbe **rallentare** (finestre TCP più piccole, letture ritardate, meno chunk in parallelo) così lwIP e CPU lasciano margine per il socket client e l'interfaccia. |
| **OK** | Il piccolo piano di controllo (comandi REST, JSON di stato) può restare abilitato se risulta leggero. |

Questo corrisponde all'aspettativa dell'utente: **lo streaming blocca gli upload**; **i download sono degradati**, non necessariamente vietati.

### 5.4 Bozza di API (implementazione opzionale)

Finché non esiste un modulo centrale, considera questo come una **checklist** per gli handler:

- `acquireNetTicket(NetTicketClass c)` / `releaseNetTicket(NetTicketClass c)` — refcount o enum di priorità; **niente** busy-wait nel contesto LVGL.  
- Handler multipart HTTP: all'inizio del POST → `acquire(NET_BULK_IN)`; al completamento/errore → `release`.  
- Percorso bulk WebSocket: uguale.  
- Socket client: prima del loop TX sostenuto, `acquire(NET_REALTIME)` oppure consulta lo stato del ticket per regolare la dimensione dei chunk e il backoff di `EAGAIN`.  
- **Interazione con FS:** caricare **su flash** richiede comunque `accessFS` sull'oggetto del file system; il **ticket di rete** e il **ticket FS** sono ortogonali, ma entrambi possono essere necessari per “upload su LittleFS”.

### 5.5 Relazione con `accessFS` / `releaseFS`

| Meccanismo | Ambito |
|-----------|--------|
| `ESP3DFlash::accessFS` / `releaseFS` | **Serializza le operazioni del file system su flash** e segnala lo stato “FS busy”. |
| **Ticket di rete** (proposti) | **Serializzano o danno priorità al lavoro pesante su lwIP** così che il realtime CNC e gli upload non si affamino a vicenda. |

Usa **entrambi** quando un upload scrive su flash: il lease di rete evita stream TCP in concorrenza; il lease FS evita che writer/reader LittleFS concorrenti entrino in conflitto con l'interfaccia o con altre operazioni sui file.

---

## 6. Manutenzione

Quando aggiungi una nuova `OPTION()` CMake o un nuovo servizio di rete:

1. Aggiorna **§3** se è mutuamente esclusiva con una funzionalità esistente.  
2. Rivedi **§2** se cambia il modello di responsabilità trasporto CNC vs WiFi.  
3. Aggiungi una **riga/colonna** in **§4** se condivide radio, lwIP, heap o flash in un modo nuovo.  
4. Se il comportamento è una **policy** (streaming vs idle), documentalo in **§5** prima di modificare il codice degli handler.

## Vedi anche

- [features.md](features-matrix.md) — matrice SKU hardware / servizi rispetto al `CMakeLists.txt` principale; **§9** = backlog di implementazione (TLS, ora, Lua, …).  
- [features_ui.md](ui-features-matrix.md) — UI TFT / LVGL × SKU; porzione di UI del backlog §9.  
- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — heap, BT vs WiFi, frammentazione.  
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — trasporti e modello di stato.  
- http_service_refactoring.md — architettura HTTP.  
- `cmake/sanity_check.cmake` — esclusioni imposte.
