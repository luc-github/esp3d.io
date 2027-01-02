---
title: "BSP-Board-Initialisierung — LVGL-Subsystem"
---

# BSP-Board-Initialisierung — LVGL-Subsystem

Dieses Dokument behandelt die **LVGL-Initialisierungsschicht** des Board Support Package (BSP). Es beschreibt, wie jedes unterstützte Board die LVGL-Grafikbibliothek hochfährt: Zuweisung des Frame-Buffers, Einrichtung des Tick-Timers, Verdrahtung des Display-Flush und Registrierung der Eingabegeräte. Es ist ein Untermodul von [`bsp_board_initialization.md`](bsp_board_initialization.md).

---

## Inhaltsverzeichnis

1. [Zweck](#1-zweck)
2. [Position in der BSP-Hierarchie](#2-position-in-der-bsp-hierarchie)
3. [Unterstützte Boards](#3-unterstützte-boards)
4. [Kernfunktionen](#4-kernfunktionen)
   - [`init_lvgl()`](#41-init_lvgl)
   - [`increase_lvgl_tick()`](#42-increase_lvgl_tick)
5. [Ablauf der LVGL-Initialisierung](#5-ablauf-der-lvgl-initialisierung)
6. [Varianten der Anzeigeschnittstelle](#6-varianten-der-anzeigeschnittstelle)
   - [SPI-Panels](#61-spi-panels)
   - [Intel-8080-(i80)-Panels](#62-intel-8080-panels-i80)
   - [RGB-Parallel-Panels](#63-rgb-parallel-panels)
7. [Strategie zur Zuweisung des Frame-Buffers](#7-zuweisungsstrategie-für-frame-buffer)
8. [Tick-Timer](#8-tick-timer)
9. [Registrierung der Eingabegeräte](#9-registrierung-der-eingabegeräte)
10. [Integration des Activity Manager](#10-integration-des-activity-manager)
11. [Integration der Snapshot-Funktion](#11-integration-der-snapshot-funktion)
12. [Exportierte Zugriffsfunktionen](#12-exportierte-zugriffsfunktionen)
13. [Integration in die LVGL-Task-Schleife](#13-integration-in-die-lvgl-task-schleife)
14. [Board-Vergleichsmatrix](#14-board-vergleichsmatrix)
15. [Nebenläufigkeit und Threadsicherheit](#15-nebenläufigkeit-und-threadsicherheit)
16. [Verwandte Module](#16-verwandte-module)

---

## 1. Zweck

Das Modul `bsp_board_initialization_lvgl` hat eine einzige Aufgabe: LVGL nach der Initialisierung der physischen Anzeigehardware in einen **renderbereiten Zustand** zu versetzen. Konkuroptimiert:

- Ruft `lv_init()` auf, um die LVGL-Bibliothek zu initialisieren.
- Erstellt das logische LVGL-Objekt `lv_display_t` und verbindet es mit dem Handle des Hardware-Panels.
- Weist Zeichenpuffer aus dem am besten geeigneten Speicherbereich zu (DMA-fähiger IRAM/PSRAM oder SPIRAM) und konfiguriert die Partial-Rendering-Pipeline von LVGL.
- Installiert einen periodischen `esp_timer`, der `lv_tick_inc()` aufruft, um die interne Millisekunden-Uhr von LVGL weiterzuschalten.
- Verbindet den boardabhängigen Mechanismus zur Abschlussmeldung des Flush (SPI-Callback, i80-ISR-Callback oder RGB-VSYNC-Semaphore), damit `lv_display_flush_ready()` von LVGL zum richtigen Zeitpunkt aufgerufen wird.
- Registriert alle logischen Eingabegeräte (`lv_indev_t`) — Touch, Tasten, Encoder, Schalter und Potentiometer — je nach den Feature-Flags des Boards.

Es ist **nicht** für den Treiber der Anzeigehardware zuständig (dieser wird im Anzeigebereich von [`bsp_board_initialization.md`](bsp_board_initialization.md) behandelt) oder für den Treiber des Touch-Controllers. Diese Schichten laufen zuerst; `init_lvgl()` verwendet ihre bereits initialisierten Handles.

---

## 2. Position in der BSP-Hierarchie

```mermaid
graph TD
    HAL["Hardware-Abstraktionsschicht (BSP)"]
    BI["bsp_board_initialization"]
    LVGL["bsp_board_initialization_lvgl ← aktuelles Modul"]
    DISP["bsp_board_initialization_display"]
    TOUCH["bsp_board_initialization_touch"]
    INPUTS["bsp_board_initialization_inputs"]
    CTRL["bsp_control_events"]
    DRV_SPI["display_drivers_spi"]
    DRV_I80["display_drivers_i80"]
    DRV_RGB["display_drivers_rgb"]
    TC["bsp_touch_controllers"]

    HAL --> BI
    BI --> LVGL
    BI --> DISP
    BI --> TOUCH
    BI --> INPUTS
    BI --> CTRL
    DISP --> DRV_SPI
    DISP --> DRV_I80
    DISP --> DRV_RGB
    TOUCH --> TC

    style LVGL fill:#4a90d9,color:#fff,stroke:#2c5f8a
```

`board_init()` (in [`bsp_board_initialization.md`](bsp_board_initialization.md)) steuert die Aufrufreihenfolge:

```
activity_manager_init()
→ backlight_configure()          [optional, ESP3D_BRIGHTNESS_CONTROL_FEATURE]
→ <display driver configure>     (display driver layer)
→ init_touch_controller()        (touch layer)
→ init_lvgl()                    ← THIS MODULE
→ control_events_init()          (control events layer)
→ backlight_set(default level)   [optional]
```

`init_lvgl()` muss **nach** der Initialisierung des Display-Treibers und des Touch-Controllers ausgeführt werden, da es deren Handles abfragt.

---

## 3. Unterstützte Boards

| Board-ID | Display-Treiber | Schnittstelle | Touch-IC | Zusätzliche Eingaben |
|---|---|---|---|---|
| `esp32s3_8048s070c` | EK9716 | RGB parallel | GT911 | — |
| `esp32s3_bzm_tft35_gt911` | ST7796 | SPI | GT911 | — |
| `esp32s3_hmi43v3` | RM68120 | Intel 8080 | FT5x06 | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 i80 | Intel 8080 | FT5x06 | — |
| `pibot_pendant_v1_0` | ILI9341 | SPI | FT6336U | Tasten (3), Encoder, Schalter (4-stufig), Potentiometer |

---

## 4. Kernfunktionen

### 4.1 `init_lvgl()`

**Signatur:** `static esp_err_t init_lvgl(void)`  
**Geltungsbereich:** `static` — intern in der `board_init.c` jedes Boards.

Diese Funktion führt die vollständige LVGL-Initialisierungssequenz aus. Sie wird einmalig während `board_init()` aufgerufen und gibt bei Erfolg `ESP_OK` oder bei einem Fehler einen spezifischen `esp_err_t`-Code zurück. Jeder Fehler ist fatal: `board_init()` gibt den Fehler weiter, und die Firmware startet nicht.

**Aufgaben:**

| Schritt | LVGL / ESP-IDF-API | Hinweise |
|---|---|---|
| 1. Bibliotheksinitialisierung | `lv_init()` | Muss der erste LVGL-Aufruf sein |
| 2. Panel-Handle abrufen | Board-spezifischer Getter | z. B. `ili9341_spi_get_panel_handle()` |
| 3. Display erstellen | `lv_display_create(W, H)` | Logisches Display-Objekt |
| 4. Puffer zuweisen | `heap_caps_malloc()` | DMA oder SPIRAM, je nach Board |
| 5. Puffer konfigurieren | `lv_display_set_buffers()` | Partial-Render-Modus |
| 6. Farbformat festlegen | `lv_display_set_color_format()` | Immer `LV_COLOR_FORMAT_RGB565` |
| 7. Flush-Callback festlegen | `lv_display_set_flush_cb()` | Zeigt auf `lvgl_flush_cb` |
| 8. Tick-Timer erstellen | `esp_timer_create()` + `esp_timer_start_periodic()` | Wird alle `LVGL_TICK_PERIOD_MS` ms ausgelöst |
| 9. Flush-done-Mechanismus registrieren | Schnittstellenspezifisch | SPI-Callback / i80-ISR / RGB-VSYNC-Semaphore |
| 10. Eingabegeräte registrieren | `lv_indev_create()` pro Gerät | Touch immer vorhanden, wenn `ESP3D_TOUCH_FEATURE` |

### 4.2 `increase_lvgl_tick()`

**Signatur:** `static void increase_lvgl_tick(void *arg)`  
**Aufruf durch:** periodischen `esp_timer`-Callback — läuft in einer Timer-Aufgabe mit hoher Priorität, **nicht** in der LVGL-Aufgabe.

```c
static void increase_lvgl_tick(void *arg)
{
    lv_tick_inc(LVGL_TICK_PERIOD_MS);
}
```

Dies ist die einfachste Funktion im Modul. Sie erhöht den monotonen Millisekunden-Zähler von LVGL. LVGL verwendet dies intern für Animationen, Entprellung und Timer-Planung. Die Timer-Periode (`LVGL_TICK_PERIOD_MS`) ist in `tasks_def.h` definiert und beträgt typischerweise **5 ms**.

> ⚠️ **Kritische Einschränkung:** `lv_tick_inc()` ist die einzige LVGL-API, die sicher von außerhalb des LVGL-Tasks aufgerufen werden kann. Alle anderen LVGL-Aufrufe erfordern das Halten von `lvgl_api_lock`. Diese Funktion hält den Lock bewusst nicht.

---

## 5. Ablauf der LVGL-Initialisierung

```mermaid
flowchart TD
    START([board_init aufgerufen]) --> ACT[activity_manager_init]
    ACT --> BL[backlight_configure\nset brightness to 0]
    BL --> DRVCFG[Display driver configure\ne.g. ili9341_spi_configure]
    DRVCFG --> TCH[init_touch_controller]
    TCH --> INIT_LVGL

    subgraph INIT_LVGL["init_lvgl()"]
        direction TB
        LI[lv_init]
        LI --> PH[Get panel handle\nfrom display driver]
        PH --> CD[lv_display_create W x H Pixel]
        CD --> ALLOC

        subgraph ALLOC["Puffer-Zuweisung"]
            direction LR
            SB[Single Buffer\nheap_caps_malloc buf1]
            DB[Double Buffer\nheap_caps_malloc buf1 and buf2]
            SB -.->|DISPLAY_USE_DOUBLE_BUFFER_FLAG| DB
        end

        ALLOC --> SBF[lv_display_set_buffers\nPARTIAL-Rendermodus]
        SBF --> SCF[lv_display_set_color_format RGB565]
        SCF --> SFC[lv_display_set_flush_cb lvgl_flush_cb]
        SFC --> TIMER[esp_timer_create erstellen und starten\nincrease_lvgl_tick alle N ms]
        TIMER --> FLUSH_DONE

        subgraph FLUSH_DONE["Flush-Done-Mechanismus"]
            direction TB
            SPI_CB["SPI: on_color_trans_done registrieren\n→ notify_lvgl_flush_ready"]
            I80_CB["i80: i80_flush_ready_cb registrieren\n→ lv_display_flush_ready"]
            RGB_SEM["RGB: on_vsync registrieren\n→ VSYNC-Semaphore-Paar"]
        end

        FLUSH_DONE --> INDEV[lv_indev_t registrieren\ntouch / Buttons / Encoder / Schalter / Potentiometer]
        INDEV --> DONE([ESP_OK zurückgeben])
    end

    INIT_LVGL --> CEI[control_events_init]
    CEI --> BL2[backlight_set auf Standardpegel setzen]
    BL2 --> FINISH([board_init abgeschlossen])
```

---

## 6. Varianten der Anzeigeschnittstelle

Alle drei Bustypen für die Anzeigeschnittstelle werden innerhalb von `init_lvgl()` behandelt, aber die Signalisierung des abgeschlossenen Flush-Vorgangs unterscheidet sich deutlich.

### 6.1 SPI-Panels

**Boards:** `esp32s3_bzm_tft35_gt911` (ST7796), `pibot_pendant_v1_0` (ILI9341)

Bei SPI stellt die ESP-IDF-Ebene `esp_lcd` einen `on_color_trans_done`-Callback bereit, der von der SPI-ISR ausgelöst wird, wenn eine DMA-Übertragung abgeschlossen ist.

```mermaid
sequenceDiagram
    participant LVGL as LVGL-Task
    participant FCB as lvgl_flush_cb
    participant HW as SPI-DMA-Hardware
    participant ISR as on_color_trans_done-ISR
    participant NLF as notify_lvgl_flush_ready

    LVGL->>FCB: lv_timer_handler löst den Flush aus
    FCB->>HW: esp_lcd_panel_draw_bitmap()
    Note over HW: DMA-Übertragung läuft
    HW-->>ISR: Interrupt bei abgeschlossener Übertragung
    ISR->>NLF: Callback wird ausgelöst
    NLF->>LVGL: lv_display_flush_ready(disp)
    Note over LVGL: Der nächste Renderzyklus kann beginnen
```

Der Callback wird in `init_lvgl()` registriert:

```c
const esp_lcd_panel_io_callbacks_t cbs = {
    .on_color_trans_done = notify_lvgl_flush_ready,
};
esp_lcd_panel_io_register_event_callbacks(io_handle, &cbs, lvgl_display);
```

Der Callback selbst ist minimal — er leitet die Benachrichtigung über den abgeschlossenen Flush einfach an LVGL weiter und verwendet dafür den als `user_ctx` übergebenen Display-Handle:

```c
static bool notify_lvgl_flush_ready(esp_lcd_panel_io_handle_t panel_io,
                                    esp_lcd_panel_io_event_data_t *edata,
                                    void *user_ctx)
{
    lv_display_t *disp = (lv_display_t *)user_ctx;
    lv_display_flush_ready(disp);
    return false;
}
```

### 6.2 Intel-8080-Panels (i80)

**Boards:** `esp32s3_hmi43v3` (RM68120), `esp32s3_zx3d50ce02s_usrc_4832` (ST7796 i80)

Der i80-Bustreiber benachrichtigt das BSP über einen direkten void-Callback-Pointer (nicht über `esp_lcd_panel_io_callbacks_t`), den das BSP registriert, wenn es den Display-Treiber konfiguriert. Das Display-Treiber-Modul ruft `i80_flush_ready_cb()` aus seinem ISR-Kontext auf.

```mermaid
sequenceDiagram
    participant LVGL as LVGL-Task
    participant FCB as lvgl_flush_cb
    participant DRV as i80-Display-Treiber
    participant ISR as DMA-Fertig-ISR
    participant CB as i80_flush_ready_cb

    LVGL->>FCB: lv_timer_handler löst den Flush aus
    FCB->>DRV: esp_lcd_panel_draw_bitmap()
    Note over DRV: i80-DMA-Transfer
    DRV-->>ISR: Transfer abgeschlossen
    ISR->>CB: i80_flush_ready_cb()
    CB->>LVGL: lv_display_flush_ready(lvgl_display)
```

Der Callback verwendet direkt den auf Modulebene statischen Pointer `lvgl_display` (er hat kein `user_ctx`):

```c
static void i80_flush_ready_cb(void)
{
    lv_display_flush_ready(lvgl_display);
}
```

> Aus diesem Grund muss `lvgl_display` initialisiert werden, bevor der Display-Treiber Transfers auslöst. In der Praxis wird `i80_flush_ready_cb` erst ausgelöst, nachdem `init_lvgl()` `lvgl_display` gesetzt hat.

### 6.3 RGB-Parallel-Panels

**Board:** `esp32s3_8048s070c` (EK9716)

RGB-Panels streamen Pixeldaten kontinuierlich aus einem einzigen gemeinsamen Frame-Puffer. LVGL schreibt gerenderte Kacheln in diesen Puffer, während das Panel aktiv scannt — ohne Synchronisation führt das zu sichtbarem Tearing. Die Lösung ist ein **VSYNC-Semaphore-Paar**:

| Semaphore | Richtung | Bedeutung |
|---|---|---|
| `sem_gui_ready` | LVGL → ISR | LVGL meldet, dass es das Kachel geschrieben hat |
| `sem_vsync_end` | ISR → LVGL | Die ISR meldet, dass die VSYNC-Blanking-Periode erreicht ist |

```mermaid
sequenceDiagram
    participant LVGL as LVGL-Task (Kern 1)
    participant FCB as lvgl_flush_cb
    participant PANEL as RGB-Panel-DMA
    participant ISR as disp_on_vsync_event (ISR)

    Note over PANEL: Frame-Buffer kontinuierlich durchsuchen
    LVGL->>FCB: Render-Kachel bereit, Flush ausgelöst
    FCB->>FCB: Optional: lv_draw_sw_rgb565_swap
    FCB->>sem_gui_ready: xSemaphoreGive (Kachel bereit)
    ISR-->>sem_gui_ready: xSemaphoreTakeFromISR (wartet auf Kachel)
    Note over ISR: VSYNC-Blanking-Intervall beginnt
    ISR->>sem_vsync_end: xSemaphoreGiveFromISR
    FCB->>sem_vsync_end: xSemaphoreTake (blockiert bis VSYNC)
    FCB->>PANEL: esp_lcd_panel_draw_bitmap (sicherer Bereich)
    FCB->>LVGL: lv_display_flush_ready
```

Beide Semaphore werden in `init_lvgl()` als binäre Semaphore erstellt:

```c
sem_vsync_end = xSemaphoreCreateBinary();
sem_gui_ready = xSemaphoreCreateBinary();
```

Der VSYNC-Callback wird am RGB-Panel registriert:

```c
esp_lcd_rgb_panel_event_callbacks_t cbs = {
    .on_vsync = disp_on_vsync_event,
};
esp_lcd_rgb_panel_register_event_callbacks(disp_panel, &cbs, NULL);
```

> ⚠️ **Hinweis zum Speicher:** Auf `esp32s3_8048s070c` werden die Zeichenpuffer aus dem **SPIRAM** allokiert (`MALLOC_CAP_SPIRAM`), da der große RGB-Framebuffer den DMA-fähigen IRAM erschöpft. Alle anderen Boards verwenden `MALLOC_CAP_DMA`.

---

## 7. Zuweisungsstrategie für Frame-Buffer

LVGL arbeitet im **partiellen Render-Modus** (`LV_DISPLAY_RENDER_MODE_PARTIAL`). Es rendert jeweils ein rechteckiges Kachelstück in den Zeichenpuffer und überträgt diesen anschließend an die Hardware. Die Puffergröße stellt daher einen Kompromiss zwischen Speicherverbrauch und Flush-Häufigkeit dar.

```mermaid
graph LR
    subgraph "Berechnung der Puffergröße"
        direction TB
        W["DISPLAY_WIDTH_PX"]
        L["DISPLAY_BUFFER_LINES_NB\noder DISP_BUF_SIZE_BYTES"]
        C["sizeof(lv_color16_t) = 2 Byte"]
        W --> SIZE["draw_buf_size\n= W x Zeilen x 2"]
        L --> SIZE
        C --> SIZE
    end

    subgraph "Auswahl des Speicherbereichs"
        direction TB
        DMA["MALLOC_CAP_DMA\nSPI- und i80-Boards"]
        PSRAM["MALLOC_CAP_SPIRAM\nRGB-Board: nur 8048s070c"]
    end

    subgraph "Pufferanzahl"
        direction TB
        SINGLE["Einzelpuffer\nbuf2 = NULL"]
        DOUBLE["Doppelpuffer\nDISPLAY_USE_DOUBLE_BUFFER_FLAG"]
    end

    SIZE --> DMA
    SIZE --> PSRAM
    DMA --> SINGLE
    DMA --> DOUBLE
    PSRAM --> SINGLE
    PSRAM --> DOUBLE
```

**Double Buffering** (`DISPLAY_USE_DOUBLE_BUFFER_FLAG`) ermöglicht es LVGL, in einen Puffer zu rendern, während die DMA den anderen überträgt. Dies verbessert den Durchsatz, verdoppelt aber den Speicherverbrauch des Zeichenpuffers.

Alle Allokationsfehler werden überprüft und protokolliert:

```c
lvgl_buf1 = heap_caps_malloc(draw_buf_size, MALLOC_CAP_DMA);
if (!lvgl_buf1) {
    esp3d_log_e("Failed to allocate draw buffer 1");
    return ESP_ERR_NO_MEM;
}
```

Wenn bei aktiviertem Double Buffering die Allokierung des zweiten Puffers fehlschlägt, wird `lvgl_buf1` vor der Rückgabe freigegeben, um ein Speicherleck zu verhindern.

---

## 8. Tick-Timer

LVGL benötigt einen monoton steigenden Millisekunden-Zähler, um Timer, Animationen und die Entprellung der Eingaben zu betreiben.

```mermaid
sequenceDiagram
    participant ET as esp_timer (Task mit hoher Priorität)
    participant TK as increase_lvgl_tick
    participant LV as LVGL-Internas
    participant UIT as tft_ui_task
    participant LH as lv_timer_handler

    loop Jedes LVGL_TICK_PERIOD_MS (typischerweise 5 ms)
        ET->>TK: löst Callback aus
        TK->>LV: lv_tick_inc(LVGL_TICK_PERIOD_MS)
    end

    loop UI-Task-Schleife (~5-100 ms adaptive Verzögerung)
        UIT->>LH: lv_timer_handler()
        LH->>LV: prüft lv_tick_get() auf fällige Timer
        LH-->>UIT: gibt ms bis zum nächsten fälligen Timer zurück
    end
```

Der Timer wird einmalig in `init_lvgl()` erstellt und gestartet:

```c
const esp_timer_create_args_t lvgl_tick_timer_args = {
    .callback = &increase_lvgl_tick,
    .name     = "lvgl_tick"
};
esp_timer_create(&lvgl_tick_timer_args, &lvgl_tick_timer);
esp_timer_start_periodic(lvgl_tick_timer, LVGL_TICK_PERIOD_MS * 1000); // period in µs
```

`LVGL_TICK_PERIOD_MS` ist in `tasks_def.h` definiert. Der `esp_timer` wird von einem eigenen FreeRTOS-Task mit hoher Priorität ausgelöst, unabhängig vom LVGL-Task. Dadurch ist sichergestellt, dass die LVGL-Uhr weiterläuft, auch wenn `lv_timer_handler()` verzögert wird.

---

## 9. Registrierung der Eingabegeräte

Eingabegeräte werden am Ende von `init_lvgl()` registriert. Jedes LVGL-Eingabegerät (`lv_indev_t`) wird erstellt, sein Typ und sein Lese-Callback werden festgelegt und es wird der logischen Anzeige zugeordnet.

```mermaid
graph TD
    INIT[init_lvgl Ende]

    subgraph "Alle Boards mit ESP3D_TOUCH_FEATURE"
        T["lv_indev_create\nlv_indev_set_type → LV_INDEV_TYPE_POINTER\nlv_indev_set_read_cb → touch_read_cb\nLesetimer-Periode = 10 ms"]
    end

    subgraph "nur pibot_pendant_v1_0"
        B["LV_INDEV_TYPE_BUTTON\nbutton_read_cb\n3 virtuelle Punkte bei -1,-1"]
        E["LV_INDEV_TYPE_ENCODER\nencoder_read_cb\nAdaptive Geschwindigkeitsbegrenzung"]
        SW["LV_INDEV_TYPE_BUTTON\nswitch_read_cb\n4 virtuelle Punkte bei -1,-1"]
        P["LV_INDEV_TYPE_POINTER\npotentiometer_read_cb\nAdaptiver ADC-Schwellwert"]
    end

    INIT --> T
    INIT --> B
    INIT --> E
    INIT --> SW
    INIT --> P
```

**Touch-Abfragerate** ist explizit auf 10 ms gesetzt (sie überschreibt die Standard-Aktualisierungsperiode von LVGL), um zu verhindern, dass schnelle Druck-/Loslass-Zyklen verloren gehen:

```c
lv_timer_set_period(lv_indev_get_read_timer(touch_indev), 10);
```

**Tasten- und Schaltergeräte** verwenden `LV_INDEV_TYPE_BUTTON` mit virtuellen Punktkoordinaten `{-1, -1}` — die Ereignisse werden direkt an den aktiven Bildschirm über `lv_obj_send_event()` weitergeleitet, wobei der Hit-Test-Mechanismus von LVGL umgangen wird. Die Implementierungen der Lese-Callbacks befinden sich in [`bsp_board_initialization_inputs.md`](bsp_board_initialization_inputs.md).

**Encoder** verwendet ein adaptives Geschwindigkeitsmodell: Das Intervall zwischen den Ereignissen wird gemessen und mit drei Geschwindigkeitsschwellwerten (`ENCODER_SPEED_THRESHOLD_SLOW/NORMAL/FAST_MS`) verglichen, woraus minimale Intervalle von 80 / 40 / 20 / 10 ms gewählt werden. Pro Aufruf eines Lese-Callbacks werden höchstens 5 Ereignisse weitergeleitet, um eine Überlastung von LVGL zu verhindern.

**Potentiometer** verwendet eine adaptive ADC-Schwelle: Nach einem konfigurierbaren Inaktivitätszeitraum (`POT_INACTIVITY_THRESHOLD_MS`) wird eine höhere Schwelle (`POT_WAKE_THRESHOLD_MAPPED`) angewendet, um ADC-Rauschoscillationen zu unterdrücken, wenn der Knopf nicht gedreht wird. Die Erkennung von Richtungswechseln senkt die Schwelle bei aktiver Nutzung für schnelle Reaktionen ab.

---

## 10. Integration des Activity Manager

Jeder Lese-Callback für Eingaben ist mit `activity_manager` integriert, um einen Dimm- und Aufweckablauf des Bildschirms zu realisieren. Das Muster ist bei allen Eingabetypen einheitlich:

```mermaid
flowchart TD
    READ[Rohen Hardware-Zustand lesen]
    TRANSITION{State transition\ndetected?}
    PROCESS[activity_process_event]
    WAKEUP{Returns false?\nSystem was sleeping}
    CONSUME[Consume event\ndata.state = RELEASED\nSet consumed_for_wakeup = true]
    NORMAL[Report event normally\ndata.state = PRESSED or KEY]
    RELEASE_CHECK{Release of a\nconsumed press?}
    IGNORE[Ignore release\nClear consumed_for_wakeup]
    REPORT_RELEASE[Report release normally\ncall activity_process_event]
    NOOP[Report current state only\nno activity notification]

    READ --> TRANSITION
    TRANSITION -->|Kein Wechsel| NOOP
    TRANSITION -->|Neuer Tastendruck oder Taste| PROCESS
    PROCESS --> WAKEUP
    WAKEUP -->|Ja - Aufweckdruck| CONSUME
    WAKEUP -->|Nein - normaler Druck| NORMAL
    TRANSITION -->|Loslassen| RELEASE_CHECK
    RELEASE_CHECK -->|Ja - wurde verworfen| IGNORE
    RELEASE_CHECK -->|Nein - normales Loslassen| REPORT_RELEASE
```

Das entscheidende Invariantum: **Der erste Touch/Druck nach dem Aufwachen wird verbraucht und niemals an LVGL weitergeleitet**. Dadurch werden unbeabsichtigte Interaktionen mit der Benutzeroberfläche verhindert, wenn der Benutzer das Display nur aufwecken möchte. Die statische Variable `touch_consumed_for_wakeup` (und `button_consumed_for_wakeup[]` für Boards mit mehreren Tasten) verfolgt dies über die Aufrufe des Lese-Callbacks hinweg.

---

## 11. Integration der Snapshot-Funktion

Wenn `ESP3D_SNAPSHOT_FEATURE` zur Compile-Zeit aktiviert ist, fängt `lvgl_flush_cb` die Pixeldaten ab, sobald sie ausgegeben werden, und schreibt sie in eine Datei. So wird der rohe Framebuffer-Inhalt erfasst, ohne dass ein separater DMA-Readback-Vorgang nötig ist.

```mermaid
flowchart LR
    FCB[lvgl_flush_cb aufgerufen] --> SNP{g_snapshot.ongoing?}
    SNP -->|Nein| SKIP[Mit\nnormalem Flush fortfahren]
    SNP -->|Ja| MUTEX[xSemaphoreTake\ng_snapshot.mutex timeout=0]
    MUTEX -->|Nicht erhalten| SKIP
    MUTEX -->|Erhalten| WRITE[Pixeldaten in\n120-Byte-Blöcken in\ng_snapshot.file schreiben]
    WRITE --> CHECK{bytes_written\n== total_bytes?}
    CHECK -->|Fehler oder ferror| ERR[Fehler-Flag setzen\nongoing-Flag löschen]
    CHECK -->|OK| COUNT[captured_pixels erhöhen]
    COUNT --> COMPLETE{captured_pixels\n>= expected_pixels?}
    COMPLETE -->|Ja| DONE[ongoing-Flag zurücksetzen\nSnapshot abgeschlossen]
    COMPLETE -->|Nein| REL[xSemaphoreGive\nErfassung fortsetzen]
    DONE --> REL
    ERR --> REL
    REL --> SKIP
```

Der Snapshot wird in **120-Byte-Chunks** geschrieben, um große Stack-Allokierungen im Flush-Callback zu vermeiden. Der Zugriff auf den Mutex erfolgt ohne Blockierung (`timeout = 0`), damit ein verpasster Flush den LVGL-Task nicht anhält; in diesem Fall wird der Chunk stillschweigend übersprungen.

Weitere Details zur State-Machine des Snapshots (`g_snapshot`, `snapshot_state_t`) finden Sie im BSP-Snapshot-Header unter `boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h`.

---

## 12. Exportierte Zugriffsfunktionen

Die `board_init.c` jedes Boards stellt eine Reihe von `extern`-C-Funktionen bereit, mit denen die höhere UI-Schicht (`ESP3DXUi`, `tft_ui_task`) mit LVGL interagieren kann, ohne von internen statischen Elementen abhängig zu sein:

| Funktion | Gibt zurück | Guard | Zweck |
|---|---|---|---|
| `get_lvgl_display()` | `lv_display_t *` | `ESP3D_DISPLAY_FEATURE` | Das logische LVGL-Display-Objekt |
| `get_lvgl_lock()` | `_lock_t *` | `ESP3D_DISPLAY_FEATURE` | Mutex für alle LVGL-API-Aufrufe |
| `get_touch_indev()` | `lv_indev_t *` | `ESP3D_TOUCH_FEATURE` | Handle des Touch-Eingabegeräts |
| `get_button_indev()` | `lv_indev_t *` | `ESP3D_HARDWARE_BUTTONS_FEATURE` | Eingabegerät für Tasten (nur pibot) |
| `get_encoder_indev()` | `lv_indev_t *` | `ESP3D_HARDWARE_ENCODER_FEATURE` | Eingabegerät für den Encoder (nur pibot) |
| `get_switch_indev()` | `lv_indev_t *` | `ESP3D_HARDWARE_SWITCH_FEATURE` | Eingabegerät für Schalter (nur pibot) |
| `get_potentiometer_indev()` | `lv_indev_t *` | `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | Eingabegerät für Potentiometer (nur pibot) |

Alle Zugriffsfunktionen geben `NULL` zurück, wenn `ESP3D_DISPLAY_FEATURE` deaktiviert ist oder das entsprechende Feature-Flag nicht gesetzt ist, sodass Aufrufer die Verfügbarkeit der Hardware zur Laufzeit prüfen können.

---

## 13. Integration in die LVGL-Task-Schleife

Nachdem `board_init()` zurückgegeben hat, startet `ESP3DXUi` den Task `tft_ui_task` (definiert in `main/display/esp3d_x_ui.cpp`). Dieser Task ist der **einzige Kontext**, der `lv_timer_handler()` aufruft.

```mermaid
sequenceDiagram
    participant BI as board_init()
    participant XUI as ESP3DXUi
    participant UIT as tft_ui_task (Core 1)
    participant LOCK as lvgl_api_lock
    participant LH as lv_timer_handler
    participant TICK as increase_lvgl_tick (Timer-ISR)

    BI->>BI: init_lvgl() abgeschlossen
    Note over BI: LVGL bereit, Tick-Timer läuft
    BI-->>XUI: board_init gibt ESP_OK zurück
    XUI->>UIT: xTaskCreatePinnedToCore (Core 1)

    loop Alle 5-100 ms (adaptiv)
        TICK->>TICK: lv_tick_inc(LVGL_TICK_PERIOD_MS)
        UIT->>LOCK: _lock_acquire(lvgl_lock)
        UIT->>UIT: esp3dXValues.handle()
        UIT->>LH: lv_timer_handler()
        LH-->>UIT: ms bis zum nächsten Timer
        UIT->>LOCK: _lock_release(lvgl_lock)
        UIT->>UIT: vTaskDelay(clamped 5-100 ms)
    end
```

Der `tft_ui_task` meldet der Boot-Sequenz nach dem ersten vollständigen Renderdurchlauf ebenfalls über `notifyFirstFrameRendered()`, wodurch jede Startlogik wieder freigegeben wird, die warten muss, bis das Display sichtbar ist.

---

## 14. Board-Vergleichsmatrix

| Eigenschaft | `8048s070c` | `bzm_tft35_gt911` | `hmi43v3` | `zx3d50ce02s` | `pibot_pendant_v1_0` |
|---|---|---|---|---|---|
| Display-Schnittstelle | RGB | SPI | i80 | i80 | SPI |
| Display-Treiber | EK9716 | ST7796 | RM68120 | ST7796 i80 | ILI9341 |
| Mechanismus für Flush-Abschluss | VSYNC-Semaphore | SPI-DMA-Callback | i80-ISR-Callback | i80-ISR-Callback | SPI-DMA-Callback |
| Pufferspeicher | SPIRAM | DMA IRAM | DMA IRAM | DMA IRAM | DMA IRAM |
| Doppelpuffer | Konfigurierbar | Konfigurierbar | Konfigurierbar | Konfigurierbar | Konfigurierbar |
| Touch-IC | GT911 | GT911 | FT5x06 | FT5x06 | FT6336U |
| Skalierung der Touch-Koordinaten | Skalierung auf DISPLAY_W/H | Direkt | Direkt | Direkt | Direkt |
| Tasten registriert | — | — | — | — | 3 |
| Encoder registriert | — | — | — | — | ✓ |
| 4-Stufen-Schalter registriert | — | — | — | — | ✓ |
| Potentiometer registriert | — | — | — | — | ✓ |
| IO-Expander erforderlich | — | — | TCA9554 | — | — |
| `bsp_accessFs/releaseFs` | ✓ PCLK-Drosselung | — | — | — | — |

### `bsp_accessFs` / `bsp_releaseFs` (nur RGB-Panel)

Wenn `ESP3D_PATCH_FS_ACCESS_RELEASE` auf `esp32s3_8048s070c` aktiviert ist, reduzieren Zugriffe auf die SD-Karte den Pixeltakt des RGB-Panels auf `DISPLAY_PATCH_FS_FREQ_HZ`, um Buskonflikte zu vermeiden, und stellen ihn beim Freigeben wieder auf `DISPLAY_PCLK_FREQ_HZ` ein. Nach jedem Übergang wird ein kurzes `vTaskDelay` ausgeführt. Diese Funktionen werden von der Dateisystemebene aufgerufen und sind nicht selbst Teil von `init_lvgl()`.

---

## 15. Nebenläufigkeit und Threadsicherheit

```mermaid
graph TD
    subgraph "Kern 0"
        C0["Network / BT / Serial tasks\n(no LVGL access)"]
    end

    subgraph "Kern 1"
        UIT["tft_ui_task\nlv_timer_handler - requires lock\nesp3dXValues.handle - requires lock"]
    end

    subgraph "Timer task (hohe Priorität)"
        TK["increase_lvgl_tick\nlv_tick_inc - no lock needed\nISR-safe by LVGL design"]
    end

    subgraph "ISR-Kontext"
        ISR1["SPI on_color_trans_done\n→ lv_display_flush_ready\nISR-safe LVGL call"]
        ISR2["i80_flush_ready_cb\n→ lv_display_flush_ready\nISR-safe LVGL call"]
        ISR3["disp_on_vsync_event\n→ xSemaphoreGiveFromISR\nFreeRTOS ISR API only"]
    end

    LOCK["lvgl_api_lock\n_lock_t (C11 mutex)"]

    UIT -->|vorher sperren / danach freigeben| LOCK
    TK -.->|kein Lock erforderlich| LOCK
    ISR1 -.->|ISR-sicherer LVGL-Aufruf| LOCK
    ISR2 -.->|ISR-sicherer LVGL-Aufruf| LOCK
    ISR3 -.->|kein LVGL-Aufruf ausgeführt| LOCK
```

**Regeln für Entwickler:**

1. **`lv_tick_inc()`** — darf aus jedem Kontext aufgerufen werden, einschließlich ISR, kein Lock erforderlich.
2. **`lv_display_flush_ready()`** — LVGL dokumentiert dies als sicher aus dem ISR-Kontext.
3. **Alle anderen `lv_*`-APIs** — müssen mit gehaltenem `lvgl_api_lock` aufgerufen werden (`_lock_acquire` / `_lock_release`).
4. **LVGL niemals direkt aus `board_init()` aufrufen** — `init_lvgl()` richtet die Strukturen ein, startet aber nicht die Rendering-Schleife. `tft_ui_task` ist zu diesem Zeitpunkt noch nicht gestartet, daher wird während der Initialisierung kein Lock benötigt.
5. **Keine aufwendigen Operationen in den Callbacks zum Lesen der Eingaben ausführen** — diese werden innerhalb von `lv_timer_handler()` ausgeführt, während der LVGL-Lock gehalten wird, was die Bildrate direkt beeinträchtigt. Siehe die LVGL-Einschränkungen in `CLAUDE.md`.

---

## 16. Verwandte Module

| Modul | Beziehung |
|---|---|
| [`bsp_board_initialization.md`](bsp_board_initialization.md) | Elternmodul — steuert `init_lvgl()` innerhalb von `board_init()` |
| [`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md) | Abhängigkeit — stellt die von `init_lvgl()` verwendeten Panel- und IO-Handles für ILI9341 / ST7796 bereit |
| [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) | Abhängigkeit — stellt die Panel-Handles für RM68120 / ST7796-i80 und die Flush-Ready-Benachrichtigung bereit |
| [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) | Abhängigkeit — stellt das RGB-Panel-Handle für EK9716 bereit |
| [`bsp_touch_controllers.md`](bsp_touch_controllers.md) | Abhängigkeit — GT911-, FT5x06- und FT6336U-Treiber werden vor `init_lvgl()` initialisiert |
| [`bsp_physical_inputs.md`](bsp_physical_inputs.md) | Abhängigkeit — Treiber `phy_buttons`, `phy_encoder`, `phy_switch`, `phy_potentiometer` |
| [`bsp_control_events.md`](bsp_control_events.md) | Geschwistermodul — definiert `control_event_t`, benutzerdefinierte LVGL-Ereigniscodes, die in den Eingabe-Callbacks verwendet werden |
| [`bsp_io_expanders.md`](bsp_io_expanders.md) | Abhängigkeit — Der TCA9554-Expander auf `hmi43v3` muss vor Touch und Display betriebsbereit sein |
| [`bsp_bus_drivers.md`](bsp_bus_drivers.md) | Abhängigkeit — I2C-Bustreiber (`bus_i2c_init`), der von der Initialisierung des Touch-Controllers verwendet wird |
| [`bsp.md`](bsp.md) | BSP-Übersicht auf oberster Ebene — vollständige Karte der Hardware-Abstraktionsschicht |
| [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Architekturreferenz — SPI- vs. RGB-Treibermodell, Orientierungsmathematik, Pixelkonventionen in `gfx.c` |
