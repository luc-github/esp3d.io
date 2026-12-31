---
title: "Modulo di ripristino Factory ESP32S3-ZX3D50CE02S-USRC-4832"
---

# Modulo di ripristino Factory ESP32S3-ZX3D50CE02S-USRC-4832

## Panoramica

Il modulo `esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery` è la **logica dell'applicazione di ripristino** incorporata nella partizione factory della scheda ESP32S3-ZX3D50CE02S-USRC-4832. Fornisce un menu minimale, navigabile con il touch, che viene eseguito in modo indipendente dal firmware principale e consente il ripristino del dispositivo in campo tramite aggiornamenti del firmware e delle risorse basati su scheda SD, oltre alla selezione manuale delle partizioni di boot.

Questo modulo è il sotto-modulo di ripristino del modulo principale [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md). È implementato in due file:

| File | Scopo |
|---|---|
| `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/main.c` | Applicazione di ripristino: menu, ripristino OTA, flash da SD, rendering dell'interfaccia |
| `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/factory_log.h` | Gating del log di debug a tempo di compilazione e silenziatore dello stack SD |

---

## Vincoli specifici della scheda

Questa scheda **non ha pulsanti fisici, encoder né buzzer**: tutti i relativi pin GPIO sono `GPIO_NUM_NC`. La navigazione è esclusivamente **basata sul touch**, tramite tre pulsanti virtuali a schermo renderizzati nella parte inferiore del display.

| Hardware | Presente | Dettagli |
|---|---|---|
| Display | ✅ | ST7796, 480×320, bus parallelo Intel 8080 (I80) |
| Touch | ✅ | FT5x06, I2C |
| Pulsanti fisici | ❌ | Tutti `GPIO_NUM_NC` |
| Encoder rotativo | ❌ | Tutti `GPIO_NUM_NC` |
| Buzzer | ❌ | `GPIO_NUM_NC` |
| Scheda SD | ✅ | bus SPI, filesystem FAT, montata in `/sdcard` |
| Snapshot (GPIO0) | Facoltativo | flag di compilazione `ENABLE_SNAPSHOT` |

> **Linea di reset condivisa**: `TFT_RST_PIN` resetta simultaneamente il pannello display ST7796 e il controller touch FT5x06. `st7796_i80_init()` deve sempre essere eseguita **prima** di `touch_init()`. Consulta il [sotto-modulo Display](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) per i dettagli sui driver.

Il codice driver di pulsanti/encoder/buzzer è **identico a quello delle altre schede** (ad es. `pibot_pendant_v1_0`) e semplicemente non esegue alcuna operazione quando il GPIO è `GPIO_NUM_NC`, quindi lo stesso codice sorgente del firmware viene compilato correttamente per tutte le varianti.

---

## Architettura del modulo

```mermaid
graph TD
    subgraph Recovery["Modulo di recupero (main.c + factory_log.h)"]
        APP["app_main()"]
        OTA["restore_otadata_from_backup()"]
        MENU["Menu System\ndraw_menu / draw_menu_item\nmenu_move / menu_select"]
        DISPATCH["dispatch_button()"]
        ACTIONS["Actions\naction_boot_partition()\naction_sd_update()\naction_sd_update_res()"]
        TOUCH_HIT["touch_hint_hit_test()"]
        STATUS["show_status() / clear_status()"]
        PROGRESS["draw_progress() / draw_result()"]
        SNAP["Snapshot System\nsnapshot_take() / snapshot_check()\nsnap_find_next_number()"]
        LOG["factory_log_silence_sd_stack()"]
    end

    subgraph Display["Sottomodulo Display"]
        GFX["gfx.c\ngfx_clear / fill_rect / draw_string\ngfx_hline / vline / rect\ngfx_snapshot_begin / end"]
        ST7796["st7796_i80.c\nst7796_i80_init()\nst7796_i80_flush()"]
    end

    subgraph Input["Sottomodulo Input"]
        BTN["buttons.c\nbuttons_init()\nbutton_wait_press()"]
        ENC["encoder.c\nencoder_init()\nencoder_read()"]
        TCH["touch.c\ntouch_init()\ntouch_read()"]
        BUZ["buzzer.c\nbuzzer_init()\nbuzzer_beep_short()"]
    end

    subgraph Storage["Archiviazione"]
        SD["sdcard.c\nsdcard_mount()\nsdcard_unmount()"]
        FLASH["ESP-IDF Flash\nesp_ota_begin/write/end\nesp_partition_write\nesp_flash_read/write"]
    end

    APP --> LOG
    APP --> OTA
    APP --> ST7796
    APP --> GFX
    APP --> BTN
    APP --> ENC
    APP --> TCH
    APP --> BUZ
    APP --> MENU
    APP --> DISPATCH

    MENU --> GFX
    MENU --> STATUS
    MENU --> PROGRESS

    DISPATCH --> MENU
    DISPATCH --> ACTIONS

    TOUCH_HIT --> DISPATCH

    ACTIONS --> SD
    ACTIONS --> FLASH
    ACTIONS --> GFX

    OTA --> FLASH
    SNAP --> SD
    SNAP --> GFX
```

