---
title: "Driver display — SPI (`display_drivers_spi`)"
---

# Driver display — SPI (`display_drivers_spi`)

## Introduzione

Il modulo `display_drivers_spi` è il livello di driver dei controller di pannello SPI dell'Hardware Abstraction Layer (HAL). Fornisce due driver di pannelli LCD personalizzati compatibili con ESP-IDF, uno per il controller **ILI9341** e uno per il **ST7796S**, insieme a un tipo condiviso per la configurazione della retroilluminazione. Dalle versione a14 contiene anche i due driver delle schede da 1.47": **JD9853** (driver di pannello proprio + wrapper) e **ST7789** (wrapper attorno al driver di pannello ESP-IDF), vedi [JD9853 e ST7789](#jd9853-e-st7789--wrapper-a-chiamata-singola-a14). Entrambi i driver implementano l'interfaccia di funzioni virtuali standard `esp_lcd_panel_t`, consentendo a tutto il codice di livello superiore (BSP, LVGL) di pilotare indifferentemente uno o l'altro controller display tramite la stessa API uniforme.

**Di cosa si occupa questo modulo:**

- Allocare, inizializzare e possedere l'handle `esp_lcd_panel_t` per ciascun controller SPI supportato
- Gestire il bus SPI e la pipeline DMA per il trasferimento dei pixel
- Implementare l'orientamento basato su MADCTL (0°/90°/180°/270°) con costo CPU nullo per frame
- Fornire il hook della callback ISR `on_color_trans_done` che rilascia il buffer di rendering di LVGL al termine di un trasferimento DMA
- Esporre un tipo `backlight_config_t` per il controllo della retroilluminazione basato su GPIO o PWM

**Di cosa non si occupa questo modulo:**

- Driver di pannelli paralleli RGB → vedi [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md)
- Driver di pannelli paralleli Intel 8080 (i80) → vedi [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md)
- Configurazione del controller touch → vedi [`bsp_touch_controllers.md`](bsp_touch_controllers.md)
- Assegnazioni dei pin per scheda e collegamenti della callback di flush LVGL → vedi [`bsp_board_initialization.md`](bsp_board_initialization.md)
- Calcoli dell'orientamento, confronto tra le famiglie di pannelli SPI e RGB, convenzione per il conteggio dei pixel in `gfx.c` → vedi [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)

---

## Posizione del modulo nella HAL

```mermaid
graph TD
    HAL["Hardware_Abstraction_Layer"]
    BSP["bsp"]
    CURRENT["display_drivers_spi ← modulo corrente"]
    I80["display_drivers_i80"]
    RGB["display_drivers_rgb"]
    TOUCH["touch_controllers"]
    BOARD_INIT["bsp_board_initialization"]
    IO_EXP["io_expanders"]
    BUS["bus_drivers"]
    PHYS["physical_inputs"]

    HAL --> BSP
    HAL --> CURRENT
    HAL --> I80
    HAL --> RGB
    HAL --> TOUCH
    HAL --> BOARD_INIT
    HAL --> IO_EXP
    HAL --> BUS
    HAL --> PHYS

    BOARD_INIT -->|"chiama configure / get_panel_handle\ncollega lvgl_flush_cb"| CURRENT
    CURRENT -->|"condivide il bus SPI con"| TOUCH
```

---

## Mappa dei file

```
hardware/common/drivers/
├── disp_ili9341/
│   ├── disp_ili9341_config.h    spi_ili9341_config_t, spi_ili9341_orientation_t
│   └── disp_ili9341_spi.c       ILI9341 panel driver + ili9341_spi_configure() entry point
├── disp_st7796/
│   ├── disp_st7796_config.h     spi_st7796_config_t, spi_st7796_orientation_t (modern API)
│   ├── st7796.h                 esp_spi_st7796_config_t, esp_spi_bus_st7796_config_t
│   └── st7796.c                 ST7796S panel driver + esp_lcd_new_panel_st7796()
├── disp_jd9853/                 (a14, 1.47" boards)
│   ├── disp_jd9853_config.h     spi_jd9853_config_t, spi_jd9853_orientation_t
│   ├── disp_jd9853_spi.c/.h     jd9853_spi_configure() wrapper + handle getters
│   └── jd9853.c/.h              JD9853 panel driver + esp_lcd_new_panel_jd9853()
├── disp_st7789/                 (a14, 1.47" boards)
│   ├── disp_st7789_config.h     spi_st7789_config_t, spi_st7789_orientation_t
│   └── disp_st7789_spi.c/.h     st7789_spi_configure() wrapper around ESP-IDF esp_lcd_new_panel_st7789()
└── disp_backlight/
    └── disp_backlight_config.h  backlight_config_t (GPIO or LEDC PWM)
```

