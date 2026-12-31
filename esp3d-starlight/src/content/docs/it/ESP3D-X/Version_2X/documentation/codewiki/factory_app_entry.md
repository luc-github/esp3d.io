---
title: "Punto di ingresso dell'app factory (`factory_app_entry`)"
---

# Punto di ingresso dell'app factory (`factory_app_entry`)

Il modulo `factory_app_entry` è il **punto di ingresso dell'applicazione** per il firmware di ripristino di factory. Implementa `app_main()` — la funzione che ESP-IDF chiama immediatamente dopo l'avvio dello scheduler RTOS — per ogni variante di scheda supportata. Il suo unico compito è collegare tra loro tutti i sottosistemi di factory ed eseguire il ciclo interattivo del menu di ripristino.

Questo modulo è una foglia della gerarchia `factory_core`. Dipende da tutti gli altri sottomoduli di factory ma non contiene logica riutilizzabile propria; tutta la logica del menu, del flash, visiva e di input risiede nei moduli fratelli documentati in [factory_app.md](factory_app.md).

---

## Gerarchia dei moduli

```
Factory_Application_&_Bootloader
└── factory_app
    └── factory_core
        ├── factory_app_entry          ← THIS MODULE (app_main per board)
        ├── factory_menu_system
        ├── factory_update_actions
        ├── factory_visual_feedback
        ├── factory_snapshot
        └── factory_input_dispatch
```

---

## Varianti di scheda supportate

Ogni scheda ha il proprio file `boards/<board>/Factory/main/main.c` che viene compilato in un binario indipendente. La logica del punto di ingresso è strutturalmente identica su tutte le schede; le differenze sono limitate al driver LCD, alla geometria dello schermo e all'inizializzazione facoltativa dell'IO expander.

| Scheda | Driver del display | Risoluzione logica | Hardware speciale |
|---|---|---|---|
| `esp32_2432s028r` | ILI9341 (SPI) | 240 × 320 verticale | — |
| `esp32_3248s035c` | ST7796 (SPI) | 320 × 480 verticale | — |
| `esp32_3248s035r` | ST7796 (SPI) | 320 × 480 verticale | — |
| `esp32s3_4827s043c` | ILI9485 (SPI) | 272 × 480 (vetro ruotato) | — |
| `esp32s3_8048s043c` | ST7262 (RGB) | 480 × 272 (vetro ruotato) | — |
| `esp32s3_8048s050c` | ST7262 (RGB) | 480 × 272 (vetro ruotato) | — |
| `esp32s3_8048s070c` | ST7262 (RGB) | 480 × 272 (vetro ruotato) | — |
| `esp32s3_8048_touch_lcd_7` | ST7262 (RGB) | 800 × 480 | **CH422G IO expander** (SD_CS via EXIO3) |
| `esp32s3_bzm_tft35_gt911` | ST7796 (SPI) | 320 × 480 verticale | — |
| `esp32s3_hmi43v3` | RM68120 (I80) | varia | Bus parallelo I80 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 (I80) | varia | Bus parallelo I80 |
| `pibot_pendant_v1_0` | ILI9341 (SPI) | 240 × 320 verticale | Pulsanti fisici + encoder + potenziometro |

---

## Come si accede all'app Factory

L'app di recupero factory viene eseguita dalla **partizione factory** di ESP-IDF — una regione flash dedicata, separata da `app0`/`app1`. Esistono due meccanismi di accesso:

```mermaid
flowchart LR
    A([Accensione / Reset])
    A --> B{Custom bootloader\npresent?}

    B -- "Sì (pibot_pendant_v1_0)" --> C[Bootloader hook\nchecks physical button]
    C -- Pulsante premuto --> D[Bootloader erases otadata\n→ factory becomes default boot]
    C -- Pulsante non premuto --> E[Normal boot\n→ main firmware]

    B -- "No (tutte le altre schede)hede)" --> E

    E --> F[Firmware principale in esecuzione]
    F -- "L'utente invia [ESP444]FACTORY" --> G["esp444.cpp:\n1. Backup di otadata → 0xB000\n2. Imposta factory come partizione di boot\n3. esp_restart()"]
    G --> H

    D --> H([app_main di factory si avvia])
```

