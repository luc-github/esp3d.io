---
title: "esp32s3_hmi43v3_factory_app_main"
---

# esp32s3_hmi43v3_factory_app_main

## Panoramica

Il modulo `esp32s3_hmi43v3_factory_app_main` è il **nucleo della logica applicativa** del firmware di fabbrica/ripristino per la scheda **ESP32S3-HMI43V3**. Esegue dalla partizione flash dedicata `factory` e fornisce un menu di ripristino navigabile con touch che consente a sviluppatori e operatori in campo di:

- Avviare una partizione applicativa OTA specifica (`app0` o `app1`)
- Flashare una nuova immagine del firmware da una scheda SD (`esp3dfw.bin` → `app0` o `app1`)
- Flashare un'immagine delle risorse dell'interfaccia da una scheda SD (`ui_resources.bin` → partizione `ui_resources`)
- Ripristinare il backup dei metadati OTA scritto dal firmware principale prima di entrare nel ripristino

**Caratteristiche specifiche della scheda:**

- **Nessun pulsante fisico, encoder o buzzer** — su questa scheda sono tutti `GPIO_NUM_NC`. La navigazione avviene esclusivamente tramite il **touchscreen capacitivo GT911** mediante tre icone di pulsante virtuale renderizzate nella parte inferiore del display.
- **Display RM68120** pilotato tramite il **bus parallelo Intel 8080 (i80)**, a differenza della maggior parte delle altre schede della famiglia BSP che usano SPI.
- **Espansore IO TCA9554** (I²C) controlla il bit di abilitazione della retroilluminazione LCD e il bit di reset del touch GT911: deve essere inizializzato **prima** del driver del display e del controller touch.
- **Ingresso in modalità di fabbrica solo via software**: la partizione si raggiunge solo tramite il comando software `[ESP444]FACTORY` dal firmware principale. Non esiste un hook di bootloader personalizzato (`ENABLE_CUSTOM_BOOT_LOADER = OFF`) perché non c'è alcun pulsante BOOT fisico da tenere premuto durante il reset.
- **Telaio logico**: il vetro è fisicamente 480 × 272 (landscape), ma l'involucro della pulsantiera lo monta ruotato di 90°, quindi il telaio logico `gfx` è **272 × 480 portrait** — la stessa topologia di `esp32_3248s035r` e `esp32s3_bzm_tft35_gt911`. Le costanti di layout sono scalate ×0,85 rispetto al riferimento 320 × 480 portrait.

> Vedi [`esp32s3_hmi43v3_bsp`](esp32s3_hmi43v3_bsp.md) per il BSP a livello di scheda usato dal firmware principale. Vedi [`display_i80_drivers`](display_i80_drivers.md) per il driver del pannello RM68120.

---

## Struttura del modulo

Questo modulo è figlio di [`esp32s3_hmi43v3_factory_app`](esp32s3_hmi43v3_factory_app.md) e contiene due file sorgente:

| File | Scopo |
|------|---------|
| `boards/esp32s3_hmi43v3/Factory/main/main.c` | Punto di ingresso dell'applicazione, logica del menu, operazioni OTA, rendering dell'interfaccia |
| `boards/esp32s3_hmi43v3/Factory/main/factory_log.h` | Gate del log di debug in fase di compilazione e silenziatore dello stack SD |

### Moduli fratelli (stesso genitore)

| Modulo | Responsabilità |
|--------|----------------|
| [`esp32s3_hmi43v3_factory_app_display`](esp32s3_hmi43v3_factory_app_display.md) | API GFX del framebuffer (`gfx.c`) + callback di flush-ready del RM68120 (`rm68120.c`) |
| [`esp32s3_hmi43v3_factory_app_input`](esp32s3_hmi43v3_factory_app_input.md) | Pulsanti (no-op), encoder (no-op), touch GT911, buzzer (no-op) |
| [`esp32s3_hmi43v3_factory_app_storage`](esp32s3_hmi43v3_factory_app_storage.md) | Montaggio/smontaggio della scheda SD |
| [`esp32s3_hmi43v3_factory_app_tools`](esp32s3_hmi43v3_factory_app_tools.md) | Script di flash lato host, generatore di font, convertitore di snapshot |

