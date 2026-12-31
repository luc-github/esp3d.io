---
title: "esp32s3_bzm_tft35_gt911_factory_app_main"
---

# esp32s3_bzm_tft35_gt911_factory_app_main

## Panoramica

Il modulo `esp32s3_bzm_tft35_gt911_factory_app_main` è il **nucleo della logica applicativa** del firmware di factory/recupero per la scheda **ESP32S3-BZM-TFT35-GT911**. Viene eseguito dalla partizione flash `factory` dedicata e fornisce un menu di recupero navigabile con touch che consente agli operatori in campo e agli sviluppatori di:

- Avviare una specifica partizione di applicazione OTA (`app0` o `app1`)
- Flashare una nuova immagine del firmware da una scheda SD (`esp3dfw.bin` → `app0` o `app1`)
- Flashare un'immagine delle risorse dell'interfaccia da una scheda SD (`ui_resources.bin` → partizione `ui_resources`)
- Ripristinare il backup dei metadati OTA scritto dal firmware principale prima di entrare nel recupero

A differenza della maggior parte delle altre schede della famiglia BSP, la **ESP32S3-BZM-TFT35-GT911 non ha pulsanti fisici, encoder o buzzer** (tutti sono `GPIO_NUM_NC`). La navigazione avviene esclusivamente tramite il **touchscreen capacitivo GT911**, mediante pulsanti virtuali renderizzati nella parte inferiore del display. Tutti i percorsi hardware no-op sono protetti a livello di driver, quindi il codice resta identico al progetto di riferimento `pibot_pendant_v1_0` e funzionerà automaticamente se i controlli fisici dovessero essere montati.

> **Percorso di accesso**: la partizione factory si raggiunge solo tramite il comando software `[ESP444]FACTORY` del firmware principale. Non esiste un hook di bootloader personalizzato perché questa scheda non ha un pulsante BOOT fisico da tenere premuto durante il reset. Vedi [`esp32s3_bzm_tft35_gt911_bsp`](esp32s3_bzm_tft35_gt911_bsp.md) per il BSP a livello di scheda usato dal firmware principale.

---

## Struttura del modulo

Questo modulo è figlio di [`esp32s3_bzm_tft35_gt911_factory_app`](esp32s3_bzm_tft35_gt911_factory_app.md) e contiene due file sorgente:

| File | Scopo |
|------|---------|
| `boards/esp32s3_bzm_tft35_gt911/Factory/main/main.c` | Punto di ingresso dell'applicazione, logica del menu, operazioni OTA, rendering dell'interfaccia |
| `boards/esp32s3_bzm_tft35_gt911/Factory/main/factory_log.h` | Gate del log di debug a tempo di compilazione e silenziatore dello stack SD |

### Moduli fratelli (stesso genitore)

| Modulo | Responsabilità |
|--------|----------------|
| [`esp32s3_bzm_tft35_gt911_factory_app_display`](esp32s3_bzm_tft35_gt911_factory_app_display.md) | API GFX del framebuffer + driver del display ST7796 SPI |
| [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) | Pulsanti (no-op), encoder (no-op), touch GT911, buzzer (no-op) |
| [`esp32s3_bzm_tft35_gt911_factory_app_storage`](esp32s3_bzm_tft35_gt911_factory_app_storage.md) | Montaggio/smontaggio della scheda SD |
| [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md) | Script per il flash e la generazione dei font lato host |

---

## Architettura

### Relazioni ad alto livello tra i componenti

