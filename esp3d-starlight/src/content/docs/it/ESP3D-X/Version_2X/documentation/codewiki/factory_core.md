---
title: "Panoramica del modulo `factory_core`"
---

# Panoramica del modulo `factory_core`

## Scopo

`factory_core` è il livello di logica applicativa del firmware di recupero di fabbrica. Esegue come app ESP-IDF autonoma dalla partizione flash `factory` dedicata, completamente separata dal firmware principale e indipendente da LVGL. Le sue responsabilità sono:

- Presentare un menu di recupero interattivo sul display immediatamente dopo l'accensione in modalità di recupero.
- Flashare nuovi firmware (`esp3dfw.bin`) o risorse dell'interfaccia (`ui_resources.bin`) da una scheda SD nelle partizioni OTA.
- Cambiare la partizione di boot attiva (`app0` / `app1`) e riavviare.
- Ripristinare il settore dati OTA dell'ESP32 da un backup scritto dal firmware principale prima di passare il controllo al recupero.

Il modulo è volutamente minimale: nessun framework UI basato su heap, nessun task in background, singolo task FreeRTOS `app_main`, buffer statici ovunque.

---

## Architettura

### Posizione nella base di codice

```
Factory_Application_&_Bootloader
└── factory_app  (ESP32 boards)  /  factory_app_core  (ESP32-S3 boards)
    └── factory_core  ◄── this module
        ├── factory_app_entry
        ├── factory_menu_system
        ├── factory_update_actions
        │   ├── factory_update_actions_otadata
        │   ├── factory_update_actions_sd_flash
        │   └── factory_update_actions_dispatch
        ├── factory_visual_feedback
        ├── factory_snapshot
        └── factory_input_dispatch
```

Moduli di supporto utilizzati da `factory_core` ma esterni ad esso:

```
factory_graphics  ·  factory_buttons  ·  factory_touch
factory_encoder   ·  factory_buzzer   ·  factory_sdcard
factory_lcd_drivers  ·  factory_logging
```

### Interazione tra i moduli

```mermaid
graph TD
    BSP["BSP scheda\n(driver LCD, GPIO)"]
    GFX["factory_graphics\n(gfx.c - livello pixel grezzi)"]
    HW["factory_buttons\nfactory_encoder\nfactory_touch\nfactory_buzzer"]
    SD["factory_sdcard\nsdcard_mount/unmount"]

    ENTRY["factory_app_entry\napp_main()"]
    MENU["factory_menu_system\ndraw_menu, menu_move"]
    UPDATE["factory_update_actions\naction_sd_update\nrestore_otadata_from_backup"]
    VFB["factory_visual_feedback\ndraw_progress, draw_result"]
    SNAP["factory_snapshot\nsnapshot_check"]
    DISP["factory_input_dispatch\ndispatch_button\ntouch_hint_hit_test"]

    ENTRY --> MENU
    ENTRY --> DISP
    ENTRY --> UPDATE
    DISP --> MENU
    DISP --> UPDATE
    UPDATE --> VFB
    UPDATE --> SD
    MENU --> VFB
    MENU --> GFX
    VFB --> GFX
    SNAP --> GFX
    GFX --> BSP
    DISP --> HW
```

### Sequenza di avvio

```mermaid
sequenceDiagram
    participant RTOS as FreeRTOS
    participant E as app_main
    participant F as esp_flash OTA API
    participant LCD as Driver LCD della scheda
    participant HW as Pulsanti/Encoder/Touch/Buzzer
    participant SD as Scheda SD / Menu

    RTOS->>E: app_main() invocata
    E->>E: factory_log_silence_sd_stack()
    E->>F: restore_otadata_from_backup()
    E->>LCD: <board>_init() + retroilluminazione ON
    E->>E: gfx_init()
    E->>HW: buttons_init(), encoder_init(), touch_init()
    E->>HW: buzzer_init()
    E->>F: esp_partition_find_first("app1") → flag has_app1
    E->>SD: probe_sd_files()
    E->>SD: draw_menu()
    E->>E: Entra nel ciclo eventi infinito
```

### Ciclo eventi principale

```mermaid
flowchart TD
    L([Ciclo]) --> SNAP{ENABLE_SNAPSHOT?}
    SNAP -- Sì --> SC[snapshot_check\nGPIO0 debounce]
    SNAP -- No --> ENC
    SC --> ENC[encoder_read]
    ENC -- delta --> MV[menu_move ±1]
    ENC -- 0 --> BTN
    MV --> BTN
    BTN[button_wait_press 100ms] -- BTN_1/2/3 --> DB[dispatch_button]
    BTN -- nessuno --> TCH
    DB --> TCH
    TCH[touch_read] -- nuova pressione --> HIT[touch_hint_hit_test]
    HIT -- vbtn --> FB[draw_button_hint_pressed\nbuzzer_beep_short\n80ms di attesa\ndraw_button_hints]
    FB --> DB2[dispatch_button vbtn]
    DB2 --> DONE
    TCH -- nessuna pressione --> DONE
    DONE --> L
```