> **Invariante principale:** Il firmware principale salva sempre il `otadata` corrente nell'offset flash `0xB000` *prima* di cambiare la partizione di boot in factory. Questo garantisce che un ciclo di alimentazione eseguito dall'interno della recovery rientri nello slot OTA corretto, non solo in `app0`.

---

## Backup / ripristino dei dati OTA

Una delle prime azioni di `app_main()` — prima del display, prima di qualsiasi interazione con l'utente — è `restore_otadata_from_backup()`. Questa funzione legge e scrive direttamente la memoria flash grezza usando le API `esp_flash_*`.

### Layout del flash

```
0x0000  ┌──────────────────────────────┐
        │ Bootloader                   │
        │     ...                      │
0xB000  ├──────────────────────────────┤  ← OTADATA_BACKUP_OFFSET (4 KB sector)
        │ [0x00 – 0x1F] OTA Entry 1   │  (32 bytes)
        │ [0x20 – 0x3F] OTA Entry 2   │  (32 bytes)
        │ [0x40 – 0x43] BACKUP_MAGIC  │  = 0xAA55AA55
        │     ...                      │
0xC000  ├──────────────────────────────┤  Partition table
0xD000  ├──────────────────────────────┤  NVS
        │     ...                      │
0x10000 ├──────────────────────────────┤  ← OTADATA_OFFSET
        │ OTA data sector 0 (4 KB)     │  slot 0 descriptor
0x11000 ├──────────────────────────────┤
        │ OTA data sector 1 (4 KB)     │  slot 1 descriptor
        │     ...                      │
```

### Logica decisionale del ripristino

```mermaid
flowchart TD
    A([restore_otadata_from_backup]) --> B{Leggi il magic in\n0xB040}
    B -- "≠ 0xAA55AA55" --> C([Nessun backup valido - restituisci false])
    B -- "== 0xAA55AA55" --> D[Leggi Entry1 da 0xB000\nLeggi Entry2 da 0xB020]
    D --> E{Entrambe le voci\nsono tutte 0xFF?}
    E -- Sì --> F[Salta la scrittura - flash già pulita]
    E -- No --> G[Cancella i settori otadata\n0x10000 e 0x11000]
    G --> H[Scrivi Entry1 → 0x10000\nScrivi Entry2 → 0x11000]
    H --> F
    F --> I[Erase backup sector 0xB000\nso it cannot retrigger]
    I --> J([return true])
```

> **⚠ NOTA SUL PORTING:** `OTADATA_BACKUP_OFFSET` (`0xB000`) deve essere allineato a 4 KB e situato dopo il bootloader e prima della tabella delle partizioni. Questo valore **deve corrispondere esattamente** alla costante usata in `esp444.cpp` del firmware principale. Il `sdkconfig` di factory deve includere `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` perché questo settore si trova sotto la prima partizione utente.

### Riferimento delle costanti OTA

Tutte le schede condividono gli stessi valori. Devono restare sincronizzati con `esp444.cpp`:

| Costante | Valore | Descrizione |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Indirizzo flash della partizione OTA data attiva |
| `OTADATA_SECTOR_SIZE` | `0x1000` | Dimensione di un settore dei dati OTA (4 KB) |
| `OTADATA_ENTRY_SIZE` | `32` | Dimensione di un descrittore di slot OTA (byte) |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Indirizzo flash del settore di backup |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Offset all'interno del settore di backup in cui si trova la parola magica |
| `BACKUP_MAGIC` | `0xAA55AA55` | Parola magica che conferma l'esistenza di un backup valido |

---

## Sequenza di inizializzazione

`app_main()` esegue un'inizializzazione rigorosa e ordinata. La sequenza è strutturalmente identica su tutte le schede; le chiamate ai driver specifiche della scheda appaiono nel passaggio di inizializzazione del display.

