---
title: "esp32s3_8048s050c_factory"
---

# esp32s3_8048s050c_factory

## Introduzione

Il modulo `esp32s3_8048s050c_factory` è l'**applicazione della partizione di recupero/factory** per la scheda ESP32S3-8048S050C. Esegue come immagine firmware autonoma a partire da una partizione `factory` dedicata, completamente separata dall'applicazione principale della pulsantiera. Il suo scopo principale è fornire un ambiente minimale e sicuro per:

- Ripristinare i dati di boot OTA salvati dal firmware principale prima che trasferisse il controllo alla partizione factory
- Flashare un firmware aggiornato (`esp3dfw.bin`) o le risorse dell'interfaccia (`ui_resources.bin`) da una scheda SD
- Selezionare la partizione di boot attiva (`app0` / `app1`)

Questa scheda **non ha pulsanti fisici, buzzer né encoder rotativo** nella sua configurazione predefinita — tutti e tre sono definiti come `GPIO_NUM_NC`. La navigazione è interamente basata sul touch tramite tre pulsanti virtuali a schermo. Il codice è strutturalmente identico all'implementazione di riferimento in [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md), quindi funziona invariato se questa variante di scheda venisse dotata di quei componenti fisici.

L'app factory viene avviata esclusivamente tramite il trigger software `[ESP444]FACTORY` nel firmware principale. A differenza di schede come `pibot_pendant_v1_0`, **non c'è un hook del bootloader personalizzato** perché non è disponibile alcun pulsante fisico da rilevare al momento dell'avvio. Vedi [`docs/Factory/factory_app_technical_doc.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md) per il contesto generale sul design della partizione factory.

---

## Panoramica del modulo

| Proprietà | Valore |
|---|---|
| **Scheda** | ESP32S3-8048S050C (pannello RGB parallelo da 5,0 pollici, touch capacitivo) |
| **MCU** | ESP32-S3 |
| **Partizione** | `factory` (immagine di recupero dedicata) |
| **Driver del display** | ST7262, RGB parallelo a 16 bit, framebuffer in PSRAM |
| **Controller touch** | GT911, I²C |
| **Pulsanti fisici** | Nessuno (`GPIO_NUM_NC`) |
| **Encoder rotativo** | Nessuno (`GPIO_NUM_NC`) |
| **Buzzer** | Nessuno (`GPIO_NUM_NC`) |
| **Scheda SD** | Interfaccia SPI |
| **Bootloader personalizzato** | Non utilizzato (nessun pulsante fisico di blocco del boot su questa scheda) |
| **Percorso sorgente** | `boards/esp32s3_8048s050c/Factory/main/` |

### Mappa dei file

| File | Scopo |
|---|---|
| `main.c` | Punto di ingresso dell'app, ripristino OTA, sistema di menu, tutte le azioni, loop principale |
| `gfx.c` | Primitive grafiche software (buffer di riga statico + instradamento opzionale dello snapshot) |
| `st7262.c` | Wrapper sottile sul driver condiviso del pannello RGB parallelo |
| `touch.c` | Wrapper del driver touch capacitivo GT911 con ridimensionamento delle coordinate |
| `touch.h` | Struttura `touch_point_t` e API |
| `sdcard.c` | Montaggio/smontaggio della scheda SD tramite VFS SPI |
| `buttons.c` | Driver dei pulsanti GPIO (no-op gestiti correttamente quando tutti i pin sono `GPIO_NUM_NC`) |
| `buzzer.c` | Driver del buzzer bit-bang (no-op gestiti correttamente quando `BUZZER_PIN` è `GPIO_NUM_NC`) |
| `encoder.c` | Encoder rotativo basato su PCNT (no-op gestiti correttamente quando i pin sono `GPIO_NUM_NC`) |
| `factory_log.h` | Gate di log a tempo di compilazione (`FACTORY_LOGD`) e silenziatore dello stack SD |

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph Factory_App["Applicazione factory  ·  partizione factory"]
        MAIN["main.c · app_main()"]
        GFX["gfx.c · Primitive grafiche"]
        MENU["Sistema menu\ndraw_menu / dispatch_button"]
        OTA["Manager OTA\nrestore_otadata / action_boot_partition"]
        SD_ACT["Azioni SD\naction_sd_update / action_sd_update_res"]
        SNAP["Sistema snapshot\nENABLE_SNAPSHOT  (facoltativo)"]
    end

    subgraph Board_Drivers["Driver a livello di scheda"]
        ST7262["st7262.c · Display parallelo RGB"]
        TOUCH["touch.c · Touch GT911 I²C"]
        SDCARD["sdcard.c · Scheda SD SPI"]
        BTN["buttons.c · (GPIO_NUM_NC su questa scheda)"]
        BUZ["buzzer.c · (GPIO_NUM_NC su questa scheda)"]
        ENC["encoder.c · (GPIO_NUM_NC su questa scheda)"]
    end

    subgraph Shared_HW["Componenti hardware condivisi"]
        DISP_ST7262["hardware/drivers_video_rgb/\ndisp_st7262"]
        TOUCH_GT911["hardware/common/drivers/\ntouch_gt911"]
        BUS_I2C["hardware/common/drivers/\nbus_i2c"]
    end

    subgraph ESP_IDF["ESP-IDF / Livello di flash"]
        OTA_OPS["esp_ota_ops\nesp_partition"]
        FLASH["esp_flash\n(lettura/scrittura diretta dei settori)"]
        VFS_FAT["esp_vfs_fat\nlivello VFS SD"]
    end

    MAIN --> GFX
    MAIN --> MENU
    MAIN --> OTA
    MAIN --> SD_ACT
    MAIN --> SNAP
    MAIN --> ST7262
    MAIN --> TOUCH
    MAIN --> SDCARD
    MAIN --> BTN
    MAIN --> BUZ
    MAIN --> ENC

    GFX --> ST7262
    SNAP --> GFX
    SD_ACT --> SDCARD
    OTA --> OTA_OPS
    OTA --> FLASH

    ST7262 --> DISP_ST7262
    TOUCH --> TOUCH_GT911
    TOUCH --> BUS_I2C
    SDCARD --> VFS_FAT