---

## Architettura dei componenti

```mermaid
graph LR
    subgraph display_drivers_spi["display_drivers_spi"]
        subgraph ILI["ILI9341 (disp_ili9341/)"]
            ILI_CFG["spi_ili9341_config_t\n(disp_ili9341_config.h)"]
            ILI_CMD["ili9341_init_cmd_t\n(tabella dei comandi di inizializzazione)"]
            ILI_PANEL["ili9341_panel_t\n(stato interno)"]
            ILI_CONF["ili9341_spi_configure()\n(punto di ingresso pubblico)"]
            ILI_GET["ili9341_spi_get_panel_handle()\nili9341_spi_get_io_handle()"]
        end

        subgraph ST7["ST7796S (disp_st7796/)"]
            ST_CFG1["spi_st7796_config_t\n(disp_st7796_config.h)"]
            ST_CFG2["esp_spi_st7796_config_t\n(st7796.h)"]
            ST_PANEL["lcd_panel_t\n(stato interno)"]
            ST_NEW["esp_lcd_new_panel_st7796()\n(punto di ingresso pubblico)"]
        end

        BL_CFG["backlight_config_t\n(disp_backlight_config.h)"]
    end

    ILI_CFG --> ILI_CONF
    ILI_CMD --> ILI_CONF
    ILI_CONF --> ILI_PANEL
    ILI_CONF --> ILI_GET

    ST_CFG1 --> ST_NEW
    ST_CFG2 --> ST_NEW
    ST_NEW --> ST_PANEL
```

Sia `ili9341_panel_t` sia `lcd_panel_t` (la struct interna ST7796) sono allocazioni private dell'heap che estendono `esp_lcd_panel_t` come primo membro, il che le rende sicure da convertire tramite `__containerof`. Tutte le operazioni del pannello vengono eseguite tramite la vtable di `esp_lcd_panel_t` e mai chiamate direttamente.

---

## Controller supportati e mappatura delle schede

| Controller | Risoluzione tipica | Schede |
|---|---|---|
| **ILI9341** | 240 × 320 | `pibot_pendant_v1_0`, `esp32_2432s028r` |
| **ST7796S** | 320 × 480 | `esp32_3248s035c`, `esp32_3248s035r`, `esp32s3_bzm_tft35_gt911` |
| **JD9853** (a14) | 172 × 320 | [`ESP32_S3_TOUCH_LCD_1_47`](esp32_s3_touch_lcd_1_47.md) |
| **ST7789** (a14) | 172 × 320 | [`ESP32_S3_LCD_1_47B`](esp32_s3_lcd_1_47b.md) |

Note principali sulle schede:

- **`pibot_pendant_v1_0`** — Pulsantiera principale di destinazione. ILI9341 in orientamento verticale. Presente anche un driver ILI9341 autonomo in `boards/pibot_pendant_v1_0/Factory/main/ili9341.c` per l'app di fabbrica (indipendente da questo modulo).
- **`esp32_2432s028r`** — ILI9341 condivide il bus SPI con il controller touch XPT2046 (`spi_bus.is_master = false`).
- **`esp32_3248s035r` / `esp32_3248s035c`** — ST7796S con una anomalia MADCTL (`0x88`) che bypassa l'enum dell'orientamento. Documentato in [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md).
- **`esp32s3_bzm_tft35_gt911`** — ST7796S con touch GT911 (I²C); orientamento non ancora verificato su hardware.
- **`ESP32_S3_TOUCH_LCD_1_47` / `ESP32_S3_LCD_1_47B`** — Vetro IPS da 1.47", 172 colonne visibili centrate nella RAM del controller da 240 colonne (`col_offset = 34`), inversione dei colori ON, solo orientamento verticale validato su hardware. Livello UI ridotto (buffer parziali LVGL, RGB565 con byte invertiti nella callback di flush del BSP).

---

## Flusso di inizializzazione

### ILI9341 — Pattern di configurazione a chiamata singola

`ili9341_spi_configure()` gestisce l'intero ciclo di vita: bus SPI, IO del pannello, creazione del pannello, reset, init, orientamento e retroilluminazione.