---

## Sequenza di avvio

`app_main()` esegue una sequenza di inizializzazione rigorosa. L'ordine è critico a causa della linea di reset condivisa tra display e touch.

```mermaid
sequenceDiagram
    participant OS as FreeRTOS / ESP-IDF
    participant APP as app_main()
    participant LOG as factory_log.h
    participant OTA as Ripristino OTA
    participant DISP as ST7796 I80
    participant GFX as gfx.c
    participant IN as Pulsanti / Encoder / Touch / Buzzer
    participant SD as sdcard.c

    OS->>APP: app_main() chiamata
    APP->>LOG: factory_log_silence_sd_stack()
    Note over LOG: Disattiva i tag sdmmc / vfs_fat / sdspi in fase di esecuzione
    APP->>OTA: restore_otadata_from_backup()
    Note over OTA: Legge il valore magic a 0xB040<br/>Ripristina otadata a 0x10000<br/>Cancella il settore di backup
    APP->>DISP: st7796_i80_init()
    Note over DISP: Esegue il reset di display E controller touch<br/>(TFT_RST_PIN condiviso)
    APP->>APP: gpio_config(TFT_LED) + gpio_set_level HIGH
    APP->>GFX: gfx_init()
    APP->>IN: buttons_init() - nessuna operazione (GPIO_NUM_NC)
    APP->>IN: encoder_init() - nessuna Operazione (GPIO_NUM_NC)
    APP->>IN: touch_init()
    Note over IN: FT5x06 tramite I2C<br/>Deve essere eseguito dopo st7796_i80_init()
    APP->>IN: buzzer_init() - nessuna operazione (GPIO_NUM_NC)
    APP->>APP: Rileva partizioni (app1 presente?)
    APP->>APP: Crea menu_items[]
    APP->>SD: probe_sd_files()
    Note over SD: Controlla /sdcard/esp3dfw.bin<br/>e /sdcard/ui_resources.bin
    APP->>GFX: draw_menu()
    APP->>APP: Entra nel ciclo eventi principale
```

---

## Backup e ripristino dei dati OTA

È la prima operazione critica eseguita all'avvio. Il firmware principale (`esp444.cpp`) esegue il backup delle voci della tabella delle partizioni OTA in una regione flash riservata prima di passare alla partizione factory. L'app di recovery ripristina questo backup all'avvio, così che il riavvio dalla recovery restituisca sempre il dispositivo allo slot di firmware corretto.