```mermaid
graph TD
    subgraph factory_app_main["esp32s3_bzm_tft35_gt911_factory_app_main (questo modulo)"]
        AM[app_main]
        ROB[restore_otadata_from_backup]
        DM[draw_menu / funzioni di rendering dell'interfaccia]
        THHT[touch_hint_hit_test]
        DB[dispatch_button]
        ESA[execute_selected_action]
        ABP[action_boot_partition]
        ASU[action_sd_update]
        ASUR[action_sd_update_res]
        ST[snapshot_take / snapshot_check]
    end

    subgraph display["factory_app_display"]
        GFX["gfx_* (draw, clear, flush, snapshot)"]
        LCD[st7796_init / st7796_flush / st7796_backlight]
    end

    subgraph input["factory_app_input"]
        TOUCH[touch_init / touch_read - GT911]
        BTN[buttons_init / button_wait_press - no-op]
        ENC[encoder_init / encoder_read - no-op]
        BUZ[buzzer_init / buzzer_beep_short - no-op]
    end

    subgraph storage["factory_app_storage"]
        SD[sdcard_mount / sdcard_unmount]
    end

    subgraph flash["ESP-IDF OTA API"]
        OTA[esp_ota_begin / write / end / set_boot_partition]
        PART[esp_partition_write / erase_range]
        EFLASH[esp_flash_read / write / erase_region]
    end

    AM --> ROB
    AM --> LCD
    AM --> GFX
    AM --> TOUCH
    AM --> BTN
    AM --> ENC
    AM --> BUZ
    AM --> DM
    AM --> DB
    DB --> ESA
    ESA --> ABP & ASU & ASUR
    ABP --> OTA
    ASU --> SD
    ASU --> OTA
    ASUR --> SD
    ASUR --> PART
    ROB --> EFLASH
    DM --> GFX
    THHT --> DB
    ST --> GFX
    ST --> SD
```

---

## Flusso di avvio e di ingresso

La partizione factory viene attivata dal comando `ESP444` del firmware principale (`esp444.cpp`). Prima di cambiare la partizione di avvio, il firmware principale:

1. Legge i settori attuali dei dati OTA dall'offset flash `0x10000`
2. Li scrive in un settore di backup a `0xB000`
3. Appone sul backup il valore magico `0xAA55AA55` all'offset di backup `0x40`
4. Imposta la partizione di avvio su `factory` e riavvia

Già alla chiamata `app_main` successiva, `restore_otadata_from_backup()` rileva e ripristina questo backup **prima di qualsiasi altra inizializzazione**, garantendo che un'interruzione di alimentazione durante il recupero consenta comunque di tornare alla partizione OTA corretta al riavvio successivo.

```mermaid
sequenceDiagram
    participant Main as Firmware principale (esp444.cpp)
    participant Boot as Bootloader ESP-IDF
    participant Factory as app_main di fabbrica

    Main->>Main: Backup otadata → 0xB000 + marchio magico
    Main->>Boot: esp_ota_set_boot_partition("factory")
    Main->>Boot: esp_restart()
    Boot->>Factory: Avvio della partizione di fabbrica
    Factory->>Factory: restore_otadata_from_backup()
    Factory->>Factory: Rilevamento del magic a 0xB000 + 0x40
    Factory->>Factory: Cancellazione di 0x10000, riscrittura delle voci OTA
    Factory->>Factory: Cancellazione del settore di backup (0xB000)
    Factory->>Factory: st7796_init() + gfx_init()
    Factory->>Factory: inizializzazione di pulsanti / encoder / touch / buzzer
    Factory->>Factory: Costruzione delle voci di menu, probe_sd_files()
    Factory->>Factory: draw_menu()
    Factory->>Factory: Ingresso nel ciclo eventi principale
```

---

## Architettura di backup / ripristino OTA

```mermaid
graph LR
    subgraph flash_map["Mappa della flash (regioni rilevanti)"]
        BL["0x0000  Bootloader"]
        BACKUP["0xB000  Settore di backup (4 KB)"]
        PT["0xC000  Tabella delle partizioni"]
        NVS["0xD000  NVS"]
        OTADATA["0x10000 otadata (2 × 4 KB)"]
    end

    OTADATA -- "backed up by main firmware\n(magic + entry1 + entry2)" --> BACKUP
    BACKUP -- "restored by factory app_main\non startup" --> OTADATA
```

### Vincoli

