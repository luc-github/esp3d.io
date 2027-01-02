---
title: "ESP32S3 8048 Touch LCD 7 — Board Support Package (BSP)"
---

# ESP32S3 8048 Touch LCD 7 — Board Support Package (BSP)

Das Modul `esp32s3_8048_touch_lcd_7_bsp` ist die Hardware-Abstraktionsschicht für das Board **ESP32-S3 8048 Touch LCD 7"** — ein 7-Zoll-Board mit einem kapazitiven Touch-Display mit 800 × 480 Pixeln, das von einem ST7262-kompatiblen Controller über eine 16-Bit-RGB-Parallelschnittstelle angesteuert wird. Es initialisiert jede Hardware-Peripheriekomponente, die die Firmware des CNC-Handbediengeräts benötigt, bindet LVGL an das RGB-Panel und den GT911-Touch-Controller an, verwaltet den CH422G-I²C-IO-Expander, der die Chip-Select-Leitung der SD-Karte bereitstellt, implementiert einen Patch zur Drosselung des Pixelclocks für einen sicheren Dateisystemzugriff und registriert boardspezifische benutzerdefinierte LVGL-Control-Events, die von der UI-Schicht verwendet werden.

Dieses Board unterscheidet sich von seinen 4,3-Zoll- und 5-Zoll-Geschwistern durch sein **7-Zoll-Display-Panel**, seinen **CH422G-IO-Expander für die CS-Weiterleitung der SD-Karte** (kein direkter GPIO verfügbar) und den gemeinsamen I²C-Bus, über den sowohl Touch- als auch Expander-Daten laufen. Das übergeordnete Board-Modul ist in [esp32s3_8048_touch_lcd_7](esp32s3_8048_touch_lcd_7.md) dokumentiert.

---

## Inhaltsverzeichnis