---

## Architettura

### Relazioni ad alto livello tra i componenti

```mermaid
graph TD
    subgraph factory_app_main["esp32s3_hmi43v3_factory_app_main (questo modulo)"]
        AM[app_main]
        ROB[restore_otadata_from_backup]
        DM["draw_menu / funzioni di rendering dell'interfaccia"]
        THHT[touch_hint_hit_test]
        DB[dispatch_button]
        ESA[execute_selected_action]
        ABP[action_boot_partition]
        ASU[action_sd_update]
        ASUR[action_sd_update_res]
        ST["snapshot_take / snapshot_check (facoltativo)"]
    end

    subgraph display["factory_app_display"]
        GFX["gfx_* (draw, clear, flush, snapshot)"]
        LCD["rm68120_init / rm68120_flush_ready_cb"]
    end

    subgraph input["factory_app_input"]
        TOUCH["touch_init / touch_read - GT911"]
        BTN["buttons_init / button_wait_press - operazione nulla"]
        ENC["encoder_init / encoder_read - Operazione nulla"]
        BUZ["buzzer_init / buzzer_beep_short - Operazione nulla"]
    end

    subgraph storage["factory_app_storage"]
        SD[sdcard_mount / sdcard_unmount]
    end

    subgraph hw["Hardware della scheda (catena I2C)"]
        I2C[bus_i2c_init]
        TCA[io_tca9554_configure]
    end

    subgraph flash["ESP-IDF OTA API"]
        OTA["esp_ota_begin / write / end / set_boot_partition"]
        PART["esp_partition_write / erase_range"]
        EFLASH["esp_flash_read / write / erase_region"]
    end

    AM --> ROB
    AM --> I2C --> TCA --> LCD
    AM --> GFX
    AM --> TOUCH & BTN & ENC & BUZ
    AM --> DM
    AM --> DB
    DB --> ESA
    ESA --> ABP & ASU & ASUR
    ABP --> OTA
    ASU --> SD & OTA
    ASUR --> SD & PART
    ROB --> EFLASH
    DM --> GFX
    THHT --> DB
    ST --> GFX & SD
```

---

## Flusso di avvio e di ingresso

La partizione `factory` viene attivata dal comando `ESP444` del firmware principale (`esp444.cpp`). Prima di cambiare la partizione di avvio, il firmware principale:

1. Legge i settori OTA data correnti dall'offset flash `0x10000`
2. Li scrive in un settore di backup a `0xB000`
3. Segna il backup con il magic `0xAA55AA55` all'offset di backup `0x40`
4. Imposta la partizione di avvio su `factory` e riavvia

Già alla chiamata successiva di `app_main`, `restore_otadata_from_backup()` rileva e ripristina questo backup **prima di qualsiasi altra inizializzazione**, garantendo che un'interruzione di alimentazione durante il recupero rientri nella partizione OTA corretta al riavvio successivo.

```mermaid
sequenceDiagram
    participant Main as Firmware principale (esp444.cpp)
    participant Boot as Bootloader ESP-IDF
    participant Factory as app_main di fabbrica

    Main->>Main: Backup dell'otadata in 0xB000 + timbro magico
    Main->>Boot: esp_ota_set_boot_partition("factory")
    Main->>Boot: esp_restart()
    Boot->>Factory: Avvio della partizione di fabbrica
    Factory->>Factory: factory_log_silence_sd_stack()
    Factory->>Factory: restore_otadata_from_backup()
    Factory->>Factory: Rilevamento del magic in 0xB040
    Factory->>Factory: Cancellazione di 0x10000, riscrittura delle voci OTA
    Factory->>Factory: Cancellazione del settore di backup (0xB000)
    Factory->>Factory: bus_i2c_init() - bus I2C condiviso
    Factory->>Factory: io_tca9554_configure() - retroilluminazione ON + reset touch rilasciato
    Factory->>Factory: rm68120_init() + gfx_init()
    Factory->>Factory: inizializzazione di pulsanti / encoder / touch / buzzer
    Factory->>Factory: Rileva le partizioni, crea le voci di menu
    Factory->>Factory: probe_sd_files()
    Factory->>Factory: draw_menu()
    Factory->>Factory: Entra nel ciclo principale degli eventi
```