| Vincolo | Valore | Motivo |
|------------|-------|--------|
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Dopo la fine del bootloader, prima della tabella delle partizioni (`0xC000`), allineato a 4 KB |
| `OTADATA_OFFSET` | `0x10000` | Posizione fissa dell'otadata di ESP-IDF |
| `OTADATA_ENTRY_SIZE` | `32 byte` | Un record di stato OTA di ESP-IDF |
| `BACKUP_MAGIC` | `0xAA55AA55` a `+0x40` | Controllo di presenza prima del ripristino |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` | Deve essere `y` | `esp_flash_erase_region` ha come destinazione un indirizzo inferiore alla prima partizione |

> ⚠️ **Nota sul porting**: quando si adatta questa factory app a una scheda con un layout di flash diverso, ricalcolare `OTADATA_BACKUP_OFFSET` e aggiornare **sia** questo file **sia** `esp444.cpp` del firmware principale con lo stesso valore.

---

## Sistema di menu

### Modello dati

```c
typedef struct {
    const char *label;     /* Display label */
    menu_action_t action;  /* Action dispatched by execute_selected_action */
    uint16_t color;        /* Text color when item is not selected */
} menu_item_t;
```

Le voci del menu vengono costruite dinamicamente all'avvio in base alle partizioni rilevate e al contenuto della scheda SD:

| Etichetta | Azione | Mostrata quando |
|-------|--------|-----------|
| `Boot app0` | `MENU_ACTION_BOOT_APP0` | Sempre |
| `Boot app1` | `MENU_ACTION_BOOT_APP1` | Partizione `app1` rilevata |
| `SD -> app0` | `MENU_ACTION_SD_UPDATE_APP0` | Sempre |
| `SD -> app1` | `MENU_ACTION_SD_UPDATE_APP1` | Partizione `app1` rilevata |
| `SD -> resources` | `MENU_ACTION_SD_UPDATE_RES` | Sempre |

### Layout della schermata (320 × 480 verticale)

```
┌────────────────────────────────┐  ← Y=0
│   Recovery vX.Y.Z  (title)    │  Y=13   CYAN
│ ─────────────────────────────  │  Y=40   separator
│   Active: <partition>          │  Y=53   YELLOW
│   SD: FW  RES                  │  Y=81   SD indicators
│ ─────────────────────────────  │  Y=104  separator
│                                │
│  [ Boot app0              ]    │  Y=111  (MENU_START_Y)
│  [ SD -> app0             ]    │  Y=151  each item H=40
│  [ SD -> app1             ]    │  Y=191
│  [ SD -> resources        ]    │  Y=231
│                                │
│ ─────────────────────────────  │  STATUS_Y − 7  separator
│   <status / "Power off">       │  STATUS_Y  footer zone
│ ─────────────────────────────  │  BTN_HINT_BASE_Y  separator
│   (↑)       (↓)       (✓)     │  BTN_HINT_CY  virtual buttons
└────────────────────────────────┘  ← Y=479
```

### Zone touch dei pulsanti virtuali

I pulsanti fisici non sono popolati (`GPIO_NUM_NC`). Tre pulsanti virtuali sono disegnati come icone con contorno circolare nella parte inferiore dello schermo. **Le zone di tocco corrispondono a un terzo della larghezza totale dello schermo** — molto più grandi dei cerchi disegnati — per rendere facile la toccata.

```
Screen width: 320 px
│     col 0–106      │    col 107–213    │    col 214–320    │
│  BTN_1 (↑ Up)      │  BTN_2 (↓ Down)  │  BTN_3 (✓  OK)   │
│  CX1 = 60          │  CX2 = 160        │  CX3 = 260        │
│  BLUE              │  BLUE             │  GREEN            │
```

`touch_hint_hit_test(x, y)` restituisce `BTN_NONE` per qualsiasi `y < BTN_HINT_BASE_Y`, garantendo che le toccate sulle voci del menu non vengano mai interpretate erroneamente come pressioni di pulsanti.

---

## Elaborazione degli eventi di input

```mermaid
flowchart TD
    LOOP([Ciclo principale]) --> SNAP{ENABLE_SNAPSHOT?}
    SNAP -- sì --> SC[snapshot_check GPIO0]
    SNAP -- no --> ENC_RD
    SC --> ENC_RD[encoder_read - nessuna azione su questa scheda]
    ENC_RD -->|clic > 0| MU[menu_move -1 SU]
    ENC_RD -->|clic < 0| MD[menu_move +1 GIÙ]
    ENC_RD -->|0| BTN_RD[button_wait_press 100ms - nessuna azione]
    MU --> BTN_RD
    MD --> BTN_RD
    BTN_RD -->|BTN_NONE| TOUCH_RD[touch_read GT911]
    BTN_RD -->|BTN_1/2/3| DISP[dispatch_button]
    TOUCH_RD -->|premuto AND non was_pressed| HIT[touch_hint_hit_test x y]
    TOUCH_RD -->|else| LOOP
    HIT -->|BTN_NONE| LOOP
    HIT -->|BTN_1/2/3| FB[draw_button_hint_pressed\nbuzzer_beep_short\nattesa 80ms\ndraw_button_hints]
    FB --> DISP
    DISP -->|BTN_1| MU2[menu_move -1]
    DISP -->|BTN_2| MD2[menu_move +1]
    DISP -->|BTN_3| ESA[execute_selected_action]
    MU2 --> LOOP
    MD2 --> LOOP
    ESA --> LOOP
