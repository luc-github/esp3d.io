---
title: "esp32_3248s035c — Applicazione di recupero Factory"
---

# esp32_3248s035c — Applicazione di recupero Factory

## Introduzione

Il modulo `esp32_3248s035c_factory` è il **firmware di recupero autonomo** per la scheda ESP32-3248S035C, un pannello TFT capacitivo touch da 320×480. Risiede interamente in `boards/esp32_3248s035c/Factory/` e viene compilato come un progetto ESP-IDF separato, completamente indipendente dal firmware principale della pulsantiera.

A differenza delle schede con pulsanti fisici di recupero (ad es. `pibot_pendant_v1_0`), la ESP32-3248S035C **non ha pulsanti fisici collegati a livello GPIO** (`BUTTON_n_PIN = GPIO_NUM_NC`). Si accede alla modalità di recupero esclusivamente tramite il **comando software `[ESP444]FACTORY`** del firmware principale, che esegue il backup dei dati OTA e cambia la partizione di boot. L'app Factory ripristina quindi tale backup all'avvio, prima di mostrare il menu navigabile tramite touch.

**Responsabilità principali:**
- Ripristinare i dati della partizione OTA scritti dal firmware principale prima dell'ingresso
- Mostrare un menu di recupero navigabile tramite touch sul display ST7796
- Flashare aggiornamenti di firmware da scheda SD (`esp3dfw.bin` → `app0` / `app1`)
- Flashare aggiornamenti delle risorse dell'interfaccia da scheda SD (`ui_resources.bin` → `ui_resources`)
- Riavviare nella partizione OTA selezionata su richiesta

---

## Profilo hardware

| Caratteristica | Dettaglio |
|---|---|
| SoC | ESP32 (PCNT a singolo core, senza PSRAM) |
| Display | ST7796 SPI TFT — 320 × 480 px, verticale |
| Touch | GT911 capacitivo (I2C) — coordinate pre-calibrate dall'IC |
| Pulsanti fisici | **Nessuno** — `BUTTON_1/2/3_PIN = GPIO_NUM_NC` |
| Encoder rotativo | **Nessuno** — `ENCODER_A/B_PIN = GPIO_NUM_NC` |
| Buzzer | **Nessuno** — `BUZZER_PIN = GPIO_NUM_NC` |
| Scheda SD | SPI (host separato rispetto allo SPI del display) |
| Font | Bitmap 11 × 21 px (`font11x21`) |
| Bootloader personalizzato | **No** — l'ingresso nel boot è solo software tramite `[ESP444]` |

> **Pattern di stub periferici:** i driver dei pulsanti, dell'encoder e del buzzer vengono inizializzati e interrogati in `app_main` esattamente come sulle schede che _possiedono_ questi componenti. Ogni driver protegge dal caso `GPIO_NUM_NC` e diventa un no-op sicuro. Questo consente di mantenere identico l'albero sorgente di Factory tra le varianti di scheda, con un minimo overhead di `#ifdef`.

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph Factory["App Factory - boards/esp32_3248s035c/Factory/"]
        MAIN["main.c\napp_main · sistema di menu\nAzioni OTA · disegno dell'interfaccia"]
        GFX["gfx.c\nRendering dei pixel\nCattura snapshot"]
        ST7796["st7796.c\nDriver display SPI"]
        TOUCH["touch.c\nWrapper polling GT911"]
        SDCARD["sdcard.c\nMontaggio VFS SD SPI"]
        BUTTONS["buttons.c\nStub GPIO (NC)"]
        ENCODER["encoder.c\nStub PCNT (NC)"]
        BUZZER["buzzer.c\nStub GPIO (NC)"]
        FACTLOG["factory_log.h\nGate log di debug"]
    end

    subgraph Shared["Driver hardware condivisi"]
        GT911["touch_gt911\nhardware/common/drivers"]
        I2C["bus_i2c\nhardware/common/drivers"]
    end

    subgraph ESP_IDF["ESP-IDF"]
        OTA["esp_ota_ops"]
        FLASH["esp_flash / esp_partition"]
        SPI["driver master SPI"]
        VFS["esp_vfs_fat / sdspi"]
        PCNT["pulse_cnt"]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> SDCARD
    MAIN --> BUTTONS
    MAIN --> ENCODER
    MAIN --> BUZZER
    MAIN --> FACTLOG
    MAIN --> OTA
    MAIN --> FLASH

    GFX --> ST7796
    ST7796 --> SPI

    TOUCH --> GT911
    GT911 --> I2C

    SDCARD --> VFS
    ENCODER --> PCNT
