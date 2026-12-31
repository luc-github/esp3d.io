---
title: "esp32s3_8048s070c_factory_app_main"
---

# esp32s3_8048s070c_factory_app_main

## Panoramica

Il modulo `esp32s3_8048s070c_factory_app_main` è il **punto di ingresso dell'applicazione di recupero** per la scheda ESP32-S3 8048S070C. Viene eseguito dalla partizione OTA `factory` dedicata e fornisce un menu navigabile tramite touch che consente agli operatori di:

- Avviare una specifica partizione di applicazione OTA (`app0` o `app1`)
- Flashare un nuovo firmware principale da una scheda SD (`esp3dfw.bin`)
- Flashare nuovi dati di risorse dell'interfaccia da una scheda SD (`ui_resources.bin`)
- (Opzionale, solo per debug) Catturare snapshot dello schermo RGB565 grezzi su SD tramite GPIO0

Il modulo è la controparte diretta di [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md): condivide la stessa architettura del menu, lo stesso meccanismo di ripristino OTA e lo stesso insieme di azioni, ma è destinato a una **scheda solo touch**: l'8048S070C **non ha pulsanti fisici e nessun hook di bootloader personalizzato**. Tutta la navigazione avviene tramite tre pulsanti virtuali renderizzati in fondo al display, toccati mediante il touchscreen capacitivo GT911. Un encoder rotativo e pulsanti fisici sono supportati a livello architetturale, ma non sono presenti (`GPIO_NUM_NC`) sulla scheda in distribuzione; i relativi percorsi di codice hanno protezioni e diventano operazioni nulle a runtime.

---

## Contesto hardware della scheda

| Proprietà | Valore |
|---|---|
| MCU | ESP32-S3 |
| Display | 800 × 480, RGB parallelo (controller EK9716) |
| Orientamento fisico del vetro | Orizzontale |
| Montaggio nell'alloggiamento della pulsantiera | Ruotato di 90° |
| Canvas logico | 480 di larghezza × 272 di altezza (verticale) |
| Controller touch | GT911 capacitivo, I2C |
| Pulsanti fisici | Nessuno — `BUTTON_n_PIN = GPIO_NUM_NC` |
| Encoder | Nessuno — `ENCODER_A/B_PIN = GPIO_NUM_NC` |
| Buzzer | Nessuno — `BUZZER_PIN = GPIO_NUM_NC` |
| Scheda SD | SPI (FATFS, montata in `/sdcard`) |
| Attivazione snapshot | GPIO0 (pulsante BOOT) — solo se `ENABLE_SNAPSHOT` è definito |

Poiché questa scheda non ha un pulsante di boot fisico, **non esiste un bootloader personalizzato** per l'app factory. L'accesso alla partizione factory avviene esclusivamente tramite il comando software `[ESP444]FACTORY` emesso dal firmware principale (vedi `esp444.cpp`).

---

## Architettura

### Struttura del modulo

```
boards/esp32s3_8048s070c/Factory/main/
├── main.c              ← This module: app entry, menu, OTA actions
├── factory_log.h       ← Compile-time log gate (FACTORY_LOGD macro)
├── gfx.c / gfx.h       ← Pixel drawing layer, snapshot capture
├── buttons.c           ← GPIO button polling (no-op on this board)
├── encoder.c           ← PCNT quadrature decoder (no-op on this board)
├── touch.c / touch.h   ← GT911 I2C capacitive touch driver
├── buzzer.c            ← GPIO square-wave buzzer (no-op on this board)
└── sdcard.c            ← SPI FATFS SD mount / unmount
```

### Posizione nell'albero dei moduli

```
esp32s3_8048s070c_factory_app
├── esp32s3_8048s070c_factory_app_main      ← THIS MODULE
├── esp32s3_8048s070c_factory_app_display   (gfx.c)
├── esp32s3_8048s070c_factory_app_input     (buttons, encoder, touch, buzzer)
├── esp32s3_8048s070c_factory_app_storage   (sdcard.c)
└── esp32s3_8048s070c_factory_app_tools     (flash scripts)
```

