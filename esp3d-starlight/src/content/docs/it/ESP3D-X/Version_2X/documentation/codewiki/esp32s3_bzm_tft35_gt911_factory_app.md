---
title: "ESP32S3-BZM-TFT35-GT911 Factory App"
---

# ESP32S3-BZM-TFT35-GT911 Factory App

## Panoramica

Il `esp32s3_bzm_tft35_gt911_factory_app` è l'**'applicazione della partizione di recupero (factory)** per la scheda ESP32-S3 BZM TFT35 GT911 — un pannello display SPI da 3.5 pollici, 320×480, con un controller touch capacitivo GT911.

L'app factory occupa una partizione flash `factory` dedicata e viene eseguita come **ambiente di recupero autonomo**, indipendente dal firmware principale della pulsantiera. Le sue responsabilità sono:

- **Recupero del firmware**: flashare un nuovo binario del firmware principale (`esp3dfw.bin`) dalla scheda SD su `app0` o `app1`.
- **Recupero delle risorse**: flashare un nuovo binario delle risorse dell'interfaccia (`ui_resources.bin`) dalla scheda SD sulla partizione `ui_resources`.
- **Cambio della partizione di avvio**: reindirizzare manualmente l'avvio a `app0` o `app1`.
- **Conservazione dello stato OTA**: ripristinare il puntatore di avvio OTA dell'ESP32 (`otadata`) da un backup scritto dal firmware principale prima del passaggio all'app factory, così che lo spegnimento durante il recupero rientri nella partizione corretta.

### Caratteristiche specifiche della scheda

| Caratteristica | Dettaglio |
|---|---|
| Display | 3.5" 320×480 SPI (controller ST7796), verticale |
| Touch | GT911 capacitivo, I2C — **unico dispositivo di input** |
| Pulsanti fisici | Nessuno — tutti `GPIO_NUM_NC` |
| Encoder rotativo | Non montato — `GPIO_NUM_NC` |
| Buzzer | Non montato — `GPIO_NUM_NC` |
| Scheda SD | Interfaccia SPI (bus separato rispetto al display) |
| Font | Bitmap 11×21 (ridimensionata per 320×480) |
| Bootloader personalizzato | **Non utilizzato** — il recupero viene attivato via software (`[ESP444]FACTORY`) |

Poiché non sono montati pulsanti fisici, encoder o buzzer, l'interazione con l'utente è **solo touch** tramite tre pulsanti virtuali disegnati in fondo allo schermo. Tutte le protezioni dell'astrazione hardware (`GPIO_IS_VALID_GPIO`) garantiscono che il codice venga compilato ed eseguito correttamente anche quando questi GPIO opzionali sono assenti.

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph Flash["Partizioni flash"]
        FACTORY["factory (questa app)"]
        APP0["app0 (firmware principale)"]
        APP1["app1 (firmware principale)"]
        UIRES["ui_resources"]
        OTADATA["otadata"]
        BACKUP["settore di backup 0xB000"]
    end

    subgraph FactoryApp["esp32s3_bzm_tft35_gt911_factory_app"]
        MAIN["app_main\n(main.c)"]
        RESTORE["restore_otadata_from_backup"]
        MENU["Menu di recupero\n(draw_menu / menu_move / dispatch_button)"]
        FLASH_FW["action_sd_update\n(flash OTA del firmware)"]
        FLASH_RES["action_sd_update_res\n(risorse di scrittura diretta)"]
        BOOT["action_boot_partition\n(esp_ota_set_boot_partition)"]

        subgraph Display["Sottosistema display"]
            GFX["gfx.c - Livello GFX"]
            ST7796["st7796.c - Driver SPI"]
            SNAP["Motore snapshot"]
        end

        subgraph InputSS["Sottosistema input"]
            TOUCH["touch.c (GT911 I2C)"]
            BTN["buttons.c (tutti NC)"]
            ENC["encoder.c (NC)"]
            BUZ["buzzer.c (NC)"]
        end

        SD["sdcard.c (SPI)"]
    end

    MAIN --> RESTORE
    RESTORE --> BACKUP
    RESTORE --> OTADATA
    MAIN --> Display
    MAIN --> InputSS
    MAIN --> SD
    MAIN --> MENU
    MENU --> FLASH_FW
    MENU --> FLASH_RES
    MENU --> BOOT
    FLASH_FW --> SD
    FLASH_FW --> APP0
    FLASH_RES --> SD
    FLASH_RES --> UIRES
    BOOT --> APP0
    BOOT --> APP1
    GFX --> ST7796
    GFX --> SNAP
