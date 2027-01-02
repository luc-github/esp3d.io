---
title: "Anzeigetreiber — SPI (`display_drivers_spi`)"
---

# Anzeigetreiber — SPI (`display_drivers_spi`)

## Einführung

Das Modul `display_drivers_spi` ist die SPI-Panel-Controller-Treiberschicht der Hardware-Abstraktionsschicht (Hardware Abstraction Layer, HAL). Es stellt zwei benutzerdefinierte, mit ESP-IDF kompatible LCD-Paneltreiber bereit — einen für den **ILI9341** und einen für den **ST7796S** Controller — zusammen mit einem gemeinsamen Konfigurationstyp für die Hintergrundbeleuchtung. Seit a14 enthält es außerdem die beiden Treiber der 1.47"-Boards: **JD9853** (eigener Paneltreiber + Wrapper) und **ST7789** (Wrapper um den ESP-IDF-Paneltreiber), siehe [JD9853 und ST7789](#jd9853-und-st7789--wrapper-mit-einem-einzigen-aufruf-a14). Beide Treiber implementieren die Standard-Schnittstelle der virtuellen Funktionen von `esp_lcd_panel_t`, sodass allerhöherer Code (BSP, LVGL) entweder Anzeigecontroller über dieselbe einheitliche API ansteuern kann.

**Für was dieses Modul verantwortlich ist:**

- Zuweisen, Initialisieren und Besitzen des `esp_lcd_panel_t`-Handles für jeden unterstützten SPI-Controller
- Verwalten des SPI-Busses und der DMA-Pipeline für die Pixelübertragung
- Implementieren der MADCTL-basierten Ausrichtung (0°/90°/180°/270°) ohne CPU-Kosten pro Frame
- Bereitstellen des ISR-Callback-Hooks `on_color_trans_done`, der den Render-Puffer von LVGL freigibt, nachdem eine DMA-Übertragung abgeschlossen ist
- Bereitstellen eines Typs `backlight_config_t` für die Hintergrundbeleuchtungssteuerung über GPIO oder PWM

**Für was dieses Modul nicht verantwortlich ist:**

- RGB-Parallel-Paneltreiber → siehe [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md)
- Intel-8080-Parallel-Paneltreiber (i80) → siehe [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md)
- Konfiguration des Touch-Controllers → siehe [`bsp_touch_controllers.md`](bsp_touch_controllers.md)
- Pin-Zuweisungen pro Board und die Verdrahtung des LVGL-Flush-Callbacks → siehe [`bsp_board_initialization.md`](bsp_board_initialization.md)
- Ausrichtungsmathematik, Vergleich der Panel-Familien SPI und RGB, Pixelzähl-Konvention in `gfx.c` → siehe [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)

---

## Position des Moduls in der HAL

```mermaid
graph TD
    HAL["Hardware_Abstraction_Layer"]
    BSP["bsp"]
    CURRENT["display_drivers_spi ← aktuelles Modul"]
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

    BOARD_INIT -->|"calls configure / get_panel_handle\nwires lvgl_flush_cb"| CURRENT
    CURRENT -->|"teilt möglicherweise den SPI-Bus mit"| TOUCH
```

---

## Dateizuordnung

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

## Komponentenarchitektur