```

---

## Sequenza di avvio

L'ordine di avvio è voluto: i dati OTA vengono ripristinati **prima** dell'inizializzazione del display, così che anche un guasto del display lasci intatta la catena di avvio.

```mermaid
sequenceDiagram
    participant ROM as ESP-IDF Bootloader
    participant APP as app_main()
    participant OTA as OTA / Flash
    participant DISP as Display ST7262
    participant GFX as gfx.c
    participant HW as Touch / Pulsanti / Encoder / Buzzer
    participant SD as Scheda SD (sonda)
    participant MENU as Sistema di menu

    ROM->>APP: Trasferimento del controllo alla partizione factory
    APP->>APP: factory_log_silence_sd_stack()
    APP->>OTA: restore_otadata_from_backup()
    Note over OTA: Legge il magic in OTADATA_BACKUP_OFFSET+0x40<br/>Se valido: copia le voci di nuovo in 0x10000<br/>Cancella il settore di backup in ogni caso
    OTA-->>APP: true (ripristinato) / false (nessun backup)

    APP->>DISP: st7262_init()
    DISP-->>APP: ESP_OK  (abort() in caso di errore)
    APP->>DISP: st7262_backlight(true)
    APP->>GFX: gfx_init()

    APP->>HW: buttons_init()  [no-op - GPIO_NUM_NC]
    APP->>HW: encoder_init()  [no-op - GPIO_NUM_NC]
    APP->>HW: touch_init()    [GT911 tramite I²C]
    APP->>HW: buzzer_init()   [no-op - GPIO_NUM_NC]

    APP->>APP: Rileva la presenza della partizione app1
    APP->>SD: probe_sd_files()
    Note over SD: mount → fopen esp3dfw.bin / ui_resources.bin → unmount
    APP->>MENU: draw_menu()
    APP->>APP: Entra nel ciclo eventi principale
```

---

## Dettagli dei componenti

### `app_main()` — Punto di ingresso e ciclo principale

`app_main()` è l'unico punto di ingresso. Dopo l'inizializzazione dell'hardware entra in un `while(1)` elementare che interroga tutte e tre le sorgenti di input e chiama la funzione unificata `dispatch_button(button_id_t)`:

```
[optional] snapshot_check()          — GPIO0 (BOOT button), ENABLE_SNAPSHOT
encoder_read()     → menu_move(±1)
button_wait_press(100 ms timeout)   → dispatch_button()
touch_read()
  → touch_hint_hit_test(x, y)
  → draw_button_hint_pressed(vbtn)  — visual feedback
  → buzzer_beep_short()             — audible feedback (no-op here)
  → 80 ms delay
  → draw_button_hints()             — restore hint bar
  → dispatch_button(vbtn)
