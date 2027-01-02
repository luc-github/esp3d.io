---
title: "Display-Treiber — SPI (`display_drivers_spi`)"
---

# Display-Treiber — SPI (`display_drivers_spi`)

## Einführung

Das Modul `display_drivers_spi` ist die Treiberschicht für SPI-Panel-Controller der Hardware Abstraction Layer (HAL). Es stellt zwei an ESP-IDF kompatible LCD-Panel-Treiber bereit — einen für den **ILI9341** und einen für den **ST7796S**-Controller — zusammen mit einem gemeinsam genutzten Typ für die Hintergrundbeleuchtungskonfiguration. Beide Treiber implementieren die Standard-Schnittstelle für virtuelle Funktionen von `esp_lcd_panel_t`, sodass der gesamte höherliegende Code (BSP, LVGL) jeden der beiden Display-Controller über dieselbe einheitliche API ansteuern kann.

**Wofür dieses Modul verantwortlich ist:**

- Zuweisen, Initialisieren und Besitzen des `esp_lcd_panel_t`-Handles für jeden unterstützten SPI-Controller
- Verwalten des SPI-Busses und der DMA-Pipeline für die Pixeldatenübertragung
- Implementieren der MADCTL-basierten Ausrichtung (0°/90°/180°/270°) ohne CPU-Kosten pro Frame
- Bereitstellen des ISR-Callback-Hooks `on_color_trans_done`, der den Render-Puffer von LVGL freigibt, nachdem eine DMA-Übertragung abgeschlossen ist
- Bereitstellen eines Typs `backlight_config_t` für die Hintergrundbeleuchtungssteuerung über GPIO oder PWM

**Wofür dieses Modul nicht verantwortlich ist:**

- RGB-Parallel-Panel-Treiber → siehe [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md)
- Intel-8080-(i80)-Parallel-Panel-Treiber → siehe [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md)
- Konfiguration der Touch-Controller → siehe [`bsp_touch_controllers.md`](bsp_touch_controllers.md)
- Pin-Zuweisungen pro Board und die Anbindung des LVGL-Flush-Callbacks → siehe [`bsp_board_initialization.md`](bsp_board_initialization.md)
- Ausrichtungsmathematik, Vergleich der SPI- und RGB-Panel-Familien, Konvention für die Anzahl der Pixel in `gfx.c` → siehe [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)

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

    BOARD_INIT -->|"ruft configure / get_panel_handle auf\nverdrahtet lvgl_flush_cb"| CURRENT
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
            ILI_CMD["ili9341_init_cmd_t\n(Tabelle der Init-Befehle)"]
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

Sowohl `ili9341_panel_t` als auch `lcd_panel_t` (die interne Struktur von ST7796) sind private Heap-Zuweisungen, die `esp_lcd_panel_t` als erstes Mitglied erweitern, sodass ein Cast über `__containerof` sicher ist. Alle Panel-Operationen werden über die Vtable von `esp_lcd_panel_t` weitergeleitet und niemals direkt aufgerufen.

---

## Unterstützte Controller und Board-Zuordnung

| Controller | Typische Auflösung | Boards |
|---|---|---|
| **ILI9341** | 240 × 320 | `pibot_pendant_v1_0`, `esp32_2432s028r` |
| **ST7796S** | 320 × 480 | `esp32_3248s035c`, `esp32_3248s035r`, `esp32s3_bzm_tft35_gt911` |

Wichtige Hinweise zu den Boards:

- **`pibot_pendant_v1_0`** — Das primäre Ziel für ein CNC-Handbediengerät. ILI9341 im Hochformat. Enthält zusätzlich einen eigenständigen ILI9341-Treiber in `boards/pibot_pendant_v1_0/Factory/main/ili9341.c` für die Factory-App (unabhängig von diesem Modul).
- **`esp32_2432s028r`** — Der ILI9341 teilt sich den SPI-Bus mit dem Touch-Controller XPT2046 (`spi_bus.is_master = false`).
- **`esp32_3248s035r` / `esp32_3248s035c`** — ST7796S mit einem MADCTL-Sonderfall (`0x88`), der die Ausrichtungs-Enum umgeht. Dokumentiert in [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md).
- **`esp32s3_bzm_tft35_gt911`** — ST7796S mit GT911-Touch (I²C); die Ausrichtung ist noch nicht hardware-seitig verifiziert.

---

## Initialisierungsablauf

### ILI9341 — Konfigurationsmuster mit einem einzigen Aufruf

`ili9341_spi_configure()` übernimmt den gesamten Lebenszyklus: SPI-Bus, Panel-IO, Panel-Erzeugung, Reset, Init, Ausrichtung und Hintergrundbeleuchtung.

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
    ORIENT --> INV{Farben invertieren?}
    INV -- ja --> INVCMD["esp_lcd_panel_invert_color()"]
    INV -- nein --> DISPON
    INVCMD --> DISPON["esp_lcd_panel_disp_on_off(true)\nDISPON (0x29)"]
    DISPON --> BL_ON["gpio_set_level() - Hintergrundbeleuchtung EIN"]
    BL_ON --> DONE["return ESP_OK\npanel_handle in statischer Variable gespeichert"]
