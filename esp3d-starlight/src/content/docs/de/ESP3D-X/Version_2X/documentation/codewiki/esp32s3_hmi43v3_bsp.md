---
title: "ESP32-S3 HMI43V3 Board Support Package (BSP)"
---

# ESP32-S3 HMI43V3 Board Support Package (BSP)

Das Modul `esp32s3_hmi43v3_bsp` ist das Board Support Package für das **ESP32-S3 HMI43V3** — ein 4,3-Zoll-Display-Board mit kapazitivem Touch, das um einen ESP32-S3-SoC herum aufgebaut ist. Es initialisiert alle Hardware-Subsysteme (Display, Touch, IO-Expander, LVGL) und stellt eine einheitliche BSP-Schnittstelle bereit, die von der Haupt-Firmware verwendet wird. Da der gesamte Hardwarezugriff hier gekapselt ist, ist der Rest der Anwendungs-Firmware boardunabhängig.

---

## Inhaltsverzeichnis

1. [Modulübersicht](#1-modulübersicht)
2. [Hardware-Topologie](#2-hardwaretopologie)
3. [Softwarearchitektur](#3-softwarearchitektur)
4. [Initialisierungsablauf](#4-initialisierungsablauf)
5. [Komponentenreferenz](#5-komponentenreferenz)
   - 5.1 [board\_init.c](#51-board_initc)
   - 5.2 [control\_event.h](#52-control_eventh)
   - 5.3 [control\_types.c](#53-control_typesc)
6. [LVGL-Integration](#6-lvgl-integration)
7. [Display-Pipeline](#7-bildschirm-pipeline)
8. [Touch-Pipeline](#8-touch-pipeline)
9. [Steuerungsereignis-System](#9-system-für-steuerungsereignisse)
10. [Snapshot-Funktion](#10-snapshot-funktion)
11. [Build-System](#11-build-system)
12. [Factory-Anwendung](#12-factory-anwendung)
13. [Abhängigkeiten](#13-abhängigkeiten)
14. [Konfigurationskonstanten (Kurzreferenz)](#14-konfigurationskonstanten-kurzübersicht)

---

## 1. Modulübersicht

| Eigenschaft | Wert |
|---|---|
| **Board-Kennung** | `esp32s3_hmi43v3` |
| **SoC** | ESP32-S3 |
| **Display-Controller** | RM68120 (4.3 ″, Intel 8080 / I80 paralleler Bus) |
| **Touch-Controller** | FT5x06 kapazitiv (I²C) |
| **IO-Expander** | TCA9554 (I²C, gemeinsamer Bus mit Touch) |
| **Gemeinsamer I²C-Bus** | Backlight-Freigabe + Touch-Reset über den TCA9554 geführt |
| **Farbformat** | RGB 565 |
| **LVGL-Rendermodus** | Partial, einfach oder doppelter DMA-Puffer |
| **Abfrage des Touch-Indev** | 10 ms |
| **LVGL-Tickperiode** | `LVGL_TICK_PERIOD_MS` (aus `tasks_def.h`) |

### Position im Modulbaum

```
esp32s3_hmi43v3_bsp           ← this BSP (current module)
boards/esp32s3_hmi43v3/
  components/bsp/
    board_init.c              ← hardware initialisation & LVGL wiring
    control_event.h           ← control_event_t struct
    control_types.c           ← custom LVGL event registration
  build_scripts/              → esp32s3_hmi43v3_build
  Factory/                    → esp32s3_hmi43v3_factory_app
```

---

## 2. Hardwaretopologie

```mermaid
graph TD
    subgraph ESP32-S3 SoC
        I80["Intel 8080 (I80)\nParallelbus"]
        I2C["I²C-Bus\n(geteilt)"]
        DMA["DMA-Engine"]
        TIMER["esp_timer\n(LVGL-Tick)"]
        CPU["CPU-Kerne"]
    end

    subgraph Anzeigesubsystem
        RM68120["RM68120\nDisplay-Controller\n4.3-Zoll-TFT-Panel"]
    end

    subgraph Touchsubsystem
        FT5x06["FT5x06\nKapazitiver Touch-\nController"]
    end

    subgraph IO-Expander
        TCA9554["TCA9554\n8-Bit-GPIO-Expander\n(Hintergrundbeleuchtung + Touch-Reset)"]
    end

    I80 -->|"16-Bit parallele Daten\n+ Steuersignale"| RM68120
    DMA -->|"Pixeldaten"| I80
    I2C -->|"Befehl/Status"| TCA9554
    I2C -->|"Touch-Koordinaten"| FT5x06
    TCA9554 -->|"GPIO: BL_EN"| RM68120
    TCA9554 -->|"GPIO: RST"| FT5x06
    TIMER -->|"lv_tick_inc()"| CPU
    CPU -->|"lv_task_handler()"| DMA
```

> **Wichtige Einschränkung**: Der TCA9554 IO-Expander **muss vor dem RM68120-Display und dem FT5x06-Touch-Controller initialisiert werden**, da die Signale für die Hintergrundbeleuchtung und den Touch-Reset über ihn geführt werden.

---

## 3. Softwarearchitektur

```mermaid
graph TD
    subgraph "Anwendungsschicht"
        APP["main/main.cpp\n(app_main)"]
        LVGL_SYS["esp3d_lvgl.cpp\n(LVGL-Task-Handler)"]
        UI["UIManager\n(esp3d_ui.cpp)"]
    end

    subgraph "BSP-Schicht  -  esp32s3_hmi43v3_bsp"
        BOARD_INIT["board_init()\nboard_init.c"]
        INIT_IO["init_io_expander()"]
        INIT_DISP["disp_rm68120_configure()"]
        INIT_TOUCH["init_touch_controller()"]
        INIT_LVGL["init_lvgl()"]
        CTRL_EVT["control_events_init()\ncontrol_types.c"]
        FLUSH_CB["lvgl_flush_cb()"]
        I80_CB["i80_flush_ready_cb()  [ISR]"]
        TOUCH_CB["touch_read_cb()"]
        TICK_CB["increase_lvgl_tick()"]
        EVT_STRUCT["control_event_t\ncontrol_event.h"]
    end

    subgraph "Hardware-Treiberschicht"
        RM68120_DRV["disp_rm68120\n(display_drivers_i80)"]
        FT5X06_DRV["touch_ft5x06\n(touch_drivers)"]
        TCA9554_DRV["io_tca9554\n(io_expander_drivers)"]
        BUS_I2C_DRV["bus_i2c\n(communication_bus_drivers)"]
    end

    subgraph "LVGL-Stack"
        LV_DISPLAY["lv_display_t"]
        LV_INDEV["lv_indev_t"]
        LV_TICK["lv_tick_inc()"]
        LV_EVENTS["lv_event_register_id()"]
    end

    subgraph "Querschnittsfunktionen"
        ACTIVITY["activity_manager\n(activity_manager)"]
        LOG["esp3d_log\n(logging_system)"]
        SNAPSHOT["esp3d_snapshot\n(optional)"]
    end

    APP --> BOARD_INIT
    BOARD_INIT --> INIT_IO
    BOARD_INIT --> INIT_DISP
    BOARD_INIT --> INIT_TOUCH
    BOARD_INIT --> INIT_LVGL
    BOARD_INIT --> CTRL_EVT

    INIT_IO --> BUS_I2C_DRV
    INIT_IO --> TCA9554_DRV
    INIT_DISP --> RM68120_DRV
    INIT_TOUCH --> FT5X06_DRV

    INIT_LVGL --> LV_DISPLAY
    INIT_LVGL --> LV_INDEV
    INIT_LVGL --> TICK_CB
    TICK_CB --> LV_TICK
    FLUSH_CB --> RM68120_DRV
    I80_CB --> LV_DISPLAY
    TOUCH_CB --> FT5X06_DRV
    TOUCH_CB --> ACTIVITY

    CTRL_EVT --> LV_EVENTS
    CTRL_EVT --> EVT_STRUCT

    LVGL_SYS --> LV_DISPLAY
    UI --> LV_DISPLAY
    UI --> LV_INDEV

    FLUSH_CB -.->|"optional"| SNAPSHOT
    LOG -.-> BOARD_INIT
```

---

## 4. Initialisierungsablauf

`board_init()` erzwingt eine strikte Reihenfolge. Jeder Schritt ist Voraussetzung für den nächsten:

```mermaid
sequenceDiagram
    participant APP as app_main
    participant BSP as board_init()
    participant ACT as activity_manager
    participant IO as init_io_expander()
    participant I2C as bus_i2c
    participant TCA as io_tca9554
    participant DISP as disp_rm68120_configure()
    participant TOUCH as init_touch_controller()
    participant FT5 as touch_ft5x06
    participant LVGL as init_lvgl()
    participant LV as LVGL-Stack

    APP->>BSP: board_init()
    BSP->>ACT: activity_manager_init()
    ACT-->>BSP: ESP_OK

    BSP->>IO: init_io_expander()
    IO->>I2C: bus_i2c_init(port, SDA, SCL, freq)
    I2C-->>IO: ESP_OK
    IO->>TCA: io_tca9554_configure(&default_config)
    Note over TCA: Setzt BL_EN-Ausgang auf HIGH,<br/>Touch-RST-Ausgang auf HIGH
    TCA-->>IO: ESP_OK
    IO-->>BSP: ESP_OK

    BSP->>DISP: disp_rm68120_configure(&config, i80_flush_ready_cb)
    Note over DISP: Erstellt I80-Bus,<br/>Panel-IO, RM68120-Panel,<br/>sendet Init-Sequenz
    DISP-->>BSP: ESP_OK (panel_handle intern gespeichert)

    BSP->>TOUCH: init_touch_controller()
    TOUCH->>FT5: touch_ft5x06_configure(&default_config)
    Note over FT5: Erkennt die I²C-Adresse,<br/>wendet die Swap-/Invert-Konfiguration an
    FT5-->>TOUCH: ESP_OK
    TOUCH-->>BSP: ESP_OK

    BSP->>LVGL: init_lvgl()
    LVGL->>LV: lv_init()
    LVGL->>LV: lv_display_create(W, H)
    LVGL->>LV: heap_caps_malloc(DMA) → buf1 [, buf2]
    LVGL->>LV: lv_display_set_buffers()
    LVGL->>LV: lv_display_set_flush_cb(lvgl_flush_cb)
    LVGL->>LV: esp_timer_create / start_periodic → increase_lvgl_tick
    LVGL->>LV: lv_indev_create() + set_read_cb(touch_read_cb)
    LV-->>LVGL: OK
    LVGL-->>BSP: ESP_OK

    BSP->>BSP: control_events_init()
    Note over BSP: Registriert benutzerdefinierte LVGL-Ereignis-IDs
    BSP-->>APP: ESP_OK
```

---

## 5. Komponentenreferenz

### 5.1 `board_init.c`

Hauptdatei: `boards/esp32s3_hmi43v3/components/bsp/board_init.c`

#### Öffentliche API

| Symbol | Signatur | Beschreibung |
|---|---|---|
| `board_init` | `esp_err_t board_init(void)` | Board-Initialisierung auf oberster Ebene. Gibt bei Erfolg `ESP_OK` zurück; ein Fehler in einem Teilschritt wird sofort weitergegeben (fail-fast). |
| `board_get_name` | `const char *board_get_name(void)` | Gibt `BOARD_NAME_STR` zurück (Konstante zur Compile-Zeit aus `board_config.h`). |
| `board_get_version` | `const char *board_get_version(void)` | Gibt `BOARD_VERSION_STR` zurück. |
| `get_lvgl_display` | `lv_display_t *get_lvgl_display(void)` | Zugriff auf den LVGL-Display-Handle (verwendet von `ESP3DXUi`). Gibt `NULL` zurück, wenn `ESP3D_DISPLAY_FEATURE` deaktiviert ist. |
| `get_lvgl_lock` | `_lock_t *get_lvgl_lock(void)` | Zugriff auf das LVGL-API-Mutex (verwendet von `ESP3DXUi`). Gibt `NULL` zurück, wenn das Display deaktiviert ist. |
| `get_touch_indev` | `lv_indev_t *get_touch_indev(void)` | Zugriff auf den Handle des Touch-Eingabegeräts (geschützt durch `ESP3D_TOUCH_FEATURE`). |

#### Private / statische Funktionen

| Symbol | Beschreibung |
|---|---|
| `i80_flush_ready_cb` | Beim RM68120-Treiber als ISR-Callback für den Abschluss der DMA-Übertragung registriert. Ruft `lv_display_flush_ready()` auf, um das LVGL-Rendering freizugeben. Wird im ISR-Kontext ausgeführt. |
| `lvgl_flush_cb` | LVGL-Flush-Callback. Schreibt optional Pixel in die Snapshot-Datei (`ESP3D_SNAPSHOT_FEATURE`), vertauscht optional die Bytes des RGB565-Puffers (`DISPLAY_SWAP_COLOR_FLAG`) und ruft anschließend `esp_lcd_panel_draw_bitmap()` auf. |
| `touch_read_cb` | Lese-Callback des LVGL-Eingabegeräts (Periode 10 ms). Liest `touch_ft5x06_data_t`, implementiert die Unterdrückung des Aufwachens (der erste Touch weckt den Bildschirm auf, wird aber nicht an LVGL weitergeleitet) und ruft `activity_process_event()` auf. |
| `increase_lvgl_tick` | Periodischer `esp_timer`-Callback. Ruft `lv_tick_inc(LVGL_TICK_PERIOD_MS)` auf, um die LVGL-interne Uhr weiterzuschalten. |
| `init_io_expander` | Initialisiert den gemeinsam genutzten I²C-Bus über `bus_i2c_init()` und konfiguriert anschließend den TCA9554. Muss der erste displaybezogene Aufruf sein. |
| `init_touch_controller` | Initialisiert den FT5x06 über den gemeinsam genutzten I²C-Bus (der bereits durch `init_io_expander` hochgefahren wurde). |
| `init_lvgl` | Reserviert DMA-fähige Pixel-Puffer, erstellt das LVGL-Display und das Touch-Indev und startet den periodischen Tick-Timer. |

#### Wichtige Variablen auf Dateiebene

| Variable | Typ | Zweck |
|---|---|---|
| `lvgl_api_lock` | `_lock_t` | Gegenseitiger Ausschluss für alle `lv_*`-API-Aufrufe, die außerhalb des LVGL-Tasks stammen |
| `lvgl_display` | `lv_display_t *` | LVGL-Display-Objekt, das das RM68120-Panel umhüllt |
| `lvgl_buf1` / `lvgl_buf2` | `lv_color16_t *` | DMA-fähige Pixel-Puffer (aus `MALLOC_CAP_DMA` reserviert) |
| `lvgl_tick_timer` | `esp_timer_handle_t` | Periodischer Timer mit hoher Auflösung, der `lv_tick_inc()` antreibt |
| `touch_indev` | `lv_indev_t *` | LVGL-Zeigereingabegerät auf Basis des FT5x06 |

---

### 5.2 `control_event.h`

Datei: `boards/esp32s3_hmi43v3/components/bsp/control_event.h`

Definiert die einheitliche Event-Nutzlast, die von jedem Bedienelement (Touch, Encoder, Schalter, Potentiometer) übertragen wird, wenn sie als LVGL-Custom-Event weitergeleitet wird.

```c
typedef struct {
    lv_indev_t        *indev;           // originating LVGL input device
    uint32_t           btn_id;          // button / control identifier
    lv_indev_type_t    type;            // LVGL indev type (pointer, encoder, …)
    control_family_t   family_id;       // logical grouping (switch, encoder, …)
    int32_t            steps;           // signed encoder step count
    uint32_t           press_duration;  // hold duration in milliseconds
} control_event_t;
```

Diese Struct wird in `lv_event_send()`-Aufrufen in der gesamten UI-Schicht als `event_data` übergeben. Die UI-Ansichten rufen sie mit:

```c
control_event_t *evt = (control_event_t *)lv_event_get_param(e);
```

Siehe [`pibot_pendant_v1_0_bsp.md`](pibot_pendant_v1_0_bsp.md) für das vollständige Design der Steuerungsreihe — das BSP des Handbediengeräts verwendet dasselbe `control_event_t`-Muster mit zusätzlichen physischen Eingabetypen (Encoder, Potentiometer, Schalter).

---

### 5.3 `control_types.c`

Datei: `boards/esp32s3_hmi43v3/components/bsp/control_types.c`

Registriert drei benutzerdefinierte LVGL-Event-IDs, nachdem `lv_init()` ausgeführt wurde:

| Globale Variable | Registriertes Event |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | Ein physischer Schalter wurde gedrückt |
| `LV_EVENT_SWITCH_RELEASED` | Ein physischer Schalter wurde losgelassen |
| `LV_EVENT_POTENTIOMETER_CHANGED` | Der Potentiometerwert hat sich geändert |

```c
void control_events_init(void);   // called by board_init() after init_lvgl()
```

Alle drei Variablen werden zur Compile-Zeit auf `LV_EVENT_ALL` initialisiert und erhalten zur Laufzeit eindeutige IDs durch `lv_event_register_id()`.

> **LVGL-Thread-Regel**: `control_events_init()` muss strikt nach `lv_init()` und bevor eine Ansicht der Benutzeroberfläche diese Ereignisse registriert, aus dem LVGL-Task (Core 1) aufgerufen werden.

---

## 6. LVGL-Integration

```mermaid
graph LR
    subgraph "LVGL-Task  (Kern 1)"
        TH["lv_task_handler()"]
        RENDER["Render-Engine\n(lv_draw_sw)"]
        FLUSH["lvgl_flush_cb()"]
        INDEV["touch_read_cb()\n(10-ms-Timer)"]
    end

    subgraph "ISR-/Timer-Kontext"
        TICK["increase_lvgl_tick()\n(esp_timer periodisch)"]
        I80ISR["i80_flush_ready_cb()\n(ISR bei abgeschlossenem I80-DMA)"]
    end

    subgraph "Hardware"
        DMA_BUF["DMA-Puffer\nbuf1 [+ buf2]"]
        PANEL["RM68120\npanel_draw_bitmap()"]
        TOUCH_HW["FT5x06\ntouch_ft5x06_read()"]
    end

    TH --> RENDER
    RENDER --> DMA_BUF
    DMA_BUF --> FLUSH
    FLUSH --> PANEL
    PANEL -->|"ISR bei DMA-Abschluss"| I80ISR
    I80ISR -->|"lv_display_flush_ready()"| TH
    TICK -->|"lv_tick_inc()"| TH
    INDEV --> TOUCH_HW
    INDEV --> TH
```

**Doppel-Puffer-Modus** (`DISPLAY_USE_DOUBLE_BUFFER_FLAG`): Wenn aktiviert, wird ein zweiter DMA-Puffer zugewiesen, damit LVGL den nächsten Frame vorbereiten kann, während der vorherige über den I80-Bus übertragen wird; dadurch entfällt die Verzögerung beim Flush.

**Byte-Swap der Farben** (`DISPLAY_SWAP_COLOR_FLAG`): Einige RM68120-Panel-Varianten erwarten RGB565-Bytes in vertauschter Reihenfolge. Ist das Flag gesetzt, wird `lv_draw_sw_rgb565_swap()` innerhalb von `lvgl_flush_cb()` vor `esp_lcd_panel_draw_bitmap()` aufgerufen. Dies wird in Software ausgeführt und kostet etwas CPU-Zeit, proportional zur Größe des geänderten Bildbereichs.

**Tick-Genauigkeit**: `increase_lvgl_tick` wird über `esp_timer` ausgelöst (Hardware-Timer, nicht FreeRTOS-Tick) und liefert eine Genauigkeit unterhalb einer Millisekunde für die LVGL-Animationszeiten, unabhängig von der FreeRTOS-Tickrate.

---

## 7. Bildschirm-Pipeline

```mermaid
flowchart LR
    A["LVGL rendert\nPixel → buf1"] --> B{Snapshot\nläuft?}
    B -->|"ja (ESP3D_SNAPSHOT_FEATURE)"| C["Kacheln schreiben nach\ng_snapshot.file\nin 120-Byte-Blöcken"]
    B -->|"nein"| D{Farben tauschen?}
    C --> D
    D -->|"ja (DISPLAY_SWAP_COLOR_FLAG)"| E["lv_draw_sw_rgb565_swap()"]
    D -->|"nein"| F["esp_lcd_panel_draw_bitmap()"]
    E --> F
    F -->|"I80 parallel\n16-Bit-Bus"| G["RM68120\nDisplay-Controller"]
    G -->|"ISR bei DMA-Ende"| H["i80_flush_ready_cb()"]
    H -->|"lv_display_flush_ready()"| I["LVGL entblockiert\nden nächsten Frame"]
```

Der RM68120-Treiber (`display_drivers_i80` → `disp_rm68120`) übernimmt:
- Erstellung des I80-Busses mit `esp_lcd_new_i80_bus()`
- Panel-IO-Handle mit `esp_lcd_new_panel_io_i80()`
- Initialisierungssequenz des Panels: SLEEP OUT → MADCTL → COLMOD → DISPLAY ON
- Der interne ISR `disp_rm68120_notify_flush_ready`, der das vom BSP bereitgestellte `i80_flush_ready_cb` aufruft

Siehe [`display_drivers_i80.md`](display_drivers_i80.md) für die vollständige Treiberreferenz.

---

## 8. Touch-Pipeline

```mermaid
flowchart TD
    A["FT5x06 HW\n(kapazitiver Sensor)"] -->|"I²C lesen"| B["touch_ft5x06_read()\n→ touch_ft5x06_data_t"]
    B --> C["touch_read_cb()\n(LVGL indev, 10 ms)"]
    C --> D{Erster Druck\nin dieser Sitzung?}
    D -->|"ja"| E["activity_process_event()"]
    E --> F{Bildschirm war\nim Ruhezustand?}
    F -->|"ja → aufwachen"| G["touch_consumed_for_wakeup = true setzen\nWeitergeben: LV_INDEV_STATE_RELEASED"]
    F -->|"nein → bereits wach"| H["touch_consumed_for_wakeup = false setzen\nWeitergeben: LV_INDEV_STATE_PRESSED (x,y)"]
    D -->|"Fortsetzungsdruck"| I{Wake-up-Zyklus\naktiv?}
    I -->|"ja"| J["Weitergabe: LV_INDEV_STATE_RELEASED\n(unterdrücken)"]
    I -->|"nein"| K["Weitergabe: LV_INDEV_STATE_PRESSED (x,y)"]
    C --> L{Release\nerkannt?}
    L -->|"ja + Aufwachzyklus"| M["Flag löschen\nRelease-Ereignis unterdrücken"]
    L -->|"ja + normal"| N["activity_process_event()\nWeitergabe: LV_INDEV_STATE_RELEASED"]
```

**Die Unterdrückung beim Aufwachen** wird mit zwei statischen Booleans implementiert:
- `last_pressed_state` — verfolgt den vorherigen Touch-Zustand, um Flanken zu erkennen
- `touch_consumed_for_wakeup` — wenn `true`, werden sowohl der Druck als auch das zugehörige Loslassen unterdrückt, sodass sie LVGL nicht erreichen

Dadurch wird sichergestellt, dass beim Aufwachen des Bildschirms kein versehentlicher Tipp in der Benutzeroberfläche ausgelöst wird.

Die Treiberkonfiguration des FT5x06 (`touch_ft5x06_config_t`) unterstützt:
- Bis zu 3 potenzielle I²C-Adressen (automatische Erkennung bei der Initialisierung)
- Koordinatenvertauschung (`swap_xy`) und Koordinatenspiegelung (`invert_x`, `invert_y`) für gedreht montierte Panels
- Optionale GPIO-Pins für Hardware-Reset (`rst_pin`) und Interrupt (`int_pin`)
- Konfigurierbarer Koordinatenbereich (`x_max`, `y_max`; 0 = vom Gerät lesen)

Siehe [`touch_drivers.md`](touch_drivers.md) für die vollständige Treiber-API.

---

## 9. System für Steuerungsereignisse

Das HMI43V3-BSP registriert drei benutzerdefinierte LVGL-Ereignisse für physische Bedienelemente. Die Ereignis-Nutzlast (`control_event_t`) enthält alle Informationen, die die UI-Ansichten benötigen, ohne dass diese die zugrunde liegende Hardware kennen müssen.

```mermaid
graph TD
    CE["control_events_init()"] -->|"lv_event_register_id()"| E1["LV_EVENT_SWITCH_PRESSED"]
    CE -->|"lv_event_register_id()"| E2["LV_EVENT_SWITCH_RELEASED"]
    CE -->|"lv_event_register_id()"| E3["LV_EVENT_POTENTIOMETER_CHANGED"]

    E1 -->|"lv_event_send(obj, event, &evt)"| UI["UI-Bildschirm\nEvent-Handler"]
    E2 --> UI
    E3 --> UI

    subgraph "Nutzlast von control_event_t"
        P1["indev → Ursprungselement lv_indev_t*"]
        P2["btn_id → Steuerungskennung"]
        P3["type → lv_indev_type_t"]
        P4["family_id → control_family_t"]
        P5["Schritte → vorzeichenbehaftetes Encoder-Delta"]
        P6["press_duration → ms gedrückt"]
    end

    UI --> P1
    UI --> P2
    UI --> P3
    UI --> P4
    UI --> P5
    UI --> P6
```

**Zeitpunkt der Registrierung**: Die IDs werden zur Laufzeit von `lv_event_register_id()` in `control_events_init()` vergeben, das von `board_init()` aufgerufen wird, nachdem `init_lvgl()` abgeschlossen ist. Die drei globalen Variablen (`LV_EVENT_SWITCH_PRESSED`, `LV_EVENT_SWITCH_RELEASED`, `LV_EVENT_POTENTIOMETER_CHANGED`) enthalten die vergebenen numerischen Codes und können nach der Rückkehr von `board_init()` aus beliebigen Tasks verwendet werden.

---

## 10. Snapshot-Funktion

Wenn `ESP3D_SNAPSHOT_FEATURE` definiert ist, erfasst `lvgl_flush_cb()` jede gerenderte Kachel in einem offenen Datei-Handle, bevor die Pixel an das Display gesendet werden. Der Snapshot sammelt mehrere Flush-Aufrufe, bis der vollständige logische Frame erfasst wurde.

**Ablauf der Erfassung** (innerhalb von `lvgl_flush_cb`, geschützt durch `ESP3D_SNAPSHOT_FEATURE`):

1. `g_snapshot.ongoing` prüfen (nicht-atomarer Lesezugriff — sicher, weil hier nur der LVGL-Task es schreibt).
2. `g_snapshot.mutex` übernehmen (nicht blockierendes `xSemaphoreTake(... , 0)`) — die Kachel überspringen, wenn der Mutex belegt ist, anstatt die Render-Pipeline zu blockieren.
3. Pixel in Blöcken von `CHUNK_SIZE = 120` Bytes mit `fwrite()` schreiben, um einen großen Stackverbrauch zu vermeiden.
4. `g_snapshot.captured_pixels` hochzählen; wenn `>= g_snapshot.expected_pixels`, `g_snapshot.ongoing` zurücksetzen.
5. Bei einem `fwrite`-Fehler: `g_snapshot.error = true` setzen, `ongoing` zurücksetzen und stoppen.

Dies bindet sich in die höherwertige Snapshot-API ein, die in ``lvgl_system.md`` dokumentiert ist.

---

## 11. Build-System

Modul: `esp32s3_hmi43v3_build`
Pfad: `boards/esp32s3_hmi43v3/build_scripts/`

```mermaid
flowchart TD
    A["build_one.py\nmain()"] --> B["check_variant()\ncommon.py"]
    B --> C["make_variant_args(*on_flags)\nvariants.py"]
    C -->|"CMake -D Argumentliste"| D["build_variant(config)\ncommon.py"]
    D --> E{"--clean\nFlag?"}
    E -->|"ja"| F["clean_build_dir()\n+ Installationsverzeichnis"]
    E -->|"nein"| G["generate_resources()\nui_resources-Partition"]
    G --> H["run_cmake_build()\nidf.py -B build_dir"]
    H --> I["_show_size_report()"]
    I --> J["copy_factory_artifacts()"]
    J --> K["_copy_ui_resources_bin()"]
    K --> L["_package_user_resources_kit()"]
    L --> M["generate_flash_map()"]
```

**`make_variant_args()`** (`variants.py`): beginnt bei `DEFAULT_OFF_CMAKE_ARGS` (alle Funktionen aus) und aktiviert nur die übergebenen Flags, wodurch eine deterministische CMake-Argumentliste entsteht. Dies steuert, welche Funktionen kompiliert werden (WiFi, BT, WebUI, Transportauswahl usw.).

**Schritte der Build-Pipeline**:
1. Die Binärpartition `ui_resources` (Symbole, Schriftarten, Design-Paletten) vor jeder Kompilierung erzeugen.
2. `idf.py` über CMake im boardspezifischen Build-Verzeichnis ausführen.
3. Einen Größenbericht ausgeben, um Regressionen beim Speicherverbrauch früh zu erkennen.
4. Die Artefakte der Factory-App in das Installationsverzeichnis kopieren.
5. Die Datei `ui_resources.bin` in den Installer kopieren.
6. Das Paket `ui_resources_kit/` für SD-Karten-Updates durch Endbenutzer erstellen (nicht kritisch, wenn es fehlschlägt).
7. Die Flash-Adresszuordnung schreiben.

Siehe [`docs/guides/board_build_guidelines.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) für den vollständigen boardübergreifenden Build-Workflow und [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) für das Format der Partition `ui_resources`.

---

## 12. Factory-Anwendung

Modul: `esp32s3_hmi43v3_factory_app`
Pfad: `boards/esp32s3_hmi43v3/Factory/`

Die Factory-Anwendung ist ein eigenständiges ESP-IDF-Projekt, das für das Flashen in der Produktion und die Board-Validierung verwendet wird. Sie verwendet **nicht** LVGL — sie steuert den RM68120 direkt mit einem minimalen Framebuffer-Stack, um die Binärdatei klein zu halten und sie vollständig unabhängig von der Haupt-Firmware zu machen.

```mermaid
graph TD
    subgraph "Factory-App  -  esp32s3_hmi43v3/Factory/"
        MAIN["main.c  ·  app_main()"]

        subgraph "Display"
            RM_FAC["rm68120.c\nrm68120_flush_ready_cb()\n(IRAM_ATTR ISR → Semaphore)"]
            GFX["gfx.c\ngfx_init / gfx_flush\ngfx_draw_string / gfx_fill_rect\ngfx_snapshot_begin/end"]
        end

        subgraph "Eingabe"
            TOUCH_FAC["touch.c\ntouch_init / touch_read"]
            BUTTONS["buttons.c\nbuttons_init\nbutton_is_pressed\nbutton_wait_press"]
            ENCODER["encoder.c\nencoder_init / encoder_read"]
            BUZZER["buzzer.c\nbuzzer_init\nbuzzer_beep_short"]
        end

        subgraph "Speicher"
            SDCARD["sdcard.c\nsdcard_mount / unmount"]
        end

        subgraph "Wiederherstellungsaktionen"
            BOOT["action_boot_partition()\nOTA-Slot auswählen"]
            SD_UPD["action_sd_update()\nFirmware von SD flashen"]
            SD_RES["action_sd_update_res()\nui_resources von der SD-Karte flashen"]
            RESTORE["restore_otadata_from_backup()"]
        end

        subgraph "Menü-UI (Framebuffer)"
            MENU["draw_menu / draw_menu_item\ndraw_header / draw_footer_zone\ndraw_progress / draw_result"]
        end
    end

    subgraph "Flash-Tools"
        FLASH_ALL["tools/flash_all.py"]
        FLASH_FAC["tools/flash_factory.py"]
    end

    MAIN --> RM_FAC
    MAIN --> GFX
    MAIN --> TOUCH_FAC
    MAIN --> BUTTONS
    MAIN --> ENCODER
    MAIN --> BUZZER
    MAIN --> SDCARD
    MAIN --> MENU
    MENU --> BOOT
    MENU --> SD_UPD
    MENU --> SD_RES
    MENU --> RESTORE

    FLASH_ALL -->|"esptool"| MAIN
    FLASH_FAC -->|"esptool"| MAIN
```

**Hauptunterschied zum Haupt-BSP**: Der werkseitige `rm68120_flush_ready_cb` ist `IRAM_ATTR` und posted aus dem ISR-Kontext heraus auf ein FreeRTOS-Semaphore (`xSemaphoreGiveFromISR` + `portYIELD_FROM_ISR`). Dieses synchrone Warten auf ein Semaphore ist für die Factory-App mit einem einzigen Zweck angemessen, aber inkompatibel mit der LVGL-Async-Pipeline, die in der Haupt-Firmware verwendet wird.

Siehe [`docs/Factory/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/) für Details zur Architektur der Factory-App, die für alle Boards gelten.

---

## 13. Abhängigkeiten

```mermaid
graph LR
    BSP["esp32s3_hmi43v3_bsp"] --> D1["display_drivers_i80\ndisp_rm68120"]
    BSP --> D2["touch_drivers\ntouch_ft5x06"]
    BSP --> D3["io_expander_drivers\nio_tca9554"]
    BSP --> D4["communication_bus_drivers\nbus_i2c"]
    BSP --> D5["activity_manager"]
    BSP --> D6["logging_system\nesp3d_log"]
    BSP --> D7["lvgl_object_core"]
    BSP --> D8["lvgl_display"]
    BSP --> D9["input_device\nlv_indev"]
    BSP --> D10["lvgl_event_system"]
    BSP -.->|"optional"| D11["esp3d_snapshot\n(ESP3D_SNAPSHOT_FEATURE)"]
```

| Abhängigkeit | Rolle in diesem BSP |
|---|---|
| [`display_drivers_i80`](display_drivers_i80.md) | RM68120-Panel-Treiber über den I80-Bus; stellt `disp_rm68120_configure()`, `disp_rm68120_get_panel_handle()` und den internen Flush-ready-ISR-Hook bereit |
| [`touch_drivers`](touch_drivers.md) | FT5x06 kapazitive Touch; stellt `touch_ft5x06_configure()` und `touch_ft5x06_read()` bereit |
| [`io_expander_drivers`](io_expanders.md) | TCA9554 8-Bit-IO-Expander; stellt `io_tca9554_configure()` für Backlight-Enable und Touch-Reset-GPIO bereit |
| [`communication_bus_drivers`](bus_drivers.md) | Helfer für den gemeinsamen I²C-Bus; `bus_i2c_init()` ist idempotent und kann einmal für den gemeinsamen Bus aufgerufen werden |
| [`activity_manager`](esp3d_activity_manager.md) | Logik für Bildschirm-Idle/Aufwachen; wird in `board_init()` (Init) und `touch_read_cb()` (Ereignis) aufgerufen |
| [`logging_system`](esp3d_log.md) | `esp3d_log` / `esp3d_log_e`-Makros in der gesamten Init und in den Callbacks |
| LVGL-Kern | `lv_display_t`, `lv_indev_t`, `lv_event_register_id()`, `lv_tick_inc()` — siehe ``lvgl_object_core``, ``lvgl_display``, [`input_device`](physical_input.md) |
| ``lvgl_system`` | Integration der Snapshot-Funktion (`g_snapshot`, `esp3d_snapshot.h`) |

**Schwester-BSPs mit derselben I80-Schnittstelle** (zur Querverweisung):
- [`esp32s3_zx3d50ce02s_usrc_4832_bsp.md`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) — ST7796 über I80, gleiches Muster wie `i80_flush_ready_cb`
- [`esp32s3_bzm_tft35_gt911_bsp.md`](esp32s3_bzm_tft35_gt911_bsp.md) — ST7796 über SPI mit GT911-Touch

**Boards mit RGB-Parallelbus** (andere Displayarchitektur):
- [`esp32s3_8048s043c`](bsp.md), [`esp32s3_8048s050c`](bsp.md), [`esp32s3_8048s070c`](bsp.md) — verwenden `disp_on_vsync_event` anstelle von `i80_flush_ready_cb`

---

## 14. Konfigurationskonstanten (Kurzübersicht)

Alle board-spezifischen Konstanten sind in `board_config.h` und `tasks_def.h` definiert. Die folgende Tabelle listet jedes Symbol auf, das in `board_init.c` referenziert wird:

| Konstante | Verwendet in | Bedeutung |
|---|---|---|
| `BOARD_NAME_STR` | `board_init`, `board_get_name` | Für Menschen lesbare Boardname-Zeichenkette |
| `BOARD_VERSION_STR` | `board_init`, `board_get_version` | Zeichenkette mit der Hardware-Revision |
| `DISPLAY_WIDTH_PX` | `init_lvgl` | Logische Displaybreite in Pixel |
| `DISPLAY_HEIGHT_PX` | `init_lvgl` | Logische Displayhöhe in Pixel |
| `DISP_BUF_SIZE_BYTES` | `init_lvgl` | Bytegröße jedes DMA-Zeichenpuffers |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | `init_lvgl` | `1` = `buf2` zuweisen, um mit doppeltem Puffer zu rendern |
| `DISPLAY_SWAP_COLOR_FLAG` | `lvgl_flush_cb` | `1` = RGB565-Byte-Reihenfolge vor dem Schreiben ins Panel tauschen |
| `LVGL_TICK_PERIOD_MS` | `init_lvgl`, `increase_lvgl_tick` | Periode für die Erhöhung des LVGL-Ticks in Millisekunden |
| `TOUCH_I2C_PORT_IDX` | `init_io_expander` | ESP-IDF-I²C-Portnummer für den gemeinsamen Bus |
| `TOUCH_I2C_SDA_PIN` | `init_io_expander` | GPIO-Nummer für I²C SDA |
| `TOUCH_I2C_SCL_PIN` | `init_io_expander` | GPIO-Nummer für I²C SCL |
| `TOUCH_I2C_FREQ_HZ` | `init_io_expander` | I²C-Taktfrequenz in Hz |

### Feature-Flags zur Compile-Zeit

| Flag | Wirkung bei Definition |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | Aktiviert IO-Expander + Display + Touch + LVGL-Initialisierung in `board_init()` |
| `ESP3D_TOUCH_FEATURE` | Aktiviert `init_touch_controller()` und die `lv_indev_t`-Registrierung in `init_lvgl()` |
| `ESP3D_SNAPSHOT_FEATURE` | Aktiviert den Pixel-Capture-Pfad innerhalb von `lvgl_flush_cb()` |

---

*Zur allgemeinen Architektur der Display-Treiber (SPI vs. I80 vs. RGB-parallel) siehe [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md). Zu den Speicherbeschränkungen, die für die Dimensionierung der DMA-Puffer relevant sind, siehe [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).*

---

## a14: `lv_conf.h` für LVGL 9.6

`components/bsp/lv_conf.h` wurde aus der LVGL-9.6.0-Vorlage (`Configuration file for v9.6.0`) neu erzeugt, und die sdkconfig-Dateien setzen `CONFIG_LV_CONF_SKIP=n`, sodass diese Datei tatsächlich verwendet wird (siehe [Board_Support_Packages.md](Board_Support_Packages.md)). Die Projektwerte bleiben erhalten (`LV_MEM_SIZE` 48 KB, Monitorpositionen), `LV_USE_COLOR_FILTER` ist 0 (Farbfilter werden nicht verwendet: das Feedback bei gedrücktem Zustand ist ein dunklerer lokaler Stil, siehe [ui_components.md](ui_components.md)). `LV_COLOR_DEPTH` wird in der Datei nicht mehr gesetzt: LVGL übernimmt `CONFIG_LV_COLOR_DEPTH`, standardmäßig 16.