```

`dispatch_button()` associa gli ID dei pulsanti alle azioni del menu:

| Pulsante | Azione |
|---|---|
| `BTN_1` | `menu_move(-1)` — scorri verso l'alto |
| `BTN_2` | `menu_move(+1)` — scorri verso il basso |
| `BTN_3` | `execute_selected_action()` — conferma |

---

### Gestione OTA / avvio

#### `restore_otadata_from_backup()`

Prima di eseguire qualsiasi rendering, l'applicazione cerca un backup scritto da `esp444.cpp` del firmware principale. Il backup usa un sentinella magico di 4 byte (`0xAA55AA55`) in `OTADATA_BACKUP_OFFSET + BACKUP_MAGIC_OFFSET`.

```mermaid
flowchart TD
    A["Leggi magic in 0xB040"] --> B{"magic == 0xAA55AA55?"}
    B -- No --> Z["Restituisci false - nessun backup"]
    B -- Sì --> C["Leggi entry1 da 0xB000\nLeggi entry2 da 0xB020"]
    C --> E{"Entrambe le voci sono tutte 0xFF?"}
    E -- Sì --> F["Salta la scrittura → vai a clear"]
    E -- No --> G["Cancella 0x10000  (4 KB)"]
    G --> H["Cancella 0x11000  (4 KB)"]
    H --> I{"entry1 non è vuoto?"}
    I -- Sì --> J["Scrivi entry1 in 0x10000"]
    I -- No --> K
    J --> K{"entry2 non è vuoto?"}
    K -- Sì --> L["Scrivi entry2 in 0x11000"]
    K -- No --> F
    L --> F["Cancella il settore di backup a 0xB000"]
    F --> M["Restituisce true - ripristinato"]
```

**Tabella degli offset di flash** — deve corrispondere esattamente a `esp444.cpp` nel firmware principale:

| Simbolo | Offset | Vincolo |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Partizione dati OTA standard di ESP-IDF |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 4 KB per slot di voce OTA |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Dopo la fine del bootloader; prima della tabella delle partizioni (`0xC000`) |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Memorizzato in `OTADATA_BACKUP_OFFSET + 0x40` |
| `BACKUP_MAGIC` | `0xAA55AA55` | Valore sentinella |

> ⚠️ **`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`** è obbligatorio nel `sdkconfig` factory. `esp_flash_erase_region()` ha come destinazione `0xB000`, che si trova sotto la prima partizione. ESP-IDF interrompe queste chiamate per impostazione predefinita (`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`). L'app factory è uno strumento di recupero privilegiato intenzionalmente.

#### `boot_partition(label)` e `action_boot_partition(label)`

`boot_partition()` chiama `esp_partition_find_first()` → `esp_ota_set_boot_partition()` → `esp_restart()`. `action_boot_partition()` la incapsula aggiungendo la visualizzazione dello stato e gestisce il caso di errore partizione non trovata.

---

### Sistema di visualizzazione

#### `st7262.c` — driver display parallelo RGB

`st7262.c` è un wrapper sottile sul componente condiviso `hardware/drivers_video_rgb/disp_st7262` (vedi [display_rgb_drivers.md](display_rgb_drivers.md)). Proprietà chiave di questa integrazione:

- **Bus parallelo RGB a 16 bit** — 16 linee GPIO dati + HSYNC / VSYNC / DE / PCLK / retroilluminazione
- **Framebuffer in PSRAM obbligatorio** (`fb_in_psram = true`) — il controller del pannello RGB legge i pixel dalla PSRAM tramite DMA in modo continuo; `esp_lcd_panel_draw_bitmap()` copia i dati in quel buffer
- **Orientamento landscape nativo** — `DISP_ST7262_ORIENTATION_LANDSCAPE` è un puro passthrough senza `swap_xy` / `mirror`. Diversamente da `esp32s3_4827s043c`, dove il pannello è montato fisicamente ruotato di 90° e richiede una correzione dell'orientamento nel driver
- **Byte-swap in `st7262_flush()`** — `gfx.c` memorizza i pixel in RGB565 big-endian via SPI (convenzione condivisa tra tutte le schede). Il bus parallelo RGB richiede RGB565 nativo. `st7262_flush()` scambia ogni pixel in un buffer locale `scratch[SCREEN_WIDTH]` prima di chiamare `esp_lcd_panel_draw_bitmap()`. Usare un buffer di scratch, invece di eseguire lo swap in-place, impedisce corruzioni nelle operazioni di riempimento multi-riga in cui `gfx_hline()` / `gfx_fill_rect()` riutilizzano lo stesso buffer di riga su più chiamate successive a `st7262_flush()`

```mermaid
sequenceDiagram
    participant GFX as gfx.c (chiamante)
    participant FLUSH as st7262_flush()
    participant SCRATCH as scratch[SCREEN_WIDTH]
    participant DRAW as esp_lcd_panel_draw_bitmap()
    participant PSRAM as Framebuffer PSRAM

    GFX->>FLUSH: data[] RGB565 big-endian, numero di pixel
    FLUSH->>SCRATCH: scambio di ogni pixel nel RGB565 nativo
    FLUSH->>DRAW: (x0, y0, x1+1, y1+1, scratch)
    DRAW->>PSRAM: copia dei pixel nella regione del framebuffer
    Note over PSRAM: il DMA del pannello RGB legge in continuo → schermo
