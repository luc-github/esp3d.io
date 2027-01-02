---
title: "BSP-Display-Treiber — Intel 8080 (i80) Parallel-Bus"
---

# BSP-Display-Treiber — Intel 8080 (i80) Parallel-Bus

## Einführung

Das Modul `bsp_display_drivers_i80` stellt herstellerspezifische LCD-Panel-Treiber für Displays bereit, die über den **Intel 8080 (i80) 8-Bit- oder 16-Bit-Parallel-Bus** angebunden sind, der auch als 8080-Parallel-Schnittstelle bekannt ist. Diese Treiber werden auf ESP32-S3-Boards eingesetzt, wenn der Bedarf an Display-Bandbreite über dem liegt, was SPI liefern kann, die anspruchsvollere RGB-Parallel-Schnittstelle jedoch nicht verfügbar ist oder nicht benötigt wird.

Zwei Controller-Familien werden unterstützt:

| Treiber | Controller | Board |
|--------|-----------|-------|
| `disp_rm68120` | RM68120 (16-Bit-i80-Befehlskodierung) | `esp32s3_hmi43v3` |
| `disp_st7796_i80` | ST7796 (Standard-8-Bit-i80) | `esp32s3_zx3d50ce02s_usrc_4832` |

Beide Treiber befinden sich in der [Hardware-Abstraktionsschicht des BSP](bsp_bsp_board_initialization.md) und kapseln das ESP-IDF-Framework `esp_lcd`. Die SPI-basierten Gegenstücke zu diesen Treibern sind in [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md) dokumentiert. RGB-Parallel-Panel-Treiber befinden sich in [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md).

---

## Architektur

### Schichtenmodell

Jeder i80-Treiber ist in zwei Schichten gegliedert:

```mermaid
graph TD
    subgraph BSP["BSP-Ebene (board_init.c)"]
        BI[board_init] --> DC[disp_xxx_configure]
        BI --> IL[init_lvgl]
        IL --> FCB[lvgl_flush_cb]
        FCB -->|esp_lcd_panel_draw_bitmap| PH[Panel-Handle]
    end

    subgraph WRAPPER["Wrapper-Ebene (disp_rm68120.c / disp_st7796_i80.c)"]
        DC --> BUS[esp_lcd_new_i80_bus]
        BUS --> PIO[esp_lcd_new_panel_io_i80]
        PIO --> NP[esp_lcd_new_panel_xxx]
        NP --> PH
        ISR[on_color_trans_done-ISR] -->|flush_ready_cb| FCready[i80_flush_ready_cb]
        FCready -->|lv_display_flush_ready| LVGL
    end

    subgraph PANEL["Panel-Ebene (rm68120_panel.c / st7796_i80_panel.c)"]
        PH --> INIT[panel_init]
        PH --> DRAW[panel_draw_bitmap]
        PH --> RESET[panel_reset]
        PH --> MIRROR[panel_mirror / swap_xy]
        PH --> DEL[panel_del]
    end
```

- **Wrapper-Ebene** — Erstellt den i80-Bus, das Panel-IO und die Panel-Objekte. Installiert den ISR-Callback, der das Interrupt für den abgeschlossenen DMA-Transfer an das Flush-bereit-Signal von LVGL weiterleitet. Stellt die Accessoren `_get_panel_handle()` und `_get_io_handle()` für die BSP-Funktion `init_lvgl` bereit.
- **Panel-Ebene** — Implementiert die Standard-Schnittstelle `esp_lcd_panel_t` mit virtuellem Dispatch (`init`, `reset`, `draw_bitmap`, `mirror`, `swap_xy`, `set_gap`, `invert_color`, `disp_on_off`, `del`). Jede Funktion sendet die entsprechenden Controller-Befehle über den i80-IO-Handle.

---

### Komponentenübersicht