```

---

## Relazioni tra i componenti

```mermaid
graph LR
    subgraph "Pipeline di rendering"
        MAIN_DRAW["draw_menu()\ndraw_progress()\ndraw_result()"]
        GFX_API["gfx_clear / gfx_fill_rect\ngfx_rect / gfx_hline / gfx_vline\ngfx_draw_string"]
        LINEBUF["line_buf[320] statico\n(evita allocazioni heap)"]
        GFX_FLUSH["gfx_flush()\n(interno)"]
        ST7796_FLUSH["st7796_flush()\nscrittura SPI a chunk"]
        SNAP_WRITE["snap_write()\nMirror pixel su file"]
    end

    MAIN_DRAW --> GFX_API
    GFX_API --> LINEBUF
    GFX_API --> GFX_FLUSH
    GFX_FLUSH --> ST7796_FLUSH
    GFX_FLUSH -.->|"ENABLE_SNAPSHOT"| SNAP_WRITE

    subgraph "Pipeline di input"
        LOOP["Loop principale"]
        ENC["encoder_read()"]
        BTN["button_wait_press()"]
        TCH["touch_read()"]
        HIT["touch_hint_hit_test()"]
        DISPATCH["dispatch_button()"]
    end

    LOOP --> ENC
    LOOP --> BTN
    LOOP --> TCH
    TCH --> HIT
    HIT --> DISPATCH
    ENC --> DISPATCH
    BTN --> DISPATCH
```

---

## Sequenza di avvio e inizializzazione

La funzione `app_main` segue un ordine rigoroso. I dati OTA devono essere ripristinati **prima** di qualsiasi inizializzazione del display o delle periferiche, per garantire uno stato di partizione corretto anche se il dispositivo viene spento e riacceso durante la sessione di recupero.

```mermaid
sequenceDiagram
    participant FW as Firmware principale<br/>(esp444.cpp)
    participant BL as Bootloader
    participant APP as app_main

    FW->>FW: Backup otadata → 0xB000
    FW->>BL: esp_ota_set_boot_partition("factory")
    FW->>FW: esp_restart()
    BL->>APP: Avvio della partizione factory

    APP->>APP: factory_log_silence_sd_stack()
    APP->>APP: restore_otadata_from_backup()
    note over APP: Lettura magic @ 0xB040<br/>Ripristino → 0x10000<br/>Cancellazione settore di backup

    APP->>APP: st7796_init() + retroilluminazione ON
    APP->>APP: gfx_init()
    APP->>APP: buttons_init()
    APP->>APP: encoder_init()
    APP->>APP: touch_init() [GT911 tramite I2C]
    APP->>APP: buzzer_init()

    APP->>APP: Rilevamento delle partizioni app0/app1
    APP->>APP: probe_sd_files()
    note over APP: Montaggio SD, controllo<br/>esp3dfw.bin e ui_resources.bin<br/>Smontaggio SD

    APP->>APP: Costruzione di menu_items[]
    APP->>APP: draw_menu()
    APP->>APP: Ingresso nel loop principale degli eventi
```

---

## Meccanismo di backup / ripristino OTA

Questo meccanismo garantisce che la scheda possa tornare all'applicazione OTA corretta anche dopo una perdita di alimentazione durante il recupero. Il firmware principale scrive il backup; l'app di fabbrica lo legge e lo ripristina.

```mermaid
flowchart TD
    A["Il firmware principale riceve\n[ESP444]FACTORY"] --> B["esp444.cpp:\nLettura otadata → 0x10000\nScrittura backup → 0xB000\nScrittura magic 0xAA55AA55 @ 0xB040"]
    B --> C["esp_ota_set_boot_partition('factory')\nesp_restart()"]
    C --> D["Factory app_main():\nrestore_otadata_from_backup()"]
    D --> E{Magic @ 0xB040\n== 0xAA55AA55?}
    E -- No --> F["Salta il ripristino\n(backup non presente)"]
    E -- Sì --> G["Lettura delle voci da 0xB000"]
    G --> H{Entrambe le voci\ntutte 0xFF?}
    H -- Sì --> I["Salta la scrittura\n(il backup era vuoto)"]
    H -- No --> J["Cancella 0x10000 (2 settori)\nRiscrivi le voci"]
    J --> K["Cancella il settore di backup 0xB000\n(prevenire il doppio ripristino)"]
    I --> K
    F --> L["Continua init"]
    K --> L
