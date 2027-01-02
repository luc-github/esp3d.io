---
title: "Factory-LCD-Treiber"
---

# Factory-LCD-Treiber

## Übersicht

Das Modul `factory_lcd_drivers` stellt boardspezifische Display-Treiber bereit, die ausschließlich von der **Factory Application** verwendet werden — der minimalen ESP-IDF-Anwendung, die bei der Herstellung geflasht wird. Jeder Treiber ist eine schlanke, eigenständige C-Datei, die einen Panel-Controller initialisiert, die Hintergrundbeleuchtung ansteuert und rechteckige Pixelbereiche aus dem Rasterizer [`factory_graphics`](factory_graphics.md) der Factory App (`gfx.c`) überträgt.

Diese Treiber sind **absichtlich vom Haupt-Firmware-Stack isoliert**: Sie haben keine LVGL-Abhängigkeit, keine `esp3d_log`-Aufrufe und keine Vendor-Treiberschicht von `esp_lcd`, wenn ein einfacher SPI-Master ausreicht. Dadurch bleibt das Factory-Binary klein und vollständig von einem frischen, uninitialisierten Flash-Speicher aus bootbar.

Über alle unterstützten Boards werden drei unterschiedliche Hardware-Schnittstellenfamilien abgedeckt:

| Schnittstelle | Controller | Boards |
|---|---|---|
| SPI | ILI9341 | `pibot_pendant_v1_0` |
| SPI | ST7796 | `esp32_3248s035c` · `esp32_3248s035r` · `esp32s3_bzm_tft35_gt911` |
| Intel 8080 (I80) | RM68120 | `esp32s3_hmi43v3` |
| Intel 8080 (I80) | ST7796 I80 | `esp32s3_zx3d50ce02s_usrc_4832` |
| RGB-Parallel | ST7262 | `esp32s3_8048s043c` · `esp32s3_8048s050c` |

> **Hinweis zum Umfang:** Der Knoten `factory_lcd_drivers` im Modulbaum listet ausdrücklich die ST7796-SPI- und ST7262-Dateien auf. Die Treiber RM68120, ST7796-I80 und ILI9341 sind Geschwisterknoten innerhalb von [`factory_hardware_drivers`](factory_app.md), erfüllen aber dieselbe architektonische Rolle und werden hier gemeinsam dokumentiert, um ein vollständiges Bild zu erhalten.

---

## Architektur

```mermaid
graph TD
    subgraph Factory_App["Factory-Anwendung"]
        GFX["gfx.c\n(Pixel-Rasterizer)"]
        MAIN["main.c\n(app_main)"]
    end

    subgraph LCD_Drivers["Factory-LCD-Treiber"]
        ILI["ili9341.c\nSPI · pibot_pendant_v1_0"]
        ST7796_SPI["st7796.c\nSPI · 3248s035c/r · bzm_tft35"]
        RM["rm68120.c\nI80 · hmi43v3"]
        ST7796_I80["st7796_i80.c\nI80 · zx3d50ce02s"]
        ST7262["st7262.c\nRGB · 8048s043c/050c"]
    end

    subgraph HW_Components["Gemeinsame Hardware-Komponenten"]
        DISP_ST7262["disp_st7262\nhardware/drivers_video_rgb"]
        BSP_RM68120["disp_rm68120\nhardware/drivers_video_i80"]
        BSP_ST7796_I80["disp_st7796_i80\nhardware/drivers_video_i80"]
    end

    subgraph ESP_IDF["ESP-IDF"]
        SPI_MASTER["spi_master-Treiber"]
        ESP_LCD["esp_lcd_rgb_panel"]
        GPIO["gpio-Treiber"]
    end

    GFX -->|"flush(x0,y0,x1,y1,data,len)"| ILI
    GFX -->|"flush(...)"| ST7796_SPI
    GFX -->|"flush(...)"| RM
    GFX -->|"flush(...)"| ST7796_I80
    GFX -->|"flush(...)"| ST7262

    MAIN -->|"*_init() / *_backlight()"| ILI
    MAIN -->|"*_init() / *_backlight()"| ST7796_SPI
    MAIN -->|"*_init() / *_backlight()"| RM
    MAIN -->|"*_init() / *_backlight()"| ST7796_I80
    MAIN -->|"*_init() / *_backlight()"| ST7262

    ILI --> SPI_MASTER
    ST7796_SPI --> SPI_MASTER
    SPI_MASTER --> GPIO

    ST7262 --> DISP_ST7262
    DISP_ST7262 --> ESP_LCD
    ESP_LCD --> GPIO

    RM --> BSP_RM68120
    ST7796_I80 --> BSP_ST7796_I80
```