```mermaid
flowchart TD
    START([app_main viene avviata])
    READ_MAGIC["Leggere 4 byte a 0xB000 + 0x40\nOTADATA_BACKUP_OFFSET + BACKUP_MAGIC_OFFSET"]
    CHECK_MAGIC{magic == 0xAA55AA55?}
    NO_BACKUP["Log: Nessun backup trovato\nReturn false"]
    READ_ENTRIES["Leggere entry1[32] da 0xB000\nLeggere entry2[32] da 0xB020"]
    CHECK_EMPTY{Entrambe le voci\nriempite con 0xFF?}
    SKIP["Salta il ripristino → goto clear_backup"]
    ERASE_OTA["Cancellare il settore otadata 1 a 0x10000\nCancellare il settore otadata 2 a 0x11000"]
    WRITE_OTA["Scrivere entry1 in 0x10000\nScrivere entry2 in 0x11000\n(se non vuote)"]
    CLEAR_BACKUP["Cancellare il settore di backup a 0xB000"]
    DONE([Continuare l'avvio])

    START --> READ_MAGIC --> CHECK_MAGIC
    CHECK_MAGIC -- No --> NO_BACKUP --> DONE
    CHECK_MAGIC -- Sì --> READ_ENTRIES --> CHECK_EMPTY
    CHECK_EMPTY -- Sì --> SKIP --> CLEAR_BACKUP
    CHECK_EMPTY -- No --> ERASE_OTA --> WRITE_OTA --> CLEAR_BACKUP
    CLEAR_BACKUP --> DONE
```

**Costanti del layout della flash** — devono corrispondere esattamente a `esp444.cpp` nel firmware principale:

| Costante | Valore | Descrizione |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Inizio della regione dati OTA attiva |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 4 KB per settore di voce OTA |
| `OTADATA_ENTRY_SIZE` | `32` | Byte per voce OTA |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Regione di backup (spazio pre-partizione, sotto `0xC000`) |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Offset in byte della parola magica all'interno del settore di backup |
| `BACKUP_MAGIC` | `0xAA55AA55` | Valore sentinella di presenza |

> ⚠️ **`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` è richiesto** nel factory sdkconfig. La cancellazione di `0xB000` (sotto la prima partizione a `0xD000`) viene interrotta per impostazione predefinita. L'app factory è uno strumento di recovery privilegiato che gestisce direttamente la memoria flash, quindi questa opt-in è intenzionale.

---

## Sistema del menu di recovery

Il menu è un semplice elenco indicizzato con evidenziazione della selezione, renderizzato direttamente tramite il layer GFX — niente LVGL, nessuna dipendenza dallo scheduler FreeRTOS oltre a `vTaskDelay`. Tutto lo stato del menu è memorizzato in globali a livello di modulo.

### Modello dati del menu

```c
typedef struct {
    const char   *label;    // Display text
    menu_action_t action;   // Action identifier (enum)
    uint16_t      color;    // Text color when not selected
} menu_item_t;

static menu_item_t menu_items[MENU_MAX_ITEMS];  // Max 8 items
static int menu_count    = 0;
static int menu_selected = 0;
```

### Voci di menu costruite dinamicamente

| Etichetta voce di menu | Condizione | Enum azione |
|---|---|---|
| `Boot app0` | Sempre | `MENU_ACTION_BOOT_APP0` |
| `Boot app1` | Solo se la partizione `app1` è presente | `MENU_ACTION_BOOT_APP1` |
| `SD -> app0` | Sempre | `MENU_ACTION_SD_UPDATE_APP0` |
| `SD -> app1` | Solo se la partizione `app1` è presente | `MENU_ACTION_SD_UPDATE_APP1` |
| `SD -> resources` | Sempre | `MENU_ACTION_SD_UPDATE_RES` |

> Questa scheda viene fornita solo con `app0`. Le voci `app1` appaiono solo se la tabella delle partizioni la include.

### Layout dello schermo

```
┌──────────────────────────────────────────────────────────────┐  y=0
│              Recovery vX.Y.Z                                  │
│                                                               │  y=40
├───────────────────────────────────────────────────────────────┤
│              Active: app0                                     │  y=45
│ SD: FW RES                                                    │  y=68
├───────────────────────────────────────────────────────────────┤  y=88
│ ▌ Boot app0           (selected - highlight box)             │  y=94
│   Boot app1                                                   │  y=128
│   SD -> app0                                                  │  y=162
│   SD -> app1                                                  │  y=196
│   SD -> resources                                             │  y=230
├───────────────────────────────────────────────────────────────┤  STATUS_Y-7
│              Power off to cancel                              │  STATUS_Y
├───────────────────────────────────────────────────────────────┤  BTN_HINT_BASE_Y
│           (▲)          (▼)          (✓)                      │
└──────────────────────────────────────────────────────────────┘  y=320
```