```

> **Vincoli sugli indirizzi della memoria flash (non modificarli senza ricalcolare):**
>
> | Simbolo | Valore | Ruolo |
> |---|---|---|
> | `OTADATA_BACKUP_OFFSET` | `0xB000` | Posizione in cui viene memorizzato il backup |
> | `OTADATA_OFFSET` | `0x10000` | Posizione reale dei dati OTA |
> | `BACKUP_MAGIC_OFFSET` | `0x40` | Offset della magic word nel settore di backup |
> | `BACKUP_MAGIC` | `0xAA55AA55` | Sentinella per rilevare un backup valido |
>
> Il settore di backup si trova tra la fine del bootloader e la tabella delle partizioni (`0xC000`). Il `sdkconfig` di fabbrica deve impostare `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` perché la cancellazione sotto la prima partizione è normalmente bloccata da ESP-IDF. Questi valori devono corrispondere esattamente a quelli di `esp444.cpp` nel firmware principale.

---

## Sistema del menu

### Struttura

Il menu è un semplice elenco indicizzato di voci `menu_item_t`, costruito dinamicamente all'avvio in base alle partizioni rilevate e al contenuto della scheda SD.

```c
typedef struct {
    const char *label;     // display text
    menu_action_t action;  // enum: BOOT_APP0 | BOOT_APP1 | SD_UPDATE_APP0 | ...
    uint16_t color;        // RGB565 text color (when not selected)
} menu_item_t;
```

### Elementi creati a runtime

| Condizione | Elemento aggiunto |
|---|---|
| Sempre | `Boot app0` |
| La partizione `app1` esiste | `Boot app1` |
| Sempre | `SD -> app0` |
| La partizione `app1` esiste | `SD -> app1` |
| Sempre | `SD -> resources` |

### Layout dello schermo (320 × 480 px)

```
┌──────────────────────────────┐  ← y=0
│  Recovery v1.x.x             │  y=13  (title, cyan)
│──────────────────────────────│  y=40  (separator)
│  Active: app0                │  y=53  (yellow)
│  SD: FW RES                  │  y=81  (SD indicators)
│──────────────────────────────│  y=104 (separator)
│ ▶ Boot app0                  │  y=111 (menu item 0, highlighted)
│   Boot app1                  │  y=151 (menu item 1)
│   SD -> app0                 │  y=191 (menu item 2)
│   SD -> app1                 │  y=231 (menu item 3)
│   SD -> resources            │  y=271 (menu item 4)
│                              │
│──────────────────────────────│  y=377 (separator before status)
│  Power off to cancel         │  y=384 (status / footer zone)
│──────────────────────────────│  y=417 (button bar separator)
│   [↑]      [↓]      [✓]    │  y=449 (circle icon centers)
└──────────────────────────────┘  ← y=480
```

### Navigazione touch

Poiché questa scheda non ha pulsanti fisici, tre zone di pulsanti virtuali occupano l'intera barra inferiore (`y ≥ 417`). Le colonne attivabili con il tocco sono molto più ampie dei cerchi disegnati, per garantire una selezione touch affidabile.

```mermaid
flowchart LR
    subgraph "Barra inferiore (y ≥ 417)"
        Z1["Colonna 0..106\nBTN_1 = UP ↑"]
        Z2["Colonna 107..213\nBTN_2 = DOWN ↓"]
        Z3["Colonna 214..320\nBTN_3 = OK ✓"]
    end

    touch_read --> touch_hint_hit_test
    touch_hint_hit_test --> Z1 & Z2 & Z3
    Z1 & Z2 & Z3 --> dispatch_button
    dispatch_button --> menu_move & execute_selected_action