```mermaid
graph LR
    subgraph display_drivers_spi["display_drivers_spi"]
        subgraph ILI["ILI9341 (disp_ili9341/)"]
            ILI_CFG["spi_ili9341_config_t\n(disp_ili9341_config.h)"]
            ILI_CMD["ili9341_init_cmd_t\n(Init-Befehlstabelle)"]
            ILI_PANEL["ili9341_panel_t\n(interner Zustand)"]
            ILI_CONF["ili9341_spi_configure()\n(öffentlicher Einstiegspunkt)"]
            ILI_GET["ili9341_spi_get_panel_handle()\nili9341_spi_get_io_handle()"]
        end

        subgraph ST7["ST7796S (disp_st7796/)"]
            ST_CFG1["spi_st7796_config_t\n(disp_st7796_config.h)"]
            ST_CFG2["esp_spi_st7796_config_t\n(st7796.h)"]
            ST_PANEL["lcd_panel_t\n(interner Zustand)"]
            ST_NEW["esp_lcd_new_panel_st7796()\n(öffentlicher Einstiegspunkt)"]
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

Sowohl `ili9341_panel_t` als auch `lcd_panel_t` (die interne Struktur von ST7796) sind private Heap-Allokationen, die `esp_lcd_panel_t` als erstes Mitglied erweitern, sodass ein Cast über `__containerof` sicher ist. Alle Panel-Operationen werden über die Vtable von `esp_lcd_panel_t` dispatched und niemals direkt aufgerufen.

---

## Unterstützte Controller und Board-Zuordnung

| Controller | Typische Auflösung | Boards |
|---|---|---|
| **ILI9341** | 240 × 320 | `pibot_pendant_v1_0`, `esp32_2432s028r` |
| **ST7796S** | 320 × 480 | `esp32_3248s035c`, `esp32_3248s035r`, `esp32s3_bzm_tft35_gt911` |
| **JD9853** (a14) | 172 × 320 | [`ESP32_S3_TOUCH_LCD_1_47`](esp32_s3_touch_lcd_1_47.md) |
| **ST7789** (a14) | 172 × 320 | [`ESP32_S3_LCD_1_47B`](esp32_s3_lcd_1_47b.md) |

Wichtige Board-Hinweise:

- **`pibot_pendant_v1_0`** — Das primäre Ziel für das Handbediengerät. ILI9341 im Hochformat. Enthält zusätzlich einen eigenständigen ILI9341-Treiber in `boards/pibot_pendant_v1_0/Factory/main/ili9341.c` für die Factory-App (unabhängig von diesem Modul).
- **`esp32_2432s028r`** — Der ILI9341 teilt sich den SPI-Bus mit dem XPT2046 Touch-Controller (`spi_bus.is_master = false`).
- **`esp32_3248s035r` / `esp32_3248s035c`** — ST7796S mit einem MADCTL-Spezialfall (`0x88`), der die Ausrichtungs-Enum umgeht. Dokumentiert in [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md).
- **`esp32s3_bzm_tft35_gt911`** — ST7796S mit GT911 Touch (I²C); die Ausrichtung ist noch nicht hardware-seitig verifiziert.
- **`ESP32_S3_TOUCH_LCD_1_47` / `ESP32_S3_LCD_1_47B`** — 1.47"-IPS-Glas, 172 sichtbare Spalten, zentriert in dem 240-Spalten-Controller-RAM (`col_offset = 34`), Farbinversion EIN, nur Hochformat auf Hardware validiert. Kleine UI-Ebene (LVGL-Teilpuffer, RGB565 bytevertauscht im BSP-Flush-Callback).

---

## Initialisierungsablauf

### ILI9341 — Konfigurationsmuster mit einem einzigen Aufruf

`ili9341_spi_configure()` übernimmt den gesamten Lebenszyklus: SPI-Bus, Panel-IO, Panel-Erstellung, Reset, Init, Ausrichtung und Hintergrundbeleuchtung.

```mermaid
flowchart TD
    START["ili9341_spi_configure(&config)"]
    START --> BL_OFF["gpio_config() - backlight GPIO\ninitially OFF"]
    BL_OFF --> IS_MASTER{spi_bus.is_master?}
    IS_MASTER -- ja --> BUS["spi_bus_initialize()"]
    IS_MASTER -- nein --> IO
    BUS --> IO["esp_lcd_new_panel_io_spi() → io_handle"]
    IO --> CREATE["esp_lcd_new_panel_ili9341()\nalloc ili9341_panel_t\nwire vtable"]
    CREATE --> RESET["esp_lcd_panel_reset()\nHW GPIO pulse or SW SWRESET"]
    RESET --> INIT["esp_lcd_panel_init()\npower/timing/gamma table\nMADCTL → COLMOD → SLPOUT → 120 ms"]
    INIT --> ORIENT["esp_lcd_panel_swap_xy()\nesp_lcd_panel_mirror()\nper orientation enum"]
    ORIENT --> INV{invert_colors?}
    INV -- ja --> INVCMD["esp_lcd_panel_invert_color()"]
    INV -- nein --> DISPON
    INVCMD --> DISPON["esp_lcd_panel_disp_on_off(true)\nDISPON (0x29)"]
    DISPON --> BL_ON["gpio_set_level() - Hintergrundbeleuchtung EIN"]
    BL_ON --> DONE["return ESP_OK\npanel_handle in statischer Variable gespeichert"]