### Flusso di backup / ripristino dei dati OTA

```mermaid
flowchart TD
    A([restore_otadata_from_backup]) --> B{magic @ 0xB040\n== 0xAA55AA55?}
    B -- No --> Z([return false - salta])
    B -- Sì --> D[Leggi le voci da 0xB000 e 0xB020]
    D --> E{Entrambi tutti 0xFF?}
    E -- Sì --> I
    E -- No --> G[Cancella 0x10000 + 0x11000\nRiscrivi le voci]
    G --> I[Cancella il settore di backup 0xB000]
    I --> J([return true])
```

---

## Sottomoduli

| Sottomodulo | Percorso | Responsabilità |
|---|---|---|
| `factory_app_entry` | `boards/*/Factory/main/main.c::app_main` | Inizializzazione hardware, ripristino OTA, avvio del menu, ciclo eventi infinito |
| `factory_menu_system` | `main.c::draw_menu, menu_move, menu_select, …` | Renderizza il menu di recupero scorrevole; gestisce la navigazione; mostra lo stato |
| `factory_update_actions` | `main.c::action_sd_update, action_sd_update_res, boot_partition, …` | Flasha il firmware/le risorse da SD; cambia la partizione di avvio; ripristino dei dati OTA |
| `factory_visual_feedback` | `main.c::draw_flashing_screen, draw_progress, draw_result, …` | Barra di avanzamento, schermata di avviso durante il flash, banner di successo/errore, indicatori SD |
| `factory_snapshot` | `main.c::snapshot_check, snapshot_take, snap_find_next_number` | Strumento di sviluppo: acquisizione RGB565 grezza a schermo intero su SD attivata da GPIO0 (opt-in a tempo di compilazione) |
| `factory_input_dispatch` | `main.c::dispatch_button, touch_hint_hit_test` | Normalizza encoder / pulsante fisico / touchscreen in `button_id_t`; instrada verso il menu o le azioni di aggiornamento |

---

## Varianti di scheda supportate

Il modulo è duplicato per ogni scheda. Tutte le schede condividono la stessa logica; le differenze sono limitate al driver LCD, alle dimensioni dello schermo e all'inizializzazione dell'expander IO.

| Scheda | Display | Bus | Speciale |
|---|---|---|---|
| `esp32_2432s028r` | ILI9341 | SPI | — |
| `esp32_3248s035c/r` | ST7796 | SPI | — |
| `esp32s3_4827s043c` | ILI9485 | SPI | — |
| `esp32s3_8048s043c/050c/070c` | ST7262 | RGB | — |
| `esp32s3_8048_touch_lcd_7` | ST7262 | RGB | Expander IO CH422G per SD_CS |
| `esp32s3_bzm_tft35_gt911` | ST7796 | SPI | — |
| `esp32s3_hmi43v3` | RM68120 | I80 | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 | I80 | — |
| `pibot_pendant_v1_0` | ILI9341 | SPI | Pulsanti fisici + encoder + potenziometro |

---

## Costanti principali (tutte le schede, devono corrispondere a `esp444.cpp`)

| Costante | Valore | Descrizione |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Indirizzo della partizione dati OTA attiva |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Settore di backup precedente alla tabella delle partizioni |
| `BACKUP_MAGIC` | `0xAA55AA55` | Verifica che esista un backup reale |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | Input binario del firmware |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | Input binario delle risorse dell'interfaccia |

> `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` è richiesto nel `sdkconfig` della factory perché il settore di backup a `0xB000` si trova sotto la prima voce della tabella delle partizioni.

---

## Riferimenti

| Documento | Argomento |
|---|---|
| `docs/Factory/factory_app_technical_doc.md` | Progettazione dell'app Factory, integrazione del bootloader |
| `docs/features/feature_resource_matrix.md` | Layout delle partizioni e strategia degli slot OTA |
| `docs/architecture/display_drivers.md` | Architettura dei driver SPI / I80 / RGB, orientamento/rotazione |
| `docs/guides/esp32_memory_constraints.md` | Vincoli dell'heap che informano l'approccio con buffer statici |
| `docs/hardware/pibot-cnc-pendant-hardware-documentation.md` | Collegamenti dei pulsanti fisici e dell'encoder per `pibot_pendant_v1_0` |