```

> **Tempistica del loop**: `button_wait_press(100)` blocca fino a 100 ms a ogni iterazione. Su questa scheda, poiché i pulsanti fisici restituiscono immediatamente `BTN_NONE`, il loop viene eseguito con una cadenza di circa 100 ms, fornendo un polling touch reattivo.

---

## Flussi delle azioni

### Azione di avvio della partizione

```mermaid
sequenceDiagram
    participant UI as Interfaccia del menu
    participant OTA as ESP-IDF OTA

    UI->>UI: show_status("Booting <label>...", CYAN)
    UI->>UI: vTaskDelay 500ms
    UI->>OTA: esp_partition_find_first(label)
    OTA-->>UI: handle della partizione o NULL
    alt partizione trovata
        UI->>OTA: esp_ota_set_boot_partition(part)
        UI->>UI: esp_restart()
    else non trovato
        UI->>UI: show_status("<label> not found!", RED)
        UI->>UI: Ridisegna il menu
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
    UI->>UI: fseek → ottieni le dimensioni del file
    UI->>UI: valida la dimensione ≤ dimensione della partizione
    UI->>UI: draw_flashing_screen()
    UI->>OTA: esp_ota_begin(target_part, fw_size, &handle)
    loop Leggere blocchi da 1 KB fino a EOF
        UI->>SD: fread(buf, 1024)
        UI->>OTA: esp_ota_write(handle, buf, len)
        UI->>UI: draw_progress(percent)
    end
    UI->>OTA: esp_ota_end(handle)
    UI->>OTA: esp_ota_set_boot_partition(target_part)
    UI->>SD: rinomina esp3dfw.bin → esp3dfw.ok
    UI->>SD: sdcard_unmount()
    UI->>UI: draw_result(success, "Success! Rebooting...")
    alt successo
        UI->>UI: esp_restart()
    else fallimento
        UI->>SD: rinomina esp3dfw.bin → esp3dfw.bad
        UI->>UI: probe_sd_files() + draw_menu()
    end
```

### Azione di flash delle risorse SD (`action_sd_update_res`)

Segue lo stesso schema del flash del firmware, ma prende di mira la partizione DATA `ui_resources` usando direttamente `esp_partition_erase_range()` + `esp_partition_write()` (senza handle OTA). L'intestazione binaria (magic `ESP3` + stringa di variante di 12 caratteri) viene letta e registrata nel log prima del flash, per consentire un rilevamento anticipato delle discrepanze di variante (tipo di firmware o trasporto errato).

---

## Funzioni di rendering del display

Tutte le chiamate di disegno passano dall'API GFX definita in [`esp32s3_bzm_tft35_gt911_factory_app_display`](esp32s3_bzm_tft35_gt911_factory_app_display.md).

### Costanti del layout

| Costante | Valore | Descrizione |
|----------|-------|-------------|
| `SCREEN_WIDTH` | 320 | Larghezza del display in modalità verticale (pixel) |
| `SCREEN_HEIGHT` | 480 | Altezza del display in modalità verticale (pixel) |
| `FONT_WIDTH` | 11 | Pixel per colonna di caratteri |
| `FONT_HEIGHT` | 21 | Pixel per riga di caratteri |
| `MENU_START_Y` | 111 | Coordinata Y della prima voce di menu |
| `MENU_ITEM_H` | 40 | Altezza di ogni riga di voce di menu |
| `MENU_PAD_X` | 20 | Spaziatura orizzontale per le voci di menu |
| `BTN_CIRCLE_R` | 27 | Raggio del cerchio del pulsante virtuale |
| `STATUS_Y` | `SCREEN_HEIGHT - 33 - BTN_HINT_H` | Coordinata Y del messaggio nel piè di pagina |
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - BTN_HINT_H` | Bordo superiore della barra dei suggerimenti dei pulsanti |

