---
title: "esp32s3_8048s043c — Applicazione Factory / di recupero"
---

# esp32s3_8048s043c — Applicazione Factory / di recupero

## Introduzione

Il modulo `esp32s3_8048s043c_factory` è il firmware di recupero autonomo per la scheda **ESP32-S3 8048S043C**: una scheda LCD touch capacitiva da 800 × 480 pilotata da un pannello RGB-parallel ST7262 e da un controller touch GT911 I2C.

A differenza delle schede che entrano in modalità di recupero tenendo premuto un pulsante fisico all'accensione (ad es. `pibot_pendant_v1_0`), **questa scheda non ha pulsanti fisici, encoder o buzzer montati**: tutte e tre le periferiche sono cablate su `GPIO_NUM_NC`. Il recupero viene avviato esclusivamente tramite il comando software `[ESP444]FACTORY` emesso dal firmware principale, che esegue il backup della partizione OTA-data prima di cambiare la partizione di boot in `factory`. L'applicazione factory ripristina quindi tale backup all'avvio, così che un successivo ciclo di spegnimento e accensione rientri nella partizione dell'applicazione corretta.

L'applicazione factory è completamente autonoma: implementa la propria pila grafica leggera (senza LVGL), il proprio driver touch e il proprio driver del display, tutti realizzati senza alcuna dipendenza dall'infrastruttura del firmware principale.

> **Differenza chiave della scheda rispetto alle app factory simili:** lo ST7262 è un pannello RGB-parallel che richiede un framebuffer in PSRAM. Tutte le altre schede portate finora usano pannelli SPI (ST7796, ILI9341, ILI9485). Questo significa che `st7262_flush()` deve invertire l'ordine dei byte prima di chiamare `esp_lcd_panel_draw_bitmap()`, mentre i pannelli SPI consumano direttamente i dati big-endian sulla linea.

---

## Posizione del modulo

```
boards/esp32s3_8048s043c/Factory/
├── main/
│   ├── main.c            # App entry point, recovery menu, OTA actions
│   ├── gfx.c             # Graphics primitives + optional snapshot capture
│   ├── st7262.c          # ST7262 RGB-parallel display driver wrapper
│   ├── touch.c           # GT911 I2C touch controller wrapper
│   ├── touch.h           # touch_point_t type + API declaration
│   ├── sdcard.c          # SD card mount / unmount (SPI, FAT-VFS)
│   ├── buttons.c         # Button driver (no-op on this board)
│   ├── buzzer.c          # Buzzer driver (no-op on this board)
│   ├── encoder.c         # Rotary encoder driver (no-op on this board)
│   └── factory_log.h     # Compile-time debug logging gate
├── CMakeLists.txt
└── sdkconfig             # Base sdkconfig (+ sdkconfig.prod_log overlay)
```

> **Nessuna directory di bootloader personalizzata:** questa scheda non ha alcun pulsante fisico da rilevare all'accensione, quindi `ENABLE_CUSTOM_BOOT_LOADER` non è impostato e non esiste la cartella `custom_bootloader/` o `bootloader_components/`. Il contratto di backup/ripristino dei dati OTA è soddisfatto interamente in software.

---

## Panoramica dell'architettura

```mermaid
block-beta
  columns 3

  block:hardware["Hardware"]:1
    ST7262["ST7262\nPannello RGB parallelo\n800×480 orizzontale nativo"]
    GT911["GT911\nTouch capacitivo I2C"]
    SDCARD["SD Card\nSPI / FAT-VFS"]
    NOPHY["Pulsanti / Encoder / Buzzer\n(GPIO_NUM_NC - non montato)"]
  end

  block:drivers["Wrapper dei driver"]:1
    st7262c["st7262.c\nInit + flush pannello RGB\n(framebuffer PSRAM)"]
    touchc["touch.c\nConfigurazione + lettura GT911\n+ ridimensionamento coordinate"]
    sdcardc["sdcard.c\nBus SPI + montaggio FAT"]
    buttonsc["buttons.c\n(protegge GPIO_NUM_NC)"]
    buzzerc["buzzer.c\n(protegge GPIO_NUM_NC)"]
    encoderc["encoder.c\n(protegge GPIO_NUM_NC)"]
  end

  block:app["Applicazione"]:1
    gfxc["gfx.c\nRendering dei pixel\n+ cattura su SD"]
    mainc["main.c\nMenu di recovery\nOTA + flash su SD\nNavigazione touch"]
    factorylog["factory_log.h\nGate di log condizionale"]
  end

  ST7262 --> st7262c
  GT911 --> touchc
  SDCARD --> sdcardc
  NOPHY --> buttonsc
  NOPHY --> buzzerc
  NOPHY --> encoderc

  st7262c --> gfxc
  touchc --> mainc
  sdcardc --> mainc
  buttonsc --> mainc
  buzzerc --> mainc
  encoderc --> mainc
  gfxc --> mainc
  factorylog --> mainc
```