**Costanti del layout** (canvas 480×320, font 8×16):

| Costante | Valore | Descrizione |
|---|---|---|
| `SCREEN_WIDTH` | 480 | Da `hw_config.h` |
| `SCREEN_HEIGHT` | 320 | Da `hw_config.h` |
| `MENU_START_Y` | 94 | Coordinata Y della prima voce di menu |
| `MENU_ITEM_H` | 34 | Pixel per riga di voce di menu |
| `MENU_PAD_X` | 20 | Riempimento sinistro/destro |
| `FONT_WIDTH` | 8 | Larghezza del glifo in pixel |
| `FONT_HEIGHT` | 16 | Altezza del glifo in pixel |
| `BTN_CIRCLE_R` | 22 | Raggio del cerchio del pulsante virtuale |
| `BTN_HINT_H` | `2*R+9` | Altezza totale della barra del suggerimento del pulsante |
| `STATUS_Y` | `SCREEN_HEIGHT - 28 - BTN_HINT_H` | Y del testo del piè di pagina / stato |
| `MENU_HIGHLIGHT` | `RGB565(0,80,160)` | Riempimento della casella di selezione blu scuro |
| `MENU_HIGHLIGHT_TXT` | `RGB565(80,160,255)` | Etichetta selezionata blu brillante |

---

## Gestione degli input e ciclo degli eventi

Il ciclo principale interroga contemporaneamente tre sorgenti di input: encoder, pulsanti fisici e touchscreen. Tutte e tre convergono su `dispatch_button()` con un `button_id_t`, mantenendo la logica delle azioni unificata indipendentemente dalla sorgente di input.

```mermaid
flowchart TD
    LOOP([Iterazione del loop principale])
    SNAP_CHK["snapshot_check()\n#ifdef ENABLE_SNAPSHOT"]
    ENC["encoder_read()"]
    ENC_UP{enc > 0?}
    ENC_DN{enc < 0?}
    BTN["button_wait_press(100ms)"]
    TCH["touch_read()"]
    TCH_PRESS{pressed &&\nnot prev pressed?}
    HIT["touch_hint_hit_test(x, y)"]
    HIT_VALID{vbtn != BTN_NONE?}
    FEEDBACK["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short() - no-op\nvTaskDelay(80ms)\ndraw_button_hints()"]
    DISPATCH["dispatch_button(btn / vbtn)"]
    MENU_UP["menu_move(-1) → Su"]
    MENU_DN["menu_move(+1) → Giù"]
    EXEC["execute_selected_action()"]

    LOOP --> SNAP_CHK --> ENC
    ENC --> ENC_UP
    ENC_UP -- Sì --> MENU_UP --> BTN
    ENC_UP -- No --> ENC_DN
    ENC_DN -- Sì --> MENU_DN --> BTN
    ENC_DN -- No --> BTN
    BTN -->|BTN_1| DISPATCH
    BTN -->|BTN_2| DISPATCH
    BTN -->|BTN_3| DISPATCH
    BTN -->|BTN_NONE| TCH
    TCH --> TCH_PRESS
    TCH_PRESS -- No --> LOOP
    TCH_PRESS -- Sì --> HIT --> HIT_VALID
    HIT_VALID -- No --> LOOP
    HIT_VALID -- Sì --> FEEDBACK --> DISPATCH
    DISPATCH -->|BTN_1| MENU_UP
    DISPATCH -->|BTN_2| MENU_DN
    DISPATCH -->|BTN_3| EXEC
    EXEC --> LOOP
    MENU_UP --> LOOP
    MENU_DN --> LOOP
```

### Hit-test touch dei pulsanti virtuali

I tre pulsanti virtuali (su / giù / ok) sono centrati orizzontalmente sullo schermo. L'hit-test divide lo schermo usando **i punti medi tra i centri delle icone**, non i terzi della larghezza dello schermo, per tenere correttamente conto della spaziatura non uniforme delle icone.