> **L'ordine di inizializzazione I2C è critico su questa scheda**: l'espansore IO TCA9554 controlla il bit di abilitazione della retroilluminazione LCD e il bit di reset del touch GT911. Inizializzarlo prima di `rm68120_init()` garantisce che la retroilluminazione sia accesa quando viene disegnato il primo frame e che l'IC touch sia stato rilasciato dal reset prima di `touch_init()`.

---

## Architettura di backup / ripristino OTA

```mermaid
graph LR
    subgraph flash_map["Mappa della flash (regioni rilevanti)"]
        BL["0x0000  Bootloader"]
        BACKUP["0xB000  Settore di backup (4 KB)"]
        PT["0xC000  Tabella delle partizioni"]
        NVS["0xD000  NVS"]
        OTADATA["0x10000 otadata (2 x 4 KB)"]
    end

    OTADATA -- "backup eseguito dal firmware principale\n(magic + entry1 + entry2)" --> BACKUP
    BACKUP -- "ripristinato da app_main di fabbrica\nall'avvio" --> OTADATA
```

### Vincoli

| Vincolo | Valore | Motivo |
|------------|-------|--------|
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Dopo la fine del bootloader, prima della tabella delle partizioni (`0xC000`), allineato a 4 KB |
| `OTADATA_OFFSET` | `0x10000` | Posizione otadata fissa di ESP-IDF |
| `OTADATA_ENTRY_SIZE` | `32 byte` | Un record di stato OTA di ESP-IDF |
| `BACKUP_MAGIC` | `0xAA55AA55` a `+0x40` | Controllo di presenza prima del ripristino |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` | Deve essere `y` | `esp_flash_erase_region` ha come destinazione un indirizzo inferiore alla prima partizione |

> **Nota sul porting**: quando adatti questa factory app a una scheda con un layout di flash diverso, ricalcola `OTADATA_BACKUP_OFFSET` e aggiorna **entrambi** questo file e `esp444.cpp` del firmware principale con lo stesso valore.

---

## Sistema dei menu

### Modello dati

```c
typedef struct {
    const char *label;     /* Display label */
    menu_action_t action;  /* Action dispatched by execute_selected_action */
    uint16_t color;        /* Text color when item is not selected */
} menu_item_t;
```

Le voci del menu vengono costruite dinamicamente all'avvio in base alle partizioni rilevate:

| Etichetta | Azione | Mostrata quando |
|-------|--------|-----------|
| `Boot app0` | `MENU_ACTION_BOOT_APP0` | Sempre |
| `Boot app1` | `MENU_ACTION_BOOT_APP1` | Partizione `app1` rilevata |
| `SD -> app0` | `MENU_ACTION_SD_UPDATE_APP0` | Sempre |
| `SD -> app1` | `MENU_ACTION_SD_UPDATE_APP1` | Partizione `app1` rilevata |
| `SD -> resources` | `MENU_ACTION_SD_UPDATE_RES` | Sempre |

### Layout della schermata (tela logico verticale 272 x 480)

Le costanti del layout sono scalate x0.85 rispetto al riferimento verticale 320 x 480 (`esp32_3248s035r` / `esp32s3_bzm_tft35_gt911`). I valori letterali dello spessore del bordo e del contorno (margini interni di 1-2 px) non vengono scalati.

```
+------------------------------+  <- Y=0
|   Recovery vX.Y.Z  (title)  |  Y=13   CYAN
| ---------------------------  |  Y=40   separator
|   Active: <partition>        |  Y=45   YELLOW
|   SD: FW  RES                |  Y=68   SD indicators
| ---------------------------  |  Y=88   separator
|                              |
|  [ Boot app0              ]  |  Y=94   (MENU_START_Y)
|  [ Boot app1              ]  |  Y=128  each item H=34
|  [ SD -> app0             ]  |  Y=162
|  [ SD -> app1             ]  |  Y=196
|  [ SD -> resources        ]  |  Y=230
|                              |
| ---------------------------  |  STATUS_Y-7  separator
|   <status / "Power off">    |  STATUS_Y  footer zone
| ---------------------------  |  BTN_HINT_BASE_Y  separator
|   (UP)    (DOWN)    (OK)    |  BTN_HINT_CY  virtual buttons
+------------------------------+  <- Y=479
```

### Zone touch dei pulsanti virtuali

I pulsanti fisici non sono montati (`GPIO_NUM_NC`). Tre pulsanti virtuali sono disegnati come icone a doppio cerchio (raggio 30 px) con icone di freccia/spunta centrate nella parte inferiore dello schermo.

Le zone di rilevamento del touch usano **i punti medi tra i centri delle icone** come confini delle colonne — non i terzi della larghezza dello schermo. Questo è necessario perché su un canvas largo 272 px le tre icone (a `W/2-100`, `W/2`, `W/2+100` = x=36, x=136, x=236) sono raggruppate al centro. Usare i terzi della larghezza dello schermo assegnerebbe erroneamente BTN_1 e BTN_3 alle colonne sbagliate:

```
Screen width: 272 px
|  x < 86   |  86 <= x < 186  |  x >= 186  |
|  BTN_1 UP |   BTN_2 DOWN    |  BTN_3 OK  |
|  CX1=36   |    CX2=136      |  CX3=236   |
|   BLUE    |     BLUE        |   GREEN    |
```

`touch_hint_hit_test(x, y)` restituisce `BTN_NONE` per qualsiasi `y < BTN_HINT_BASE_Y`, quindi le toccate sulle voci del menu non vengono mai interpretate erroneamente come pressioni di pulsanti.

---

## Elaborazione degli eventi di input

```mermaid
flowchart TD
    LOOP([Ciclo principale]) --> SNAP{ENABLE_SNAPSHOT?}
    SNAP -- sì --> SC[snapshot_check GPIO0]
    SNAP -- no --> ENC_RD
    SC --> ENC_RD["encoder_read - nessuna Operazione su questa scheda"]
    ENC_RD -->|clic > 0| MU[menu_move -1 SU]
    ENC_RD -->|clic < 0| MD[menu_move +1 GIÙ]
    ENC_RD -->|0| BTN_RD["button_wait_press 100ms - nessuna Operazione"]
    MU --> BTN_RD
    MD --> BTN_RD
    BTN_RD -->|BTN_NONE| TOUCH_RD[touch_read GT911]
    BTN_RD -->|BTN_1/2/3| DISP[dispatch_button]
    TOUCH_RD -->|premuto AND non was_pressed| HIT[touch_hint_hit_test x y]
    TOUCH_RD -->|else| LOOP
    HIT -->|BTN_NONE| LOOP
    HIT -->|BTN_1/2/3| FB["draw_button_hint_pressed\nbuzzer_beep_short\n80ms di ritardo\ndraw_button_hints"]
    FB --> DISP
    DISP -->|BTN_1| MU2[menu_move -1]
    DISP -->|BTN_2| MD2[menu_move +1]
    DISP -->|BTN_3| ESA[execute_selected_action]
    MU2 --> LOOP
    MD2 --> LOOP
    ESA --> LOOP
