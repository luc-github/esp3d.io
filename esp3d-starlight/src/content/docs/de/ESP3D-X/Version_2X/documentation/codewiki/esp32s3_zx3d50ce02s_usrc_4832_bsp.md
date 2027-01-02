---
title: "ESP32S3 ZX3D50CE02S USRC 4832 — Board Support Package"
---

# ESP32S3 ZX3D50CE02S USRC 4832 — Board Support Package

Das Modul `esp32s3_zx3d50ce02s_usrc_4832_bsp` ist das Board Support Package (BSP) für das **ZX3D50CE02S USRC 4832**-Displayboard, ein kompaktes ESP32-S3-Panel mit einem 480×320-TFT, das über die parallele Intel-8080-Schnittstelle (i80) angesteuert wird, sowie einem kapazitiven FT5x06-Touch-Controller. Es gehört zur umfangreicheren Sammlung [Board Support Packages](Board_Support_Packages.md) und folgt demselben geschichteten Design wie alle anderen BSPs in diesem Projekt.

---

## Inhaltsverzeichnis

1. [Hardwareübersicht](#1-hardwareübersicht)
2. [Modularchitektur](#2-modularchitektur)
3. [Komponentenreferenz](#3-komponentenreferenz)
   - 3.1 [board_init.c — BSP-Kern](#31-board_initc--bsp-kern)
   - 3.2 [control_event.h — Typ des Steuerereignisses](#32-control_eventh--typ-für-control-events)
   - 3.3 [control_types.c — LVGL-Ereignisregistrierung](#33-control_typesc--registrierung-der-lvgl-ereignisse)
4. [Initialisierungsablauf](#4-initialisierungsablauf)
5. [Display-Subsystem](#5-display-subsystem)
6. [Touch-Subsystem](#6-touch-subsystem)
7. [LVGL-Integration](#7-lvgl-integration)
8. [Steuerereignis-System](#8-system-für-steuerungsereignisse)
9. [Factory-Anwendung](#9-werksanwendung)
10. [Buildsystem und Varianten](#10-build-system-und-varianten)
11. [Abhängigkeiten](#11-abhängigkeiten)
12. [Verwandte Module](#12-verwandte-module)

---

## 1. Hardwareübersicht

| Eigenschaft | Wert |
|---|---|
| SoC | ESP32-S3 |
| Display-Controller | ST7796 |
| Display-Bus | Intel 8080 (i80), 16-Bit-parallel |
| Displayauflösung | 480 × 320 px (RGB565) |
| Touch-Controller | FT5x06 (kapazitives Multitouch) |
| Touch-Bus | I²C |
| Physische Tasten | Bis zu 3 (GPIO, active-LOW) |
| Drehgeber | Optional (PCNT-Quadraturdecoder) |
| Summer | Optional (GPIO) |
| Speicher | microSD (SPI) |

> **Hinweis:** Die Pins für Drehgeber und Summer sind abgesichert — wenn `ENCODER_A_PIN`, `ENCODER_B_PIN` oder `BUZZER_PIN` als `GPIO_NUM_NC` definiert sind, wird die Initialisierung stillschweigend übersprungen. Dadurch ist das BSP ohne Codeänderungen über die Sub-Varianten dieser Panel-Familie hinweg einsetzbar.

---

## 2. Modularchitektur

```mermaid
graph TD
    subgraph BSP["esp32s3_zx3d50ce02s_usrc_4832_bsp"]
        BI[board_init.c]
        CE[control_event.h]
        CT[control_types.c]
    end

    subgraph HW_Drivers["Hardware-Peripherie-Treiber"]
        ST7796I80["disp_st7796_i80\n(I80-Panel-Treiber)"]
        FT5X06["touch_ft5x06\n(kapazitive Touch)"]
        I2C["bus_i2c\n(I²C-Bus)"]
        BL["disp_backlight\n(PWM-Hintergrundbeleuchtung)"]
    end

    subgraph LVGL_Layer["LVGL (Core 1)"]
        LV_DISP["lv_display_t"]
        LV_INDEV["lv_indev_t (Zeiger)"]
        LV_TIMER["lv_tick-Timer"]
    end

    subgraph App["Haupt-Firmware"]
        UI["ESP3DXUi / UIManager"]
        ACT["activity_manager"]
    end

    BI -->|"konfiguriert"| ST7796I80
    BI -->|"konfiguriert"| FT5X06
    BI -->|"über"| I2C
    BI -->|"optional"| BL
    BI -->|"erstellt"| LV_DISP
    BI -->|"erstellt"| LV_INDEV
    BI -->|"startet"| LV_TIMER
    CT -->|"registriert IDs nach lv_init()"| LV_DISP
    BI -->|"init"| ACT
    UI -->|"get_lvgl_display()\nget_lvgl_lock()\nget_touch_indev()"| BI
```

Das BSP ist der alleinige Besitzer aller Hardware-Handles (Panel, Touch, LVGL-Display, Tick-Timer). Die Hauptanwendung ruft sie über drei Accessor-Funktionen ab, die in `board_init.h` bereitgestellt werden:

| Accessor | Gibt zurück |
|---|---|
| `get_lvgl_display()` | `lv_display_t *` |
| `get_lvgl_lock()` | `_lock_t *` — Absicherung gegen gleichzeitigen Zugriff für alle LVGL-API-Aufrufe |
| `get_touch_indev()` | `lv_indev_t *` (abgesichert durch `ESP3D_TOUCH_FEATURE`) |

---

## 3. Komponentenreferenz

### 3.1 `board_init.c` — BSP-Kern

**Pfad:** `boards/esp32s3_zx3d50ce02s_usrc_4832/components/bsp/board_init.c`

Die einzige Quelle der Wahrheit für das Hochfahren der Hardware. Alle internen Funktionen sind `static`; nur `board_init()`, `board_get_name()`, `board_get_version()` und die drei Accessoren werden exportiert.

#### Öffentliche API

| Symbol | Signatur | Beschreibung |
|---|---|---|
| `board_init` | `esp_err_t board_init(void)` | Haupteinstiegspunkt. Ruft jeden Teil-Initialisierer der Reihe nach auf. Gibt bei Erfolg `ESP_OK` zurück; der erste Fehler bricht ab und gibt den Fehlercode weiter. |
| `board_get_name` | `const char *board_get_name(void)` | Gibt `BOARD_NAME_STR` aus `board_config.h` zurück. |
| `board_get_version` | `const char *board_get_version(void)` | Gibt `BOARD_VERSION_STR` aus `board_config.h` zurück. |
| `get_lvgl_display` | `lv_display_t *get_lvgl_display(void)` | Gibt das LVGL-Display-Handle zurück (NULL, wenn `ESP3D_DISPLAY_FEATURE` deaktiviert ist). |
| `get_lvgl_lock` | `_lock_t *get_lvgl_lock(void)` | Gibt den Mutex-Zeiger der LVGL-API zurück. |
| `get_touch_indev` | `lv_indev_t *get_touch_indev(void)` | Gibt das Handle des Touch-Eingabegeräts zurück. |

#### Statische interne Funktionen

| Symbol | Zweck |
|---|---|
| `i80_flush_ready_cb` | Im ISR-Kontext registrierter Callback, registriert mit `disp_st7796_i80_configure()`. Wird aufgerufen, wenn die I80-DMA-Übertragung abgeschlossen ist; meldet LVGL über `lv_display_flush_ready()`. |
| `lvgl_flush_cb` | LVGL-Flush-Callback. Schreibt optional die Pixeldaten in die Snapshot-Datei (`ESP3D_SNAPSHOT_FEATURE`), taucht die RGB565-Daten byte-weise, wenn `DISPLAY_SWAP_COLOR_FLAG` gesetzt ist, und ruft anschließend `esp_lcd_panel_draw_bitmap()` auf. |
| `touch_read_cb` | Poll-Callback des LVGL-Eingabegeräts (Periode 10 ms). Liest `touch_ft5x06_data_t`, leitet Wake-up-Ereignisse über `activity_manager` weiter und unterdrückt den ersten Touch eines neuen Wake-up-Zyklus, um eine versehentliche Aktivierung der UI zu verhindern. |
| `increase_lvgl_tick` | Periodischer `esp_timer`-Callback; ruft `lv_tick_inc(LVGL_TICK_PERIOD_MS)` auf, um die LVGL-Zeitbasis fortzuschreiten. |
| `init_touch_controller` | Initialisiert den I²C-Bus über `bus_i2c_init()` und konfiguriert anschließend den FT5x06 über `touch_ft5x06_configure()`. |
| `init_lvgl` | Vollständige LVGL-Einrichtung: `lv_init()`, Erstellung des Displays, Zuweisung des DMA-Puffers (einfach oder doppelt, gemäß `DISPLAY_USE_DOUBLE_BUFFER_FLAG`), Flush-Callback, Tick-Timer und Registrierung des Touch-Eingabegeräts. |

---

### 3.2 `control_event.h` — Typ für Control-Events

**Pfad:** `boards/esp32s3_zx3d50ce02s_usrc_4832/components/bsp/control_event.h`

Definiert die Nutzdaten, die von allen benutzerdefinierten LVGL-Control-Events transportiert werden, die von physischen Eingabegeräten an die UI-Ansichten gesendet werden.

```c
typedef struct {
    lv_indev_t       *indev;          // Source input device handle
    uint32_t          btn_id;         // Button / switch identifier
    lv_indev_type_t   type;           // LV_INDEV_TYPE_BUTTON / ENCODER / …
    control_family_t  family_id;      // Device family (switch, encoder, potentiometer…)
    int32_t           steps;          // Encoder delta (positive = CW)
    uint32_t          press_duration; // Duration button was held (milliseconds)
} control_event_t;
```

Diese Struktur wird systemweit überall dort verwendet, wo der physikalische Eingabestatus an LVGL-Bildschirme weitergeleitet werden muss. See [UI_Framework_&_Screens](UI_Framework_and_Screens.md) für Informationen dazu, wie die Bildschirme diese Ereignisse verarbeiten.

---

### 3.3 `control_types.c` — Registrierung der LVGL-Ereignisse

**Pfad:** `boards/esp32s3_zx3d50ce02s_usrc_4832/components/bsp/control_types.c`

Registriert board-spezifische benutzerdefinierte Ereignisse bei LVGL und stellt sie als globale `lv_event_code_t`-Konstanten bereit.

| Globale Variable | Beschreibung |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | Wird ausgelöst, wenn ein physischer Schalter/eine Taste in den gedrückten Zustand wechselt. |
| `LV_EVENT_SWITCH_RELEASED` | Wird ausgelöst, wenn ein physischer Schalter/eine Taste losgelassen wird. |
| `LV_EVENT_POTENTIOMETER_CHANGED` | Wird ausgelöst, wenn sich der Wert eines analogen Potentiometers ändert. |

**`control_events_init(void)`** muss **nach** `lv_init()` aufgerufen werden (es wird am Ende von `board_init()` aufgerufen). Es ruft `lv_event_register_id()` einmal pro Ereignis auf und speichert die zurückgegebene dynamische ID.

> **Wichtig:** Alle drei IDs werden beim Start auf `LV_EVENT_ALL` initialisiert. Das Lesen dieser IDs, bevor `control_events_init()` ausgeführt wird, liefert falsche Ergebnisse.

---

## 4. Initialisierungsablauf

```mermaid
sequenceDiagram
    participant App as app_main / ESP3DX::begin()
    participant BI as board_init()
    participant AM as activity_manager
    participant BL as disp_backlight
    participant ST as disp_st7796_i80
    participant TC as bus_i2c + touch_ft5x06
    participant LV as LVGL
    participant CE as control_events_init()

    App->>BI: board_init()
    BI->>AM: activity_manager_init()
    AM-->>BI: ESP_OK

    BI->>BL: backlight_configure() → backlight_set(0)
    BL-->>BI: ESP_OK

    BI->>ST: disp_st7796_i80_configure(config, i80_flush_ready_cb)
    ST-->>BI: panel_handle bereit

    BI->>TC: bus_i2c_init()
    TC-->>BI: OK
    BI->>TC: touch_ft5x06_configure()
    TC-->>BI: ESP_OK

    BI->>LV: lv_init()
    BI->>LV: lv_display_create(480, 320)
    BI->>LV: heap_caps_malloc(DMA) → buf1 [, buf2]
    BI->>LV: lv_display_set_buffers() + set_flush_cb()
    BI->>LV: esp_timer_start_periodic(lvgl_tick)
    BI->>LV: lv_indev_create(LV_INDEV_TYPE_POINTER)

    BI->>CE: control_events_init()
    CE-->>BI: eigene Event-IDs zugewiesen

    BI-->>App: ESP_OK
```

Scheitert ein Schritt, wird der Fehler sofort zurückgegeben — die folgenden Schritte werden nicht versucht, dadurch wird ein teilweiser Hardware-Zustand vermieden.

---

## 5. Display-Subsystem

```mermaid
graph LR
    LVGL_CB["lvgl_flush_cb()"] -->|"optionaler Snapshot\nBlockweises Schreiben"| SNAP["g_snapshot\n(Datei-I/O)"]
    LVGL_CB -->|"RGB565-Byte-Swap\n(DISPLAY_SWAP_COLOR_FLAG)"| SWAP["lv_draw_sw_rgb565_swap()"]
    LVGL_CB -->|"esp_lcd_panel_draw_bitmap()"| PANEL["ST7796 i80-Panel"]
    PANEL -->|"ISR bei abgeschlossenem DMA"| ISR["i80_flush_ready_cb()"]
    ISR -->|"lv_display_flush_ready()"| LVGL_CB
```

### Wichtige Konfigurationskonstanten (aus `board_config.h`)

| Konstante | Rolle |
|---|---|
| `DISPLAY_WIDTH_PX` / `DISPLAY_HEIGHT_PX` | Logische Auflösung, die an `lv_display_create` übergeben wird |
| `DISP_BUF_SIZE_BYTES` | Größe der DMA-Pufferzuweisung pro Puffer |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | `1` → `buf2` für Double-Buffering zuweisen |
| `DISPLAY_SWAP_COLOR_FLAG` | `1` → RGB565-Byte-Swap direkt vor dem Senden an das Panel anwenden |
| `LVGL_TICK_PERIOD_MS` | Tick-Timer-Periode (Millisekunden) |

### Snapshot-Unterstützung

Wenn `ESP3D_SNAPSHOT_FEATURE` einkompiliert ist, fängt `lvgl_flush_cb` jeden Flush ab und überträgt die Pixeldaten in 120-Byte-Chunks in eine offene Datei (`g_snapshot.file`). Der Snapshot gilt als vollständig, wenn `captured_pixels >= expected_pixels`. Schreibfehler setzen `g_snapshot.error = true` und brechen die Aufnahme ab.

> Das Limit von 120 Byte pro Chunk ist bewusst klein gewählt, damit die sicheren Stack- und Heap-Budgets auf dem ESP32-S3 eingehalten werden. Hinweise zur Fragmentierung finden Sie in [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).

---

## 6. Touch-Subsystem

```mermaid
graph TD
    TCB["touch_read_cb()\n[LVGL-Timer, 10 ms]"]
    FT["touch_ft5x06_read()"]
    ACT["activity_process_event()"]
    LV_DATA["lv_indev_data_t\n→ LVGL"]

    TCB --> FT
    FT -->|"touch_ft5x06_data_t"| TCB
    TCB --> ACT
    ACT --> WAKE{Erster Touch\ndes Aufweckzyklus?}
    WAKE -->|"Ja → unterdrücken"| LV_DATA
    WAKE -->|"Nein → Koordinaten weiterleiten"| LV_DATA
```

### Logik zur Unterdrückung des Aufwachens

Der Touch-Callback verwaltet zwei `static bool`-Flags:

| Flag | Zweck |
|---|---|
| `last_pressed_state` | Verfolgt, ob bei der vorherigen Abfrage ein Finger auflag |
| `touch_consumed_for_wakeup` | Wird gesetzt, wenn der erste Druck eines neuen Aufweckzyklus von `activity_process_event()` verbraucht wird |

Ein Touch-Ereignis, das das Display aufweckt, wird **nicht** an LVGL weitergeleitet — nur ein anschließendes anhaltendes Halten oder ein neuer Druck nach dem Loslassen wird übergeben. Dies verhindert eine versehentliche Aktivierung der Benutzeroberfläche, wenn der Benutzer nur den Bildschirm aufweckt.

### Touch der Factory-App

Die Factory-Anwendung verwendet ihr eigenes leichtgewichtiges Paar `touch_init()` / `touch_read()` (`Factory/main/touch.c`), das rohe FT5x06-Koordinaten linear auf die Bildschirmabmessungen abbildet, ohne die Aufweck-Logik:

```c
pt.x = raw_x * SCREEN_WIDTH  / touch_ft5x06_get_x_max();
pt.y = raw_y * SCREEN_HEIGHT / touch_ft5x06_get_y_max();
```

---

## 7. LVGL-Integration

```mermaid
graph TB
    subgraph Core1["FreeRTOS Core 1 - LVGL-Task"]
        TICK["esp_timer-ISR\nincrease_lvgl_tick()"]
        FLUSH["lv_display-Flush\nlvgl_flush_cb()"]
        INPUT["lv_indev-Poll 10 ms\ntouch_read_cb()"]
        LOCK["_lock_t lvgl_api_lock"]
    end

    TICK -->|"lv_tick_inc()"| LV["LVGL-Engine"]
    FLUSH --> LV
    INPUT --> LV
    LOCK -.->|"schützt alle lv_*-Aufrufe\nvor der Hauptanwendung"| LV
```

### Pufferstrategie

| Modus | Bedingung | Beschreibung |
|---|---|---|
| **Einfacher Puffer** | `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 0` | Ein DMA-Puffer; LVGL wartet auf den Abschluss des Flush, bevor der nächste Frame gerendert wird |
| **Doppelter Puffer** | `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 1` | Zwei DMA-Puffer; LVGL kann in `buf2` rendern, während `buf1` übertragen wird |

Beide Puffer werden aus dem `MALLOC_CAP_DMA`-Heap alloziert. Bei einem Allokationsfehler wird sofort `ESP_ERR_NO_MEM` zurückgegeben und `board_init` wird abgebrochen.

### Threadsicherheit von LVGL

Alle außerhalb des LVGL-Tasks liegenden Code, der `lv_*`-APIs aufruft, muss zuerst `lvgl_api_lock` sperren. Der Haupt-UI-Task (`tft_ui_task`) hält diese Sperre um jeden Aufruf von `lv_timer_handler()` herum. Details zur Task-Architektur finden Sie in [UI_Framework_&_Screens](UI_Framework_and_Screens.md).

> ⚠️ **LVGL läuft ausschließlich auf Core 1.** Rufen Sie `lv_*`-Funktionen niemals aus Tasks auf Core 0 auf, ohne zuvor die Sperre zu setzen.

---

## 8. System für Steuerungsereignisse

Das BSP registriert drei benutzerdefinierte LVGL-Ereignisse für physische Peripheriegeräte, die keinen nativen LVGL-Eingabetyp besitzen:

```mermaid
graph LR
    subgraph Physical["Physische Eingänge"]
        SW["Kippschalter"]
        POT["Potentiometer (ADC)"]
    end
    subgraph Events["Benutzerdefinierte LVGL-Events"]
        EVT_SP["LV_EVENT_SWITCH_PRESSED"]
        EVT_SR["LV_EVENT_SWITCH_RELEASED"]
        EVT_POT["LV_EVENT_POTENTIOMETER_CHANGED"]
    end
    subgraph Payload["control_event_t-Payload"]
        CE["family_id · btn_id\nsteps · press_duration"]
    end

    SW -->|"BSP-Treiber-Callback"| EVT_SP
    SW -->|"BSP-Treiber-Callback"| EVT_SR
    POT -->|"BSP-Treiber-Callback"| EVT_POT
    EVT_SP --> CE
    EVT_SR --> CE
    EVT_POT --> CE
```

`control_event_t.family_id` (Typ `control_family_t`) ermöglicht es UI-Ansichten, Ereignisse an den richtigen Handler weiterzuleiten, ohne den rohen `indev`-Pointer zu prüfen. Die CNC-Ansichten — Jog, Status, Probe — registrieren sich für diese Ereignisse, um auf physische Bedienelemente zu reagieren, ohne Abfragen zu tätigen. Siehe [UI_Framework_&_Screens](UI_Framework_and_Screens.md).

> **Hinweis zum Potentiometer:** `LV_EVENT_POTENTIOMETER_CHANGED` wird von diesem BSP registriert, unabhängig davon, ob die Hardware bestückt ist. Das eigentliche Auslesen des ADC und die Ereignisweitergabe hängen von optionalen board-spezifischen Treiber-Hooks ab.

---

## 9. Werksanwendung

Die begleitende Werksanwendung befindet sich in `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/` und ist ein **eigenständiges ESP-IDF-Projekt** — sie ist nicht gegen die Haupt-Firmware verlinkt. Sie stellt Funktionen zur Hardware-Validierung beim ersten Start und zum Firmware-Update bereit.

```mermaid
graph TD
    FM["app_main() - Werkseinstellungen"]

    subgraph Display["Display (ST7796 i80 - direkt, ohne LVGL)"]
        GFX["gfx.c\ngfx_init · gfx_flush\ngfx_draw_char · gfx_draw_string\ngfx_snapshot_begin/end"]
        ST_I80["st7796_i80.c\nst7796_i80_flush_ready_cb\n(ISR semaphore)"]
        GFX --> ST_I80
    end

    subgraph Input["Eingabeperipherie"]
        TCH["touch.c - FT5x06 (I²C, lineare Koordinaten)"]
        BTN["buttons.c - 3× GPIO aktiv-LOW"]
        ENC["encoder.c - PCNT-Quadratur"]
        BUZ["buzzer.c - GPIO-Piepton"]
    end

    subgraph Storage["Speicher"]
        SD["sdcard.c - SPI einhängen / aushängen"]
    end

    subgraph Actions["Menüaktionen"]
        BOOT["action_boot_partition\n→ OTA-Slot auswählen"]
        UPD["action_sd_update\n→ Firmware von der SD-Karte flashen"]
        RES["action_sd_update_res\n→ ui_resources von der SD-Karte flashen"]
        SNAP["snapshot_take\n→ Bildschirm auf der SD-Karte speichern"]
    end

    subgraph Tools["Python-Tools auf der Host-Seite"]
        FA["flash_all.py"]
        FF["flash_factory.py"]
        GF["generate_font/generate_font.py"]
        RP["raw2png/snap2png.py"]
    end

    FM --> Display
    FM --> Input
    FM --> Storage
    FM --> Actions
```

### ISR-Design des Werksdisplays

Der Flush-Pfad des Werksdisplays verwendet einen binären Semaphor anstelle der LVGL-Callback-Kette. `st7796_i80_flush_ready_cb` ist `IRAM_ATTR` und gibt den Prozessor an einen Task mit höherer Priorität ab, falls einer entblockt wurde:

```c
static void IRAM_ATTR st7796_i80_flush_ready_cb(void)
{
    BaseType_t xHigherPriorityTaskWoken = pdFALSE;
    xSemaphoreGiveFromISR(s_flush_done_sem, &xHigherPriorityTaskWoken);
    portYIELD_FROM_ISR(xHigherPriorityTaskWoken);
}
```

Dies ist einfacher als der LVGL-Pfad, denn die Werks-App hat keinen LVGL-Task-Scheduler, mit dem sie sich abstimmen müsste.

### Hinweise zur Eingabehardware

| Peripheriegerät | Init-Guard |
|---|---|
| Tasten | `pin_mask == 0` → GPIO-Konfiguration überspringen (keine Pins als `GPIO_NUM_NC` definiert) |
| Encoder | `!GPIO_IS_VALID_GPIO(ENCODER_A_PIN \|\| ENCODER_B_PIN)` → PCNT-Setup überspringen |
| Buzzer | `!GPIO_IS_VALID_GPIO(BUZZER_PIN)` → GPIO-Konfiguration überspringen |

Der Encoder verwendet den ESP-IDF-PCNT-Treiber (Pulse Counter) im Quadraturmodus mit einem 1000-ns-Glitchfilter, passend zur Konfiguration der Hauptfirmware.

---

## 10. Build-System und Varianten

```mermaid
graph TD
    BM["build_scripts/build_one.py\nmain()"] --> CV["common.py\ncheck_variant()"]
    BM --> BV["common.py\nbuild_variant()"]
    BV -->|"cmake-Argumente von"| VA["variants.py\nmake_variant_args(*on_flags)"]
    BV -->|"generiert"| RES["ui_resources-Partition"]
    BV -->|"ausführt"| CMAKE["idf.py cmake build"]
    BV -->|"packt"| KIT["ui_resources_kit/"]
    BV -->|"erstellt"| FMAP["Flash-Map-JSON + Artefakte"]
```

### Buildskripte

| Datei | Wichtigste Funktion | Beschreibung |
|---|---|---|
| `build_scripts/build_one.py` | `main()` | Einstiegspunkt der CLI; wertet das Flag `--clean` aus und leitet an `build_variant()` weiter |
| `build_scripts/common.py` | `build_variant()` | Steuert die gesamte Pipeline: Clean → Ressourcenerzeugung → cmake → Größenbericht → Paketierung der Artefakte |
| `build_scripts/common.py` | `check_variant()` | Überprüft den angeforderten Variantennamen anhand der bekannten Varianten |
| `build_scripts/variants.py` | `make_variant_args()` | Ausgangspunkt ist `DEFAULT_OFF_CMAKE_ARGS` (alle Funktionen deaktiviert) und aktiviert nur die als Argumente übergebenen Flags |

### Variantenmuster

```python
# variants.py — shared pattern across all boards
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()   # baseline: all features disabled
    for flag in on_flags:
        args.extend(["-D", flag])           # selectively enable per-variant
    return args
```

Jede benannte Variante entspricht einer bestimmten Kombination von `CMAKE_OPTION`-Flags (Übertragungstyp, UI-Funktionen, CNC-Firmware-Ziel). Die Build-Ausgaben landen in einem pro Variante `build/<variant_name>/`-Unterverzeichnis. Siehe [esp32s3_zx3d50ce02s_usrc_4832_build_scripts](esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md) für die vollständige Varianteliste.

---

## 11. Abhängigkeiten

```mermaid
graph TD
    BSP["esp32s3_zx3d50ce02s_usrc_4832_bsp"]

    BSP --> ST7796_I80["hardware/drivers_video_i80/disp_st7796_i80\nPanel-Initialisierung · draw_bitmap · notify_flush_ready"]
    BSP --> FT5X06["hardware/common/drivers/touch_ft5x06\ntouch_ft5x06_configure · touch_ft5x06_read"]
    BSP --> I2C["hardware/common/drivers/bus_i2c\nbus_i2c_init"]
    BSP --> BL["hardware/common/drivers/disp_backlight\nbacklight_configure · backlight_set"]
    BSP --> ACT_MGR["components/esp3d_activity_manager\nactivity_manager_init · activity_process_event"]
    BSP --> SNAP_H["main/display/esp3d_snapshot.h\ng_snapshot (extern, optional)"]
    BSP --> LOG["components/esp3d_log\nesp3d_log · esp3d_log_e"]
    BSP --> LVGL["LVGL-Bibliothek\nlv_init · lv_display_create · lv_indev_*"]
    BSP --> ESP_IDF["ESP-IDF\nesp_timer · esp_lcd · driver/gpio · heap_caps"]
```

### Details zur Abhängigkeit von Peripherie-Treibern

| Treiber | Verwendet von | Zweck |
|---|---|---|
| `disp_st7796_i80` | `board_init`, `init_lvgl` | I80-Panel-Konfiguration und `esp_lcd_panel_handle_t`-Abruf |
| `touch_ft5x06` | `init_touch_controller`, `touch_read_cb` | Kapazitives Touch-Lesen über I²C |
| `bus_i2c` | `init_touch_controller` | Gemeinsame Initialisierung des I²C-Busses |
| `disp_backlight` | `board_init` | PWM-gesteuerte Hintergrundbeleuchtung (aktiviert durch `ESP3D_BRIGHTNESS_CONTROL_FEATURE`) |
| `activity_manager` | `board_init`, `touch_read_cb` | Verarbeitung von Bildschirm-Timeout und Wake-up-Ereignissen |

Siehe [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) für die vollständige Dokumentation der Treiber-API.

---

## 12. Verwandte Module

| Modul | Beziehung |
|---|---|
| [Board_Support_Packages](Board_Support_Packages.md) | Übergeordnete Sammlung; definiert das gemeinsame BSP-Muster, das von allen Boards geteilt wird |
| [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) | Stellt alle Hardware-Treiber auf niedriger Ebene bereit, die von diesem BSP verwendet werden |
| [UI_Framework_&_Screens](UI_Framework_and_Screens.md) | Verwendet `get_lvgl_display()`, `get_lvgl_lock()`, `get_touch_indev()` und die benutzerdefinierten LVGL-Ereignisse |
| [Core_Platform_&_Infrastructure](Core_Platform_and_Infrastructure.md) | `esp3d_log`, `ESP3DX::begin()`, das `board_init()` aufruft, Activity-Manager-Komponente |
| [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) | Nächstverwandtes Architektur-Modul — verwendet ebenfalls ST7796 über i80 mit dem gleichen `i80_flush_ready_cb`-ISR-Muster |
| [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) | Begleitende eigenständige Factory-Anwendung für dieses Board |
| [esp32s3_zx3d50ce02s_usrc_4832_build_scripts](esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md) | Build-Automatisierung für alle Firmware-Varianten dieses Boards |

---

## a14: `lv_conf.h` für LVGL 9.6

`components/bsp/lv_conf.h` wurde aus der LVGL-9.6.0-Vorlage (`Configuration file for v9.6.0`) neu erzeugt, und die sdkconfig-Dateien setzen `CONFIG_LV_CONF_SKIP=n`, damit diese Datei tatsächlich verwendet wird (siehe [Board_Support_Packages.md](Board_Support_Packages.md)). Die Projektwerte bleiben erhalten (`LV_MEM_SIZE` 48 KB, Monitorpositionen), `LV_USE_COLOR_FILTER` ist 0 (Farbfilter werden nicht verwendet: das Feedback bei gedrücktem Zustand ist ein dunklerer lokaler Stil, siehe [ui_components.md](ui_components.md)). `LV_COLOR_DEPTH` wird in der Datei nicht mehr gesetzt: LVGL übernimmt `CONFIG_LV_COLOR_DEPTH`, standardmäßig 16.