```mermaid
flowchart TD
    START["ili9341_spi_configure(&config)"]
    START --> BL_OFF["gpio_config() - backlight GPIO\ninitially OFF"]
    BL_OFF --> IS_MASTER{spi_bus.is_master?}
    IS_MASTER -- sì --> BUS["spi_bus_initialize()"]
    IS_MASTER -- no --> IO
    BUS --> IO["esp_lcd_new_panel_io_spi() → io_handle"]
    IO --> CREATE["esp_lcd_new_panel_ili9341()\nalloc ili9341_panel_t\nwire vtable"]
    CREATE --> RESET["esp_lcd_panel_reset()\nHW GPIO pulse or SW SWRESET"]
    RESET --> INIT["esp_lcd_panel_init()\npower/timing/gamma table\nMADCTL → COLMOD → SLPOUT → 120 ms"]
    INIT --> ORIENT["esp_lcd_panel_swap_xy()\nesp_lcd_panel_mirror()\nper orientation enum"]
    ORIENT --> INV{invert_colors?}
    INV -- sì --> INVCMD["esp_lcd_panel_invert_color()"]
    INV -- no --> DISPON
    INVCMD --> DISPON["esp_lcd_panel_disp_on_off(true)\nDISPON (0x29)"]
    DISPON --> BL_ON["gpio_set_level() - retroilluminazione accesa"]
    BL_ON --> DONE["return ESP_OK\npanel_handle salvato in una variabile statica"]
```

Dopo questa chiamata il BSP recupera l'handle del pannello con `ili9341_spi_get_panel_handle()` e lo passa a `init_lvgl()`.

### ST7796S — Bus gestito dal chiamante + pattern di creazione factory

Il BSP deve inizializzare il bus SPI e creare l'handle IO del pannello prima di chiamare `esp_lcd_new_panel_st7796()`, che quindi esegue reset, init e orientamento in modo atomico.

```mermaid
flowchart TD
    BSP_WORK["BSP (board_init.c):\nspi_bus_initialize()\nesp_lcd_new_panel_io_spi()"]
    BSP_WORK --> NEW["esp_lcd_new_panel_st7796(io, &cfg, &panel)"]
    NEW --> ALLOC["calloc(lcd_panel_t)\ncollega la vtable"]
    ALLOC --> RESET["esp_lcd_panel_reset()"]
    RESET --> INIT["esp_lcd_panel_init()\nSLPOUT → MADCTL → COLMOD\nGamma ext cmd2 → DISPON"]
    INIT --> SWAP{landscape o\nlandscape_invert?}
    SWAP -- sì --> SXY["esp_lcd_panel_swap_xy(true)"]
    SWAP -- no --> MIR
    SXY --> MIR{portrait_invert o\nlandscape_invert?}
    MIR -- sì --> MIRXY["esp_lcd_panel_mirror(true, true)"]
    MIR -- no --> RET
    MIRXY --> RET["return ESP_OK\ngestione tramite *disp_panel"]
```

### JD9853 e ST7789 — wrapper a chiamata singola (a14)