```

> **Tempistiche del loop**: `button_wait_press(100)` blocca per un massimo di 100 ms. Su questa scheda, i pulsanti fisici restituiscono `BTN_NONE` immediatamente, quindi il loop viene eseguito con una cadenza di circa 100 ms — reattivo per il polling del touch. Il gestore del touch usa il rilevamento del fronte di salita (`pressed && !touch_was_pressed`) per attivarsi esattamente una volta per ogni toccata.

---

## Flussi di azione

### Azione della partizione di avvio

```mermaid
sequenceDiagram
    participant UI as Interfaccia del menu
    participant OTA as ESP-IDF OTA

    UI->>UI: show_status("Booting label...", CYAN)
    UI->>UI: vTaskDelay 500ms
    UI->>OTA: esp_partition_find_first(label)
    OTA-->>UI: handle della partizione o NULL
    alt partizione trovata
        UI->>OTA: esp_ota_set_boot_partition(part)
        UI->>UI: esp_restart()
    else non trovato
        UI->>UI: show_status("label not found!", RED)
        UI->>UI: ridisegnare il menu
    end
```

### Azione di flash del firmware da SD (`action_sd_update`)

```mermaid
sequenceDiagram
    participant UI as Interfaccia del menu
    participant SD as Scheda SD
    participant OTA as ESP-IDF OTA API

    UI->>SD: sdcard_mount()
    UI->>SD: fopen("/sdcard/esp3dfw.bin")
    UI->>UI: fseek per ottenere la dimensione del file, verifica che sia <= dimensione della partizione
    UI->>UI: draw_flashing_screen()
    UI->>OTA: esp_ota_begin(target_part, fw_size, &handle)
    loop Leggere blocchi da 1 KB fino a EOF
        UI->>SD: fread(buf, 1024)
        UI->>OTA: esp_ota_write(handle, buf, len)
        UI->>UI: draw_progress(percent)
    end
    UI->>OTA: esp_ota_end(handle)
    UI->>OTA: esp_ota_set_boot_partition(target_part)
    alt successo
        UI->>SD: rinominare esp3dfw.bin in esp3dfw.ok
        UI->>SD: sdcard_unmount()
        UI->>UI: draw_result(true, "Success! Rebooting...")
        UI->>UI: esp_restart()
    else fallimento
        UI->>SD: rinominare esp3dfw.bin in esp3dfw.bad
        UI->>SD: sdcard_unmount()
        UI->>UI: draw_result(false, ...)
        UI->>UI: probe_sd_files() + draw_menu()
    end
