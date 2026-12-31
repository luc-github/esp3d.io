---
title: "esp32s3_8048s070c Factory App"
---

# esp32s3_8048s070c Factory App

## Introduzione

`esp32s3_8048s070c_factory_app` è l'applicazione della partizione di recupero per la scheda **ESP32-S3 8048S070C**: un display da pulsantiera con pannello RGB 800×480 e touch capacitivo (GT911). Esegue da una partizione flash `factory` dedicata e fornisce un menu di recupero navigabile tramite touch per:

- Selezionare in quale partizione OTA (`app0` / `app1`) avviare il sistema
- Flashare il firmware aggiornato (`esp3dfw.bin`) dalla scheda SD in `app0` o `app1`
- Flashare le risorse UI aggiornate (`ui_resources.bin`) dalla scheda SD nella partizione `ui_resources`
- Ripristinare i metadati di selezione dell'avvio OTA (otadata) di cui il firmware principale ha creato il backup prima di entrare in recovery

Questo modulo segue la stessa architettura sorgente di tutte le altre factory app di questo repository (ad es. [`pibot_pendant_v1_0_factory_app`](pibot_pendant_v1_0_factory_app.md), [`factory_app`](factory_app.md)), ma presenta diversi adattamenti specifici della scheda:

- **Navigazione solo touch**: tutti i pin dei pulsanti fisici, dell'encoder e del buzzer sono `GPIO_NUM_NC`: i relativi driver sono compilati e null-safe, ma non hanno alcun effetto a runtime.
- **Driver del display RGB parallelo EK9716** (non SPI come `st7796` o `ili9341` usati su altre schede).
- **Touchscreen capacitivo GT911 I2C** (non resistivo XPT2046 usato su alcune altre schede).
- **Nessun hook del bootloader personalizzato**: `ENABLE_CUSTOM_BOOT_LOADER` è OFF. Il recovery viene avviato esclusivamente tramite il comando `[ESP444]FACTORY` nel firmware principale, che scrive il backup OTA e commuta la partizione di avvio programmaticamente prima di riavviare.

---

## Panoramica dell'architettura

```mermaid
graph TD
    MAIN["app_main()"]
    RESTORE["restore_otadata_from_backup()"]
    DISP["EK9716 Display Init\nek9716_init() + ek9716_backlight()"]
    GFX["gfx.c\nSoftware Graphics Library"]
    MENU["Recovery Menu\nDraw & Event Loop"]
    INPUT["Livello di input"]
    TOUCH["touch.c\nGT911 / I2C (active)"]
    BTN["buttons.c\nGPIO_NUM_NC guards - no-op"]
    ENC["encoder.c\nGPIO_NUM_NC guards - no-op"]
    BUZZ["buzzer.c\nGPIO_NUM_NC guard - no-op"]
    SDCARD["sdcard.c\nSPI SD Mount / Unmount"]
    ACTIONS["Azioni del menu"]
    BOOT["action_boot_partition()\nesp_ota_set_boot_partition()"]
    FW["action_sd_update()\nOTA flash from SD"]
    RES["action_sd_update_res()\nScrittura della partizione da SD"]
    OTA["ESP OTA API\nesp_ota_begin / write / end"]
    PART["API esp_partition\nerase_range / write"]

    MAIN --> RESTORE
    MAIN --> DISP
    DISP --> GFX
    GFX --> MENU
    MAIN --> INPUT
    INPUT --> TOUCH
    INPUT --> BTN
    INPUT --> ENC
    MENU --> ACTIONS
    ACTIONS --> BOOT
    ACTIONS --> FW
    ACTIONS --> RES
    FW --> SDCARD
    RES --> SDCARD
    FW --> OTA
    RES --> PART
    TOUCH -.->|"pulsante virtuale\nhit-test"| MENU
    BTN -.->|"no-op - pin NC"| MENU
    ENC -.->|"no-op - pin NC"| MENU
    BUZZ -.->|"beep alla pressione del touch\n(no-op - pin NC)"| MENU
```

---

## Struttura dei moduli