```mermaid
graph LR
    subgraph RM68120
        RM_CFG["disp_rm68120_config.h\ndisp_rm68120_config_t\ndisp_rm68120_orientation_t\ndisp_rm68120_flush_ready_cb_t"]
        RM_WRAP["disp_rm68120.c\ndisp_rm68120_configure()\ndisp_rm68120_get_io_handle()\ndisp_rm68120_get_panel_handle()"]
        RM_PANEL["rm68120_panel.c\nrm68120_panel_t\nesp_lcd_new_panel_rm68120()\npanel_rm68120_*()"]
        RM_CFG --> RM_WRAP
        RM_CFG --> RM_PANEL
        RM_WRAP --> RM_PANEL
    end

    subgraph ST7796_I80
        ST_CFG["disp_st7796_i80_config.h\ndisp_st7796_i80_config_t\ndisp_st7796_i80_orientation_t\ndisp_st7796_i80_flush_ready_cb_t"]
        ST_WRAP["disp_st7796_i80.c\ndisp_st7796_i80_configure()\ndisp_st7796_i80_get_io_handle()\ndisp_st7796_i80_get_panel_handle()"]
        ST_PANEL["st7796_i80_panel.c\nst7796_i80_panel_t\nesp_lcd_new_panel_st7796_i80()\npanel_st7796_i80_*()"]
        ST_CFG --> ST_WRAP
        ST_CFG --> ST_PANEL
        ST_WRAP --> ST_PANEL
    end

    HMI["esp32s3_hmi43v3\nboard_init.c"] --> RM_WRAP
    ZX["esp32s3_zx3d50ce02s_usrc_4832\nboard_init.c"] --> ST_WRAP
```

---

## Konfigurationsstrukturen

Beide Treiber verwenden Konfigurationsstrukturen, die die drei nativen Konfigurations-Substrukturen von `esp_lcd` aus ESP-IDF bündeln. Die Pin-Zuweisungen sind **nicht** hier gespeichert — sie stammen aus boardspezifischen Konstanten, die in `board_init.c` definiert und bei der Initialisierung übergeben werden.

### `disp_rm68120_config_t`

```c
// hardware/drivers_video_i80/disp_rm68120/disp_rm68120_config.h
typedef struct {
    esp_lcd_i80_bus_config_t      bus_config;    // Data pins, clock frequency, data width
    esp_lcd_panel_io_i80_config_t io_config;     // CS, DC, command bits, color space
    esp_lcd_panel_dev_config_t    panel_config;  // Reset GPIO, RGB order, bits-per-pixel
    disp_rm68120_orientation_t    orientation;   // PORTRAIT / LANDSCAPE / *_INVERTED
    uint16_t                      hor_res;       // Horizontal resolution (pixels)
    uint16_t                      ver_res;       // Vertical resolution (pixels)
} disp_rm68120_config_t;

typedef void (*disp_rm68120_flush_ready_cb_t)(void);  // ISR-safe flush-complete signal
```

### `disp_st7796_i80_config_t`

```c
// hardware/drivers_video_i80/disp_st7796_i80/disp_st7796_i80_config.h
typedef struct {
    esp_lcd_i80_bus_config_t      bus_config;
    esp_lcd_panel_io_i80_config_t io_config;
    esp_lcd_panel_dev_config_t    panel_config;
    disp_st7796_i80_orientation_t orientation;
    uint16_t                      hor_res;
    uint16_t                      ver_res;
} disp_st7796_i80_config_t;

typedef void (*disp_st7796_i80_flush_ready_cb_t)(void);
```

Beide Strukturen sind **in ihrer Form identisch** und unterscheiden sich nur im Typ der Ausrichtungs-Enum, sodass Board-Autoren beim Portieren auf ein neues i80-Board dem gleichen Muster folgen können.

### Unterstützte Ausrichtungen

| Enum-Wert | Rotation | MADCTL `MV` | Hinweise |
|---|---|---|---|
| `*_ORIENTATION_PORTRAIT` | 0° | — | Native Ausrichtung des Panels |
| `*_ORIENTATION_LANDSCAPE` | 90° | gesetzt | Tausch von Breite ↔ Höhe |
| `*_ORIENTATION_PORTRAIT_INVERTED` | 180° | — | MY + MX gesetzt |
| `*_ORIENTATION_LANDSCAPE_INVERTED` | 270° | gesetzt | MY + MX + MV |

---

## API der Wrapper-Ebene

Beide Wrapper stellen eine öffentliche API mit drei Funktionen nach der gleichen Konvention bereit.

### RM68120

