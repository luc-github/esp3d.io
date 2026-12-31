---
title: "Funzionalità dell'interfaccia × SKU"
---

> Ultimo aggiornamento: 2026-03-22  
> Complementare a **[features.md](features-matrix.md)** (silicio, periferiche, connettività, rete, archiviazione).

Questo documento riguarda **LVGL**: come le schermate e la navigazione si **adattano** agli **input disponibili** e alla **macchina di destinazione** (CNC vs 3D). Il comportamento di **Serial / Bluetooth / WiFi** è descritto in `features.md`; la **pipeline G-code** è condivisa: differiscono solo la presentazione e alcuni flussi.

**Roadmap del firmware (HTTPS, WSS, ora, Lua, …):** la **tabella unica del backlog** si trova in **[features.md §9 Backlog di implementazione](features-matrix.md#9-implementation-backlog)**. Quando un elemento richiede **nuove schermate di impostazioni**, **toast** o **procedure guidate**, aggiungi un punto elenco sotto **§4** oppure estendi **§10 TODO** in `features.md`.

---

## CNC vs 3D: stesso hardware, interfaccia diversa

**La differenziazione è soprattutto a livello di interfaccia**, non è un requisito di schede ESP32 diverse:

| Scelta | CMake / codice | Effetto |
|--------|--------------|--------|
| Pulsantiera orientata al CNC | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBL`, `TARGET_FW_GRBLHAL`, … | Interfaccia sotto **`main/display/cnc/…`** (ad es. jog, sonda e macro di FluidNC ottimizzate per i controller CNC). |
| Pulsantiera orientata alla stampante 3D | `TARGET_FW_MARLIN`, `TARGET_FW_REPETIER`, `TARGET_FW_SMOOTHIEWARE` | Interfaccia sotto **`main/display/3dprinter/…`** (temperature, piano, flussi orientati al filamento). |

Lo **stesso** PCB (TFT + touch, con o senza encoder/pulsanti) può eseguire **una qualsiasi** delle due personalità ricompilando con un altro **`TARGET_FW_*`**. Le matrici hardware in [features.md](features-matrix.md) restano valide; questo file segue **ciò che l'operatore vede**.

---

## Hardware di input e navigazione dell'interfaccia

**La connettività** (UART / BT / WiFi verso la macchina) e **i dispositivi di input** (encoder, tasti, buzzer) sono **ortogonali**:

- Due pulsantiere possono entrambe usare **Serial + WiFi IP CNC opzionale**, mentre una ha **solo touch** e un'altra ha **encoder + 3 pulsanti + buzzer**.
- Il codice abilita i driver fisici tramite i flag **`board_config.cmake`** della scheda: `HARDWARE_ENCODER`, `HARDWARE_BUTTONS`, `HARDWARE_SWITCH`, `HARDWARE_POTENTIOMETER` → `ESP3D_HARDWARE_*_FEATURE` in `cmake/features.cmake`.
- Se alcune entry sono **mancanti**, **`ESP3D_EMULATE_HARDWARE`** viene definito quando encoder / switch / potenziometro è disattivato: l'interfaccia può esporre controlli **virtuali** (ad es. specchi a schermo dei tasti fisici, jog solo touch).

| Profilo di input (esempio) | Navigazione principale | Jog / regolazione tipici | Feedback audio |
|-------------------------|-------------------|----------------------|----------------|
| **Pulsantiera completa** (rif. PiBot V1) | Encoder + pulsanti + switch + potenziometro + touch | Encoder + hold-to-run | Buzzer |
| **Minimale** (solo TFT + touch) | Elenchi / pad touch | Step touch + continuo | Buzzer opzionale se cablato |

**Regola di prodotto:** distribuire un **file di scheda** che corrisponda alla BOM; non dare per scontata la tastiera completa di PiBot su un prodotto solo touch senza abilitare l'emulazione o semplificare le schermate.

---

## Colonne SKU (connettività)

| Colonna | Significato |
|--------|---------|
| **PiBot-WiFi** | `WIFI_SERVICE=ON`, `BT_SERVICE=OFF` (immagine predefinita della pulsantiera). |
| **PiBot-BT** | `WIFI_SERVICE=OFF`, `BT_SERVICE=ON` (stesso PCB, CNC Bluetooth). |
| **S3-PSRAM** | Segnaposto per una scheda futura; stack dell'interfaccia invariato se il BSP non differisce. |

## Legenda

| Cella | Significato |
|:----:|---------|
| **✓** | Schermata o comportamento disponibile per questa SKU. |
| **N/A** | Non applicabile (stack mancante, ad es. niente WiFi → niente scansione WiFi). |
| **opt** | Build opzionale (`TFT_UI_SERVICE`, firmware di destinazione, ecc.). |
| **—** | Non implementato. |
| **🚧** | Parziale / in corso. |

---

## 1. Gruppi di funzionalità dell'interfaccia (matrice)

| Funzionalità | PiBot-WiFi | PiBot-BT | S3-PSRAM | Richiede / dipende da |
|------------|:----------:|:--------:|:--------:|-----------------|
| Shell della pulsantiera completa (`TFT_UI_SERVICE`): menu, stato, jog, file, impostazioni | ✓ | ✓ | opt | **`TARGET_FW_*`** sceglie il sottoalbero **CNC vs 3D** |
| **Selezione dell'output** — Serial, BT¹, **IP CNC** (TCP / WebSocket) | ✓ | ✓² | opt | ¹**PiBot-WiFi:** output BT **N/A**. ²**PiBot-BT:** IP CNC **N/A** (niente WiFi) |
| Schermata di **scansione WiFi** (+ *Inserimento manuale*: SSID nascosto) | ✓ | N/A | opt | Stack WiFi |
| Schermata di **scansione Bluetooth** (+ *Inserimento manuale*: indirizzo host) | N/A | ✓ | opt | Stack BT |
| **Scansione dei server** (scoperta mDNS del CNC, + *Inserimento manuale*: server senza mDNS) | ✓ | N/A | opt | WiFi + funzionalità client IP |
| Impostazione del **percorso WebSocket** (client WS CNC) | ✓ | N/A | opt | `WS_CLIENT_SERVICE` |
| **Blocco dell'interfaccia**, temi, pacchetti di lingua (SD), timeout della retroilluminazione, orientamento | ✓ | ✓ | opt | Impostazioni in NVS / SD |
| Rilevamento delle **modifiche** e transizioni di schermata **basate su timer** di LVGL | ✓ | ✓ | opt | `CLAUDE.md` |
| Pulsanti **virtuali** a schermo (che replicano quelli fisici o li sostituiscono) | ✓ | ✓ | opt | Più rilevante sui profili di input **minimali** |

---

## 2. Schermate e componenti condivisi (dettaglio)

Implementazione: **`main/display/`** — **`cnc/`** vs **`3dprinter/`** in base a **`TARGET_FW_*`**. La tabella seguente elenca i nomi orientati al **CNC**; le build 3D espongono un insieme equivalente con layout diversi.

| Schermata / componente | PiBot-WiFi | PiBot-BT | Note |
|--------------------|:----------:|:--------:|-------|
| Splash | ✓ | ✓ | |
| Schermata di aggiornamento da SD (boot) | ✓ | ✓ | |
| Principale (menu circolare) | ✓ | ✓ | L'albero differisce tra CNC e 3D |
| Stato della connessione | ✓ | ✓ | Riflette i trasporti disponibili |
| Stato del firmware / della macchina | ✓ | ✓ | |
| Informazioni (versione, build) | ✓ | ✓ | |
| Stato in tempo reale (posizione, override, lavoro) | ✓ | ✓ | I campi differiscono tra CNC e 3D |
| Jog | ✓ | ✓ | Encoder vs touch predominante |
| Esploratore di file SD | ✓ | ✓ | |
| Macro | ✓ | ✓ | Denominazione incentrata sul CNC con FluidNC |
| Sonda / cambio utensile | ✓ | ✓ | SKU CNC tipica |
| Impostazioni (hub) | ✓ | ✓ | |
| Lingue | ✓ | ✓ | Pacchetti su SD |
| Tema | ✓ | ✓ | |
| Livello della retroilluminazione | ✓ | ✓ | |
| Orientamento dello schermo | ✓ | ✓ | |
| Suono (silenzioso / attivo) | ✓ | ✓ | |
| Visibilità del pulsante di blocco | ✓ | ✓ | |
| Selettore di output | ✓ | ✓ | Voci IP **N/A** su PiBot-BT |
| Baud rate (UART) | ✓ | ✓ | |
| Scansione WiFi | ✓ | N/A | |
| Scansione Bluetooth | N/A | ✓ | |
| Scansione dei server (CNC su IP) | ✓ | N/A | `_telnet._tcp` / `_ws._tcp` in base alla build |
| Elenco delle impostazioni (esteso) | ✓ | ✓ | |
| Intervallo di polling | ✓ | ✓ | |
| Timeout della schermata | ✓ | ✓ | |
| Filtro per estensioni di file | ✓ | ✓ | |
| Editor di passi jog / feedrate | ✓ | ✓ | |
| Mostra/nascondi Macro, Sonda, Cambio utensile | ✓ | ✓ | |
| Bypass del focus di sicurezza | ✓ | ✓ | |
| Scambio RX/TX | ✓ | ✓ | |
| Percorso WebSocket CNC | ✓ | N/A | Solo `WS_CLIENT_SERVICE` |
| Ripristino delle impostazioni | ✓ | ✓ | |
| Casella di messaggio (condivisa) | ✓ | ✓ | |
| Editor di input (numerico, float, elenco, PIN, testo) | ✓ | ✓ | |

---

## 3. Documenti correlati

- [features.md](features-matrix.md) — profili hardware, matrice di connettività, `HARDWARE_*`.  
- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — LVGL / heap.  
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — stringhe di stato del trasporto.  
- `CLAUDE.md` (root del repo) — regole del thread LVGL e del ridisegno.

---

## 4. Attività UI legate al backlog del firmware

Usa questo elenco per i follow-up che riguardano **solo LVGL**; l'epic resta in [features.md §9](features-matrix.md#9-implementation-backlog).

| Epic del backlog (vedi `features.md` §9) | Attività UI tipiche |
|-------------------------------------|-----------------|
| HTTPS / WSS | UI per il caricamento del certificato, icone di blocco, visualizzazione degli errori |
| Ora / NTP / RTC | UI del fuso orario, impostazione manuale, “sincronizza ora”, indicatore RTC se l'hardware è presente |
| Autenticazione WebSocket | UX di login / sessione — vedi [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) e la bozza `esp3d-v2` [websockets_protocol_V2_0_draft.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/websockets_protocol_V2_0_draft.md) |
| Lua / scripting | Schermata opzionale di editor di script — **rischio elevato di RAM**; potrebbe restare solo host |

---

## TODO (documento UI)

- [ ] Rigenerare **§2** da `main/display` se la struttura delle cartelle viene riorganizzata.  
- [ ] Se **TFT_UI_SERVICE** può essere OFF in una build headless, aggiungere una riga per la SKU **headless**.  
- [ ] Aggiungere uno screenshot **affiancato** su una pagina o una wire list: schermata principale di FluidNC vs principale di Marlin (opzionale).  
- [ ] Quando un elemento di §9 viene **consegnato**, aggiornare le schermate in **§2** e rimuovere le righe obsolete da **§4**.