```
boards/esp32s3_8048s070c/Factory/
├── main/
│   ├── main.c              — Recovery menu, OTA logic, input dispatch, main loop
│   ├── gfx.c / gfx.h       — Lightweight software graphics primitives
│   ├── touch.c / touch.h   — GT911 capacitive touch polling driver
│   ├── buttons.c / buttons.h  — GPIO button driver (null-safe for NC pins)
│   ├── buzzer.c / buzzer.h    — Bit-bang buzzer driver (null-safe for NC pin)
│   ├── encoder.c / encoder.h  — PCNT rotary encoder driver (null-safe for NC pins)
│   ├── sdcard.c / sdcard.h    — SPI SD card mount / unmount (FAT over VFS)
│   └── factory_log.h       — Compile-time-gated debug logging macros
└── tools/
    ├── flash_all.py        — Complete board flash (bootloader + partitions + factory ± firmware)
    └── flash_factory.py    — Flash factory partition only
```

---

## Dettagli dei componenti

### `main.c` — Punto di ingresso dell'applicazione di recupero

`app_main()` è il punto di ingresso dell'applicazione FreeRTOS. La sua sequenza di avvio inizializza l'hardware e il menu di recupero, quindi esegue il ciclo principale di input/dispatch.

#### Sequenza di avvio

```mermaid
sequenceDiagram
    participant PM as Accensione / Riavvio
    participant FA as app_main()
    participant OTA as Ripristino OTA
    participant HW as Inizializzazione hardware
    participant UI as Loop del menu

    PM->>FA: FreeRTOS pianifica app_main
    FA->>OTA: restore_otadata_from_backup()
    Note over OTA: Legge il magic a 0xB000+0x40<br/>Ripristina le voci otadata se valide<br/>Cancella il settore di backup al termine
    FA->>HW: ek9716_init() + ek9716_backlight(true)
    FA->>HW: gfx_init()
    FA->>HW: buttons_init()  [uscita anticipata, tutti NC]
    FA->>HW: encoder_init()  [uscita anticipata, tutti NC]
    FA->>HW: touch_init()    [GT911 su I2C - attivo]
    FA->>HW: buzzer_init()   [uscita anticipata, NC]
    FA->>UI: rilevamento delle partizioni SD + probe_sd_files()
    FA->>UI: draw_menu()
    loop Ciclo principale di eventi
        UI->>UI: snapshot_check() [se ENABLE_SNAPSHOT]
        UI->>UI: encoder_read()   [restituisce 0 - NC]
        UI->>UI: button_wait_press(100ms) [BTN_NONE - NC]
        UI->>UI: touch_read()
        UI->>UI: touch_hint_hit_test(x, y)
        UI->>UI: dispatch_button(vbtn)
    end
```

#### Sistema del menu

Il menu di recupero viene costruito dinamicamente all'avvio sondando le partizioni flash disponibili e il contenuto della scheda SD:

| Voce del menu | Azione | Condizione di visualizzazione |
|-----------|--------|----------------|
| `Boot app0` | `esp_ota_set_boot_partition` + riavvio | Sempre |
| `Boot app1` | `esp_ota_set_boot_partition` + riavvio | Solo se `app1` esiste nella memoria flash |
| `SD -> app0` | Flasha `esp3dfw.bin` in `app0` tramite l'API OTA | Sempre |
| `SD -> app1` | Flasha `esp3dfw.bin` in `app1` tramite l'API OTA | Solo se `app1` esiste |
| `SD -> resources` | Flasha `ui_resources.bin` nella partizione `ui_resources` | Sempre |

La voce selezionata è evidenziata con un riquadro di contorno blu e un testo azzurro brillante. La navigazione avviene tramite tre icone di pulsante virtuale disegnate in una barra nella parte inferiore dello schermo.

#### Layout della schermata