---

## Flusso di avvio e inizializzazione

```mermaid
flowchart TD
    A([Accensione\ntramite trigger software ESP444]) --> B[app_main]
    B --> C[factory_log_silence_sd_stack\nSilenzia i tag SD/FAT di ESP-IDF]
    C --> D[restore_otadata_from_backup\nverifica 0xB000 per il magic 0xAA55AA55]

    D --> E{Backup trovato?}
    E -- No --> F[Salta il ripristino]
    E -- Sì --> G[Leggi le due voci OTA\ndal backup @ 0xB000]
    G --> H{Entrambe le voci\ntutte 0xFF?}
    H -- Sì --> I[Salta la scrittura]
    H -- No --> J[Cancella otadata\n@ 0x10000 + 0x11000]
    J --> K[Riscrivi le voci\nnel settori otadata]
    K --> I
    I --> L[Cancella settore di backup\n@ 0xB000]

    F --> M
    L --> M[st7262_init\nGPIO retroilluminazione + pannello RGB + FB PSRAM]
    M --> N{Inizializzazione OK?}
    N -- No --> O[abort dopo lo svuotamento UART di 200 ms]
    N -- Sì --> P[st7262_backlight ON\ngfx_init]
    P --> Q[buttons_init\nencoder_init\ntouch_init\nbuzzer_init]
    Q --> R[Rileva partizione app1]
    R --> S[Costruire l'array menu_items]
    S --> T[probe_sd_files\nrileva esp3dfw.bin + ui_resources.bin]
    T --> U[draw_menu]
    U --> V([Ciclo eventi principale])
```

---

## Ciclo eventi principale — Smistamento degli input

Tutte le sorgenti di input sono unificate attraverso `dispatch_button(button_id_t)`, quindi i pulsanti fisici, le rotazioni dell'encoder e i pulsanti touch virtuali producono risultati identici. Su questa scheda, i pulsanti fisici e l'encoder restituiscono sempre `BTN_NONE` / 0.

```mermaid
flowchart LR
    LOOP([Tick del ciclo]) --> SNAP

    subgraph opt ["ENABLE_SNAPSHOT (facoltativo)"]
        SNAP[snapshot_check\nGPIO0 debounce]
    end

    SNAP --> ENC[encoder_read\nPCNT impulsi ÷ 4]
    ENC --> |CW → menu_move −1\nCCW → menu_move +1| LOOP2[ ]
    ENC --> BTN[button_wait_press\n100 ms timeout]
    BTN --> |BTN_1/2/3| DISPATCH
    BTN --> TCH[touch_read\nGT911 polling]
    TCH --> |non premuto| LOOP
    TCH --> HIT[touch_hint_hit_test\nx/y → BTN_1/2/3 virtuali]
    HIT --> |BTN_NONE| LOOP
    HIT --> |vbtn| FB[draw_button_hint_pressed\nbuzzer_beep_short\n80 ms di ritardo\ndraw_button_hints]
    FB --> DISPATCH[dispatch_button]
    DISPATCH --> |BTN_1| UP[menu_move −1\n← Su]
    DISPATCH --> |BTN_2| DN[menu_move +1\n← Giù]
    DISPATCH --> |BTN_3| EX[execute_selected_action]
    UP --> LOOP
    DN --> LOOP
    EX --> LOOP
```

---

## Sistema dei menu

### Tipo di voce di menu

```c
typedef struct {
    const char *label;      // Text shown in the menu list
    menu_action_t action;   // Action executed on BTN_3 / touch OK
    uint16_t color;         // Foreground color when not selected
} menu_item_t;
```