---

## Treiberfamilien

### 1 · SPI-Familie (ILI9341 / ST7796)

Alle über SPI angeschlossenen Panels folgen demselben Muster auf niedriger Ebene: ein statisches `spi_device_handle_t`, ein DC-GPIO (Daten/Kommando) und drei Primitive, die auf `spi_device_polling_transmit` aufbauen.

```mermaid
classDiagram
    class SPIDriver {
        <<SPI-Panel-Familie>>
        -spi_device_handle_t spi_dev
        -lcd_cmd(uint8_t cmd)
        -lcd_data(const uint8_t* data, int len)
        -lcd_data_byte(uint8_t val)
        +init() esp_err_t
        +backlight(bool on)
        +flush(x0,y0,x1,y1,data*,len)
    }

    class ILI9341Driver {
        board: pibot_pendant_v1_0
        reset: Software (Befehl 0x01)
        inversion: EIN (Befehl 0x21)
        gamma: minimal (keine)
    }

    class ST7796Driver_3248s035c {
        board: esp32_3248s035c
        reset: HW oder SW (RST darf NC sein)
        pin_bit() Schutz für NC-Pin
        gamma: erweiterter Befehlssatz
    }

    class ST7796Driver_3248s035r {
        board: esp32_3248s035r
        reset: nur Hardware (RST verdrahtet)
        gamma: erweiterter Befehlssatz
    }

    class ST7796Driver_bzm {
        board: esp32s3_bzm_tft35_gt911
        reset: nur Hardware (RST verdrahtet)
        gamma: erweiterter Befehlssatz
    }

    SPIDriver <|-- ILI9341Driver
    SPIDriver <|-- ST7796Driver_3248s035c
    SPIDriver <|-- ST7796Driver_3248s035r
    SPIDriver <|-- ST7796Driver_bzm
```

#### Interne Primitive

| Funktion | Zustand des DC-Pins | Zweck |
|---|---|---|
| `lcd_cmd(cmd)` | LOW (0) | Sendet eine Kommandoregisteradresse mit einem Byte |
| `lcd_data(data, len)` | HIGH (1) | Sendet eine Datenlast mit mehreren Bytes |
| `lcd_data_byte(val)` | HIGH (1) | Komfort-Wrapper — ruft `lcd_data(&val, 1)` auf |

Diese drei Hilfsfunktionen sind in jeder Treiberdatei `static` und werden nirgends außerhalb dieser Datei bereitgestellt.

#### `pin_bit()`-Absicherung — nur esp32_3248s035c

Die Panel-Variante `esp32_3248s035c` hat keine RST-Leitung (`TFT_RST = GPIO_NUM_NC`). Wenn eine Compile-Time-Konstante `GPIO_NUM_NC` (die `-1` ist) direkt in einem Shift-Ausdruck `1ULL << PIN` verwendet wird, löst dies selbst innerhalb einer Laufzeit-Prüfung `GPIO_IS_VALID_GPIO()` die Warnung `-Wshift-count-negative` aus. Die Hilfsfunktion `pin_bit()` löst dies:

```c
static uint64_t pin_bit(gpio_num_t pin) {
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

Wenn RST auf `GPIO_NUM_NC` gesetzt ist, weicht der Treiber auf einen Software-Reset-Befehl (`0x01`) mit anschließender Verzögerung von 150 ms aus, anstatt den Pin umzuschalten. Die Varianten `esp32_3248s035r` und `esp32s3_bzm_tft35_gt911` haben RST verdrahtet und benötigen diese Absicherung nicht.

#### Unterschiede der Initialisierung: ILI9341 vs ST7796

| Schritt | ILI9341 | ST7796 |
|---|---|---|
| Reset | SW-Reset (0x01) + 150 ms | HW-RST-Pin (10 ms niedrig / 120 ms hoch) |
| Anzeigenumkehrung | EIN (cmd 0x21) | Nicht erforderlich |
| Gammasteuerung | Keine | Erweiterte cmd 0xF0 + Tabellen 0xE0 / 0xE1 |
| Pixelformat | RGB565 (0x55) | RGB565 (0x55) |
| MADCTL-Rotation | Nachschlagetabelle mit 4 Einträgen | Gleiche Nachschlagetabelle mit 4 Einträgen |

---

### 2 · Familie Intel 8080 (I80) (RM68120 / ST7796-I80)

Die Boards `esp32s3_hmi43v3` und `esp32s3_zx3d50ce02s_usrc_4832` verwenden I80-Parallelbus-Controller. Der Factory-Treiber für diese Boards implementiert das Panel-Protokoll **nicht** neu; er delegiert stattdessen an die gemeinsamen BSP-Komponenten aus `hardware/drivers_video_i80` (siehe [`bsp_display_drivers_i80`](bsp_display_drivers_i80.md)) und stellt nur eine Datei bereit: einen ISR-sicheren Callback für den Abschluss des Flush-Vorgangs.

```mermaid
sequenceDiagram
    participant GFX as gfx.c
    participant Driver as Fabrik-Treiber I80
    participant BSP as disp_rm68120 / disp_st7796_i80
    participant ISR as IRAM_ATTR-Callback

    GFX->>Driver: flush(x0, y0, x1, y1, data, len)
    Driver->>BSP: esp_lcd_panel_draw_bitmap()
    Note over BSP: I80-DMA-Übertragung startet
    BSP-->>ISR: Interrupt zum Abschluss der Übertragung wird ausgelöst
    ISR->>Driver: xSemaphoreGiveFromISR()
    Driver-->>GFX: Semaphore abgerufen, flush gibt zurück
```

Beide I80-Callbacks folgen einem identischen ISR-sicheren Muster:

```c
static void IRAM_ATTR rm68120_flush_ready_cb(void) {
    BaseType_t xHigherPriorityTaskWoken = pdFALSE;
    xSemaphoreGiveFromISR(s_flush_done_sem, &xHigherPriorityTaskWoken);
    portYIELD_FROM_ISR(xHigherPriorityTaskWoken);
}
```

> **`IRAM_ATTR` ist verpflichtend** — diese Callbacks werden in einem Interrupt-Kontext ausgeführt. Würde man sie im Flash (Standard) ablegen, würde dies einen Instruktions-Cache-Fehler verursachen, wenn während des ISR ein Cache-Miss auftritt.

---

### 3 · RGB-Parallel-Familie (ST7262)

Die Boards `esp32s3_8048s043c` und `esp32s3_8048s050c` verwenden eine 16-Bit-RGB-Parallelschnittstelle, die von `esp_lcd_rgb_panel` angesteuert wird. Der Factory-Treiber ist ein **dünner Wrapper** um die gemeinsame Komponente `disp_st7262` aus `hardware/drivers_video_rgb` (siehe [`bsp_display_drivers_rgb`](bsp_display_drivers_rgb.md)) — dieselbe Komponente, die in der Haupt-Firmware für diese Boards verwendet wird.

Wesentliche Unterschiede zur SPI-Familie:

| Eigenschaft | SPI / I80 | RGB-Parallel |
|---|---|---|
| Framebuffer | Keiner (Pixeldaten werden pro Befehl gestreamt) | Dauerhaft im PSRAM |
| Übertragungsmechanismus | Befehls- und Datenfolge pro Bereich | `esp_lcd_panel_draw_bitmap()` kopiert in den PSRAM |
| DC-Pin | Erforderlich | Nicht zutreffend |
| Vom Panel erwartete Byte-Reihenfolge | Big-Endian (SPI-Konvention) | Nativer Little-Endian |
| Panel-Abhängigkeit | Eigenständig (keine gemeinsame Komponente) | Verwendet die Komponente `disp_st7262` erneut |

#### Byte-Swap-Anforderung

`gfx.c` erzeugt immer Big-Endian-RGB565-Pixel — die Konvention, die von allen SPI-Panels geteilt wird. Die ST7262-RGB-Verdrahtung erwartet die native Little-Endian-Reihenfolge. Der Treiber korrigiert dies in `st7262_flush()` mithilfe eines **statischen Scratch-Puffers**:

```c
/* Swap into scratch — NOT in place.
 * gfx_hline()/gfx_fill_rect() fill their line buffer once and call
 * flush() once per row with the SAME buffer pointer. Swapping in place
 * would flip the bytes back and forth on every call, producing
 * alternating wrong-colour rows. */