```
┌────────────────────────────────────────────────────────────────────┐ y=0
│             Recovery vX.Y.Z                (header)                │ y=13
│ ───────────────────────────────────────────────────────────────── │ y=40
│             Active: app0                   (OTA status)            │ y=45
│  SD: FW  RES                               (SD indicators)         │ y=68
│ ───────────────────────────────────────────────────────────────── │ y=88
│  ┌──────────────────────────────────────┐  MENU_START_Y=94          │
│  │  Boot app0                           │  MENU_ITEM_H=34           │
│  ├──────────────────────────────────────┤                           │
│  │▓▓  SD -> app0  (selected)  ▓▓▓▓▓▓▓▓│  blue highlight            │
│  ├──────────────────────────────────────┤                           │
│  │  SD -> resources                     │                           │
│  └──────────────────────────────────────┘                           │
│ ───────────────────────────────────────────────────────────────── │ STATUS_Y-7
│             Power off to cancel            (footer / status)       │ STATUS_Y
│ ───────────────────────────────────────────────────────────────── │ BTN_HINT_BASE_Y
│      ↑ (BTN_1)     ↓ (BTN_2)     ✓ (BTN_3)   (virtual buttons)   │
└────────────────────────────────────────────────────────────────────┘ y=479
 x=0                   x=400                  x=799
```

> **Nota sull'orientamento**: il pannello fisico è 800×480 in orizzontale, ma l'involucro della pulsantiera lo monta ruotato di 90°. La tela logica gfx/LVGL viene quindi trattata internamente come verticale (in linea con il design di riferimento usato per le altre schede larghe 480). Le costanti di layout sono scalate ×0,85 rispetto a quelle di quelle schede di riferimento per adattarsi alla tela fisica più larga di questa scheda.

---

### `gfx.c` — Libreria grafica

Un renderer software leggero che scrive direttamente sul display EK9716 tramite `ek9716_flush()`. Nessun framebuffer completo è mantenuto in RAM; ogni chiamata di disegno invia immediatamente i pixel al pannello. Un singolo `line_buf[SCREEN_WIDTH]` statico fornisce un buffer temporaneo a livello di riga per raggruppare le sequenze orizzontali.

```mermaid
graph LR
    APP["main.c\nDraw calls"]
    GFX["gfx.c\nPrimitives\ngfx_clear / gfx_fill_rect\ngfx_rect / gfx_hline / gfx_vline\ngfx_draw_char / gfx_draw_string"]
    FLUSH["gfx_flush() - wrapper interno"]
    EK["ek9716_flush()\nRGB565 big-endian to RGB panel"]
    SNAP["snap_write()\nRGB565 native-endian to SD file"]

    APP --> GFX
    GFX --> FLUSH
    FLUSH --> EK
    FLUSH -.->|"if ENABLE_SNAPSHOT\nand s_snap_file != NULL"| SNAP
```

Tutti i dati dei pixel vengono scambiati a livello di byte dal formato nativo al RGB565 big-endian prima di essere inviati a `ek9716_flush()` (il formato di trasmissione del pannello). `snap_write()` esegue l'operazione inversa e torna all'endian nativo per il formato del file.

#### Funzionalità Snapshot (`ENABLE_SNAPSHOT`)

Quando si compila con `ENABLE_SNAPSHOT`, ogni chiamata a `gfx_flush()` scrive anche in un file snapshot aperto sulla scheda SD:

- `gfx_snapshot_begin(filepath)` — apre il file, scrive un'intestazione di 8 byte (`uint32_t width LE` + `uint32_t height LE`), poi pre-riempie l'area dei pixel con zeri.
- Ogni successiva chiamata a `gfx_flush()` si posiziona sull'offset corretto del file e scrive quella regione.
- `gfx_snapshot_end()` — chiude e finalizza il file.
- `gfx_snapshot_is_capturing()` — restituisce `true` finché una cattura è in corso.
- Nel loop principale, `snapshot_check()` esegue il polling con debounce di GPIO0 (il pulsante BOOT) e chiama `snapshot_take()` alla pressione. `snapshot_take()` provoca un ridisegno completo dello schermo, così che il file di cattura contenga un frame completo.
- I file vengono denominati `snap000.raw`, `snap001.raw`, … con il contatore che persiste tra le pressioni all'interno di un singolo avvio.

**Formato del file snapshot**:
```
Offset  Size    Content
0       4       uint32_t width  (little-endian)
4       4       uint32_t height (little-endian)
8       W×H×2   RGB565 pixels, native endian, row-major
```

---

### `touch.c` / `touch.h` — Driver touch

Wrapper di polling leggero sul componente condiviso `touch_gt911` di [`touch_drivers`](touch_drivers.md), che usa gli stessi percorsi hardware del `board_init.c` del firmware principale.