```

### Azione di flash delle risorse da SD (`action_sd_update_res`)

Segue lo stesso schema mount → apertura → convalida → cancellazione → scrittura → ridenominazione della SD, ma prende di mira la partizione DATA `ui_resources` usando direttamente `esp_partition_erase_range()` + `esp_partition_write()` (nessun handle OTA necessario).

Un passaggio aggiuntivo: un'**intestazione di build di 16 byte** viene letta dall'inizio di `ui_resources.bin` e registrata nel log prima del flash. Il formato dell'intestazione è `"ESP3"` (4 byte) + una stringa di variante di 12 caratteri. Questo consente di rilevare in anticipo le discrepanze di variante (tipo di firmware o risoluzione del display errati). I vecchi binari privi di intestazione emettono un avviso e proseguono.

---

## Funzioni di rendering del display

Tutte le chiamate di disegno passano dall'API GFX definita in [`esp32s3_hmi43v3_factory_app_display`](esp32s3_hmi43v3_factory_app_display.md).

### Costanti di layout

| Costante | Valore | Descrizione |
|----------|-------|-------------|
| `SCREEN_WIDTH` | 272 | Larghezza logica in verticale (pixel) |
| `SCREEN_HEIGHT` | 480 | Altezza logica in verticale (pixel) |
| `FONT_WIDTH` | 12 | Pixel per colonna di caratteri |
| `FONT_HEIGHT` | 24 | Pixel per riga di caratteri |
| `MENU_START_Y` | 94 | Coordinata Y della prima voce di menu |
| `MENU_ITEM_H` | 34 | Altezza di ogni riga di voce di menu |
| `MENU_PAD_X` | 20 | Spaziatura orizzontale delle voci di menu |
| `BTN_CIRCLE_R` | 30 | Raggio del cerchio del pulsante virtuale |
| `BTN_HINT_H` | 69 | Altezza totale della barra dei suggerimenti dei pulsanti |
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - BTN_HINT_H` | Bordo superiore della barra dei suggerimenti dei pulsanti |
| `BTN_HINT_CX1/2/3` | `W/2-100`, `W/2`, `W/2+100` | Posizioni X centrali delle icone dei pulsanti |
| `STATUS_Y` | `SCREEN_HEIGHT - 28 - BTN_HINT_H` | Coordinata Y del messaggio nel piè di pagina |