```

#### `gfx.c` — Livello grafico software

`gfx.c` fornisce tutte le primitive di disegno sopra il driver del pannello. Un singolo `line_buf[SCREEN_WIDTH]` statico viene riutilizzato per tutte le operazioni di riempimento orizzontale, così da evitare allocazioni per ogni riga.

| Funzione | Descrizione |
|---|---|
| `gfx_init()` | Nessuna operazione (lo snapshot è puramente su richiesta) |
| `gfx_clear(color)` | Riempimento a schermo intero mediante scansione orizzontale del buffer di riga |
| `gfx_draw_char(x,y,c,fg,bg)` | Carattere del font bitmap 12×24 (ritagliato ai limiti dello schermo) |
| `gfx_draw_string(x,y,str,fg,bg)` | Stringa terminata da null tramite ripetute chiamate a `gfx_draw_char()` |
| `gfx_hline(x,y,w,color)` | Linea orizzontale — una chiamata a `gfx_flush()` |
| `gfx_vline(x,y,h,color)` | Linea verticale — una `gfx_flush()` per riga |
| `gfx_rect(x,y,w,h,color)` | Contorno del rettangolo tramite quattro chiamate a linea |
| `gfx_fill_rect(x,y,w,h,color)` | Rettangolo pieno mediante scansione orizzontale di linee |
| `gfx_snapshot_begin(path)` | Apre il file dello snapshot, scrive l'intestazione di 8 byte, pre-riempie con zeri |
| `gfx_snapshot_end()` | Chiude il file dello snapshot |
| `snap_write(...)` | Invia i dati dei pixel all'offset di byte corretto nel file dello snapshot |

Tutte le chiamate di disegno passano dal wrapper interno `gfx_flush()`, che chiama `st7262_flush()` e, quando uno snapshot è attivo, chiama anche `snap_write()`.

---

### Sistema di input

Tutte e tre le sorgenti di input convergono su una singola chiamata a `dispatch_button(button_id_t)`:

```mermaid
flowchart LR
    ENC["Encoder rotativo\nencoder_read()"]
    PHY["Pulsanti fisici\nbutton_wait_press(100 ms)"]
    TCH["Touch\ntouch_read()"]
    HIT["touch_hint_hit_test(x, y)"]
    DISP["dispatch_button()"]
    UP["menu_move(-1)"]
    DOWN["menu_move(+1)"]
    EXEC["execute_selected_action()"]

    ENC -->|"clic > 0 → BTN_1"| DISP
    ENC -->|"clic < 0 → BTN_2"| DISP
    PHY --> DISP
    TCH --> HIT
    HIT -->|"BTN_1 / BTN_2 / BTN_3"| DISP
    DISP -->|BTN_1| UP
    DISP -->|BTN_2| DOWN
    DISP -->|BTN_3| EXEC
```

#### `touch.c` — Touch capacitivo GT911

Avvolge il componente condiviso `touch_gt911` (vedi [touch_drivers.md](touch_drivers.md)) e `bus_i2c`. Il GT911 riporta i propri `x_max` / `y_max` da registri di configurazione interni. Su questa scheda, questi valori **non** corrispondono alla risoluzione fisica del pannello (misurata approssimativamente 468×253 su hardware reale). Le coordinate grezze vengono riscalate in `touch_read()`:

```c
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

#### `touch_hint_hit_test(x, y)` — Zone touch dei pulsanti virtuali

Tre pulsanti virtuali vengono disegnati in `BTN_HINT_CX1`, `BTN_HINT_CX2` e `BTN_HINT_CX3` (raggruppati attorno al centro orizzontale dello schermo). Le zone di hit si estendono per l'intera altezza della barra dei suggerimenti. I confini delle colonne usano **i punti medi tra i centri dei pulsanti adiacenti** — non terzi uguali della larghezza dello schermo — perché terzi uguali assegnerebbero la colonna touch sbagliata a ogni pulsante su un canvas orizzontale largo in cui tutte le icone sono raggruppate vicino al centro:

```c
int boundary_1_2 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2;
int boundary_2_3 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2;
```

#### `buttons.c` — Driver del pulsante fisico

Calcola a runtime una maschera combinata dei pin GPIO con `GPIO_IS_VALID_GPIO()`. Se tutti e tre i pin dei pulsanti sono `GPIO_NUM_NC`, la maschera è `0` e `buttons_init()` restituisce immediatamente senza configurare alcun GPIO. `button_wait_press()` va quindi in timeout a ogni ciclo di polling, aggiungendo al loop principale solo la latenza di timeout configurata.

#### `encoder.c` — Encoder rotativo PCNT

Protegge da `GPIO_NUM_NC` su entrambi i pin dell'encoder prima di creare un'unità PCNT. Se è configurato, usa la decodifica completa in quadratura con `PULSES_PER_DETENT = 4` e azzera il contatore hardware dopo ogni lettura. Il timeout di 100 ms di `button_wait_press()` nel loop principale determina l'intervallo effettivo di polling dell'encoder.

#### `buzzer.c` — Buzzer bit-bang

Protegge da `GPIO_NUM_NC` sia in `buzzer_init()` sia in `buzzer_beep_short()`. Se è configurato, genera un'onda quadra a 2700 Hz per 40 ms usando `esp_rom_delay_us()`: non è necessario alcun peripheral LEDC/PWM.

---

### Gestione della scheda SD

#### `sdcard.c` — Scheda SD SPI

Si monta in `/sdcard` tramite `esp_vfs_fat_sdspi_mount()`. Il bus SPI viene inizializzato una volta sola e mantenuto attivo tra i cicli di mount/unmount: liberarlo e reinizializzarlo può interferire con il bus SPI del display sulle schede con bus condiviso. Il puntatore `card` viene impostato a `NULL` durante lo smontaggio per consentire un rimontaggio pulito dopo la sostituzione della scheda.

**File gestiti dall'app di factory:**

| Percorso | Ruolo |
|---|---|
| `/sdcard/esp3dfw.bin` | Immagine principale del firmware da flashare |
| `/sdcard/esp3dfw.ok` | Rinominato da `.bin` dopo un flash del firmware riuscito |
| `/sdcard/esp3dfw.bad` | Rinominato da `.bin` dopo un flash del firmware non riuscito |
| `/sdcard/ui_resources.bin` | Immagine della partizione delle risorse dell'interfaccia |
| `/sdcard/ui_resources.ok` | Rinominato da `.bin` dopo un flash delle risorse riuscito |
| `/sdcard/ui_resources.bad` | Rinominato da `.bin` dopo un flash delle risorse non riuscito |
| `/sdcard/snap###.raw` | Snapshot dello schermo (opzionale, `ENABLE_SNAPSHOT`) |

`probe_sd_files()` monta, controlla la presenza di entrambi i file, poi smonta. I flag risultanti `sd_has_fw` e `sd_has_res` governano la riga indicatore SD nell'intestazione del menu.

---

### Sistema menu

Il menu è un elenco piatto di voci `menu_item_t` con un cursore evidenziato in modalità immediate. Non esiste alcuno stato di widget conservato.

```mermaid
classDiagram
    class menu_item_t {
        +const char* label
        +menu_action_t action
        +uint16_t color
    }

    class menu_action_t {
        <<enumeration>>
        MENU_ACTION_BOOT_APP0
        MENU_ACTION_BOOT_APP1
        MENU_ACTION_SD_UPDATE_APP0
        MENU_ACTION_SD_UPDATE_APP1
        MENU_ACTION_SD_UPDATE_RES
    }

    menu_item_t --> menu_action_t
```

#### Layout dello schermo (canvas logico, orientamento verticale nel case della pulsantiera)

```
┌──────────────────────────────────────┐  y=0
│       Recovery vX.Y.Z                │  Title  (CYAN)
│  ────────────────────────────────    │  y=40  separator
│  Active: app0                        │  y=45  active partition (YELLOW)
│  SD: FW  RES                         │  y=68  SD file indicators
│  ────────────────────────────────    │  y=88  separator
│  ┌──────────────────────────────┐    │  y=94  MENU_START_Y
│  │  Boot app0                   │    │        34 px per item
│  ├──────────────────────────────┤    │
│  │  SD -> app0   ◀ HIGHLIGHTED  │    │        selected item
│  ├──────────────────────────────┤    │
│  │  SD -> resources             │    │
│  └──────────────────────────────┘    │
│  ────────────────────────────────    │  STATUS_Y − 7  separator
│      Power off to cancel             │  STATUS_Y  footer / status message
│  ────────────────────────────────    │  BTN_HINT_BASE_Y  separator
│  [↑ circle]  [↓ circle]  [✓ circle] │  Virtual button hints
└──────────────────────────────────────┘  y=SCREEN_HEIGHT
```