```c
typedef struct {
    bool    pressed;
    int16_t x;   // calibrated screen coordinates (0 … SCREEN_WIDTH-1)
    int16_t y;   // calibrated screen coordinates (0 … SCREEN_HEIGHT-1)
} touch_point_t;
```

**Riscalatura delle coordinate**: gli `x_max` / `y_max` del GT911 letti dai registri del dispositivo non corrispondono alla risoluzione fisica del pannello 800×480 su questo hardware. Le coordinate grezze vengono riscalate in `touch_read()`:

```c
pt.x = data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

#### Test di intersezione dei pulsanti virtuali

`touch_hint_hit_test(x, y)` associa una coordinata touch a uno dei tre pulsanti di navigazione virtuali. I confini delle colonne sono i punti medi tra le posizioni effettive dei centri delle icone (`BTN_HINT_CX1`, `BTN_HINT_CX2`, `BTN_HINT_CX3`) anziché i terzi della larghezza dello schermo — le icone sono raggruppate attorno al centro orizzontale del largo canvas in formato orizzontale, quindi terzi di larghezza uguale disallineerebbero le aree di tap.

```mermaid
graph LR
    T["touch_read()\nx, y, pressed"]
    HIT["touch_hint_hit_test(x, y)"]
    NONE["BTN_NONE\ny si trova sopra BTN_HINT_BASE_Y"]
    B1["BTN_1  freccia verso l'alto\nx è a sinistra di boundary_1_2"]
    B2["BTN_2  freccia verso il basso\ntra boundary_1_2 e boundary_2_3"]
    B3["BTN_3  spunta\nx è a destra di boundary_2_3"]

    T --> HIT
    HIT --> NONE
    HIT --> B1
    HIT --> B2
    HIT --> B3
```

Al tocco confermato nella barra dei suggerimenti:
1. `draw_button_hint_pressed(vbtn)` ridisegna l'icona con `BTN_PRESSED_COLOR` (viola).
2. `buzzer_beep_short()` viene chiamata (operazione nulla su questa scheda).
3. Attesa di 80 ms per il riscontro visivo.
4. `draw_button_hints()` ridisegna la barra nei suoi colori normali.
5. `dispatch_button(vbtn)` esegue l'azione associata.

---

### `buttons.c` — Driver dei pulsanti

Driver standard di ingresso GPIO attivo-basso con debounce software di 50 ms e rilevamento del rilascio. La funzione di supporto `pin_bit()` restituisce `0ULL` per qualsiasi pin `GPIO_NUM_NC`, impedendo la costruzione di maschere di bit non valide. `buttons_init()` esce immediatamente quando la maschera composita dei pin è zero (tutti e tre i pulsanti sono NC su questa scheda), quindi nessun GPIO viene configurato in modo errato.

`button_wait_press(timeout_ms)`:
- Effettua il polling a incrementi di 20 ms fino a `timeout_ms`.
- In caso di pressione, attende altri 50 ms di debounce, ricontrolla, poi attende il rilascio + 50 ms di debounce di rilascio.
- Chiamata con `timeout_ms = 100` nel loop principale per mantenere la reattività dell'encoder senza bloccare.

---

### `encoder.c` — Driver dell'encoder rotativo

Usa la periferica PCNT (Pulse Counter) dell'ESP32 per la decodifica a quadratura completa. `ENCODER_A_PIN` ed `ENCODER_B_PIN` sono entrambi `GPIO_NUM_NC` su questa scheda; `encoder_init()` salta la configurazione PCNT e `encoder_read()` restituisce `0` incondizionatamente.

Quando i pin sono presenti su altre schede:
- I limiti PCNT alto/basso di ±1000 impediscono il wrap-around del contatore.
- Il filtro glitch di 1000 ns corrisponde all'impostazione del firmware principale.
- Decodifica a quadratura: fronti del canale A sul pin A, livello sul pin B; fronti del canale B sul pin B, livello sul pin A.
- 4 impulsi per scatto (`PULSES_PER_DETENT`).
- Il contatore viene azzerato dopo ogni lettura non nulla; qualsiasi resto inferiore allo scatto viene scartato (accettabile con intervalli di polling di ~100 ms).
- Rotazione in senso orario → `menu_move(-1)` (su); in senso antiorario → `menu_move(+1)` (giù).

---

### `buzzer.c` — Driver del buzzer

Output di onda quadra bit-banged a 2700 Hz per 40 ms usando `esp_rom_delay_us()`. `BUZZER_PIN` è `GPIO_NUM_NC` su questa scheda; sia `buzzer_init()` che `buzzer_beep_short()` escono immediatamente senza toccare il GPIO. Quando è presente su altre schede, il buzzer fornisce una conferma uditiva sui tap dei pulsanti virtuali.

---

### `sdcard.c` — Driver della scheda SD

Scheda SD basata su SPI che usa `esp_vfs_fat_sdspi_mount()` / `esp_vfs_fat_sdcard_unmount()` di ESP-IDF. Un flag statico `spi_bus_inited` garantisce che il bus SPI venga inizializzato una sola volta, anche attraverso cicli di mount/unmount ripetuti. Il bus SPI viene volutamente mantenuto inizializzato dopo `sdcard_unmount()` per evitare interferenze con il bus SPI del display TFT.

Punti salienti della configurazione del mount:
- `format_if_mount_failed = false` — non formattare mai una scheda non riconosciuta.
- `max_files = 4` — sufficiente per le operazioni di lettura e rinomina del firmware.
- `disk_status_check_enable = true` — rileva la rimozione della scheda.

---

### `factory_log.h` — Gate del logging di debug

```mermaid
graph LR
    CFG["CMakeLists.txt\nENABLE_FACTORY_DEBUG_LOG"]
    ON["FACTORY_LOG_LEVEL = 1\nFACTORY_LOGD maps to ESP_LOGI(...)"]
    OFF["FACTORY_LOG_LEVEL = 0\nFACTORY_LOGD compiles to nothing"]
    SIL["factory_log_silence_sd_stack()\nesp_log_level_set per tag to NONE\nsdmmc / vfs_fat_sdmmc / sdmmc_periph\nsdmmc_req / sdmmc_common\nfatfs / sdspi / sd_diskio"]

    CFG -->|ON| ON
    CFG -->|OFF| OFF
    ON -.->|"chiamato in app_main in ogni caso"| SIL
    OFF -.->|"chiamato in app_main in ogni caso"| SIL