Il BSP (`esp32s3_8048s070c_bsp`) **non è utilizzato** dall'app di fabbrica. L'app di fabbrica controlla l'hardware direttamente tramite i propri driver leggeri, invece del livello BSP integrato con LVGL usato dal firmware principale.

---

## Architettura dei componenti

```mermaid
graph TD
    subgraph Factory["App Factory - esp32s3_8048s070c"]
        MAIN["main.c\n─────────────\napp_main()\nrestore_otadata_from_backup()\nboot_partition()\nMacchina a stati del menu\nAzioni flash OTA\nCoordinatore snapshot"]

        GFX["gfx.c\n─────────────\ngfx_init / gfx_clear\ngfx_draw_string / gfx_hline\ngfx_fill_rect / gfx_rect\ngfx_flush\ngfx_snapshot_begin/end"]

        TOUCH["touch.c\n─────────────\ntouch_init() - GT911 I2C\ntouch_read() → touch_point_t"]

        BTN["buttons.c\n─────────────\nbuttons_init()\nbutton_wait_press()\n[no-op: GPIO_NUM_NC]"]

        ENC["encoder.c\n─────────────\nencoder_init()\nencoder_read()\n[no-op: GPIO_NUM_NC]"]

        BUZ["buzzer.c\n─────────────\nbuzzer_init()\nbuzzer_beep_short()\n[no-op: GPIO_NUM_NC]"]

        SD["sdcard.c\n─────────────\nsdcard_mount()\nsdcard_unmount()"]

        LOG["factory_log.h\n─────────────\nmacro FACTORY_LOGD\nfactory_log_silence_sd_stack()"]
    end

    subgraph HW["Hardware / ESP-IDF"]
        FLASH["esp_ota_ops\nesp_flash\nesp_partition"]
        GT911["GT911 Touch\nI2C"]
        EK9716_HW["EK9716 Driver\nRGB parallelo"]
        SDSPI["SPI FATFS\n/sdcard"]
        GPIO0["GPIO0\nAttivazione istantanea"]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> BUZ
    MAIN --> SD
    MAIN --> LOG
    MAIN --> FLASH

    GFX --> EK9716_HW
    TOUCH --> GT911
    SD --> SDSPI
```

---

## Strutture dati principali

### `menu_item_t`

Descrive una singola voce nel menu di recovery.

```c
typedef struct {
    const char *label;       // Display string
    menu_action_t action;    // Enum identifying the action to execute
    uint16_t color;          // RGB565 foreground color when not selected
} menu_item_t;
```

**Azioni del menu (`menu_action_t`):**

| Valore enum | Effetto |
|---|---|
| `MENU_ACTION_BOOT_APP0` | Imposta la partizione di boot su `app0` e riavvia |
| `MENU_ACTION_BOOT_APP1` | Imposta la partizione di boot su `app1` e riavvia |
| `MENU_ACTION_SD_UPDATE_APP0` | Flasha `esp3dfw.bin` da SD in `app0` |
| `MENU_ACTION_SD_UPDATE_APP1` | Flasha `esp3dfw.bin` da SD in `app1` |
| `MENU_ACTION_SD_UPDATE_RES` | Flasha `ui_resources.bin` da SD nella partizione `ui_resources` |

### `touch_point_t`

Restituito da `touch_read()` dopo la conversione delle coordinate grezze GT911 in coordinate logiche dello schermo.

```c
typedef struct {
    bool    pressed;   // True when a touch contact exists
    int16_t x;         // Scaled X in [0, SCREEN_WIDTH)
    int16_t y;         // Scaled Y in [0, SCREEN_HEIGHT)
} touch_point_t;
```

---

## Mappa degli indirizzi flash (ripristino OTA)

Il firmware principale (tramite `esp444.cpp`) scrive un backup del settore dati OTA in un'area riservata prima di passare la partizione di boot a factory. All'avvio questo modulo legge il backup e ripristina la configurazione OTA originale, quindi cancella il settore del backup per non ripetere l'operazione.