Le voci del menu vengono create dinamicamente dai risultati del rilevamento delle partizioni:

| Etichetta voce | Condizione |
|---|---|
| `Boot app0` | Sempre presente |
| `Boot app1` | Solo se la partizione `app1` esiste nella memoria flash |
| `SD -> app0` | Sempre presente |
| `SD -> app1` | Solo se la partizione `app1` esiste nella memoria flash |
| `SD -> resources` | Sempre presente |

---

### Azioni di aggiornamento SD

#### `action_sd_update(target_label)` — Flusso di flash del firmware

```mermaid
flowchart TD
    A["Trova partizione tramite etichetta"] --> B{"Partizione trovata?"}
    B -- No --> ERR1["show_status: Partizione non trovata"]
    B -- Sì --> C["sdcard_mount()"]
    C --> D{"Montata?"}
    D -- No --> ERR2["show_status: Nessuna scheda SD!"]
    D -- Sì --> E["fopen /sdcard/esp3dfw.bin"]
    E --> F{"File presente?"}
    F -- No --> ERR3["show_status: Nessun esp3dfw.bin su SD!"]
    F -- Sì --> G["fseek → ottieni la dimensione del file"]
    G --> H{"Dimensione valida\n> 0 e ≤ dimensione partizione?"}
    H -- No --> ERR4["show_status: Dimensione del firmware non valida!"]
    H -- Sì --> I["draw_flashing_screen()"]
    I --> J["esp_ota_begin()"]
    J --> K{"Avvio OTA OK?"}
    K -- No --> ERR5["show_status: Avvio OTA non riuscito!"]
    K -- Sì --> L["Ciclo di lettura/scrittura: blocchi da 1 KB\ndraw_progress(percent)"]
    L --> M{"Tutti i byte sono stati scritti?"}
    M -- No --> L
    M -- Sì --> N["esp_ota_end()"]
    N --> O["esp_ota_set_boot_partition()"]
    O --> P{"Tutto OK?"}
    P -- No --> FAIL["rename → .bad\ndraw_result(false)\nprobe_sd_files / draw_menu"]
    P -- Sì --> OK["rename → .ok\ndraw_result(true)\nesp_restart()"]
```

#### `action_sd_update_res()` — Flash delle risorse

Segue la stessa struttura, ma prende di mira la partizione di dati `ui_resources` usando `esp_partition_erase_range()` + `esp_partition_write()` invece dell'API OTA. Prima di cancellare, legge e registra un'intestazione di build opzionale di 16 byte (magic `ESP3` + stringa di 12 caratteri della variante scritta da `generate_resources.py`) per consentire il rilevamento anticipato delle discrepanze di variante senza effetti collaterali distruttivi.

---

### Sistema di snapshot (facoltativo — `ENABLE_SNAPSHOT`)

Quando è abilitato, **GPIO0 (il pulsante BOOT)** funge da innesco per lo snapshot. Questo pin è sempre disponibile sui moduli ESP32-S3, indipendentemente dalle periferiche presenti sulla scheda.

**Formato del file grezzo:**

| Byte | Contenuto |
|---|---|
| 0–3 | `SCREEN_WIDTH` come `uint32_t` little-endian |
| 4–7 | `SCREEN_HEIGHT` come `uint32_t` little-endian |
| 8 … fine | Pixel RGB565 grezzi, ordine dei byte nativo, row-major |

**Meccanismo di acquisizione:** `gfx_snapshot_begin()` apre il file di output, scrive l'intestazione di 8 byte e precompila l'area dei pixel con zeri. Il chiamante esegue quindi un **ridisegno completo dello schermo** — ogni chiamata a `gfx_flush()` instrada i dati dei pixel contemporaneamente al display e a `snap_write()`. `snap_write()` inverte la convenzione dei byte big-endian usata internamente da `gfx.c` riportandola al RGB565 nativo prima di scrivere all'offset di file corretto per ogni riga.