```c
// hardware/drivers_video_i80/disp_rm68120/disp_rm68120.c

esp_err_t disp_rm68120_configure(
    const disp_rm68120_config_t *config,
    disp_rm68120_flush_ready_cb_t flush_ready_cb);

esp_lcd_panel_handle_t    disp_rm68120_get_panel_handle(void);
esp_lcd_panel_io_handle_t disp_rm68120_get_io_handle(void);
```

### ST796 i80

```c
// hardware/drivers_video_i80/disp_st7796_i80/disp_st7796_i80.c

esp_err_t disp_st7796_i80_configure(
    const disp_st7796_i80_config_t *config,
    disp_st7796_i80_flush_ready_cb_t flush_ready_cb);

esp_lcd_panel_handle_t    disp_st7796_i80_get_panel_handle(void);
esp_lcd_panel_io_handle_t disp_st7796_i80_get_io_handle(void);
```

Die Funktion `configure` wird **einmal** während `board_init` aufgerufen. Ein zweiter Aufruf gibt sofort `ESP_FAIL` zurück — beide Wrapper halten einen statischen `_panel_handle`-Zeiger und verhindern eine erneute Initialisierung. Die beiden `get_*`-Funktionen geben die statisch gespeicherten Handles zurück und protokollieren einen Fehler, wenn sie vor `configure` aufgerufen werden.

---

## Panel-Ebene — interne Strukturen

### `rm68120_panel_t`

```c
typedef struct {
    esp_lcd_panel_t           base;          // Must be first — vtable pointer
    esp_lcd_panel_io_handle_t io;
    int                       reset_gpio_num;
    bool                      reset_level;
    uint16_t                  width;         // Logical width after orientation mapping
    uint16_t                  height;        // Logical height after orientation mapping
    uint8_t                   dir;           // scr_dir_t — one of 8 scan directions
    int                       x_gap;
    int                       y_gap;
    unsigned int              bits_per_pixel;
    uint8_t                   madctl_val;    // MADCTL register (0x3600)
    uint8_t                   colmod_cal;    // COLMOD register (0x3A00)
} rm68120_panel_t;
```

Das Feld `dir` verwaltet eine von acht `scr_dir_t`-Scanrichtungen (z. B. `SCR_DIR_LRTB`, `SCR_DIR_TBLR`), die aus der beim Konstruieren gewählten Ausrichtung abgeleitet wird. Dies ist ein RM68120-spezifisches Konzept: Die Scanrichtung des Controllers und das MADCTL-Register werden gemeinsam gesetzt, um für jede Drehung die korrekte Pixelreihenfolge zu erzeugen, wobei `width` und `height` für Querformat-Ausrichtungen vertauscht werden.

### `st7796_i80_panel_t`

```c
typedef struct {
    esp_lcd_panel_t           base;
    esp_lcd_panel_io_handle_t io;
    int                       reset_gpio_num;
    bool                      reset_level;
    int                       x_gap;
    int                       y_gap;
    unsigned int              bits_per_pixel;
    uint8_t                   madctl_val;    // MADCTL register (LCD_CMD_MADCTL)
    uint8_t                   colmod_cal;    // COLMOD register (LCD_CMD_COLMOD)
} st7796_i80_panel_t;
```

Die Struktur des ST7796 ist einfacher — die Ausrichtung wird von der Wrapper-Schicht über `esp_lcd_panel_swap_xy` nach `panel_init` angewendet, anstatt bereits bei der Konstruktion im Panel-Struct kodiert zu werden.

---

## Datenfluss: LVGL-Flush bis zum Display

Der Flush-Zyklus ist der kritische Echtzeitpfad. Er muss zeitnah abgeschlossen werden, damit der Tick-Timer von LVGL den UI-Task auf Core 1 nicht blockiert.