```

Nach diesem Aufruf holt das BSP den Panel-Handle mit `ili9341_spi_get_panel_handle()` und gibt ihn an `init_lvgl()` weiter.

### ST7796S — Vom Aufrufer verwalteter Bus + Factory-Create-Muster

Das BSP muss den SPI-Bus initialisieren und den Panel-IO-Handle erstellen, bevor `esp_lcd_new_panel_st7796()` aufgerufen wird, welches danach Reset, Init und Ausrichtung atomar ausführt.

```mermaid
flowchart TD
    BSP_WORK["BSP (board_init.c):\nspi_bus_initialize()\nesp_lcd_new_panel_io_spi()"]
    BSP_WORK --> NEW["esp_lcd_new_panel_st7796(io, &cfg, &panel)"]
    NEW --> ALLOC["calloc(lcd_panel_t)\nvtable verdrahten"]
    ALLOC --> RESET["esp_lcd_panel_reset()"]
    RESET --> INIT["esp_lcd_panel_init()\nSLPOUT → MADCTL → COLMOD\nGamma ext cmd2 → DISPON"]
    INIT --> SWAP{landscape oder\nlandscape_invert?}
    SWAP -- ja --> SXY["esp_lcd_panel_swap_xy(true)"]
    SWAP -- nein --> MIR
    SXY --> MIR{portrait_invert oder\nlandscape_invert?}
    MIR -- ja --> MIRXY["esp_lcd_panel_mirror(true, true)"]
    MIR -- nein --> RET
    MIRXY --> RET["return ESP_OK\nüber *disp_panel behandeln"]