```
Screen width: 480 px

  BTN_HINT_CX1 = 240 - 100 = 140   (▲ up)
  BTN_HINT_CX2 = 240             = 240   (▼ down)
  BTN_HINT_CX3 = 240 + 100 = 340   (✓ ok)

  boundary_1_2 = (140 + 240) / 2 = 190
  boundary_2_3 = (240 + 340) / 2 = 290

  Touch zones (y >= BTN_HINT_BASE_Y only):
    x < 190         -> BTN_1 (up)
    190 <= x < 290  -> BTN_2 (down)
    x >= 290        -> BTN_3 (ok)
```

---

## Flusso di flash del firmware da scheda SD

`action_sd_update(target_label)` flasha `/sdcard/esp3dfw.bin` nella partizione di applicazione OTA denominata usando l'API OTA di ESP-IDF.

```mermaid
sequenceDiagram
    participant U as Utente (BTN_3)
    participant M as main.c
    participant SD as sdcard.c
    participant OTA as ESP-IDF OTA API
    participant FLASH as SPI Flash

    U->>M: execute_selected_action() -> action_sd_update("app0")
    M->>M: esp_partition_find_first(TYPE_APP, ANY, "app0")
    M->>SD: sdcard_mount()
    M->>M: fopen("/sdcard/esp3dfw.bin", "rb")
    M->>M: Validare la dimensione: > 0 e <= dimensione della partizione
    M->>M: draw_flashing_screen()
    M->>OTA: esp_ota_begin(update_part, fw_size, &handle)
    loop Blocchi da 1 KB
        M->>M: fread(buf, 1, 1024, file)
        M->>OTA: esp_ota_write(handle, buf, read_len)
        M->>M: draw_progress(percent)
    end
    M->>OTA: esp_ota_end(handle)
    M->>OTA: esp_ota_set_boot_partition(update_part)
    M->>M: rinominare esp3dfw.bin in esp3dfw.ok  (o .bad in caso di errore)
    M->>SD: sdcard_unmount()
    alt Successo
        M->>M: draw_result(true, "Success! Rebooting...")
        M->>FLASH: esp_restart()
    else Errore
        M->>M: draw_result(false, "FAILED! Power cycle.")
        M->>M: probe_sd_files() + draw_menu()
    end
```

**Convenzioni di denominazione dei file SD:**

| File | Ruolo |
|---|---|
| `/sdcard/esp3dfw.bin` | Input — binario del firmware da flashare |
| `/sdcard/esp3dfw.ok` | Output — rinominato da `.bin` in caso di successo |
| `/sdcard/esp3dfw.bad` | Output — rinominato da `.bin` in caso di errore |
| `/sdcard/ui_resources.bin` | Input — binario delle risorse UI da flashare |
| `/sdcard/ui_resources.ok` | Output — rinominato da `.bin` in caso di successo |
| `/sdcard/ui_resources.bad` | Output — rinominato da `.bin` in caso di errore |

---

## Flusso di flash delle risorse da scheda SD