```mermaid
sequenceDiagram
    participant RTOS as FreeRTOS
    participant Entry as app_main()
    participant Flash as esp_flash / OTA API
    participant LCD as Driver LCD della scheda
    participant GFX as Livello gfx
    participant HW as Pulsanti / Encoder / Touch / Buzzer
    participant IO as CH422G IO Expander
    participant SD as Scheda SD / Menu

    RTOS->>Entry: app_main() invocata
    Entry->>Entry: factory_log_silence_sd_stack()
    Note over Entry,Flash: Deve essere per primo - protegge otadata prima di qualsiasi altra azione
    Entry->>Flash: restore_otadata_from_backup()
    Flash-->>Entry: backup ripristinato (o assente - entrambi i casi sono sicuri)
    Entry->>LCD: <board>_init()
    Note over Entry,LCD: abort() se restituisce != ESP_OK
    Entry->>LCD: <board>_backlight(true)
    Entry->>GFX: gfx_init()
    Entry->>HW: buttons_init()
    Entry->>HW: encoder_init()
    Entry->>HW: touch_init()
    opt La scheda richiede un espansore IO (esp32s3_8048_touch_lcd_7)
        Entry->>IO: io_ch422g_configure()
        Note over Entry,IO: Deve essere eseguita dopo touch_init() (bus I2C) e prima dell'accesso SD
    end
    Entry->>HW: buzzer_init()
    Entry->>Flash: esp_partition_find_first(APP, "app1")
    Entry->>SD: probe_sd_files()
    Entry->>SD: draw_menu()
    opt ENABLE_SNAPSHOT definito
        Entry->>HW: gpio_config(GPIO_NUM_0) - il pulsante BOOT come trigger dello snapshot
    end
    Entry->>Entry: entra nel ciclo eventi infinito
```

---

## Riepilogo del flusso di avvio

```mermaid
flowchart TD
    Start([ESP-IDF chiama app_main]) --> SilenceLog[Silenzia i log dello stack SD]
    SilenceLog --> Restore[restore_otadata_from_backup]
    Restore --> InitLCD[board_init - init LCD + retroilluminazione attiva]
    InitLCD --> Abort{Inizializzazione OK?}
    Abort -- No --> Die["attesa 200 ms → abort()"]
    Abort -- Sì --> InitGFX[gfx_init]
    InitGFX --> InitInput["buttons_init\nencoder_init\ntouch_init"]
    InitInput --> InitIO["io_ch422g_configure()\nse la scheda lo richiede"]
    InitIO --> InitBuzz[buzzer_init]
    InitBuzz --> DetectParts["esp_partition_find_first('app1')\n→ flag has_app1"]
    DetectParts --> BuildMenu[Costruzione dell'array menu_items]
    BuildMenu --> ProbeSD[probe_sd_files]
    ProbeSD --> DrawMenu[draw_menu]
    DrawMenu --> SnapCfg["gpio_config(GPIO_NUM_0)\nse ENABLE_SNAPSHOT"]
    SnapCfg --> Loop([Ciclo eventi principale - infinito])
```

---

## Ciclo principale degli eventi

Dopo l'inizializzazione, `app_main()` entra in un ciclo di polling infinito. Non vengono create attività RTOS aggiuntive; l'intera app factory viene eseguita all'interno del singolo task `app_main`.

```mermaid
flowchart TD
    L([Inizio del ciclo]) --> S{ENABLE_SNAPSHOT?}
    S -- Sì --> SC["snapshot_check()\nGPIO0 debounce + raw capture to SD"]
    S -- No --> ENC
    SC --> ENC["encoder_read() - non bloccante"]
    ENC -- CW > 0 --> MU["menu_move(-1)  ↑"]
    ENC -- CCW < 0 --> MD["menu_move(+1)  ↓"]
    ENC -- 0 --> BTN
    MU --> BTN
    MD --> BTN
    BTN["button_wait_press(100 ms)"] -- "BTN_1 / BTN_2 / BTN_3" --> DISP["dispatch_button(btn)"]
    BTN -- BTN_NONE --> TCH
    DISP --> TCH
    TCH["touch_read() - non bloccante"] -- "pressed && !was_pressed" --> HIT["touch_hint_hit_test(x, y)"]
    TCH -- nessuna nuova pressione --> DONE
    HIT -- BTN_NONE --> DONE
    HIT -- vbtn --> FB["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short()\nvTaskDelay(80 ms)\ndraw_button_hints()"]
    FB --> VD["dispatch_button(vbtn)"]
    VD --> DONE[Aggiorna touch_was_pressed]
    DONE --> L
```

### Sorgenti di input e tempistiche

| Sorgente | Metodo di polling | Latenza massima |
|---|---|---|
| Pulsante BOOT (solo snapshot) | Lettura GPIO diretta + debounce software | ~50 ms |
| Encoder rotativo | `encoder_read()` non bloccante | < 1 ms |
| Pulsanti fisici | `button_wait_press(100 ms)` bloccante | 100 ms |
| Touchscreen (pulsanti virtuali) | `touch_read()` non bloccante + hit-test | < 1 ms |