```

### Sequenza di avvio

```mermaid
sequenceDiagram
    participant BL as Bootloader
    participant FA as app_main di fabbrica
    participant OTAB as settore di backup otadata
    participant DISP as Display ST7796
    participant IN as Touch (GT911)
    participant SD as Scheda SD

    BL->>FA: Avvia la partizione di fabbrica
    FA->>OTAB: restore_otadata_from_backup()
    Note over FA,OTAB: Ripristina il puntatore OTA del firmware principale così<br/>lo spegnimento torna alla partizione corretta

    FA->>DISP: st7796_init() + retroilluminazione ON
    FA->>FA: gfx_init() / buttons_init() / encoder_init()
    FA->>IN: touch_init() - GT911 su I2C
    FA->>SD: probe_sd_files() - rileva esp3dfw.bin / ui_resources.bin
    FA->>FA: Voci del menu di build (app0 / app1 / SD→app0 / SD→res)
    FA->>DISP: draw_menu()

    loop Loop principale degli eventi
        FA->>IN: touch_read()
        FA->>FA: touch_hint_hit_test() → BTN_1/2/3
        FA->>FA: encoder_read() - nessuna operazione su questa scheda
        FA->>FA: button_wait_press() - nessuna Operazione su questa scheda
        FA->>FA: dispatch_button() → execute_selected_action()
    end
```

---

## Struttura dei file

```
boards/esp32s3_bzm_tft35_gt911/Factory/
├── main/
│   ├── main.c            ← Recovery menu, OTA flash, boot switching, snapshot
│   ├── factory_log.h     ← Compile-time log gate (FACTORY_LOGD macro)
│   ├── gfx.c / gfx.h     ← Software graphics layer + snapshot capture
│   ├── st7796.c / st7796.h ← Standalone SPI ST7796 display driver
│   ├── buttons.c / .h    ← GPIO button driver (all NC on this board)
│   ├── encoder.c / .h    ← PCNT rotary encoder driver (NC on this board)
│   ├── touch.c / touch.h ← GT911 capacitive touch — primary input
│   ├── buzzer.c / .h     ← Bit-bang buzzer (NC on this board)
│   └── sdcard.c / .h     ← SPI SD card mount / unmount
└── tools/
    ├── flash_all.py           ← Full-board flash helper (esptool wrapper)
    ├── flash_factory.py       ← Factory-partition-only flash helper
    ├── generate_font/
    │   └── generate_font.py   ← Bitmap font C-source generator (Pillow)
    └── raw2png/
        └── snap2png.py        ← Raw RGB565 snapshot → PNG converter