> Le costanti del layout sono scalate ×4/3 rispetto al riferimento 240×320 (`pibot_pendant_v1_0`) per adattarsi allo schermo 320×480 e al font 11×21 proporzionalmente più grande.

### Riferimento delle funzioni dell'interfaccia

| Funzione | Descrizione |
|----------|-------------|
| `draw_header()` | Cancella lo schermo, doppio bordo, titolo, linea di separazione |
| `draw_menu()` | Ridipinge il menu completo: header + partizione attiva + indicatori SD + tutte le voci + piè di pagina + suggerimenti dei pulsanti |
| `draw_menu_item(index)` | Ridipinge una singola voce di menu con o senza evidenziazione di selezione |
| `draw_sd_indicators()` | Mostra i badge `FW` (verde) e/o `RES` (ciano) se vengono rilevati file su SD |
| `draw_footer_zone()` | Messaggio di stato, oppure "Power off to cancel" se non è presente alcun messaggio in sospeso |
| `draw_flashing_screen()` | Overlay a schermo intero del flash in corso con l'avviso "Do NOT power off!" |
| `draw_progress(percent)` | Barra di avanzamento contornata + testo della percentuale |
| `draw_result(success, msg)` | Messaggio di risultato verde in caso di successo o rosso in caso di errore |
| `draw_button_hints()` | Linea di separazione orizzontale + tre icone circolari con ↑ ↓ ✓ |
| `draw_button_hint_pressed(btn)` | Ridipinge un pulsante in viola per il feedback visivo della pressione touch |
| `draw_circle(cx,cy,r,color)` | Algoritmo del cerchio per punti medi, solo contorno |
| `draw_up_arrow(cx,cy,color)` | Icona della freccia verso l'alto centrata in (cx, cy), rientra in r=27 |
| `draw_down_arrow(cx,cy,color)` | Icona della freccia verso il basso centrata in (cx, cy), rientra in r=27 |
| `draw_check_mark(cx,cy,color)` | Icona della spunta centrata in (cx, cy), tratti spessi 4 px |

### Palette di colori

| Costante | Valore RGB565 | Usato per |
|----------|-------------|---------|
| `MENU_HIGHLIGHT` | Blu scuro | Riquadro di evidenziazione della selezione |
| `MENU_HIGHLIGHT_TXT` | Blu brillante | Testo della voce selezionata |
| `BTN_NAV_COLOR` | Blu | Icone dei pulsanti Su/Giù |
| `BTN_OK_COLOR` | Verde | Icona del pulsante OK/Seleziona |
| `BTN_PRESSED_COLOR` | Viola | Feedback della pressione touch |

---

## Sistema di snapshot (facoltativo)

Se compilato con `-DENABLE_SNAPSHOT`, premendo **GPIO0** (pulsante BOOT sulle schede di valutazione breakout) viene avviata una cattura completa dello schermo, salvata sulla scheda SD come file di pixel grezzi.

```mermaid
flowchart TD
    GPIO0["GPIO0 LOW rilevato in snapshot_check"]
    DEBOUNCE["Ricontrollo debounce 50ms"]
    MOUNT["sdcard_mount()"]
    NEXT["snap_find_next_number()\n→ primo snap###.raw libero"]
    BEGIN["gfx_snapshot_begin('/sdcard/snap###.raw')"]
    HEADER["Scrive intestazione larghezza + altezza\n(2 × uint32 LE = 8 byte)"]
    PREFILL["Precompila l'area dei pixel con zeri"]
    REDRAW{Flash in\ncorso?}
    FLASH["draw_flashing_screen()\ndraw_progress(last_percent)"]
    MENU["draw_menu()\nshow_status(se presente)"]
    END["gfx_snapshot_end() - fclose"]
    INCR["s_snapshot_count++"]
    RELEASE["Attende GPIO0 HIGH + debounce 50ms"]

    GPIO0 --> DEBOUNCE --> MOUNT --> NEXT --> BEGIN
    BEGIN --> HEADER --> PREFILL --> REDRAW
    REDRAW -- sì --> FLASH --> END
    REDRAW -- no --> MENU --> END
    END --> INCR --> RELEASE
```