> Le schede senza pulsanti fisici o encoder chiamano comunque `buttons_init()` / `encoder_init()` con tutti i pin configurati come `GPIO_NUM_NC`, il che rende queste chiamate delle no-op sicure. Questo mantiene `app_main()` strutturalmente identico tra le diverse famiglie di schede.

---

## Smistamento dei pulsanti

Tutte le sorgenti di input convergono in un'unica chiamata a `dispatch_button()` che associa un ID logico del pulsante a un'azione del menu:

```mermaid
flowchart LR
    EncCW["Encoder CW → BTN_1"] --> DB["dispatch_button(btn)"]
    EncCCW["Encoder CCW → BTN_2"] --> DB
    PhysBtns["BTN_1 / BTN_2 / BTN_3 fisici"] --> DB
    Touch["Touch → hit-test → vbtn"] --> DB

    DB -- BTN_1 --> MU["menu_move(-1)  ↑"]
    DB -- BTN_2 --> MD["menu_move(+1)  ↓"]
    DB -- BTN_3 --> EA["execute_selected_action()"]
    EA --> UpdateActions["factory_update_actions"]
```

Vedi [factory_app.md](factory_app.md) → `factory_input_dispatch` e `factory_update_actions` per la logica delle azioni a valle.

---

## Costruzione del menu

La lista delle voci di menu viene costruita dinamicamente in `app_main()` in base all'hardware rilevato (OTA a slot doppio vs. slot singolo) e ai risultati del rilevamento della scheda SD:

```mermaid
flowchart TD
    A([Costruzione del menu di avvio]) --> B["Aggiungi sempre: Avvio app0"]
    B --> C{La partizione app1\nesiste?}
    C -- Sì --> D["Aggiungi: Avvio app1"]
    C -- No --> E
    D --> E["Aggiungi sempre: Flash del firmware da SD → app0"]
    E --> F{app1 esiste?}
    F -- Sì --> G["Aggiungi: Flash del firmware da SD → app1"]
    F -- No --> H
    G --> H["Aggiungi sempre: Flash delle risorse dell'interfaccia da SD"]
    H --> I["probe_sd_files()\n→ imposta i flag fw_found / res_found"]
    I --> J["draw_menu() - disegna l'intero schermo"]
```

Gli indicatori di presenza dei file su SD (`FW` / `RES`) appaiono nell'intestazione del menu. Vengono rivalutati ogni volta che la scheda SD viene rimontata (ad es. dopo un tentativo di flash del firmware non riuscito).

---

## Differenze specifiche della scheda

### Inizializzazione del driver LCD

Ogni scheda chiama una coppia di driver diversa all'avvio:

| Gruppo di schede | Chiamata `_init()` | Tipo di bus |
|---|---|---|
| `esp32_2432s028r`, `pibot_pendant_v1_0` | `ili9341_init()` | SPI |
| `esp32_3248s035c/r`, `esp32s3_bzm_tft35_gt911` | `st7796_init()` | SPI |
| `esp32s3_4827s043c` | `ili9485_init()` | SPI |
| `esp32s3_8048s043c/050c/070c`, `esp32s3_8048_touch_lcd_7` | `st7262_init()` | Parallelo RGB |
| `esp32s3_hmi43v3` | RM68120 init | Parallelo I80 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 I80 init | Parallelo I80 |

Se `<board>_init()` restituisce un valore diverso da `ESP_OK`, `app_main()` registra l'errore, attende 200 ms che il buffer UART venga svuotato, poi chiama `abort()`. Non esiste alcun percorso di recupero da un guasto del display all'interno dell'app factory.

### Espanditore IO CH422G (solo `esp32s3_8048_touch_lcd_7`)

Questa scheda instrada SD_CS tramite un espanditore IO I2C CH422G (EXIO3). Il `app_main()` della factory deve chiamare `io_ch422g_configure()` **dopo** `touch_init()` (che inizializza il bus I2C condiviso) e **prima** del primo accesso SD tramite `probe_sd_files()`. La bitmask `CH422G_INITIAL_OUTPUT` (`0x2E & ~(1<<3)`) deve corrispondere esattamente a `board_init.c` nel firmware principale per evitare conflitti sul bus.

### Strategia di hit-test del touch