```

**Sequenza di feedback alla pressione touch:**
1. Ridisegna il cerchio premuto in `BTN_PRESSED_COLOR` (viola)
2. Chiama `buzzer_beep_short()` — silenzioso su questa scheda (buzzer NC)
3. Ritardo di 80 ms per la conferma percettiva
4. Ripristina la barra dei suggerimenti ai colori normali
5. Chiama `dispatch_button(vbtn)`

---

## Operazioni di flash della scheda SD

Entrambe le operazioni seguono lo stesso schema: monta → verifica → flasha in blocchi da 1 KB → rinomina il file risultato → riavvia.

```mermaid
flowchart TD
    subgraph "Flash del firmware - action_sd_update(label)"
        A1["sdcard_mount()"] --> B1{esp3dfw.bin\nesiste?}
        B1 -- No --> ERR1["show_status: Nessun esp3dfw.bin"]
        B1 -- Sì --> C1["Verifica dimensione ≤ dimensione della partizione"]
        C1 --> D1["draw_flashing_screen()"]
        D1 --> E1["esp_ota_begin()"]
        E1 --> F1["Ciclo: fread 1 KB\n→ esp_ota_write()\n→ draw_progress()"]
        F1 --> G1["esp_ota_end()"]
        G1 --> H1["esp_ota_set_boot_partition(label)"]
        H1 --> I1["rename → esp3dfw.ok\nesp_restart()"]
        G1 -- errore --> J1["esp_ota_abort()\nrename → esp3dfw.bad\ndraw_menu()"]
    end

    subgraph "Flash delle risorse - action_sd_update_res()"
        A2["sdcard_mount()"] --> B2{ui_resources.bin\nesiste?}
        B2 -- No --> ERR2["show_status: Nessun ui_resources.bin"]
        B2 -- Sì --> B2H["Lettura e log di 16 byte\nheader di build\n('ESP3' + stringa di variante)"]
        B2H --> C2["Verifica dimensione ≤ dimensione della partizione"]
        C2 --> D2["draw_flashing_screen()"]
        D2 --> E2["esp_partition_erase_range()\n(intera partizione ui_resources)"]
        E2 --> F2["Ciclo: fread 1 KB\n→ esp_partition_write()\n→ draw_progress()"]
        F2 --> I2["rename → ui_resources.ok\nesp_restart()"]
        F2 -- errore --> J2["rename → ui_resources.bad\ndraw_menu()"]
    end
```

**Ciclo di vita dei file SD:**

| File SD | In caso di successo | In caso di errore |
|---|---|---|
| `esp3dfw.bin` | Rinominato → `esp3dfw.ok` | Rinominato → `esp3dfw.bad` |
| `ui_resources.bin` | Rinominato → `ui_resources.ok` | Rinominato → `ui_resources.bad` |

Il pattern di rinomina in base al risultato impedisce un flash accidentale nella sessione di recupero successiva, preservando il binario per l'ispezione post-mortem.

**Header di build di `ui_resources.bin`:** l'azione di flash delle risorse legge i primi 16 byte del file prima del flash. Se il file inizia con `ESP3`, i 12 byte successivi vengono registrati nel log come stringa della variante (`FACTORY_LOGD`). Questo consente di rilevare in anticipo un binario della variante sbagliata (tipo di firmware CNC o trasporto errato) senza interrompere il flash — al momento si tratta di un avviso presente solo nel log.

---

## Sottosistema grafico

### Modello di rendering

Ogni disegno viene realizzato tramite un unico buffer statico `line_buf[320]` — nessuna allocazione dinamica. Ogni primitiva di disegno riempie il buffer e chiama `gfx_flush()`, che serializza verso lo ST7796 tramite SPI e, opzionalmente, ne replica il contenuto nel file dello snapshot.

```mermaid
flowchart LR
    Primitive["gfx_hline / gfx_fill_rect\ngfx_draw_char / gfx_rect"] --> LineBuf["line_buf[320]\nRGB565 big-endian"]
    LineBuf --> gfx_flush["gfx_flush(x0,y0,x1,y1,data,count)"]
    gfx_flush --> SPI["st7796_flush()\nSPI DMA a chunk"]
    gfx_flush -.->|"s_snap_file != NULL"| snap_write["snap_write()\nfseek + fwrite\nun-swap per pixel"]