### Azioni di menu disponibili

| Azione | Visualizzata quando | Descrizione |
|---|---|---|
| `MENU_ACTION_BOOT_APP0` | Sempre | `esp_ota_set_boot_partition("app0")` → `esp_restart()` |
| `MENU_ACTION_BOOT_APP1` | la partizione `app1` esiste | `esp_ota_set_boot_partition("app1")` → `esp_restart()` |
| `MENU_ACTION_SD_UPDATE_APP0` | Sempre | Flasha `/sdcard/esp3dfw.bin` su `app0` tramite l'API OTA |
| `MENU_ACTION_SD_UPDATE_APP1` | `app1` esiste | Flasha `/sdcard/esp3dfw.bin` su `app1` tramite l'API OTA |
| `MENU_ACTION_SD_UPDATE_RES` | Sempre | Flasha `/sdcard/ui_resources.bin` nella partizione `ui_resources` |

> Questa scheda viene fornita solo con `app0`; il ramo `app1` è compilato ma le voci di menu relative vengono soppresse a runtime se la partizione è assente.

---

## Backup e ripristino dei dati OTA

Questa scheda non usa un bootloader personalizzato. `esp444.cpp` del firmware principale scrive il backup dell'otadata prima di passare alla partizione factory; `restore_otadata_from_backup()` viene eseguita come primissima operazione in `app_main()`.

Vedi [factory_update_actions_otadata.md](factory_update_actions_otadata.md) per il progetto generale di backup/ripristino. Le costanti specifiche della scheda sono:

| Constante | Valore | Vincolo |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Posizione standard dell'otadata su ESP32-S3 |
| `OTADATA_SECTOR_SIZE` | `0x1000` (4 KB) | Due settori (uno per slot OTA) |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Dopo la fine del bootloader, prima della tabella delle partizioni (`0xC000`) |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Offset all'interno del settore di backup |
| `BACKUP_MAGIC` | `0xAA55AA55` | Valore sentinella corrispondente esattamente a `esp444.cpp` |

> ⚠️ **`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` obbligatorio.** L'app factory scrive in `0xB000`, che si trova sotto la prima partizione. Il `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS` predefinito di ESP-IDF interromperebbe questa scrittura. Il sdkconfig factory deve abilitare `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`. Questo è intenzionale: l'app factory è uno strumento di recupero privilegiato.

```mermaid
sequenceDiagram
    participant MF as Firmware principale\nesp444.cpp
    participant Flash as SPI Flash
    participant FA as App factory\nmain.c

    MF->>Flash: Lettura delle voci otadata @ 0x10000
    MF->>Flash: Scrittura delle voci nel backup @ 0xB000
    MF->>Flash: Scrittura del magic 0xAA55AA55 @ 0xB040
    MF->>Flash: esp_ota_set_boot_partition(factory)
    MF->>MF: esp_restart()

    Note over FA: Avvio dell'app factory (app_main)

    FA->>Flash: Lettura del magic @ 0xB040
    alt Magic valido (0xAA55AA55)
        FA->>Flash: Lettura di entry1, entry2 da 0xB000
        FA->>Flash: Cancellazione di otadata @ 0x10000 e 0x11000
        FA->>Flash: Scrittura delle voci nei settori otadata
        FA->>Flash: Cancella settore di backup @ 0xB000
    else Nessun backup valido
        FA->>FA: Salta il ripristino - continua normalmente
    end
    FA->>FA: Procedi con l'inizializzazione del display e il menu
```

---

## Flusso di aggiornamento del firmware da SD

Vedi anche [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) per la descrizione di questo pattern tra le diverse schede.