1. [Modulübersicht](#1-modulübersicht)
2. [Hardware-Spezifikationen](#2-hardware-spezifikationen)
3. [Architektur](#3-architektur)
4. [Komponentenaufschlüsselung](#4-aufschlüsselung-der-komponenten)
   - [board_init.c](#41-board_initc)
   - [control_event.h](#42-control_eventh)
   - [control_types.c](#43-control_typesc)
   - [Konfigurations-Header](#44-konfigurations-header)
5. [Initialisierungsablauf](#5-initialisierungsablauf)
6. [Anzeigesubsystem](#6-anzeigesubsystem)
   - [RGB-Parallel-Pipeline](#61-rgb-parallel-pipeline)
   - [VSYNC-Synchronisierung](#62-vsync-synchronisierung)
   - [LVGL-Draw-Puffer](#63-lvgl-zeichenpuffer)
   - [Snapshot-Unterstützung](#64-snapshot-unterstützung)
7. [Touch-Subsystem](#7-touch-subsystem)
   - [GT911-Konfiguration](#71-gt911-konfiguration)
   - [Touch-Callback und Activity-Manager](#72-touch-callback-und-activity-manager)
8. [Integration von SD-Karte und IO-Expander](#8-integration-der-sd-karte-und-des-io-expanders)
9. [Patch für den Dateisystemzugriff und den Pixelclock](#9-patch-für-den-pixel-takt-beim-dateisystemzugriff)
10. [Benutzerdefinierte Control-Events](#10-benutzerdefinierte-steuerungseignisse)
11. [Öffentliche API](#11-öffentliche-api)
12. [Compile-Time-Feature-Flags](#12-feature-flags-zur-kompilierzeit)
13. [Verwandte Module und Referenzen](#13-verwandte-module-und-referenzen)

---

## 1. Modulübersicht

| Element | Wert |
|------|-------|
| **Board-Name** | `ESP32S3-8048-TOUCH-LCD-7` |
| **MCU** | ESP32-S3 |
| **Display** | ST7262, 16-Bit-RGB565-Parallel, 800 × 480 px, 7 Zoll |
| **Touch** | Goodix GT911, kapazitiv, I²C |
| **IO-Expander** | CH422G (I²C, gemeinsamer Bus mit Touch) — SD-Karten-CS |
| **Speicher** | SD-Karte über SPI2_HOST, CS über CH422G EXIO3 aktiviert |
| **Physische Bedienelemente** | Keine (Encoder, Tasten, Schalter und Potentiometer sind NC) |
| **Quellverzeichnis** | `boards/esp32s3_8048_touch_lcd_7/components/bsp/` |
| **Wichtige Quelldateien** | `board_init.c`, `control_types.c` |
| **Wichtige Header-Dateien** | `board_init.h`, `board_config.h`, `control_event.h`, `control_types.h`, `tasks_def.h`, `disp_st7262_def.h`, `touch_gt911_def.h`, `disp_backlight_def.h` |

Das BSP ist die **einzige** Stelle in der Firmware, an der die Hardware-I/O-Details für dieses Board liegen. Der Rest der Firmware (UI, GCode-Host, Kommunikations-Transporte) ist hardwareagnostisch und spricht das Board ausschließlich über die öffentliche API an, die `board_init.h` bereitstellt, sowie über die von diesem Modul zurückgegebenen LVGL-Handles.

---

## 2. Hardware-Spezifikationen

### Display

| Parameter | Wert |
|-----------|-------|
| Controller | ST7262 (RGB-Parallel) |
| Schnittstelle | 16-Bit-RGB565-Parallel (kein SPI) |
| Physische Größe | 7 Zoll |
| Auflösung | 800 × 480 px |
| Pixelclock (normal) | `DISPLAY_PCLK_FREQ_HZ` (definiert in `board_config.h`) |
| Pixelclock (FS-Zugriff) | `DISPLAY_PATCH_FS_FREQ_HZ` (reduziert für SD-/Flash-Sicherheit) |
| Farbformat | RGB565 |
| Bytetausch | Gesteuert durch `DISPLAY_SWAP_COLOR_FLAG` |
| Speicherort des Framebuffers | PSRAM (`fb_in_psram = true`) |
| LVGL-Draw-Puffer | Einzel oder doppelt, alloziert in SPIRAM (`MALLOC_CAP_SPIRAM`) |
| LVGL-Render-Modus | `LV_DISPLAY_RENDER_MODE_PARTIAL` |

### Hintergrundbeleuchtung

| Parameter | Wert |
|-----------|-------|
| Steuerung | PWM (LEDC) |
| Standardpegel | `BACKLIGHT_DEFAULT_LEVEL_PCT` (definiert in `board_config.h`) |

### Touch-Controller

| Parameter | Wert |
|-----------|-------|
| Controller | GT911 (kapazitiv) |
| Schnittstelle | I²C |
| Gemeinsamer Bus | Ja — derselbe I²C-Bus wie der CH422G-Expander |
| Leseintervall | 10 ms (Periode des LVGL-Indev-Timers) |
| Koordinatenzuordnung | `raw_x × DISPLAY_WIDTH_PX / gt911_get_x_max()` |

### IO-Expander (CH422G)

| Parameter | Wert |
|-----------|-------|
| Schnittstelle | I²C (geteilt mit GT911) |
| Zweck | Leitet das CS der SD-Karte (EXIO3) weiter — kein direkter GPIO verfügbar |
| Anfangs-Ausgangspegel | `0x2E & ~(1<<3)` = `0x26` — EXIO3 LOW, CS aktiv |
| CS-Umschaltung erforderlich | Nein — SPI2_HOST bedient nur die SD-Karte |

### SD-Karte

| Parameter | Wert |
|-----------|-------|
| SPI-Host | SPI2_HOST |
| CS-Signal | CH422G EXIO3 (active-low, einmalig bei der Initialisierung aktiviert) |
| CLK / MOSI / MISO | Direkter GPIO (definiert in `board_config.h`) |

### Physische Bedienelemente

Alle GPIOs der physischen Bedienelemente sind auf `GPIO_NUM_NC` gesetzt. Dieses Board hat keine physischen Tasten, keinen Encoder, keinen Schalter, keinen Summer und kein Potentiometer. Das Control-Events-Framework wird beibehalten, damit die höheren UI-Schichten (die über alle Boards geteilt werden) ohne Änderungen kompilieren und arbeiten.

---

## 3. Architektur

### Zusammenhänge der Module auf hoher Ebene

```mermaid
graph TD
    subgraph BSP["esp32s3_8048_touch_lcd_7_bsp"]
        BI[board_init.c]
        CT[control_types.c]
        CE[control_event.h]
    end

    subgraph HW_Drivers["Hardware_Peripheral_Drivers"]
        D_ST["disp_st7262\n(RGB-Panel-Treiber)"]
        D_BL["disp_backlight\n(PWM-Hintergrundbeleuchtung)"]
        T_GT["touch_gt911\n(I2C-Touch)"]
        B_I2C["bus_i2c\n(gemeinsamer I2C-Bus)"]
        IO_CH["io_ch422g\n(I2C-IO-Expander)"]
    end

    subgraph Platform["ESP-IDF / FreeRTOS"]
        LCD["esp_lcd_rgb_panel"]
        TIMER["esp_timer"]
        LEDC["LEDC / PWM"]
        I2C["I2C-Treiber"]
        SPIRAM["heap_caps (SPIRAM)"]
    end

    subgraph Framework["Core_Platform"]
        AM["activity_manager"]
        LOG["esp3d_log"]
        SNAP["esp3d_snapshot (optional)"]
    end

    subgraph UI["UI_Framework"]
        LVGL["LVGL"]
        UIManager["UIManager / tft_ui_task"]
    end

    BI -->|konfiguriert| D_ST
    BI -->|konfiguriert| D_BL
    BI -->|verwendet| B_I2C
    BI -->|konfiguriert| IO_CH
    BI -->|konfiguriert| T_GT
    BI -->|registriert VSYNC-Callback| LCD
    BI -->|erstellt Tick-Timer| TIMER
    BI -->|allokiert Puffer aus| SPIRAM
    BI -->|ruft auf| AM
    BI -->|protokolliert über| LOG
    BI -->|Snapshot-Hook in flush| SNAP

    D_ST --> LCD
    D_BL --> LEDC
    T_GT --> I2C
    IO_CH --> I2C
    B_I2C --> I2C

    BI -->|erstellt lv_display_t| LVGL
    BI -->|erstellt lv_indev_t| LVGL
    CT -->|registriert benutzerdefinierte Ereignisse| LVGL
    UIManager -->|sperrt, ruft lv_timer_handler auf| LVGL
    UIManager -->|ruft board_init auf| BI
```

### Interner BSP-Datenfluss

```mermaid
graph LR
    subgraph ISR["ISR-Kontext (VSYNC)"]
        VSYNC_ISR[disp_on_vsync_event]
    end
    subgraph LVGL_Task["LVGL-Task - Kern 1"]
        FLUSH[lvgl_flush_cb]
        TICK[increase_lvgl_tick]
        TOUCH[touch_read_cb]
    end
    subgraph Semaphores
        SEM_GUI[sem_gui_ready]
        SEM_VSYNC[sem_vsync_end]
    end

    VSYNC_ISR -- "sem_gui_ready nehmen\nsem_vsync_end geben" --> SEM_VSYNC
    FLUSH -- "sem_gui_ready geben" --> SEM_GUI
    FLUSH -- "auf sem_vsync_end warten" --> SEM_VSYNC
    FLUSH -- "esp_lcd_panel_draw_bitmap" --> PANEL[RGB-Panel-DMA]
    TICK -- "lv_tick_inc alle LVGL_TICK_PERIOD_MS" --> LVGL_CORE[LVGL-Kern-Timer]
    TOUCH -- "touch_gt911_read" --> GT911[GT911-Treiber]
    TOUCH -- "activity_process_event" --> AM_TOUCH[activity_manager]
```

---

## 4. Aufschlüsselung der Komponenten

### 4.1 `board_init.c`

Die zentrale Initialisierungs-Quelldatei. Sie enthält alle internen Zustandsvariablen und alle Callback-Funktionen, die zum Ansteuern von LVGL auf diesem Board erforderlich sind.

#### Zustand auf Modulebene

| Variable | Typ | Zweck |
|----------|-----|-------|
| `lvgl_api_lock` | `_lock_t` | Mutex, der LVGL-API-Aufrufe vor gleichzeitigem Zugriff schützt |
| `lvgl_display` | `lv_display_t *` | LVGL-Display-Handle |
| `lvgl_buf1` | `lv_color16_t *` | Primärer LVGL-Zeichenpuffer (SPIRAM) |
| `lvgl_buf2` | `lv_color16_t *` | Sekundärer Zeichenpuffer (SPIRAM, nur im Double-Buffer-Modus) |
| `lvgl_tick_timer` | `esp_timer_handle_t` | Periodischer Timer, der `lv_tick_inc()` antreibt |
| `touch_indev` | `lv_indev_t *` | LVGL-Eingabegeräte-Handle für das GT911 |
| `disp_panel` | `esp_lcd_panel_handle_t` | ESP-LCD-RGB-Panel-Handle |
| `sem_vsync_end` | `SemaphoreHandle_t` | Binäre Semaphore: Die VSYNC-ISR gibt die Flush-Pipeline frei |
| `sem_gui_ready` | `SemaphoreHandle_t` | Binäre Semaphore: Der Flush meldet die Bereitschaft an die VSYNC-ISR |

#### Funktionen

| Funktion | Wirkungsbereich | Beschreibung |
|----------|-----------------|--------------|
| `board_init()` | Öffentlich | Einstieg auf oberster Ebene: initialisiert den Activity Manager, die Hintergrundbeleuchtung, ST7262, den I²C-Bus, CH422G, GT911, LVGL und die Steuerungsereignisse |
| `init_lvgl()` | Statisch | Erstellt das LVGL-Display, weist SPIRAM-Zeichenpuffer zu, registriert den Flush-Callback, startet den Tick-Timer und erstellt das Touch-`indev` |
| `init_touch_controller()` | Statisch | Initialisiert den gemeinsamen I²C-Bus, konfiguriert optional den CH422G (SD CS) und konfiguriert anschließend das GT911 |
| `lvgl_flush_cb()` | Statisch | LVGL-Flush-Callback: optionaler Snapshot-Write → Farbtausch → VSYNC-Sync → `draw_bitmap` → `flush_ready` |
| `disp_on_vsync_event()` | Statisch (ISR) | VSYNC-ISR des RGB-Panels — synchronisiert sich über das Semaphore-Paar mit `lvgl_flush_cb` |
| `touch_read_cb()` | Statisch | Lese-Callback des LVGL-`indev` — liest das GT911, mappt die Koordinaten und behandelt das Unterdrücken von Wake-up-Touches |
| `increase_lvgl_tick()` | Statisch | `esp_timer`-Callback — ruft `lv_tick_inc(LVGL_TICK_PERIOD_MS)` auf |
| `bsp_accessFs()` | Öffentlich (konditional) | Reduziert den Pixel-Takt auf `DISPLAY_PATCH_FS_FREQ_HZ` vor Flash-/SD-I/O |
| `bsp_releaseFs()` | Öffentlich (konditional) | Stellt den Pixel-Takt nach Flash-/SD-I/O auf `DISPLAY_PCLK_FREQ_HZ` wieder her |
| `get_lvgl_display()` | Öffentlich | Gibt das `lvgl_display`-Handle für die Verwendung durch `ESP3DXUi` zurück |
| `get_lvgl_lock()` | Öffentlich | Gibt `&lvgl_api_lock` für einen thread-sicheren LVGL-Zugriff zurück |
| `get_touch_indev()` | Öffentlich | Gibt das `touch_indev`-Handle zurück |
| `board_get_name()` | Öffentlich | Gibt den Board-Namen als String zurück (`BOARD_NAME_STR`) |
| `board_get_version()` | Öffentlich | Gibt die Board-Version als String zurück (`BOARD_VERSION_STR`) |

### 4.2 `control_event.h`

Definiert die Struktur `control_event_t` — die gemeinsame Nutzlast, die über das LVGL-Ereignissystem für alle Hardware-Eingabereignisse weitergereicht wird.

```c
typedef struct {
    lv_indev_t        *indev;           // LVGL input device that generated the event
    uint32_t           btn_id;          // Button / control index
    lv_indev_type_t    type;            // LVGL indev type (pointer, button, encoder…)
    control_family_t   family_id;       // Which hardware family generated the event
    int32_t            steps;           // Encoder step count (signed)
    uint32_t           press_duration;  // How long the control was held (ms)
} control_event_t;
```

Da alle physischen Steuerungs-GPIOs auf diesem Board `GPIO_NUM_NC` sind, werden `control_event_t`-Ereignisse für `CONTROL_FAMILY_BUTTONS`, `CONTROL_FAMILY_SWITCH`, `CONTROL_FAMILY_ENCODER` und `CONTROL_FAMILY_POTENTIOMETER` nur von emulierten virtuellen Steuerungen in der oberen UI-Schicht erzeugt.

### 4.3 `control_types.c`

Deklariert und registriert drei benutzerdefinierte LVGL-Ereigniscodes zusätzlich zum integrierten Satz. Diese erhalten echte IDs durch `lv_event_register_id()` innerhalb von `control_events_init()`, das `board_init()` am Ende seiner Sequenz aufruft — nachdem `lv_init()` ausgeführt wurde.

| Ereignis | Zweck |
|-------|---------|
| `LV_EVENT_SWITCH_PRESSED` | Physischer Schalter mit 4 Positionen in eine neue Position bewegt |
| `LV_EVENT_SWITCH_RELEASED` | Physischer Schalter mit 4 Positionen losgelassen |
| `LV_EVENT_POTENTIOMETER_CHANGED` | Analoger Potentiometerwert geändert |

Alle drei sind auf den Sentinel-Wert `LV_EVENT_ALL` initialisiert und erhalten gültige IDs erst, nachdem `control_events_init()` ausgeführt wurde. Code, der diese Events sendet oder empfängt, darf nicht aufgerufen werden, bevor `board_init()` abgeschlossen ist.

### 4.4 Konfigurations-Header

Alle Hardware-Konstanten sind in eigene `*_def.h`-Header ausgelagert, damit `board_init.c` frei von magischen Zahlen bleibt.

| Header | Inhalt |
|--------|---------|
| `board_config.h` | Alle GPIO-Zuweisungen, Pixel-Taktfrequenzen, Displayauflösung, I²C-Pins und -Frequenz, SD-Pins — die einzige maßgebliche Pin-Belegung für dieses Board |
| `tasks_def.h` | FreeRTOS-Task-Stackgrößen, Kernzuordnungen, Prioritäten, `LVGL_TICK_PERIOD_MS` |
| `disp_st7262_def.h` | Vollständiges `disp_st7262_config_t`, verdrahtet aus `board_config.h`, einschließlich der RGB-Timing-Parameter |
| `touch_gt911_def.h` | Vollständiges `touch_gt911_config_t`, verdrahtet aus `board_config.h`, einschließlich der Achsen-Tausch- und Spiegelungs-Flags |
| `disp_backlight_def.h` | `backlight_config_t`, verdrahtet aus `board_config.h`, PWM-Timer/-Kanal/-Frequenz/-Auflösung |

---

## 5. Initialisierungsablauf

```mermaid
sequenceDiagram
    participant App as app_main / ESP3DX::begin()
    participant BSP as board_init()
    participant AM  as activity_manager
    participant BL  as backlight
    participant DSP as disp_st7262_configure()
    participant TC  as init_touch_controller()
    participant I2C as bus_i2c_init()
    participant CH4 as io_ch422g_configure()
    participant GT9 as touch_gt911_configure()
    participant LVG as init_lvgl()
    participant CTRL as control_events_init()

    App->>BSP: board_init()
    BSP->>AM: activity_manager_init()
    AM-->>BSP: ESP_OK

    BSP->>BL: backlight_configure(&backlight_cfg)
    BL-->>BSP: ESP_OK
    BSP->>BL: backlight_set(0)   ← Bildschirm während der Initialisierung aus

    BSP->>DSP: disp_st7262_configure(&config, &disp_panel)
    DSP-->>BSP: disp_panel-Handle

    BSP->>TC: init_touch_controller()
    TC->>I2C: bus_i2c_init(I2C_PORT_IDX, SDA, SCL, freq)
    I2C-->>TC: ESP_OK
    TC->>CH4: io_ch422g_configure() ← EXIO3 LOW: SD CS aktiviert
    CH4-->>TC: ESP_OK
    TC->>GT9: touch_gt911_configure(&config)
    GT9-->>TC: ESP_OK
    TC-->>BSP: ESP_OK

    BSP->>LVG: init_lvgl()
    LVG->>LVG: lv_init()
    LVG->>LVG: xSemaphoreCreateBinary × 2
    LVG->>LVG: disp_on_vsync_event-Callback registrieren
    LVG->>LVG: lv_display_create(800, 480)
    LVG->>LVG: heap_caps_malloc(SPIRAM) - buf1 [+ buf2]
    LVG->>LVG: lv_display_set_buffers / flush_cb / color_format
    LVG->>LVG: esp_timer_start_periodic (lvgl_tick)
    LVG->>LVG: lv_indev_create(POINTER) → touch_read_cb, 10-ms-Periode
    LVG-->>BSP: ESP_OK

    BSP->>BL: backlight_set(DEFAULT_LEVEL_PCT) ← Bildschirm an
    BSP->>CTRL: control_events_init()
    CTRL-->>BSP: Event-IDs registriert
    BSP-->>App: ESP_OK
```

---

## 6. Anzeigesubsystem

### 6.1 RGB-Parallel-Pipeline

Das ST7262-Panel wird über die RGB-Parallel-Schnittstelle des ESP32-S3 angesteuert. Anders als bei SPI-Panels, bei denen die Pixelübertragung vollständig softwaregesteuert ist, liest die RGB-DMA-Engine die Pixeldaten kontinuierlich aus einem Framebuffer aus. Die BSP-Pipeline von LVGL zum Panel ist:

```mermaid
flowchart TD
    A["LVGL renders partial area\n(Core 1 - LVGL task)"]
    B["lvgl_flush_cb() invoked\nwith area rect + px_map"]
    C{"ESP3D_SNAPSHOT_FEATURE?"}
    D["Write pixels to snapshot file\n(120-byte chunks via fwrite)"]
    E{"DISPLAY_SWAP_COLOR_FLAG?"}
    F["lv_draw_sw_rgb565_swap()\nswap R/B byte order in-place"]
    G["xSemaphoreGive(sem_gui_ready)\nsignal readiness to VSYNC ISR"]
    H["xSemaphoreTake(sem_vsync_end, MAX)\nblock until VSYNC fires"]
    I["esp_lcd_panel_draw_bitmap()\npush buffer to panel DMA"]
    J["lv_display_flush_ready()\nnotify LVGL - render next area"]
    K["disp_on_vsync_event() [ISR]\nxSemaphoreTake(sem_gui_ready)\nxSemaphoreGive(sem_vsync_end)"]

    A --> B --> C
    C -- ja --> D --> E
    C -- nein  --> E
    E -- ja --> F --> G
    E -- nein  --> G
    G --> H
    K -.->|entsperrt an sicherer VSYNC-Grenze| H
    H --> I --> J
```

### 6.2 VSYNC-Synchronisierung

RGB-Panels am ESP32-S3 streamen Pixeldaten aus einem einzigen gemeinsamen Framebuffer. Wenn LVGL neue Pixel schreibt, während eine Scanline ausgegeben wird, ist Tearing sichtbar. Das BSP vermeidet dies mit einem Paar binärer Semaphoren:

| Semaphore | Richtung | Rolle |
|-----------|----------|-------|
| `sem_gui_ready` | flush → ISR | Meldet, dass der LVGL-Puffer neue Daten für die DMA-Übertragung enthält |
| `sem_vsync_end` | ISR → flush | Meldet, dass das VSYNC-Blanking-Fenster geöffnet ist — Übertragung ist sicher |

`lvgl_flush_cb` gibt `sem_gui_ready` frei und blockiert anschließend auf `sem_vsync_end`. Die VSYNC-ISR (`disp_on_vsync_event`) nimmt `sem_gui_ready` und gibt `sem_vsync_end`, wodurch der Flush genau im Blanking-Fenster freigegeben wird. So ist sichergestellt, dass jede DMA-Übertragung an einer Scanliniengrenze beginnt.

> **ISR-Einschränkung:** `disp_on_vsync_event` läuft im Interrupt-Kontext. Es verwendet `xSemaphoreTakeFromISR` / `xSemaphoreGiveFromISR` und gibt den `high_task_awoken`-Flag zurück, damit FreeRTOS neu planen kann, falls eine Task mit höherer Priorität freigegeben wurde.

### 6.3 LVGL-Zeichenpuffer

Beide Zeichenpuffer werden aus SPIRAM allokiert (`MALLOC_CAP_SPIRAM`), um den knappen internen DRAM für die FreeRTOS-Stacks und den LVGL-Objekt-Heap zu schonen.

| Build-Flag | Anzahl Puffer | Verhalten |
|------------|---------------|-----------|
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 0` | 1 × `DISP_BUF_SIZE_BYTES` | Einfacher Puffer — einfacher, geringerer PSRAM-Verbrauch |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 1` | 2 × `DISP_BUF_SIZE_BYTES` | Doppelter Puffer — LVGL kann den nächsten Bereich rendern, während DMA aktiv ist |

Beide Puffer verwenden `LV_DISPLAY_RENDER_MODE_PARTIAL`. LVGL teilt den Bildschirm in horizontale Streifen und ruft `lvgl_flush_cb` einmal pro Streifen auf.

### 6.4 Snapshot-Unterstützung

Wenn `ESP3D_SNAPSHOT_FEATURE` aktiviert ist, schreibt `lvgl_flush_cb` für jeden gerenderten Streifen die Pixeldaten in eine offene Datei (`g_snapshot.file`) und erstellt daraus eine vollständige Rohdatenaufnahme im RGB565-Format des gesamten Bildschirms. Die Aufnahme verwendet 120-Byte-Blöcke, um innerhalb der DMA- und Stack-Grenzen des ESP32-S3 zu bleiben. Der Snapshot wird als vollständig markiert, wenn `captured_pixels >= expected_pixels`.

---

## 7. Touch-Subsystem

### 7.1 GT911-Konfiguration

Der GT911 wird über `touch_gt911_configure()` mit der boardspezifischen Konfiguration in `touch_gt911_def.h` initialisiert. Der native Koordinatenbereich des GT911 kann vom 800 × 480-Panel abweichen; `touch_read_cb` normalisiert beim Lesen:

```c
x_px = raw_x × DISPLAY_WIDTH_PX  / touch_gt911_get_x_max();
y_px = raw_y × DISPLAY_HEIGHT_PX / touch_gt911_get_y_max();
```

Die Leseperiode des LVGL-Indev-Timers ist auf **10 ms** gesetzt, um ein reaktionsschnelles Verfolgen von Touch-Eingaben zu ermöglichen.

### 7.2 Touch-Callback und Activity Manager

```mermaid
flowchart TD
    T1["LVGL-indev-Timer wird ausgelöst (10 ms)"]
    T2["touch_read_cb() wird aufgerufen"]
    T3["touch_gt911_read() → touch_data"]
    T4{"is_pressed?"}
    T5{"Erster Druck (last_pressed_state == false)?"}
    T6["activity_process_event()"]
    T7{"Bildschirm war im Leerlauf?\n(liefert false, wenn er aufwacht)"}
    T8["touch_consumed_for_wakeup = true markieren\nRELEASED an LVGL melden\n(Wake-up-Berührung wird unterdrückt)"]
    T9["Zugewiesene x/y speichern\nPRESSED an LVGL melden"]
    T10{"touch_consumed_for_wakeup?"}
    T11["RELEASED melden (Drag wird während des\nWake-up-Zyklus ignoriert)"]
    T12["x/y aktualisieren, PRESSED melden\n(Drag wird fortgesetzt)"]
    T13["Loslassen: activity_process_event()\nRELEASED an LVGL melden"]
    T14["Loslassen: Aufweckzyklus endet\nReset touch_consumed_for_wakeup"]

    T1 --> T2 --> T3 --> T4
    T4 -- nein --> T13 & T14
    T4 -- ja --> T5
    T5 -- yes (neuer Druck) --> T6
    T5 -- no (gedrückt halten) --> T10
    T6 --> T7
    T7 -- yes (Bildschirm wird aufgeweckt) --> T8
    T7 -- no (Bildschirm aktiv) --> T9
    T10 -- ja --> T11
    T10 -- nein --> T12
```

**Abschirmung beim Aufwachen:** Die erste Berührung nach einer Phase ohne Aktivität weckt den Bildschirm, wird jedoch nicht an die LVGL-Widgets weitergegeben. Das Flag `touch_consumed_for_wakeup` verhindert, dass die Geste, die den Bildschirm geweckt hat, versehentlich eine Schaltfläche oder einen Menüpunkt auslöst. Weitere Touch-Ereignisse innerhalb desselben Press-Release-Zyklus werden ebenfalls unterdrückt, bis der Finger gehoben wird.

---

## 8. Integration der SD-Karte und des IO-Expanders

Der Chip-Select der SD-Karte (`SD_CS`) hat auf diesem Board keinen direkten ESP32-S3-GPIO; er ist an **EXIO3** des CH422G-I²C-IO-Expanders angeschlossen. Der Expander wird innerhalb von `init_touch_controller()` initialisiert, wenn `ESP3D_SD_CARD_FEATURE` aktiviert ist, und teilt sich den I²C-Bus, der gerade für den GT911 geöffnet wurde.

```mermaid
sequenceDiagram
    participant TC  as init_touch_controller()
    participant I2C as bus_i2c
    participant CH4 as io_ch422g
    participant GT9 as touch_gt911
    participant SD  as SD-Karte (SPI)

    TC->>I2C: bus_i2c_init(port, SDA, SCL, freq)
    I2C-->>TC: ESP_OK  ← gemeinsamer Bus ist bereit

    TC->>CH4: io_ch422g_configure(CH422G_INITIAL_OUTPUT = 0x26)
    Note over CH4: EXIO3 = LOW  →  SD CS angesteuert (Karte ausgewählt)
    CH4-->>TC: ESP_OK

    TC->>GT9: touch_gt911_configure()
    GT9-->>TC: ESP_OK

    Note over SD: Die SD-Karte ist über EXIO3 dauerhaft ausgewählt
    Note over SD: SPI2_HOST hat kein anderes Gerät - CS muss nie umgeschaltet werden
```

### Ausgabe-Zuordnung CH422G

```
CH422G_INITIAL_OUTPUT = 0x2E & ~(1<<3)  →  0x26

Bit 1 (EXIO1) = 1  → Touch/LCD reset — HIGH  (no active reset pulse)
Bit 2 (EXIO2) = 1  → Touch/LCD reset — HIGH  (no active reset pulse)
Bit 3 (EXIO3) = 0  → SD CS           — LOW   (card permanently selected)
Bit 5 (EXIO5) = 1  → Reserved        — HIGH
```

> **Wichtig:** Diese Konstante muss in `board_init.c` und in der `main.c` der Factory-App übereinstimmen. Jede Abweichung führt dazu, dass die SD-Karte nicht ausgewählt wird und das Mounten der SD-Karte fehlschlägt.

---

## 9. Patch für den Pixel-Takt beim Dateisystemzugriff

Auf Boards mit RGB-Paralleldisplays können gleichzeitige SD-/Flash-SPI-DMA-Übertragung und das RGB-Pixel-Takt-Signal elektrische Störungen verursachen, die den RGB-Framebuffer beschädigen oder SPI-Fehler erzeugen. Das BSP setzt eine Drosselung des Pixel-Takts um, die über `ESP3D_PATCH_FS_ACCESS_RELEASE` gesteuert wird.

```mermaid
sequenceDiagram
    participant FS  as Filesystem Layer\n(ESP3DFlash::accessFS / ESP3DSd::accessFS)
    participant BSP as BSP
    participant RGB as esp_lcd_rgb_panel

    FS->>BSP: bsp_accessFs()
    BSP->>RGB: esp_lcd_rgb_panel_set_pclk(DISPLAY_PATCH_FS_FREQ_HZ)
    BSP->>BSP: vTaskDelay(DISPLAY_PATCH_FS_DELAY_MS)  ← Panel synchronisiert sich bei niedrigerem Takt neu
    BSP-->>FS: ESP_OK

    FS->>FS: Lesen oder Schreiben auf SD / Flash

    FS->>BSP: bsp_releaseFs()
    BSP->>RGB: esp_lcd_rgb_panel_set_pclk(DISPLAY_PCLK_FREQ_HZ)
    BSP->>BSP: vTaskDelay(DISPLAY_PATCH_FS_DELAY_MS)  ← Panel synchronisiert sich bei normalem Takt neu
    BSP-->>FS: ESP_OK
```

Beide Funktionen sind gegen einen `NULL`-Panel-Handle abgesichert — sie geben sofort `ESP_OK` zurück, wenn das Display nicht initialisiert wurde, sodass die Dateisystemebene sie bedingungslos aufrufen kann.

> Siehe [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) für die zugrunde liegende RGB-Treiberarchitektur und eine vollständige Erläuterung der Begründung des FS-Takt-Patches.

---

## 10. Benutzerdefinierte Steuerungseignisse

`control_types.c` registriert drei boardseitige benutzerdefinierte LVGL-Ereigniscodes. Sie ermöglichen es der übergeordneten Anwendung, Hardware-Eingabeeignisse über die Standard-LVGL-API `lv_event_send()` / `lv_obj_add_event_cb()` zu übermitteln, auch für Eingabetypen, für die es keine eingebaute LVGL-Entsprechung gibt.

| Globale Variable | Zweck |
|----------------|---------|
| `LV_EVENT_SWITCH_PRESSED` | Wird gesendet, wenn ein 4-Stufen-Schalter eine neue Position erreicht |
| `LV_EVENT_SWITCH_RELEASED` | Wird gesendet, wenn der Schalter losgelassen wird |
| `LV_EVENT_POTENTIOMETER_CHANGED` | Wird gesendet, wenn sich ein analoger Potentiometerwert ändert |

Alle drei werden im Dateibereich auf `LV_EVENT_ALL` (ungültiger Sentinel-Wert) initialisiert und erhalten gültige IDs von `lv_event_register_id()`, wenn `control_events_init()` aufgerufen wird. Diese Funktion wird am Ende von `board_init()` aufgerufen, nachdem `lv_init()` innerhalb von `init_lvgl()` ausgeführt wurde.

Da dieses Board keinen physischen Schalter, keinen Encoder und kein Potentiometer besitzt, sind diese Ereignisse nur zur API-Kompatibilität mit dem gemeinsamen Code der höheren Schichten definiert und werden von keinem Hardware-Interrupt erzeugt.

---

## 11. Öffentliche API

Alle folgenden Symbole sind in `board_init.h` deklariert.

### `board_init()`

```c
esp_err_t board_init(void);
```

Initialisierung des Boards auf oberster Ebene. Steuert den vollständigen Hochlauf der Hardware in Abhängigkeitsreihenfolge. Muss einmal aufgerufen werden, bevor eine LVGL- oder Hardware-API verwendet wird.

Gibt bei Erfolg `ESP_OK` zurück, sonst den Fehlercode des zuerst fehlschlagenden Subsystems.

---

### `bsp_accessFs()`

```c
esp_err_t bsp_accessFs(void);
```

Drosselt den RGB-Pixeltakt auf `DISPLAY_PATCH_FS_FREQ_HZ` und wartet `DISPLAY_PATCH_FS_DELAY_MS`, bevor eine Dateioperation ausgeführt wird. Wird von `ESP3DFlash::accessFS()` und `ESP3DSd::accessFS()` aufgerufen.

Wird nur kompiliert, wenn `ESP3D_PATCH_FS_ACCESS_RELEASE` aktiviert ist. Gibt sofort `ESP_OK` zurück, wenn `disp_panel` den Wert `NULL` hat.

---

### `bsp_releaseFs()`

```c
esp_err_t bsp_releaseFs(void);
```

Stellt den RGB-Pixel-Takt nach Abschluss einer Dateioperation auf `DISPLAY_PCLK_FREQ_HZ` zurück. Muss bei jedem Aufruf von `bsp_accessFs()` verwendet werden.

Wird nur kompiliert, wenn `ESP3D_PATCH_FS_ACCESS_RELEASE` aktiviert ist.

---

### `get_lvgl_display()`

```c
lv_display_t *get_lvgl_display(void);
```

Gibt den LVGL-Display-Handle zurück, der während `board_init()` erstellt wurde. Wird von `tft_ui_task` im [UI Framework](UI_Framework_and_Screens.md) verwendet. Gibt `NULL` zurück, wenn `ESP3D_DISPLAY_FEATURE` deaktiviert ist.

---

### `get_lvgl_lock()`

```c
_lock_t *get_lvgl_lock(void);
```

Gibt einen Zeiger auf das LVGL-API-Mutex zurück. Der UI-Task erwirbt diesen Lock um alle `lv_*`-API-Aufrufe, um gleichzeitigen Zugriff durch andere Tasks abzuschirmen. Gibt `NULL` zurück, wenn `ESP3D_DISPLAY_FEATURE` deaktiviert ist.

---

### `get_touch_indev()`

```c
lv_indev_t *get_touch_indev(void);
```

Gibt den Handle des LVGL-Touch-Eingabegeräts zurück. Wird nur kompiliert, wenn `ESP3D_TOUCH_FEATURE` aktiviert ist.

---

### `board_get_name()` / `board_get_version()`

```c
const char *board_get_name(void);
const char *board_get_version(void);
```

Gibt die in `board_config.h` definierten Board-Kennungszeichenfolgen zurück. Verwendung in der Log-Ausgabe und in den Systeminformations-Ansichten.

---

### `control_events_init()`

```c
void control_events_init(void);
```

Registriert die drei benutzerdefinierten LVGL-Event-IDs. Wird automatisch von `board_init()` aufgerufen — nicht direkt aufrufen.

---

## 12. Feature-Flags zur Kompilierzeit

| Flag | Wirkung bei Aktivierung |
|------|---------------------|
| `ESP3D_DISPLAY_FEATURE` | Aktiviert die vollständige Display- + LVGL-Pipeline |
| `ESP3D_TOUCH_FEATURE` | Aktiviert die GT911-Initialisierung, die `lv_indev`-Registrierung und `touch_read_cb` |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | Aktiviert die PWM-Backlight-Steuerung über `disp_backlight` |
| `ESP3D_SD_CARD_FEATURE` | Aktiviert die CH422G-Initialisierung und die Aktivierung von SD CS (EXIO3 LOW) |
| `ESP3D_PATCH_FS_ACCESS_RELEASE` | Aktiviert die Drosselung des Pixel-Takts während der Dateisystem-I/O |
| `ESP3D_SNAPSHOT_FEATURE` | Aktiviert die Pixel-Aufnahme während des Flush in eine SD-Datei |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | Reserviert einen zweiten SPIRAM-Zeichenpuffer für LVGL |
| `DISPLAY_SWAP_COLOR_FLAG` | Fügt einen RGB565-Byte-Swap-Durchlauf in `lvgl_flush_cb` hinzu |

---

## 13. Verwandte Module und Referenzen

### Andere BSP-Submodule dieses Boards

| Submodul | Dokumentation | Zweck |
|------------|--------------|---------|
| Factory App | [esp32s3_8048_touch_lcd_7_factory](esp32s3_8048_touch_lcd_7_factory.md) | Recovery-Partition: OTA-Flashen, Aktualisierung der UI-Ressourcen, per Touch navigierbares Menü |
| Build-Skripte | [esp32s3_8048_touch_lcd_7_build_scripts](esp32s3_8048_touch_lcd_7_build_scripts.md) | Variantenmatrix, Build-Automatisierung, Ressourcenerzeugung |

### Verwandte BSP-Module (gleiche RGB-Pipeline)

| Board | Display | Panel | CH422G | FS-Patch | Doku |
|-------|---------|-------|--------|----------|-----|
| **esp32s3_8048_touch_lcd_7** | 7" 800×480 | ST7262 | **Ja** | Ja | *(diese Doku)* |
| esp32s3_8048s043c | 4.3" 800×480 | ST7262 | Ja | Ja | [esp32s3_8048s043c](esp32s3_8048s043c.md) |
| esp32s3_8048s050c | 5" 800×480 | ST7262 | Ja | Ja | [esp32s3_8048s050c](esp32s3_8048s050c.md) |
| esp32s3_8048s070c | 7" 800×480 | ST7262 | Ja | Ja | [esp32s3_8048s070c](esp32s3_8048s070c.md) |
| esp32s3_4827s043c | 4.3" 480×272 | ILI9485 | Nein | Ja | [esp32s3_4827s043c_bsp](esp32s3_4827s043c_bsp.md) |

> **Wichtiger Unterschied zu `esp32s3_8048s043c/050c/070c`:** Diese Boards führen SD CS über einen direkten GPIO. Dieses Board führt ihn über CH422G EXIO3, wodurch der I²C-Expander vor jedem SD-Zugriff initialisiert sein muss und die CS für die gesamte Lebensdauer der Anwendung aktiviert bleibt.

### Übergeordnete Verwender

| Verwender | Nutzung aus diesem BSP |
|----------|-------------------|
| [UI-Framework](UI_Framework_and_Screens.md) — `esp3d_x_ui.cpp` | `get_lvgl_display()`, `get_lvgl_lock()`, `get_touch_indev()` |
| [Speicherebene](Storage_and_Configuration.md) — `ESP3DFlash`, `ESP3DSd` | `bsp_accessFs()`, `bsp_releaseFs()` |
| [Kernplattform](Core_Platform_and_Infrastructure.md) — `main.cpp` | `board_init()`, `board_get_name()`, `board_get_version()` |

### Querverweise

- **Hardware-Treiber**, die von diesem BSP verwendet werden: [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md)
- **Architektur der Display-Treiber** (RGB-parallel, Ausrichtung, Begründung des FS-Patches): [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- **LVGL-Einschränkungen und UI-Task-Modell**: [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- **Speichereinschränkungen** (SPIRAM-Nutzung, DRAM-Budget): [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)

---

## a14: `lv_conf.h` für LVGL 9.6

`components/bsp/lv_conf.h` wurde aus der LVGL-9.6.0-Vorlage (`Configuration file for v9.6.0`) neu erzeugt, und die sdkconfig-Dateien setzen `CONFIG_LV_CONF_SKIP=n`, damit diese Datei tatsächlich verwendet wird (siehe [Board_Support_Packages.md](Board_Support_Packages.md)). Die Projektwerte bleiben erhalten (`LV_MEM_SIZE` 48 KB, Monitorpositionen), `LV_USE_COLOR_FILTER` ist 0 (Farbfilter werden nicht verwendet: das Feedback bei gedrücktem Zustand ist ein dunklerer lokaler Stil, siehe [ui_components.md](ui_components.md)). `LV_COLOR_DEPTH` wird in der Datei nicht mehr gesetzt: LVGL übernimmt `CONFIG_LV_COLOR_DEPTH`, standardmäßig 16.
