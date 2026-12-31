---
title: "esp32s3_4827s043c_factory"
---

# esp32s3_4827s043c_factory

Il modulo `esp32s3_4827s043c_factory` è l'**applicazione della partizione factory/recovery** per la scheda ESP32-S3 4827S043C, un pannello display capacitivo touch da 4.3″ basato sul controller RGB ILI9485 e sull'IC touch GT911 I2C. Fornisce un menu di recovery del firmware autonomo, navigabile tramite touch, che può flashare di nuovo le partizioni dell'applicazione principale OTA e la partizione di dati `ui_resources` direttamente da una scheda microSD. Poiché questa variante della scheda viene fornita senza pulsanti fisici, senza buzzer e senza encoder rotativo (tutti i pin sono `GPIO_NUM_NC`), tutta la navigazione è gestita esclusivamente da tre regioni di pulsanti virtuali a schermo renderizzate nella parte inferiore del display.

---

## Indice

1. [Posizione del modulo nel sistema](#1-posizione-del-modulo-nel-sistema)
2. [Contesto hardware](#2-contesto-hardware)
3. [Architettura del modulo](#3-architettura-dei-moduli)
4. [Applicazione factory (`Factory/main/`)](#4-applicazione-factory-factorymain)
   - 4.1 [Sequenza di inizializzazione](#41-sequenza-di-inizializzazione)
   - 4.2 [Ripristino del backup OTA](#42-ripristino-del-backup-ota)
   - 4.3 [Sistema del menu](#43-sistema-del-menu)
   - 4.4 [Navigazione touch](#44-navigazione-touch)
   - 4.5 [Azione di flash del firmware](#45-azione-di-flash-del-firmware)
   - 4.6 [Azione di flash delle risorse](#46-azione-di-flash-delle-risorse)
   - 4.7 [Sottosistema Snapshot (facoltativo)](#47-sottosistema-snapshot-facoltativo)
5. [Livello grafico (`gfx.c`)](#5-livello-grafico-gfxc)
6. [Driver periferici](#6-driver-periferici)
   - 6.1 [Touch — GT911 (I2C)](#61-touch--gt911-i2c)
   - 6.2 [Scheda SD (SPI)](#62-scheda-sd-spi)
   - 6.3 [Pulsanti](#63-pulsanti)
   - 6.4 [Buzzer](#64-buzzer)
   - 6.5 [Encoder rotativo](#65-encoder-rotativo)
   - 6.6 [Gate di logging (`factory_log.h`)](#66-gate-di-logging-factory_logh)
7. [Board Support Package (`components/bsp/`)](#7-pacchetto-di-supporto-della-scheda-componentsbsp)
   - 7.1 [Inizializzazione del display — ILI9485 RGB](#71-inizializzazione-del-display--ili9485-rgb)
   - 7.2 [Flush sincronizzato con VSYNC](#72-flush-sincronizzato-con-vsync)
   - 7.3 [Inizializzazione LVGL](#73-inizializzazione-di-lvgl)
   - 7.4 [Callback di lettura touch](#74-callback-di-lettura-touch)
   - 7.5 [Eventi dei controlli personalizzati](#75-eventi-di-controllo-personalizzati)
8. [Sistema di build (`build_scripts/`)](#8-sistema-di-build-build_scripts)
9. [Mappa flash e layout OTA](#9-mappa-flash-e-layout-ota)
10. [Diagrammi del flusso di dati](#10-diagrammi-del-flusso-di-dati)
11. [Moduli correlati](#11-moduli-correlati)

---

## 1. Posizione del modulo nel sistema

Questo modulo è un **figlio** del target della scheda `esp32s3_4827s043c` ed è uno dei tre sotto-moduli che costituiscono il pacchetto completo della scheda:

```mermaid
graph TD
    esp32s3_4827s043c["esp32s3_4827s043c<br/>(radice della scheda)"]
    esp32s3_4827s043c_factory["esp32s3_4827s043c_factory<br/>(questo modulo - Factory/main/)"]
    esp32s3_4827s043c_bsp["esp32s3_4827s043c_bsp<br/>(components/bsp/)"]
    esp32s3_4827s043c_build["esp32s3_4827s043c_build_scripts<br/>(build_scripts/)"]

    esp32s3_4827s043c --> esp32s3_4827s043c_factory
    esp32s3_4827s043c --> esp32s3_4827s043c_bsp
    esp32s3_4827s043c --> esp32s3_4827s043c_build
```

L'app factory è **separata dal firmware principale**. Risiede nella partizione OTA `factory` dell'ESP32-S3 e vi si entra solo tramite il trigger software `[ESP444]FACTORY` emesso dal firmware principale (vedi `esp444.cpp`). In questa scheda non è presente alcun hook di bootloader personalizzato — la scheda non ha un pulsante fisico da tenere premuto durante l'accensione, quindi `ENABLE_CUSTOM_BOOT_LOADER` è `OFF` in `CMakeLists.txt`. Il firmware principale stesso salva lo stato della partizione OTA prima di cambiare la destinazione di avvio.

In contrasto, le schede che **hanno** un hook di bootloader personalizzato (ad es. `pibot_pendant_v1_0`, `ESP32_S3_WROOM_CAM`) permettono all'utente di tenere premuto un pulsante fisico all'accensione per entrare nella modalità di recupero — vedi [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md).

---

## 2. Contesto hardware

| Caratteristica | Valore |
|---|---|
| SoC | ESP32-S3 (dual-core Xtensa LX7, 240 MHz) |
| Pannello del display | ILI9485 — 480 × 272 fisici (RGB parallelo) |
| Orientamento logico | ruotato di 90° → telaio verticale 272 × 480 |
| IC touch | Goodix GT911 (capacitivo, I2C) |
| Pulsanti fisici | **Nessuno** — tutti `GPIO_NUM_NC` |
| Encoder rotativo | **Nessuno** — tutti `GPIO_NUM_NC` |
| Buzzer | **Nessuno** — `GPIO_NUM_NC` |
| Scheda SD | SPI (host SPI dedicato) |
| PSRAM | Sì — buffer di disegno LVGL allocati in SPIRAM |

Il pannello è montato fisicamente a 90° all'interno dell'involucro. Il sistema di coordinate `gfx` tratta lo schermo come **largo 272 px × alto 480 px** (verticale). Tutte le costanti di layout in `main.c` sono scalate da un riferimento 320 × 480 (altre schede come `esp32_3248s035r`) con un fattore `272/320 ≈ 0.85`. I valori di spessore in pixel di bordi e contorni (margini interni di 1–2 px) restano non scalati.

---

## 3. Architettura dei moduli

```mermaid
graph TB
    subgraph Factory["Applicazione Factory - Factory/main/"]
        main["main.c<br/>(app_main, menu, azioni)"]
        gfx["gfx.c<br/>(disegno dei pixel, istantanea)"]
        touch["touch.c<br/>(polling GT911)"]
        sdcard["sdcard.c<br/>(montaggio/smontaggio SPI)"]
        buttons["buttons.c<br/>(input GPIO, debounce)"]
        buzzer["buzzer.c<br/>(beep bit-bang)"]
        encoder["encoder.c<br/>(quadratura PCNT)"]
        flog["factory_log.h<br/>(gate del log)"]
    end

    subgraph BSP["Board Support Package - components/bsp/"]
        board_init["board_init.c<br/>(board_init, init_lvgl, ecc.)"]
        ctrl_event["control_event.h<br/>(control_event_t)"]
        ctrl_types["control_types.c<br/>(control_events_init)"]
    end

    subgraph HW_Drivers["Driver hardware condivisi - hardware/common/drivers/"]
        gt911["touch_gt911"]
        bus_i2c["bus_i2c"]
        ili9485["disp_ili9485<br/>(RGB parallelo)"]
        backlight["disp_backlight"]
    end

    subgraph ESP_IDF["API ESP-IDF"]
        ota["esp_ota_ops"]
        flash["esp_flash / esp_partition"]
        fat["esp_vfs_fat + sdspi"]
        pcnt["driver/pulse_cnt"]
        lcd["esp_lcd (pannello RGB)"]
    end

    main --> gfx
    main --> touch
    main --> sdcard
    main --> buttons
    main --> buzzer
    main --> encoder
    main --> flog

    touch --> gt911
    touch --> bus_i2c
    gfx --> ili9485

    board_init --> ili9485
    board_init --> backlight
    board_init --> gt911
    board_init --> bus_i2c
    board_init --> ctrl_types
    ctrl_types --> ctrl_event

    ili9485 --> lcd
    gt911 --> bus_i2c
    sdcard --> fat
    encoder --> pcnt
    main --> ota
    main --> flash
```

---

## 4. Applicazione Factory (`Factory/main/`)

### 4.1 Sequenza di inizializzazione

`app_main()` esegue la seguente sequenza di avvio prima di entrare nel ciclo eventi principale:

```mermaid
flowchart TD
    A["app_main()"] --> B["factory_log_silence_sd_stack()"]
    B --> C["restore_otadata_from_backup()"]
    C --> D["ili9485_init()"]
    D --> E{Inizializzazione OK?}
    E -- No --> ABORT["abort()"]
    E -- Sì --> F["ili9485_backlight(true) + gfx_init()"]
    F --> G["buttons_init()"]
    G --> H["encoder_init()"]
    H --> I["touch_init()"]
    I --> J["buzzer_init()"]
    J --> K["Rileva partizioni<br/>(has_app1?)"]
    K --> L["Crea le voci del menu"]
    L --> M["probe_sd_files()"]
    M --> N["draw_menu()"]
    N --> O{ENABLE_SNAPSHOT?}
    O -- Sì --> P["gpio_config GPIO0<br/>(pulsante BOOT = attivazione snapshot)"]
    O -- No --> Q
    P --> Q["Loop eventi principale"]
```

Su questa scheda, `buttons_init()`, `buzzer_init()` ed `encoder_init()` rilevano tutti i pin `GPIO_NUM_NC` e restituiscono immediatamente senza configurare alcun GPIO. Il display e il touch sono le uniche periferiche attive.

### 4.2 Ripristino del backup OTA

Il firmware principale (vedi `esp444.cpp`) scrive un backup delle due voci di dati OTA in un settore riservato di 4 KB **prima** di cambiare la partizione di boot in `factory`. Questo backup si trova a `OTADATA_BACKUP_OFFSET = 0xB000`, in sicurezza tra la fine del bootloader e la tabella delle partizioni a `0xC000`. Una parola magica a 32 bit (`0xAA55AA55`) a `+0x40` contrassegna un backup valido.

`restore_otadata_from_backup()` viene eseguita all'inizio di `app_main()`, prima di qualsiasi inizializzazione del display o delle periferiche. L'algoritmo è:

```mermaid
flowchart TD
    R1["Leggere il magic in BACKUP+0x40"] --> R2{magic == 0xAA55AA55?}
    R2 -- No --> R_SKIP["Restituire false"]
    R2 -- Sì --> R3["Leggere 2 voci da 32 byte<br/>da OTADATA_BACKUP_OFFSET"]
    R3 --> R4{Entrambe le voci a 0xFF?}
    R4 -- Sì --> CLEAR["Cancellare il settore di backup → return"]
    R4 -- No --> R5["Cancellare i settori OTADATA<br/>(0x10000 + 0x11000)"]
    R5 --> R6["Riscrivere le voci non vuote<br/>in OTADATA"]
    R6 --> CLEAR
    CLEAR["Cancella OTADATA_BACKUP_OFFSET<br/>(impedisce il doppio ripristino)"]
```

> **Vincolo critico:** `esp_flash_erase_region(NULL, 0xB000, …)` ha come destinazione un indirizzo inferiore alla prima partizione VFS. Il valore predefinito `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS` di ESP-IDF lo rifiuta. Lo `sdkconfig` della factory deve impostare `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`. Questo è intenzionale: l'app factory è uno strumento di recupero privilegiato con accesso diretto alla memoria flash.

Quando si esegue il porting di questa scheda su un nuovo layout di flash, `OTADATA_BACKUP_OFFSET` deve essere ricalcolato e mantenuto sincronizzato con `esp444.cpp` nel firmware principale.

### 4.3 Sistema del menu

Il menu è un array allocato staticamente di struct `menu_item_t` costruito all'avvio:

```c
typedef struct {
    const char *label;
    menu_action_t action;
    uint16_t color;    /* text color when not selected */
} menu_item_t;
```

Azioni disponibili (`menu_action_t`):

| Azione | Descrizione |
|---|---|
| `MENU_ACTION_BOOT_APP0` | Imposta la partizione di boot su `app0` e riavvia |
| `MENU_ACTION_BOOT_APP1` | Imposta la partizione di boot su `app1` e riavvia (mostrata solo se `app1` esiste) |
| `MENU_ACTION_SD_UPDATE_APP0` | Flasha `esp3dfw.bin` da SD → `app0` |
| `MENU_ACTION_SD_UPDATE_APP1` | Flasha `esp3dfw.bin` da SD → `app1` (se `app1` esiste) |
| `MENU_ACTION_SD_UPDATE_RES` | Flasha `ui_resources.bin` da SD → partizione `ui_resources` |

La SD viene rilevata all'avvio e rilevata di nuovo dopo ogni operazione di flash non riuscita (`probe_sd_files()`). Le etichette indicatore SD `FW` (verde) e `RES` (ciano) appaiono nell'area dell'intestazione quando viene rilevato il file `.bin` corrispondente sulla scheda.

Funzioni di navigazione del menu:

- `menu_select(index)` — sposta la selezione, ridisegna l'elemento evidenziato precedente e quello nuovo, cancella eventuali messaggi di stato attivi.
- `menu_move(direction)` — navigazione a ciclo continuo (`+1` / `-1`), chiama `menu_select`.
- `execute_selected_action()` — esegue l'azione attualmente evidenziata.

Le costanti del layout sono scalate sul canvas logico di 272 × 480 (× 0.85 rispetto alle schede di riferimento 320 × 480):

| Costante | Valore | Ruolo |
|---|---|---|
| `MENU_START_Y` | 94 | Y del primo elemento del menu |
| `MENU_ITEM_H` | 34 | Altezza per elemento |
| `MENU_PAD_X` | 20 | Riempiimento orizzontale |
| `STATUS_Y` | `SCREEN_HEIGHT − 28 − BTN_HINT_H` | Y del testo di stato |
| `BTN_HINT_H` | `2×22 + 9 = 53` | Altezza della barra dei pulsanti virtuali |

Il layout della schermata dall'alto in basso:

```
┌──────────────────────────────────┐  ← y=0
│  "Recovery vX.Y"  (header)       │
│  ──────────────────────────────  │  ← y=40
│  Active: app0          SD: FW RES│  ← y=45 / y=68
│  ──────────────────────────────  │  ← y=88
│  [ Boot app0              ]      │  ← MENU_START_Y=94
│  [ SD -> app0             ]      │
│  [ SD -> resources        ]      │
│  ──────────────────────────────  │
│  Power off to cancel (status)    │  ← STATUS_Y
│  ══════════════════════════════  │  ← BTN_HINT_BASE_Y
│    ▲        ▼         ✓          │  ← virtual button bar
└──────────────────────────────────┘  ← y=479
```

### 4.4 Navigazione touch

Poiché non esistono pulsanti fisici, tre **regioni di pulsanti virtuali** vengono disegnate nella parte inferiore dello schermo. Ciascuna occupa l'intera altezza della barra e un terzo della larghezza dello schermo, rendendo l'area di tocco effettiva molto più grande dell'icona circolare disegnata.

```mermaid
flowchart LR
    subgraph Bar["Barra dei pulsanti virtuali - BTN_HINT_BASE_Y a SCREEN_HEIGHT"]
        B1["Colonna 0 .. col_w-1<br/>▲ SU  (BTN_1)"]
        B2["Colonna col_w .. 2×col_w-1<br/>▼ GIÙ (BTN_2)"]
        B3["Colonna 2×col_w .. SCREEN_WIDTH<br/>✓ OK   (BTN_3)"]
    end
```

`touch_hint_hit_test(x, y)` associa una coordinata touch a `BTN_1 / BTN_2 / BTN_3 / BTN_NONE`. I touch sopra `BTN_HINT_BASE_Y` restituiscono sempre `BTN_NONE`.

L'input touch nel ciclo principale usa il rilevamento del bordo (flag `touch_was_pressed`) per attivarsi solo sul bordo di salita di una pressione:

```mermaid
sequenceDiagram
    participant ML as Loop principale
    participant Touch as touch_read()
    participant HitTest as touch_hint_hit_test()
    participant GFX as gfx / buzzer
    participant Dispatch as dispatch_button()

    ML->>Touch: leggi
    Touch-->>ML: pressed=true, x, y
    ML->>HitTest: test di hit (x, y)
    HitTest-->>ML: vbtn (BTN_1/2/3)
    ML->>GFX: draw_button_hint_pressed(vbtn)
    ML->>GFX: buzzer_beep_short() - nessuna azione su questa scheda
    ML->>ML: vTaskDelay 80 ms
    ML->>GFX: draw_button_hints() - ripristina i colori
    ML->>Dispatch: dispatch_button(vbtn)
```

`dispatch_button()` è il gestore unificato unico sia per i pulsanti fisici (quando presenti su altre schede) sia per i pulsanti touch virtuali:

| Pulsante | Azione |
|---|---|
| `BTN_1` | `menu_move(-1)` — scorri verso l'alto |
| `BTN_2` | `menu_move(+1)` — scorri verso il basso |
| `BTN_3` | `execute_selected_action()` — conferma |

### 4.5 Azione di flash del firmware

`action_sd_update(target_label)` flasha `esp3dfw.bin` dalla scheda SD alla partizione OTA indicata usando la normale API OTA di ESP-IDF:

```mermaid
flowchart TD
    A["action_sd_update(label)"] --> B["esp_partition_find_first → target_part"]
    B --> C{Trovata?}
    C -- No --> ERR1["show_status: Partizione non trovata"]
    C -- Sì --> D["sdcard_mount()"]
    D --> E{OK?}
    E -- No --> ERR2["show_status: Nessuna scheda SD!"]
    E -- Sì --> F["fopen(FW_FILENAME)"]
    F --> G{File presente?}
    G -- No --> ERR3["show_status: Nessun esp3dfw.bin"]
    G -- Sì --> H["fseek → ottieni la dimensione del file, valida"]
    H --> I{dimensione valida?}
    I -- No --> ERR4["show_status: Dimensione non valida"]
    I -- Sì --> J["draw_flashing_screen()"]
    J --> K["esp_ota_begin()"]
    K --> L["Ciclo lettura+scrittura (blocchi da 1 KB)<br/>draw_progress() a ogni percentuale modificata"]
    L --> M["esp_ota_end()"]
    M --> N["esp_ota_set_boot_partition()"]
    N --> O["rinomina esp3dfw.bin → esp3dfw.ok"]
    O --> P["sdcard_unmount()"]
    P --> Q["vTaskDelay 2 s → esp_restart()"]
    L -- errore di lettura/scrittura --> FAIL["esp_ota_abort()<br/>rinomina → esp3dfw.bad<br/>probe_sd_files() + draw_menu()"]
```

Dopo un flash riuscito, il file sorgente viene rinominato in `esp3dfw.ok` sulla scheda SD. In caso di errore diventa `esp3dfw.bad`. Questo consente all'operatore di distinguere un flash riuscito da uno fallito senza dover rimuovere la scheda.

### 4.6 Azione di flash delle risorse

`action_sd_update_res()` scrive `ui_resources.bin` dalla scheda SD nella partizione di dati `ui_resources`. A differenza del flash del firmware, utilizza direttamente `esp_partition_erase_range` + `esp_partition_write` (senza handle OTA), poiché `ui_resources` è una partizione di dati grezza, non uno slot di app OTA.

Il binario inizia con un'intestazione di build di 16 byte (`"ESP3"` + stringa di 12 caratteri della variante) generata da `generate_resources.py`. L'app di fabbrica legge e registra questa intestazione nei log per aiutare a diagnosticare le discrepanze di variante, ma non blocca il flash in caso di discrepanza: ci si aspetta che l'operatore verifichi preventivamente il binario corretto.

Dopo il flash, il file viene rinominato in `ui_resources.ok` o `ui_resources.bad` seguendo la stessa convenzione usata per il flash del firmware.

### 4.7 Sottosistema snapshot (facoltativo)

Quando `ENABLE_SNAPSHOT` è definito in fase di compilazione, premendo `GPIO0` (il pulsante `BOOT` dell'ESP32-S3, sempre fisicamente presente sul modulo) si attiva una cattura completa dello schermo sulla scheda SD:

```mermaid
flowchart TD
    A["snapshot_check()"] --> B{GPIO0 basso?}
    B -- No --> SKIP["ritorna immediatamente"]
    B -- Sì --> C["vTaskDelay 50 ms di debounce"]
    C --> D{Ancora basso?}
    D -- No --> SKIP
    D -- Sì --> E["snapshot_take()"]
    E --> F["sdcard_mount()"]
    F --> G["snap_find_next_number()<br/>(scansione snap000.raw .. snap999.raw)"]
    G --> H["gfx_snapshot_begin(snapNNN.raw)"]
    H --> I{Operazione di flash in corso?}
    I -- Sì --> J["draw_flashing_screen() + draw_progress()"]
    I -- No --> K["draw_menu() + show_status()"]
    J --> L["gfx_snapshot_end()"]
    K --> L
    L --> M["Attendere il rilascio di GPIO0 + debounce"]
```

Il formato del file grezzo è: `uint32_t width` + `uint32_t height` (little-endian) seguito dai pixel RGB565 nativi in ordine row-major. Uno strumento Python companion `snap2png.py` (presente in `Factory/tools/raw2png/` di altre schede) converte questi file in PNG. L'app di fabbrica di questa scheda non include attualmente quello strumento, ma il formato del file è identico.

I controlli degli snapshot sono posizionati in punti strategici del ciclo di flash (uno per ogni percentuale di avanzamento) e nella schermata dei risultati, così l'intera operazione di flash può essere catturata visivamente.

---

## 5. Livello grafico (`gfx.c`)

Il layer GFX è un'API di disegno leggera e senza stato che opera su un singolo buffer di riga statico `uint16_t line_buf[SCREEN_WIDTH]`. Tutto il disegno viene eseguito riga per riga per ridurre al minimo l'uso dello stack e dell'heap sull'ESP32-S3 con memoria limitata.

```mermaid
graph LR
    caller["main.c<br/>funzioni draw_*"]
    gfx_api["API di gfx.c<br/>gfx_clear, gfx_hline, gfx_vline,<br/>gfx_rect, gfx_fill_rect,<br/>gfx_draw_char, gfx_draw_string"]
    gfx_flush_int["gfx_flush() - wrapper interno"]
    ili9485_flush["ili9485_flush()<br/>(SPI → pannello)"]
    snap_write["snap_write()<br/>(scrittura pixel su SD)"]

    caller --> gfx_api
    gfx_api --> gfx_flush_int
    gfx_flush_int --> ili9485_flush
    gfx_flush_int -.->|"Solo ENABLE_SNAPSHOT"| snap_write
```

Tutti i dati dei pixel sono scambiati a livello di byte prima della trasmissione (l'ILI9485 si aspetta RGB565 big-endian su SPI). `snap_write()` ri-inverte i byte riportandoli al RGB565 nativo quando scrive nel file snapshot della scheda SD, posizionandosi sull'offset di file corretto per ogni riga.

**Riepilogo dell'API GFX:**

| Funzione | Descrizione |
|---|---|
| `gfx_init()` | Nessuna operazione su questa scheda (hook riservato) |
| `gfx_clear(color)` | Riempie l'intero schermo con un colore, riga per riga |
| `gfx_hline(x, y, w, color)` | Linea orizzontale, ritagliata nei limiti dello schermo |
| `gfx_vline(x, y, h, color)` | Linea verticale (flush di un singolo pixel per riga) |
| `gfx_rect(x, y, w, h, color)` | Rettangolo del contorno (quattro chiamate a h/vline) |
| `gfx_fill_rect(x, y, w, h, color)` | Rettangolo pieno, riga per riga |
| `gfx_draw_char(x, y, c, fg, bg)` | Glifo bitmap 8 × 16 da `font8x16` |
| `gfx_draw_string(x, y, str, fg, bg)` | Rendering della stringa tramite ripetute chiamate a `gfx_draw_char` |
| `gfx_snapshot_begin(filepath)` | Apre il file `.raw`, scrive l'header di 8 byte, pre-riempie di nero |
| `gfx_snapshot_end()` | Esegue il flush e chiude il file snapshot |
| `gfx_snapshot_is_capturing()` | Restituisce `true` mentre una cattura è in corso |

---

## 6. Driver periferici

### 6.1 Touch — GT911 (I2C)

`touch.c` è un wrapper leggero del componente condiviso `hardware/common/drivers/touch_gt911`, lo stesso driver usato dal BSP del firmware principale. Qui non avviene alcuna ri-implementazione: il driver condiviso gestisce la comunicazione I2C, i flag di scambio/inversione delle coordinate da `hw_config.h` e il rilevamento automatico delle coordinate massime native del pannello dai registri del dispositivo GT911.

```c
typedef struct {
    bool    pressed;
    int16_t x;      /* display pixel column */
    int16_t y;      /* display pixel row   */
} touch_point_t;
```

`touch_read()` chiama `touch_gt911_read()` e copia il risultato direttamente. Non è necessario alcun ulteriore ridimensionamento delle coordinate perché il driver GT911 applica internamente i flag di swap/invert.

### 6.2 Scheda SD (SPI)

`sdcard.c` monta la scheda SD tramite `esp_vfs_fat_sdspi_mount()` in `/sdcard`. Mantiene il bus SPI inizializzato attraverso i cicli di smontaggio/rumontaggio per evitare conflitti con la periferica SPI del TFT — `spi_bus_free()` non viene deliberatamente chiamato in `sdcard_unmount()`. Il bus viene inizializzato una sola volta (protetto da un flag `spi_bus_inited`).

File attesi nella radice della scheda SD:

| Nome file | Ruolo | Rinomina dopo il flash |
|---|---|---|
| `esp3dfw.bin` | Binario principale del firmware | → `esp3dfw.ok` (successo) / `esp3dfw.bad` (fallimento) |
| `ui_resources.bin` | Immagine della partizione delle risorse dell'interfaccia | → `ui_resources.ok` / `ui_resources.bad` |

### 6.3 Pulsanti

`buttons.c` implementa il polling dei GPIO con debounce di 50 ms. Su questa scheda tutti e tre i pin dei pulsanti sono `GPIO_NUM_NC`, quindi `buttons_init()` rileva un `pin_mask` tutto a zero e salta completamente `gpio_config()`. `button_wait_press(timeout_ms)` esegue il polling ogni 20 ms e restituisce `BTN_NONE` in caso di timeout. Il codice è strutturalmente identico a `pibot_pendant_v1_0`, quindi funziona senza modifiche se questa variante della scheda avesse in futuro pulsanti fisici montati.

### 6.4 Buzzer

`buzzer.c` usa la generazione bit-bang di un'onda quadra a 2700 Hz per una durata di 40 ms (`buzzer_beep_short()`). Su questa scheda `BUZZER_PIN == GPIO_NUM_NC`; sia `buzzer_init()` sia `buzzer_beep_short()` restituiscono immediatamente dopo il controllo `GPIO_IS_VALID_GPIO()`. I punti di chiamata in `main.c` non sono resi condizionali — restano invariati indipendentemente dalle capacità della scheda.

### 6.5 Encoder rotativo

`encoder.c` usa la periferica PCNT dell'ESP32-S3 per la decodifica in quadratura (4 impulsi/scatto, filtro glitch di 1000 ns). `encoder_init()` verifica `GPIO_IS_VALID_GPIO()` sia per `ENCODER_A_PIN` sia per `ENCODER_B_PIN` e salta completamente la configurazione PCNT quando sono `GPIO_NUM_NC`. `encoder_read()` restituisce `0` finché `s_initialized` è false. Il loop principale esegue il polling dell'encoder ogni ~100 ms (governato da `button_wait_press(100)`).

### 6.6 Gate di logging (`factory_log.h`)

L'app factory usa un gate di logging definito in fase di compilazione, indipendente dal livello di log principale di sdkconfig:

```c
#if FACTORY_LOG_LEVEL
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`FACTORY_LOG_LEVEL` è impostato dall'opzione `ENABLE_FACTORY_DEBUG_LOG` in `Factory/CMakeLists.txt`. Gli avvisi (`ESP_LOGW`) e gli errori (`ESP_LOGE`) sono sempre attivi a prescindere da questa condizione.

`factory_log_silence_sd_stack()` — chiamata all'inizio di `app_main()` — sopprime i log di runtime prolissi di `sdmmc`, `vfs_fat_sdmmc`, `sdspi`, `fatfs` e dei tag correlati tramite `esp_log_level_set()`. Questo è indipendente dalla soppressione a livello di sdkconfig applicata ai messaggi IDF di early boot (emessi prima dell'esecuzione di `app_main()` e quindi non sopprimibili a runtime).

---

## 7. Pacchetto di supporto della scheda (`components/bsp/`)

Il BSP è usato dal **firmware principale**, non dall'app factory (che usa i propri driver periferici minimali descritti in §6). È documentato qui perché definisce la configurazione hardware di riferimento per questa scheda.

### 7.1 Inizializzazione del display — ILI9485 RGB

`board_init()` inizializza il sistema nel seguente ordine:

```mermaid
flowchart TD
    board_init --> A1["activity_manager_init()"]
    A1 --> A2["backlight_configure() + backlight_set(0)"]
    A2 --> A3["disp_ili9485_configure()"]
    A3 --> A4["init_touch_controller()"]
    A4 --> A5["init_lvgl()"]
    A5 --> A6["backlight_set(BACKLIGHT_DEFAULT_LEVEL_PCT)"]
    A6 --> A7["control_events_init()"]
```

Il display ILI9485 è controllato tramite l'API `esp_lcd_rgb_panel` di ESP-IDF attraverso il driver condiviso `disp_ili9485` in `hardware/drivers_video_rgb/`. Vedi [display_rgb_drivers.md](display_rgb_drivers.md) per i dettagli a livello di driver.

### 7.2 Flush sincronizzato con VSYNC

Il pannello RGB condivide un singolo frame buffer tra la CPU e il controller del display. Per eliminare il tearing, la callback di flush di LVGL si sincronizza con l'interruzione VSYNC del pannello usando una coppia di semafori binari FreeRTOS:

```mermaid
sequenceDiagram
    participant LVGL as Task di rendering LVGL (Core 1)
    participant Flush as lvgl_flush_cb()
    participant ISR as disp_on_vsync_event() [ISR]

    LVGL->>Flush: Callback di flush invocata
    Flush->>Flush: Scrittura snapshot opzionale (ENABLE_SNAPSHOT)
    Flush->>Flush: Scambio di byte RGB565 (DISPLAY_SWAP_COLOR_FLAG)
    Flush->>ISR: xSemaphoreGive(sem_gui_ready)
    ISR->>Flush: xSemaphoreGive(sem_vsync_end) - viene attivato su VSYNC
    Flush->>LVGL: esp_lcd_panel_draw_bitmap()
    Flush->>LVGL: lv_display_flush_ready()
```

`sem_gui_ready` segnala all'ISR che il rendering della CPU è completo; `sem_vsync_end` segnala alla callback di flush che VSYNC è stato generato e che è sicuro inviare il buffer al pannello.

### 7.3 Inizializzazione di LVGL

`init_lvgl()` esegue la seguente configurazione:

1. Chiama `lv_init()`
2. Crea i semafori `sem_vsync_end` e `sem_gui_ready`
3. Registra `disp_on_vsync_event` come callback VSYNC del pannello RGB
4. Crea l'oggetto display LVGL a `DISPLAY_WIDTH_PX × DISPLAY_HEIGHT_PX`
5. Alloca uno o due draw buffer dalla **SPIRAM** (`MALLOC_CAP_SPIRAM`)
6. Configura `LV_COLOR_FORMAT_RGB565`, la modalità di rendering parziale e `lvgl_flush_cb`
7. Avvia l'`esp_timer` del tick LVGL (periodo: `LVGL_TICK_PERIOD_MS`)
8. Crea e registra la periferica di input touch GT911 con un periodo di polling di 10 ms

### 7.4 Callback di lettura touch

`touch_read_cb()` converte le coordinate native del GT911 in coordinate di pixel del display usando un rapporto rispetto a `touch_gt911_get_x_max()` / `touch_gt911_get_y_max()`, poi inoltra il risultato a LVGL come `LV_INDEV_STATE_PRESSED` o `LV_INDEV_STATE_RELEASED`.

Si integra anche con il **gestore di attività**: il primo touch che sveglia il display da una sospensione per timeout dello schermo viene consumato per l'evento di risveglio e non viene inoltrato a LVGL, evitando attivazioni accidentali dell'interfaccia.

### 7.5 Eventi di controllo personalizzati

`control_events_init()` registra tre codici evento LVGL specifici della scheda usando `lv_event_register_id()`:

| Simbolo | Ruolo |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | Pressione dell'interruttore fisico (non popolato su questa scheda) |
| `LV_EVENT_SWITCH_RELEASED` | Rilascio dell'interruttore fisico |
| `LV_EVENT_POTENTIOMETER_CHANGED` | Variazione del potenziometro analogico (non popolato) |

Questi vengono trasportati nei payload `control_event_t` attraverso il sistema di eventi LVGL. Su questa scheda sono attivi solo gli eventi touch; gli eventi dell'interruttore e del potenziometro sono riservati a future varianti hardware che potrebbero includere questi componenti.

```c
typedef struct {
    lv_indev_t      *indev;
    uint32_t         btn_id;
    lv_indev_type_t  type;
    control_family_t family_id;
    int32_t          steps;
    uint32_t         press_duration;  /* milliseconds */
} control_event_t;
```

---

## 8. Sistema di build (`build_scripts/`)

Gli script di build coordinano tutte le build ESP-IDF per le varianti di firmware di questa scheda. Sono wrapper Python attorno a `idf.py` che iniettano gli argomenti CMake specifici di ogni variante.

```mermaid
flowchart TD
    build_one["build_one.py main()"] --> parse["Analizza argv<br/>(nome della variante, --clean, --check)"]
    parse --> lookup["Cerca il nome in<br/>dict VARIANTS | FACTORY_VARIANTS"]
    lookup --> dispatch{Flag --check?}
    dispatch -- Sì --> check_variant["check_variant(config)<br/>run_cmake_check()"]
    dispatch -- No --> build_variant["build_variant(config)"]

    build_variant --> clean{Flag --clean?}
    clean -- Sì --> clean_dirs["clean_build_dir()<br/>pulizia installer_dir"]
    clean -- No --> gen_res["generate_resources()<br/>(partizione ui_resources)"]
    gen_res --> cmake_build["run_cmake_build()"]
    cmake_build --> size["_show_size_report()"]
    size --> artifacts["copy_factory_artifacts()<br/>_copy_ui_resources_bin()<br/>_package_user_resources_kit()"]
    artifacts --> flash_map["generate_flash_map()"]
```

`make_variant_args()` in `variants.py` costruisce l'elenco dei flag CMake `-D` a partire da `DEFAULT_OFF_CMAKE_ARGS` (tutte le funzionalità disattivate per impostazione predefinita) più eventuali flag di funzionalità abilitati esplicitamente per la variante, ad esempio `ENABLE_SNAPSHOT`, `ENABLE_FACTORY_DEBUG_LOG` o i flag di selezione del trasporto.

---

## 9. Mappa flash e layout OTA

L'app factory e il firmware principale condividono una mappa flash comune. Indirizzi critici:

| Regione | Offset | Note |
|---|---|---|
| Bootloader | `0x0000` | Bootloader IDF standard — nessun hook personalizzato su questa scheda |
| Backup dei dati OTA | `0xB000` | Scritto dal firmware principale prima del passaggio a factory |
| Tabella partizioni | `0xC000` | Tabella partizioni IDF standard |
| NVS | `0xD000` | Prima partizione, inizio dell'area gestita da VFS |
| Dati OTA (`otadata`) | `0x10000` | Due settori da 4 KB (voci a `+0x0000` e `+0x1000`) |
| Partizione `factory` | secondo la tabella | Questa app di recupero risiede qui |
| Partizione `app0` | secondo la tabella | Slot OTA principale del firmware principale |
| Partizione `app1` | secondo la tabella | Slot secondario (se presente nella tabella partizioni) |
| `ui_resources` | secondo la tabella | Partizione di dati grezzi per immagini, font e temi dell'interfaccia |

Il settore di backup OTA a `0xB000` soddisfa tutti i vincoli:
- Dopo la fine del bootloader
- Prima della tabella partizioni (`0xC000`)
- Non si sovrappone ad alcuna partizione (NVS inizia a `0xD000`)
- Allineato a 4 KB

> **Nota sul porting:** se la dimensione del bootloader cambia (ad esempio abilitando un bootloader personalizzato su una scheda derivata), `OTADATA_BACKUP_OFFSET` deve essere ricalcolato e il nuovo valore deve essere applicato in modo identico sia in `Factory/main/main.c` (app factory) sia in `esp444.cpp` (firmware principale).

---

## 10. Diagrammi del flusso di dati

### Flusso complessivo di ingresso e uscita del recupero

```mermaid
flowchart TD
    MFW["Firmware principale<br/>(in esecuzione da app0 o app1)"]
    ESP444["L'utente invia il comando ESP444 FACTORY"]
    Backup["Firmware principale: backup dell'otadata → 0xB000"]
    Switch["esp_ota_set_boot_partition(factory)"]
    Reboot1["esp_restart()"]
    Factory["L'app Factory si avvia<br/>(questo modulo)"]
    RestoreOTA["restore_otadata_from_backup()"]
    Menu["Mostra il menu di recupero"]

    UserBoot["L'utente seleziona: Boot appX"]
    UserFlash["L'utente seleziona: SD → appX"]
    UserRes["L'utente seleziona: SD → resources"]

    SetBoot["esp_ota_set_boot_partition(appX)"]
    WriteOTA["esp_ota_begin/write/end<br/>+ set_boot_partition(appX)"]
    WriteRes["esp_partition_erase + write<br/>(partizione ui_resources)"]

    Reboot2["esp_restart() → firmware principale"]

    MFW --> ESP444 --> Backup --> Switch --> Reboot1 --> Factory
    Factory --> RestoreOTA --> Menu
    Menu --> UserBoot --> SetBoot --> Reboot2
    Menu --> UserFlash --> WriteOTA --> Reboot2
    Menu --> UserRes --> WriteRes --> Reboot2
```

### Flusso dei dati dell'aggiornamento SD (firmware)

```mermaid
flowchart LR
    SD["Scheda SD<br/>esp3dfw.bin"] -->|"fread - chunk da 1 KB"| Buf["uint8_t buf[1024]<br/>(buffer nello stack)"]
    Buf -->|"esp_ota_write()"| Flash["NOR Flash<br/>partizione app0 / app1"]
    Flash -->|"esp_ota_end() +<br/>esp_ota_set_boot_partition()"| OTA["otadata aggiornato"]
    OTA -->|"esp_restart()"| Boot["Avvio successivo: firmware aggiornato"]
```

---

## 11. Moduli correlati

| Modulo | Relazione |
|---|---|
| [esp32s3_4827s043c_bsp.md](esp32s3_4827s043c_bsp.md) | BSP usato dal firmware principale su questa scheda — definisce l'integrazione ILI9485 / GT911 / LVGL |
| [esp32s3_4827s043c_build_scripts.md](esp32s3_4827s043c_build_scripts.md) | Orchestrazione del sistema di build per tutte le varianti del firmware di questa scheda |
| [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | Implementazione di riferimento dello stesso pattern di factory con pulsanti fisici, buzzer, encoder e display SPI ILI9341 |
| [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | Hook di bootloader personalizzati che consentono l'ingresso in recovery tenendo premuto il pulsante — non usati su questa scheda |
| [display_rgb_drivers.md](display_rgb_drivers.md) | Driver RGB condiviso `disp_ili9485` usato dal BSP |
| [touch_drivers.md](touch_drivers.md) | Driver condiviso `touch_gt911` usato sia dall'app factory (`touch.c`) sia dal BSP (`board_init.c`) |
| [esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md) | Scheda parallela con pannello RGB 800 × 480 (ST7262) — stesso pattern di factory, display diverso |
| [esp32s3_8048s070c_factory_app.md](esp32s3_8048s070c_factory_app.md) | Variante con pannello RGB 7″ — stesso pattern di factory |