```mermaid
sequenceDiagram
    participant LVGL as LVGL (Core 1)
    participant BSP  as lvgl_flush_cb (BSP)
    participant DRV  as panel_draw_bitmap
    participant DMA  as I80-DMA-Engine
    participant ISR  as on_color_trans_done (ISR)
    participant CB   as i80_flush_ready_cb

    LVGL->>BSP: Rendering abgeschlossen, lv_area_t als dirty markiert
    BSP->>BSP: Optionaler RGB565-Byte-Swap (DISPLAY_SWAP_COLOR_FLAG)
    BSP->>DRV: esp_lcd_panel_draw_bitmap(x1, y1, x2+1, y2+1, px_map)
    DRV->>DRV: Fensterregister CASET / RASET senden
    DRV->>DMA: esp_lcd_panel_io_tx_color(RAMWR, buf, len)
    DMA-->>ISR: Interrupt bei abgeschlossenem DMA-Transfer
    ISR->>CB: flush_ready_cb() über user_ctx
    CB->>LVGL: lv_display_flush_ready(lvgl_display)
    LVGL->>LVGL: Display als bereit markieren, nächster Frame kann beginnen
```

**Kernpunkte:**
- `on_color_trans_done` wird aus dem **ISR-Kontext** aufgerufen (DMA-Interrupt des i80-Busses). Der gespeicherte `flush_ready_cb` muss ISR-sicher sein. `lv_display_flush_ready` ist in LVGL v9 ISR-sicher.
- `esp_lcd_panel_draw_bitmap` blockiert beim Senden der CASET/RASET-Befehlsparameter, startet anschließend die DMA-Pixelübertragung asynchron und kehrt zurück.
- LVGL darf `px_map` **nicht** ändern, bis `lv_display_flush_ready` empfangen wurde.
- Wenn die Snapshot-Funktion aktiviert ist, fängt `lvgl_flush_cb` `px_map` vor dem Zeichenaufruf ab, um die Roh-Pixeldaten in einer Datei im Dateisystem zu speichern.

---

## Unterschiede bei der Befehlskodierung

Die beiden Controller unterscheiden sich grundlegend darin, wie Befehle über den i80-Bus adressiert werden:

### RM68120 — 16-Bit-Adresskodierung

Der RM68120 verwendet ein **16-Bit-Befehlswort**, bei dem das hohe Byte die Registeradresse und das niedrige Byte der Sub-Index für mehrbyte-Register ist. Die Befehle werden mit dem `<< 8`-Shift-Muster aufgebaut:

```c
// CASET split into 4 separate single-byte writes (MSB first)
esp_lcd_panel_io_tx_param(io, (LCD_CMD_CASET << 8) + 0, (uint16_t[]){(x_start >> 8) & 0xFF}, 2);
esp_lcd_panel_io_tx_param(io, (LCD_CMD_CASET << 8) + 1, (uint16_t[]){x_start & 0xFF}, 2);
esp_lcd_panel_io_tx_param(io, (LCD_CMD_CASET << 8) + 2, (uint16_t[]){((x_end-1) >> 8) & 0xFF}, 2);
esp_lcd_panel_io_tx_param(io, (LCD_CMD_CASET << 8) + 3, (uint16_t[]){(x_end-1) & 0xFF}, 2);
// Pixel data
esp_lcd_panel_io_tx_color(io, LCD_CMD_RAMWR << 8, color_data, len);
```

Diese 16-Bit-Kodierung erfordert, dass `bus_config` für eine 16-Bit-Datenbreite eingerichtet wird und `io_config.lcd_cmd_bits` zum Adressierungsmodell des Controllers passt.

### ST7796 i80 — Standard-8-Bit-Befehle

Der ST7796 verwendet Standard-LCD-Befehle mit jeweils einem Byte, konsistent mit der SPI-Variante desselben Controllers. Spalten- und Zeilenadressen werden in einer einzigen 4-Byte-Parametertransaktion zusammengefasst:

```c
// CASET as a single 4-byte parameter block
esp_lcd_panel_io_tx_param(io, LCD_CMD_CASET,
    (uint8_t[]){
        (x_start >> 8) & 0xFF, x_start & 0xFF,
        ((x_end - 1) >> 8) & 0xFF, (x_end - 1) & 0xFF,
    }, 4);
esp_lcd_panel_io_tx_color(io, LCD_CMD_RAMWR, color_data, len);
```

---

## Initialisierungssequenzen

### RM68120-Initialisierung

Der RM68120 benötigt eine umfangreiche herstellerspezifische Registersequenz in `rm68120_reg_config()`, bevor das Panel verwendet werden kann:

```mermaid
flowchart TD
    A[esp_lcd_new_panel_rm68120] --> B[rm68120_panel_t zuweisen]
    B --> C[Reset-GPIO konfigurieren]
    C --> D[Ausrichtung zuweisen + madctl_val + Vertauschen von Breite/Höhe zuordnen]
    D --> E[colmod_cal aus bits_per_pixel setzen]
    E --> F[Funktionszeiger der vtable zuweisen]
    F --> G[Panel-Handle zurückgeben]
    G --> H[panel_rm68120_reset]
    H --> I[GPIO-Toggle 20ms je Flanke\noder SW SWRESET + 20ms]
    I --> J[panel_rm68120_init]
    J --> K[rm68120_reg_config\nSeitenfreigabe + Gamma-Tabellen\n+ Stromversorgung + VCOM + Timing]
    K --> L[SLPOUT + 100ms Verzögerung]
    L --> M[MADCTL - Scanrichtung]
    M --> N[COLMOD - Pixelformat]
    N --> O[DISPON]
```

`rm68120_reg_config` führt etwa 200 Registerwrites über mehrere Herstellerseiten aus:

| Registerbereich | Zweck |
|---|---|
| `F000–F004` | Seitenfreigabe (Freischalten der Herstellerregister) |
| `D1xx–D6xx` | Gamma-Korrekturkurven mit 6 Kanälen (je 52 Punkte, R/G/B positiv und negativ) |
| `B0xx–B2xx` | AVDD-Spannungseinstellung |
| `B1xx` | AVEE-Spannungseinstellung |
| `B6xx–B9xx` | AVDD / AVEE / VCL-Anhebung |
| `BAxx` | VGLX-Spannung |
| `BCxx–BDxx` | Gamma-Referenzspannungen (VGMP / VGMN) |
| `BE01` | VCOM-Pegel |
| `B700, C80x` | Gate-EQ-Steuerung und Display-Timing |
| `3500` | Aktivierung des TE-Signals (Tearing Effect) |
| `3A00` | COLMOD (Pixelformat) |
| `3600` | Memory Data Access Control (MADCTL) |

### ST7796 i80-Initialisierung

Der ST7796 verwendet eine minimale Sequenz, die strukturell identisch zu seinem SPI-Pendant ist:

```mermaid
flowchart TD
    A[esp_lcd_new_panel_st7796_i80] --> B[st7796_i80_panel_t zuweisen]
    B --> C[Reset-GPIO konfigurieren]
    C --> D[RGB-Reihenfolge auf madctl_val abbilden]
    D --> E[colmod_cal aus bits_per_pixel setzen]
    E --> F[Funktionszeiger der vtable verbinden]
    F --> G[Panel-Handle zurückgeben]
    G --> H[panel_st7796_i80_reset]
    H --> I[GPIO-Toggle 10 ms je Flanke\noder SW SWRESET + 20 ms]
    I --> J[panel_st7796_i80_init]
    J --> K[SLPOUT + 100 ms]
    K --> L[MADCTL]
    L --> M[COLMOD]
    M --> N[DISPON]
    N --> O[Wrapper: invert_color true]
    O --> P[Wrapper: swap_xy bei Querformat]
```

## Referenz zu den Panel-Operationen

Alle Operationen folgen dem Vtable-Vertrag von `esp_lcd_panel_t`. Beide Treiber implementieren die vollständige Menge:

| Operation | RM68120-Funktion | ST7796-i80-Funktion | Hinweise |
|-----------|-----------------|---------------------|-------|
| Löschen | `panel_rm68120_del` | `panel_st7796_i80_del` | Gibt den Reset-GPIO frei, gibt die Struktur frei |
| Reset | `panel_rm68120_reset` | `panel_st7796_i80_reset` | HW (GPIO) oder SW (SWRESET) |
| Init | `panel_rm68120_init` | `panel_st7796_i80_init` | Sendet die Vendor-Initialisierungssequenz |
| Bitmap zeichnen | `panel_rm68120_draw_bitmap` | `panel_st7796_i80_draw_bitmap` | CASET → RASET → RAMWR |
| Farbe invertieren | `panel_rm68120_invert_color` | `panel_st7796_i80_invert_color` | INVON / INVOFF |
| Spiegeln | `panel_rm68120_mirror` | `panel_st7796_i80_mirror` | MX-/MY-Bits in MADCTL |
| XY tauschen | `panel_rm68120_swap_xy` | `panel_st7796_i80_swap_xy` | MV-Bit in MADCTL |
| Versatz setzen | `panel_rm68120_set_gap` | `panel_st7796_i80_set_gap` | Koordinatenversatz (x_gap, y_gap) |
| Anzeige ein/aus | `panel_rm68120_disp_off` | `panel_st7796_i80_disp_off` | DISPON / DISPOFF |