```

`ESP_LOGW` / `ESP_LOGE` sono sempre attivi indipendentemente da `FACTORY_LOG_LEVEL`. I log interni di avvio di ESP-IDF (emessi prima di `app_main()`) vengono silenziati da un overlay separato, `sdkconfig.prod_log`, applicato in fase di build quando `ENABLE_FACTORY_DEBUG_LOG` è OFF. `factory_log_silence_sd_stack()` silenzia i tag dei driver SD/FAT a runtime; nelle build di debug (`FACTORY_LOG_LEVEL=1`) il limite di sdkconfig viene innalzato a INFO per tutto, il che altrimenti inonderebbe l'output con i dettagli interni dello stack SD.

---

## Meccanismo di backup / ripristino OTA

Questa scheda non utilizza un hook personalizzato del bootloader. La modalità di recovery viene attivata quando il firmware principale esegue il comando `[ESP444]FACTORY` (`esp444.cpp`), che:

1. Esegue il backup delle due voci otadata da 32 byte in `OTADATA_BACKUP_OFFSET` (0xB000).
2. Scrive la parola magica `0xAA55AA55` in `OTADATA_BACKUP_OFFSET + 0x40`.
3. Chiama `esp_ota_set_boot_partition(factory)` e riavvia.

A ogni avvio l'app factory verifica e processa questo backup prima di toccare il display:

```mermaid
sequenceDiagram
    participant F as factory app_main
    participant BK as Flash a 0xB000 (settore di backup)
    participant OD as Flash a 0x10000 (otadata)

    F->>BK: esp_flash_read(magic at offset +0x40, 4 bytes)
    alt magic == 0xAA55AA55
        BK-->>F: backup valido presente
        F->>BK: legge entry1 (32 byte a +0x00)
        F->>BK: legge entry2 (32 byte a +0x20)
        alt entrambe le voci non vuote (non tutte 0xFF)
            F->>OD: esp_flash_erase_region(0x10000, 4 KB)
            F->>OD: esp_flash_erase_region(0x11000, 4 KB)
            F->>OD: esp_flash_write(entry1 to 0x10000)
            F->>OD: esp_flash_write(entry2 to 0x11000)
        else le voci sono vuote
            Note over F: Salta la scrittura - otadata resta cancellato
        end
        F->>BK: esp_flash_erase_region(0xB000, 4 KB) per cancellare il magic
        F-->>F: restituisce true
    else nessun magic valido
        F-->>F: ripristino saltato, restituisce false
    end