### Riferimento delle funzioni dell'interfaccia

| Funzione | Descrizione |
|----------|-------------|
| `draw_header()` | Pulisce lo schermo, doppio bordo, titolo della versione (CYAN), separatore orizzontale |
| `draw_menu()` | Ridisegno completo del menu: intestazione + partizione attiva (YELLOW) + indicatori SD + tutte le voci + piè di pagina + suggerimenti dei pulsanti |
| `draw_menu_item(index)` | Ridisegna una voce di menu con o senza evidenziazione di selezione blu scuro e testo blu brillante |
| `draw_sd_indicators()` | Mostra i badge `FW` (verde) e/o `RES` (ciano) se vengono rilevati file sulla SD |
| `draw_footer_zone()` | Rende il messaggio di stato attivo, oppure `"Power off to cancel"` (grigio scuro) se non ce ne sono |
| `draw_flashing_screen()` | Overlay a schermo intero del flash in corso: titolo (YELLOW) + `"Do NOT power off!"` (RED) |
| `draw_progress(percent)` | Barra di avanzamento bianca con contorno riempita di verde + testo della percentuale sotto |
| `draw_result(success, msg)` | Riga di esito: stringa di successo verde oppure `"FAILED! Power cycle."` in rosso |
| `draw_button_hints()` | Separatore orizzontale + tre icone a doppio cerchio con icone su/giù/spunta |
| `draw_button_hint_pressed(btn)` | Ridisegna un pulsante in viola come feedback visivo della pressione touch |
| `draw_circle(cx, cy, r, color)` | Algoritmo del cerchio per punti medi, solo contorno |
| `draw_up_arrow(cx, cy, color)` | Freccia verso l'alto centrata in (cx, cy), scalata per r=30 |
| `draw_down_arrow(cx, cy, color)` | Freccia verso il basso centrata in (cx, cy), scalata per r=30 |
| `draw_check_mark(cx, cy, color)` | Spunta, tratti spessi 4 px, scalata per r=30 |

### Palette di colori

| Costante | RGB | Usata per |
|----------|-----|---------|
| `MENU_HIGHLIGHT` | Blu scuro (0, 80, 160) | Sfondo del riquadro di evidenziazione della selezione |
| `MENU_HIGHLIGHT_TXT` | Blu brillante (80, 160, 255) | Testo della voce selezionata |
| `BTN_NAV_COLOR` | Blu (100, 160, 255) | Icone dei pulsanti Su/Giù a riposo |
| `BTN_OK_COLOR` | Verde (100, 220, 100) | Icona del pulsante OK/Selezione a riposo |
| `BTN_PRESSED_COLOR` | Viola (180, 80, 220) | Qualsiasi pulsante durante il feedback della pressione |

---

## Sistema di snapshot (facoltativo)

Se compilato con `ENABLE_SNAPSHOT`, premendo **GPIO0** (pulsante BOOT sulle schede di valutazione breakout) viene attivata una cattura completa dello schermo, salvata sulla scheda SD come file di pixel grezzi. Viene usata durante lo sviluppo e il QA per catturare gli stati dell'interfaccia di fabbrica senza una connessione USB.