`action_sd_update_res()` flasha `/sdcard/ui_resources.bin` nella partizione di dati `ui_resources` usando cancellazione + scrittura dirette della partizione (non l'API OTA, poiché si tratta di una partizione di dati).

```mermaid
sequenceDiagram
    participant M as main.c
    participant SD as sdcard.c
    participant PART as ESP-IDF Partition API

    M->>PART: esp_partition_find_first(TYPE_DATA, ANY, "ui_resources")
    M->>SD: sdcard_mount()
    M->>M: fopen("/sdcard/ui_resources.bin", "rb")
    M->>M: Leggere l'header di build di 16 byte
    Note over M: Byte 0-3: magic 'ESP3'<br/>Byte 4-15: stringa di variante di 12 caratteri<br/>Registra la variante nel log o mostra un avviso se non è presente un header
    M->>M: Validare la dimensione del file: > 0 e <= dimensione della partizione
    M->>M: draw_flashing_screen()
    M->>PART: esp_partition_erase_range(res_part, 0, res_part->size)
    loop Blocchi da 1 KB
        M->>M: fread(buf, 1, 1024, file)
        M->>PART: esp_partition_write(res_part, offset, buf, read_len)
        M->>M: draw_progress(percent)
    end
    M->>M: rinominare ui_resources.bin in .ok o .bad
    M->>SD: sdcard_unmount()
    alt Successo
        M->>M: draw_result(true, "Done! Rebooting...")
        M->>M: esp_restart()
    else Errore
        M->>M: draw_result(false, "FAILED! Power cycle.")
        M->>M: probe_sd_files() + draw_menu()
    end
```

> **Intestazione di build**: i file `ui_resources.bin` generati da `generate_resources.py` portano un prefisso di 16 byte: i byte 0–3 sono `"ESP3"`, i byte 4–15 sono una stringa di variante di 12 caratteri riempita con byte nulli che identifica il tipo di firmware e il trasporto. Questo consente di rilevare anticipatamente i binari della variante errata. I binari precedenti senza l'intestazione vengono accettati con un avviso nel log.

---

## Flusso di selezione della partizione di boot

`action_boot_partition(label)` usa `esp_ota_set_boot_partition()` per reindirizzare il boot successivo, quindi riavvia immediatamente.

```mermaid
flowchart LR
    A["User selects\nBoot app0 or Boot app1"] --> B["show_status('Booting appX...')"]
    B --> C["vTaskDelay(500 ms)"]
    C --> D["esp_partition_find_first(label)"]
    D -- Trovato --> E["esp_ota_set_boot_partition()"]
    E -- OK --> F["esp_restart()"]
    D -- Non trovato --> G["show_status('appX not found!', RED)"]
    E -- Non riesce --> G
    G --> H[Torna al menu]
```

---

## Rilevamento SD e indicatori di stato

Prima di generare il menu iniziale, `probe_sd_files()` monta la scheda SD, verifica la presenza sia dei binari del firmware sia di quelli delle risorse, poi la smonta. Due flag globali memorizzano il risultato:

```c
static bool sd_has_fw  = false;   // /sdcard/esp3dfw.bin exists
static bool sd_has_res = false;   // /sdcard/ui_resources.bin exists
```

`draw_sd_indicators()` visualizza una riga di stato a y=68 — `FW` in verde quando il firmware è presente, `RES` in ciano quando le risorse sono presenti — fornendo all'utente una conferma visiva immediata prima di selezionare un'azione di aggiornamento.

---

## Sistema di snapshot (facoltativo)

Se si compila con `ENABLE_SNAPSHOT`, premendo il pulsante BOOT fisico (GPIO0) viene salvato uno screenshot grezzo sulla scheda SD. Questo è un ausilio per lo sviluppo e la diagnostica — funziona sia durante la visualizzazione del menu sia nelle schermate di avanzamento del flash.

```mermaid
flowchart TD
    CHK["snapshot_check()\ncalled each loop iteration"]
    GPIO{GPIO0 basso?}
    DEB1["vTaskDelay(50 ms) di debounce"]
    STILL{Ancora basso?}
    TAKE["snapshot_take()"]
    WAIT["Wait for GPIO0 release\n+ 50 ms debounce"]
    SKIP([Ritorna])

    CHK --> GPIO
    GPIO -- No --> SKIP
    GPIO -- Sì --> DEB1 --> STILL
    STILL -- No --> SKIP
    STILL -- Sì --> TAKE --> WAIT --> SKIP

    subgraph TAKE_DETAIL["Interni di snapshot_take()"]
        SD_MOUNT["sdcard_mount()"]
        FIND_N["snap_find_next_number()\nScans snap000.raw to snap999.raw"]
        GFX_BEGIN["gfx_snapshot_begin('/sdcard/snapNNN.raw')\nScrive l'intestazione: width(u32-LE) + height(u32-LE)\nPrecompila i byte rimanenti con zeri"]
        REDRAW["Ridisegno completo dello schermo\ndraw_menu() o draw_flashing_screen()\ndraw_progress() se a metà flash\nTutte le chiamate gfx_* scrivono anche tramite snap_write()"]
        GFX_END["gfx_snapshot_end() - chiude il file"]
    end

    TAKE --> SD_MOUNT --> FIND_N --> GFX_BEGIN --> REDRAW --> GFX_END
```

**Formato del file grezzo**: larghezza LE di 4 byte + altezza LE di 4 byte + `width × height × 2` byte di dati pixel RGB565 in ordine row-major (nessuna compressione; 480×320 = 300 KB per file).

---

## Sistema di logging di debug

`factory_log.h` fornisce un sistema di logging a due livelli con controlli indipendenti a tempo di compilazione e a tempo di esecuzione.

```mermaid
flowchart LR
    COMPILE{"ENABLE_FACTORY_DEBUG_LOG\nset in CMakeLists.txt"}
    LEVEL1["FACTORY_LOG_LEVEL = 1\nFACTORY_LOGD maps to ESP_LOGI\nsdkconfig ceiling raised to INFO"]
    LEVEL0["FACTORY_LOG_LEVEL = 0\nFACTORY_LOGD is a no-op\nsdkconfig.prod_log suppresses\nIDF startup banners"]
    RUNTIME["factory_log_silence_sd_stack() at runtime\nesp_log_level_set to NONE for:\nsdmmc / vfs_fat_sdmmc / sdmmc_periph\nsdmmc_req / sdmmc_common / fatfs\nsdspi / sd_diskio"]

    COMPILE -- ATTIVO --> LEVEL1 --> RUNTIME
    COMPILE -- DISATTIVO --> LEVEL0 --> RUNTIME
```

> `ESP_LOGW` e `ESP_LOGE` sono **sempre attivi** indipendentemente da `FACTORY_LOG_LEVEL`. Solo i log informativi/di avanzamento ordinari (`FACTORY_LOGD`) sono soggetti a filtro. La funzione di silenziamento dello stack SD viene sempre chiamata perché le build di debug alzano globalmente il limite di sdkconfig, rendendo di nuovo visibili i messaggi SD interni di IDF, mentre la factory app si occupa solo della propria logica.

---

## Relazioni tra i componenti

```mermaid
graph LR
    THIS["esp32s3_zx3d50ce02s_usrc_4832\n_factory_app_recovery\nmain.c + factory_log.h"]

    DISPLAY["Sottomodulo display\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_display\nst7796_i80.c + gfx.c"]

    INPUT["Sottomodulo input\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_input\nbuttons.c + encoder.c\ntouch.c + buzzer.c"]

    FLASH_TOOLS["Sottomodulo Flash Tools\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_flash_tools\nflash_all.py + flash_factory.py"]

    PARENT["Modulo genitore\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app\nsdcard.c + tutti i sottomoduli"]

    ESPIDF["API ESP-IDF\nesp_ota_ops\nesp_partition\nesp_flash\nesp_vfs_fat / sdmmc"]

    THIS -->|"renderizza tramite"| DISPLAY
    THIS -->|"legge l'input tramite"| INPUT
    THIS -->|"legge / scrive SD"| ESPIDF
    THIS -->|"gestisce le partizioni"| ESPIDF
    THIS -.->|"installato da"| FLASH_TOOLS
    THIS -->|"parte di"| PARENT
```

Vedi anche:
- [Sottomodulo Display](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) — driver ST7796 I80 e primitive di disegno GFX
- [Sottomodulo Input](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md) — driver di pulsanti, encoder, touch e buzzer
- [Strumenti di flash](esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools.md) — script Python per flashare la partizione factory sul dispositivo

---

## Riferimento delle funzioni principali

| Funzione | File | Descrizione |
|---|---|---|
| `app_main()` | `main.c` | Punto di ingresso del recupero; init completo dell'hardware + event loop |
| `restore_otadata_from_backup()` | `main.c` | Ripristina la tabella OTA dal backup in flash; prima chiamata in `app_main` |
| `boot_partition(label)` | `main.c` | Imposta la destinazione di boot OTA tramite etichetta e lancia `esp_restart()` |
| `action_boot_partition(label)` | `main.c` | Wrapper dell'interfaccia: mostra il messaggio di stato, chiama `boot_partition()` |
| `action_sd_update(label)` | `main.c` | Flusso completo di flash SD → OTA per le partizioni dell'applicazione |
| `action_sd_update_res()` | `main.c` | Flusso completo di flash SD → scrittura diretta per la partizione dati `ui_resources` |
| `probe_sd_files()` | `main.c` | Monta SD, verifica la presenza di `esp3dfw.bin` / `ui_resources.bin`, smonta |
| `draw_menu()` | `main.c` | Ridisegno completo dello schermo: intestazione + informazioni sulla partizione + voci + piè di pagina + barra dei pulsanti |
| `draw_menu_item(index)` | `main.c` | Disegna una riga del menu con eventuale riquadro di evidenziazione della selezione |
| `draw_header()` | `main.c` | Pulisce lo schermo, disegna il bordo doppio, la stringa del titolo e il separatore |
| `draw_footer_zone()` | `main.c` | Mostra il messaggio di stato o il testo predefinito "Power off to cancel" |
| `draw_sd_indicators()` | `main.c` | Mostra le etichette `FW` (verde) / `RES` (ciano) in base allo stato del rilevamento SD |
| `draw_button_hints()` | `main.c` | Mostra 3 cerchi di pulsanti virtuali con icone e linea di separazione |
| `draw_button_hint_at(cx,cy,btn,color)` | `main.c` | Disegna un cerchio di pulsante + icona alle coordinate del centro indicate |
| `draw_button_hint_pressed(btn)` | `main.c` | Ricolora brevemente un pulsante virtuale per il feedback della pressione |
| `draw_progress(percent)` | `main.c` | Aggiorna la barra di avanzamento durante le operazioni di flash |
| `draw_result(ok, msg)` | `main.c` | Mostra il risultato di successo o di errore dopo un'operazione di flash |
| `draw_flashing_screen()` | `main.c` | Mostra l'avviso a schermo intero "Flashing... Do NOT power off!" |
| `menu_move(direction)` | `main.c` | Sposta la selezione di ±1 con ritorno a capo; azzera lo stato |
| `menu_select(index)` | `main.c` | Imposta l'indice di selezione, azzera lo stato, ridisegna le righe interessate |
| `dispatch_button(btn)` | `main.c` | Mappa BTN_1→su, BTN_2→giù, BTN_3→esegui; punto di smistamento unico |
| `execute_selected_action()` | `main.c` | Esegue l'azione della voce di menu attualmente evidenziata |
| `touch_hint_hit_test(x, y)` | `main.c` | Converte le coordinate touch nei pulsanti virtuali BTN_1/2/3 o in BTN_NONE |
| `show_status(msg, color)` | `main.c` | Memorizza e mostra un messaggio di stato nella zona del piè di pagina |
| `clear_status()` | `main.c` | Azzera il messaggio di stato; il piè di pagina torna a "Power off to cancel" |
| `snapshot_take()` | `main.c` | Salva uno screenshot RGB565 grezzo su SD (`#ifdef ENABLE_SNAPSHOT`) |
| `snapshot_check()` | `main.c` | Polling non bloccante di GPIO0; provoca `snapshot_take()` alla pressione |
| `snap_find_next_number()` | `main.c` | Cerca su SD il nome file `snapNNN.raw` disponibile successivo |
| `factory_log_silence_sd_stack()` | `factory_log.h` | Silenzia i tag di log SD/FAT di ESP-IDF a runtime tramite `esp_log_level_set` |

## Trigger del punto di ingresso

A differenza delle schede con un pulsante fisico di boot-hold (ad es. `pibot_pendant_v1_0` con il suo hook del bootloader personalizzato), questa scheda **non ha un bootloader personalizzato**. L'accesso alla partizione di recovery è innescato esclusivamente dal **comando `[ESP444]FACTORY` del firmware principale** (`esp444.cpp`), che:

1. Esegue il backup delle voci correnti della tabella delle partizioni OTA nella flash all'indirizzo `0xB000`
2. Chiama `esp_ota_set_boot_partition()` puntando alla partizione factory
3. Riavvia il dispositivo

All'avvio successivo, il bootloader ESP-IDF carica l'app factory e `app_main()` ripristina il backup della tabella OTA prima di mostrare il menu di recovery. Un ciclo di spegnimento e riaccensione dalla recovery riporta quindi il dispositivo al suo slot di firmware originale senza alcuna ulteriore azione da parte dell'utente.