```

**Nota sullo byte-swap:** i pixel RGB565 sono memorizzati in big-endian per la linea SPI (`(color >> 8) | (color << 8)`). `snap_write` inverte questo swap prima di scrivere nel file, così il file di cattura grezzo contiene pixel RGB565 in little-endian nativo.

### Sistema di snapshot (`ENABLE_SNAPSHOT`)

La funzione di snapshot è un'opzione di build solo per debug. Quando è abilitata, premendo **GPIO0** (il pulsante BOOT fisico, distinto dai pulsanti virtuali a schermo) viene avviata una cattura a schermo intero sulla scheda SD.

```mermaid
sequenceDiagram
    participant GPIO0 as GPIO0 (pulsante BOOT)
    participant snap as snapshot_check()
    participant gfx as gfx_snapshot_begin/end
    participant draw as Ridisegno completo
    participant SD as File sulla scheda SD

    GPIO0->>snap: Rilevato livello LOW
    snap->>snap: Debounce 50ms
    snap->>SD: sdcard_mount()
    snap->>snap: snap_find_next_number()
    snap->>gfx: gfx_snapshot_begin("/sdcard/snap001.raw")
    gfx->>SD: Scrittura intestazione: [width:u32][height:u32]
    gfx->>SD: Preriempi SCREEN_W×SCREEN_H×2 byte con 0x00
    snap->>draw: draw_menu() OPPURE draw_flashing_screen()+draw_progress()
    draw-->>gfx: Tutte le chiamate a gfx_flush() invocano anche snap_write()
    snap->>gfx: gfx_snapshot_end()
    gfx->>SD: fclose()
    snap->>GPIO0: Attendi il rilascio + debounce 50ms
```

**Formato del file grezzo:**

```
Offset   Size      Content
0        4 bytes   width  (uint32_t, little-endian) = 320
4        4 bytes   height (uint32_t, little-endian) = 480
8        307200 B  Raw RGB565 pixels, native endian, row-major
                   Total: 8 + 320×480×2 = 307,208 bytes
```

> I file possono essere convertiti in PNG con l'utility `boards/pibot_pendant_v1_0/Factory/tools/raw2png/snap2png.py` (condivisa tra le schede).

Durante un'operazione di flash, `s_snap_in_flash = true` e `s_flash_last_percent` tracciano lo stato corrente, così uno snapshot scattato a metà del flash cattura una vista di avanzamento significativa invece di un frame di menu obsoleto.

---

## Driver del display ST7796

Il driver in `st7796.c` è reimplementato in modo autonomo — senza dipendenze da `esp_lcd` o `esp3d_log` — per ridurre al minimo le dimensioni dell'app factory. La sequenza di inizializzazione rispecchia il componente condiviso `hardware/common/drivers/disp_st7796` usato dal firmware principale. Vedi [display_spi_drivers](display_spi_drivers.md) per l'equivalente nel firmware principale.

```mermaid
sequenceDiagram
    participant APP as st7796_init()
    participant SPI as Master SPI di ESP-IDF
    participant LCD as Pannello ST7796

    APP->>SPI: spi_bus_free() [azzera lo stato precedente del firmware principale]
    APP->>SPI: spi_bus_initialize(TFT_HOST)
    APP->>SPI: spi_bus_add_device(freq=TFT_SPI_FREQ_HZ)

    alt TFT_RST è un GPIO valido
        APP->>LCD: RST LOW 10ms → HIGH 120ms
    else TFT_RST == GPIO_NUM_NC
        APP->>LCD: CMD 0x01 (reset software) + 150ms
    end

    APP->>LCD: CMD 0x11 (uscita dallo sleep) + 120ms
    APP->>LCD: CMD 0x36 MADCTL = 0x48 (verticale, BGR)
    APP->>LCD: CMD 0x3A formato pixel = 0x55 (RGB565)
    APP->>LCD: CMD 0xF0 / 0xE0 / 0xE1 (regolazione gamma)
    APP->>LCD: CMD 0x29 (display ON) + 50ms
```

**Scrittura dei pixel (st796_flush):**
- Imposta l'intervallo di indirizzi delle colonne (0x2A) e quello delle righe (0x2B)
- Invia il comando di scrittura in memoria (0x2C)
- Trasmette i dati dei pixel in chunk SPI in polling di ≤4096 byte

**Gestione del reset:** Su questa variante di scheda `TFT_RST` può essere `GPIO_NUM_NC`. Il driver rileva questa condizione a runtime tramite `GPIO_IS_VALID_GPIO()` e ricorre al comando di reset software ST7796 (0x01), in linea con il comportamento del driver condiviso del firmware principale.

---

## Driver touch GT911

`touch.c` è un wrapper di polling leggero sul componente condiviso `hardware/common/drivers/touch_gt911`. A differenza del fratello resistivo (`esp32_3248s035r`), che richiede una calibrazione a runtime tramite `calibrate()` e letture grezze con `read_reg12()`, il GT911 riporta direttamente coordinate già calibrate e precise al pixel. Vedi [touch_drivers](touch_drivers.md) per l'API completa del driver.

```mermaid
flowchart LR
    touch_init --> bus_i2c_init
    touch_init --> touch_gt911_configure
    touch_read --> touch_gt911_read
    touch_gt911_read --> pt["touch_point_t\n{pressed, x, y}"]