static uint16_t scratch[SCREEN_WIDTH];
for (size_t i = 0; i < count; i++) {
    uint16_t v = data[i];
    scratch[i] = (uint16_t)((v >> 8) | (v << 8));
}
esp_lcd_panel_draw_bitmap(s_panel, x0, y0, x1 + 1, y1 + 1, scratch);
```

> `len`, das an `flush()` übergeben wird, ist eine **Pixelanzahl** und keine Byteanzahl. Das gilt für die `gfx.c`-Implementierung jedes Boards einheitlich.

#### Ausrichtung

Sowohl `esp32s3_8048s043c` als auch `esp32s3_8048s050c` sind in nativer Querformat-Ausrichtung verbaut. `DISP_ST7262_ORIENTATION_LANDSCAPE` ist eine reine Weiterleitung — es wird keine `swap_xy`- oder `mirror`-Transformation angewendet, und die physikalische sowie die logische Auflösung sind identisch. Dies steht im Gegensatz zu `esp32s3_4827s043c` (dokumentiert im BSP der Haupt-Firmware), das um 90° gedreht ist und unterschiedliche physikalische/logische Abmessungen hat. Siehe [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) für die vollständige Ausrichtungs- und Rotationsmathematik.

---

## Zuordnung von Board zu Treiber

```mermaid
graph LR
    subgraph SPI_Boards["SPI-Schnittstelle"]
        B1["pibot_pendant_v1_0\n320x240 ILI9341"]
        B2["esp32_3248s035c\n480x320 ST7796\nRST = NC"]
        B3["esp32_3248s035r\n480x320 ST7796\nRST angeschlossen"]
        B4["esp32s3_bzm_tft35_gt911\n480x320 ST7796\nRST angeschlossen"]
    end

    subgraph I80_Boards["Intel-8080-Schnittstelle"]
        B5["esp32s3_hmi43v3\n800x480 RM68120"]
        B6["esp32s3_zx3d50ce02s_usrc_4832\n480x320 ST7796-I80"]
    end

    subgraph RGB_Boards["RGB-Parallel"]
        B7["esp32s3_8048s043c\n800x480 ST7262"]
        B8["esp32s3_8048s050c\n800x480 ST7262"]
    end

    B1 --> DRV_ILI["ili9341.c"]
    B2 --> DRV_ST7796["st7796.c"]
    B3 --> DRV_ST7796
    B4 --> DRV_ST7796
    B5 --> DRV_RM["rm68120.c"]
    B6 --> DRV_ST7796_I80["st7796_i80.c"]
    B7 --> DRV_ST7262["st7262.c"]
    B8 --> DRV_ST7262
