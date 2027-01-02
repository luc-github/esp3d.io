---
title: "esp32s3_bzm_tft35_gt911_bsp"
---

# esp32s3_bzm_tft35_gt911_bsp

Board Support Package (BSP) für das Board **ESP32-S3 BZM TFT 3.5″**, das ein SPI-Display mit ST7796-Ansteuerung mit einem kapazitiven GT911-Touch-Controller kombiniert. Das BSP überbrückt die rohen Hardwaretreiber zu LVGL und zur ESP3D-Anwendungsschicht; begleitet wird es von einer eigenständigen Factory-Anwendung und einem Python-basierten System für Build-Varianten.

---

## Inhaltsverzeichnis

1. [Hardwareübersicht](#1-hardwareübersicht)
2. [Modulstruktur](#2-modulstruktur)
3. [Architektur](#3-architektur)
4. [Referenz der BSP-Komponenten](#4-referenz-der-bsp-komponenten)
   - 4.1 [board_init()](#41-board_init)
   - 4.2 [Display-Subsystem](#42-display-subsystem)
   - 4.3 [Touch-Subsystem](#43-touch-subsystem)
   - 4.4 [Steuerungs-Event-System](#44-system-für-steuerungsereignisse)
5. [Initialisierungsablauf](#5-initialisierungsablauf)
6. [Datenfluss](#6-datenfluss)
7. [Factory-Anwendung](#7-werksanwendung)
8. [Build-System](#8-buildsystem)
9. [Referenz der Konfiguration](#9-konfigurationsreferenz)
10. [Integration in die Anwendungsschicht](#10-integration-in-die-anwendungsschicht)
11. [Verwandte Module](#11-verwandte-module)

---

## 1. Hardwareübersicht

| Attribut | Wert |
|---|---|
| MCU | ESP32-S3 (WROOM-Modul) |
| Display-Controller | ST7796 |
| Display-Schnittstelle | SPI (Hardware-SPI mit DMA) |
| Display-Farbformat | RGB565 (16 Bit) |
| Touch-Controller | GT911 |
| Touch-Schnittstelle | I2C |
| SD-Karten-Schnittstelle | SPI |
| Steuerung der Hintergrundbeleuchtung | GPIO (optional PWM über LEDC) |
| Encoder | Quadratur über ESP32-S3 PCNT (optional) |
| Tasten | Bis zu 3, active-LOW |
| Summer | GPIO-gesteuerter passiver Summer |

Das Board verfügt über ein 3,5″-TFT mit kapazitivem Multitouch. Anders als bei den Boards mit widerstandsbasiertem Touch aus derselben Familie (siehe [esp32_3248s035r](esp32_3248s035r_bsp.md)) ist für den GT911 keine Kalibrierung erforderlich — die Koordinaten werden direkt vom Controller über I2C gelesen.

---

## 2. Modulstruktur

```
boards/esp32s3_bzm_tft35_gt911/
├── components/
│   └── bsp/                          ← BSP component (runtime firmware)
│       ├── board_init.c              ← Master HW + LVGL initialization
│       ├── board_init.h
│       ├── board_config.h            ← Pin assignments & display constants
│       ├── control_event.h           ← control_event_t definition
│       ├── control_types.c           ← Custom LVGL event registration
│       ├── control_types.h
│       ├── tasks_def.h               ← FreeRTOS task priorities/stack sizes
│       ├── disp_st7796_spi_def.h     ← ST7796 SPI config instance
│       ├── touch_gt911_def.h         ← GT911 I2C config instance
│       └── disp_backlight_def.h      ← Backlight config instance
├── Factory/
│   ├── bootloader_components/
│   │   └── custom_bootloader/
│   │       └── hooks.c               ← Factory bootloader hooks
│   ├── custom_bootloader/
│   │   └── hooks.c                   ← OTA-backup bootloader hooks
│   ├── main/
│   │   ├── main.c                    ← Factory app entry point
│   │   ├── st7796.c / .h             ← Bare-metal ST7796 driver
│   │   ├── touch.c / touch.h         ← GT911 wrapper (factory context)
│   │   ├── gfx.c / .h               ← Software framebuffer & primitives
│   │   ├── buttons.c / .h            ← GPIO button driver
│   │   ├── buzzer.c / .h             ← Passive buzzer driver
│   │   ├── encoder.c / .h            ← Quadrature encoder (PCNT)
│   │   ├── sdcard.c / .h             ← SPI SD card (FAT)
│   │   └── factory_log.h             ← Factory logging control
│   └── tools/
│       ├── flash_all.py              ← Flash complete image set
│       └── flash_factory.py          ← Flash factory app only
└── build_scripts/
    ├── build_one.py                  ← Single-variant build entry
    ├── common.py                     ← Shared build helpers
    └── variants.py                   ← Firmware variant definitions
```

---

## 3. Architektur

### 3.1 Abhängigkeitsgraph der Komponenten

```mermaid
graph TD
    subgraph Application["Anwendungsschicht"]
        APP["ESP3DX / UIManager<br/>(Hauptfirmware)"]
    end

    subgraph BSP["BSP-Komponente<br/>boards/esp32s3_bzm_tft35_gt911/components/bsp"]
        BI["board_init.c<br/>board_init()"]
        CE["control_event.h<br/>control_event_t"]
        CT["control_types.c<br/>control_events_init()"]
    end

    subgraph HW_Drivers["Hardware-Treiber<br/>hardware/common/drivers"]
        ST7796["disp_st7796_spi<br/>ST7796 SPI-Panel"]
        GT911["touch_gt911<br/>GT911 I2C-Touch"]
        BL["disp_backlight<br/>Steuerung der Hintergrundbeleuchtung"]
        I2C["bus_i2c<br/>Gemeinsamer I2C-Bus"]
    end

    subgraph LVGL_Stack["LVGL-Stack"]
        LVGL["LVGL-Kern<br/>lv_init / lv_display"]
        INDEV["lv_indev<br/>Touch-Eingabegerät"]
    end

    subgraph System["ESP3D-Dienste"]
        ACT["activity_manager<br/>Weckerkennung"]
        SNAP["esp3d_snapshot<br/>Bildschirmaufnahme"]
    end

    APP -->|board_init| BI
    APP -->|get_lvgl_display| BI
    APP -->|get_lvgl_lock| BI
    BI -->|st7796_spi_configure| ST7796
    BI -->|bus_i2c_init| I2C
    BI -->|touch_gt911_configure| GT911
    BI -->|backlight_configure| BL
    I2C --> GT911
    BI -->|lv_init, lv_display_create| LVGL
    BI -->|lv_indev_create| INDEV
    INDEV -->|touch_read_cb| GT911
    LVGL -->|lvgl_flush_cb| ST7796
    ST7796 -->|notify_lvgl_flush_ready| LVGL
    BI --> ACT
    BI --> SNAP
    BI -->|control_events_init| CT
    CT --> CE
```

### 3.2 Task-Modell zur Laufzeit

```mermaid
graph LR
    subgraph Core0["Core 0 - Netzwerk & CNC"]
        NET["Netzwerk-/Serieller Task"]
        GH["GCode-Host-Task"]
    end

    subgraph Core1["Core 1 - Benutzeroberfläche (LVGL)"]
        UI["tft_ui_task<br/>lv_task_handler()"]
        TICK["esp_timer<br/>increase_lvgl_tick()"]
    end

    TICK -- "lv_tick_inc() alle LVGL_TICK_PERIOD_MS" --> UI
    UI -- "lvgl_flush_cb" --> DISP["ST7796-Display<br/>(SPI + DMA)"]
    DISP -- "notify_lvgl_flush_ready<br/>(ISR-Callback)" --> UI
    UI -- "touch_read_cb<br/>(Abfrage alle 10 ms)e 10 ms)" --> TOUCH["GT911 Touch<br/>(I2C)"]
```

LVGL **muss** vollständig auf Core 1 laufen. Der Mutex `_lock_t lvgl_api_lock` (zurückgegeben von `get_lvgl_lock()`) muss von jedem Code auf Core 0 gehalten werden, der LVGL-APIs aufruft.

---

## 4. Referenz der BSP-Komponenten

### 4.1 `board_init()`

**Datei:** `boards/esp32s3_bzm_tft35_gt911/components/bsp/board_init.c`

Hardware-Initialisierung auf oberster Ebene. Wird einmalig von `ESP3DX::begin()` aufgerufen, bevor der UI-Task startet.

```c
esp_err_t board_init(void);
```

**Ablauf der Operationen:**

1. `activity_manager_init()` — initialisiert den Inaktivitäts-/Weck-Tracker
2. *(wenn `ESP3D_BRIGHTNESS_CONTROL_FEATURE`)* `backlight_configure()` + `backlight_set(0)` — Hintergrundbeleuchtung während der Initialisierung aus
3. `st7796_spi_configure()` — konfiguriert den SPI-Bus und das ST7796-Panel
4. `init_touch_controller()` — konfiguriert den I2C-Bus und den GT911
5. `init_lvgl()` — erstellt das LVGL-Display, allokiert Zeichenpuffer, startet den Tick-Timer, registriert Flush- und Indev-Callbacks
6. `control_events_init()` — registriert benutzerdefinierte LVGL-Ereignis-IDs

Gibt bei Erfolg `ESP_OK` zurück; der erste fehlgeschlagene Schritt gibt sofort seinen `esp_err_t` zurück.

**Zugriffsfunktionen** (verwendet von `ESP3DXUi`):

| Funktion | Gibt zurück |
|---|---|
| `get_lvgl_display()` | `lv_display_t*` — der aktive LVGL-Display-Handle |
| `get_lvgl_lock()` | `_lock_t*` — Mutex für den LVGL-API-Zugriff von anderen Cores |
| `get_touch_indev()` | `lv_indev_t*` — das LVGL-Touch-Eingabegerät |

---

### 4.2 Display-Subsystem

#### Treiber: ST7796 über SPI

Das ST7796-Panel wird vom gemeinsamen Treiber `disp_st7796_spi` initialisiert (siehe [display_drivers_spi](display_drivers_spi.md)). Die Konfiguration wird von `disp_st7796_spi_def.h` bereitgestellt (board-spezifische Pin-/Timing-Instanz von `spi_st7796_config_t`).

| Parameter | Beschreibung |
|---|---|
| `spi_bus.host` | SPI-Host-Index (`SPI2_HOST` oder `SPI3_HOST`) |
| `spi_bus.mosi/miso/sclk/cs/dc/rst` | GPIO-Pin-Zuweisungen |
| `spi_bus.clock_speed_hz` | SPI-Takt (typischerweise 40–80 MHz) |
| `display.width / height` | Panel-Auflösung |
| `display.orientation` | Rotation, gemappt auf das MADCTL-Register |
| `interface.swap_color_bytes` | RGB565-Byte-Swap für DMA-Ausrichtung |

#### LVGL-Zeichenpuffer

Die Puffer werden aus **DMA-fähigem DRAM** allokiert (`MALLOC_CAP_DMA`):

```
draw_buf_size = DISPLAY_WIDTH_PX × DISPLAY_BUFFER_LINES_NB × sizeof(lv_color16_t)
```

Double-Buffering wird über `DISPLAY_USE_DOUBLE_BUFFER_FLAG` gesteuert. Wenn aktiviert, wird `lvgl_buf2` zusätzlich zu `lvgl_buf1` alloziert, sodass DMA-Übertragungen mit dem nächsten Renderdurchlauf überlappen können.

#### `lvgl_flush_cb()`

Von LVGL aufgerufen, wenn ein geänderter Bereich an den Bildschirm übertragen werden muss:

```c
static void lvgl_flush_cb(lv_display_t *disp, const lv_area_t *area, uint8_t *px_map);
```

1. *(falls `ESP3D_SNAPSHOT_FEATURE`)* Erfasst Pixeldaten in 120-Byte-Chunks in einer offenen `FILE*` in `g_snapshot`
2. *(falls `DISPLAY_SWAP_COLOR_FLAG`)* Vertauscht die RGB565-Puffer byteweise direkt im Speicher mittels `lv_draw_sw_rgb565_swap()`
3. Ruft `esp_lcd_panel_draw_bitmap()` auf, um das Rechteck über SPI/DMA zu übertragen

#### `notify_lvgl_flush_ready()`

Registriert als `esp_lcd_panel_io_callbacks_t.on_color_trans_done`. Wird ausgelöst, wenn die SPI-DMA-Übertragung abgeschlossen ist, und ruft `lv_display_flush_ready()` auf, um LVGL wieder freizugeben.

```c
static bool notify_lvgl_flush_ready(esp_lcd_panel_io_handle_t panel_io,
                                    esp_lcd_panel_io_event_data_t *edata,
                                    void *user_ctx);
```

#### `increase_lvgl_tick()`

Periodischer `esp_timer`-Callback, der die LVGL-Zeitbasis weiterschaltet:

```c
static void increase_lvgl_tick(void *arg);  // calls lv_tick_inc(LVGL_TICK_PERIOD_MS)
```

Periode: `LVGL_TICK_PERIOD_MS` Millisekunden (definiert in `tasks_def.h`).

---

### 4.3 Touch-Subsystem

Abgesichert durch `ESP3D_TOUCH_FEATURE`. Wenn deaktiviert, werden alle Touch-Symbole weggelassen.

#### Treiber: GT911 über I2C

Der GT911 ist ein kapazitiver Multitouch-Controller. LVGL verwendet nur den ersten Touchpunkt. Die Konfiguration wird durch `touch_gt911_def.h` bereitgestellt (boardspezifische Instanz von `touch_gt911_config_t`).

| Feld | Beschreibung |
|---|---|
| `i2c_addr[3]` | Kandidaten für I2C-Adressen (0x5D / 0x14), mit 0 beendet |
| `i2c_port` | Index des I2C-Ports |
| `i2c_clk_speed` | I2C-Frequenz (typischerweise 400 kHz) |
| `rst_pin / int_pin` | GPIO-Pins für Reset und Interrupt |
| `swap_xy / invert_x / invert_y` | Korrekturen der Koordinatenausrichtung |
| `x_max / y_max` | 0 = automatisch aus den Geräteregistern erkannt |

#### `init_touch_controller()`

```c
static esp_err_t init_touch_controller(void);
```

1. `bus_i2c_init()` — initialisiert den gemeinsamen I2C-Bus
2. `touch_gt911_configure()` — programmiert den GT911 und überprüft die I2C-Kommunikation

#### `touch_read_cb()`

Als Lese-Callback des LVGL-Eingabegeräts registriert. Wird alle **10 ms** aufgerufen (konfiguriert über `lv_timer_set_period`).

```c
static void touch_read_cb(lv_indev_t *indev, lv_indev_data_t *data);
```

**Weck-Logik:** Das erste Touch-Ereignis, nachdem der Bildschirm im Leerlauf war, wird an `activity_process_event()` weitergeleitet. Meldet der Aktivitätsmanager einen Übergang zum Aufwachen, wird der Touch *verbraucht* — er setzt den Leerlauf-Timer zurück, leitet aber **kein** Press-Ereignis an LVGL weiter. So wird verhindert, dass ein versehentliches Tippen nach dem Aufwachen des Bildschirms UI-Aktionen auslöst.

```mermaid
flowchart TD
    A["touch_read_cb aufgerufen"] --> B{"touch_data.is_pressed?"}
    B -- Nein --> C{"zuvor gedrückt?"}
    C -- Ja --> D{"was consumed\nfor wakeup?"}
    D -- Ja --> E["Clear wakeup flag\nLog: release ignored"]
    D -- Nein --> F["activity_process_event()\nLog: released"]
    E --> G["data->state = RELEASED"]
    F --> G
    C -- Nein --> G
    B -- Ja --> H{"Erstmals gedrückt\n(zuvor nicht gedrückt)?"}
    H -- Ja --> I["activity_process_event()"]
    I --> J{"gab true zurück\n(bereits aktiv)?"}
    J -- Ja --> K["data->state = PRESSED\nKoordinaten weiterleiten"]
    J -- Nein --> L["consumed_for_wakeup = true\ndata->state = RELEASED\nLog: consumed"]
    H -- Nein --> M{"consumed_for_wakeup?"}
    M -- Nein --> K
    M -- Ja --> G
```

---

### 4.4 System für Steuerungsereignisse

**Dateien:**
- `control_event.h` — Struktur `control_event_t`
- `control_types.c` — `control_events_init()` und benutzerdefinierte Ereignis-IDs

#### `control_event_t`

Einheitliche Struktur, die mit jedem benutzerdefinierten LVGL-Steuerelement-Ereignis übergeben wird:

```c
typedef struct {
    lv_indev_t      *indev;          // Source input device
    uint32_t         btn_id;         // Button / switch ID
    lv_indev_type_t  type;           // POINTER, ENCODER, BUTTON, …
    control_family_t family_id;      // SWITCH, ENCODER, POTENTIOMETER, …
    int32_t          steps;          // Encoder step delta
    uint32_t         press_duration; // Duration in ms (buttons)
} control_event_t;
```

#### Benutzerdefinierte LVGL-Ereignisse

Drei benutzerdefinierte LVGL-Ereigniscodes werden nach `lv_init()` registriert:

| Globale Variable | Bedeutung |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | Ein physischer Schalter wurde gedrückt |
| `LV_EVENT_SWITCH_RELEASED` | Ein physischer Schalter wurde losgelassen |
| `LV_EVENT_POTENTIOMETER_CHANGED` | Der Wert des analogen Potentiometers hat sich geändert |

Die IDs werden dynamisch von `lv_event_register_id()` vergeben und in globalen Variablen vom Typ `lv_event_code_t` auf Modulebene gespeichert. Dieses Board verwendet im Haupt-BSP weder die Encoder- noch die Potentiometerpfade (diese stehen für spätere Erweiterungen zur Verfügung), aber die Ereignisse sind vorab registriert, damit sich die Anwendungsschicht auf allen unterstützten Boards einheitlich dafür registrieren kann.

> **Hinweis:** `control_events_init()` **muss** nach `lv_init()` aufgerufen werden. `board_init()` garantiert diese Reihenfolge.

---

## 5. Initialisierungsablauf

```mermaid
sequenceDiagram
    participant APP as ESP3DX::begin()
    participant BI as board_init()
    participant ACT as activity_manager
    participant BL as backlight
    participant SPI as ST7796 SPI-Treiber
    participant I2C as bus_i2c
    participant GT911 as touch_gt911
    participant LVGL as LVGL
    participant TIMER as esp_timer

    APP->>BI: board_init()
    BI->>ACT: activity_manager_init()
    ACT-->>BI: ESP_OK

    BI->>BL: backlight_configure() + backlight_set(0)
    BL-->>BI: ESP_OK

    BI->>SPI: st7796_spi_configure(st7796_default_config)
    SPI-->>BI: ESP_OK + panel_handle + io_handle

    BI->>I2C: bus_i2c_init(port, sda, scl, freq)
    I2C-->>BI: ESP_OK

    BI->>GT911: touch_gt911_configure(config)
    GT911-->>BI: ESP_OK

    BI->>LVGL: lv_init()
    BI->>LVGL: lv_display_create(WIDTH, HEIGHT)
    LVGL-->>BI: lvgl_display

    BI->>BI: heap_caps_malloc(buf1, MALLOC_CAP_DMA)
    BI->>BI: heap_caps_malloc(buf2, MALLOC_CAP_DMA) [bei doppeltem Puffer]

    BI->>LVGL: lv_display_set_buffers(buf1, buf2, size, PARTIAL)
    BI->>LVGL: lv_display_set_flush_cb(lvgl_flush_cb)
    BI->>LVGL: lv_display_set_color_format(RGB565)

    BI->>TIMER: esp_timer_create(increase_lvgl_tick)
    TIMER-->>BI: lvgl_tick_timer
    BI->>TIMER: esp_timer_start_periodic(LVGL_TICK_PERIOD_MS * 1000)

    BI->>SPI: esp_lcd_panel_io_register_event_callbacks(notify_lvgl_flush_ready)
    SPI-->>BI: ESP_OK

    BI->>LVGL: lv_indev_create() + set_type(POINTER) + set_read_cb(touch_read_cb)
    BI->>LVGL: lv_timer_set_period(indev_timer, 10ms)

    BI->>BI: control_events_init()
    BI-->>APP: ESP_OK
```

---

## 6. Datenfluss

### 6.1 Render-Pfad (LVGL → Display)

```mermaid
flowchart LR
    subgraph Core1["Core 1"]
        LV["LVGL\nlv_task_handler()"] -- "Dirty-Region" --> FC["lvgl_flush_cb()"]
        FC -- "optional\nRGB565-Byteswap" --> FC
        FC -- "optional\nSnapshot-Schreiben\n(120-Byte-Blöcke)" --> FILE["FILE* auf Flash/SD"]
        FC -- "esp_lcd_panel_draw_bitmap()" --> DMA["SPI-DMA-Übertragung"]
    end
    DMA -- "on_color_trans_done-ISR" --> READY["notify_lvgl_flush_ready()\nlv_display_flush_ready()"]
    READY --> LV
    DMA --> PANEL["ST7796-Panel\n3,5-Zoll-TFT"]
```

### 6.2 Touch-Eingabepfad (Hardware → LVGL)

```mermaid
flowchart LR
    FINGER["Finger auf dem Glas"] --> GT911["GT911 (I2C)\ntouch_gt911_read()"]
    GT911 --> CB["touch_read_cb()\nalle 10 ms"]
    CB -- "Aktivitätsprüfung" --> ACT["activity_manager\nactivity_process_event()"]
    ACT -- "Aufwachen: Event verbrauchen" --> DROP["Press-Ereignis unterdrücken"]
    ACT -- "bereits aktiv: weiterleiten" --> INDEV["lv_indev_data_t\nstate=PRESSED, x, y"]
    INDEV --> LVGL["LVGL-Geste\n& Weiterleitung"]
```

---

## 7. Werksanwendung

**Speicherort:** `boards/esp32s3_bzm_tft35_gt911/Factory/`

Die Werksanwendung ist ein **unabhängiges ESP-IDF-Projekt**, das getrennt von der Haupt-Firmware kompiliert wird. Sie läuft direkt auf der Hardware ohne LVGL und verwendet direkte SPI-Schreibzugriffe (bare metal) für das Display sowie einen Software-Framebuffer (`gfx.c`).

### 7.1 Zweck

- Hardware-Abnahmetest nach der Leiterplattenbestückung
- Firmware-Update-Workflow über SD-Karte
- OTA-Partitionverwaltung (Sichern/Wiederherstellen von `otadata`)
- Aufnahme von Bildschirm-Snapshots zur visuellen Überprüfung

### 7.2 Wichtige Module

| Modul | Datei(en) | Beschreibung |
|---|---|---|
| Display | `st7796.c` | Bare-Metal-SPI-Init + Flush (ohne LVGL) |
| Touch | `touch.c` / `touch.h` | GT911-Wrapper, der `touch_point_t` zurückgibt |
| Grafik | `gfx.c` | Software-Framebuffer, Primitive, Snapshot |
| Tasten | `buttons.c` | GPIO active-low, `button_is_pressed()` / `button_wait_press()` |
| Encoder | `encoder.c` | PCNT-Quadraturdecoder, GPIO_NUM_NC-Wächter |
| Summer | `buzzer.c` | Passiver Summer an GPIO, `buzzer_beep_short()` |
| SD-Karte | `sdcard.c` | SPI-FAT-Mount/Unmount |
| Hauptteil | `main.c` | Menüsystem, OTA, SD-Update, Snapshots |

### 7.3 Display-Initialisierung der Werksanwendung

`st7796_init()` führt eine vollständige Hardware-Sequenz aus:

1. GPIO-Ausgänge für DC / RST / Hintergrundbeleuchtung konfigurieren
2. SPI2-Bus initialisieren + Gerät an `TFT_SPI_FREQ_HZ` anbinden
3. Hardware-Reset über den RST-Pin (10 ms low → 120 ms Erholungszeit)
4. SLPOUT (0x11) + 120 ms
5. MADCTL (0x36) — Ausrichtung aus `rotation_map[]`
6. COLMOD (0x3A) — Pixelformat 0x55 (RGB565)
7. Positive/negative Gamma-Kurven (0xE0 / 0xE1)
8. DISPON (0x29)

`st7796_flush()` überträgt Pixeldaten in **4 096-Byte-Chunks** über SPI im Polling-Verfahren, um die DMA-Größenbegrenzungen einzuhalten.

### 7.4 Bootloader-Hooks der Werksanwendung

Es gibt zwei Bootloader-Override-Ebenen:

| Pfad | Hook | Zweck |
|---|---|---|
| `Factory/bootloader_components/custom_bootloader/hooks.c` | `bootloader_before_init` / `bootloader_after_init` | Leichtgewichtiges Hook-Framework |
| `Factory/custom_bootloader/hooks.c` | `backup_and_erase_otadata` + `is_button_pressed` | Erkennt das Gedrückthalten einer Taste beim Booten; sichert `otadata` und löscht sie, um beim nächsten Reset die Werksanwendung zu erzwingen |

### 7.5 Flash-Tools

| Skript | Beschreibung |
|---|---|
| `tools/flash_all.py` | Bootloader + Partitionstabelle + Werksanwendung + komplette Firmware flashen |
| `tools/flash_factory.py` | Nur die Werksanwendungs-Partition flashen |

---

## 8. Buildsystem

**Speicherort:** `boards/esp32s3_bzm_tft35_gt911/build_scripts/`

Das Buildsystem folgt dem gleichen Muster wie alle anderen Boards im Projekt.

### 8.1 Einstiegspunkte

| Skript | CLI-Verwendung | Beschreibung |
|---|---|---|
| `build_one.py` | `python build_one.py [--clean]` | Eine einzelne Variante bauen |
| `build_one.py` | `python build_one.py --check` | CMake-Durchlauf (Dry-Run, ohne Kompilierung) |

### 8.2 Varianten-Pipeline

```mermaid
flowchart TD
    V["variants.py\nmake_variant_args()"] --> CFG["Konfigurationsdict erstellen\n{name, cwd, build_dir, cmake}"]
    CFG --> BV["common.py\nbuild_variant()"]
    BV --> CLEAN{"--clean-Flag?"}
    CLEAN -- Ja --> RM["clean_build_dir()\nInstallationsverzeichnis bereinigen"]
    CLEAN -- Nein --> RES["generate_resources()\nui_resources-Partition"]
    RES --> CMAKE["run_cmake_build()"]
    CMAKE --> SIZE["_show_size_report()"]
    SIZE --> ART["copy_factory_artifacts()"]
    ART --> PKG["_package_user_resources_kit()"]
    PKG --> MAP["generate_flash_map()"]
```

`make_variant_args()` geht von `DEFAULT_OFF_CMAKE_ARGS` aus (alle optionalen Funktionen OFF) und aktiviert gezielt Flags:

```python
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:
        args.extend(["-D", flag])
    return args
```

Die Funktion `check_variant()` führt einen CMake-Konfigurationsdurchlauf (`run_cmake_check`) ohne Kompilierung aus — in der CI verwendet, um sdkconfig und die CMake-Logik ohne einen vollständigen Build zu prüfen.

---

## 9. Konfigurationsreferenz

### 9.1 Anzeigekonstanten (`board_config.h`)

| Makro | Beschreibung |
|---|---|
| `BOARD_NAME_STR` | Menschenlesbarer Boardname |
| `BOARD_VERSION_STR` | Boardversions-String |
| `DISPLAY_WIDTH_PX` | Horizontale Auflösung |
| `DISPLAY_HEIGHT_PX` | Vertikale Auflösung |
| `DISPLAY_BUFFER_LINES_NB` | Anzahl der Scanlines pro LVGL-Zeichenpuffer |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | `1` = zwei Puffer für die DMA-Überlappung zuweisen |
| `DISPLAY_SWAP_COLOR_FLAG` | `1` = RGB565 vor der SPI-Übertragung byte-weise tauschen |
| `LVGL_TICK_PERIOD_MS` | LVGL-Tick-Intervall in Millisekunden |

### 9.2 Touch-Konstanten

| Makro | Beschreibung |
|---|---|
| `TOUCH_I2C_PORT_IDX` | I2C-Peripherieindex |
| `TOUCH_I2C_SDA_PIN` | SDA-GPIO |
| `TOUCH_I2C_SCL_PIN` | SCL-GPIO |
| `TOUCH_I2C_FREQ_HZ` | I2C-Takt (z. B. 400000) |
| `TOUCH_RST_PIN` | GT911-Reset-GPIO |
| `TOUCH_IRQ_PIN` | GT911-Interrupt-GPIO |
| `TOUCH_SWAP_XY_FLAG` | X/Y-Achsen in der GT911-Konfiguration spiegeln |
| `TOUCH_MIRROR_X_FLAG` | X-Koordinate invertieren |
| `TOUCH_MIRROR_Y_FLAG` | Y-Koordinate invertieren |

### 9.3 Funktions-Guards

| Funktions-Define | Wirkung bei Aktivierung |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | Kompiliert den Init-Pfad für Anzeige + LVGL |
| `ESP3D_TOUCH_FEATURE` | Kompiliert GT911-Init + `touch_read_cb` |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | Kompiliert den Konfigurationsaufruf der Hintergrundbeleuchtung |
| `ESP3D_SNAPSHOT_FEATURE` | Kompiliert den Pixel-Capture-Block in `lvgl_flush_cb` |

### 9.4 GT911-Treiber (`touch_gt911_config_t`)

Siehe [touch_drivers](touch_drivers.md) für die vollständige Dokumentation der Felder.

Das Board stellt in `touch_gt911_def.h` eine board-spezifische Standard-Konfigurationsinstanz bereit, auf die als `touch_gt911_default_config` verwiesen wird.

### 9.5 ST7796-SPI-Treiber (`spi_st7796_config_t`)

Siehe [display_drivers_spi](display_drivers_spi.md) für die vollständige Dokumentation der Felder.

Das Board stellt in `disp_st7796_spi_def.h` eine board-spezifische Standard-Konfigurationsinstanz bereit, auf die als `st7796_default_config` verwiesen wird.

### 9.6 Hintergrundbeleuchtungs-Treiber (`backlight_config_t`)

Siehe [display_drivers_spi](display_drivers_spi.md) für die vollständige Dokumentation der Felder.

Das Board stellt in `disp_backlight_def.h` eine board-spezifische Standard-Konfigurationsinstanz bereit, auf die als `backlight_cfg` verwiesen wird.

---

## 10. Integration in die Anwendungsschicht

```mermaid
flowchart TD
    MAIN["main.cpp\napp_main()"] --> ESP3DX["ESP3DX::begin()"]
    ESP3DX --> BI["board_init()"]
    BI --> DONE["Hardware bereit"]
    DONE --> UI_TASK["esp3d_x_ui.cpp\ntft_ui_task() auf Kern 1"]
    UI_TASK --> ACQ["_lock_acquire(get_lvgl_lock())"]
    ACQ --> LVH["lv_task_handler()"]
    LVH --> REL["_lock_release()"]
    REL --> ACQ
    UI_TASK --> DISPLAY["get_lvgl_display()\nDesign-Initialisierung, Bildschirmerstellung"]
```

Der UI-Task ruft `get_lvgl_lock()` um jeden Aufruf von `lv_task_handler()` herum auf. Jeder Code auf Core 0, der LVGL-APIs aufrufen muss (z. B. Wert-Observer), muss ebenfalls dieselbe Sperre anfordern. Diese einzelne Mutex schützt den gesamten LVGL-Aufrufgraphen.

Siehe:
- `lvgl_system` — `esp3d_lvgl.cpp`, `lv_timer_pause_all` / `lv_timer_resume_all`
- [ui_core](ui_core.md) — `UIManager`, Bildschirmverwaltung, Design-System
- [activity_manager](esp3d_activity_manager.md) — Inaktivitäts-Timeout, Weck-Verhalten

---

## 11. Verwandte Module

| Modul | Dokumentation | Beziehung |
|---|---|---|
| ST7796 / ILI9341 SPI-Treiber | [display_drivers_spi](display_drivers_spi.md) | Hardware-Display-Treiber, der von diesem BSP verwendet wird |
| GT911 / FT5x06 / XPT2046 Touch-Treiber | [touch_drivers](touch_drivers.md) | Hardware-Touch-Treiber, der von diesem BSP verwendet wird |
| Hintergrundbeleuchtungs-Treiber | [display_drivers_spi](display_drivers_spi.md) | PWM/GPIO-Steuerung der Hintergrundbeleuchtung |
| I2C-Bustreiber | [communication_bus_drivers](bus_drivers.md) | Gemeinsamer I2C-Bus für GT911 |
| Aktivitätsmanager | [activity_manager](esp3d_activity_manager.md) | Weck-/Inaktivitätserkennung |
| LVGL-Kern | `lvgl_system` | Grafik-Engine, die in dieses BSP integriert ist |
| LVGL-Display | `lvgl_display` | Lebenszyklus von `lv_display_t` |
| LVGL-Eingabegerät | [input_device](physical_input.md) | `lv_indev_t` und Lese-Callback |
| LVGL-Ereignissystem | `lvgl_event_system` | `lv_event_register_id()`, das von `control_events_init()` verwendet wird |
| UI-Kern / UIManager | [ui_core](ui_core.md) | Verwendet `get_lvgl_display()` und `get_lvgl_lock()` |
| Pibot Pendant v1.0 BSP | [pibot_pendant_v1_0_bsp](pibot_pendant_v1_0_bsp.md) | Referenz-BSP mit SPI-Display, Drehgeber + Tasten |
| ESP32 3248S035R BSP | [esp32_3248s035r_bsp](esp32_3248s035r_bsp.md) | Ähnliches SPI-Board mit ST7796 und resistivem Touch (XPT2046) |
| ESP32S3 4827S043C BSP | [esp32s3_4827s043c_bsp](esp32s3_4827s043c_bsp.md) | Ähnliches ESP32-S3-Board mit RGB-Paralleldisplay und FT5x06-Touch |
| Werksdokumentation | [docs/Factory](docs/Factory/) | Architektur der Factory-App und OTA-Bootloader |
| Architektur der Display-Treiber | [docs/architecture/display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Muster für SPI- vs. RGB-Panel-Treiber |

## a14: `lv_conf.h` für LVGL 9.6

`components/bsp/lv_conf.h` wurde aus der LVGL-9.6.0-Vorlage (`Configuration file for v9.6.0`) neu erzeugt, und die sdkconfig-Dateien setzen `CONFIG_LV_CONF_SKIP=n`, damit diese Datei tatsächlich verwendet wird (siehe [Board_Support_Packages.md](Board_Support_Packages.md)). Die Projektwerte bleiben erhalten (`LV_MEM_SIZE` 48 KB, Monitorpositionen), `LV_USE_COLOR_FILTER` ist 0 (Farbfilter werden nicht verwendet: das Feedback bei gedrücktem Zustand ist ein dunklerer lokaler Stil, siehe [ui_components.md](ui_components.md)). `LV_COLOR_DEPTH` wird in der Datei nicht mehr gesetzt: LVGL übernimmt `CONFIG_LV_COLOR_DEPTH`, standardmäßig 16.