```

Il `touch_gt911_config_t` passa `TOUCH_SWAP_XY_FLAG`, `TOUCH_MIRROR_X_FLAG` e `TOUCH_MIRROR_Y_FLAG` da `hw_config.h` direttamente al driver condiviso — non è necessario alcun rimappamento delle coordinate a livello dell'app factory.

---

## Stub periferiche

L'ESP32-3248S035C viene fornito senza pulsanti fisici, encoder o buzzer. Tutti e tre i driver si proteggono da `GPIO_NUM_NC` con lo stesso pattern di protezione `pin_bit()` usato in tutta la base di codice:

```c
static uint64_t pin_bit(gpio_num_t pin) {
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

Questo evita un avviso di shift negativo in fase di compilazione su `GPIO_NUM_NC` (= -1) quando il valore viene usato in espressioni `1ULL << pin`. I driver restano completamente funzionali se i pin dovessero essere montati.

| Comportamento | `buttons_init()` | `encoder_init()` | `buzzer_init()` |
|---|---|---|---|
| Maschera pin = 0 | Esce subito, nessuna `gpio_config` | Esce subito (`!GPIO_IS_VALID_GPIO`) | Esce subito |
| Chiamata di lettura | `button_wait_press()` → `BTN_NONE` dopo il timeout | `encoder_read()` → `0` | `buzzer_beep_short()` → ritorno immediato |

---

## Sistema di log di factory

`factory_log.h` fornisce un gate di debug in fase di compilazione indipendente dai livelli di log di `sdkconfig`, controllato dall'opzione CMake `ENABLE_FACTORY_DEBUG_LOG`.

| Modalità di build | `FACTORY_LOG_LEVEL` | Comportamento di `FACTORY_LOGD` |
|---|---|---|
| Produzione (`OFF`) | `0` | Eliminato in compilazione (zero overhead) |
| Debug (`ON`) | `1` | Si espande in `ESP_LOGI` |

`factory_log_silence_sd_stack()` è la primissima chiamata in `app_main`. Disattiva a runtime i tag molto loquaci del sottosistema SD di ESP-IDF, impedendo loro di inquinare l'output UART anche quando `FACTORY_LOG_LEVEL=1` alza globalmente il tetto dei log di sdkconfig a INFO.

| Tag silenziato | Sottosistema |
|---|---|
| `sdmmc`, `sdmmc_periph`, `sdmmc_req`, `sdmmc_common` | Driver host SD |
| `sdspi`, `sd_diskio` | Interfaccia SPI SD |
| `vfs_fat_sdmmc`, `fatfs` | Livello FAT VFS |

---

## Ciclo eventi principale

```mermaid
flowchart TD
    START["Entra nel ciclo principale"]
    SNAP{"ENABLE_SNAPSHOT:\nGPIO0 premuto?"}
    ENC["encoder_read()\nrestituisce ±1 click"]
    BTN["button_wait_press(100ms)\nrestituisce BTN_NONE su questa scheda"]
    TCH["touch_read() - non bloccante"]
    HIT["touch_hint_hit_test(x, y)"]
    FEEDBACK["Disegna il cerchio premuto\nbuzzer_beep_short()\nRitardo 80ms\nRipristina i suggerimenti"]
    DISPATCH["dispatch_button(btn)"]
    MENU_UP["menu_move(-1)"]
    MENU_DN["menu_move(+1)"]
    ACTION["execute_selected_action()"]

    START --> SNAP
    SNAP -- Sì --> snapshot_take --> ENC
    SNAP -- No --> ENC
    ENC -- enc gt 0 --> MENU_UP --> BTN
    ENC -- enc lt 0 --> MENU_DN --> BTN
    ENC -- enc eq 0 --> BTN
    BTN -- BTN_NONE --> TCH
    BTN -- BTN_1 o BTN_2 o BTN_3 --> DISPATCH
    TCH -- premuto e nuova pressione --> HIT
    HIT -- BTN_NONE --> START
    HIT -- BTN_1 o BTN_2 o BTN_3 --> FEEDBACK --> DISPATCH
    TCH -- non premuto o tenuto premuto --> START
    DISPATCH -- BTN_1 --> MENU_UP --> START
    DISPATCH -- BTN_2 --> MENU_DN --> START
    DISPATCH -- BTN_3 --> ACTION --> START
```

Il timeout di 100 ms di `button_wait_press` su una scheda senza pulsanti fisici è intenzionale — fornisce un intervallo di polling non bloccante che mantiene l'encoder reattivo mentre il driver dei pulsanti restituisce `BTN_NONE` immediatamente a ogni chiamata.

---

## Confronto con le schede sorelle

| Funzionalità | `esp32_3248s035c` (questa) | `esp32_3248s035r` | `pibot_pendant_v1_0` |
|---|---|---|---|
| Display | ST7796 SPI 320×480 | ST7796 SPI 320×480 | ILI9341 SPI 240×320 |
| Touch | GT911 capacitivo (nessuna calibrazione) | XPT2046 resistivo + `calibrate()` | FT5x06 capacitivo |
| Pulsanti fisici | Nessuno (NC) | Nessuno (NC) | GPIO fisico |
| Encoder rotativo | Nessuno (NC) | Nessuno (NC) | PCNT fisico |
| Buzzer | Nessuno (NC) | Nessuno (NC) | GPIO fisico |
| Bootloader personalizzato | **No** | **No** | **Sì** |
| Ingresso in recovery | `[ESP444]` solo software | `[ESP444]` solo software | Pulsante tenuto premuto all'avvio OPPURE `[ESP444]` |
| Dimensione del font | 11 × 21 px | 11 × 21 px | 8 × 16 px (scala di riferimento) |
| Attivazione dello snapshot | GPIO0 (pulsante BOOT) | GPIO0 (pulsante BOOT) | GPIO0 (pulsante BOOT) |

---

## Riferimento ai file

| File | Scopo |
|---|---|
| `Factory/main/main.c` | Punto di ingresso, sistema dei menu, azioni OTA, disegno dell'interfaccia |
| `Factory/main/gfx.c` | Primitive grafiche, rendering dei font, cattura dello snapshot |
| `Factory/main/st7796.c` | Driver ST7796 SPI autonomo (init, flush, retroilluminazione) |
| `Factory/main/touch.c` | Wrapper di polling I2C per GT911 |
| `Factory/main/touch.h` | Definizione del tipo `touch_point_t` |
| `Factory/main/sdcard.c` | Montaggio/smontaggio della scheda SD via SPI tramite VFS FAT |
| `Factory/main/buttons.c` | Driver dei pulsanti GPIO (stub no-op su questa scheda) |
| `Factory/main/buzzer.c` | Driver del buzzer bit-banged (stub no-op su questa scheda) |
| `Factory/main/encoder.c` | Decodificatore a quadratura PCNT (stub no-op su questa scheda) |
| `Factory/main/factory_log.h` | Gate di debug a tempo di compilazione + silenziatore dello stack SD |
| `Factory/main/hw_config.h` | Definizioni dei pin GPIO/SPI/I2C specifiche della scheda |
| `Factory/main/version.h` | Stringa della versione del firmware |

---

## Documentazione correlata

- [esp32_3248s035c_bsp](esp32_3248s035c_bsp.md) — BSP per il firmware principale della pulsantiera su questa scheda (LVGL, touch GT911, eventi di controllo)
- [esp32_3248s035c_build_scripts](esp32_3248s035c_build_scripts.md) — Script delle varianti di build per questa scheda
- [esp32_3248s035r_factory](esp32_3248s035r_factory.md) — Scheda sorella con touch resistivo e calibrazione XPT2046
- [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md) — Implementazione di riferimento con bootloader personalizzato, ILI9341 e pulsanti fisici
- [display_spi_drivers](display_spi_drivers.md) — Driver ST7796 / ILI9341 condivisi usati dal firmware principale
- [touch_drivers](touch_drivers.md) — Componenti driver condivisi GT911 / XPT2046
- `docs/Factory/` — Note di progettazione dell'app Factory e del bootloader
- `docs/guides/board_build_guidelines.md` — Procedure di build della scheda e di flash del firmware
- `docs/guides/ui_resources_guide.md` — Come compilare e flashare `ui_resources.bin`