```

---

## Descrizioni dei sotto-moduli

### Logica dell'applicazione principale
*→ [esp32s3_bzm_tft35_gt911_factory_app_main.md](esp32s3_bzm_tft35_gt911_factory_app_main.md)*

Il cuore dell'app factory. Contiene:

- **`app_main`** — punto di ingresso: ripristina lo stato OTA, inizializza tutte le periferiche, costruisce il menu ed esegue il ciclo principale degli eventi.
- **Gestione dello stato OTA** — `restore_otadata_from_backup()` legge il backup di otadata da un settore flash riservato (scritto da `esp444.cpp` del firmware principale prima del passaggio a factory) e lo riscrive. In questo modo si garantisce che la partizione di app corretta venga ripristinata anche se l'utente spegne l'alimentazione durante il recupero.
- **Menu di recupero** — elenco `menu_item_t` con selezione mediante riquadro evidenziato, `menu_move()`, `menu_select()`, renderizzato da `draw_menu()` e dalla sua famiglia di helper `draw_*` (intestazione, piè di pagina, indicatori SD, suggerimenti dei pulsanti, barra di avanzamento, risultato).
- **Barra di pulsanti virtuali** — poiché non esistono pulsanti fisici, tre aree touch (▲ ▼ ✓) vengono disegnate in fondo allo schermo. `touch_hint_hit_test()` associa una coordinata di tocco a `BTN_1`/`BTN_2`/`BTN_3`. `dispatch_button()` la traduce in navigazione nel menu o nell'esecuzione di un'azione.
- **Flash del firmware da SD** (`action_sd_update`) — scrittura a chunk basata sull'API OTA con barra di avanzamento e rinomina automatica in `.ok` / `.bad` al termine.
- **Flash delle risorse da SD** (`action_sd_update_res`) — `esp_partition_write` diretto nella partizione `ui_resources` con monitoraggio dell'avanzamento e registrazione della variante dell'header di build.
- **Sottosistema snapshot** (condizionale a `ENABLE_SNAPSHOT`) — il pulsante GPIO0 / BOOT avvia una cattura a schermo intero in un file `.raw` su SD; `snapshot_check()` viene chiamato in tutto il ciclo degli eventi e durante le operazioni di flash.
- **`factory_log.h`** — fornisce `FACTORY_LOGD` (disattivato in fase di compilazione quando `ENABLE_FACTORY_DEBUG_LOG` è disabilitato) e `factory_log_silence_sd_stack()` (silenzia a runtime i tag dei driver SD/FAT per evitare rumore nei log nelle build di debug).

---

### Sottosistema display
*→ [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md)*

Stack display a due livelli posizionato sotto le chiamate grafiche dell'app factory, senza dipendenze da LVGL o BSP:

**`st7796.c`** — driver SPI autonomo per il display con controller ST7796, reimplementato direttamente sopra il driver `spi_master` di ESP-IDF (stesso approccio di `ili9341.c` in `pibot_pendant_v1_0`). Gestisce il reset hardware, la sequenza di comandi di inizializzazione (sleep-out, rotazione MADCTL, formato pixel, tabelle gamma) e la trasmissione dei pixel a chunk.

**`gfx.c`** — libreria grafica 2D leggera, senza frame buffer, basata su `st7796_flush`:

| Funzione | Scopo |
|---|---|
| `gfx_init()` | Inizializzatore segnaposto |
| `gfx_clear(color)` | Riempie l'intero schermo riga per riga usando un buffer di riga statico |
| `gfx_draw_char(x,y,c,fg,bg)` | Disegna un carattere dalla bitmap `font11x21` incorporata |
| `gfx_draw_string(x,y,str,fg,bg)` | Disegna una stringa terminata da null tramite `gfx_draw_char` |
| `gfx_hline / gfx_vline` | Linee orizzontali / verticali |
| `gfx_rect / gfx_fill_rect` | Rettangolo del contorno / riempito |
| `gfx_flush(x0,y0,x1,y1,data,n)` | Interno — invia i pixel a `st7796_flush` e, opzionalmente, al file snapshot |

**Motore snapshot** (condizionale a `ENABLE_SNAPSHOT`): quando viene chiamato `gfx_snapshot_begin(filepath)`, ogni `gfx_flush` successivo scrive simultaneamente i propri pixel nel file `.raw` aperto all'offset di byte corretto. Un ridisegno a schermo intero popola completamente il file; `gfx_snapshot_end()` lo chiude. Formato: header di 8 byte (larghezza + altezza come `uint32_t LE`) seguito dai pixel RGB565 grezzi, endian nativo (byte-swap annullato rispetto al big-endian SPI).

---

### Sottosistema di input
*→ [esp32s3_bzm_tft35_gt911_factory_app_input.md](esp32s3_bzm_tft35_gt911_factory_app_input.md)*

Quattro driver di input hardware, tutti con protezioni `GPIO_IS_VALID_GPIO` in modo che diventino operazioni nulle quando i pin sono `GPIO_NUM_NC`:

| Driver | Chip / Metodo | Stato su questa scheda |
|---|---|---|
| `buttons.c` | GPIO attivo-LOW, debounce 50 ms | Tutti NC — operazione nulla |
| `encoder.c` | PCNT di ESP-IDF, quadratura, 4 impulsi/scatto | NC — Operazione nulla |
| `touch.c` | GT911 I2C tramite il componente condiviso `touch_gt911` | **Attivo — input principale** |
| `buzzer.c` | Onda quadra bit-bang a 2700 Hz, 40 ms | NC — Operazione nulla |

A differenza del driver touch della scheda 8048s070c, il `touch_read()` di questa scheda **non** riscalà le coordinate: il GT911 rileva automaticamente la risoluzione nativa del pannello e restituisce direttamente coordinate pixel calibrate (configurato tramite `x_max = 0` / `y_max = 0` in `touch_gt911_config_t`). Le trasformazioni di orientamento (swap_xy, invert_x/y) sono configurate tramite i flag in `hw_config.h` passati al driver.

---

### Sottosistema di storage
*→ [esp32s3_bzm_tft35_gt911_factory_app_storage.md](esp32s3_bzm_tft35_gt911_factory_app_storage.md)*

Un driver SPI minimale per scheda SD che usa `esp_vfs_fat_sdspi_mount` per l'accesso al filesystem FAT. Espone `sdcard_mount()` e `sdcard_unmount()`. Il bus SPI viene inizializzato una sola volta al primo mount e riutilizzato nei successivi cicli di mount/unmount, evitando interferenze con il display TFT (che usa un host SPI separato). Punto di mount: `/sdcard`.

---

### Strumenti per sviluppatori
*→ [esp32s3_bzm_tft35_gt911_factory_app_tools.md](esp32s3_bzm_tft35_gt911_factory_app_tools.md)*

Quattro script Python di utilità per il deployment e lo sviluppo:

| Script | Scopo |
|---|---|
| `flash_all.py` | Wrapper di `esptool` — flasha bootloader + partizioni + factory ± firmware; modalità: `--recovery`, `--full`, `--fw` |
| `flash_factory.py` | Flasha solo la partizione factory; rileva automaticamente l'offset dal CSV della tabella delle partizioni |
| `generate_font/generate_font.py` | Converte un font TTF in una coppia di bitmap `font_WxH.c/.h` da incorporare nell'app factory (usa Pillow) |
| `raw2png/snap2png.py` | Converte i file snapshot `.raw` RGB565 in immagini PNG (usa Pillow) |

---

## Flussi di dati principali

### Flash del firmware da SD

```mermaid
flowchart TD
    A([L'utente tocca la spunta su SD per passare ad app0]) --> B[sdcard_mount]
    B --> C{esp3dfw.bin esiste?}
    C -- No --> D[show_status: Nessun esp3dfw.bin su SD]
    C -- Sì --> E[esp_ota_begin sulla partizione di destinazione]
    E --> F[draw_flashing_screen]
    F --> G[fread a chunk nel loop esp_ota_write\ncon aggiornamenti draw_progress]
    G --> H{Scrittura OK?}
    H -- No --> I[esp_ota_abort\nrinomina .bin in .bad\ndraw_result FAILED\nvTaskDelay 3s per draw_menu]
    H -- Sì --> J[esp_ota_end\nesp_ota_set_boot_partition]
    J --> K[rinomina .bin in .ok\nsdcard_unmount]
    K --> L[draw_result Successo\nvTaskDelay 2s\nesp_restart]
```

### Ripristino del backup OTA

```mermaid
flowchart TD
    A([app_main viene avviato]) --> B[esp_flash_read a OTADATA_BACKUP_OFFSET + 0x40]
    B --> C{magic == 0xAA55AA55?}
    C -- No --> D[Salta il ripristino - nessun backup presente]
    C -- Sì --> E[Legge due voci OTA da 32 byte dal settore di backup]
    E --> F{Entrambe le voci sono tutte 0xFF?}
    F -- Sì --> G[Salta la scrittura - passa a cancellazione backup]
    F -- No --> H[esp_flash_erase_region: due settori otadata]
    H --> I[esp_flash_write le voci valide di nuovo in otadata]
    I --> G
    G --> J[esp_flash_erase_region backup sector\nprevent double-restore on next boot]
```

## Costanti e indirizzi principali

| Costante | Valore | Scopo |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Inizio della partizione dati OTA dell'ESP32 |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Settore di backup riservato (sotto la tabella delle partizioni) |
| `BACKUP_MAGIC` | `0xAA55AA55` | Valore sentinella per rilevare un backup valido |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | Sorgente del binario del firmware su SD |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | Sorgente del binario delle risorse su SD |
| `MENU_HIGHLIGHT` | `RGB(0, 80, 160)` | Colore di sfondo del riquadro di selezione |
| `BTN_HINT_CX1/2/3` | `W/2−100`, `W/2`, `W/2+100` | Centri X dei pulsanti virtuali |
| `BTN_CIRCLE_R` | `27` | Raggio del cerchio del pulsante virtuale (px) |
| `FONT_WIDTH / FONT_HEIGHT` | `11 / 21` | Dimensione della cella del font bitmap incorporato |
| `PULSES_PER_DETENT` | `4` | Fronti di quadratura dell'encoder per ogni scatto del detent |
| `BEEP_FREQ_HZ` | `2700` | Frequenza dell'onda quadra del buzzer |
| `BEEP_DURATION_MS` | `40` | Durata del bip del buzzer |

> **⚠ Requisito di configurazione**: il `sdkconfig` di fabbrica deve impostare `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` perché `esp_flash_erase_region` prende di mira indirizzi inferiori alla prima partizione dichiarata (il settore di backup otadata a `0xB000`). Questo è intenzionale: l'app di fabbrica è uno strumento di recupero privilegiato.

> **⚠ Nota sul porting**: `OTADATA_BACKUP_OFFSET` (0xB000) e gli offset esatti delle voci OTA devono corrispondere **esattamente** a quelli di `esp444.cpp` nel firmware principale. Quando si esegue il porting su una scheda con una dimensione del bootloader o un offset della tabella delle partizioni diverso, ricalcolare e aggiornare entrambi i file insieme.

---

## Relazione con gli altri moduli

- **[esp32s3_bzm_tft35_gt911_bsp](esp32s3_bzm_tft35_gt911_bsp.md)** — Il BSP è utilizzato solo dal **firmware principale**. L'app di fabbrica gestisce il display direttamente tramite il proprio driver autonomo `st7796.c`, senza LVGL né il livello di astrazione del BSP, ma riutilizza i componenti driver hardware condivisi `touch_gt911` e `bus_i2c`.
- **[Hardware_Peripheral_Drivers / touch_drivers](touch_drivers.md)** — L'app di fabbrica riutilizza i driver condivisi `touch_gt911` e `bus_i2c` della libreria dei driver hardware, evitando di reimplementare il protocollo I2C del GT911. Diversamente dal display, che invece viene reimplementato in modo autonomo.
- **[esp32s3_bzm_tft35_gt911_build_scripts](esp32s3_bzm_tft35_gt911_build_scripts.md)** — Gli `build_scripts/` a livello di scheda (`build_one.py`, `common.py`, `variants.py`) orchestrano la compilazione del binario di fabbrica nelle diverse varianti del firmware.
- **App di fabbrica sorelle** — Architetturalmente identiche a [`pibot_pendant_v1_0_factory_app`](pibot_pendant_v1_0_factory_app.md) e [`esp32s3_8048s070c_factory_app`](esp32s3_8048s070c_factory_app.md). Differenze principali rispetto a pibot_pendant_v1_0: display SPI ST7796 (rispetto all'ILI9341 SPI), touch capacitivo GT911 I2C (rispetto al resistivo XPT2046 SPI), nessun pulsante fisico, nessun bootloader personalizzato, pannello più grande 320×480 con font 11×21. Differenze principali rispetto a 8048s070c: display SPI (rispetto all'EK9716 parallelo RGB), 320×480 in verticale (rispetto a 800×480), nessun ridimensionamento delle coordinate necessario per il GT911.


## Documenti collegati (approfondimento)

- [esp32s3_bzm_tft35_gt911_factory_app_flash_tools](esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md)
- [esp32s3_bzm_tft35_gt911_factory_app_recovery](esp32s3_bzm_tft35_gt911_factory_app_recovery.md)


## Documenti di progetto (repository)

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