```

### JD9853 und ST7789 — Wrapper mit einem einzigen Aufruf (a14)

Beide folgen dem ILI9341-Muster: Ein einzelner `*_spi_configure(&config)`-Aufruf übernimmt das Backlight-GPIO (zuerst aus), den SPI-Bus (`is_master`), das Panel-IO (SPI-Modus 0, Warteschlangentiefe 10), die Panel-Erstellung, die Ausrichtung, den Spaltenversatz, die Inversion und das Backlight an. Die Handles werden mit `jd9853_spi_get_panel_handle()` / `jd9853_spi_get_io_handle()` (bzw. `st7789_spi_*`) wieder ausgelesen; das BSP registriert seinen eigenen `on_color_trans_done`-Callback auf dem IO-Handle. Die Konfigurationsstrukturen sind bis auf das Präfix identisch; das zusätzliche Feld ist `display.col_offset` (Versatz des sichtbaren Bereichs entlang der kurzen Seite, 34 bei 172 × 320).

| | JD9853 (`disp_jd9853`) | ST7789 (`disp_st7789`) |
|---|---|---|
| Paneltreiber | eigenes `jd9853.c` (`esp_lcd_new_panel_jd9853()`), Espressif-Template modifiziert | ESP-IDF `esp_lcd_new_panel_st7789()`, die Komponente kapselt es nur ein |
| Reset / Init | in `esp_lcd_new_panel_jd9853()`: HW-Reset-Puls (oder SWRESET), SLPOUT, MADCTL, COLMOD, danach die Vendor-Sequenz von Waveshare (unverändert, endet mit DISPON) | der Wrapper ruft `esp_lcd_panel_reset()`, `esp_lcd_panel_init()` und am Ende `esp_lcd_panel_disp_on_off(true)` auf |
| Pixelformat | nur RGB565 (`bits_per_pixel` muss 16 sein: die Vendor-Sequenz erzwingt COLMOD `0x05`) | RGB565 (16 bpp) |
| Inversion | `esp_lcd_panel_invert_color()`, wenn `invert_colors` gesetzt ist (Fehler wird nur protokolliert) | wird immer mit dem konfigurierten Wert angewendet |

Ausrichtungstabelle (für beide gleich; aus der Waveshare-Referenz — nicht die Tabelle mit 4 Kombinationen des ST7796-Treibers). Der Spaltenversatz wechselt auf die andere Achse, wenn X/Y getauscht werden:

| Enum | swap_xy | mirror_x | mirror_y | Versatz (x, y) |
|---|---|---|---|---|
| `PORTRAIT` | ✗ | ✗ | ✗ | (`col_offset`, 0) |
| `LANDSCAPE` | ✓ | ✓ | ✗ | (0, `col_offset`) |
| `PORTRAIT_INVERTED` | ✗ | ✓ | ✓ | (`col_offset`, 0) |
| `LANDSCAPE_INVERTED` | ✓ | ✗ | ✓ | (0, `col_offset`) |

Nur `PORTRAIT` ist auf Hardware validiert (beide Boards). Das `draw_bitmap` des JD9853 fügt den Versatz zum Fenster hinzu und sendet CASET / RASET / RAMWR wie die anderen Treiber.

---

## MADCTL-Ausrichtungsreferenz

Beide Treiber verwenden das MADCTL-Register (0x36), um die Ausrichtung über drei Bits einzustellen:

| Bit | Maske | Bedeutung |
|---|---|---|
| MV | `LCD_CMD_MV_BIT` | Zeile/Spalte tauschen (Achsenvertauschung) |
| MX | `LCD_CMD_MX_BIT` | X spiegeln (Richtung der Spaltenadresse) |
| MY | `LCD_CMD_MY_BIT` | Y spiegeln (Richtung der Zeilenadresse) |

**Ausrichtungstabelle des ILI9341** (angewendet von `ili9341_spi_configure()`):

| Enum | swap_xy | mirror_x | mirror_y |
|---|---|---|---|
| `PORTRAIT` | ✗ | ✓ | ✗ |
| `LANDSCAPE` | ✓ | ✓ | ✓ |
| `PORTRAIT_INVERTED` | ✗ | ✗ | ✓ |
| `LANDSCAPE_INVERTED` | ✓ | ✗ | ✗ |

**Ausrichtungstabelle des ST7796** (angewendet in `esp_lcd_new_panel_st7796()`):

| Enum | swap_xy | Spiegelung (X, Y) |
|---|---|---|
| `portrait` | ✗ | (✗, ✗) |
| `landscape` | ✓ | (✗, ✗) |
| `portrait_invert` | ✗ | (✓, ✓) |
| `landscape_invert` | ✓ | (✓, ✓) |

> ⚠️ `swap_xy` ohne Spiegelung ist eine **Spiegelung**, keine Drehung — der `landscape`-Fall des ST7796 kann ein boardspezifisches MADCTL-Override erfordern. Siehe [`display_drivers.md § Orientation math`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#orientation-math-why-swap_xy-alone-is-a-reflection-not-a-rotation) für den Beweis und die Workaround-Werte pro Board.

---

## LVGL-Flush-Pipeline

SPI-Panel-Controller besitzen ihren eigenen GRAM, sodass die MCU nur geänderte Pixel-Rechtecke per DMA übermitteln muss. Das Panel liest seinen GRAM anschließend autonom zur Glasoberfläche aus, unabhängig von der SPI-Aktivität.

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
    DRV->>DMA: CASET (0x2A) + RASET (0x2B) + RAMWR (0x2C) + Pixeldaten
    Note over DMA: Asynchrone DMA-Übertragung läuft
    DMA->>ISR: Interrupt bei abgeschlossener Transaktion
    ISR->>NOTIFY: notify_lvgl_flush_ready()
    NOTIFY->>LVGL: lv_disp_flush_ready(drv)
    Note over LVGL: Render-Puffer freigegeben - nächster Frame kann starten
```

**Flush-Signalisierungsmodelle über die SPI-Boards:**

| Modell | Boards | Mechanismus |
|---|---|---|
| **Asynchron (bevorzugt)** | Alle SPI-Boards in diesem Repository | `on_color_trans_done`-Callback in der Panel-IO-Konfiguration → `notify_lvgl_flush_ready()` → `lv_disp_flush_ready()` |
| **Synchron** | Veraltete / einfache Boards | `lv_disp_flush_ready()` wird direkt am Ende von `lvgl_flush_cb()` aufgerufen und blockiert, bis die SPI-Übertragung abgeschlossen ist |

> Das asynchrone Modell erlaubt es LVGL, den nächsten Render-Puffer vorzubereiten, während die DMA den aktuellen leert — entscheidend, um bei begrenzter SPI-Taktung flüssige 30+ FPS zu erreichen.

**⚠️ Einschränkung des LVGL-Threads:** `lv_disp_flush_ready()` darf nur aus dem LVGL-Task (Core 1) oder über einen ISR-sicheren Wrapper aufgerufen werden. Es darf niemals direkt aus einer SPI-ISR ohne die Indirektion über `notify_lvgl_flush_ready()` aufgerufen werden.

