---
title: "esp32s3_8048_touch_lcd_7_factory"
---

# esp32s3_8048_touch_lcd_7_factory

Il modulo `esp32s3_8048_touch_lcd_7_factory` è l'**applicazione della partizione factory/recovery** per la scheda ESP32-S3 8048 Touch LCD 7", una scheda con display RGB parallelo da 7 pollici 800×480 e touchscreen capacitivo Goodix GT911. Esegue come applicazione C ESP-IDF indipendente e autonoma, senza dipendenza da LVGL, occupando lo slot OTA `factory` nella flash e fornendo un menu di recovery navigabile con il touch.

L'applicazione di recovery viene avviata esclusivamente tramite un **trigger software** del firmware principale (comando `[ESP444]FACTORY`). Questa scheda non ha un pulsante fisico, quindi non esiste un hook personalizzato nel bootloader. Il firmware principale esegue il backup di `otadata` prima di cambiare partizione e l'applicazione factory lo ripristina all'avvio.

Le sue quattro responsabilità principali sono:

1. **Ripristino dello stato di boot OTA** — recupera il backup di `otadata` scritto dal firmware principale prima che passasse alla partizione factory.
2. **Selezione della partizione di boot** — consente all'operatore di cambiare lo slot OTA attivo (`app0` / `app1`) e di riavviare.
3. **Flash del firmware** — trasferisce `esp3dfw.bin` dalla scheda SD a `app0` o `app1` usando l'API OTA di ESP-IDF.
4. **Flash delle risorse dell'interfaccia** — cancella e scrive `ui_resources.bin` dalla scheda SD nella partizione dati `ui_resources`.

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
   - 4.7 [Sottosistema snapshot (facoltativo)](#47-sottosistema-snapshot-facoltativo)
5. [Livello grafico (`gfx.c`)](#5-livello-grafico-gfxc)
6. [Driver periferici](#6-driver-periferici)
   - 6.1 [Touch — GT911 (I2C)](#61-touch--gt911-i2c)
   - 6.2 [Scheda SD (SPI)](#62-scheda-sd-spi)
   - 6.3 [Pulsanti](#63-pulsanti)
   - 6.4 [Buzzer](#64-buzzer)
   - 6.5 [Encoder rotativo](#65-encoder-rotativo)
   - 6.6 [Gate di logging (`factory_log.h`)](#66-gate-di-logging-factory_logh)
7. [Integrazione dell'expander IO CH422G](#7-integrazione-dellexpander-io-ch422g)
8. [Sistema di build (`build_scripts/`)](#8-sistema-di-build-build_scripts)
9. [Mappa della flash e layout OTA](#9-mappa-del-flash-e-layout-ota)
10. [Diagrammi del flusso di dati](#10-diagrammi-del-flusso-di-dati)
11. [Moduli correlati](#11-moduli-correlati)

---

## 1. Posizione del modulo nel sistema

Questo modulo è un **figlio** del target della scheda `esp32s3_8048_touch_lcd_7` e uno dei tre sotto-moduli che costituiscono il pacchetto completo della scheda:

```mermaid
graph TD
    esp32s3_8048_touch_lcd_7["esp32s3_8048_touch_lcd_7<br/>(radice della scheda)"]
    esp32s3_8048_touch_lcd_7_factory["esp32s3_8048_touch_lcd_7_factory<br/>(questo modulo - Factory/main/)"]
    esp32s3_8048_touch_lcd_7_bsp["esp32s3_8048_touch_lcd_7_bsp<br/>(components/bsp/)"]
    esp32s3_8048_touch_lcd_7_build["esp32s3_8048_touch_lcd_7_build_scripts<br/>(build_scripts/)"]

    esp32s3_8048_touch_lcd_7 --> esp32s3_8048_touch_lcd_7_factory
    esp32s3_8048_touch_lcd_7 --> esp32s3_8048_touch_lcd_7_bsp
    esp32s3_8048_touch_lcd_7 --> esp32s3_8048_touch_lcd_7_build
```

L'app factory è **separata dal firmware principale**. Risiede nella partizione OTA `factory` dell'ESP32-S3 e vi si accede solo tramite il trigger software `[ESP444]FACTORY` emesso dal firmware principale (vedi `esp444.cpp`). Non c'è un hook di bootloader personalizzato su questa scheda — la scheda non ha alcun pulsante fisico da tenere premuto durante l'accensione, quindi `ENABLE_CUSTOM_BOOT_LOADER` è `OFF` in `CMakeLists.txt`.

In contrasto con le schede che **hanno** un hook di bootloader personalizzato (ad es. `pibot_pendant_v1_0`, `ESP32_S3_WROOM_CAM`), dove l'utente può tenere premuto un pulsante fisico all'accensione per accedere al recovery — vedi [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md).

---

## 2. Contesto hardware

| Caratteristica | Valore |
|---------|-------|
| SoC | ESP32-S3 (dual core Xtensa LX7, 240 MHz) |
| Pannello del display | Compatibile ST7262, 800×480, parallelo RGB565 a 16 bit, 7 pollici |
| Canvas logico | **800×480 orizzontale** (nativo, nessuna rotazione nell'app factory) |
| IC touch | Goodix GT911 (capacitivo, I2C a 0x5D o 0x14) |
| Espansore IO | CH422G (I2C, stesso bus del GT911) — CS della scheda SD e retroilluminazione |
| Pulsanti fisici | **Nessuno** — `BUTTON_1/2/3_PIN` tutti `GPIO_NUM_NC` |
| Encoder rotativo | **Nessuno** — `ENCODER_A/B_PIN` tutti `GPIO_NUM_NC` |
| Buzzer | **Nessuno** — `BUZZER_PIN` è `GPIO_NUM_NC` |
| CS della scheda SD | **Non un GPIO diretto** — attivato tramite CH422G EXIO3 |
| PSRAM | Sì (usata solo dai buffer LVGL del firmware principale, non dall'app factory) |

L'app factory usa il pannello nella **orientazione nativa 800×480 orizzontale** — non sono impostati i flag `swap_xy` / `mirror` e non è necessaria alcuna separazione tra risoluzione fisica e logica. Questo differisce da alcune schede sorelle (ad es. `esp32s3_bzm_tft35_gt911`) che sono montate ruotate nell'involucro della pulsantiera.

> **Nota sulla segnalazione delle coordinate GT911:** il GT911 di questa scheda segnala autonomamente valori `x_max` / `y_max` che **non** corrispondono alla risoluzione fisica del pannello 800×480. Le coordinate grezze devono essere riscalate usando `touch_gt911_get_x_max()` / `touch_gt911_get_y_max()` — un passaggio che i flag interni del driver condiviso `touch_gt911` non gestiscono automaticamente. Vedi §6.1 per i dettagli.

---

## 3. Architettura dei moduli

```mermaid
graph TB
    subgraph Factory["Applicazione Factory - Factory/main/"]
        main["main.c<br/>(app_main, menu, azioni)"]
        gfx["gfx.c<br/>(disegno dei pixel, istantanea)"]
        touch["touch.c<br/>(wrapper di polling GT911)"]
        sdcard["sdcard.c<br/>(montaggio/smontaggio SPI)"]
        buttons["buttons.c<br/>(debounce GPIO, no-op su NC)"]
        buzzer["buzzer.c<br/>(beep bit-bang, no-op su NC)"]
        encoder["encoder.c<br/>(quadratura PCNT, no-op su NC)"]
        flog["factory_log.h<br/>(gate del log in fase di compilazione)"]
    end

    subgraph SharedHW["Driver hardware condivisi"]
        gt911["touch_gt911<br/>(hardware/common/drivers/)"]
        bus_i2c["bus_i2c<br/>(hardware/common/drivers/)"]
        ch422g["io_ch422g<br/>(hardware/common/drivers/)"]
        st7262_drv["st7262<br/>(Factory/main/st7262.c)"]
        font["font12x24<br/>(Factory/main/)"]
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
    main --> ch422g

    touch --> gt911
    touch --> bus_i2c
    gfx --> st7262_drv
    gfx --> font
    ch422g --> bus_i2c

    gt911 --> bus_i2c
    sdcard --> fat
    encoder --> pcnt
    st7262_drv --> lcd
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
    C --> D["st7262_init()"]
    D --> E{Inizializzazione OK?}
    E -- No --> ABORT["abort()  (prima un delay di 200ms per svuotare la UART)"]
    E -- Sì --> F["st7262_backlight(true) + gfx_init()"]
    F --> G["buttons_init()  (nessuna operazione: tutti i pin NC)"]
    G --> H["encoder_init()  (nessuna Operazione: tutti i pin NC)"]
    H --> I["touch_init()  ← inizializza il bus I2C"]
    I --> J["io_ch422g_configure()  ← usa lo stesso bus I2C"]
    J --> K["buzzer_init()  (nessuna Operazione: pin NC)"]
    K --> L["Rileva le partizioni (has_app1?)"]
    L --> M["Crea le voci del menu"]
    M --> N["probe_sd_files()"]
    N --> O["draw_menu()"]
    O --> P{ENABLE_SNAPSHOT?}
    P -- Sì --> Q["gpio_config GPIO0 (pulsante BOOT)"]
    P -- No --> R
    Q --> R["Loop principale degli eventi"]
```

**Vincolo di ordine critico:** `touch_init()` inizializza il bus I2C condiviso (`bus_i2c_init()`) come effetto collaterale. `io_ch422g_configure()` **deve seguire** `touch_init()` — usa lo stesso bus I2C e fallirà se viene chiamato prima che il bus sia attivo. Analogamente, `probe_sd_files()` deve seguire `io_ch422g_configure()`, che porta permanentemente il CS della scheda SD a livello basso tramite CH422G EXIO3.

### 4.2 Ripristino del backup OTA

Il firmware principale (vedi `esp444.cpp`) scrive un backup delle due voci di dati OTA in un settore riservato di 4 KB **prima** di cambiare la partizione di boot in `factory`. Questo backup si trova a `OTADATA_BACKUP_OFFSET = 0xB000`, in una posizione sicura tra la fine del bootloader e la tabella delle partizioni a `0xC000`. Una parola magica a 32 bit (`0xAA55AA55`) a `+0x40` all'interno del settore di backup contrassegna un backup valido.

`restore_otadata_from_backup()` viene eseguito all'inizio assoluto di `app_main()`, prima di qualsiasi inizializzazione del display o delle periferiche. L'algoritmo è:

```mermaid
flowchart TD
    R1["Leggi magic a 0xB000 + 0x40"] --> R2{magic == 0xAA55AA55?}
    R2 -- No --> R_SKIP["Restituisci false (nessun backup)"]
    R2 -- Sì --> R3["Leggi 2 voci OTA da 32 byte<br/>da 0xB000"]
    R3 --> R4{Entrambe le voci composte solo da 0xFF?}
    R4 -- Sì --> CLEAR["goto clear_backup"]
    R4 -- No --> R5["Cancella i settori OTADATA<br/>(0x10000 + 0x11000, 4 KB ciascuno)"]
    R5 --> R6["Riscrivi le voci non vuote<br/>in OTADATA"]
    R6 --> CLEAR
    CLEAR["Cancella il settore di backup 0xB000<br/>(impedisce un doppio ripristino al successivo avvio)"]
    CLEAR --> DONE["Restituisce true"]
```

> **`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` richiesto:** `esp_flash_erase_region(NULL, 0xB000, …)` punta a un indirizzo inferiore alla prima partizione ESP-IDF. La configurazione predefinita di ESP-IDF (`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`) la rifiuta. Lo `sdkconfig` della factory deve impostare `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`. Questo è intenzionale: l'app factory è uno strumento di recupero privilegiato con accesso diretto alla flash.

Vedi [factory_update_actions_otadata.md](factory_update_actions_otadata.md) per la progettazione cross-board di questo meccanismo.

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

| Azione | Etichetta | Descrizione |
|--------|-------|-------------|
| `MENU_ACTION_BOOT_APP0` | "Boot app0" | Imposta la partizione di boot su `app0` e riavvia |
| `MENU_ACTION_BOOT_APP1` | "Boot app1" | Imposta la partizione di boot su `app1` e riavvia (solo se `app1` esiste) |
| `MENU_ACTION_SD_UPDATE_APP0` | "SD -> app0" | Flasha `esp3dfw.bin` dalla scheda SD su `app0` |
| `MENU_ACTION_SD_UPDATE_APP1` | "SD -> app1" | Flasha `esp3dfw.bin` dalla scheda SD su `app1` (solo se `app1` esiste) |
| `MENU_ACTION_SD_UPDATE_RES` | "SD -> resources" | Flasha `ui_resources.bin` dalla scheda SD nella partizione `ui_resources` |

La scheda SD viene rilevata all'avvio (`probe_sd_files()`) e rilevata di nuovo dopo ogni operazione di flash non riuscita. Le etichette indicatrici SD **FW** (verde) e **RES** (ciano) appaiono nell'area dell'intestazione quando il file `.bin` corrispondente viene rilevato sulla scheda.

Funzioni di navigazione del menu:

- `menu_select(index)` — sposta l'evidenziazione della selezione, ridisegna gli elementi precedente e nuovo, cancella eventuali messaggi di stato attivi.
- `menu_move(direction)` — esegue l'aritmetica modulare (`+1` / `-1`), chiama `menu_select`.
- `execute_selected_action()` — esegue l'azione attualmente evidenziata.
- `show_status(msg, color)` — mostra un messaggio di stato temporaneo nella zona del footer.
- `clear_status()` — cancella lo stato e ripristina "Power off to cancel".

Layout dello schermo sul canvas orizzontale 800×480:

```
┌──────────────────────────────────────────────────────────────────────┐  y=0
│             "Recovery vX.Y"          (title, centered)               │  y=13
│  ─────────────────────────────────────────────────────────────────── │  y=40
│  Active: app0                                          SD: FW RES    │  y=45/68
│  ─────────────────────────────────────────────────────────────────── │  y=88
│  [ Boot app0                                                        ] │  y=94
│  [ Boot app1                                                        ] │  y=128
│  [ SD -> app0                                                       ] │  y=162
│  [ SD -> app1                                                       ] │  y=196
│  [ SD -> resources                                                  ] │  y=230
│                  ...                                                  │
│  ─────────────────────────────────────────────────────────────────── │  STATUS_Y-7
│                    Power off to cancel                                │  STATUS_Y
│  ══════════════════════════════════════════════════════════════════ │  BTN_HINT_BASE_Y
│            ↑                  ↓                  ✓                   │  BTN_HINT_CY
└──────────────────────────────────────────────────────────────────────┘  y=479
```

Costanti di layout (canvas orizzontale 800×480, font12x24):

| Costante | Valore | Ruolo |
|----------|-------|------|
| `MENU_START_Y` | 94 | Y del primo elemento del menu |
| `MENU_ITEM_H` | 34 | Altezza per riga di elemento |
| `MENU_PAD_X` | 20 | Padding orizzontale dal bordo |
| `FONT_WIDTH` | 12 | Larghezza della colonna dei glifi (font12x24) |
| `FONT_HEIGHT` | 24 | Altezza della riga dei glifi (font12x24) |
| `BTN_CIRCLE_R` | 30 | Raggio dell'icona del pulsante virtuale |
| `BTN_HINT_H` | 69 | Altezza della barra dei pulsanti virtuali (2×30+9) |
| `BTN_HINT_CX1` | `SCREEN_WIDTH/2 − 100` = 300 | X del centro del pulsante ↑ |
| `BTN_HINT_CX2` | `SCREEN_WIDTH/2` = 400 | X del centro del pulsante ↓ |
| `BTN_HINT_CX3` | `SCREEN_WIDTH/2 + 100` = 500 | X del centro del pulsante ✓ |

### 4.4 Navigazione touch

Tutti i pin di ingresso fisici sono `GPIO_NUM_NC`: la navigazione è esclusivamente basata sul touch. Nella parte inferiore dello schermo vengono disegnate tre **regioni di pulsanti virtuali** sotto forma di icone con contorno circolare. I bersagli touch effettivi sono definiti dai punti medi tra i centri delle icone:

```
boundary_1_2 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2 = (300 + 400) / 2 = 350
boundary_2_3 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2 = (400 + 500) / 2 = 450

x < 350         → BTN_1 (↑ Up)
350 ≤ x < 450   → BTN_2 (↓ Down)
x ≥ 450         → BTN_3 (✓ OK)
y < BTN_HINT_BASE_Y → BTN_NONE (above button bar)
```

Usare i limiti nei punti medi anziché i terzi uguali della larghezza dello schermo di 800 px è essenziale: le icone sono raggruppate all'interno di una banda di 200 px al centro dello schermo. Colonne a terzi uguali (0–267, 267–534, 534–800) mapperebbero sia BTN_1 (x=300) sia BTN_3 (x=500) sulla stessa colonna centrale.

L'input touch nel loop principale usa il rilevamento del fronte (flag `touch_was_pressed`) per attivarsi solo sul fronte di salita di una pressione:

```mermaid
sequenceDiagram
    participant ML as Ciclo principale
    participant Touch as touch_read()
    participant HitTest as touch_hint_hit_test()
    participant GFX as gfx / buzzer
    participant Dispatch as dispatch_button()

    ML->>Touch: poll (non bloccante)
    Touch-->>ML: pressed=true, x, y (nuovo fronte di pressione)
    ML->>HitTest: hit test (x, y)
    HitTest-->>ML: vbtn (BTN_1/2/3)
    ML->>GFX: draw_button_hint_pressed(vbtn)  [viola]
    ML->>GFX: buzzer_beep_short()  [no-op: pin NC]
    ML->>ML: vTaskDelay 80 ms
    ML->>GFX: draw_button_hints()  [ripristina i colori normali]
    ML->>Dispatch: dispatch_button(vbtn)
```

`dispatch_button()` è il gestore unificato unico per gli input sia fisici sia virtuali:

| Pulsante | Azione |
|--------|--------|
| `BTN_1` | `menu_move(-1)` — scorri verso l'alto |
| `BTN_2` | `menu_move(+1)` — scorri verso il basso |
| `BTN_3` | `execute_selected_action()` — conferma |

L'encoder viene anche interrogato a ogni iterazione del loop: rotazione in senso orario (CW) → `menu_move(-1)`, in senso antiorario (CCW) → `menu_move(+1)`. Su questa scheda l'encoder è NC, quindi `encoder_read()` restituisce sempre 0.

### 4.5 Azione di flash del firmware

`action_sd_update(target_label)` flasha `esp3dfw.bin` dalla scheda SD alla partizione OTA indicata usando la normale API OTA di ESP-IDF:

```mermaid
flowchart TD
    A["action_sd_update(label)"] --> B["esp_partition_find_first → target_part"]
    B --> C{Trovata?}
    C -- No --> ERR1["show_status: Partition not found!"]
    C -- Sì --> D["sdcard_mount()"]
    D --> E{OK?}
    E -- No --> ERR2["show_status: No SD card!"]
    E -- Sì --> F["fopen(FW_FILENAME = /sdcard/esp3dfw.bin)"]
    F --> G{Il file esiste?}
    G -- No --> ERR3["show_status: No esp3dfw.bin on SD!"]
    G -- Sì --> H["fseek SEEK_END → fw_size, valida"]
    H --> I{0 < size ≤ part.size?}
    I -- No --> ERR4["show_status: Dimensione firmware non valida!"]
    I -- Sì --> J["draw_flashing_screen()<br/>s_flash_title = 'Flashing firmware...'"]
    J --> K["esp_ota_begin(update_part, fw_size, &handle)"]
    K --> L{OK?}
    L -- No --> ERR5["show_status: avvio OTA non riuscito!"]
    L -- Sì --> M["Ciclo lettura+scrittura (buf[1024] sullo stack)<br/>draw_progress() a ogni variazione di %"]
    M --> N{Tutti i chunk OK?}
    N -- Errore --> FAIL["ok=false, break"]
    N -- Completato --> O["esp_ota_end(handle)"]
    O --> P["esp_ota_set_boot_partition(update_part)"]
    P --> Q["rinomina esp3dfw.bin → esp3dfw.ok"]
    Q --> R["sdcard_unmount()"]
    R --> S["draw_result(true, 'Success! Rebooting...')"]
    S --> T["vTaskDelay 2 s → esp_restart()"]
    FAIL --> U["esp_ota_abort(handle)<br/>rinomina → esp3dfw.bad<br/>sdcard_unmount()<br/>vTaskDelay 3 s<br/>probe_sd_files() + draw_menu()"]
```

### 4.6 Azione di flash delle risorse

`action_sd_update_res()` scrive `ui_resources.bin` dalla scheda SD nella partizione dati `ui_resources`. Usa `esp_partition_erase_range` + `esp_partition_write` (API diretta delle partizioni) — non l'API OTA — poiché `ui_resources` è una partizione dati grezza, non uno slot di app OTA.

Un header di build di 16 byte (`"ESP3"` + stringa di variante di 12 caratteri), generato da `generate_resources.py`, viene letto e registrato nei log prima del flash. Questo consente di rilevare in anticipo le discrepanze di variante (tipo di firmware o transport errato). Il flash prosegue comunque — ci si aspetta che l'operatore verifichi il binario prima di procedere.

Dopo il flash, il file viene rinominato in `ui_resources.ok` (successo) o `ui_resources.bad` (errore), in linea con la convenzione del flash del firmware.

### 4.7 Sottosistema snapshot (facoltativo)

Quando `ENABLE_SNAPSHOT` è definito a tempo di compilazione, premendo `GPIO0` (il pulsante BOOT dell'ESP32-S3, sempre fisicamente presente sul modulo di sviluppo) si avvia una cattura completa dello schermo su scheda SD.

```mermaid
flowchart TD
    A["snapshot_check()"] --> B{GPIO0 basso?}
    B -- No --> SKIP["return immediatamente (non bloccante)"]
    B -- Sì --> C["vTaskDelay 50 ms debounce"]
    C --> D{Ancora basso?}
    D -- No --> SKIP
    D -- Sì --> E["snapshot_take()"]
    E --> F["sdcard_mount()"]
    F --> G["snap_find_next_number()<br/>(scansiona snap000..snap999.raw su SD)"]
    G --> H["gfx_snapshot_begin(snapNNN.raw)"]
    H --> I{s_snap_in_flash?}
    I -- Sì --> J["draw_flashing_screen() + draw_progress(s_flash_last_percent)"]
    I -- No --> K["draw_menu() + show_status() se attivo"]
    J --> L["gfx_snapshot_end()"]
    K --> L
    L --> M["s_snapshot_count++"]
    M --> N["Attendere il rilascio di GPIO0 + debounce di 50 ms"]
```

`snapshot_check()` viene chiamata:
- Una volta per ogni iterazione del loop principale (stato del menu)
- Una volta all'inizio di ogni azione di flash (prima del loop di avanzamento)
- Una volta per ogni percentuale di avanzamento modificata all'interno del loop di flash (`s_snap_in_flash = true`)
- Una volta dopo `draw_result()` (stato finale)

Il formato del file raw è identico su tutte le schede che supportano questa funzione:

```
Offset    Size    Content
0x0000    4       SCREEN_WIDTH  (uint32_t, little-endian)
0x0004    4       SCREEN_HEIGHT (uint32_t, little-endian)
0x0008    W×H×2  RGB565 pixels, row-major, native endian
```

Per questa scheda: `8 + 800 × 480 × 2 = 768 008` byte per snapshot.

> Converti i file `.raw` in PNG usando `tools/images_converter/raw2png.py`. Lo strumento complementare `snap2png.py` usato dalle schede affini (`esp32s3_8048s070c`, `pibot_pendant_v1_0`) non è attualmente incluso nella directory `Factory/tools/` di questa scheda, ma accetta lo stesso formato di file.

---

## 5. Livello grafico (`gfx.c`)

Il livello GFX è un'API di disegno leggera e senza stato che opera su un singolo buffer statico `uint16_t line_buf[SCREEN_WIDTH]` (1600 byte a larghezza 800 px). Il disegno viene eseguito riga per riga per ridurre al minimo l'uso dello stack e dell'heap sull'ESP32-S3 con memoria limitata. Non esiste un framebuffer in memoria.

```mermaid
graph LR
    caller["main.c<br/>funzioni draw_*"]
    gfx_api["API di gfx.c<br/>gfx_clear, gfx_hline, gfx_vline,<br/>gfx_rect, gfx_fill_rect,<br/>gfx_draw_char, gfx_draw_string"]
    gfx_flush_int["gfx_flush()  wrapper interno"]
    st7262_flush["st7262_flush()<br/>(parallelo RGB → pannello)"]
    snap_write["snap_write()<br/>(scrittura dei pixel su scheda SD)"]

    caller --> gfx_api
    gfx_api --> gfx_flush_int
    gfx_flush_int --> st7262_flush
    gfx_flush_int -.->|"Solo ENABLE_SNAPSHOT<br/>(s_snap_file != NULL)"| snap_write
```

Tutti i dati dei pixel sono scambiati a livello di byte prima della trasmissione (l'interfaccia parallela RGB si aspetta RGB565 big-endian). `snap_write()` riporta i byte allo RGB565 nativo quando scrive nel file snapshot sulla scheda SD, posizionandosi sull'offset di file corretto per ogni riga.

**Riepilogo dell'API GFX:**

| Funzione | Descrizione |
|----------|-------------|
| `gfx_init()` | Nessuna operazione (hook riservato — lo snapshot è su richiesta) |
| `gfx_clear(color)` | Riempe l'intero schermo con un colore, riga per riga |
| `gfx_hline(x, y, w, color)` | Linea orizzontale, ritagliata ai limiti dello schermo |
| `gfx_vline(x, y, h, color)` | Linea verticale (flush a singolo pixel per riga) |
| `gfx_rect(x, y, w, h, color)` | Rettangolo del solo contorno (quattro chiamate a h/vline) |
| `gfx_fill_rect(x, y, w, h, color)` | Rettangolo pieno, una riga per volta |
| `gfx_draw_char(x, y, c, fg, bg)` | Glifo bitmap 12×24 da `font12x24` |
| `gfx_draw_string(x, y, str, fg, bg)` | Stringa tramite ripetute chiamate a `gfx_draw_char`; si ferma al bordo dello schermo |
| `gfx_snapshot_begin(filepath)` | Apre il file `.raw`, scrive l'header di 8 byte, lo pre-riempie di nero |
| `gfx_snapshot_end()` | Esegue il flush e chiude il file dello snapshot |
| `gfx_snapshot_is_capturing()` | Restituisce `true` finché una cattura è in corso |

Le icone di supporto disegnate dal sistema dei menu (contorni di cerchio, frecce verso l'alto e verso il basso, spunta) sono tutte composte da chiamate a `gfx_hline`, scalate per il raggio del cerchio di 30 px sulla tela 800×480.

---

## 6. Driver periferici

### 6.1 Touch — GT911 (I2C)

`touch.c` è un wrapper leggero sul componente condiviso `hardware/common/drivers/touch_gt911` — lo stesso driver usato dal BSP del firmware principale. Qui non avviene alcuna ri-implementazione; il driver condiviso gestisce la comunicazione I2C e applica internamente i flag `swap_xy` / `invert_x` / `invert_y` presenti in `hw_config.h`.

```c
typedef struct {
    bool    pressed;
    int16_t x;      /* display pixel column, 0..SCREEN_WIDTH-1 */
    int16_t y;      /* display pixel row, 0..SCREEN_HEIGHT-1   */
} touch_point_t;
```

**Il ridimensionamento delle coordinate è esplicito e obbligatorio su questa scheda.** Il GT911 dichiara autonomamente valori `x_max` / `y_max` che non corrispondono alla risoluzione fisica del pannello 800×480 (~468×253 misurata su hardware reale). `touch_read()` applica:

```c
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

Questo mappa le coordinate grezze del GT911 all'intera tela logica 800×480. Il BSP (`board_init.c`) applica lo stesso ridimensionamento nella sua `touch_read_cb`. Su schede sorelle che usano lo stesso driver GT911 con una configurazione hardware corretta (ad es. `esp32s3_4827s043c`), questo passaggio non è necessario.

`touch_init()` avvia il bus I2C come effetto collaterale (`bus_i2c_init()` con `TOUCH_I2C_PORT_IDX`, `TOUCH_I2C_SDA_PIN=8`, `TOUCH_I2C_SCL_PIN=9`, `TOUCH_I2C_FREQ_HZ=400000`). L'espanditore IO CH422G usa questo stesso bus I2C, ed è per questo che `io_ch422g_configure()` deve essere chiamato **dopo** `touch_init()`.

### 6.2 Scheda SD (SPI)

`sdcard.c` monta la scheda SD tramite `esp_vfs_fat_sdspi_mount()` in `/sdcard` usando `SPI2_HOST`.

**SD_CS non è un GPIO diretto su questa scheda.** `hw_config.h` definisce `SD_CS = GPIO_NUM_NC` — l'host SPI non pilota un pin CS. Anziché questo, l'espanditore IO CH422G mantiene permanentemente il CS della scheda SD a livello basso tramite EXIO3 (inizializzato una volta da `io_ch422g_configure()` in `app_main`). Poiché non c'è nessun altro dispositivo su questo bus SPI, la commutazione del CS per ogni transazione è inutile.

Il bus SPI **non viene mai liberato** dopo `sdcard_unmount()` per evitare interferenze con il bus RGB parallelo del display sullo stesso sottosistema ESP32-S3. Il flag `spi_bus_inited` protegge l'inizializzazione della prima volta.

File attesi nella radice della scheda SD:

| Nome file | Ruolo | Rinomina dopo il flash |
|----------|------|-------------------|
| `esp3dfw.bin` | Binario principale del firmware | → `esp3dfw.ok` (successo) / `esp3dfw.bad` (fallimento) |
| `ui_resources.bin` | Immagine della partizione delle risorse dell'interfaccia | → `ui_resources.ok` / `ui_resources.bad` |

### 6.3 Pulsanti

`buttons.c` implementa il polling dei GPIO con debounce di 50 ms. Su questa scheda tutti e tre i pin dei pulsanti (`BUTTON_1_PIN`, `BUTTON_2_PIN`, `BUTTON_3_PIN`) sono `GPIO_NUM_NC`. `buttons_init()` calcola un `pin_mask` nullo tramite l'helper interno `pin_bit()` (che restituisce 0 per i pin non validi tramite `GPIO_IS_VALID_GPIO()`) e salta completamente `gpio_config()`. `button_wait_press(timeout_ms)` restituisce sempre `BTN_NONE` al timeout.

### 6.4 Buzzer

`buzzer.c` utilizza la generazione bit-bang di un'onda quadra a 2700 Hz per una durata di 40 ms per produrre un clic breve tramite `buzzer_beep_short()`. Su questa scheda `BUZZER_PIN == GPIO_NUM_NC`; sia `buzzer_init()` sia `buzzer_beep_short()` restituiscono immediatamente dopo il controllo `GPIO_IS_VALID_GPIO()`. I punti di chiamata in `main.c` (feedback della pressione touch) **non** sono condizionali — restano corretti indipendentemente dalle capacità della scheda.

### 6.5 Encoder rotativo

`encoder.c` utilizza la periferica PCNT dell'ESP32-S3 per la decodifica in quadratura (4 impulsi/scatto, filtro glitch da 1000 ns). `encoder_init()` verifica `GPIO_IS_VALID_GPIO()` per `ENCODER_A_PIN` e `ENCODER_B_PIN` — entrambi `GPIO_NUM_NC` — e restituisce `ESP_OK` immediatamente senza toccare PCNT. `encoder_read()` restituisce `0` finché `s_initialized == false`. Il loop principale esegue il polling ogni ~100 ms (governato da `button_wait_press(100)`) ma non riceve alcun evento su questa scheda.

### 6.6 Gate di logging (`factory_log.h`)

L'app factory usa un gate di logging in fase di compilazione, indipendente dal livello di log principale di sdkconfig:

```c
#if FACTORY_LOG_LEVEL
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`FACTORY_LOG_LEVEL` viene impostato da `ENABLE_FACTORY_DEBUG_LOG` in `Factory/CMakeLists.txt`. Gli avvisi (`ESP_LOGW`) e gli errori (`ESP_LOGE`) sono sempre attivi.

`factory_log_silence_sd_stack()` — la prima chiamata in `app_main()` — sopprime i log di runtime di `sdmmc`, `vfs_fat_sdmmc`, `sdspi`, `fatfs` e dei tag ESP-IDF correlati tramite `esp_log_level_set()`. I messaggi IDF del boot iniziale (emessi prima di `app_main()`) vengono silenziati separatamente dall'overlay `sdkconfig` di produzione applicato da `cmake/targets.cmake` quando `ENABLE_FACTORY_DEBUG_LOG` è OFF.

---

## 7. Integrazione dell'expander IO CH422G

Il CH422G è un expander IO I2C che fornisce il chip-select della scheda SD e il controllo della retroilluminazione del display su questa scheda. L'app di factory lo inizializza una sola volta in `app_main()`, subito dopo che `touch_init()` ha avviato il bus I2C:

```c
io_ch422g_config_t ch422g_cfg = {
    .i2c_port      = TOUCH_I2C_PORT_IDX,
    .i2c_clk_speed = TOUCH_I2C_FREQ_HZ,
    .initial_output = CH422G_INITIAL_OUTPUT,  /* = 0x2E & ~(1 << 3) */
};
io_ch422g_configure(&ch422g_cfg);
```

Il valore `initial_output` `0x2E & ~(1 << 3)` è lo stesso valore usato dal `board_init.c` del firmware principale. **Questi due valori devono restare identici**: usare un valore diverso nell'applicazione factory potrebbe lasciare il CH422G in uno stato che il firmware principale non si aspetta dopo il riavvio dell'applicazione factory, con il rischio di compromettere l'accesso SD.

Mappatura dei bit di `CH422G_INITIAL_OUTPUT` (EXIO3 = SD_CS):

| Bit | EXIO | Ruolo | Valore |
|-----|------|------|-------|
| 3 | EXIO3 | CS della scheda SD (attivo basso) | **0** (asserted = CS selezionato) |
| altri | — | Predefinito del produttore / altri periferici | da `0x2E` |

Il CS della scheda SD resta permanentemente attivo per tutta la durata dell'applicazione factory: non c'è un'attivazione e disattivazione per singola transazione, perché non esiste un altro dispositivo SPI sullo stesso bus.

Vedi [io_expanders.md](io_expanders.md) per l'API del driver CH422G (`io_ch422g_configure`, `io_ch422g_write_output_pins`).

---

## 8. Sistema di build (`build_scripts/`)

Gli script di build coordinano tutte le build ESP-IDF per le varianti di firmware di questa scheda. Sono wrapper Python di `idf.py` che iniettano gli argomenti CMake specifici di ogni variante.

```mermaid
flowchart TD
    build_one["build_one.py main()"] --> parse["Analizza argv<br/>(nome della variante, --clean, --check)"]
    parse --> lookup["Cerca il nome in<br/>dict VARIANTS | FACTORY_VARIANTS<br/>(variants.py)"]
    lookup --> dispatch{Flag --check?}
    dispatch -- Sì --> check_variant["check_variant(config)<br/>run_cmake_check()"]
    dispatch -- No --> build_variant["build_variant(config)<br/>(common.py)"]

    build_variant --> clean{Flag --clean?}
    clean -- Sì --> clean_dirs["clean_build_dir() + installer_dir"]
    clean -- No --> gen_res["generate_resources()<br/>(binario della partizione ui_resources)"]
    gen_res --> cmake_build["run_cmake_build()  (idf.py build)"]
    cmake_build --> size["_show_size_report()"]
    size --> artifacts["copy_factory_artifacts()<br/>_copy_ui_resources_bin()<br/>_package_user_resources_kit()"]
    artifacts --> flash_map["generate_flash_map()"]
```

`make_variant_args()` in `variants.py` costruisce l'elenco dei flag CMake `-D` a partire da `DEFAULT_OFF_CMAKE_ARGS` (tutte le funzionalità disattivate per impostazione predefinita) più eventuali flag di funzionalità specifici della variante, come `ENABLE_SNAPSHOT`, `ENABLE_FACTORY_DEBUG_LOG` o i flag di selezione del trasporto.

Flag CMake principali per la variante factory:

| Flag | Valore | Effetto |
|------|-------|--------|
| `ENABLE_CUSTOM_BOOT_LOADER` | OFF | Nessun hook del bootloader — la scheda non ha un pulsante fisico |
| `ENABLE_FACTORY_DEBUG_LOG` | OFF (predefinito) | Abilita `FACTORY_LOGD` quando è ON |
| `ENABLE_SNAPSHOT` | OFF (predefinito) | Abilita il trigger di snapshot su GPIO0 quando è ON |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` | y (sdkconfig) | Necessario per il ripristino del backup OTA |

---

## 9. Mappa del flash e layout OTA

L'app factory e il firmware principale condividono una mappa del flash comune. Indirizzi critici:

| Regione | Offset | Note |
|--------|--------|-------|
| Bootloader | `0x0000` | Bootloader IDF standard — nessun hook personalizzato |
| Backup dei dati OTA | `0xB000` | Scritto dal firmware principale prima del passaggio al factory |
| Tabella delle partizioni | `0xC000` | Tabella delle partizioni IDF standard |
| NVS | `0xD000` | Prima partizione |
| Dati OTA (`otadata`) | `0x10000` | Due settori da 4 KB (le voci si trovano a `+0x0000` e `+0x1000`) |
| Partizione `factory` | secondo la tabella | Questa app di recovery |
| Partizione `app0` | secondo la tabella | Slot OTA principale del firmware principale |
| Partizione `app1` | secondo la tabella | Slot secondario (se presente) |
| `ui_resources` | secondo la tabella | Partizione di dati grezzi per immagini, font e temi dell'interfaccia |

Il settore di backup OTA a `0xB000` soddisfa tutti i vincoli:
- Dopo la fine del bootloader
- Prima della tabella delle partizioni (`0xC000`)
- Non si sovrappone ad alcuna partizione (NVS inizia a `0xD000`)
- Allineato a 4 KB

> **Nota sul porting:** se la dimensione del bootloader cambia (ad esempio abilitando un bootloader personalizzato su una scheda derivata), `OTADATA_BACKUP_OFFSET` deve essere ricalcolato e il nuovo valore applicato **in modo identico** sia in `Factory/main/main.c` (app factory) sia in `esp444.cpp` (firmware principale).

---

## 10. Diagrammi del flusso di dati

### Flusso complessivo di ingresso e uscita del recovery

```mermaid
flowchart TD
    MFW["Firmware principale<br/>(in esecuzione da app0 o app1)"]
    ESP444["L'utente invia il comando ESP444 FACTORY"]
    Backup["Firmware principale: backup dell'otadata → 0xB000"]
    Switch["esp_ota_set_boot_partition(factory)"]
    Reboot1["esp_restart()"]
    Factory["La Factory App si avvia (questo modulo)"]
    RestoreOTA["restore_otadata_from_backup()"]
    Menu["Viene visualizzato il menu di recupero"]

    UserBoot["L'utente seleziona: Boot appX"]
    UserFlash["L'utente seleziona: SD → appX"]
    UserRes["L'utente seleziona: SD → resources"]

    SetBoot["esp_ota_set_boot_partition(appX)<br/>esp_restart()"]
    WriteOTA["esp_ota_begin/write/end<br/>+ set_boot_partition(appX)<br/>esp_restart()"]
    WriteRes["esp_partition_erase + write<br/>(partizione ui_resources)<br/>esp_restart()"]

    MFW --> ESP444 --> Backup --> Switch --> Reboot1 --> Factory
    Factory --> RestoreOTA --> Menu
    Menu --> UserBoot --> SetBoot
    Menu --> UserFlash --> WriteOTA
    Menu --> UserRes --> WriteRes
```

### Flusso dei dati per l'aggiornamento del firmware da SD

```mermaid
flowchart LR
    SD["Scheda SD<br/>(SPI2_HOST, CS tramite CH422G)"] -->|"fread blocchi da 1 KB<br/>buf[1024] sullo stack"| Buf["uint8_t buf[1024]"]
    Buf -->|"esp_ota_write()"| Flash["NOR Flash<br/>partizione app0 / app1"]
    Flash -->|"esp_ota_end() +<br/>esp_ota_set_boot_partition()"| OTA["otadata aggiornato"]
    OTA -->|"esp_restart()"| Boot["Riavvio successivo: firmware aggiornato"]
```

### Condivisione del bus I2C

```mermaid
flowchart LR
    I2C["Bus I2C 0<br/>SDA=GPIO8, SCL=GPIO9<br/>400 kHz"]
    GT911["GT911 Touch<br/>0x5D o 0x14"]
    CH422G_HW["Espansore IO CH422G<br/>(SD_CS + retroilluminazione)"]

    I2C --> GT911
    I2C --> CH422G_HW
```

Entrambi i dispositivi condividono il bus I2C 0. L'app factory inizializza il bus una sola volta (`touch_init()` → `bus_i2c_init()`) e poi configura entrambi i dispositivi in sequenza. Il bus non viene mai disattivato durante il funzionamento dell'app factory.

---

## 11. Moduli correlati

| Modulo | Relazione |
|--------|-------------|
| [esp32s3_8048_touch_lcd_7_bsp.md](esp32s3_8048_touch_lcd_7_bsp.md) | BSP usato dal firmware principale su questa scheda — stesso hardware ST7262, GT911 e CH422G; vedi §8–9 per la patch di sincronizzazione VSYNC e del pixel clock FS del firmware principale che l'app factory non necessita |
| [esp32s3_8048_touch_lcd_7.md](esp32s3_8048_touch_lcd_7.md) | Panoramica del modulo della scheda principale |
| [esp32s3_8048s043c.md](esp32s3_8048s043c.md) | Scheda sorella più vicina — stesso pannello RGB 800×480, stesso schema CH422G SD_CS; la struttura dell'app factory è quasi identica |
| [esp32s3_4827s043c_factory.md](esp32s3_4827s043c_factory.md) | App factory sorella — stessa struttura di menu/azioni; pannello RGB 480×272, nessun ridimensionamento GT911, nessun CH422G |
| [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | Implementazione di riferimento da cui questo modulo è stato derivato; aggiunge display SPI ILI9341 e hook di bootloader personalizzati |
| [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | Hook di bootloader personalizzato (ingresso in modalità factory tenendo premuto il pulsante) — non usato su questa scheda |
| [factory_app.md](factory_app.md) | Panoramica dell'app factory trasversale alle schede e schemi condivisi |
| [factory_update_actions_otadata.md](factory_update_actions_otadata.md) | Progettazione del meccanismo di backup/ripristino OTA |
| [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) | Progettazione dell'azione di flash da SD condivisa tra le schede |
| [factory_graphics.md](factory_graphics.md) | Progettazione della libreria GFX e della cattura delle istantanee |
| [factory_touch.md](factory_touch.md) | Schema del wrapper del driver touch e specificità del GT911 |
| [factory_logging.md](factory_logging.md) | Progettazione del gate di logging `factory_log.h` |
| [io_expanders.md](io_expanders.md) | Riferimento del driver degli espansori IO CH422G e TCA9554 |
| [touch_controllers.md](touch_controllers.md) | Driver hardware del controller touch GT911 e degli altri controller touch |
| [display_rgb_drivers.md](display_rgb_drivers.md) | Architettura condivisa del driver del display parallelo RGB |
