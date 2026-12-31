---
title: "esp32s3_zx3d50ce02s_usrc_4832_factory_app_main"
---

# esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_main

Punto di ingresso e logica di orchestrazione dell'applicazione di ripristino di fabbrica per la scheda **ESP32S3-ZX3D50CE02S-USRC-4832** (480×320, ST7796 tramite Intel 8080). Questo modulo implementa il menu completo di ripristino: avvio dell'hardware, ripristino del backup OTA, menu navigato con il touch, flash del firmware da scheda SD, flash delle risorse dell'interfaccia e acquisizione facoltativa di uno screenshot dello schermo.

---

## Indice

1. [Ruolo e ambito del modulo](#1-ruolo-e-ambito-del-modulo)
2. [Contesto della scheda](#2-contesto-della-scheda)
3. [Panoramica dell'architettura](#3-panoramica-dellarchitettura)
4. [Scomposizione del modulo](#4-scomposizione-del-modulo)
5. [Sequenza di inizializzazione dell'hardware](#5-sequenza-di-inizializzazione-dellhardware)
6. [Meccanismo di ripristino del backup OTA](#6-meccanismo-di-ripristino-del-backup-ota)
7. [Sistema del menu](#7-sistema-di-menu)
8. [Operazioni di flash](#8-operazioni-di-flash)
9. [Layout del display](#9-layout-del-display)
10. [Sistema di pulsanti virtuali e touch](#10-sistema-di-pulsanti-virtuali-e-touch)
11. [Sistema degli screenshot](#11-sistema-di-snapshot)
12. [Sistema di logging](#12-sistema-di-logging)
13. [Costanti principali e configurazione](#13-costanti-e-configurazione-principali)
14. [Flusso dei dati](#14-flusso-dei-dati)
15. [Moduli correlati](#15-moduli-correlati)

---

## 1. Ruolo e ambito del modulo

Questo modulo è l'**orchestratore di primo livello** dell'applicazione di ripristino di fabbrica per la scheda ZX3D50CE02S-USRC-4832. Esegue dalla partizione OTA `factory` dell'ESP32-S3 e vi si accede esclusivamente tramite il comando software `[ESP444]FACTORY` emesso dal firmware principale della pulsantiera — **non** attraverso un pulsante fisico tenuto premuto all'avvio (la scheda non ha pulsanti fisici).

**Cosa gestisce questo modulo:**

| Responsabilità | Funzione |
|---|---|
| Punto di ingresso dell'applicazione | `app_main()` |
| Orchestrazione dell'inizializzazione hardware | Inizializzazione ordinata di display → retroilluminazione → gfx → pulsanti → encoder → touch → buzzer |
| Ripristino del backup OTA | `restore_otadata_from_backup()` |
| Rendering e navigazione del menu | `draw_menu()`, `menu_move()`, `menu_select()` |
| Cambio della partizione di avvio | `boot_partition()`, `action_boot_partition()` |
| Flash OTA del firmware da SD | `action_sd_update()` |
| Flash delle risorse dell'interfaccia da SD | `action_sd_update_res()` |
| Smistamento degli input (touch + fisici) | `dispatch_button()`, `touch_hint_hit_test()` |
| Rendering dell'avanzamento e del risultato | `draw_progress()`, `draw_result()` |
| Screenshot dello schermo (facoltativo) | `snapshot_take()`, `snapshot_check()` |

**Cosa questo modulo NON gestisce** (delegato ai moduli fratelli):

- Driver del display e primitive di disegno a livello di pixel → vedi [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_display.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)
- Driver di pulsanti, encoder, touch e buzzer → vedi [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_input.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md)
- Montaggio/smontaggio della scheda SD → vedi [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_storage.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md)
- Tooling per il flash e il deployment di fabbrica → vedi [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_tools.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools.md)

---

## 2. Contesto della scheda

| Proprietà | Valore |
|---|---|
| SoC | ESP32-S3 |
| ID scheda | ESP32S3-ZX3D50CE02S-USRC-4832 |
| Display | 480×320, controller ST7796 tramite bus parallelo Intel 8080 (I80) |
| Driver del display | `st7796_i80` (vedi [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_display.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)) |
| Controller touch | Capacitivo (condivide il GPIO di RESET con il display) |
| Pulsanti fisici | **Nessuno** — tutti `GPIO_NUM_NC` |
| Encoder fisico | **Nessuno** — `GPIO_NUM_NC` |
| Buzzer | **Nessuno** — `GPIO_NUM_NC` |
| Espansore IO | **Nessuno** (a differenza di esp32s3\_hmi43v3 che usa il TCA9554) |
| Retroilluminazione | GPIO semplice attivo ad alto (`TFT_LED`) |
| Bootloader personalizzato | **Nessuno** — non esiste alcun meccanismo di attivazione fisico |
| Percorso di accesso alla modalità di fabbrica | Solo software: comando `[ESP444]FACTORY` del firmware principale |

L'assenza di input fisici è la principale differenza progettuale rispetto a schede come `pibot_pendant_v1_0` o `esp32s3_hmi43v3`. Tutta l'interazione con l'utente avviene tramite i **suggerimenti dei pulsanti virtuali** disegnati in fondo al touchscreen.

---

## 3. Panoramica dell'architettura

```mermaid
graph TB
    subgraph "Firmware principale (app pulsantiera)"
        ESP444["[ESP444]comando FACTORY"]
    end

    subgraph "Partizione Factory Recovery"
        AppMain["app_main()\nmain.c"]
    end

    subgraph "Avvio hardware"
        DisplayInit["st7796_i80_init()\n(riavvia anche il touch)"]
        BacklightGPIO["gpio_config / gpio_set_level\n(TFT_LED, attivo-alto)"]
        GFXInit["gfx_init()"]
        InputInit["buttons_init() / encoder_init()\ntouch_init() / buzzer_init()"]
    end

    subgraph "Logica di recovery (main.c)"
        OtaRestore["restore_otadata_from_backup()"]
        MenuBuild["Costruzione menu_items[]"]
        ProbeSD["probe_sd_files()"]
        DrawMenu["draw_menu()"]
        MainLoop["Ciclo eventi principale"]
    end

    subgraph "Sorgenti di input utente"
        TouchInput["touch_read()"]
        ButtonInput["button_wait_press()"]
        EncoderInput["encoder_read()"]
    end

    subgraph "Azioni"
        BootAction["action_boot_partition()\nboot_partition()"]
        FWFlash["action_sd_update()\nFlash API OTA"]
        ResFlash["action_sd_update_res()\nScrittura diretta della partizione"]
    end

    subgraph "Moduli correlati"
        DisplayMod["factory_app_display\ngfx + st7796_i80"]
        InputMod["factory_app_input\npulsanti/encoder/touch/buzzer"]
        StorageMod["factory_app_storage\nsdcard_mount/unmount"]
    end

    ESP444 -->|"Imposta la partizione di boot su factory\nbackup di otadata"| AppMain
    AppMain --> DisplayInit
    DisplayInit --> BacklightGPIO
    BacklightGPIO --> GFXInit
    GFXInit --> InputInit
    InputInit --> OtaRestore
    OtaRestore --> MenuBuild
    MenuBuild --> ProbeSD
    ProbeSD --> DrawMenu
    DrawMenu --> MainLoop

    MainLoop --> TouchInput
    MainLoop --> ButtonInput
    MainLoop --> EncoderInput

    TouchInput -->|"touch_hint_hit_test()"| MainLoop
    ButtonInput --> MainLoop
    EncoderInput --> MainLoop

    MainLoop -->|"dispatch_button()"| BootAction
    MainLoop -->|"dispatch_button()"| FWFlash
    MainLoop -->|"dispatch_button()"| ResFlash

    AppMain -.->|"Chiamate gfx_*()"| DisplayMod
    AppMain -.->|"buttons_*, touch_*, encoder_*"| InputMod
    AppMain -.->|"sdcard_mount/unmount"| StorageMod
```

---

## 4. Scomposizione del modulo

Il modulo `esp32s3_zx3d50ce02s_usrc_4832_factory_app_main` è composto esattamente da due file sorgente:

```mermaid
graph LR
    subgraph "esp32s3_zx3d50ce02s_usrc_4832_factory_app_main"
        MainC["main.c\nTutta la logica di recupero\nDisegno UI, OTA, flash SD"]
        FactoryLog["factory_log.h\nLogging di debug condizionale\nSilenzamento dello stack SD"]
    end

    MainC -->|"#include"| FactoryLog
```

### `main.c` — Gruppi funzionali

```mermaid
graph TB
    subgraph "Gruppi funzionali di main.c"
        G1["Backup/ripristino OTA\nrestore_otadata_from_backup()"]
        G2["Funzioni di supporto per le partizioni\nboot_partition()\nget_active_ota_label()"]
        G3["Rilevamento SD\nprobe_sd_files()"]
        G4["Sistema di menu\nmenu_item_t, menu_move()\nmenu_select(), draw_menu_item()"]
        G5["Disegno dell'interfaccia\ndraw_header(), draw_menu()\ndraw_footer_zone(), draw_progress()\ndraw_flashing_screen(), draw_result()\ndraw_sd_indicators()"]
        G6["Icone dei suggerimenti dei pulsanti\ndraw_circle(), draw_up_arrow()\ndraw_down_arrow(), draw_check_mark()\ndraw_button_hint_at(), draw_button_hints()\ndraw_button_hint_pressed()"]
        G7["Navigazione touch\ntouch_hint_hit_test()"]
        G8["Azioni\naction_boot_partition()\naction_sd_update()\naction_sd_update_res()"]
        G9["Smistamento input\ndispatch_button()\nexecute_selected_action()"]
        G10["Snapshot (facoltativo)\nsnap_find_next_number()\nsnapshot_take()\nsnapshot_check()"]
        G11["Punto di ingresso\napp_main()"]
        G12["Status Bar\nshow_status(), clear_status()"]
    end
```

### `factory_log.h` — Gate dei log in fase di compilazione

| Simbolo | Comportamento |
|---|---|
| `FACTORY_LOGD(tag, fmt, ...)` | Si espande in `ESP_LOGI` se `FACTORY_LOG_LEVEL != 0`, altrimenti in `do {} while (0)` |
| `FACTORY_LOG_LEVEL` | Impostato da `ENABLE_FACTORY_DEBUG_LOG` in `Factory/CMakeLists.txt`; predefinito `0` (silenzioso) |
| `factory_log_silence_sd_stack()` | Chiama `esp_log_level_set()` su 8 tag dei driver SD/FAT per sopprimere la verbosità in fase di esecuzione |

`ESP_LOGW` e `ESP_LOGE` restano sempre attivi indipendentemente da `FACTORY_LOG_LEVEL`.

---

## 5. Sequenza di inizializzazione dell'hardware

L'ordine di inizializzazione in `app_main()` è **strettamente vincolato** dalle linee hardware condivise:

```mermaid
sequenceDiagram
    participant App as app_main()
    participant Display as st7796_i80_init()
    participant BL as GPIO retroilluminazione
    participant GFX as gfx_init()
    participant Btn as buttons_init()
    participant Enc as encoder_init()
    participant Touch as touch_init()
    participant Buzz as buzzer_init()

    App->>Display: st7796_i80_init()
    Note over Display,Touch: CRITICO: il GPIO RESET del display è<br/>condiviso fisicamente con il RESET del controller touch.<br/>st7796_i80_init() emette l'impulso di reset del pannello<br/>che porta anche il touch fuori dal reset.
    Display-->>App: ESP_OK o abort()

    App->>BL: gpio_config(TFT_LED, OUTPUT)
    App->>BL: gpio_set_level(TFT_LED, 1)
    Note over BL: Attivo alto, nessun espansore IO,<br/>nessun PWM su questa scheda

    App->>GFX: gfx_init()
    Note over GFX: Impostazione del frame buffer e del font

    App->>Btn: buttons_init()
    Note over Btn: Nessuna operazione - BUTTON_n_PIN tutti NC

    App->>Enc: encoder_init()
    Note over Enc: Nessuna operazione - ENCODER_n_PIN tutti NC

    App->>Touch: touch_init()
    Note over Touch: Deve essere eseguito DOPO st7796_i80_init().<br/>rst_pin in touch.c è NC.

    App->>Buzz: buzzer_init()
    Note over Buzz: Nessuna operazione - BUZZER_PIN è NC
```

> **Vincolo critico:** su questa scheda `touch_init()` deve sempre essere chiamato dopo `st7796_i80_init()`. Il display e il controller touch condividono lo stesso GPIO `TFT_RST_PIN`. Se `touch_init()` provasse a commutare il reset in modo indipendente prima dell'inizializzazione del display, potrebbe corrompere lo stato del pannello. Diversamente dalle schede con espansore IO (ad es. `esp32s3_hmi43v3` con TCA9554), in cui le linee possono essere controllate in modo indipendente.

---

## 6. Meccanismo di ripristino del backup OTA

### Scopo

Il firmware principale della pulsantiera scrive un backup dei metadati OTA dell'ESP32 (partizione `otadata`) in un settore flash riservato **prima** di cambiare la partizione di boot a `factory`. In questo modo si garantisce che, se il dispositivo si spegne durante il recupero, un avvio successivo punti comunque alla partizione del firmware principale corretta (`app0`) invece di tornare ciclicamente a factory all'infinito.

### Layout della memoria flash

```
Flash address space
┌────────────────────┬──────────┐
│ 0x0000  Bootloader │          │
├────────────────────┤          │
│ 0x8000  ... (gap)  │          │
├────────────────────┤          │
│ 0xB000  BACKUP     │ ← OTADATA_BACKUP_OFFSET (4 KB sector)
│         sector     │   Written by main firmware (esp444.cpp)
│  +0x00  entry1[32] │   Magic at +0x40 = 0xAA55AA55
│  +0x20  entry2[32] │
│  +0x40  MAGIC[4]   │
├────────────────────┤          │
│ 0xC000  Partition  │          │
│         table      │          │
├────────────────────┤          │
│ 0xD000  NVS part.  │          │
├────────────────────┤          │
│ 0x10000 otadata    │ ← OTADATA_OFFSET (2×4 KB)
│  entry1[32]        │   Restored to here from backup
│  entry2[32]        │
├────────────────────┤          │
│ ...     app0       │          │
│ ...     app1       │          │
│ ...     factory    │ ← We are here
│ ...     ui_res     │          │
└────────────────────┘
```

### Flusso di ripristino

```mermaid
flowchart TD
    Start["restore_otadata_from_backup()"]
    ReadMagic["esp_flash_read(NULL, &magic,\nOTADATA_BACKUP_OFFSET + 0x40, 4)"]
    CheckMagic{magic == 0xAA55AA55?}
    LogNoBackup["FACTORY_LOGD: Nessun backup trovato\nreturn false"]
    ReadEntries["Leggere entry1[32] e entry2[32]\nda OTADATA_BACKUP_OFFSET"]
    CheckEmpty{Entrambe le voci\nsono tutte a 0xFF?}
    LogEmpty["ESP_LOGW: backup vuoto\ngoto clear_backup"]
    EraseOtadata["esp_flash_erase_region(NULL,\n0x10000, 0x1000)\nesp_flash_erase_region(NULL,\n0x11000, 0x1000)"]
    WriteEntry1{entry1 non è vuota?}
    WriteE1["esp_flash_write(NULL, entry1, 0x10000, 32)"]
    WriteEntry2{entry2 non è vuota?}
    WriteE2["esp_flash_write(NULL, entry2, 0x11000, 32)"]
    ClearBackup["esp_flash_erase_region(NULL,\n0xB000, 0x1000)\n(impedisce un nuovo ripristino al prossimo avvio)"]
    ReturnTrue["return true"]

    Start --> ReadMagic
    ReadMagic --> CheckMagic
    CheckMagic -->|No| LogNoBackup
    CheckMagic -->|Sì| ReadEntries
    ReadEntries --> CheckEmpty
    CheckEmpty -->|Sì| LogEmpty
    LogEmpty --> ClearBackup
    CheckEmpty -->|No| EraseOtadata
    EraseOtadata --> WriteEntry1
    WriteEntry1 -->|Sì| WriteE1
    WriteE1 --> WriteEntry2
    WriteEntry1 -->|No| WriteEntry2
    WriteEntry2 -->|Sì| WriteE2
    WriteE2 --> ClearBackup
    WriteEntry2 -->|No| ClearBackup
    ClearBackup --> ReturnTrue
```

### Vincoli importanti

| Vincolo | Dettaglio |
|---|---|
| Allineamento di `OTADATA_BACKUP_OFFSET` | Deve essere allineato a 4 KB |
| Intervallo di `OTADATA_BACKUP_OFFSET` | Dopo la fine del bootloader, prima della tabella delle partizioni a `0xC000` |
| Nessuna sovrapposizione di partizioni | La prima partizione (NVS) inizia a `0xD000` |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` | Richiesto nello `sdkconfig` di factory: gli indirizzi sotto la prima partizione vengono scritti direttamente. L'app di factory è uno strumento di recupero privilegiato; questo è intenzionale. |
| Deve corrispondere al firmware principale | I valori di `OTADATA_BACKUP_OFFSET` e `BACKUP_MAGIC` **devono essere identici** sia in `main.c` sia in `esp444.cpp` del firmware principale. |

---

## 7. Sistema di menu

### Voci del menu

Le voci del menu vengono costruite dinamicamente all'avvio in base alle partizioni rilevate e alla struct statica `menu_item_t`:

```c
typedef struct {
    const char *label;      // Display label
    menu_action_t action;   // Action enum
    uint16_t color;         // Text color when not selected
} menu_item_t;
```

| Condizione | Elementi aggiunti |
|---|---|
| Sempre | `"Boot app0"` (MENU_ACTION_BOOT_APP0) |
| `has_app1 == true` | `"Boot app1"` (MENU_ACTION_BOOT_APP1) |
| Sempre | `"SD -> app0"` (MENU_ACTION_SD_UPDATE_APP0) |
| `has_app1 == true` | `"SD -> app1"` (MENU_ACTION_SD_UPDATE_APP1) |
| Sempre | `"SD -> resources"` (MENU_ACTION_SD_UPDATE_RES) |

`has_app1` viene rilevato con `esp_partition_find_first(APP, ANY, "app1")` all'avvio. In questa variante di scheda, solo `app0` è presente per impostazione predefinita.

### Stato del menu

```
Static state:
  menu_items[]      — array of up to MENU_MAX_ITEMS (8) items
  menu_count        — actual item count (3 without app1, 5 with app1)
  menu_selected     — index of currently highlighted item
  last_status_msg   — footer status text (or "" for default message)
  last_status_color — footer text color
  sd_has_fw         — true if /sdcard/esp3dfw.bin exists
  sd_has_res        — true if /sdcard/ui_resources.bin exists
  has_app1          — true if app1 partition found
```

### Logica di navigazione

```mermaid
flowchart LR
    subgraph "Navigazione (menu_move)"
        MoveUp["menu_move(-1)\ndirection = -1"]
        MoveDown["menu_move(+1)\ndirection = +1"]
        CalcTarget["target = selected + direction"]
        WrapTop{target < 0?}
        WrapBot{target >= count?}
        SetBottom["target = count - 1"]
        SetTop["target = 0"]
        MenuSelect["menu_select(target)"]
    end

    MoveUp --> CalcTarget
    MoveDown --> CalcTarget
    CalcTarget --> WrapTop
    WrapTop -->|Sì| SetBottom
    WrapTop -->|No| WrapBot
    WrapBot -->|Sì| SetTop
    WrapBot -->|No| MenuSelect
    SetBottom --> MenuSelect
    SetTop --> MenuSelect
```

`menu_select()` chiama inoltre `clear_status()` se è visualizzato un messaggio di stato, quindi ridisegna solo i due elementi del menu interessati (selezione precedente e nuova) invece dell'intero schermo.

---

## 8. Operazioni di flash

### 8.1 Flash del firmware (`action_sd_update`)

Esegue il flash di `esp3dfw.bin` dalla scheda SD a una partizione OTA di destinazione utilizzando l'API OTA di ESP-IDF.

```mermaid
sequenceDiagram
    participant Main as action_sd_update()
    participant Part as esp_partition_find_first()
    participant SD as sdcard_mount()
    participant File as fopen(FW_FILENAME)
    participant OTA as esp_ota_begin/write/end
    participant Display as draw_flashing_screen() + draw_progress()

    Main->>Part: Individua la partizione di destinazione tramite etichetta
    Part-->>Main: update_part o NULL → show_status errore

    Main->>SD: sdcard_mount()
    SD-->>Main: ESP_OK o → show_status errore

    Main->>File: fopen("/sdcard/esp3dfw.bin", "rb")
    File-->>Main: fw_file o NULL → show_status errore

    Main->>Main: Valida fw_size (>0, ≤ dimensione della partizione)

    Main->>Display: draw_flashing_screen()

    Main->>OTA: esp_ota_begin(update_part, fw_size, &handle)

    loop Blocchi da 1 KB finché fw_size non è scritto
        Main->>File: fread(buf, 1, 1024, fw_file)
        File-->>Main: read_len byte
        Main->>OTA: esp_ota_write(handle, buf, read_len)
        Main->>Display: draw_progress(percent) a ogni variazione
    end

    Main->>OTA: esp_ota_end(handle)
    Main->>OTA: esp_ota_set_boot_partition(update_part)
    Main->>Main: rinomina esp3dfw.bin → esp3dfw.ok (o .bad)
    Main->>SD: sdcard_unmount()
    Main->>Main: draw_result(ok, ...) poi esp_restart() o draw_menu()
```

**Gestione degli errori:** se un passaggio non riesce, viene chiamata `esp_ota_abort()`, il file viene rinominato in `.bad` e il menu di recupero viene ridisegnato. La dimensione dell'heap viene registrata prima e dopo il mount della SD per facilitare la diagnosi di errori di allocazione nelle build con risorse limitate.

### 8.2 Flash delle risorse (`action_sd_update_res`)

Flascha `ui_resources.bin` dalla scheda SD alla partizione `ui_resources` usando la scrittura diretta della partizione (non l'API OTA, poiché si tratta di una partizione di dati).

```mermaid
sequenceDiagram
    participant Main as action_sd_update_res()
    participant Part as esp_partition_find_first(DATA, ANY, "ui_resources")
    participant SD as sdcard_mount()
    participant File as fopen(RES_FILENAME)
    participant Flash as esp_partition_erase_range + write
    participant Display as draw_flashing_screen() + draw_progress()

    Main->>Part: Trovare la partizione dati "ui_resources"
    Main->>SD: sdcard_mount()
    Main->>File: fopen("/sdcard/ui_resources.bin", "rb")

    Note over File: Legge i primi 16 byte per controllare l'intestazione della build:<br/>magic 'ESP3' + stringa di variante di 12 caratteri.<br/>Registra la variante per il rilevamento delle discrepanze.

    Main->>Main: Validare res_size (>0, ≤ dimensioni della partizione)
    Main->>Display: draw_flashing_screen()
    Main->>Flash: esp_partition_erase_range(res_part, 0, res_part->size)

    loop Blocchi da 1 KB finché res_size non è scritto
        Main->>File: fread(buf, 1, 1024, res_file)
        Main->>Flash: esp_partition_write(res_part, offset, buf, read_len)
        Main->>Display: draw_progress(percent) a ogni modifica
    end

    Main->>Main: Rinomina ui_resources.bin → .ok o .bad
    Main->>SD: sdcard_unmount()
    Main->>Main: esp_restart() in caso di successo, oppure draw_menu() in caso di errore
```

**Controllo dell'intestazione della build:** i primi 16 byte di `ui_resources.bin` contengono `"ESP3"` + una stringa di variante di 12 caratteri (generata da `generate_resources.py`). Questo viene registrato per il rilevamento anticipato di discrepanze tra scheda e trasporto — il flash non viene bloccato da una discrepanza, viene solo registrato un avviso.

### Convenzione di denominazione dei file

| Fase | Nome file del firmware | Nome file delle risorse |
|---|---|---|
| Prima del flash | `esp3dfw.bin` | `ui_resources.bin` |
| Dopo il successo | `esp3dfw.ok` | `ui_resources.ok` |
| Dopo il fallimento | `esp3dfw.bad` | `ui_resources.bad` |

Questo impedisce di riflashare un binario difettoso nelle esecuzioni successive se la rinomina riesce prima del riavvio.

---

## 9. Layout del display

L'interfaccia di recupero usa **font8×16** (non font12×24) perché il canvas da 480 px è più stretto rispetto alle schede che usano il font più largo (ad es. `esp32s3_hmi43v3` a 800 px). L'altezza di 320 px offre più spazio verticale rispetto ad alcune altre schede (ad es. `esp32s3_4827s043c` a 272 px), lasciando un margine extra con le stesse costanti di layout.

```
┌──────────────────────────────────────────────────┐ y=0
│          Recovery v1.x.x   (COLOR_CYAN)          │ y=13
│──────────────────────────────────────── y=40 ────│
│        Active: app0 (default)  (YELLOW)           │ y=45
│ SD:  FW  RES  (right-aligned, GREEN/CYAN)         │ y=68
│──────────────────────────────────────── y=88 ────│
│ ┌────────────────────────────────────┐            │ y=94  MENU_START_Y
│ │  Boot app0   ← highlight box      │ item 0     │       MENU_ITEM_H=34
│ └────────────────────────────────────┘            │
│   Boot app1                                       │ item 1
│   SD -> app0                                      │ item 2
│   SD -> app1                                      │ item 3
│   SD -> resources                                 │ item 4
│                                                   │
│─────────────────────────────── STATUS_Y-7 ───────│
│    Power off to cancel  (or status message)       │ STATUS_Y
│─────────────────────────────── BTN_HINT_BASE_Y ──│
│     ↑              ↓              ✓               │ BTN_HINT_CY
│  (BTN_1/blue)  (BTN_2/blue)  (BTN_3/green)       │
└──────────────────────────────────────────────────┘ y=319
 x=0                                            x=479
```

### Costanti di layout

| Costante | Valore | Descrizione |
|---|---|---|
| `MENU_START_Y` | 94 | Y del primo elemento del menu |
| `MENU_ITEM_H` | 34 | Altezza per elemento del menu (incluso lo spazio) |
| `MENU_PAD_X` | 20 | Padding sinistro/destro per gli elementi del menu |
| `FONT_WIDTH` | 8 | Larghezza in pixel di un carattere |
| `FONT_HEIGHT` | 16 | Altezza in pixel di un carattere |
| `BTN_CIRCLE_R` | 22 | Raggio dei cerchi dei pulsanti virtuali |
| `BTN_HINT_H` | 53 | Altezza totale della barra dei suggerimenti dei pulsanti (2×22+9) |
| `STATUS_Y` | `SCREEN_HEIGHT - 28 - BTN_HINT_H` | Y della riga di stato/piè di pagina |
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - BTN_HINT_H` | Y del separatore superiore della barra dei suggerimenti |
| `BTN_HINT_CY` | `BTN_HINT_BASE_Y + 5 + BTN_CIRCLE_R` | Y del centro di tutti i cerchi dei suggerimenti |
| `BTN_HINT_CX1` | `SCREEN_WIDTH/2 - 100` = 140 | X del centro: pulsante su |
| `BTN_HINT_CX2` | `SCREEN_WIDTH/2` = 240 | X del centro: pulsante giù |
| `BTN_HINT_CX3` | `SCREEN_WIDTH/2 + 100` = 340 | X del centro: pulsante OK |

### Palette di colori

| Costante | Valori RGB | Utilizzo |
|---|---|---|
| `MENU_HIGHLIGHT` | `GFX_RGB565(0,80,160)` | Riempimento del riquadro di selezione |
| `MENU_HIGHLIGHT_TXT` | `GFX_RGB565(80,160,255)` | Testo dell'elemento selezionato |
| `BTN_NAV_COLOR` | `GFX_RGB565(100,160,255)` | Icone dei pulsanti su/giù |
| `BTN_OK_COLOR` | `GFX_RGB565(100,220,100)` | Icona del pulsante OK/selezione |
| `BTN_PRESSED_COLOR` | `GFX_RGB565(180,80,220)` | Flash di feedback alla pressione touch |

---

## 10. Sistema di pulsanti virtuali e touch

Poiché la scheda non ha pulsanti fisici, il solo ingresso reale è il touchscreen capacitivo. L'app di recupero disegna tre **suggerimenti di pulsanti virtuali** in fondo allo schermo e mappa le coordinate touch su di essi.

### Mappatura dei pulsanti virtuali

| Pulsante virtuale | Icona | Azione | X del centro del cerchio |
|---|---|---|---|
| `BTN_1` | ↑ Freccia verso l'alto | `menu_move(-1)` | 140 (`SCREEN_WIDTH/2 - 100`) |
| `BTN_2` | ↓ Freccia verso il basso | `menu_move(+1)` | 240 (`SCREEN_WIDTH/2`) |
| `BTN_3` | ✓ Spunta | `execute_selected_action()` | 340 (`SCREEN_WIDTH/2 + 100`) |

### Test di intersezione touch

Il test di intersezione usa i **punti medi delle colonne tra i centri dei pulsanti**, non i terzi dello schermo, perché le icone sono raggruppate attorno al centro dello schermo. Usare i terzi dello schermo assegnerebbe BTN_1 e BTN_3 alle colonne sbagliate.

```mermaid
flowchart TD
    Touch["touch_hint_hit_test(x, y)"]
    CheckY{y < BTN_HINT_BASE_Y?}
    ReturnNone["return BTN_NONE"]
    Boundary12["boundary_1_2 = (CX1 + CX2) / 2\n= (140 + 240) / 2 = 190"]
    Boundary23["boundary_2_3 = (CX2 + CX3) / 2\n= (240 + 340) / 2 = 290"]
    CheckX1{x < 190?}
    CheckX2{x < 290?}
    RetBtn1["return BTN_1 (su)"]
    RetBtn2["return BTN_2 (giù)"]
    RetBtn3["return BTN_3 (OK)"]

    Touch --> CheckY
    CheckY -->|Sì| ReturnNone
    CheckY -->|No| Boundary12
    Boundary12 --> Boundary23
    Boundary23 --> CheckX1
    CheckX1 -->|Sì| RetBtn1
    CheckX1 -->|No| CheckX2
    CheckX2 -->|Sì| RetBtn2
    CheckX2 -->|No| RetBtn3
```

### Elaborazione degli eventi touch (main loop)

```mermaid
flowchart TD
    ReadTouch["touch = touch_read()"]
    WasPressed{touch.pressed &&\n!touch_was_pressed?}
    HitTest["vbtn = touch_hint_hit_test(touch.x, touch.y)"]
    ValidBtn{vbtn != BTN_NONE?}
    PressFeedback["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short()\nvTaskDelay(80ms)"]
    RedrawHints["draw_button_hints()"]
    Dispatch["dispatch_button(vbtn)"]
    UpdateState["touch_was_pressed = touch.pressed"]

    ReadTouch --> WasPressed
    WasPressed -->|Sì| HitTest
    WasPressed -->|No| UpdateState
    HitTest --> ValidBtn
    ValidBtn -->|Sì| PressFeedback
    ValidBtn -->|No| UpdateState
    PressFeedback --> RedrawHints
    RedrawHints --> Dispatch
    Dispatch --> UpdateState
```

Il rilevamento del fronte (`touch_was_pressed`) (`pressed && !was_pressed`) impedisce attivazioni ripetute dovute a un dito tenuto premuto. Il flash viola (`BTN_PRESSED_COLOR`) e il ritardo di 80 ms forniscono un feedback visivo equivalente a quello tattile prima che l'azione venga eseguita.

### Primitive di disegno delle icone

Tutte le primitive delle icone sono costruite solo con span `gfx_hline()` (non è richiesto il supporto per linee diagonali):

| Funzione | Icona | Geometria |
|---|---|---|
| `draw_circle(cx,cy,r,color)` | Contorno del cerchio | Algoritmo del punto medio, simmetria a 8 vie |
| `draw_up_arrow(cx,cy,color)` | ↑ Freccia | Testa di 7 righe + fusto di 10 righe; rientra in r=22 |
| `draw_down_arrow(cx,cy,color)` | ↓ Freccia | Fusto di 10 righe + testa di 7 righe; rientra in r=22 |
| `draw_check_mark(cx,cy,color)` | ✓ Spunta | Spessore 4 px, due bracci con riga di giunzione |

Ogni cerchio del pulsante viene disegnato due volte (raggi `r` e `r-1`) per ottenere un contorno più marcato senza riempimento.

---

## 11. Sistema di snapshot

Il sistema di snapshot è **compilato condizionalmente** tramite `#ifdef ENABLE_SNAPSHOT`. Quando è abilitato, premendo GPIO0 (il pulsante BOOT dell'ESP32-S3 sul footprint del devkit) si acquisisce lo stato attuale dello schermo in un file `.raw` sulla scheda SD. Si tratta principalmente di un ausilio per lo sviluppo e la documentazione.

```mermaid
flowchart TD
    Check["snapshot_check()\nchiamata a ogni iterazione del loop principale\ne nelle fasi chiave del flash"]
    GPIO0{"gpio_get_level(GPIO_NUM_0) == 0?"}
    Debounce["vTaskDelay(50ms)"]
    Recheck{Ancora premuto?}
    Take["snapshot_take()"]
    WaitRelease["In attesa del rilascio di GPIO0\n+ debounce di 50ms"]
    Return["return (nessuno snapshot)"]

    Check --> GPIO0
    GPIO0 -->|No| Return
    GPIO0 -->|Sì| Debounce
    Debounce --> Recheck
    Recheck -->|No| Return
    Recheck -->|Sì| Take
    Take --> WaitRelease
    WaitRelease --> Return
```

### Sequenza di cattura dello snapshot

```mermaid
sequenceDiagram
    participant Snap as snapshot_take()
    participant SD as sdcard_mount()
    participant GFX as gfx_snapshot_begin/end()
    participant Draw as Ridisegno completo dello schermo

    Snap->>SD: sdcard_mount()
    Snap->>Snap: snap_find_next_number() alla prima chiamata\n(cerca in /sdcard/snap000.raw .. snap999.raw)
    Snap->>GFX: gfx_snapshot_begin("/sdcard/snap###.raw")
    Note over GFX: Tutte le chiamate gfx_* successive<br/>scrivono i pixel sia sul display sia nel file
    Snap->>Draw: draw_menu() - oppure - draw_flashing_screen() + draw_progress()
    Snap->>GFX: gfx_snapshot_end()
    Snap->>Snap: s_snapshot_count++
```

### Variabili di stato dello snapshot

| Variabile | Scopo |
|---|---|
| `s_snap_in_flash` | `true` durante il flash OTA/delle risorse; lo snapshot ridisegna la schermata di avanzamento del flash invece del menu |
| `s_flash_last_percent` | Percentuale di avanzamento dell'ultimo aggiornamento; passata a `draw_progress()` quando si ridisegna durante uno snapshot di flash |
| `s_snapshot_count` | Incrementata in modo monotono dopo ogni cattura; inizializzata al primo snapshot scansionando i file esistenti |

`snapshot_check()` viene chiamata anche in questi punti strategici del flash: dopo `draw_flashing_screen()`, a ogni aggiornamento della percentuale di avanzamento e dopo `draw_result()`.

---

## 12. Sistema di logging

### Progettazione di `factory_log.h`

```mermaid
graph LR
    ENABLE_FLAG["ENABLE_FACTORY_DEBUG_LOG\n(opzione Factory/CMakeLists.txt)"]
    LOG_LEVEL["FACTORY_LOG_LEVEL\n(definizione di compilazione:\n0=silenzioso, 1=attivo)"]
    LOGD_MACRO["FACTORY_LOGD(tag, fmt, ...)\n→ ESP_LOGI se livello≠0\n→ do {} while(0) se livello=0"]
    SILENCE_FN["factory_log_silence_sd_stack()\n→ esp_log_level_set() × 8 tag\n→ ESP_LOG_NONE in fase di esecuzione"]

    ENABLE_FLAG -->|ON → =1| LOG_LEVEL
    ENABLE_FLAG -->|OFF → =0| LOG_LEVEL
    LOG_LEVEL --> LOGD_MACRO
```

### Tag dello stack SD silenziati a runtime

`factory_log_silence_sd_stack()` (prima chiamata in `app_main`) imposta questi tag su `ESP_LOG_NONE`:

```
"sdmmc"         "vfs_fat_sdmmc"   "sdmmc_periph"   "sdmmc_req"
"sdmmc_common"  "fatfs"           "sdspi"          "sd_diskio"
```

Questi vengono silenziati perché:
- **Build di produzione (livello 0):** `sdkconfig.prod_log` li sopprime già, ma il silenziamento a runtime garantisce la correttezza se la baseline di sdkconfig venisse modificata.
- **Build di debug (livello 1):** il limite di `sdkconfig` viene portato a `INFO` per tutto, il che rende lo stack SD verboso e oscura la logica della stessa app factory.

I log di avvio interni di ESP-IDF emessi prima di `app_main()` sono gestiti separatamente tramite `sdkconfig.prod_log`, non da questo meccanismo a runtime.

---

## 13. Costanti e configurazione principali

### Costanti del layout della flash

| Costante | Valore | Note |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Indirizzo otadata standard di ESP32-S3 |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 4 KB |
| `OTADATA_ENTRY_SIZE` | `32` | Byte per voce OTA |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | **Deve corrispondere a `esp444.cpp` nel firmware principale** |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Offset in byte all'interno del settore di backup per la parola magica |
| `BACKUP_MAGIC` | `0xAA55AA55` | Sentinella; **deve corrispondere al firmware principale** |

### Percorsi dei file SD

| Costante | Percorso | Descrizione |
|---|---|---|
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | Binario del firmware principale |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` | Destinazione della rinomina in caso di successo |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` | Destinazione della rinomina in caso di errore |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | Binario delle risorse dell'interfaccia |
| `RES_OK_FILENAME` | `/sdcard/ui_resources.ok` | Destinazione della rinomina in caso di successo |
| `RES_BAD_FILENAME` | `/sdcard/ui_resources.bad` | Destinazione della rinomina in caso di errore |

### Buffer della flash

```c
uint8_t buf[1024];   // 1 KB static read buffer — shared by both flash operations
```

Un buffer statico di 1 KB evita la frammentazione dell'heap durante il recupero. Sia `action_sd_update()` sia `action_sd_update_res()` riutilizzano questo schema con dichiarazioni locali separate.

### Limiti del menu

| Costante | Valore | Descrizione |
|---|---|---|
| `MENU_MAX_ITEMS` | 8 | Numero massimo totale di voci del menu (dimensione dell'array) |
| Conteggio tipico (senza app1) | 3 | Boot app0, SD→app0, SD→resources |
| Conteggio tipico (con app1) | 5 | + Boot app1, SD→app1 |

---

## 14. Flusso dei dati

### Ciclo eventi principale

```mermaid
flowchart TD
    Start["app_main() - init completato\nmenu disegnato"]
    Loop["Ciclo principale (infinito)"]

    Snap["snapshot_check()\nif ENABLE_SNAPSHOT"]
    Enc["encoder_read()"]
    EncUp{enc > 0?}
    EncDown{enc < 0?}
    MoveUp["menu_move(-1)\nCW = su"]
    MoveDown["menu_move(+1)\nCCW = giù"]

    Btn["button_wait_press(100ms timeout)"]
    DispBtn["dispatch_button(btn)"]

    Touch["touch_read()"]
    EdgeDetect{pressed &&\n!was_pressed?}
    HitTest["touch_hint_hit_test(x,y)"]
    ValidBtn{BTN_NONE?}
    Feedback["draw_button_hint_pressed\nbuzzer_beep_short\nvTaskDelay(80ms)\ndraw_button_hints"]
    DispTouch["dispatch_button(vbtn)"]
    UpdateWas["touch_was_pressed = touch.pressed"]

    Start --> Loop
    Loop --> Snap
    Snap --> Enc
    Enc --> EncUp
    EncUp -->|Sì| MoveUp
    EncUp -->|No| EncDown
    EncDown -->|Sì| MoveDown
    EncDown -->|No| Btn
    MoveUp --> Btn
    MoveDown --> Btn
    Btn --> DispBtn
    DispBtn --> Touch
    Touch --> EdgeDetect
    EdgeDetect -->|No| UpdateWas
    EdgeDetect -->|Sì| HitTest
    HitTest --> ValidBtn
    ValidBtn -->|Sì, nessuno| UpdateWas
    ValidBtn -->|No, trovato| Feedback
    Feedback --> DispTouch
    DispTouch --> UpdateWas
    UpdateWas --> Loop
```

### Percorso di esecuzione delle azioni

```mermaid
flowchart TD
    Dispatch["dispatch_button(btn)"]
    BTN1{BTN_1?}
    BTN2{BTN_2?}
    BTN3{BTN_3?}
    MenuUp["menu_move(-1)"]
    MenuDown["menu_move(+1)"]
    Execute["execute_selected_action()"]
    GetAction["switch(menu_items[selected].action)"]
    BootApp0["action_boot_partition('app0')\n→ esp_ota_set_boot_partition\n→ esp_restart()"]
    BootApp1["action_boot_partition('app1')\n→ esp_ota_set_boot_partition\n→ esp_restart()"]
    SDApp0["action_sd_update('app0')\n→ scrittura API OTA\n→ esp_restart() se OK"]
    SDApp1["action_sd_update('app1')\n→ scrittura API OTA\n→ esp_restart() se OK"]
    SDRes["action_sd_update_res()\n→ scrittura diretta della partizione\n→ esp_restart() se OK"]

    Dispatch --> BTN1
    BTN1 -->|Sì| MenuUp
    BTN1 -->|No| BTN2
    BTN2 -->|Sì| MenuDown
    BTN2 -->|No| BTN3
    BTN3 -->|Sì| Execute
    Execute --> GetAction
    GetAction --> BootApp0
    GetAction --> BootApp1
    GetAction --> SDApp0
    GetAction --> SDApp1
    GetAction --> SDRes
```

---

## 15. Moduli correlati

Questo modulo orchestra l'applicazione di recupero chiamando tutti i moduli fratelli di `esp32s3_zx3d50ce02s_usrc_4832_factory_app`. Documentazione di ciascun sottosistema:

| Modulo | Documentazione | Responsabilità |
|---|---|---|
| `esp32s3_zx3d50ce02s_usrc_4832_factory_app_display` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_display.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) | Livello di astrazione GFX (`gfx_*`) e driver ST7796 I80 (`st7796_i80_init`, `st7796_i80_flush_ready_cb`) |
| `esp32s3_zx3d50ce02s_usrc_4832_factory_app_input` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_input.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md) | Driver di input fisici: pulsanti, encoder, touch (`touch_read`, `touch_point_t`), buzzer — su questa scheda non eseguono nulla |
| `esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_storage.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md) | Montaggio e smontaggio della scheda SD (`sdcard_mount`, `sdcard_unmount`) |
| `esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_tools.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools.md) | Strumenti lato host: `flash_all.py`, `flash_factory.py`, generatore di font, convertitore da raw a PNG |
| `esp32s3_zx3d50ce02s_usrc_4832_bsp` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_bsp.md](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | Pacchetto di supporto della scheda per il firmware principale della pulsantiera (integrazione LVGL, `board_init`, callback di vsync I80) — separato dall'app factory |

Per app factory analoghe su altre schede:

- **PiBot Pendant v1.0** (ha pulsanti fisici, encoder, buzzer, display SPI ILI9341): [pibot\_pendant\_v1\_0\_factory\_app\_main.md](pibot_pendant_v1_0_factory_app_main.md)
- **esp32s3\_hmi43v3** (display I80 come questa scheda, ma usa un espansore IO TCA9554 per il reset indipendente di display/touch e un controller RM68120): [esp32s3\_hmi43v3\_factory\_app\_main.md](esp32s3_hmi43v3_factory_app_main.md)

Per la documentazione di riferimento a livello di progetto:

- `docs/Factory/` — documentazione dell'app factory e del bootloader
- `docs/guides/esp32_memory_constraints.md` — riferimento su heap e frammentazione
- `docs/guides/board_build_guidelines.md` — configurazione della build per ciascuna scheda
- `docs/ui_resources/development.md` — formato binario della partizione `ui_resources` e meccanismi di aggiornamento