---

## Konfiguration der Hintergrundbeleuchtung

`backlight_config_t` (aus `disp_backlight_config.h`) ist der gemeinsame Typ für die Hintergrundbeleuchtungssteuerung, der über alle SPI-Boards verwendet wird. Er unterstützt sowohl einfache GPIO- als auch PWM-Dimmung über LEDC.

| Feld | `pwm_control = false` | `pwm_control = true` |
|---|---|---|
| `gpio_num` | ✓ verwendet | ✓ verwendet |
| `output_invert` | ✓ verwendet | ✓ verwendet |
| `timer_idx`, `channel_idx` | ignoriert | ✓ verwendet |
| `duty`, `freq_hz`, `resolution_bits` | ignoriert | ✓ verwendet |

Der ILI9341-Treiber verwaltet seine Hintergrundbeleuchtung direkt (einfaches `gpio_set_level()`) über die `backlight`-Substruktur von `spi_ili9341_config_t`. `backlight_config_t` steht für BSPs zur Verfügung, die die Hintergrundbeleuchtung unabhängig vom Panel-Treiber verwalten.

---

## Übersicht der Panel-Operationen

Beide Treiber implementieren dieselbe `esp_lcd_panel_t`-Vtable:

| Operation | ILI9341-Funktion | ST7796-Funktion | SPI-Befehl(e) |
|---|---|---|---|
| Löschen | `panel_ili9341_del` | `lcd_panel_del` | — (nur free) |
| Reset | `panel_ili9341_reset` | `lcd_panel_reset` | `0x01` (SW) |
| Initialisierung | `panel_ili9341_init` | `lcd_panel_init` | `0x11`,`0x36`,`0x3A`,`0xE0`,`0xE1`,`0x29` |
| Bitmap zeichnen | `panel_ili9341_draw_bitmap` | `lcd_panel_draw_bitmap` | `0x2A`, `0x2B`, `0x2C` |
| Spiegeln | `panel_ili9341_mirror` | `lcd_panel_mirror` | `0x36` |
| XY tauschen | `panel_ili9341_swap_xy` | `lcd_panel_swap_xy` | `0x36` |
| Farben invertieren | `panel_ili9341_invert_color` | `lcd_panel_invert_color` | `0x20`/`0x21` |
| Gap setzen | `panel_ili9341_set_gap` | `lcd_panel_set_gap` | — (gespeichert, wird beim Zeichnen verwendet) |
| Anzeige ein/aus | `panel_ili9341_disp_on_off` | `lcd_panel_disp_on_off` | `0x28`/`0x29` |

---

## Detaillierte Komponentenreferenz

Für die Dokumentation pro Funktion, die Beschreibungen der Konfigurationsfelder, die Aufschlüsselung der Init-Befehlstabelle und die Signaturen der öffentlichen API siehe:

➡ **[`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md)** — vollständige Komponentenreferenz für alle drei Treiber in diesem Modul

---

## Verwandte Dokumentation

| Dokument | Inhalt |
|---|---|
| [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Vergleich der SPI- und RGB-Panel-Familien; Orientierungs-/Rotationsmathematik; PCLK-Kosten von `swap_xy`; Konvention für die Pixelanzahl in `gfx.c`; `ESP3D_DYNAMIC_ROTATION_FEATURE`; vollständige Board-Referenztabelle |
| [`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md) | Komponentenreferenz pro Treiber: Konfigurationsstrukturen, Panel-Strukturen, Operationstabellen, Init-Flussdiagramme, öffentliche API |
| [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) | I80-Parallelbus-Treiber (RM68120, ST7796 i80) |
| [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) | RGB-Parallel-Treiber (EK9716, ILI9485, ST7262) |
| [`bsp_board_initialization.md`](bsp_board_initialization.md) | `board_init.c` pro Board — ruft diese Treiber auf und verdrahtet `lvgl_flush_cb` |
| [`bsp_board_initialization_display.md`](bsp_board_initialization_display.md) | Displayspezifische BSP-Initialisierung: Flush-Callbacks, Vsync-Events, Flush-Ready-Signalisierung |
| [`bsp_touch_controllers.md`](bsp_touch_controllers.md) | Touch-Controller — die Orientierung muss unabhängig vom Display kalibriert werden |
| [`guides/board_build_guidelines.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Portschritte für neue SPI-Boards |
