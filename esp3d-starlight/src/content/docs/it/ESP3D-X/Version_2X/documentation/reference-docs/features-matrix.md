---
title: "Matrice funzionalità × SKU (hardware e servizi)"
---

> Ultimo aggiornamento: 2026-03-22  
> Firmware: ESP3D-X / ESP-IDF 5.4.x  

Questo documento elenca le funzionalità **non-UI** — chip, periferiche, transport, rete, archiviazione, selezione del target CNC e **G-code / controllo macchina** — in relazione agli **SKU di prodotto** (colonne). Gli **schermi TFT / LVGL e l'UX** sono in **[features_ui.md](ui-features-matrix.md)**.

È anche l'**elenco master per il lavoro futuro**: gli elementi che **non** sono ancora nelle matrici sopra (o che compaiono solo come **—**) sono tracciati in **§9 Implementation backlog** (HTTPS, WSS, miglioramenti dell'orario, ecc.). Quando una funzionalità viene rilasciata, **aggiungi una riga alla matrice** e **riduci o chiudi** la riga del backlog.

Significato delle celle: **✓** / **opt** / **N/A** / **—** / **🚧** — vedi [Legenda della matrice](#legenda-della-matrice-valori-delle-celle) qui sotto. La colonna **Richiede / dipende da** spiega i vincoli (hardware, CMake, policy).

**Flag di build autorevoli:** **`CMakeLists.txt`** nella radice, **`cmake/sanity_check.cmake`**.  
**Contese ed esclusioni:** [feature_resource_matrix.md](feature-resource-matrix.md).  
**Protocolli:** [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md), [websocket_client.md](../codewiki/websocket_client.md) (WebSocket in uscita verso la CNC).  
**Ordine di revisione dei moduli e lavoro successivo:** [roadmap_modules.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/roadmap_modules.md) (inventario di `main/modules/`, Fase 1–2).  
**Strumenti del repo:** [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) (`tools/` — CLI WebSocket, `wsterm.html`, script di flash, …).

**UI (schermate, navigazione, layout CNC vs 3D):** [features_ui.md](ui-features-matrix.md).

---

## Modello di prodotto — tre assi (leggi questo prima di tutto)

Il firmware separa le responsabilità, così **la stessa scheda di classe ESP32 + TFT** può essere distribuita in ruoli diversi:

| Asse | Di cosa si tratta | CMake / albero tipico |
|------|------------|----------------------|
| **1. Connettività** | Come la pulsantiera comunica con la **macchina**: UART, Bluetooth o IP (TCP / WebSocket). | `SERIAL_SERVICE`, `BT_SERVICE`, `WIFI_SERVICE`, client socket / WS, ecc. |
| **2. Scheda / input** | Periferiche **fisiche**: TFT, touch, encoder rotativo, pulsanti, buzzer, SD, ecc. | `board_config.cmake` della scheda, `HARDWARE_*` → `ESP3D_HARDWARE_*_FEATURE`, `ESP3D_EMULATE_HARDWARE` opzionale |
| **3. Persona della macchina (CNC vs 3D)** | Per quale **firmware di controllo** è ottimizzata l'UI — principalmente **alberi LVGL diversi**, non chip diversi. | `TARGET_FW_FLUIDNC` vs `TARGET_FW_MARLIN` (ecc.) → `main/display/cnc/…` vs `main/display/3dprinter/…` |

**Implicazioni**

- Gli stack **Seriale / BT / WiFi** sono in gran parte **riutilizzabili** tra design di pulsantiera diversi: una build **minimale** (solo TFT + touch) e una build **completa** in stile PiBot (encoder + pulsanti + buzzer) possono esporre le **stesse** modalità di output *quando* radio e memoria lo consentono (ad es. WiFi resta comunque **BUILD⊥** con BT su ESP32 senza PSRAM).
- L'**UI** è ciò che **si adatta** all'hardware mancante: meno input fisici ⇒ più controlli a schermo, emulazione o flussi semplificati — vedi **Input hardware e navigazione dell'UI** in [features_ui.md](ui-features-matrix.md).
- **CNC vs stampante 3D** non è una divisione hardware per le pulsantiere di classe ESP32: **la stessa scheda** può puntare a Marlin o FluidNC cambiando **`TARGET_FW_*`**; **la differenza visibile è l'UI** (e la semantica dei comandi) — vedi **CNC vs 3D: stesso hardware, UI diversa** in [features_ui.md](ui-features-matrix.md).

```text
  Connectivity (serial / BT / WiFi IP)
           │
           ▼
  Shared core (G-code host, settings, commands)
           │
     ┌─────┴─────┐
     ▼           ▼
 Board BSP    Target FW persona
 (inputs)     (CNC vs 3D UI)
     │           │
     └─────┬─────┘
           ▼
      LVGL UI  ← features_ui.md
```

---

## Profili di input hardware (esempi)

Queste sono **colonne illustrative**, non SKU di firmware separate: combina un profilo con una colonna di **connettività** qui sotto tramite CMake + BSP.

| Periferica | PiBot V1 (scheda di riferimento) | Pulsantiera touch minimale (esempio) | Richiede / dipende da |
|------------|:----------------------------:|:-------------------------------:|-----------------|
| TFT + LVGL | ✓ | ✓ | `TFT_UI_SERVICE`, `TFT_TARGET` / BSP |
| Touch | ✓ | ✓ | BSP |
| Encoder rotativo | ✓ | — | `HARDWARE_ENCODER` nel `board_config.cmake` della scheda |
| Pulsanti fisici | ✓ | — | `HARDWARE_BUTTONS` |
| Interruttore multistato | ✓ | — | `HARDWARE_SWITCH` |
| Potenziometro | ✓ | — | `HARDWARE_POTENTIOMETER` |
| Buzzer | ✓ | opt | `BUZZER_SERVICE` + pin BSP |
| Scheda SD | ✓ | opt | `SD_CARD_SERVICE` |
| Sensore ambientale (DHT11/22, BMP280/BME280, analogico) | — | opt | `SENSOR_SERVICE` + uno tra `SENSOR_DHT` / `SENSOR_BMP280` / `SENSOR_ANALOG` — vedi [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md); non presente su PiBot V1 |
| Input virtuali / emulati | — | ✓ | Se anche un solo `HARDWARE_*` è disattivato → `ESP3D_EMULATE_HARDWARE` (vedi `cmake/features.cmake`) |

I valori di **PiBot V1** sono definiti in `boards/pibot_pendant_v1_0/board_config.cmake`. Un altro file di scheda può definire un profilo **solo touch** riutilizzando lo **stesso** set di funzionalità WiFi/BT/seriale.

---

## Colonne SKU (orizzontali) — livello di connettività e chip

| Colonna | Significato |
|--------|---------|
| **PiBot-WiFi** | PiBot CNC Pendant **V1**, **ESP32** (senza PSRAM), `CMakeLists.txt` della radice **predefinito**: `WIFI_SERVICE=ON`, `BT_SERVICE=OFF`. Usa il **profilo di input completo** da `board_config.cmake` + **`TARGET_FW_FLUIDNC`** predefinito (l'UI è sempre in [features_ui.md](ui-features-matrix.md)). |
| **PiBot-BT** | **Stesso PCB**, immagine con **`WIFI_SERVICE=OFF`**, **`BT_SERVICE=ON`**. Niente IP → la maggior parte di HTTP/cloud è **N/A**. Profilo di input invariato, a meno che tu non modifichi il file della scheda. |
| **S3-PSRAM** | **Segnaposto** per un chip futuro (**ESP32-S3 + PSRAM**). Sblocca opzioni (ad es. policy WiFi+BT, USB, fotocamera) indipendenti dal **profilo di input TFT**. |

---

## Legenda della matrice (valori delle celle)

| Cella | Significato |
|:----:|---------|
| **✓** | Implementata **e** applicabile per questo SKU (immagine di riferimento o sottosistema sempre attivo). |
| **opt** | Implementata nel codice; CMake **opzionale** / **disattivata** nell'immagine di prodotto predefinita per **PiBot-WiFi** — da abilitare solo se policy e memoria lo consentono. |
| **N/A** | **Non possibile** su questo SKU (hardware mancante, oppure niente IP / radio come definito per quella colonna). |
| **—** | **Non implementata** nel firmware (o non pianificata per quella colonna); cella vuota = come **—**. |
| **🚧** | Comportamento parziale / in sviluppo. |

L'ultima colonna **Richiede / dipende da** spiega **perché** (sostituisce un vago "fuori ambito"): *richiede PSRAM*, *dipende da una MCU con USB*, *esclusiva con …*, ecc.

---

## 1. Chip e hardware della scheda

| Funzionalità | PiBot-WiFi | PiBot-BT | S3-PSRAM | Richiede / dipende da |
|------------|:----------:|:--------:|:--------:|-----------------|
| SoC ESP32 (classico) | ✓ | ✓ | N/A | Target PiBot in produzione |
| SoC ESP32-S3 | N/A | N/A | ✓ | SKU futura; BSP diverso |
| PSRAM | N/A | N/A | opt | Classe S3; **PiBot V1 non ha PSRAM** → WiFi+BT simultanei **N/A** su PiBot |
| Flash 8 MB (immagine predefinita) | ✓ | ✓ | opt | `MEMORY_8_MB` |
| Flash 4 MB | opt | opt | opt | `MEMORY_4_MB` |
| TFT + touch (classe ST7789) | ✓ | ✓ | opt | Dipende dal file della scheda |
| Pulsanti / encoder / interruttore / potenziometro | ✓ | ✓ | opt | BSP di PiBot |
| Buzzer | ✓ | ✓ | opt | BSP |
| PWM della luminosità | ✓ | ✓ | opt | BSP |
| Scheda SD (SPI) | ✓ | ✓ | opt | BSP |
| SDIO SD | N/A | N/A | N/A | **Richiede** routing con supporto SDIO; non presente su PiBot V1 |
| CDC USB **device** (`USB_SERIAL_SERVICE`) | N/A | N/A | opt | **Dipende da** una MCU con USB device nativo + BSP (l'ESP32 classico usa un **USB–UART esterno** verso RJ11; non un link CNC TinyUSB su PiBot). **Da rivedere** quando esisterà una scheda pulsantiera con supporto USB. |
| USB OTG **host** (pulsantiera come host) | N/A | N/A | opt | **Richiede** USB con supporto host + alimentazione; non PiBot V1 |
| Sensore ambientale (DHT11/22, BMP280/BME280, analogico) | — | — | opt | `SENSOR_SERVICE` + `SENSOR_DHT` / `SENSOR_BMP280` / `SENSOR_ANALOG`; un tipo per build; non presente su PiBot V1; driver in `hardware/common/drivers/sensor_*/`; vedi [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) |
| Fotocamera | N/A | N/A | opt | **Richiede** PSRAM + BSP; non presente su PiBot |
| OLED (display secondario) | — | — | — | Non implementato |
| Strap / pin di recovery | — | — | — | Non implementato |

---

## 2. Comunicazione — collegamenti CNC e locali

| Funzionalità | PiBot-WiFi | PiBot-BT | S3-PSRAM | Richiede / dipende da |
|------------|:----------:|:--------:|:--------:|-----------------|
| Seriale UART (RJ11 / CNC) | ✓ | ✓ | ✓ | `SERIAL_SERVICE` |
| Bluetooth Classic SPP (CNC) | N/A | ✓ | opt | **PiBot-WiFi:** **N/A** — **BUILD⊥** WiFi vs BT (senza PSRAM). **PiBot-BT:** percorso CNC principale quando WiFi è disattivato |
| Bluetooth LE GATT (CNC) | N/A | ✓ | opt | Come la colonna SPP |
| WiFi STA / AP | ✓ | N/A | ✓ | **PiBot-BT:** **N/A** — stack WiFi disattivato in quello SKU |
| **Client** socket TCP → CNC | opt | N/A | opt | **Richiede** WiFi; `SOCKET_CLIENT_SERVICE`; **BUILD⊥** con client WS, WebUI, SSDP, server WS |
| **Server** socket TCP ← CNC | opt | N/A | opt | **Richiede** WiFi; **BUILD⊥** con client socket |
| **Client** WebSocket → CNC (`ws://`) | ✓ | N/A | opt | **Richiede** WiFi + `WEB_SERVICES`; ON per impostazione predefinita nel template; **BUILD⊥** con `SOCKET_CLIENT_SERVICE` |
| Seriale MKS / specifico della stampante | — | — | — | Non previsto |
| Scambio pin RX/TX (impostazione) | ✓ | ✓ | ✓ | |

---

## 3. Rete e servizi (richiedono IP)

| Funzionalità | PiBot-WiFi | PiBot-BT | S3-PSRAM | Richiede / dipende da |
|------------|:----------:|:--------:|:--------:|-----------------|
| mDNS | ✓ | N/A | opt | **Richiede** `WIFI_SERVICE` |
| SSDP | ✓ | N/A | opt | **Richiede** WiFi; vietato con `SOCKET_CLIENT_SERVICE` (sanity check) |
| Server HTTP (`WEB_SERVICES`) | ✓ | N/A | opt | **Dentro** `if(WIFI_SERVICE)` in CMake — **N/A** nell'immagine solo BT |
| Bundle WebUI + `/ws` (webui-v3) | ✓ | N/A | opt | **Richiede** WiFi + `WEBUI_SERVER` |
| **Dati** WebSocket `/wsdata` (esp3d-v1, binario V1) | opt | N/A | opt | `WS_SERVER_SERVICE`; **OFF** per impostazione predefinita nel template PiBot (memoria / SKU); vedi [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) |
| WebDAV | opt | N/A | opt | `WEBDAV_SERVICES` |
| Server FTP | — | — | — | **Non pianificato** — usa WebDAV + `/wsdata` (**esp3d-v1**); vedi [roadmap_modules.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/roadmap_modules.md) |
| NTP / servizio orario | opt | N/A | opt | `TIME_SERVICE` |
| Autenticazione HTTP (a tempo di compilazione) | opt | N/A | opt | `ESP3D_AUTHENTICATION` |

---

## 4. Notifiche (principalmente HTTP)

| Funzionalità | PiBot-WiFi | PiBot-BT | S3-PSRAM | Richiede / dipende da |
|------------|:----------:|:--------:|:--------:|-----------------|
| Framework + toast TFT | ✓ | ✓ | opt | UI locale |
| WebUI `NOTIFICATION:` | ✓ | N/A | opt | **Richiede** WiFi + WebUI |
| Email / Pushover / IFTTT / Telegram / HA / WhatsApp | ✓ | N/A | opt | **Richiede** `NOTIFICATIONS_SERVICE` + **IP in uscita** (WiFi) |

---

## 5. Archiviazione e aggiornamento

| Funzionalità | PiBot-WiFi | PiBot-BT | S3-PSRAM | Richiede / dipende da |
|------------|:----------:|:--------:|:--------:|-----------------|
| LittleFS su flash | ✓ | ✓ | ✓ | |
| FAT su flash | opt | opt | opt | `USE_FAT_INSTEAD_OF_LITTLEFS` |
| Filesystem SD | ✓ | ✓ | opt | `SD_CARD_SERVICE` |
| GlobalFS (unione WebDAV) | opt | N/A | opt | **Richiede** WebDAV + IP |
| Aggiornamento firmware da SD | ✓ | ✓ | ✓ | `UPDATE_SERVICE` |
| OTA via WebUI | ✓ | N/A | opt | **Richiede** WiFi |
| Aggiornamento bootloader/partizione da SD | — | — | — | Per progetto: solo partizione app |

---

## 6. **Target** firmware CNC (scelta a tempo di compilazione)

Un target per immagine; tutti sono **implementati** nell'albero — la marcatura **✓** = selezionabile in CMake per **PiBot-WiFi** / **PiBot-BT**; lo stesso vale per **S3**.

| Target | PiBot-WiFi | PiBot-BT | S3-PSRAM | Richiede / dipende da |
|--------|:----------:|:--------:|:--------:|-----------------|
| FluidNC | ✓ (predefinito) | ✓ | ✓ | `TARGET_FW_FLUIDNC` |
| grblHAL / GRBL | opt | opt | opt | Altri `TARGET_FW_*` |
| Marlin / Repetier / Smoothieware | opt | opt | opt | Percorsi UI 3D — [features_ui.md](ui-features-matrix.md) |

Schermate, navigazione, CNC vs UI 3D: **[features_ui.md](ui-features-matrix.md)**.

---

## 7. G-code / controllo macchina

| Funzione | PiBot-WiFi | PiBot-BT | S3-PSRAM | Requisiti / dipendenze |
|------------|:----------:|:--------:|:--------:|-----------------|
| Pipeline prioritaria, jog, override, workspace, homing, job SD, controlli orientati a FluidNC | ✓ | ✓ | opt | **Dipende da** `TARGET_FW_*` selezionato |
| Stream G-code host (grbl / no-SD / macro locali) | 🚧 | 🚧 | 🚧 | Solo seriale/USB/BT; i job SD FluidNC/grblHAL usano `$SD/Run` / `$F=` — vedi [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) |
| Script automatico all'avvio | opt | opt | opt | `ESP3D_LUA_AUTOSTART_SCRIPT` in `customizations/lua/customizations.h` |
| Scripting Lua 5.4 / GPIO | opt | opt | opt | `LUA_INTERPRETER_SERVICE=ON` — vedi [lua_interpreter.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/lua_interpreter.md) |

---

## 8. Come leggere questo per la **pianificazione del prodotto**

- **✓** su **PiBot-WiFi** = ciò che il **CMake predefinito committato** deve includere per la pulsantiera WiFi.  
- **opt** = l'ingegneria può attivarlo, ma è necessario convalidare **memoria** ([esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)) e **policy** ([feature_resource_matrix.md](feature-resource-matrix.md)).  
- **N/A** = **non** pianificare quella funzione in quella colonna SKU senza **cambiare hardware o scelta radio**.  
- **—** = backlog / non implementato; **Requisiti / dipendenze** indica cosa sarebbe necessario (silicio, PSRAM, USB, secondo prodotto).

---

## 9. Backlog di implementazione

**Flusso di lavoro:** scegliere una voce → progettazione (memoria, CMake, documentazione) → implementazione → promozione a **riga della matrice** (§1–§7) con **✓** / **opt** → aggiornare o rimuovere la riga qui.

| Argomento | Stato | Note / dipendenze |
|-------|--------|------------------------|
| **HTTPS** (TLS per il server HTTP integrato) + compressione **Brotli** | 🚧 Implementato (opzione `HTTPS_SERVICE`) | **SKU con PSRAM richiesto** — vedi [https_tls_setup.md](https-tls-setup.md) per la generazione e il caricamento del certificato |
| **WSS** (`wss://`) — WebUI `/ws`, `/wsdata` lato server | 🚧 Implementato | Senza costi quando `HTTPS_SERVICE=ON`: i handler WebSocket diventano `wss://` automaticamente tramite `esp_https_server`. Il **client CNC WS** (`wss://` in uscita) è separato — implementato senza verifica del certificato (`skip_cert_common_name_check`, LAN + CNC autofirmato); **verifica CA** ancora da fare — vedi [websocket_client.md](../codewiki/websocket_client.md#tls--wss-support) |
| **Servizio orologio** — estensione oltre l'attuale opzione `TIME_SERVICE` / NTP | Parziale | Oggi: NTP opzionale via CMake. Backlog: rifinitura dell'interfaccia, casi limite del fuso orario, **RTC hardware** se una scheda lo aggiunge |
| **Scripting Lua 5.4** / GPIO / CNC bidirezionale | ✅ Implementato | `LUA_INTERPRETER_SERVICE=ON`; ~32 KB di heap; usare con cautela in modalità BT (heap ridotto); vedi [lua_interpreter.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/lua_interpreter.md) e [lua_scripting.md](lua-scripting-guide.md) |
| **Server FTP** | Non pianificato | Sostituito dal canale dati WebDAV + WebSocket; policy in [roadmap_modules.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/roadmap_modules.md) |
| **Autenticazione WebSocket** (sessione / token durante l'upgrade) | Fatto (V1) / bozza V2 | Autenticazione dello stream V1 allineata a ESP3D — [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md), [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md). Segnale di autenticazione esplicito prima del login (byte `auth` `IH`) nella bozza `esp3d-v2` — [websockets_protocol_V2_0_draft.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/websockets_protocol_V2_0_draft.md) |
| **Autenticazione tramite API key** (chiavi admin / utente = HMAC della password + segreto per dispositivo; HTTPS `Bearer` / `X-Api-Key`, `pwd=<key>` su seriale, BT, `wss`; `[ESP560]`) | Pianificato (a15), solo progettazione | Condivisa con ESP3D. Copia master: `esp3d.io/esp3d-starlight/docs/roadmap/`; copia locale identica byte per byte [ESP3D API Key Authentication — Design Spec.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/roadmap/ESP3D%20API%20Key%20Authentication%20%E2%80%94%20Design%20Spec.md). Richiede `HTTPS_SERVICE` — vedi [release_plan.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/release_plan.md) |
| Aggiornamento **SD bootloader / partizione completa** | Pianificato | Policy + tooling; oggi solo OTA/SD dell'app |
| **Acquisizione** fotocamera + HTTP/WebUI | Pianificato | **Richiede** S3 + PSRAM + BSP (§1) |
| **Stream G-code host** (GRBL puro no-SD — prossimo SKU) | In corso | Fase 1, host scheduler completato; handler + UI da definire — [grbl_no_sd_preparation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/grbl_no_sd_preparation.md) |
| **Script automatico all'avvio** | Pianificato | Hook host G-code; interruttore UI opzionale |
| **Ethernet** (supporto core, parità con ESP3D 3.x) | Pianificato (aggiunto il 2026-10-30) | ESP3D 3.x ha modalità radio Ethernet (`[ESP110]` `ETH-STA` / `ETH-AP`), un fallback STA Ethernet e impostazioni IP statico per Ethernet. ESP3D-X ha **ancora nessun codice Ethernet**: nessun valore `ESP3DRadioMode`, nessuna opzione CMake / regola `sanity_check.cmake`, nessuna impostazione, nessun uso di `esp_eth` in `main/`. Driver Ethernet PHY / SPI: `esp_eth` di ESP-IDF (oggi nessun driver Ethernet in `hardware/`). **Nessuna scheda in `boards/` per convalidarlo** e oggi non esiste una scheda Ethernet con display, quindi la prima scheda sarebbe headless. Denominazione: quando verrà aggiunta, allineare `[ESP110]` a ESP3D 3.x (`ETH-STA` / `ETH-AP`) |
| **Denominazione delle modalità radio** (chiarire le modalità nei comandi / INI / WebUI) | Pianificato (aggiunto il 2026-10-30) | Le stesse modalità hanno nomi diversi a seconda di dove appaiono. Setup AP (`wifi_ap_config`): `WIFI-SETUP` in `[ESP104]` / `[ESP110]` / INI `sta_fallback` (dal 2026-10-30), `SETUP` in INI `radio_mode`, `CONFIG` in `[ESP800]` `RadioMode` (letto dal WebUI). Gli altri token di `[ESP110]` (`STA`, `AP`, `BTSERIAL`, `BTBLE`, `OFF`) sono diversi da ESP3D 3.x (`WIFI-STA`, `WIFI-AP`, `BT`, `ETH-STA`, `ETH-AP`, `OFF`), e ESP3D ha un unico `BT` dove ESP3D-X ha BT seriale e BLE. `wifi_ap_limited` viene segnalato da `[ESP104]` (`LIMITED`) ma non può essere impostato. Da fare: una tabella unica di denominazione per tutti i punti di accesso, verificare ogni consumatore (WebUI, schermate TFT, script, file INI sul campo) prima della ridenominazione e mantenere i vecchi nomi INI come alias se necessario. Collegato alla riga Ethernet (modalità `ETH-*`) |
| **Denominazione del client di output** (`[ESP950]` USB: OTG vs CDC) | Parzialmente fatto (2026-10-30) | Nomi decisi: `USB-OTG` (client USB host, `usb_serial`: la pulsantiera comunica con la porta USB del controller) e `USB-CDC` (client dispositivo USB nativo). **Fatto:** `[ESP950]` segnala e accetta `USB-OTG` (era `USB`, che non accetta più); INI `system/output` accetta `USB-OTG` e mantiene `USB` come alias per i file INI sul campo. ESP3D 3.x usa ancora `USB`. `USB-CDC` (ruolo di output CNC, fase 6 di [usb_device_cdc_client_study.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/usb_device_cdc_client_study.md)) in `[ESP950]` e INI `system/output` dal 2026-10-31. **Rimanente (a15):** documentazione utente e pagine esp3d.io per `USB-CDC`; etichetta del client di output `[ESP400]` `usb port`; voce nel selettore di output TFT quando una scheda con display otterrà USB CDC |

Aggiungi qui righe per nuove epiche (ad es. Matter, PHY Ethernet) prima che esistano nel codice.

---

### 9.1 HTTPS + Brotli — analisi della memoria e prerequisiti

**Perché la PSRAM è richiesta (non opzionale):**

Il sovraccarico del protocollo TLS (mbedTLS, `esp_https_server`) è indipendente dal tipo di certificato.
Un certificato autofirmato costa quasi altrettanta RAM di uno firmato da una CA — il risparmio è minimo (~2 KB per la catena). Il costo è dato dal protocollo TLS stesso:

| Componente | Dimensione tipica |
|---|---|
| Contesto SSL (`mbedtls_ssl_context`) | ~20–30 KB |
| Buffer record IN TLS | 16 KB (predefinito) |
| Buffer record OUT TLS | 16 KB (predefinito) |
| Parsing del certificato + chiave privata | ~4–6 KB |
| Scratch crittografico (operazioni RSA/ECDSA) | ~4–8 KB |
| **Totale minimo per connessione** | **~50 KB** |

DRAM disponibile in modalità WiFi STA: **~75 KB liberi**, ma il blocco contiguo più grande scende a
**~928 B** durante l'inizializzazione CNC (misurato). Un'allocazione di 50 KB fallirà sotto
carico reale — l'heap è troppo frammentato anche se il totale libero sembra sufficiente.

**Ottimizzazione di mbedTLS (possibile ma non sufficiente senza PSRAM):**

Le seguenti opzioni `sdkconfig` riducono il sovraccarico TLS. Aiutano ma non eliminano
la necessità della PSRAM:

| Opzione | Predefinito | Ridotto | Rischio |
|---|---|---|---|
| `MBEDTLS_SSL_IN_CONTENT_LEN` | 16 384 B | 4 096 B | Rifiuta record TLS grandi da alcuni client |
| `MBEDTLS_SSL_OUT_CONTENT_LEN` | 16 384 B | 4 096 B | Può compromettere i caricamenti chunked |
| Usare ECDSA P-256 invece di RSA 2048 | — | risparmia ~4 KB di scratch crittografico | Certificato più piccolo, handshake più veloce |
| Disattivare le cipher suite non utilizzate | — | risparmia ~2–4 KB di codice+dati | Deve mantenere AES-GCM per la compatibilità con i browser |

Con tutte le ottimizzazioni applicate: **~25–30 KB minimi per connessione**. Resta un'unica
allocazione grande su un heap frammentato. Sotto carico concurrente HTTP + CNC + LVGL, un
crash OOM è realistico.

**Compressione Brotli:**

I browser servono `Accept-Encoding: br` solo su HTTPS (Chrome, Firefox ed Edge lo impongono).
La codifica Brotli lato server richiede ~8–16 KB di memoria di lavoro aggiuntiva per risposta.
Ciò aumenta ulteriormente la pressione oltre alla base TLS.

**Percorso di implementazione consigliato:**

1. **Prerequisito hardware:** SKU con PSRAM (ESP32-S3 o ESP32 con 4 MB di PSRAM).
   mbedTLS può essere configurato per allocare i propri buffer dalla PSRAM (`CONFIG_MBEDTLS_EXTERNAL_MEM_ALLOC`),
   liberando DRAM per LVGL e per i task CNC.
2. **Sostituire HTTP con HTTPS** — non farli funzionare in parallelo (raddoppia il costo in memoria).
3. **Certificato autofirmato** archiviato in NVS o in una partizione flash — accettabile per l'uso in LAN;
   evita l'infrastruttura per il rinnovo dei certificati.
4. **Applicare le ottimizzazioni di mbedTLS** della tabella sopra come ottimizzazione secondaria, dopo aver
   confermato che la PSRAM funziona.
5. **Brotli** può essere aggiunto come opzione di compilazione quando HTTPS è stabile —
   pre-comprimere le risorse statiche (WebUI) durante la build invece di comprimerle al volo.

**Non tentare su hardware senza PSRAM.** Il rischio di OOM sotto carico reale è troppo alto
per una pulsantiera CNC destinata alla produzione, dove un crash durante la lavorazione non è accettabile.

---

## 10. Manutenzione del documento

- [ ] Rivedere la riga della matrice **USB seriale** quando esiste un PCB di pulsantiera **USB-device**.  
- [ ] Aggiungere una **quarta colonna SKU** se un'altra scheda distribuita diverge dal segnaposto PiBot / S3.  
- [ ] Sulla spec di **autenticazione WebSocket**: aggiungere le righe della matrice in §3 + accorciare la riga in §9.  
- [ ] Mantenere allineato [features_ui.md](ui-features-matrix.md) quando gli elementi del backlog richiedono **schermate** o **impostazioni**.  
- [ ] Dopo aver distribuito una voce di §9, **aggiornare le matrici** ed **eliminare o ridurre** la relativa riga del backlog.