```

> ⚠️ **Vincoli critici per `OTADATA_BACKUP_OFFSET` (0xB000)**:
> - Deve essere dopo la fine del bootloader.
> - Deve essere prima della tabella delle partizioni (`CONFIG_PARTITION_TABLE_OFFSET = 0xC000`).
> - Deve essere allineato a 4 KB.
> - Non deve sovrapporsi ad alcuna partizione.
>
> Il `sdkconfig` della factory **deve** impostare `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` perché `esp_flash_erase_region(NULL, 0xB000, …)` prende di mira un indirizzo inferiore alla prima partizione di dati, che ESP-IDF rifiuta per impostazione predefinita. Questo è intenzionale: la factory app è uno strumento di recupero privilegiato.
>
> Quando si esegue il porting su una nuova scheda, ricalcolare `OTADATA_BACKUP_OFFSET` e aggiornare **sia** questo file **sia** `main/core/commands/esp444.cpp` con lo stesso valore.

---

## Flusso di flash del firmware / delle risorse della scheda SD

```mermaid
flowchart TD
    START["execute_selected_action()"]
    MOUNT["sdcard_mount()"]
    FOPEN["fopen di esp3dfw.bin o ui_resources.bin"]
    SIZE_CHECK["Validazione: 0 < size <= dimensione della partizione"]
    SCREEN["draw_flashing_screen()\nNon spegnere l'alimentazione!"]
    BEGIN["esp_ota_begin() per il firmware\no esp_partition_erase_range() per le risorse"]
    LOOP["Lettura di blocchi da 1024 B\nfread poi esp_ota_write o esp_partition_write\ndraw_progress(percent)"]
    FINISH["esp_ota_end() + esp_ota_set_boot_partition()\nsolo percorso firmware"]
    RESULT_OK["draw_result successo\nrinomina in .ok\nvTaskDelay 2s\nesp_restart()"]
    RESULT_FAIL["draw_result errore\nrinomina in .bad\nvTaskDelay 3s\nprobe_sd_files() + draw_menu()"]
    ABORT["esp_ota_abort(ota_handle)"]

    START --> MOUNT
    MOUNT -->|errore| RESULT_FAIL
    MOUNT -->|ok| FOPEN
    FOPEN -->|errore| RESULT_FAIL
    FOPEN -->|ok| SIZE_CHECK
    SIZE_CHECK -->|non valido| RESULT_FAIL
    SIZE_CHECK -->|valido| SCREEN
    SCREEN --> BEGIN
    BEGIN -->|errore| RESULT_FAIL
    BEGIN -->|ok| LOOP
    LOOP -->|errore di lettura o scrittura| ABORT
    ABORT --> RESULT_FAIL
    LOOP -->|tutti i byte scritti| FINISH
    FINISH -->|errore| RESULT_FAIL
    FINISH -->|ok| RESULT_OK