```mermaid
flowchart TD
    START([action_sd_update\ntarget_label]) --> FIND[esp_partition_find_first\nAPP per etichetta]
    FIND --> |Non trovato| E1[show_status: Partizione non trovata]
    FIND --> MOUNT[sdcard_mount]
    MOUNT --> |Fallito| E2[show_status: Nessuna scheda SD]
    MOUNT --> OPEN[fopen /sdcard/esp3dfw.bin]
    OPEN --> |Fallito| E3[show_status: esp3dfw.bin non presente su SD]
    OPEN --> SIZE[fseek SEEK_END\ncontrolla dimensione ≤ dimensione della partizione]
    SIZE --> |Non valido| E4[show_status: Dimensione firmware non valida]
    SIZE --> FLASH[draw_flashing_screen\nesp_ota_begin]
    FLASH --> LOOP["Loop: fread 1 KB\nesp_ota_write\ndraw_progress(%)"]
    LOOP --> |Errore di lettura/scrittura| FAIL
    LOOP --> |Tutti i byte scritti| OTAEND[esp_ota_end\nesp_ota_set_boot_partition]
    OTAEND --> |Fallito| FAIL
    OTAEND --> OK[draw_result: Successo\nrename → esp3dfw.ok\nsdcard_unmount\n2 s\nesp_restart]
    FAIL[draw_result: FALLITO\nrename → esp3dfw.bad\nsdcard_unmount\n3 s\ndraw_menu]
```

---

## Flusso di aggiornamento delle risorse da SD

```mermaid
flowchart TD
    START([action_sd_update_res]) --> FIND[esp_partition_find_first\nDATA: ui_resources]
    FIND --> |Non trovato| E1[show_status: nessuna partizione ui_resources]
    FIND --> MOUNT[sdcard_mount]
    MOUNT --> |Fallito| E2[show_status: nessuna scheda SD]
    MOUNT --> OPEN[fopen /sdcard/ui_resources.bin]
    OPEN --> |Fallito| E3[show_status: nessun ui_resources.bin]
    OPEN --> HDR["Lettura header di build di 16 byte\nregistra la stringa di variante se magic == 'ESP3'"]
    HDR --> SIZE[Verifica che la dimensione del file sia ≤ dimensione della partizione]
    SIZE --> |Non valido| E4[show_status: dimensione res non valida]
    SIZE --> ERASE[esp_partition_erase_range\nintera partizione ui_resources]
    ERASE --> |Fallito| FAIL
    ERASE --> LOOP["Ciclo: fread 1 KB\nesp_partition_write\ndraw_progress(%)"]
    LOOP --> |Errore| FAIL
    LOOP --> |Completato| OK[draw_result: Completato\nrename → ui_resources.ok\nsdcard_unmount\n2 s\nesp_restart]
    FAIL[draw_result: Fallito\nrename → ui_resources.bad\nsdcard_unmount\n3 s\ndraw_menu]
```

---

## Driver del display — `st7262.c`

Wrapper leggero del componente condiviso `hardware/drivers_video_rgb/disp_st7262`. Vedi [display_drivers_rgb.md](display_drivers_rgb.md) per il riferimento del driver condiviso.

### In cosa questa scheda differisce dalle schede con pannello SPI

| Aspetto | Schede SPI (ST7796 / ILI9341 / ILI9485) | Questa scheda — ST7262 RGB |
|---|---|---|
| Framebuffer | Nessuno (pixel in streaming via DMA SPI) | PSRAM obbligatoria (`fb_in_psram=true`) |
| API di disegno | `lcd_panel_draw_bitmap` → transazione SPI | `esp_lcd_panel_draw_bitmap` → copia in PSRAM |
| Ordine dei byte | Big-endian sulla linea (convenzione SPI) | Endian nativo in PSRAM |
| Retroilluminazione | Spesso PWM / LEDC | Semplice toggle GPIO (`TFT_LED`) |
| Orientamento | Spesso ruotato di 90° (involucri verticali) | Orizzontale nativo — `DISP_ST7262_ORIENTATION_LANDSCAPE` (pass-through puro, senza `swap_xy/mirror`) |

### Byte-Swap in `st7262_flush()`

`gfx.c` scrive i pixel in **RGB565 big-endian** (convenzione condivisa su tutte le schede). `st7262_flush()` deve annullare lo swap riportandoli all'ordine nativo per il framebuffer in PSRAM:

```c
for (size_t i = 0; i < count; i++) {
    uint16_t v = data[i];
    scratch[i] = (uint16_t)((v >> 8) | (v << 8));  // big-endian → native
}
esp_lcd_panel_draw_bitmap(s_panel, x0, y0, x1 + 1, y1 + 1, scratch);
```