```

---

## Initialisierungsablauf

Alle SPI- und RGB-Treiber folgen demselben Lebenszyklus, gesteuert durch `app_main`:

```mermaid
flowchart TD
    START([app_main]) --> INIT["driver_init()"]
    INIT --> GPIO_CFG["GPIO konfigurieren\nDC · LED · RST"]
    GPIO_CFG --> BL_OFF["Hintergrundbeleuchtung AUS\ngpio_set_level(TFT_LED, 0)"]
    BL_OFF --> BUS_FREE["spi_bus_free()\nlöscht veralteten SPI-Zustand aus\nvorheriger Firmware SW_RESET"]
    BUS_FREE --> BUS_INIT["spi_bus_initialize()"]
    BUS_INIT --> DEV_ADD["spi_bus_add_device()"]
    DEV_ADD --> RESET{"Ist RST angeschlossen?"}
    RESET -->|Ja| HW_RST["HW-Reset\nRST 10ms LOW, dann 120ms HIGH"]
    RESET -->|Nein| SW_RST["SW-Reset\nlcd_cmd(0x01) + 150ms"]
    HW_RST --> SLEEP_OUT["lcd_cmd(0x11) Sleep Out\n+ 120ms Verzögerung"]
    SW_RST --> SLEEP_OUT
    SLEEP_OUT --> MADCTL["MADCTL (0x36)\nRotation aus hw_config.h"]
    MADCTL --> COLMOD["COLMOD (0x3A) = 0x55\n16-bit RGB565"]
    COLMOD --> GAMMA["Gamma-Tabellen\nNur ST7796: 0xF0 / 0xE0 / 0xE1"]
    GAMMA --> DISP_ON["lcd_cmd(0x29) Anzeige EIN\n+ 50ms"]
    DISP_ON --> RETURN["esp_err_t an app_main zurückgeben"]
    RETURN --> BL_ON["driver_backlight(true)\ngfx_init() wird fortgesetzt"]

    style BUS_FREE fill:#fff3cd,stroke:#856404
    style RESET fill:#cfe2ff,stroke:#084298
```

> **SPI-Bus vorab freigeben:** Nach einem Software-Reset des ESP-IDF kann die SPI2-Peripherie ihre vorherige Konfiguration beibehalten. `spi_bus_free()` vor `spi_bus_initialize()` aufzurufen ist ein defensiver No-op, wenn der Bus in diesem Boot-Vorgang nie initialisiert wurde, und eine notwendige Bereinigung, wenn er es wurde.

---

## Flush-Flow (Pixelübertragung)

### SPI-Flush (ILI9341 / ST7796)

```mermaid
flowchart TD
    GFX["gfx.c ruft flush(x0, y0, x1, y1, data, len) auf"]
    GFX --> COL_CMD["lcd_cmd(0x2A)\nColumn Address Set"]
    COL_CMD --> COL_DATA["lcd_data(col_bytes, 4)"]
    COL_DATA --> ROW_CMD["lcd_cmd(0x2B)\nRow Address Set"]
    ROW_CMD --> ROW_DATA["lcd_data(row_bytes, 4)"]
    ROW_DATA --> MEM_CMD["lcd_cmd(0x2C)\nMemory Write"]
    MEM_CMD --> DC_HIGH["gpio_set_level(DC, 1)"]
    DC_HIGH --> LOOP{"verbleibende Bytes > 0?"}
    LOOP -->|Ja| CHUNK["spi_device_polling_transmit\nChunk bis zu 4096 Bytes"]
    CHUNK --> LOOP
    LOOP -->|Nein| DONE([Rückgabe])