I tre cerchi dei pulsanti virtuali (BTN_1 = ↑, BTN_2 = ↓, BTN_3 = ✓) sono disegnati in fondo allo schermo. L'hit-test suddivide l'area touch in zone:

| Larghezza dello schermo | Strategia |
|---|---|
| ≤ 320 px (verticale) | Terzi semplici: `x < W/3` → BTN_1, `x < 2W/3` → BTN_2, altrimenti BTN_3 |
| ≥ 480 px (orizzontale / grande) | Confini nel punto medio tra le coordinate X effettive dei centri dei pulsanti — evita assegnazioni errate delle zone su schermi larghi, dove una semplice suddivisione in terzi non si allineerebbe con i cerchi disegnati |

### Costanti di scalatura del layout

Le costanti di rendering sono scalate per ogni scheda per mantenere proporzioni coerenti tra schermi di dimensioni diverse:

| Scheda / Risoluzione logica | Dimensione del font | `BTN_CIRCLE_R` | `MENU_START_Y` | `MENU_ITEM_H` |
|---|---|---|---|---|
| 240 × 320 (ILI9341) | 8 × 16 | 20 | predefinito | predefinito |
| 320 × 480 (ST7796 SPI) | 11 × 21 (×4/3) | 27 | 111 | 40 |
| 272 × 480 (ILI9485) | 8 × 16 | 22 | 94 | 34 |
| 480 × 272 / 800 × 480 (ST7262) | 12 × 24 | 30 | specifico della scheda | specifico della scheda |

---

## Costanti dei percorsi dei file SD

| Costante | Percorso | Stato |
|---|---|---|
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | Input: firmware binario da flashare |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` | Rinominato dopo un flash riuscito |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` | Rinominato dopo un flash non riuscito |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | Input: binario delle risorse dell'interfaccia |
| `RES_OK_FILENAME` | `/sdcard/ui_resources.ok` | Rinominato dopo un flash riuscito |
| `RES_BAD_FILENAME` | `/sdcard/ui_resources.bad` | Rinominato dopo un flash non riuscito |

---

## Grafo di dipendenza dei componenti

```mermaid
graph TD
    Entry["factory_app_entry\napp_main()"]

    Entry --> FLog["factory_logging\nfactory_log_silence_sd_stack"]
    Entry --> OTA["ESP-IDF esp_flash / esp_ota_ops\nrestore_otadata_from_backup"]
    Entry --> LCD["Driver LCD della scheda\nboard_init / board_backlight"]
    Entry --> GFX["factory_graphics\ngfx_init"]
    Entry --> Btn["factory_buttons\nbuttons_init / button_wait_press"]
    Entry --> Enc["factory_encoder\nencoder_init / encoder_read"]
    Entry --> Tch["factory_touch\ntouch_init / touch_read"]
    Entry --> Buz["factory_buzzer\nbuzzer_init / buzzer_beep_short"]
    Entry --> IOExp["Driver BSP CH422G\nio_ch422g_configure\nsolo specifico della scheda"]

    Entry --> Menu["factory_menu_system\ndraw_menu / menu_move"]
    Entry --> Upd["factory_update_actions\nexecute_selected_action"]
    Entry --> Vis["factory_visual_feedback\ndraw_flashing_screen / draw_progress"]
    Entry --> Snap["factory_snapshot\nsnapshot_check"]
    Entry --> Inp["factory_input_dispatch\ndispatch_button / touch_hint_hit_test"]

    Menu --> GFX
    Upd --> OTA
    Snap --> GFX
    Inp --> Menu
    Inp --> Upd
```

---

## Documentazione correlata

| Documento | Relazione |
|---|---|
| [factory_app.md](factory_app.md) | Modulo genitore — descrive l'ambito completo dell'app factory e tutte le sotto-modelli sorelle |
| [docs/Factory/](Factory/) | Note di progettazione supplementari dell'app factory e integrazione del bootloader |
| [docs/architecture/screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Confronto con il modello di schermate LVGL del firmware principale; la factory usa GFX bare-metal senza LVGL |
| [docs/features/feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Layout delle partizioni e strategia degli slot OTA da cui dipende il meccanismo di backup/ripristino |
| [docs/hardware/pibot-cnc-pendant-hardware-documentation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md) | Collegamenti fisici dei pulsanti e dell'encoder per `pibot_pendant_v1_0` |