Si usa un buffer locale `scratch[SCREEN_WIDTH]` invece dello swap in-place perché `gfx_hline()` / `gfx_fill_rect()` / `gfx_clear()` riempiono `line_buf` **una volta sola** e chiamano `gfx_flush()` una volta per riga con lo **stesso puntatore**: lo swap in-place produrrebbe righe con colori errati in modo alternato, a ogni chiamata alternata.

---

## Livello grafico — `gfx.c`

Un renderer di pixel minimale, senza LVGL. Vedi [factory_graphics.md](factory_graphics.md) per la descrizione del design comune a tutte le schede.

### Pipeline di rendering

```mermaid
flowchart LR
    APP["Applicazione\ngfx_clear / gfx_fill_rect\ngfx_draw_string / gfx_rect\ngfx_hline / gfx_vline"] --> PREP["gfx.c\nByte-swap del colore → big-endian\nRiempi line_buf[SCREEN_WIDTH] statico"]
    PREP --> FLUSH["gfx_flush(x0,y0,x1,y1,data,count)"]
    FLUSH --> ST7262["st7262_flush()\nUn-swap → endian nativo\nin scratch[SCREEN_WIDTH]\nesp_lcd_panel_draw_bitmap"]
    FLUSH --> |ENABLE_SNAPSHOT| SNAP["snap_write()\nfseek all'offset del pixel\nfwrite RGB565 nativo"]
    ST7262 --> PANEL["Pannello ST7262\nFramebuffer PSRAM\n→ schermo"]
    SNAP --> FILE["/sdcard/snap###.raw"]
```

### Formato del file di snapshot (`ENABLE_SNAPSHOT`)

| Offset | Dimensione | Contenuto |
|---|---|---|
| 0 | 4 B | Larghezza in pixel (`uint32` little-endian) |
| 4 | 4 B | Altezza in pixel (`uint32` little-endian) |
| 8 | W × H × 2 B | Pixel RGB565 grezzi, endian nativo, row-major |

Convertilo in PNG con `tools/images_converter/raw2png.py`. Vedi [factory_snapshot.md](factory_snapshot.md) per il design completo dello snapshot.

---

## Driver touch — `touch.c`

Wrapper sul componente condiviso `hardware/common/drivers/touch_gt911`. Vedi [factory_touch.md](factory_touch.md) per il pattern del driver touch tra schede e [touch_controllers.md](touch_controllers.md) per il driver hardware GT911 condiviso.

### Ridimensionamento delle coordinate GT911

I registri interni `x_max` / `y_max` del GT911 **non** corrispondono alla risoluzione fisica del pannello 800 × 480 su questa scheda (misurata in circa 468 × 253 su hardware reale). Le coordinate grezze devono essere ridimensionate:

```c
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

Questo è identico al modo in cui il `board_init.c` del firmware principale gestisce lo stesso controller (vedi [esp32s3_8048s043c.md](esp32s3_8048s043c.md)).

### Hit-testing dei pulsanti virtuali

Tre icone di pulsanti virtuali (freccia verso l'alto / freccia verso il basso / spunta) vengono disegnate nell'area della barra inferiore. `touch_hint_hit_test()` associa una coordinata touch grezza a un `button_id_t` usando i punti medi delle colonne tra i centri effettivi delle icone — **non** una semplice divisione della larghezza dello schermo ÷ 3, che assegnerebbe in modo errato le icone raggruppate su un canvas largo 800 px:

```
SCREEN_WIDTH = 800 px

BTN_HINT_CX1 = 400 − 100 = 300   (BTN_1 — Up)
BTN_HINT_CX2 = 400               (BTN_2 — Down)
BTN_HINT_CX3 = 400 + 100 = 500   (BTN_3 — OK)

boundary_1_2 = (300 + 400) / 2 = 350
boundary_2_3 = (400 + 500) / 2 = 450

x < 350  →  BTN_1 (Up)
x < 450  →  BTN_2 (Down)
x ≥ 450  →  BTN_3 (OK)
```

---

## Layout dello schermo

```
y=  0  ┌────────────────────────────────────────────────────────────────────────────┐
       │ ╔══════════════════════════════════════════════════════════════════════════╗ │
       │ ║                Recovery <version>               ← title, cyan           ║ │
       │ ╚══════════════════════════════════════════════════════════════════════════╝ │