```

Die Chunk-Grenze von 4096 Byte wird durch die Größenbeschränkungen des ESP-IDF SPI-DMA auferlegt. Ein vollständiges 480×320 RGB565-Bild hat 307 200 Byte, sodass mindestens 75 Chunks benötigt werden.

### RGB-Parallel-Flush (ST7262)

```mermaid
flowchart TD
    GFX["gfx.c ruft flush(x0, y0, x1, y1, data, len) auf"]
    GFX --> GUARD{"s_panel != NULL?"}
    GUARD -->|Nein| BAIL([Vorzeitig zurückkehren - Panel nicht bereit])
    GUARD -->|Ja| SWAP["Pixel per Byte-Swap nach scratch[SCREEN_WIDTH]\nvon Big-Endian zu nativem Little-Endian"]
    SWAP --> DRAW["esp_lcd_panel_draw_bitmap\n(panel, x0, y0, x1+1, y1+1, scratch)"]
    DRAW --> PSRAM["RGB-Panel-DMA kopiert scratch\nin den PSRAM-Framebuffer"]
    PSRAM --> DONE([Zurückkehren])
```

---

## Rotationsunterstützung

Alle SPI- und I80-Controller unterstützen vier Ausrichtungen über das MADCTL-Register (`0x36`). Die Factory-Treiber verwenden dieselben MADCTL-Bitwerte wie die Hauptfirmware:

| `SCREEN_ROTATION` | MADCTL-Wert | Beschreibung |
|---|---|---|
| `0` | `0x28` | Querformat (Standard) |
| `1` | `0x48` | Hochformat |
| `2` | `0xE8` | Querformat invertiert |
| `3` | `0x88` | Hochformat invertiert |

`SCREEN_ROTATION` ist pro Board in `hw_config.h` definiert. Die beim Nachschlagen angewendete Maske `& 0x03` verhindert Zugriffe außerhalb des Bereichs bei unerwarteten Werten.

---

## Beziehung zu den Treibern der Hauptfirmware

Die Factory-Treiber spiegeln bewusst den Anzeigestack der Hauptfirmware, sind jedoch von ihm entkoppelt:

```mermaid
graph TD
    subgraph Main_FW["Haupt-Firmware (BSP-/LVGL-Pfad)"]
        DISP_ST7796_MAIN["disp_st7796/st7796.c\nesp_lcd-Treiber des Anbieters"]
        DISP_ST7262_MAIN["disp_st7262-Komponente\nRGB-Panel"]
        DISP_ILI_MAIN["disp_ili9341/disp_ili9341_spi.c\nesp_lcd-Treiber des Anbieters"]
    end

    subgraph Factory_FW["Factory-Anwendung"]
        FACTORY_ST7796["Factory st7796.c\neinfaches spi_master, kein esp_lcd"]
        FACTORY_ST7262["Factory st7262.c\nWrapper, verwendet disp_st7262 erneut"]
        FACTORY_ILI["Factory ili9341.c\neinfaches spi_master, kein esp_lcd"]
    end

    DISP_ST7796_MAIN -.->|"Init-Sequenz gespiegelt"| FACTORY_ST7796
    DISP_ILI_MAIN -.->|"Init-Sequenz gespiegelt"| FACTORY_ILI
    DISP_ST7262_MAIN -->|"unverändert wiederverwendet"| FACTORY_ST7262

    style FACTORY_ST7262 fill:#d1e7dd,stroke:#0f5132
    style DISP_ST7262_MAIN fill:#d1e7dd,stroke:#0f5132
```

- **SPI-Panels (ILI9341, ST7796):** Die Factory-App setzt die Init-Sequenz direkt auf dem rohen `spi_master`-Treiber neu um. Es werden weder die Vendor-Abstraktion von `esp_lcd` noch `esp3d_log` eingebunden. Die Init-Sequenz und die MADCTL-/Gamma-Werte sind an den Treiber der Haupt-Firmware angepasst, damit beide Apps eine identische Bildausgabe erzeugen.

- **RGB parallel (ST7262):** Die Factory-App **verwendet** `hardware/drivers_video_rgb/disp_st7262` unverändert wieder. Diese Komponente hat keine LVGL-Abhängigkeit, wodurch die direkte Wiederverwendung unbedenklich ist.

- **I80-Panels (RM68120, ST7796-I80):** Die Factory-App verwendet die gemeinsamen I80-Komponenten aus `hardware/drivers_video_i80` und stellt nur den ISR-Callback für flush-ready bereit.

---

## Integration in gfx.c

Die Factory-Treiber werden ausschließlich über die Dreifunktions-Schnittstelle verwendet, die [`gfx.c`](factory_graphics.md) erwartet:

```c
/* Called once at startup by app_main */
esp_err_t <controller>_init(void);