### Bitmap zeichnen — Berechnung der Fensteradresse

Beide Treiber wenden den Versatz `x_gap`/`y_gap` an, bevor sie die Fensteradresse senden:

```
effective_x_start = x_start + x_gap
effective_y_start = y_start + y_gap
effective_x_end   = x_end   + x_gap   (stored as x_end - 1 in CASET register)
effective_y_end   = y_end   + y_gap   (stored as y_end - 1 in RASET register)
transfer_bytes    = (x_end - x_start) × (y_end - y_start) × bits_per_pixel / 8
```

Der Gap-Mechanismus behandelt Versätze zwischen physischer und logischer Auflösung, wenn der aktive Bereich eines Panels nicht bei der Controller-Adresse 0,0 beginnt. Siehe [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) für die allgemeine Einordnung und den Kontext des Gap-Designs.

---

## Board-Integration

### `esp32s3_hmi43v3` — RM68120

```
board_init()
 ├── activity_manager_init()
 ├── init_io_expander()                    ← TCA9554/CH422G: reset/power-enable lines
 ├── disp_rm68120_configure(               ← create i80 bus + RM68120 panel
 │       &disp_rm68120_default_config,
 │       i80_flush_ready_cb)
 ├── init_touch_controller()               ← see bsp_touch_controllers.md
 └── init_lvgl()
      ├── lv_init()
      ├── disp_rm68120_get_panel_handle()  ← retrieve handle for LVGL user_data
      ├── lv_display_create(WIDTH, HEIGHT)
      ├── heap_caps_malloc(DMA) × 1 or 2  ← DMA-capable SRAM draw buffers
      ├── lv_display_set_flush_cb(lvgl_flush_cb)
      └── esp_timer periodic (LVGL tick)
```

Der IO-Expander (`init_io_expander`) auf diesem Board steuert die Power-Enable- und Reset-Leitungen des RM68120. Die Pins des i80-Datenbusses sind direkt an die GPIO-Matrix des ESP32-S3 angeschlossen. Siehe [bsp_io_expanders.md](bsp_io_expanders.md) für den IO-Expander-Treiber.

### `esp32s3_zx3d50ce02s_usrc_4832` — ST7796 i80

```
board_init()
 ├── activity_manager_init()
 ├── backlight_configure()                     ← PWM backlight (optional)
 │   backlight_set(0)                          ← start dark, avoid flash on boot
 ├── disp_st7796_i80_configure(                ← create i80 bus + ST7796 panel
 │       &disp_st7796_i80_default_config,
 │       i80_flush_ready_cb)
 ├── init_touch_controller()
 └── init_lvgl()
      ├── lv_init()
      ├── disp_st7796_i80_get_panel_handle()
      └── ... (identical LVGL setup pattern)
```

---

## Abhängigkeitsdiagramm

```mermaid
graph TD
    BSP_BOARD[bsp_bsp_board_initialization] -->|ruft configure auf| I80[bsp_display_drivers_i80]

    I80 -->|esp_lcd_new_i80_bus\nesp_lcd_new_panel_io_i80| ESP_LCD[ESP-IDF esp_lcd]
    I80 -->|lv_display_flush_ready| LVGL[LVGL v9]
    I80 -->|esp3d_log_e / esp3d_log| LOG[esp3d_log]
    I80 -->|gpio_config / gpio_set_level| IDF_GPIO[ESP-IDF GPIO]
    I80 -->|vTaskDelay| FREERTOS[FreeRTOS]

    BSP_BOARD -->|IO-Leitungen / Reset| IO_EXP[bsp_io_expanders]
    BSP_BOARD -->|Hintergrundbeleuchtung PWM| BACKLIGHT[disp_backlight]
    BSP_BOARD -->|Touch-Lesen| TOUCH[bsp_touch_controllers]
```

---