```

**Sonda SD**: `probe_sd_files()` monta la scheda SD, verifica la presenza di `esp3dfw.bin` e `ui_resources.bin`, imposta i flag `sd_has_fw` / `sd_has_res`, poi la smonta. Questi flag guidano la riga degli indicatori SD (`draw_sd_indicators()`), ma **non** il fatto che le voci di menu SD appaiano: sono sempre presenti, indipendentemente dal contenuto della scheda.

**Verifica della variante delle risorse**: quando si flasha `ui_resources.bin`, i primi 16 byte vengono ispezionati alla ricerca del magic `ESP3`. Se è presente, la stringa di variante incorporata di 12 byte viene registrata nel log, così le discrepanze firmware/risorse possono essere individuate prima che il flash del firmware termini.

---

## Flusso di smistamento degli input

```mermaid
flowchart TD
    LOOP["Iterazione del loop principale"]
    SNAP["snapshot_check()\nPolling debounce GPIO0 - solo ENABLE_SNAPSHOT"]
    ENC["encoder_read()\nrestituisce 0 su questa scheda - pin NC"]
    BTN["button_wait_press(100ms)\nrestituisce BTN_NONE su questa scheda - pin NC"]
    TOUCH["touch_read()\nPolling GT911 - attivo su questa scheda"]
    HITTEST["touch_hint_hit_test(x, y)\nMappatura delle colonne dei pulsanti virtuali"]
    FEEDBACK["draw_button_hint_pressed()\nbuzzer_beep_short() senza effetto\nvTaskDelay 80ms\ndraw_button_hints()"]
    DISPATCH["dispatch_button(btn_id)"]
    UP["menu_move(-1)\nBTN_1 o encoder in senso orario"]
    DOWN["menu_move(+1)\nBTN_2 o encoder in senso antiorario"]
    SELECT["execute_selected_action()\nBTN_3"]

    LOOP --> SNAP
    SNAP --> ENC
    ENC -->|enc maggiore di 0| UP
    ENC -->|enc minore di 0| DOWN
    ENC -->|enc uguale a 0| BTN
    BTN --> TOUCH
    TOUCH -->|non premuto o fuori dalla barra dei suggerimenti| LOOP
    TOUCH -->|premuto nella barra dei suggerimenti| HITTEST
    HITTEST --> FEEDBACK
    FEEDBACK --> DISPATCH
    DISPATCH --> UP
    DISPATCH --> DOWN
    DISPATCH --> SELECT
    UP --> LOOP
    DOWN --> LOOP
    SELECT --> LOOP
```

---

## Sistema di build

L'app factory è un progetto ESP-IDF indipendente con root `boards/esp32s3_8048s070c/Factory/`. Condivide l'infrastruttura degli script di build con i target firmware principali su questa scheda; vedi [`esp32s3_8048s070c_build`](esp32s3_8048s070c_build_scripts.md) per l'elenco completo delle varianti e la pipeline di build.

### Comandi di build

```bash
# From the repository root — using the board's build script:
python boards/esp32s3_8048s070c/build_scripts/build_one.py factory
python boards/esp32s3_8048s070c/build_scripts/build_one.py factory --clean

# Check-only (CMake configure without building):
python boards/esp32s3_8048s070c/build_scripts/build_one.py factory --check