```

Nach diesem Aufruf holt das BSP den Panel-Handle mit `ili9341_spi_get_panel_handle()` und gibt ihn an `init_lvgl()` weiter.

### ST7796S — Vom Aufrufer verwalteter Bus + Factory-Create-Muster

Das BSP muss den SPI-Bus initialisieren und den Panel-IO-Handle erstellen, bevor `esp_lcd_new_panel_st7796()` aufgerufen wird, welches anschließend Reset, Init und Ausrichtung atomar durchführt.

```mermaid
flowchart TD
    BSP_WORK["BSP (board_init.c):\nspi_bus_initialize()\nesp_lcd_new_panel_io_spi()"]
    BSP_WORK --> NEW["esp_lcd_new_panel_st7796(io, &cfg, &panel)"]
    NEW --> ALLOC["calloc(lcd_panel_t)\nvtable zuweisen"]
    ALLOC --> RESET["esp_lcd_panel_reset()"]
    RESET --> INIT["esp_lcd_panel_init()\nSLPOUT → MADCTL → COLMOD\nGamma ext cmd2 → DISPON"]
    INIT --> SWAP{landscape oder\nlandscape_invert?}
    SWAP -- ja --> SXY["esp_lcd_panel_swap_xy(true)"]
    SWAP -- nein --> MIR
    SXY --> MIR{portrait_invert oder\nlandscape_invert?}
    MIR -- ja --> MIRXY["esp_lcd_panel_mirror(true, true)"]
    MIR -- nein --> RET
    MIRXY --> RET["return ESP_OK\nÜber *disp_panel behandeln"]
```

---

## MADCTL-Ausrichtungsreferenz

Beide Treiber verwenden das MADCTL-Register (0x36), um die Ausrichtung über drei Bits einzustellen:

| Bit | Maske | Bedeutung |
|---|---|---|
| MV | `LCD_CMD_MV_BIT` | Zeile/Spalte vertauschen (Achsentransposition) |
| MX | `LCD_CMD_MX_BIT` | X spiegeln (Spaltenadressrichtung) |
| MY | `LCD_CMD_MY_BIT` | Y spiegeln (Zeilenadressrichtung) |

**ILI9341-Ausrichtungstabelle** (angewendet von `ili9341_spi_configure()`):

| Enum | swap_xy | mirror_x | mirror_y |
|---|---|---|---|
| `PORTRAIT` | ✗ | ✓ | ✗ |
| `LANDSCAPE` | ✓ | ✓ | ✓ |
| `PORTRAIT_INVERTED` | ✗ | ✗ | ✓ |
| `LANDSCAPE_INVERTED` | ✓ | ✗ | ✗ |

**ST7796-Ausrichtungstabelle** (angewendet innerhalb von `esp_lcd_new_panel_st7796()`):

| Enum | swap_xy | mirror (X, Y) |
|---|---|---|
| `portrait` | ✗ | (✗, ✗) |
| `landscape` | ✓ | (✗, ✗) |
| `portrait_invert` | ✗ | (✓, ✓) |
| `landscape_invert` | ✓ | (✓, ✓) |

> ⚠️ `swap_xy` ohne Spiegelung ist eine **Spiegelung** und keine Rotation — der `landscape`-Fall beim ST7796 kann eine board-spezifische MADCTL-Überschreibung erfordern. Siehe [`display_drivers.md § Orientation math`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#orientation-math-why-swap_xy-alone-is-a-reflection-not-a-rotation) für den Beweis und die board-spezifischen Workaround-Werte.

---

## LVGL-Flush-Pipeline

SPI-Panel-Controller besitzen ihren eigenen GRAM, sodass die MCU nur geänderte Pixelrechtecke per DMA übergeben muss. Das Panel gibt seinen GRAM anschließend selbstständig per Scan-Out auf das Glas aus, unabhängig von der SPI-Aktivität.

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
    DMA->>ISR: Interrupt für abgeschlossene Transaktion
    ISR->>NOTIFY: notify_lvgl_flush_ready()
    NOTIFY->>LVGL: lv_disp_flush_ready(drv)
    Note over LVGL: Renderpuffer freigegeben - nächster Frame kann starten
```

**Modelle der Flush-Signalisierung über die SPI-Boards hinweg:**

| Modell | Boards | Mechanismus |
|---|---|---|
| **Asynchron (bevorzugt)** | Alle SPI-Boards in diesem Repository | Callback `on_color_trans_done` in der Panel-IO-Konfiguration → `notify_lvgl_flush_ready()` → `lv_disp_flush_ready()` |
| **Synchron** | Veraltete / einfache Boards | `lv_disp_flush_ready()` wird direkt am Ende von `lvgl_flush_cb()` aufgerufen und blockiert, bis die SPI-Übertragung abgeschlossen ist |