y= 40  │────────────────────────────────────────────────────────────────────────────│ hline
y= 45  │             Active: <partition label>             ← yellow                  │
y= 68  │ SD:   FW (green)   RES (cyan)                   ← right-aligned SD status  │
y= 88  │────────────────────────────────────────────────────────────────────────────│ hline
y= 94  │ ┌──────────────────────────────────────────────────────────────────────┐    │ ← MENU_START_Y
       │ │ ▶ Boot app0          ← highlight box (dark blue) + bright-blue text  │    │   item 0, h=34
       │ └──────────────────────────────────────────────────────────────────────┘    │
       │   SD -> app0           ← green                                              │   item 1
       │   SD -> app1           ← green  (if app1 exists)                           │   item 2
       │   SD -> resources      ← cyan                                               │   item 3
       │                                                                              │
       │────────────────────────────────────────────────────────────────────────────│ STATUS_Y−7 hline
STATUS_Y  │   Power off to cancel   OR   <status message>  ← footer zone            │
BTN_BASE  │━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ │ separator
       │       ⬆ blue (CX1=300)      ⬇ blue (CX2=400)      ✓ green (CX3=500)       │ virtual btns
y=480  └────────────────────────────────────────────────────────────────────────────┘
```

### Costanti del layout

| Costante | Valore | Derivazione |
|---|---|---|
| `MENU_START_Y` | `94` | Scala ×0.85 dalle schede di riferimento 320×480 in verticale |
| `MENU_ITEM_H` | `34` | Altezza della riga dell'elemento (include 2 px di spazio) |
| `MENU_PAD_X` | `20` | Margine orizzontale |
| `FONT_WIDTH` | `12` | Larghezza della colonna del font monospazio (`font12x24`) |
| `FONT_HEIGHT` | `24` | Altezza della riga del font monospazio |
| `BTN_CIRCLE_R` | `30` | Raggio del cerchio del pulsante virtuale |
| `BTN_HINT_CX1/2/3` | `300 / 400 / 500` | Centri delle icone (raggruppati attorno a `SCREEN_WIDTH/2 = 400`) |

---

## Driver della scheda SD — `sdcard.c`

La scheda SD usa SPI (non SDIO) con il layer FAT-VFS di ESP-IDF, montata in `/sdcard`. Vedi [factory_sdcard.md](factory_sdcard.md) per il pattern trasversale alle schede.

### Ciclo di vita dei file SD

| File | Stato dopo un flash riuscito | Stato dopo un flash non riuscito |
|---|---|---|
| `/sdcard/esp3dfw.bin` | Rinominato in `esp3dfw.ok` | Rinominato in `esp3dfw.bad` |
| `/sdcard/ui_resources.bin` | Rinominato in `ui_resources.ok` | Rinominato in `ui_resources.bad` |
| `/sdcard/snap###.raw` | Creato dalla funzione snapshot | — |

> Il bus SPI viene inizializzato una sola volta e non viene mai liberato tra i cicli di mount/unmount, per evitare interferenze con altre periferiche SPI (pattern condiviso da tutti i driver SD factory).

---

## Driver delle periferiche fisiche

Tutti e tre i driver delle periferiche seguono lo stesso pattern di protezione: controllano `GPIO_NUM_NC` e diventano operazioni nulle su questa scheda. Il codice è identico a quello delle altre schede, quindi funziona invariato se questi componenti dovessero essere montati.

Vedi [factory_buttons.md](factory_buttons.md), [factory_encoder.md](factory_encoder.md) e [factory_buzzer.md](factory_buzzer.md) per le descrizioni dei driver trasversali alle schede.

| Driver | Pin | Comportamento su questa scheda |
|---|---|---|
| `buttons.c` — `buttons_init()` | `BUTTON_1/2/3_PIN = GPIO_NUM_NC` | `pin_mask == 0` → ritorno anticipato; `button_wait_press()` restituisce sempre `BTN_NONE` dopo il timeout |
| `encoder.c` — `encoder_init()` | `ENCODER_A/B_PIN = GPIO_NUM_NC` | `!GPIO_IS_VALID_GPIO()` → salta PCNT; `encoder_read()` restituisce sempre `0` |
| `buzzer.c` — `buzzer_beep_short()` | `BUZZER_PIN = GPIO_NUM_NC` | `!GPIO_IS_VALID_GPIO()` → ritorno anticipato |