I file snapshot si chiamano `snap000.raw` fino a `snap999.raw`. `snap_find_next_number()` scandisce i file esistenti sulla SD per trovare il primo indice non utilizzato. Il formato raw (larghezza + altezza con intestazione `uint32` LE seguita dai dati dei pixel RGB565, in ordine di riga) può essere convertito in PNG con lo strumento host in [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md).

---

## Registrazione dei log (`factory_log.h`)

Il modulo usa uno schema di registrazione dei log a due livelli, completamente indipendente dal sistema `esp3d_log` del firmware principale (vedi [`factory_logging`](factory_logging.md)):

```mermaid
graph LR
    FLAG{ENABLE_FACTORY_DEBUG_LOG\nin CMakeLists.txt}
    FLAG -- OFF --> PROD["FACTORY_LOG_LEVEL = 0\nFACTORY_LOGD → nessuna operazione\nsdkconfig.prod_log applicato\n(silenzia i messaggi di avvio di ESP-IDF)"]
    FLAG -- ON  --> DEV["FACTORY_LOG_LEVEL = 1\nFACTORY_LOGD → ESP_LOGI\nsolo sdkconfig base"]
    BOTH["factory_log_silence_sd_stack()\nchiamata all'inizio di app_main\n→ silenzia i tag sdmmc / fatfs / sdspi\nin fase di esecuzione (in entrambe le modalità)"]
    PROD --> BOTH
    DEV  --> BOTH
```

| Macro / Funzione | Comportamento |
|-----------------|----------|
| `FACTORY_LOGD(tag, fmt, ...)` | → `ESP_LOGI` quando `FACTORY_LOG_LEVEL=1`, altrimenti non esegue nulla |
| `ESP_LOGW` / `ESP_LOGE` | Sempre attivi, indipendentemente dal livello di log |
| `factory_log_silence_sd_stack()` | Chiama `esp_log_level_set(ESP_LOG_NONE)` per 8 tag dei driver SD/FAT a runtime |

Lo zittitore dello stack SD viene invocato come primissima istruzione in `app_main` per evitare che il rumore interno del driver SD inquini il monitor seriale anche nelle build di debug.

---

## Riepilogo della configurazione hardware