> Das asynchrone Modell erlaubt es LVGL, den nächsten Render-Puffer vorzubereiten, während das DMA den aktuellen abarbeitet – entscheidend, um bei einem begrenzten SPI-Takt flüssige 30+ FPS zu erreichen.

**⚠️ Einschränkung des LVGL-Threads:** `lv_disp_flush_ready()` darf nur aus der LVGL-Aufgabe (Core 1) oder über einen ISR-sicheren Wrapper aufgerufen werden. Rufen Sie es niemals direkt aus einer SPI-ISR auf, ohne die Indirektion über `notify_lvgl_flush_ready()` zu verwenden.

---

## Konfiguration der Hintergrundbeleuchtung

`backlight_config_t` (aus `disp_backlight_config.h`) ist der gemeinsame Typ für die Hintergrundbeleuchtungssteuerung, der auf allen SPI-Boards verwendet wird. Er unterstützt sowohl einfache GPIO- als auch PWM-Dimmung über LEDC.

| Feld | `pwm_control = false` | `pwm_control = true` |
|---|---|---|
| `gpio_num` | ✓ verwendet | ✓ verwendet |
| `output_invert` | ✓ verwendet | ✓ verwendet |
| `timer_idx`, `channel_idx` | ignoriert | ✓ verwendet |
| `duty`, `freq_hz`, `resolution_bits` | ignoriert | ✓ verwendet |

Der ILI9341-Treiber verwaltet seine eigene Hintergrundbeleuchtung direkt (einfaches `gpio_set_level()`) über die `backlight`-Unterstruktur von `spi_ili9341_config_t`. `backlight_config_t` steht für BSPs zur Verfügung, die die Hintergrundbeleuchtung unabhängig vom Panel-Treiber verwalten.

---

## Zusammenfassung der Panel-Operationen

Beide Treiber implementieren dieselbe `esp_lcd_panel_t`-Vtable:

| Operation | ILI9341-Funktion | ST7796-Funktion | SPI-Befehl(e) |
|---|---|---|---|
| Löschen | `panel_ili9341_del` | `lcd_panel_del` | — (nur freigeben) |
| Reset | `panel_ili9341_reset` | `lcd_panel_reset` | `0x01` (SW) |
| Init | `panel_ili9341_init` | `lcd_panel_init` | `0x11`,`0x36`,`0x3A`,`0xE0`,`0xE1`,`0x29` |
| Bitmap zeichnen | `panel_ili9341_draw_bitmap` | `lcd_panel_draw_bitmap` | `0x2A`, `0x2B`, `0x2C` |
| Spiegeln | `panel_ili9341_mirror` | `lcd_panel_mirror` | `0x36` |
| XY vertauschen | `panel_ili9341_swap_xy` | `lcd_panel_swap_xy` | `0x36` |
| Farben invertieren | `panel_ili9341_invert_color` | `lcd_panel_invert_color` | `0x20`/`0x21` |
| Abstand setzen | `panel_ili9341_set_gap` | `lcd_panel_set_gap` | — (gespeichert, wird beim Zeichnen verwendet) |
| Anzeige ein/aus | `panel_ili9341_disp_on_off` | `lcd_panel_disp_on_off` | `0x28`/`0x29` |

## Detaillierte Komponentenreferenz

Für die Dokumentation pro Funktion, die Beschreibungen der Konfigurationsfelder, die Aufschlüsselung der Init-Befehlstabelle und die Signaturen der öffentlichen API siehe:

➡ **[`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md)** — vollständige Komponentenreferenz für alle drei Treiber in diesem Modul

---

## Verwandte Dokumentation

| Dokument | Inhalt |
|---|---|
| [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Vergleich der Panel-Familien SPI und RGB; Mathematik für Ausrichtung/Rotation; PCLK-Kosten von `swap_xy`; Pixelzähl-Konvention in `gfx.c`; `ESP3D_DYNAMIC_ROTATION_FEATURE`; vollständige Board-Referenztabelle |
| [`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md) | Komponentenreferenz pro Treiber: Konfigurations-Structs, Panel-Structs, Operationstabellen, Init-Flussdiagramme, öffentliche API |
| [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) | I80-Treiber für parallelen Bus (RM68120, ST7796 i80) |
| [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) | RGB-Parallel-Treiber (EK9716, ILI9485, ST7262) |
| [`bsp_board_initialization.md`](bsp_board_initialization.md) | Pro Board `board_init.c` — ruft diese Treiber auf und verbindet `lvgl_flush_cb` |
| [`bsp_board_initialization_display.md`](bsp_board_initialization_display.md) | Displayspezifische BSP-Initialisierung: Flush-Callbacks, Vsync-Events, Signalisierung der Flush-Bereitschaft |
| [`bsp_touch_controllers.md`](bsp_touch_controllers.md) | Touch-Controller — die Ausrichtung muss unabhängig vom Display kalibriert werden |
| [`guides/board_build_guidelines.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Portschritte für neue SPI-Boards |