## Überlegungen zu Speicher und Timing

### DMA-Puffer

Die Zeichenpuffer von LVGL müssen mit `MALLOC_CAP_DMA` alloziert werden, weil die i80-DMA-Engine direkt aus ihnen liest:

```c
lvgl_buf1 = heap_caps_malloc(draw_buf_size, MALLOC_CAP_DMA);
```

Auf dem ESP32-S3 ist DMA-fähiger Speicher der interne SRAM. Auf beiden Boards wird ein teilweiser Render-Modus (`LV_DISPLAY_RENDER_MODE_PARTIAL`) verwendet, um die Puffergröße angesichts der SRAM-Begrenzungen des ESP32 in handlichen Grenzen zu halten. Double-Buffering (`DISPLAY_USE_DOUBLE_BUFFER_FLAG`) kann aktiviert werden, damit LVGL in einen Puffer rendert, während die DMA-Engine den anderen überträgt.

### ISR-Einschränkungen

`i80_flush_ready_cb` wird im **Interrupt-Kontext** ausgeführt:

```c
static void i80_flush_ready_cb(void) {
    lv_display_flush_ready(lvgl_display);  // ISR-safe in LVGL v9
}
```

Der interne Shim `disp_*_notify_flush_ready`, der als `on_color_trans_done` in `esp_lcd_panel_io_i80_config_t.user_ctx` registriert ist, wandelt den Context-Pointer zurück zu `disp_*_flush_ready_cb_t` und ruft ihn auf. Diese Funktion darf keine blockierende FreeRTOS-API aufrufen (kein `xQueueSend`, `vTaskDelay`, `xSemaphoreTake` usw.).

### Byte-Swap der Farbdaten

Auf beiden Boards wird bedingt ein Byte-Swap auf die RGB565-Pixeldaten angewendet, bevor `esp_lcd_panel_draw_bitmap` aufgerufen wird:

```c
if (DISPLAY_SWAP_COLOR_FLAG) {
    lv_draw_sw_rgb565_swap(px_map, pixel_count);
}
```

Dies kompensiert Unterschiede in der Endianness zwischen der internen Farbdarstellung von LVGL und dem, was der i80-Controller erwartet. Ob der Swap nötig ist, hängt von der Verdrahtung des Boards und der Controller-Konfiguration ab.

---

## Zusammenfassung des Treibervergleichs

| Aspekt | RM68120 | ST7796 i80 |
|--------|---------|-----------|
| Breite des Befehlsworts | 16 Bit (`cmd << 8`) | 8 Bit (Standard) |
| Länge der Init-Sequenz | ~200 Register-Schreibvorgänge (Gamma-Tabellen + Power) | ~5 Befehle |
| Handhabung der Ausrichtung | Intern (`dir`-Feld, 8 Scanrichtungen, MADCTL pro Ausrichtung) | `swap_xy` / `mirror` werden vom Wrapper nach dem Init angewendet |
| Farbinversion | Explizit INVON / INVOFF | Wrapper ruft `invert_color(true)` nach dem Init auf |
| Bits pro Pixel | 16 / 18 / 24 | 16 / 18 / 24 |
| Reihenfolge der RGB-Elemente | RGB oder BGR über `madctl_val` | RGB oder BGR über `madctl_val` |
| Breite des Reset-Impulses | 20 ms je Flanke | 10 ms je Flanke |
| Eingesetzt auf Board | `esp32s3_hmi43v3` | `esp32s3_zx3d50ce02s_usrc_4832` |

---

## Verwandte Dokumentation

- [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md) — SPI-Panel-Treiber (ILI9341, ST7796 SPI)
- [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md) — RGB-Parallel-Panel-Treiber (EK9716, ILI9485, ST7262)
- [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) — Vollständige Board-Init-Sequenz und Display-Feature-Flags
- [bsp_io_expanders.md](bsp_io_expanders.md) — TCA9554 / CH422G IO-Expander für Panel-Reset/Power auf HMI43v3
- [bsp_touch_controllers.md](bsp_touch_controllers.md) — Touch-Controller-Treiber für diese Displays
- [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) — Architektur der Display-Treiber auf hoher Ebene: SPI vs. i80 vs. RGB, physische/logische Auflösung, Rotationsmathematik