---

## Funzione snapshot (`ENABLE_SNAPSHOT`)

Un meccanismo opzionale di cattura dello schermo, attivato premendo il pulsante BOOT (`GPIO_NUM_0`). Vedi [factory_snapshot.md](factory_snapshot.md) per la descrizione completa.

```mermaid
flowchart TD
    CHK[snapshot_check] --> G0{GPIO0 == 0?}
    G0 -- No --> RET([return])
    G0 -- Sì --> DEB1[50 ms di debounce]
    DEB1 --> G0B{Ancora premuto?}
    G0B -- No --> RET
    G0B -- Sì --> MT[sdcard_mount]
    MT --> NUM[snap_find_next_number\nprimo snap###.raw non su SD]
    NUM --> BEGIN[gfx_snapshot_begin\ncrea file, scrive header,\npre-imposta zeri]
    BEGIN --> RDR{s_snap_in_flash?}
    RDR -- Sì --> FP[draw_flashing_screen\ndraw_progress ultimo %]
    RDR -- No --> MP[draw_menu\nshow_status se in attesa]
    FP --> END[gfx_snapshot_end\nchiude file]
    MP --> END
    END --> WAIT[Attendere il rilascio di GPIO0 + 50 ms]
    WAIT --> RET
```

`snapshot_check()` viene chiamata:
- A ogni ciclo del loop principale
- All'inizio di `action_sd_update()` (prima dell'avvio OTA)
- A ogni aggiornamento di avanzamento durante il flash del firmware / delle risorse
- Al termine di `draw_result()`

---

## Registrazione — `factory_log.h`

Vedi [factory_logging.md](factory_logging.md) per la progettazione della registrazione cross-scheda. Questa scheda segue lo schema standard.

| Macro | Attiva quando | Corrisponde a |
|---|---|---|
| `ESP_LOGE` / `ESP_LOGW` | Sempre | Errore / avviso ESP-IDF |
| `FACTORY_LOGD(tag, fmt, ...)` | `FACTORY_LOG_LEVEL != 0` | `ESP_LOGI` |
| `FACTORY_LOGD(tag, fmt, ...)` | `FACTORY_LOG_LEVEL == 0` | Nessuna operazione |

`factory_log_silence_sd_stack()` silenzia a runtime i seguenti tag ESP-IDF: `sdmmc`, `vfs_fat_sdmmc`, `sdmmc_periph`, `sdmmc_req`, `sdmmc_common`, `fatfs`, `sdspi`, `sd_diskio`.

---

## Configurazione della build

| Opzione CMake | Effetto |
|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | `FACTORY_LOG_LEVEL=1` → `FACTORY_LOGD` attiva; limite di log di sdkconfig innalzato a INFO |
| `ENABLE_SNAPSHOT` | Compila il trigger snapshot GPIO0 e `gfx_snapshot_begin/end/snap_write` |
| `ENABLE_CUSTOM_BOOT_LOADER` | **Non impostata** su questa scheda — nessun hook del bootloader |

Quando `ENABLE_FACTORY_DEBUG_LOG` è OFF, `sdkconfig.prod_log` viene applicato sopra il `sdkconfig` base, silenziando i log di avvio di ESP-IDF emessi prima di `app_main()`.

---

## Sequenza di interazione tra i componenti

```mermaid
sequenceDiagram
    participant ML as Ciclo principale
    participant ENC as encoder.c
    participant BTN as buttons.c
    participant TCH as touch.c / GT911
    participant GFX as gfx.c
    participant DSP as st7262.c
    participant SD as sdcard.c
    participant OTA as ESP-IDF OTA

    ML->>ENC: encoder_read() → 0 (nessun encoder)
    ML->>BTN: button_wait_press(100 ms) → BTN_NONE
    ML->>TCH: touch_read()
    TCH-->>ML: {pressed=true, x=410, y=440}
    ML->>ML: touch_hint_hit_test(410, 440) → BTN_3
    ML->>GFX: draw_button_hint_pressed(BTN_3)
    GFX->>DSP: st7262_flush(pixels)
    ML->>ML: execute_selected_action → action_sd_update("app0")
    ML->>SD: sdcard_mount()
    SD-->>ML: ESP_OK
    ML->>GFX: draw_flashing_screen()
    loop per chunk da 1 KB
        ML->>SD: fread(buf, 1, 1024, fw_file)
        ML->>OTA: esp_ota_write(handle, buf, len)
        ML->>GFX: draw_progress(percent)
        GFX->>DSP: st7262_flush(pixels della barra di avanzamento)
    end
    ML->>OTA: esp_ota_end()
    ML->>OTA: esp_ota_set_boot_partition("app0")
    ML->>GFX: draw_result(true, "Successo! Riavvio...")
    ML->>SD: sdcard_unmount()
    ML->>ML: vTaskDelay(2000 ms) → esp_restart()
```