```mermaid
sequenceDiagram
    participant GPIO0 as GPIO0 (pulsante BOOT)
    participant CHECK as snapshot_check()
    participant SNAP as snapshot_take()
    participant SD as Scheda SD
    participant GFX as gfx.c (tutte le chiamate di disegno)
    participant DISP as Display

    GPIO0->>CHECK: level == 0 (premuto)
    CHECK->>CHECK: debounce 50 ms
    CHECK->>SNAP: chiamare snapshot_take()
    SNAP->>SD: sdcard_mount()
    SNAP->>GFX: gfx_snapshot_begin("/sdcard/snap###.raw")
    Note over GFX: File aperto, header di 8 byte scritto, zeri precompilati
    SNAP->>GFX: Ridisegno completo (draw_menu o draw_flashing_screen + draw_progress)
    GFX->>DISP: st7262_flush() per regione
    GFX->>SD: snap_write() per regione (un-swap dei byte, fseek all'offset di riga, fwrite)
    SNAP->>GFX: gfx_snapshot_end()
    Note over SD: File chiuso - s_snapshot_count++
    CHECK->>CHECK: Attendere il rilascio di GPIO0 + debounce di 50 ms
```

Gli snapshot possono essere convertiti in PNG usando `snap2png.py` presente in una scheda che include lo strumento (ad es. `boards/esp32s3_8048s070c/Factory/tools/raw2png/snap2png.py`).

---

### Sistema di logging

`factory_log.h` fornisce un gate di log a due livelli, indipendente dai livelli di log di `sdkconfig`:

| Macro / Chiamata | `FACTORY_LOG_LEVEL == 1` | `FACTORY_LOG_LEVEL == 0` |
|---|---|---|
| `FACTORY_LOGD(tag, fmt, …)` | → `ESP_LOGI()` | → `do {} while(0)` vuoto |
| `ESP_LOGE` / `ESP_LOGW` | Sempre attivo | Sempre attivo |
| `factory_log_silence_sd_stack()` | Disattiva 8 tag SD/FAT a runtime | Disattiva 8 tag SD/FAT a runtime |

`FACTORY_LOG_LEVEL` viene impostato a tempo di compilazione da `ENABLE_FACTORY_DEBUG_LOG` in `Factory/CMakeLists.txt`. I log interni di ESP-IDF emessi prima di `app_main()` (banner di avvio, scansione delle partizioni, inizializzazione del driver di flash) vengono disattivati separatamente tramite `sdkconfig.prod_log`, applicato da `cmake/targets.cmake` quando il logging di debug è disattivato — non possono essere gestiti a runtime perché vengono emessi prima che `app_main()` venga eseguito.

Vedi [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) per i principali pattern di logging del firmware.

---

## Diagrammi del flusso di dati

### Percorso dei dati di flash del firmware

```mermaid
flowchart LR
    subgraph SD_Card["Scheda SD  (SPI VFS)"]
        BIN["/sdcard/esp3dfw.bin\nlettura binaria · blocchi da 1 KB"]
    end
    subgraph CPU_Buf["CPU  (buffer dello stack)"]
        BUF["uint8_t buf[1024]"]
    end
    subgraph Flash["Memoria flash interna"]
        OTA_PART["app0 / app1\npartizione OTA"]
    end
    BIN -->|fread| BUF
    BUF -->|esp_ota_write| OTA_PART
    OTA_PART -.->|"esp_ota_set_boot_partition + esp_restart()"| OTA_PART
```

### Percorso dei dati dei pixel del display

```mermaid
flowchart LR
    subgraph GFX_Layer["gfx.c"]
        LB["line_buf[SCREEN_WIDTH]\nstatic · RGB565 big-endian"]
    end
    subgraph ST7262_Layer["st7262.c · st7262_flush()"]
        SCR["scratch[SCREEN_WIDTH]\nnativo RGB565 dopo byte-swap"]
        DRAW["esp_lcd_panel_draw_bitmap()"]
    end
    subgraph PSRAM_FB["PSRAM"]
        FB["Framebuffer del pannello RGB\nDMA continuo verso LCD"]
    end
    LB -->|"gfx_flush() passa il puntatore"| SCR
    SCR -->|"(v >> 8) | (v << 8) per pixel"| SCR
    SCR --> DRAW
    DRAW --> FB
```

### Mappatura delle coordinate touch