```mermaid
flowchart TD
    GPIO0["GPIO0 LOW rilevato in snapshot_check"]
    DEBOUNCE["Nuovo controllo con debounce di 50ms"]
    MOUNT["sdcard_mount()"]
    NEXT["snap_find_next_number()\nscan snap000.raw to snap999.raw\nreturn first missing index"]
    BEGIN["gfx_snapshot_begin('/sdcard/snapNNN.raw')"]
    REDRAW{Flash in\nprogress?}
    FLASH["draw_flashing_screen()\ndraw_progress(last_percent)"]
    MENU["draw_menu()\nshow_status(if any)"]
    END["gfx_snapshot_end() - fclose"]
    INCR["s_snapshot_count++"]
    WAIT["Attendere il rilascio di GPIO0 + debounce di 50ms"]

    GPIO0 --> DEBOUNCE --> MOUNT --> NEXT --> BEGIN --> REDRAW
    REDRAW -- sì --> FLASH --> END
    REDRAW -- no --> MENU --> END
    END --> INCR --> WAIT
```

I file raw possono essere convertiti in PNG usando `snap2png.py` in [`esp32s3_hmi43v3_factory_app_tools`](esp32s3_hmi43v3_factory_app_tools.md).

---

## Gate di logging (`factory_log.h`)

### Macro `FACTORY_LOGD`

Controllata da `FACTORY_LOG_LEVEL` (impostata tramite `ENABLE_FACTORY_DEBUG_LOG` in `CMakeLists.txt`), indipendente dal limite di log dello sdkconfig:

| `FACTORY_LOG_LEVEL` | Comportamento di `FACTORY_LOGD` |
|---------------------|--------------------------------|
| `0` (predefinito / produzione) | Si espande in un'operazione nulla; restano attivi solo `ESP_LOGW` / `ESP_LOGE` |
| `1` (build di debug) | Si espande in `ESP_LOGI`; tutti i livelli di log sono attivi |

I log interni di ESP-IDF (banner di avvio, spi_flash, sdmmc, ...) vengono silenziati in produzione tramite un overlay separato `sdkconfig.prod_log` applicato in fase di build: questi log vengono emessi prima di `app_main()` e non possono essere gestiti a runtime.

### `factory_log_silence_sd_stack()`

Chiamata per prima in `app_main()`. Silenzia dinamicamente a runtime i tag di log del driver SD/FAT usando `esp_log_level_set(..., ESP_LOG_NONE)` per: `sdmmc`, `vfs_fat_sdmmc`, `sdmmc_periph`, `sdmmc_req`, `sdmmc_common`, `fatfs`, `sdspi`, `sd_diskio`. Questo impedisce che lo stack SD diventi verboso nelle build di debug, dove `FACTORY_LOG_LEVEL=1` porta il limite dello sdkconfig a INFO per tutto.

---

## Differenze principali rispetto alla scheda di riferimento (`pibot_pendant_v1_0`)

| Aspetto | `pibot_pendant_v1_0` | `esp32s3_hmi43v3` (questo modulo) |
|---------|----------------------|-----------------------------------|
| Bus del display | SPI (ILI9341) | Parallelo Intel 8080 (RM68120) |
| Espanditore I/O | Nessuno | TCA9554 (retroilluminazione + reset touch) |
| Inizializzazione I2C | Solo in `touch_init()` | `bus_i2c_init()` esplicito prima del display |
| Pulsanti fisici | Sì (montati) | No (`GPIO_NUM_NC`) |
| Bootloader personalizzato | Sì | No |
| Ingresso in modalità factory | Pulsante BOOT tenuto premuto o ESP444 | Solo comando software ESP444 |
| Dimensioni del canvas | 240 x 320 verticale | 272 x 480 verticale (ruotato di 90 gradi) |
| Scala del layout | Riferimento (x1.0) | x0.85 in orizzontale rispetto al riferimento di 320 px |
| Zone di tocco | Terzi di colonna | Punti medi al centro delle icone |
| GPIO dello snapshot | GPIO0 | GPIO0 (uguale) |

Per le schede con lo stesso pattern di logica factory, vedi anche [`esp32s3_bzm_tft35_gt911_factory_app_main`](esp32s3_bzm_tft35_gt911_factory_app_main.md) e [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md).