| Periferica | Interfaccia | Note |
|------------|-----------|-------|
| Display ST7796 | SPI (`TFT_HOST`) | 320×480 verticale, RGB565, trasferimenti SPI DMA a chunk |
| DC del display | GPIO `TFT_DC` | Selezione Dati/Comando |
| RST del display | GPIO `TFT_RST` | Attivo basso, impulso di 10 ms, poi 120 ms di sleep |
| CS del display | GPIO `TFT_CS` | Chip select SPI |
| Retroilluminazione del display | GPIO `TFT_LED` | Attiva alta; spenta durante `st7796_init`, accesa dopo `gfx_init` |
| Touch GT911 | I2C (`TOUCH_I2C_PORT_IDX`) | SDA = `TOUCH_I2C_SDA_PIN`, SCL = `TOUCH_I2C_SCL_PIN` |
| RST GT911 | GPIO `TOUCH_RST_PIN` | Reset del controller touch |
| INT GT911 | GPIO `TOUCH_IRQ_PIN` | Linea di interrupt (polling nell'app factory, nessun ISR) |
| Pulsanti fisici | `GPIO_NUM_NC` | Non montati — `buttons_init` salta la configurazione GPIO, `button_wait_press` restituisce `BTN_NONE` |
| Encoder rotativo | `GPIO_NUM_NC` | Non montato — `encoder_init` esce immediatamente, `encoder_read` restituisce `0` |
| Buzzer | `GPIO_NUM_NC` | Non montato — `buzzer_beep_short` non esegue nulla |
| Trigger snapshot | GPIO0 | Solo se `ENABLE_SNAPSHOT` è compilato |
| Scheda SD | SPI o SDIO | Tramite `sdcard_mount()` / `sdcard_unmount()` |

---

## Convenzioni dei file sulla scheda SD

| Percorso | Scopo | Dopo il successo | Dopo il fallimento |
|------|---------|---------------|---------------|
| `/sdcard/esp3dfw.bin` | Immagine del firmware da flashare | Rinominato → `esp3dfw.ok` | Rinominato → `esp3dfw.bad` |
| `/sdcard/esp3dfw.ok` | Registro dell'ultimo flash del firmware riuscito | — | — |
| `/sdcard/esp3dfw.bad` | Registro dell'ultimo flash del firmware fallito | — | — |
| `/sdcard/ui_resources.bin` | Immagine delle risorse dell'interfaccia da flashare | Rinominato → `ui_resources.ok` | Rinominato → `ui_resources.bad` |
| `/sdcard/ui_resources.ok` | Registro dell'ultimo flash delle risorse riuscito | — | — |
| `/sdcard/ui_resources.bad` | Registro dell'ultimo flash delle risorse fallito | — | — |
| `/sdcard/snap###.raw` | Snapshot dello schermo (opzionale, `ENABLE_SNAPSHOT`) | — | — |

`probe_sd_files()` monta la SD, verifica la presenza di `esp3dfw.bin` e `ui_resources.bin`, poi la smonta. Viene chiamato all'avvio e di nuovo dopo ogni flash fallito, per aggiornare i badge indicatore `FW`/`RES` nell'intestazione del menu.

---

## Confronto con le factory app di altre schede

Questo modulo è identico, dal punto di vista architetturale, alla referenza [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md). Le differenze specifiche della scheda si limitano a:

| Aspetto | ESP32S3-BZM-TFT35-GT911 | pibot_pendant_v1_0 |
|--------|-------------------------|---------------------|
| Driver del display | ST7796 SPI | ILI9341 SPI |
| Risoluzione dello schermo | 320 × 480 | 240 × 320 |
| Controller touch | GT911 (I2C, capacitivo) | XPT2046 (SPI, resistivo) |
| Pulsanti fisici | Nessuno (`GPIO_NUM_NC`) | 3× GPIO (montati) |
| Encoder rotativo | Nessuno (`GPIO_NUM_NC`) | Encoder PCNT a quadratura (montato) |
| Buzzer | Nessuno (`GPIO_NUM_NC`) | Buzzer PWM su GPIO (montato) |
| Hook del bootloader | Non usato (accesso solo software) | `is_button_pressed` all'avvio |
| Dimensioni del font | 11 × 21 px (scala ×4/3) | 8 × 16 px (riferimento) |
| Scala del layout dell'interfaccia | ×4/3 rispetto al riferimento | Riferimento |
| Bootloader personalizzato | Non presente | [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) |

---

## Documentazione correlata

- [`esp32s3_bzm_tft35_gt911_factory_app`](esp32s3_bzm_tft35_gt911_factory_app.md) — Modulo principale: factory app completa, tutti i moduli fratelli, script di build
- [`esp32s3_bzm_tft35_gt911_factory_app_display`](esp32s3_bzm_tft35_gt911_factory_app_display.md) — API GFX e driver SPI ST7796
- [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) — Touch GT911, pulsanti (operazione nulla), encoder (operazione nulla), buzzer (operazione nulla)
- [`esp32s3_bzm_tft35_gt911_factory_app_storage`](esp32s3_bzm_tft35_gt911_factory_app_storage.md) — Montaggio/smontaggio della scheda SD
- [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md) — Strumenti host per il flash e convertitore raw→PNG
- [`esp32s3_bzm_tft35_gt911_bsp`](esp32s3_bzm_tft35_gt911_bsp.md) — Board Support Package usato dal firmware principale
- [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) — Implementazione di riferimento da cui questo modulo deriva
- [`factory_logging`](factory_logging.md) — Convenzioni di registrazione dei log condivise dalla factory app
- [`factory_update_actions_otadata`](factory_update_actions_otadata.md) — Progettazione del backup/ripristino dei dati OTA condivisa tra le schede
- [`factory_update_actions_sd_flash`](factory_update_actions_sd_flash.md) — Pattern di flash del firmware e delle risorse basati su SD