/* Called after gfx_init() succeeds — turns on the backlight */
void <controller>_backlight(bool on);

/* Called by gfx_flush() — one call per scan line or filled rectangle */
void <controller>_flush(uint16_t x0, uint16_t y0,
                        uint16_t x1, uint16_t y1,
                        const uint16_t *data, size_t len);
```

`gfx.c` ist der **einzige** Aufrufer von `flush()`. Es übergibt `len` immer als Pixelanzahl (nicht als Bytes), konsistent über alle Boards hinweg. Der `data`-Zeiger kann auf einen Puffer verweisen, der beim nächsten Aufruf wiederverwendet wird — Treiber dürfen ihn nicht direkt verändern. (Der statische Scratch-Puffer von ST7262 existiert genau aus diesem Grund.)

---

## Design-Einschränkungen

| Einschränkung | Begründung |
|---|---|
| Keine LVGL-Abhängigkeit | Die Factory-App hat keinen LVGL-Stack; die Treiber müssen in sich geschlossen sein |
| Kein `esp3d_log` | Hält das Factory-Binärprogramm unabhängig vom Logging-Subsystem der Haupt-Firmware |
| Keine dynamische Speicherallokierung | Der gesamte Treiberzustand ist `static`; im Treiberlayer wird kein Heap verwendet |
| SPI-Chunks mit 4096 Bytes | Größenlimit pro Übertragung bei ESP-IDF SPI DMA; Chunking ist für Blits über den gesamten Bildausschnitt zwingend erforderlich |
| `IRAM_ATTR` bei I80-Callbacks | Wird aus dem ISR-Kontext aufgerufen; Platzierung im Flash-Speicher verursacht Instruction-Cache-Fehler |
| Statischer Scratch-Puffer im ST7262-Flush | Verhindert, dass der Byte-Swap bei wiederholten Aufrufen die gemeinsamen Zeilenpuffer von `gfx.c` beschädigt |
| `spi_bus_free()` vor der Initialisierung | Löscht den SPI-Peripherie-Registerzustand, den die vorherige Firmware nach SW_RESET zurückgelassen hat |
| `& 0x03` am Rotationsindex | Schützt vor Zugriff außerhalb des Bereichs bei unerwarteten Werten von `SCREEN_ROTATION` |

---

## Verwandte Dokumentation

- [`factory_app.md`](factory_app.md) — Einstiegspunkt der Factory-Anwendung und Gesamtstruktur
- [`factory_core.md`](factory_core.md) — Kernlogik der Factory-App (Menü, Update-Aktionen, visuelle Rückmeldung)
- [`factory_graphics.md`](factory_graphics.md) — `gfx.c`, der Pixel-Rasterizer, der diese Treiber aufruft
- [`factory_touch.md`](factory_touch.md) — Begleittreiber für Touch-Controller
- [`factory_hardware_drivers.md`](factory_app.md) — Vollständiger Satz an Factory-Hardware-Treibern einschließlich ILI9341, RM68120, ST7796-I80, Tasten, Summer und Encoder
- [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) — Anzeigearchitektur der Haupt-Firmware: SPI vs. RGB-parallel, physische/logische Auflösung, Ausrichtung und Rotationsmathematik
- [`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md) — SPI-Panel-Treiber der Haupt-Firmware (ILI9341, ST7796)
- [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) — RGB-parallel-Treiber der Haupt-Firmware (ST7262, EK9716, ILI9485)
- [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) — I80-Panel-Treiber der Haupt-Firmware (RM68120, ST7796-I80)