Entrambi seguono il pattern ILI9341: una singola chiamata `*_spi_configure(&config)` si occupa del GPIO del backlight (spento prima), del bus SPI (`is_master`), dell'IO del pannello (modalità SPI 0, profondità della coda 10), della creazione del pannello, dell'orientamento, dell'offset della colonna, dell'inversione e dell'accensione del backlight. Gli handle vengono riletti con `jd9853_spi_get_panel_handle()` / `jd9853_spi_get_io_handle()` (risp. `st7789_spi_*`); il BSP registra la propria callback `on_color_trans_done` sull'handle IO. Le struct di configurazione sono identiche a parte il prefisso; il campo aggiuntivo è `display.col_offset` (offset dell'area visibile lungo il lato corto, 34 per 172 × 320).

| | JD9853 (`disp_jd9853`) | ST7789 (`disp_st7789`) |
|---|---|---|
| Driver del pannello | proprio `jd9853.c` (`esp_lcd_new_panel_jd9853()`), template Espressif modificato | ESP-IDF `esp_lcd_new_panel_st7789()`, il componente si limita a incapsularlo |
| Reset / init | all'interno di `esp_lcd_new_panel_jd9853()`: impulso di reset HW (o SWRESET), SLPOUT, MADCTL, COLMOD, poi la sequenza del produttore Waveshare (invariata, termina con DISPON) | il wrapper chiama `esp_lcd_panel_reset()`, `esp_lcd_panel_init()`, poi `esp_lcd_panel_disp_on_off(true)` alla fine |
| Formato pixel | solo RGB565 (`bits_per_pixel` deve essere 16: la sequenza del produttore forza COLMOD `0x05`) | RGB565 (16 bpp) |
| Inversione | `esp_lcd_panel_invert_color()` quando `invert_colors` (l'errore viene solo registrato) | applicata sempre con il valore configurato |

Tabella dell'orientamento (uguale per entrambi; dal riferimento Waveshare — non la tabella a 4 combinazioni del driver ST7796). L'offset della colonna passa all'altro asse quando X/Y vengono scambiati:

| Enum | swap_xy | mirror_x | mirror_y | gap (x, y) |
|---|---|---|---|---|
| `PORTRAIT` | ✗ | ✗ | ✗ | (`col_offset`, 0) |
| `LANDSCAPE` | ✓ | ✓ | ✗ | (0, `col_offset`) |
| `PORTRAIT_INVERTED` | ✗ | ✓ | ✓ | (`col_offset`, 0) |
| `LANDSCAPE_INVERTED` | ✓ | ✗ | ✓ | (0, `col_offset`) |

Solo `PORTRAIT` è validato su hardware (entrambe le schede). Il `draw_bitmap` del JD9853 aggiunge il gap alla finestra e invia CASET / RASET / RAMWR come gli altri driver.

---

## Riferimento sull'orientamento MADCTL

Entrambi i driver usano il registro MADCTL (0x36) per impostare l'orientamento tramite tre bit:

| Bit | Maschera | Significato |
|---|---|---|
| MV | `LCD_CMD_MV_BIT` | Scambio riga/colonna (trasposizione degli assi) |
| MX | `LCD_CMD_MX_BIT` | Mirror X (direzione dell'indirizzo delle colonne) |
| MY | `LCD_CMD_MY_BIT` | Mirror Y (direzione dell'indirizzo delle righe) |

**Tabella dell'orientamento ILI9341** (applicata da `ili9341_spi_configure()`):

| Enum | swap_xy | mirror_x | mirror_y |
|---|---|---|---|
| `PORTRAIT` | ✗ | ✓ | ✗ |
| `LANDSCAPE` | ✓ | ✓ | ✓ |
| `PORTRAIT_INVERTED` | ✗ | ✗ | ✓ |
| `LANDSCAPE_INVERTED` | ✓ | ✗ | ✗ |

**Tabella dell'orientamento ST7796** (applicata all'interno di `esp_lcd_new_panel_st7796()`):

| Enum | swap_xy | mirror (X, Y) |
|---|---|---|
| `portrait` | ✗ | (✗, ✗) |
| `landscape` | ✓ | (✗, ✗) |
| `portrait_invert` | ✗ | (✓, ✓) |
| `landscape_invert` | ✓ | (✓, ✓) |

> ⚠️ `swap_xy` senza alcun mirror è una **riflessione**, non una rotazione — il caso `landscape` dello ST7796 potrebbe richiedere un override MADCTL specifico della scheda. Vedi [`display_drivers.md § Orientation math`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#orientation-math-why-swap_xy-alone-is-a-reflection-not-a-rotation) per la dimostrazione e i valori di workaround per ogni scheda.

---

## Pipeline di flush di LVGL

I controller del pannello SPI possiedono la propria GRAM, quindi la MCU deve solo inviare tramite DMA i rettangoli di pixel modificati. Il pannello esegue poi in autonomia lo scan-out della sua GRAM verso il vetro, in modo indipendente dall'attività SPI.

```mermaid
sequenceDiagram
    participant LVGL as LVGL (Core 1)
    participant BSP as lvgl_flush_cb (BSP)
    participant DRV as panel_*_draw_bitmap()
    participant DMA as SPI DMA
    participant ISR as on_color_trans_done (ISR)
    participant NOTIFY as notify_lvgl_flush_ready (BSP)

    LVGL->>BSP: flush_cb(drv, area, color_map)
    BSP->>DRV: esp_lcd_panel_draw_bitmap(panel, x0,y0,x1,y1, data)
    DRV->>DMA: CASET (0x2A) + RASET (0x2B) + RAMWR (0x2C) + dati dei pixel
    Note over DMA: Trasferimento DMA asincrono in corso
    DMA->>ISR: Interrupt di transazione completata
    ISR->>NOTIFY: notify_lvgl_flush_ready()
    NOTIFY->>LVGL: lv_disp_flush_ready(drv)
    Note over LVGL: Buffer di rendering liberato - il frame successivo può iniziare
```

**Modelli di segnalazione del flush nelle schede SPI:**

| Modello | Schede | Meccanismo |
|---|---|---|
| **Asincrono (preferito)** | Tutte le schede SPI di questo repo | callback `on_color_trans_done` nella configurazione IO del pannello → `notify_lvgl_flush_ready()` → `lv_disp_flush_ready()` |
| **Sincrono** | Schede precedenti/semplici | `lv_disp_flush_ready()` chiamato direttamente alla fine di `lvgl_flush_cb()`, in blocco fino al completamento del trasferimento SPI |

> Il modello asincrono permette a LVGL di preparare il buffer di rendering successivo mentre il DMA svuota quello corrente: fondamentale per mantenere FPS fluidi oltre 30 con un clock SPI limitato.

**⚠️ Vincolo del thread LVGL:** `lv_disp_flush_ready()` deve essere chiamato solo dal task LVGL (Core 1) o tramite un wrapper sicuro per le ISR. Non chiamarlo mai direttamente da una ISR SPI senza l'indirezione di `notify_lvgl_flush_ready()`.

---

## Configurazione del backlight

`backlight_config_t` (da `disp_backlight_config.h`) è il tipo condiviso per il controllo del backlight, usato in tutte le schede SPI. Supporta sia il GPIO semplice sia la regolazione PWM tramite LEDC.

| Campo | `pwm_control = false` | `pwm_control = true` |
|---|---|---|
| `gpio_num` | ✓ usato | ✓ usato |
| `output_invert` | ✓ usato | ✓ usato |
| `timer_idx`, `channel_idx` | ignorato | ✓ usato |
| `duty`, `freq_hz`, `resolution_bits` | ignorato | ✓ usato |

Il driver ILI9341 gestisce il proprio backlight internamente (semplice `gpio_set_level()`) usando la sotto-struttura `backlight` di `spi_ili9341_config_t`. `backlight_config_t` è disponibile per i BSP che gestiscono il backlight in modo indipendente dal driver del pannello.

---

## Riepilogo delle operazioni del pannello

Entrambi i driver implementano la medesima vtable `esp_lcd_panel_t`:

| Operazione | Funzione ILI9341 | Funzione ST7796 | Comando/i SPI |
|---|---|---|---|
| Elimina | `panel_ili9341_del` | `lcd_panel_del` | — (solo liberazione) |
| Reset | `panel_ili9341_reset` | `lcd_panel_reset` | `0x01` (SW) |
| Inizializzazione | `panel_ili9341_init` | `lcd_panel_init` | `0x11`,`0x36`,`0x3A`,`0xE0`,`0xE1`,`0x29` |
| Disegna bitmap | `panel_ili9341_draw_bitmap` | `lcd_panel_draw_bitmap` | `0x2A`, `0x2B`, `0x2C` |
| Specchia | `panel_ili9341_mirror` | `lcd_panel_mirror` | `0x36` |
| Scambia XY | `panel_ili9341_swap_xy` | `lcd_panel_swap_xy` | `0x36` |
| Inverti colore | `panel_ili9341_invert_color` | `lcd_panel_invert_color` | `0x20`/`0x21` |
| Imposta gap | `panel_ili9341_set_gap` | `lcd_panel_set_gap` | — (salvato, usato nel disegno) |
| Display acceso/spento | `panel_ili9341_disp_on_off` | `lcd_panel_disp_on_off` | `0x28`/`0x29` |

---

## Riferimento dettagliato dei componenti

Per la documentazione per funzione, le descrizioni dei campi di configurazione, il dettaglio della tabella dei comandi di inizializzazione e le firme delle API pubbliche, vedi:

➡ **[`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md)** — riferimento completo dei componenti per tutti e tre i driver di questo modulo

---

## Documentazione correlata

| Documento | Contenuto |
|---|---|
| [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Confronto tra le famiglie di pannelli SPI e RGB; matematica dell'orientamento/rotazione; costo in PCLK di `swap_xy`; convenzione del conteggio dei pixel in `gfx.c`; `ESP3D_DYNAMIC_ROTATION_FEATURE`; tabella completa di riferimento delle schede |
| [`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md) | Riferimento dei componenti per driver: strutture di configurazione, strutture del pannello, tabelle delle operazioni, diagrammi del flusso di inizializzazione, API pubblica |
| [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) | Driver del bus parallelo I80 (RM68120, ST7796 i80) |
| [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) | Driver paralleli RGB (EK9716, ILI9485, ST7262) |
| [`bsp_board_initialization.md`](bsp_board_initialization.md) | `board_init.c` per scheda — chiama questi driver e collega `lvgl_flush_cb` |
| [`bsp_board_initialization_display.md`](bsp_board_initialization_display.md) | Inizializzazione BSP specifica del display: callback di flush, eventi vsync, segnalazione del flush completato |
| [`bsp_touch_controllers.md`](bsp_touch_controllers.md) | Controller touch — l'orientamento deve essere calibrato in modo indipendente dal display |
| [`guides/board_build_guidelines.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Passi per il porting di nuove schede SPI |