# Directly with idf.py (from the factory app directory):
cd boards/esp32s3_8048s070c/Factory
idf.py -B build/factory build
idf.py -B build/factory flash monitor
```

### Flag di build CMake principali

| Flag | Effetto |
|------|--------|
| `ENABLE_FACTORY_DEBUG_LOG` | Imposta `FACTORY_LOG_LEVEL=1`; abilita l'output `FACTORY_LOGD` → `ESP_LOGI` |
| `ENABLE_SNAPSHOT` | Aggiunge la cattura dello snapshot su GPIO0; richiede una scheda SD accessibile durante l'uso |
| `ENABLE_CUSTOM_BOOT_LOADER` | **Sempre OFF** su questa scheda — non serve alcun hook del bootloader |

---

## Strumenti di flash

### `tools/flash_all.py` — Flash completo della scheda

Coordina un flash completo o parziale usando `esptool` tramite `subprocess`. Tre modalità mutualmente esclusive:

| Modalità | Comando | File flashati |
|------|---------|---------------|
| `--recovery` | Configurazione iniziale / di sostituzione | `bootloader.bin` + `partitions.bin` + `factory.bin` |
| `--full --fw <bin>` | Immagine completa, incluso il firmware | Tutto ciò di `--recovery` + firmware in `app0` |
| `--fw <bin>` | Iterazione di sviluppo: solo firmware | `esp3dfw.bin` in `0x20000` |

Mappa fissa degli indirizzi di flash:

| Offset | Contenuto |
|--------|---------|
| `0x1000` | `bootloader.bin` |
| `0xC000` | `partitions.bin` (regione del bootloader di 44 KB, più grande del `0x8000` predefinito di ESP-IDF) |
| `0x20000` | firmware `app0` |
| rilevato automaticamente | `factory.bin` (analizzato da `partitions*.csv`; predefinito `0x7A0000` per i layout da 8 MB) |

La porta viene rilevata automaticamente cercando le descrizioni USB-UART CP210x, CH340, CH910 e FTDI; `--port` ha la precedenza.

### `tools/flash_factory.py` — Solo la partizione factory

Utile per aggiornare l'app di recovery senza disturbare il firmware principale. Legge automaticamente l'offset della partizione factory dal CSV della tabella delle partizioni.

```bash
python flash_factory.py                           # auto-detect port and offset
python flash_factory.py --port /dev/ttyUSB0      # specify port
python flash_factory.py --port COM3 --offset 0x7A0000   # manual offset
python flash_factory.py --bin custom_factory.bin          # custom binary
```

---

## Relazione con gli altri moduli

| Modulo | Relazione |
|--------|-------------|
| [`esp32s3_8048s070c_bsp`](esp32s3_8048s070c_bsp.md) | Condivide lo stesso hardware fisico (pannello EK9716, touch GT911, definizioni dei pin in `hw_config.h`), ma la factory app gestisce le periferiche direttamente senza LVGL |
| [`pibot_pendant_v1_0_factory_app`](pibot_pendant_v1_0_factory_app.md) | Progetto di riferimento principale — architettura dei menu identica e meccanismo di backup OTA; differisce per il display SPI ILI9341, il touch resistivo XPT2046 e i pulsanti fisici / encoder / buzzer |
| [`factory_app`](factory_app.md) | Documentazione sui pattern comuni alle schede — descrive la struttura del codice sorgente condivisa da tutte le factory app |
| [`esp32s3_8048s070c_build`](esp32s3_8048s070c_build_scripts.md) | Script di build condivisi da questa factory app e da tutte le varianti principali del firmware per questa scheda |
| [`touch_drivers`](touch_drivers.md) | Componente `touch_gt911` riutilizzato così com'è da `hardware/common/drivers/touch_gt911` |
| [`display_drivers_rgb`](display_drivers_rgb.md) | Driver del pannello parallelo RGB EK9716 referenziato da `gfx.c` tramite `ek9716_flush()` |

## Riferimento delle costanti principali

| Costante | Valore | Descrizione |
|----------|-------|-------------|
| `OTADATA_OFFSET` | `0x10000` | Indirizzo flash della partizione dei dati OTA |
| `OTADATA_SECTOR_SIZE` | `0x1000` | Dimensione di ogni settore otadata (4 KB) |
| `OTADATA_ENTRY_SIZE` | `32` | Dimensione di una voce otadata in byte |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Indirizzo del settore di backup (tra bootloader e tabella delle partizioni) |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Offset all'interno del settore di backup per la parola magica |
| `BACKUP_MAGIC` | `0xAA55AA55` | Valore magico che conferma la presenza di un backup valido |
| `SCREEN_WIDTH` | `800` | Larghezza logica dello schermo in pixel |
| `SCREEN_HEIGHT` | `480` | Altezza logica dello schermo in pixel |
| `FONT_WIDTH` | `12` | Larghezza del glifo in pixel (font12x24) |
| `FONT_HEIGHT` | `24` | Altezza del glifo in pixel (font12x24) |
| `MENU_START_Y` | `94` | Coordinata Y del primo elemento del menu |
| `MENU_ITEM_H` | `34` | Altezza di ogni riga del menu in pixel |
| `BTN_CIRCLE_R` | `30` | Raggio delle icone circolari dei pulsanti virtuali |
| `BEEP_FREQ_HZ` | `2700` | Frequenza di uscita del buzzer |
| `BEEP_DURATION_MS` | `40` | Durata del beep del buzzer |
| `DEBOUNCE_MS` | `50` | Periodo di debounce per la pressione/rilascio del pulsante |
| `PULSES_PER_DETENT` | `4` | Impulsi grezzi PCNT per scatto dell'encoder |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | Binario del firmware atteso sulla scheda SD |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | Binario delle risorse dell'interfaccia atteso sulla scheda SD |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` | Binario del firmware rinominato dopo un flash riuscito |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` | Binario del firmware rinominato dopo un flash non riuscito |


## Documenti di progettazione (repository)

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