---

## Riferimento hardware della scheda

| Proprietà | Valore |
|---|---|
| MCU | ESP32-S3 |
| Controller del display | ST7262 RGB parallelo |
| Risoluzione del pannello | 800 × 480 (orizzontale fisico, nessuna rotazione) |
| Bus dati | RGB parallelo a 16 bit |
| Framebuffer | PSRAM, 1 frame (`fb_in_psram=true`) |
| Impostazione orientamento | `DISP_ST7262_ORIENTATION_LANDSCAPE` (passthrough) |
| Controller touch | GT911 |
| Bus touch | I2C |
| Ridimensionamento delle coordinate touch | Necessario (GT911 riporta ~468 × 253, non 800 × 480) |
| Pulsanti fisici | Nessuno — `GPIO_NUM_NC` |
| Encoder rotativo | Nessuno — `GPIO_NUM_NC` |
| Buzzer | Nessuno — `GPIO_NUM_NC` |
| Interfaccia scheda SD | SPI |
| Accesso al recovery | Solo software (ESP444 dal firmware principale) |
| Bootloader personalizzato | Non utilizzato |
| Attivazione dello snapshot | GPIO0 (pulsante BOOT) quando `ENABLE_SNAPSHOT` |

---

## Documentazione correlata

| Documento | Relazione |
|---|---|
| [esp32s3_8048s043c.md](esp32s3_8048s043c.md) | Panoramica della scheda; BSP del firmware principale per questa scheda |
| [Factory_Application_&_Bootloader.md](factory_app.md) | Panoramica di livello superiore dell'app factory per tutte le schede |
| [factory_app_core.md](factory_app.md) | Progetto dell'app factory principale (menu, OTA, pattern condivisi) |
| [factory_graphics.md](factory_graphics.md) | Progetto del livello grafico `gfx.c` comune a tutte le schede |
| [factory_touch.md](factory_touch.md) | Pattern del driver touch comune a tutte le schede |
| [factory_sdcard.md](factory_sdcard.md) | Pattern del driver della scheda SD comune a tutte le schede |
| [factory_buttons.md](factory_buttons.md) | Pattern del driver dei pulsanti comune a tutte le schede |
| [factory_encoder.md](factory_encoder.md) | Pattern del driver dell'encoder comune a tutte le schede |
| [factory_buzzer.md](factory_buzzer.md) | Pattern del driver del buzzer comune a tutte le schede |
| [factory_snapshot.md](factory_snapshot.md) | Progetto della funzionalità snapshot |
| [factory_logging.md](factory_logging.md) | Log condizionale `factory_log.h` |
| [factory_update_actions_otadata.md](factory_update_actions_otadata.md) | Progetto del backup e del ripristino dei dati OTA |
| [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) | Progetto del flusso di flash del firmware da SD |
| [display_drivers_rgb.md](display_drivers_rgb.md) | Driver hardware `disp_st7262` condiviso |
| [touch_controllers.md](touch_controllers.md) | Driver hardware `touch_gt911` condiviso |
| [bus_drivers.md](bus_drivers.md) | `bus_i2c` condiviso usato in `touch.c` |
| [esp32s3_4827s043c_factory.md](esp32s3_4827s043c_factory.md) | App factory ESP32-S3 simile (pannello RGB, GT911) |
| [esp32s3_8048_touch_lcd_7_factory.md](esp32s3_8048_touch_lcd_7_factory.md) | App factory ESP32-S3 simile (pannello RGB, GT911, da 7 pollici) |