```mermaid
flowchart LR
    subgraph GT911_HW["Hardware GT911"]
        RAW["x / y grezzi\n0..x_max / 0..y_max\n(~468 × 253 riportati dal dispositivo)"]
    end
    subgraph TOUCH_C["touch.c"]
        SCALE["x = raw_x × SCREEN_WIDTH  / x_max\ny = raw_y × SCREEN_HEIGHT / y_max"]
    end
    subgraph MAIN_C["main.c"]
        HIT["touch_hint_hit_test(x, y)\n→ BTN_1 / BTN_2 / BTN_3 / BTN_NONE"]
    end
    RAW --> SCALE
    SCALE --> HIT
```

---

## Build e configurazione

### Flag di funzionalità CMake (`Factory/CMakeLists.txt`)

| Flag | Effetto |
|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | `FACTORY_LOG_LEVEL=1`; alza il limite superiore dei log di sdkconfig a `INFO` |
| `ENABLE_SNAPSHOT` | Aggiunge la cattura dello schermo su SD attivata da GPIO0 |
| `ENABLE_CUSTOM_BOOT_LOADER` | **Non utilizzato** su questa scheda |

### Requisiti di `sdkconfig`

| Chiave | Valore richiesto | Motivo |
|---|---|---|
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` | `y` | `esp_flash_erase_region()` punta a un indirizzo inferiore alla prima partizione (`0xB000`) |
| `CONFIG_SPIRAM` | `y` | Il pannello RGB ST7262 richiede il framebuffer in PSRAM (`fb_in_psram = true`) |

---

## Relazioni con altri moduli

| Modulo | Relazione |
|---|---|
| [esp32s3_8048s050c_bsp.md](esp32s3_8048s050c_bsp.md) | **Gemello** — BSP per il firmware principale sulla stessa scheda; condivide `hw_config.h`, `disp_st7262` e `touch_gt911`, ma occupa una partizione flash diversa |
| [esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md) | **Gemello quasi identico** — stessa architettura factory (ST7262 + GT911, orientamento orizzontale nativo) per la variante da 4,3 pollici |
| [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | **Implementazione di riferimento** — strutturalmente identica; differisce solo per il driver del pannello (ILI9341 vs ST7262), il controller touch (XPT2046 vs GT911) e il popolamento delle periferiche |
| [esp32s3_8048s070c_factory_app.md](esp32s3_8048s070c_factory_app.md) | **Gemello** — stesso pattern factory per la variante da 7 pollici |
| [display_rgb_drivers.md](display_rgb_drivers.md) | **Dipendenza** — componente `disp_st7262` incapsulato da `st7262.c` |
| [touch_drivers.md](touch_drivers.md) | **Dipendenza** — componenti `touch_gt911` e `bus_i2c` incapsulati da `touch.c` |
| [esp32s3_8048s050c_build_scripts.md](esp32s3_8048s050c_build_scripts.md) | **Gemello** — script di build Python per le varianti del firmware di questa scheda |

---

## Scelte di progettazione principali

### Nessun bootloader personalizzato

Le schede con un pulsante BOOT/RESET fisico (ad es. `pibot_pendant_v1_0`) rilevano una pressione prolungata in un hook del bootloader personalizzato per passare autonomamente alla partizione factory. L'ESP32S3-8048S050C non ha questo pulsante, quindi si entra nella partizione factory **solo** tramite il comando `[ESP444]FACTORY` del firmware principale, che:

1. Esegue il backup dei dati OTA correnti in `OTADATA_BACKUP_OFFSET`
2. Chiama `esp_ota_set_boot_partition("factory")` + `esp_restart()`

La logica di `restore_otadata_from_backup()` è identica su tutte le schede, indipendentemente dal modo in cui entrano nella partizione factory.

### Doppio byte swap tra `gfx.c` e `st7262.c`

`gfx.c` è condiviso da tutte le app factory di questo progetto. Applica una sola volta il byte swap SPI big-endian, in linea con l'aspettativa nativa dei pixel di ogni pannello collegato via SPI (ILI9341, ST7796, …). Il bus parallelo RGB ST7262 è l'unico tipo di pannello che richiede RGB565 little-endian nativo, quindi `st7262.c` inverte lo swap localmente in `st7262_flush()`, mantenendo `gfx.c` invariato in tutte le varianti della scheda.

### Voci del menu SD sempre presenti

Le voci del menu di aggiornamento SD vengono sempre compilate, indipendentemente dal fatto che `probe_sd_files()` abbia trovato i file all'avvio. Il probe SD è un controllo best-effort; l'utente può inserire la scheda SD dopo l'avvio. Quando un file è assente al momento dell'azione, `action_sd_update()` e `action_sd_update_res()` mostrano uno stato di errore chiaro e terminano senza alcun effetto collaterale distruttivo.