```
Flash address map (relevant region)
────────────────────────────────────────
0x00000  Bootloader
   ...
0x0B000  OTADATA_BACKUP_OFFSET   ← 4 KB backup sector (written by main firmware)
           [entry1 — 32 bytes]
           [entry2 — 32 bytes]
           [zeros until...]
   0x40:  BACKUP_MAGIC (0xAA55AA55)
0x0C000  Partition table
0x0D000  NVS partition
   ...
0x10000  OTADATA_OFFSET          ← Live OTA data (2 × 4 KB sectors)
0x11000
   ...
[app partitions]
```

> **Nota sul porting:** `OTADATA_BACKUP_OFFSET` (0xB000) deve trovarsi dopo la fine del bootloader e prima della tabella delle partizioni (0xC000) e deve essere allineato a 4 KB. Quando si esegue il porting su una scheda diversa, ricalcolare questo valore e mantenerlo identico sia in `factory/main/main.c` sia nel `esp444.cpp` del firmware principale.

> **Requisito di build:** `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` è richiesto nel `sdkconfig` di factory perché l'offset del backup ricade sotto il primo confine di partizione. Questo è intenzionale: l'app factory è uno strumento di recupero privilegiato che gestisce direttamente la flash.

---

## Sequenza di avvio

```mermaid
sequenceDiagram
    participant POR as Accensione / Reset
    participant BL as Bootloader
    participant FM as Firmware principale (app0/app1)
    participant FA as App di fabbrica (app_main)
    participant Flash as SPI Flash

    POR->>BL: Avvio
    BL->>BL: Legge l'otadata, seleziona la partizione attiva
    BL->>FM: Avvia il firmware principale

    note over FM: [ESP444]Comando FACTORY ricevuto
    FM->>Flash: Scrive il backup dell'otadata in 0xB000
    FM->>Flash: esp_ota_set_boot_partition("factory")
    FM->>FM: esp_restart()

    BL->>FA: Avvia l'app di fabbrica

    FA->>Flash: restore_otadata_from_backup()
    note over FA: Legge il magic in 0xB040,<br/>ripristina le voci in 0x10000,<br/>cancella il settore di backup

    FA->>FA: factory_log_silence_sd_stack()
    FA->>FA: ek9716_init() + gfx_init()
    FA->>FA: buttons_init() [no-op]
    FA->>FA: encoder_init() [no-op]
    FA->>FA: touch_init() [GT911 tramite I2C]
    FA->>FA: buzzer_init() [no-op]
    FA->>FA: Verifica esistenza partizione app1
    FA->>FA: probe_sd_files()
    FA->>FA: draw_menu()
    FA->>FA: Entra nel ciclo principale di input
```

---

## Ciclo principale — Smistamento dell'input

Tutte e tre le sorgenti di input (pulsanti fisici, encoder e touch) sono unificate in un'unica funzione `dispatch_button()`. Poiché i pulsanti fisici e l'encoder non sono montati su questa scheda, il percorso touch è **l'unico meccanismo di input attivo a runtime**.

```mermaid
flowchart TD
    LOOP([Tick del loop principale])

    LOOP --> SNAP{{"ifdef ENABLE_SNAPSHOT\nsnapshot_check()"}}
    SNAP --> ENC_READ["encoder_read()\nrestituisce 0 - nessun encoder"]
    ENC_READ --> ENC_ACT{enc != 0?}
    ENC_ACT -- "CW: positivo" --> UP["menu_move(-1)\nscorrimento verso l'alto"]
    ENC_ACT -- "CCW: negativo" --> DOWN["menu_move(+1)\nscorrimento verso il basso"]
    ENC_ACT -- "0" --> BTN_WAIT["button_wait_press(100 ms)\nrestituisce BTN_NONE"]
    UP --> BTN_WAIT
    DOWN --> BTN_WAIT
    BTN_WAIT --> DISPATCH1["dispatch_button(BTN_NONE)\noperazione nulla"]
    DISPATCH1 --> TOUCH_READ["touch_read() - GT911 attivo"]
    TOUCH_READ --> TOUCH_PRESS{"premuto E\nnon precedentemente\npremuto?"}
    TOUCH_PRESS -- Sì --> HIT["touch_hint_hit_test(x, y)"]
    HIT --> VBTN{vbtn != BTN_NONE?}
    VBTN -- Sì --> FEEDBACK["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short() - no-op\nvTaskDelay(80 ms)\ndraw_button_hints()"]
    FEEDBACK --> DISPATCH2["dispatch_button(vbtn)"]
    DISPATCH2 --> ACTION{pulsante}
    ACTION -- BTN_1 --> MU["menu_move(-1)"]
    ACTION -- BTN_2 --> MD["menu_move(+1)"]
    ACTION -- BTN_3 --> EXE["execute_selected_action()"]
    VBTN -- No --> LOOP
    TOUCH_PRESS -- No --> LOOP
    MU --> LOOP
    MD --> LOOP
    EXE --> LOOP
```

---

## Layout dello schermo

Il canvas logico è largo 480 px e alto 272 px (orientamento verticale nell'involucro). Tutte le costanti delle coordinate Y sono scalate ×0.85 rispetto alle schede di riferimento verticali larghe 320 px (ad es. `esp32_3248s035r`).

```
┌─────────────────────────────────────────────────────────────────────────┐  y=0
│  ╔═══════════════════════════════════════════════════════════════════╗   │
│  ║         Recovery v1.2.3              (title, cyan)               ║   │  y=13
│  ║  ───────────────────────────────────────────────────────────     ║   │  y=40
│  ║  Active: app0                        (yellow)                    ║   │  y=45
│  ║  SD: FW RES             (gray label / green FW / cyan RES)       ║   │  y=68
│  ║  ───────────────────────────────────────────────────────────     ║   │  y=88
│  ║                                                                  ║   │
│  ║  ██████████████████  Boot app0  (selected — blue highlight box)  ║   │  y=94
│  ║                       SD → app0                (green)           ║   │  y=128
│  ║                       SD → resources           (cyan)            ║   │  y=162
│  ║                                                                  ║   │
│  ║  ───────────────────────────────────────────────────────────     ║   │
│  ║       Power off to cancel   (or transient status message)        ║   │  STATUS_Y
│  ║  ───────────────────────────────────────────────────────────     ║   │
│  ║                                                                  ║   │
│  ║    ◎ Up         ◎ Down       ✓ OK                               ║   │  BTN_HINT_CY
│  ╚═══════════════════════════════════════════════════════════════════╝   │  y=271
└─────────────────────────────────────────────────────────────────────────┘
```

### Geometria della barra dei pulsanti virtuali

Tre aree touch circolari sono disegnate nella parte inferiore dello schermo. L'hit-testing suddivide lo schermo nei **punti intermedi tra i centri delle icone** anziché in terzi della larghezza dello schermo, perché su questo canvas largo le icone sono raggruppate attorno al centro dello schermo.

| Pulsante virtuale | Costante del centro X | Icona | Azione |
|---|---|---|---|
| BTN_1 (Up) | `SCREEN_WIDTH/2 − 100` | ↑ freccia | `menu_move(-1)` |
| BTN_2 (Down) | `SCREEN_WIDTH/2` | ↓ freccia | `menu_move(+1)` |
| BTN_3 (OK) | `SCREEN_WIDTH/2 + 100` | ✓ spunta | `execute_selected_action()` |

---

## Riferimento delle funzioni

### `app_main()`

Punto di ingresso dell'applicazione ESP-IDF. Orchistra l'intera sequenza di avvio ed esegue indefinitamente il ciclo principale di input. Non restituisce mai il controllo.

### `restore_otadata_from_backup()`

```c
static bool restore_otadata_from_backup(void);
```

Chiamata come prima operazione in `app_main()`, prima di qualsiasi inizializzazione hardware. Legge il valore magic di 4 byte in `OTADATA_BACKUP_OFFSET + BACKUP_MAGIC_OFFSET`. Se il magic corrisponde a `0xAA55AA55`:

1. Legge entrambe le voci OTA data di 32 byte dal settore di backup.
2. Cancella l'area OTA data attiva (due settori da 4 KB in `OTADATA_OFFSET`).
3. Riscrive eventuali voci non vuote.
4. Cancella il settore di backup, così il ripristino non si ripete al prossimo riavvio.

Restituisce `true` se è stato trovato un backup ed è stato applicato.

### `boot_partition(const char *label)`

Individua la partizione di applicazione indicata, chiama `esp_ota_set_boot_partition()` e chiama `esp_restart()`. Registra un errore e termina senza riavviare se la partizione non viene trovata o se la chiamata OTA fallisce.

### `probe_sd_files()`

Monta la scheda SD, cerca `esp3dfw.bin` e `ui_resources.bin`, poi la smonta. Imposta i flag a livello di modulo `sd_has_fw` e `sd_has_res` usati da `draw_sd_indicators()` per mostrare suggerimenti sul contenuto SD nell'intestazione del menu.

### `touch_hint_hit_test(int x, int y)`

Restituisce il `button_id_t` virtuale (`BTN_1` / `BTN_2` / `BTN_3` / `BTN_NONE`) corrispondente a una coordinata touch. Si attiva solo quando `y >= BTN_HINT_BASE_Y`. I confini delle colonne sono calcolati come punti medi tra `BTN_HINT_CX1`, `BTN_HINT_CX2`, `BTN_HINT_CX3`.

### `dispatch_button(button_id_t btn)`

Gestore unificato per tutte le sorgenti di input. Mappa `BTN_1` → `menu_move(-1)`, `BTN_2` → `menu_move(+1)`, `BTN_3` → `execute_selected_action()`. Ignora `BTN_NONE`.

### `execute_selected_action()`

Legge `menu_items[menu_selected].action` e chiama la funzione di azione appropriata (`action_boot_partition`, `action_sd_update` oppure `action_sd_update_res`).

---

## Azioni di aggiornamento dalla scheda SD

### `action_sd_update(const char *target_label)`

Trasferisce `esp3dfw.bin` dalla SD alla partizione di applicazione OTA indicata usando l'API OTA di ESP-IDF (`esp_ota_begin` / `esp_ota_write` / `esp_ota_end`). Legge e scrive in blocchi da 1 KB; chiama `draw_progress()` a ogni variazione di percentuale. In caso di successo:

- Imposta la partizione di avvio sulla destinazione aggiornata.
- Rinomina `esp3dfw.bin` → `esp3dfw.ok`.
- Riavvia dopo 2 secondi.

In caso di errore:
- Rinomina `esp3dfw.bin` → `esp3dfw.bad`.
- Torna al menu di ripristino dopo 3 secondi.
- Esegue di nuovo la ricerca dei file SD per aggiornare gli indicatori dell'intestazione.

### `action_sd_update_res()`

Trasferisce `ui_resources.bin` dalla SD direttamente alla partizione dati `ui_resources` usando `esp_partition_erase_range` + `esp_partition_write`. Legge e registra l'intestazione di build di 16 byte (`"ESP3"` + stringa di variante di 12 caratteri) per rilevare eventuali discrepanze di variante prima del flash. In caso di successo:

- Rinomina `ui_resources.bin` → `ui_resources.ok`.
- Riavvia dopo 2 secondi.

In caso di errore:
- Rinomina `ui_resources.bin` → `ui_resources.bad`.
- Torna al menu di ripristino.

---

## Convenzione di denominazione dei file SD

| Percorso | Scopo |
|---|---|
| `/sdcard/esp3dfw.bin` | Immagine principale del firmware da flashare |
| `/sdcard/esp3dfw.ok` | Rinominato da `.bin` dopo un flash riuscito |
| `/sdcard/esp3dfw.bad` | Rinominato da `.bin` dopo un flash non riuscito |
| `/sdcard/ui_resources.bin` | Immagine della partizione delle risorse dell'interfaccia |
| `/sdcard/ui_resources.ok` | Rinominato dopo un flash riuscito |
| `/sdcard/ui_resources.bad` | Rinominato dopo un flash non riuscito |
| `/sdcard/snap%03d.raw` | Snapshot di debug (se `ENABLE_SNAPSHOT` è definito) |

---

## Flash del firmware SD — Diagramma di sequenza

```mermaid
sequenceDiagram
    participant User as Utente (touch)
    participant MAIN as main.c
    participant GFX as gfx.c
    participant SD as sdcard.c
    participant OTA as esp_ota_ops

    User->>MAIN: Tocca OK (BTN_3) con "SD to app0" selezionato
    MAIN->>GFX: draw_flashing_screen()
    MAIN->>SD: sdcard_mount()
    SD-->>MAIN: ESP_OK
    MAIN->>SD: fopen("/sdcard/esp3dfw.bin", "rb")
    SD-->>MAIN: FILE*
    MAIN->>OTA: esp_ota_begin(app0_part, fw_size, &handle)
    OTA-->>MAIN: ESP_OK

    loop Ogni blocco da 1 KB
        MAIN->>SD: fread(buf, 1, 1024, file)
        MAIN->>OTA: esp_ota_write(handle, buf, read_len)
        MAIN->>GFX: draw_progress(percent)
    end

    MAIN->>OTA: esp_ota_end(handle)
    MAIN->>OTA: esp_ota_set_boot_partition(app0_part)
    MAIN->>GFX: draw_result(true, "Success! Rebooting...")
    MAIN->>SD: rinomina esp3dfw.bin in esp3dfw.ok
    MAIN->>SD: sdcard_unmount()
    MAIN->>MAIN: vTaskDelay(2000 ms) + esp_restart()
```

---

## Sottosistema Snapshot (facoltativo — `ENABLE_SNAPSHOT`)

Se compilato con `ENABLE_SNAPSHOT`, la pressione di GPIO0 (il pulsante BOOT sui moduli ESP32-S3) avvia una cattura a schermo intero sulla scheda SD.

```mermaid
flowchart LR
    GPIO0["Pulsante BOOT GPIO0\npremuto"] --> SC["snapshot_check()\ndebounce 50 ms"]
    SC --> SN["snap_find_next_number()\ntrova il successivo\nsnap###.raw libero su SD"]
    SN --> MT["sdcard_mount()"]
    MT --> BEG["gfx_snapshot_begin(path)\napre il file .raw\nscrive header: larghezza+altezza come u32 LE\npreriempie il frame di nero"]
    BEG --> RD["Ridisegno a schermo intero:\ndraw_menu() OPPURE\ndraw_flashing_screen() + draw_progress()"]
    RD --> SW["snap_write() chiamata da ogni primitiva gfx\ndurante il ridisegno - pixel\nscritti in .raw all'offset riga x colonna corretto"]
    SW --> END["gfx_snapshot_end()\nchiude il file, incrementa il contatore"]
    END --> WAIT["Attesa del rilascio di GPIO0\n+ debounce 50 ms"]
```

**Formato del file grezzo:** `[width: u32 LE][height: u32 LE][RGB565 pixels, row-major, native byte order]`

Converti i file `.raw` in PNG usando `boards/esp32s3_8048s070c/Factory/tools/raw2png/snap2png.py`.

Le variabili di stato `s_snap_in_flash` e `s_flash_last_percent` garantiscono che lo snapshot ridisegni la schermata corretta (flash del firmware in corso o menu inattivo) anche quando viene attivato a metà aggiornamento.

---

## Sistema di logging

### Macro `FACTORY_LOGD` (`factory_log.h`)

Un **gate di log in fase di compilazione** indipendente dal livello di log principale di `sdkconfig`:

```c
#if FACTORY_LOG_LEVEL          // Controlled by ENABLE_FACTORY_DEBUG_LOG in CMakeLists.txt
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`ESP_LOGW` e `ESP_LOGE` sono sempre attivi indipendentemente da `FACTORY_LOG_LEVEL`.

### `factory_log_silence_sd_stack()`

Chiamata come prima istruzione in `app_main()`. Sopprime a runtime i tag di log interni dettagliati di ESP-IDF SD/FATFS per impedire che le comunicazioni della pila SD oscurino la logica dell'app factory nelle build di debug:

```
sdmmc  vfs_fat_sdmmc  sdmmc_periph  sdmmc_req
sdmmc_common  fatfs  sdspi  sd_diskio
```

---

## Confronto con i moduli delle schede sorelle

Questo modulo è architettonicamente identico ai moduli main dell'app factory sulle schede sorelle. Differenze principali rispetto all'implementazione di riferimento:

| Funzionalità | pibot_pendant_v1_0 | esp32s3_8048s070c |
|---|---|---|
| Driver del display | ILI9341 (SPI) | EK9716 (parallelo RGB) |
| Controller touch | Resistivo / nessuno | GT911 capacitivo (I2C) |
| Pulsanti fisici | Sì (GPIO) | No — `GPIO_NUM_NC` |
| Encoder | Sì (PCNT) | No — `GPIO_NUM_NC` |
| Buzzer | Sì (GPIO) | No — `GPIO_NUM_NC` |
| Bootloader personalizzato | Sì (pressione prolungata del pulsante fisico) | No — solo trigger software |
| Barra di pulsanti virtuali | Sì (fallback touch) | Sì (input principale e unico) |
| Risoluzione logica dello schermo | 320 × 480 verticale | 480 × 272 verticale (ruotata) |
| Scala Y del layout | 1.0× (riferimento) | ~0.85× del riferimento |

Schede con un profilo simile (pannello RGB, solo touch, nessun hook del bootloader) includono `esp32s3_8048s043c`, `esp32s3_8048s050c` e `esp32s3_8048_touch_lcd_7`. I loro moduli main dell'app factory seguono lo stesso schema.

---

## Configurazione della build

### Flag di funzionalità (CMakeLists.txt)

| Flag | Effetto |
|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | Imposta `FACTORY_LOG_LEVEL=1`; abilita l'output `FACTORY_LOGD` |
| `ENABLE_SNAPSHOT` | Abilita la cattura dello snapshot da GPIO0; aggiunge chiamate `snapshot_check()` in tutto il ciclo principale e nelle azioni di flash |
| `ENABLE_CUSTOM_BOOT_LOADER` | **Non impostato** per questa scheda — l'ingresso in factory è solo tramite trigger software |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` | **Richiesto** nello sdkconfig di factory per consentire scritture dirette sulla flash nella regione pre-partizione usata dal ripristino del backup OTA |

### Costanti principali di compilazione (`main.c`)

| Costante | Valore | Descrizione |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Indirizzo flash dei dati OTA in uso |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 4 KB per settore |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Indirizzo del settore di backup scritto dal firmware principale |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Offset della magic word all'interno del settore di backup |
| `BACKUP_MAGIC` | `0xAA55AA55` | Sentinella che conferma l'esistenza di un backup valido |
| `MENU_START_Y` | `94` | Pixel Y della prima voce di menu |
| `MENU_ITEM_H` | `34` | Altezza di ogni voce di menu in pixel |
| `BTN_CIRCLE_R` | `30` | Raggio dei cerchi dei pulsanti virtuali |
| `BTN_HINT_CX1/2/3` | `SW/2−100`, `SW/2`, `SW/2+100` | Centri X dei tre pulsanti virtuali |

---

## Documentazione correlata

- [`esp32s3_8048s070c_factory_app_display`](esp32s3_8048s070c_factory_app_display.md) — livello di disegno GFX e writer del file snapshot (`gfx.c`)
- [`esp32s3_8048s070c_factory_app_input`](esp32s3_8048s070c_factory_app_input.md) — driver touch (GT911), pulsanti, encoder, buzzer
- [`esp32s3_8048s070c_factory_app_storage`](esp32s3_8048s070c_factory_app_storage.md) — mount/unmount FATFS SPI della scheda SD (`sdcard.c`)
- [`esp32s3_8048s070c_factory_app_tools`](esp32s3_8048s070c_factory_app_tools.md) — script di supporto per la flash e convertitore di snapshot
- [`esp32s3_8048s070c_bsp`](esp32s3_8048s070c_bsp.md) — Board Support Package (usato solo dal firmware principale, non da questa app factory)
- [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) — implementazione di riferimento (pulsanti fisici, display ILI9341 SPI)
- `docs/Factory/` — documentazione sul design dell'app factory e del bootloader
- `docs/architecture/display_drivers.md` — driver del pannello RGB EK9716, semantica di orientamento e rotazione
