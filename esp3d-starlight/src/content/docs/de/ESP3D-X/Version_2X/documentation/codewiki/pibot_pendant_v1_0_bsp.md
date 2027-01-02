---
title: "PiBot Pendant v1.0 — Board Support Package (BSP)"
---

# PiBot Pendant v1.0 — Board Support Package (BSP)

Das Modul `pibot_pendant_v1_0_bsp` ist die Hardware-Abstraktionsschicht für das Board **PiBot CNC Pendant v1.0**. Es initialisiert jede Hardwarekomponente auf dem Handbediengerät — Display, Touch, physische Tasten, Drehgeber, 4-Stellungsschalter, analogen Potentiometer, Buzzer und Hintergrundbeleuchtung — und bindet jedes Peripheriegerät in das LVGL-Subsystem für Eingabegeräte ein, damit der Rest der Firmware nur noch mit reinen UI-Events arbeiten kann, ohne etwas über die zugrunde liegende Hardware wissen zu müssen.

Innerhalb der Familie der unterstützten Boards ist dies das BSP mit den meisten Eingabemöglichkeiten: Es ist das einzige Board, das gleichzeitig ein kapazitives Touchpanel, physische Tasten, einen Drehgeber, einen Mehrstellungsschalter und ein analoges Potentiometer unterstützt.

---

## Inhaltsverzeichnis

1. [Moduldateien](#1-moduldateien)
2. [Hardwareübersicht](#2-hardwareübersicht)
3. [Architektur](#3-architektur)
4. [Details zu den Komponenten](#4-details-zu-den-komponenten)
   - 4.1 [board\_init.c — Hauptinitialisierung](#41-board_initc--master-initialisierung)
   - 4.2 [control\_event.h — Einheitliche Event-Struktur](#42-control_eventh--einheitliche-event-struktur)
   - 4.3 [control\_types.c — Registrierung benutzerdefinierter LVGL-Events](#43-control_typesc--registrierung-eigener-lvgl-events)
   - 4.4 [esp3d\_snapshot.h — Zustand der Bildschirmaufnahme](#44-esp3d_snapshoth--zustand-der-bildschirmaufnahme)
5. [Initialisierungsablauf](#5-initialisierungsablauf)
6. [Eingabesysteme](#6-eingabesysteme)
   - 6.1 [Kapazitives Touch (FT6336U)](#61-kapazitive-touch-bedienung-ft6336u)
   - 6.2 [Physische Tasten](#62-physische-tasten)
   - 6.3 [Drehgeber](#63-drehgeber)
   - 6.4 [4-Stellungsschalter](#64-4-position-schalter)
   - 6.5 [Analoges Potentiometer](#65-analoges-potentiometer)
7. [Display-Pipeline](#7-anzeigepipeline)
   - 7.1 [LVGL-Flush und DMA-Abschluss](#71-lvgl-flush-und-dma-abschluss)
   - 7.2 [Funktion zur Bildschirmaufnahme](#72-bildschirm-snapshot-funktion)
8. [Integration des Activity Manager](#8-integration-des-activity-manager)
9. [Benutzerdefinierte LVGL-Events](#9-benutzerdefinierte-lvgl-ereignisse)
10. [Feature-Flags](#10-feature-flags)
11. [Abhängigkeiten](#11-abhängigkeiten)
12. [Verwandte Module](#12-verwandte-module)

---

## 1. Moduldateien

| Datei | Zweck |
|------|---------|
| `boards/pibot_pendant_v1_0/components/bsp/board_init.c` | Hauptinitialisierung des Boards; alle LVGL-Callbacks |
| `boards/pibot_pendant_v1_0/components/bsp/control_event.h` | `control_event_t` — einheitliche Nutzlast für alle Eingabeereignisse |
| `boards/pibot_pendant_v1_0/components/bsp/control_types.c` | Registriert benutzerdefinierte LVGL-Event-Codes zur Laufzeit |
| `boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h` | `snapshot_state_t` — Struktur für den Zustand der Bildschirmaufnahme |

---

## 2. Hardwareübersicht

| Peripheriegerät | Bauteil / Schnittstelle | Feature-Flag |
|-----------|-----------------|--------------|
| Display | ILI9341 über SPI | `ESP3D_DISPLAY_FEATURE` |
| Hintergrundbeleuchtung | PWM über `disp_backlight` | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` |
| Touch | FT6336U über I2C | `ESP3D_TOUCH_FEATURE` |
| Physische Tasten | 3 GPIO-Tasten über `phy_buttons` | `ESP3D_HARDWARE_BUTTONS_FEATURE` |
| Drehgeber | Quadratur-Encoder über `phy_encoder` (PCNT) | `ESP3D_HARDWARE_ENCODER_FEATURE` |
| 4-Stellungsschalter | 4 GPIO-Eingänge über `phy_switch` | `ESP3D_HARDWARE_SWITCH_FEATURE` |
| Potentiometer | ADC über `phy_potentiometer` | `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` |
| Buzzer | LEDC-PWM über `buzzer` (Lautstärke = Tastverhältnis, `BUZZER_PWM_DUTY_PERCENT`) | `ESP3D_BUZZER_FEATURE` |

Das Display ILI9341 verwendet einen SPI-Bus (Treiber `disp_ili9341_spi`). Der kapazitive Touch-Controller FT6336U teilt sich einen I2C-Bus (`bus_i2c`), der mit dem in `board_config.h` definierten Pin-Paar `TOUCH_SDA_PIN` / `TOUCH_SCL_PIN` initialisiert wird.

---

## 3. Architektur

```mermaid
graph TD
    subgraph BSP["pibot_pendant_v1_0_bsp"]
        BI[board_init.c]
        CE[control_event.h]
        CT[control_types.c]
        SN[esp3d_snapshot.h]
    end

    subgraph HW_Drivers["Hardwaretreiber"]
        ILI[disp_ili9341_spi]
        BL[disp_backlight]
        FT[touch_ft6336u]
        I2C[bus_i2c]
        PENC[phy_encoder]
        PBTN[phy_buttons]
        PSWI[phy_switch]
        PPOT[phy_potentiometer]
        BUZ[buzzer]
    end

    subgraph LVGL_Layer["LVGL-Ebene"]
        LDISP[lv_display]
        LINDEV_T[Touch-Indev]
        LINDEV_B[Tasten-Indev]
        LINDEV_E[Encoder-Indev]
        LINDEV_S[Schalter-Indev]
        LINDEV_P[Potentiometer-Indev]
    end

    subgraph App["Anwendungsschicht"]
        AM[activity_manager]
        UI[ESP3DXUi / UIManager]
        SCR[Ansichten]
    end

    BI -->|konfiguriert| ILI
    BI -->|konfiguriert| BL
    BI -->|konfiguriert| FT
    BI -->|I2C-Bus initialisieren| I2C
    I2C --> FT
    BI -->|konfiguriert| PENC
    BI -->|konfiguriert| PBTN
    BI -->|konfiguriert| PSWI
    BI -->|konfiguriert| PPOT
    BI -->|konfiguriert| BUZ

    BI -->|lv_display_create| LDISP
    BI -->|lv_indev_create| LINDEV_T
    BI -->|lv_indev_create| LINDEV_B
    BI -->|lv_indev_create| LINDEV_E
    BI -->|lv_indev_create| LINDEV_S
    BI -->|lv_indev_create| LINDEV_P

    FT -.->|touch_ft6336u_read| LINDEV_T
    PBTN -.->|phy_buttons_read| LINDEV_B
    PENC -.->|phy_encoder_read| LINDEV_E
    PSWI -.->|phy_switch_read| LINDEV_S
    PPOT -.->|phy_potentiometer_read| LINDEV_P

    CE -->|Payload-Typ| LINDEV_B
    CE -->|Payload-Typ| LINDEV_E
    CE -->|Payload-Typ| LINDEV_S
    CE -->|Payload-Typ| LINDEV_P
    CT -->|registriert eigene Ereignisse| LVGL_Layer

    LINDEV_T -->|LV_EVENT_PRESSED| SCR
    LINDEV_B -->|LV_EVENT_PRESSED/RELEASED + control_event_t| SCR
    LINDEV_E -->|LV_EVENT_KEY + control_event_t| SCR
    LINDEV_S -->|LV_EVENT_SWITCH_PRESSED/RELEASED + control_event_t| SCR
    LINDEV_P -->|LV_EVENT_POTENTIOMETER_CHANGED + control_event_t| SCR

    BI -->|activity_manager_init| AM
    AM -.->|activity_process_event| LINDEV_T
    AM -.->|activity_process_event| LINDEV_B
    AM -.->|activity_process_event| LINDEV_E
    AM -.->|activity_process_event| LINDEV_S
    AM -.->|activity_process_event| LINDEV_P

    SN -.->|g_snapshot| BI

    UI -->|get_lvgl_display| BI
    UI -->|get_lvgl_lock| BI
    UI -->|get_touch_indev| BI
    UI -->|get_button_indev| BI
    UI -->|get_encoder_indev| BI
    UI -->|get_switch_indev| BI
    UI -->|get_potentiometer_indev| BI
```

---

## 4. Details zu den Komponenten

### 4.1 `board_init.c` — Master-Initialisierung

Diese einzige Datei ist der Einstiegspunkt für die gesamte Hardware des Handbediengeräts. Sie umfasst:

- **Statische Variablen auf Modulebene** (alle durch Feature-Flags geschützt): `lvgl_display`, `lvgl_buf1/2`, `lvgl_tick_timer` und je ein `lv_indev_t *` pro Eingabegerät.
- **`board_init()`** — die einzige Funktion, die von der äußeren Firmware aufgerufen wird (über `board_init.h`). Sie führt die vollständige Hardware-Initialisierungssequenz in einer strikten Abhängigkeitsreihenfolge aus (siehe §5).
- **LVGL-Flush-Pipeline** — `lvgl_flush_cb()` + `notify_lvgl_flush_ready()` (siehe §7).
- **Fünf LVGL-Lese-Callbacks** — je einer pro Eingabegerät (siehe §6).
- **Zugriffsfunktionen** — `get_lvgl_display()`, `get_lvgl_lock()`, `get_touch_indev()` usw., die von `ESP3DXUi` beim Start des UI-Tasks aufgerufen werden.

```c
// Public API exposed by board_init.c
esp_err_t      board_init(void);
const char    *board_get_name(void);
const char    *board_get_version(void);

lv_display_t  *get_lvgl_display(void);
_lock_t        *get_lvgl_lock(void);

lv_indev_t    *get_touch_indev(void);         // ESP3D_TOUCH_FEATURE
lv_indev_t    *get_button_indev(void);        // ESP3D_HARDWARE_BUTTONS_FEATURE
lv_indev_t    *get_encoder_indev(void);       // ESP3D_HARDWARE_ENCODER_FEATURE
lv_indev_t    *get_switch_indev(void);        // ESP3D_HARDWARE_SWITCH_FEATURE
lv_indev_t    *get_potentiometer_indev(void); // ESP3D_HARDWARE_POTENTIOMETER_FEATURE
```

### 4.2 `control_event.h` — Einheitliche Event-Struktur

Alle Nicht-Touch-Eingabegeräte (Tasten, Encoder, Schalter, Potentiometer) melden Ereignisse an die aktive LVGL-Ansicht mithilfe einer gemeinsamen Payload. Der Zeiger auf diese Struktur wird als Argument `user_data` an `lv_obj_send_event()` übergeben.

```c
typedef struct {
    lv_indev_t       *indev;          // LVGL indev handle that originated this event
    uint32_t          btn_id;         // Button/switch channel index (0-based)
    lv_indev_type_t   type;           // LV_INDEV_TYPE_BUTTON / ENCODER / POINTER
    control_family_t  family_id;      // Which physical input family
    int32_t           steps;          // Encoder clicks (+-1) or potentiometer mapped value (0-100)
    uint32_t          press_duration; // Milliseconds since the corresponding PRESSED event
} control_event_t;
```

`control_family_t` ist in `control_types.h` deklariert und listet `CONTROL_FAMILY_BUTTONS`, `CONTROL_FAMILY_ENCODER`, `CONTROL_FAMILY_SWITCH`, `CONTROL_FAMILY_POTENTIOMETER` auf. Ansichten verwenden `family_id`, um zu unterscheiden, welches physische Gerät das Ereignis gesendet hat, wenn mehrere Indevs denselben LVGL-Event-Code nutzen (z. B. lösen sowohl der Button-Indev als auch der Schalter-Indev `LV_EVENT_PRESSED` aus).

### 4.3 `control_types.c` — Registrierung eigener LVGL-Events

LVGL definiert nur eine feste Menge integrierter Event-Codes. Um Zustandsänderungen von Schaltern und Potentiometern sauber auszudrücken, werden nach `lv_init()` drei zusätzliche Codes zur Laufzeit registriert:

| Globale Variable | Wert beim Start | Zugewiesen durch |
|----------------|---------------|-------------|
| `LV_EVENT_SWITCH_PRESSED` | `LV_EVENT_ALL` (Sentinele) | `lv_event_register_id()` |
| `LV_EVENT_SWITCH_RELEASED` | `LV_EVENT_ALL` | `lv_event_register_id()` |
| `LV_EVENT_POTENTIOMETER_CHANGED` | `LV_EVENT_ALL` | `lv_event_register_id()` |

`control_events_init()` wird am Ende von `init_lvgl()` aufgerufen (innerhalb von `board_init()`). Nach dem Aufruf enthalten alle drei globalen Variablen eindeutige `lv_event_code_t`-Werte, die mit `lv_obj_add_event_cb()` und `lv_obj_send_event()` überall in der Anwendung verwendet werden können. Verwendungsbeispiele siehe §9.

### 4.4 `esp3d_snapshot.h` — Zustand der Bildschirmaufnahme

Wenn `ESP3D_SNAPSHOT_FEATURE` aktiviert ist, fängt der Flush-Callback die rohen Pixeldaten ab, die LVGL an das Display sendet, und sammelt sie in einer Datei. Das gesamte Snapshot-Subsystem wird über eine einzige globale Struktur koordiniert:

```c
typedef struct {
    FILE                *file;             // Open file receiving pixel data
    volatile bool        error;            // Set on any write failure
    uint32_t             expected_pixels;  // Total pixels in one full frame
    volatile uint32_t    captured_pixels;  // Running count of pixels written
    SemaphoreHandle_t    mutex;            // Guards concurrent flush access
    volatile bool        initialized;      // Snapshot system ready
    volatile bool        ongoing;          // A capture is in progress
} snapshot_state_t;

extern snapshot_state_t g_snapshot;
```

Das Flag `ongoing` ist das einzige Tor: Der Flush-Callback prüft es atomar, bevor er versucht, die Mutex zu sperren. Pixeldaten werden in Blöcken von bis zu 120 Bytes geschrieben, um innerhalb des sicheren Grenzwerts für den Stack-Puffer auf eingebetteten Zielen zu bleiben (siehe Speicherbeschränkungen in CLAUDE.md). Wenn `captured_pixels >= expected_pixels` gilt, wird `ongoing` gelöscht und die Aufnahme wird gestoppt.

Siehe das Modul ``lvgl_system`` für die Snapshot-API auf höherer Ebene (`esp3d_snapshot_deinit`).

---

## 5. Initialisierungsablauf

`board_init()` wird einmal vom Einstiegspunkt der Anwendung ausgeführt, bevor die LVGL-UI-Task startet. Die Reihenfolge ist durch die Hardware-Abhängigkeiten festgelegt.

```mermaid
flowchart TD
    A([board_init]) --> AM[activity_manager_init]
    AM --> BL["backlight_configure\n+ backlight_set(0)"]
    BL --> DISP[ili9341_spi_configure]
    DISP --> TOUCH["init_touch_controller\nbus_i2c_init -> touch_ft6336u_configure"]
    TOUCH --> BTN[phy_buttons_configure]
    BTN --> ENC[phy_encoder_configure]
    ENC --> SWI[phy_switch_configure]
    SWI --> POT[phy_potentiometer_configure]
    POT --> BUZ[buzzer_configure]
    BUZ --> LVGL[init_lvgl]

    subgraph init_lvgl["init_lvgl()"]
        L1[lv_init] --> L2[lv_display_create]
        L2 --> L3["heap_caps_malloc buf1\n+/- buf2 mit MALLOC_CAP_DMA"]
        L3 --> L4["lv_display_set_buffers\nLV_DISPLAY_RENDER_MODE_PARTIAL"]
        L4 --> L5[lv_display_set_flush_cb --> lvgl_flush_cb]
        L5 --> L6["esp_timer_create\nincrease_lvgl_tick bei LVGL_TICK_PERIOD_MS"]
        L6 --> L7["esp_lcd_panel_io_register_event_callbacks\n-> notify_lvgl_flush_ready"]
        L7 --> L8["lv_indev_create x5\nTouch / Taste / Encoder / Schalter / Potentiometer"]
        L8 --> L9[control_events_init]
    end

    LVGL --> DONE([Initialisierung abgeschlossen])

    style AM fill:#e8f4f8
    style LVGL fill:#f0f7e6
    style init_lvgl fill:#f0f7e6
    style DONE fill:#d4edda
```

**Fehlerbehandlung**: Jeder Schritt prüft `ret != ESP_OK` und bricht sofort mit einer Fehlermeldung ab. Der Aufrufer (`ESP3DX::begin()`) ist dafür verantwortlich, den Start anzuhalten, wenn die Board-Initialisierung fehlschlägt.

**Backlight** wird vor der Display-Initialisierung auf 0 gesetzt, damit der Benutzer während der Initialisierungssequenz niemals unverständliche Zeichen am Panel sieht. Der Wert wird später von der UI-Schicht auf den konfigurierten Helligkeitswert angehoben, sobald der erste Bildschirm gerendert ist.

---

## 6. Eingabesysteme

Alle Eingabegeräte werden von LVGLs internem Timer über ihre registrierten Lese-Callbacks abgefragt. Die Abtastperiode für jeden indev verwendet die Standard-Auffrischungsperiode von LVGL, **außer** beim Touch-indev, dessen Timer ausdrücklich auf **10 ms** verkürzt wird, um die Wahrscheinlichkeit zu verringern, schnelle Druck-/Loslass-Zyklen zu verpassen.

### 6.1 Kapazitive Touch-Bedienung (FT6336U)

**Callback**: `touch_read_cb()`  
**LVGL-Typ**: `LV_INDEV_TYPE_POINTER`  
**Abtastperiode**: 10 ms (gegen den Standardwert überschrieben)

Der Callback implementiert eine Flankenerkennung, um LVGL nicht mit wiederholten pressed/released-Übergängen zu überfluten:

```mermaid
stateDiagram-v2
    [*] --> Released

    Released --> WakeUp : gedrückt UND activity_process_event() == false
    Released --> Pressed : gedrückt UND activity_process_event() == true

    WakeUp --> ConsumedHold : weiterhin gedrückt (RELEASED an LVGL melden)
    ConsumedHold --> Released : losgelassen - Loslassen ignorieren

    Pressed --> Pressed : weiterhin gedrückt (Position bei jedem Abfragen melden)
    Pressed --> Released : losgelassen - activity_process_event()
```

- **Aufweckzyklus**: Der allererste Touch nach dem Bildschirm-Timeout wird verbraucht (LVGL wird `RELEASED` gemeldet), sodass er nur das Display aufweckt und der Anwendung niemals als UI-Aktion weitergeleitet wird.
- **Melden der Position**: Solange der Encoder gehalten wird, werden die Koordinaten in jedem Abfragezyklus an LVGL weitergegeben.

### 6.2 Physische Tasten

**Callback**: `button_read_cb()`  
**LVGL-Typ**: `LV_INDEV_TYPE_BUTTON`  
**Kanäle**: 3 (Indizes 0, 1, 2)

Verarbeitungsreihenfolge innerhalb eines Callback-Aufrufs: **Alle released-Übergänge werden vor den pressed-Übergängen behandelt**. Dies verhindert den Sonderfall, bei dem eine Taste, die im selben Abfragezyklus von released zu pressed wechselt, ihr Drücken vor dem Loslassen auslöst.

Jede Taste:
- erhält ihr eigenes `control_event_t` mit `family_id = CONTROL_FAMILY_BUTTONS` und `btn_id = i`.
- summiert `press_duration` (ms) zwischen dem Beginn des Drückens und dem Loslassen auf.
- leitet Ereignisse direkt an die aktive Ansicht weiter via `lv_obj_send_event(active_screen, LV_EVENT_PRESSED/RELEASED, &button_events[i])`.
- wendet dieselbe Logik an, den Aufweckvorgang zu verbrauchen, wie bei Touch: Der erste Druck nach Inaktivität wird verbraucht.

Der Zeiger auf die aktive Ansicht wird vor jedem Ereignis-Dispatch überprüft; wird die Ansicht während des Callbacks zerstört, wird das Ereignis mit einer Log-Meldung stillschweigend verworfen.

### 6.3 Drehgeber

**Callback**: `encoder_read_cb()`  
**LVGL-Typ**: `LV_INDEV_TYPE_ENCODER`  
**Richtung**: softwareseitig invertierbar über `ENCODER_INVERT_ROTATION`

Der Encoder verwendet einen **adaptiven Geschwindigkeitsalgorithmus**, um Reaktionsfähigkeit und LVGL-Überlastung auszugleichen:

```mermaid
flowchart LR
    R["phy_encoder_read\nKlicks != 0"] --> WAKE{"activity_process_event\nalle 100 ms?"}
    WAKE -- "Aufwachen" --> IGN["ignore\ndata.state = RELEASED"]
    WAKE -- "normal" --> DELTA["measure\ntime_since_last (ms)"]

    DELTA --> TH{"Vergleich mit\nGeschwindigkeitsschwellwerten"}
    TH -- "< 10 ms" --> SKIP["überspringen - zu schnell"]
    TH -- ">= SLOW_MS" --> I80["min_interval = 80 ms"]
    TH -- ">= NORMAL_MS" --> I40["min_interval = 40 ms"]
    TH -- ">= FAST_MS" --> I20["min_interval = 20 ms"]
    TH -- "< FAST_MS" --> I10["min_interval = 10 ms"]

    I80 --> SEND["Bis zu 5 LV_EVENT_KEY-Ereignisse pro Callback senden\nSchritte = +-1"]
    I40 --> SEND
    I20 --> SEND
    I10 --> SEND
```

Die Aktivitätsmeldung ist auf einmal pro 100 ms gedrosselt, um ein Blockieren des Callbacks bei häufigen Drehbewegungen des Encoders zu verhindern.

Jedes an die aktive Ansicht gesendete Ereignis enthält ein `control_event_t` mit:
- `family_id = CONTROL_FAMILY_ENCODER`
- `steps = +1` (im Uhrzeigersinn) oder `-1` (gegen den Uhrzeigersinn)
- `type = LV_INDEV_TYPE_ENCODER`

### 6.4 4-Position-Schalter

**Callback**: `switch_read_cb()`  
**LVGL-Typ**: `LV_INDEV_TYPE_BUTTON` (4 virtuelle Kanäle)  
**Eigene Ereignisse**: `LV_EVENT_SWITCH_PRESSED`, `LV_EVENT_SWITCH_RELEASED`

Der Schalter modelliert einen exklusiven Drehwahlschalter: Es kann immer nur eine Position aktiv sein. Der Treiber (`phy_switch_read`) gibt `ESP_ERR_INVALID_RESPONSE` für physikalisch unmögliche Mehrpositionszustände zurück (Hardware-Verdrahtungsfehler oder Kontaktprellen). Diese Zustände werden stillschweigend verworfen und **lösen den Aktivitätsmanager nicht aus**, wodurch unbeabsichtigte Weckvorgänge verhindert werden.

Verarbeitung: Losgelöste Übergänge werden vor gedrückten Übergängen ausgelöst (dasselbe Muster wie bei Tasten). Ereignisse werden direkt an die aktive Ansicht weitergeleitet:

```c
lv_obj_send_event(active_screen, LV_EVENT_SWITCH_PRESSED,  &switch_events[i]);
lv_obj_send_event(active_screen, LV_EVENT_SWITCH_RELEASED, &switch_events[i]);
```

Die Nutzlast von `control_event_t` enthält `btn_id = i` (0–3) und `family_id = CONTROL_FAMILY_SWITCH`.

### 6.5 Analoges Potentiometer

**Callback**: `potentiometer_read_cb()`  
**LVGL-Typ**: `LV_INDEV_TYPE_POINTER` (zweckentfremdet für analogen Wert)  
**Benutzerdefiniertes Ereignis**: `LV_EVENT_POTENTIOMETER_CHANGED`  
**Zugeordneter Bereich**: 0–100 (aus ADC-Rohwerten 0–4095)

Der ADC des Potentiometers ist rauschanfällig, daher wendet der Callback ein Schema mit **adaptivem Schwellwert** an:

| Bedingung | Schwellwert |
|-----------|-------------|
| Länger inaktiv als `POT_INACTIVITY_THRESHOLD_MS` | `POT_WAKE_THRESHOLD_MAPPED` (hoch — unterdrückt ADC-Rauschen) |
| Richtungswechsel erkannt (aktive Verwendung) | 1 (ultrasensibel) |
| Absteigender Wert (aktive Verwendung) | 2 |
| Aufsteigender Wert (aktive Verwendung) | 3 |

Ein **Zeitstempel der letzten Aktivität** erfasst, wann das Potentiometer zuletzt eine echte Änderung erzeugt hat. Tritt innerhalb von `POT_INACTIVITY_THRESHOLD_MS` keine echte Änderung auf, kehrt der Schwellwert zum hohen Wert zur Rauschunterdrückung zurück, damit ein im Leerlauf auftretendes ADC-Dithering den Bildschirm nicht wiederholt aufweckt.

Beim ersten Aufruf hält `initialization_done` den aktuellen Wert fest, damit es beim Start kein Springen gibt.

Das Feld `control_event_t.steps` enthält den **zugeordneten Wert (0–100)**, keine Differenz. Bildschirme, die `LV_EVENT_POTENTIOMETER_CHANGED` empfangen, lesen `.steps` als absolute Potentiometerposition.

---

## 7. Anzeigepipeline

### 7.1 LVGL-Flush und DMA-Abschluss

```mermaid
sequenceDiagram
    participant LVGL as LVGL-Kern
    participant FCB as lvgl_flush_cb
    participant SNAP as Snapshot-Logik
    participant LCD as esp_lcd_panel_draw_bitmap
    participant DMA as SPI DMA
    participant RCMPL as notify_lvgl_flush_ready

    LVGL->>FCB: lvgl_flush_cb(disp, area, px_map)
    FCB->>SNAP: wenn g_snapshot.ongoing -> Pixel in Datei schreiben (Chunks <= 120 B)
    FCB->>FCB: lv_draw_sw_rgb565_swap (wenn DISPLAY_SWAP_COLOR_FLAG)
    FCB->>LCD: esp_lcd_panel_draw_bitmap(x1, y1, x2+1, y2+1, px_map)
    LCD->>DMA: SPI-DMA-Übertragung
    DMA-->>RCMPL: on_color_trans_done IRQ
    RCMPL-->>LVGL: lv_display_flush_ready(disp)
```

`lv_display_flush_ready()` wird **nur** aus `notify_lvgl_flush_ready()` aufgerufen (dem Callback für den Abschluss der SPI-DMA-Übertragung, der über `esp_lcd_panel_io_register_event_callbacks()` registriert wird), niemals direkt aus `lvgl_flush_cb()`. Dies stellt sicher, dass LVGL auf den Abschluss durch die Hardware wartet, bevor der nächste Render-Zyklus startet.

`DISPLAY_SWAP_COLOR_FLAG` ist eine Konstante der Compile-Zeit in `board_config.h`. Wenn sie gesetzt ist, wird die Byte-Reihenfolge von RGB565 vor der DMA-Übertragung vertauscht, damit sie der nativen Byte-Reihenfolge des ILI9341 entspricht.

### 7.2 Bildschirm-Snapshot-Funktion

Wenn `ESP3D_SNAPSHOT_FEATURE` aktiviert ist, fängt `lvgl_flush_cb()` die Pixeldaten ab, bevor sie den SPI-Bus erreichen. Der Snapshot wird über mehrere Flush-Aufrufe hinweg gesammelt (LVGL schreibt in dem Modus `LV_DISPLAY_RENDER_MODE_PARTIAL` nur Teilbereiche), bis `captured_pixels >= expected_pixels` erreicht ist.

Wichtige Einschränkungen:

- **Chunk-Größe**: Pixeldaten werden in Chunks von höchstens 120 Byte geschrieben, um das sichere Limit des Stack-Puffers für eingebettete Ziele einzuhalten.
- **Mutex**: `g_snapshot.mutex` wird mit einem Timeout von null versucht (`xSemaphoreTake(..., 0)`). Ist der Mutex nicht verfügbar, wird der Flush ohne Schreibvorgang fortgesetzt, sodass LVGL nicht blockiert wird.
- **Fehlerwiederherstellung**: Jeder `fwrite`-Fehler setzt `g_snapshot.error = true` und `g_snapshot.ongoing = false` und beendet die Aufnahme sauber, ohne die Display-Pipeline zu beeinflussen.
- **Pixelformat**: wird zur Laufzeit aus `sizeof(lv_color_t)` abgeleitet — 2 Byte für RGB565, 4 Byte für ARGB8888.

---

## 8. Integration des Activity Manager

Alle fünf Eingabe-Callbacks fragen den **Activity Manager** ab, bevor sie ein Event verarbeiten. Dadurch entsteht ein einheitlicher Weckmechanismus für den Bildschirm über alle Eingabetypen hinweg.

```mermaid
flowchart TD
    INPUT["Ereignis erkannt\n(Touch / Taste / Encoder / Schalter / Potentiometer)"] --> APE["activity_process_event()"]

    APE -- "gibt true zurück\n(System bereits aktiv)" --> NORMAL["Ereignis an LVGL weiterleiten\nals normales UI-Ereignis"]
    APE -- "gibt false zurück\n(System schlief / ist gerade aufgewacht)" --> CONSUME["Ereignis verbrauchen\n(RELEASED an LVGL melden)\nNICHT an UI weiterleiten"]

    CONSUME --> WAKE["Bildschirm wacht auf\nerste Eingabe wird stillschweigend verworfen"]
    NORMAL --> UI["Aktiver Bildschirm erhält Ereignis"]
```

Jede Eingangsart hat eine leicht unterschiedliche Drosselung der Aktivitätsprüfung:

| Eingang | Wann `activity_process_event()` aufgerufen wird |
|-------|------------------------------------------|
| Touch | Bei jedem Druckübergang (nicht gedrückt zu gedrückt) |
| Tasten | Bei jedem Druckübergang; bei Loslassen, wenn der Druck kein Aufwecken war |
| Encoder | Höchstens einmal pro 100-ms-Fenster |
| Schalter | Bei jedem gültigen Übergang zu gedrückt; ungültige Zustände (Mehrposition) werden vollständig übersprungen |
| Potentiometer | Nur, wenn eine echte Änderung oberhalb des adaptiven Schwellwerts erkannt wird |

Siehe [`activity_manager`](esp3d_activity_manager.md) für Implementierungsdetails von `activity_manager_init()` und `activity_process_event()`.

---

## 9. Benutzerdefinierte LVGL-Ereignisse

Dieses BSP registriert drei LVGL-Ereigniscodes, die in allen anderen Board-BSPs des Projekts fehlen:

| Ereigniscode | Auslöser | Nutzdaten (`user_data`) |
|-----------|---------|----------------------|
| `LV_EVENT_SWITCH_PRESSED` | Schalterkanal wechselt zu aktiv | `control_event_t *` mit `family_id = CONTROL_FAMILY_SWITCH`, `btn_id = 0..3` |
| `LV_EVENT_SWITCH_RELEASED` | Schalterkanal wechselt zu inaktiv | Gleiches |
| `LV_EVENT_POTENTIOMETER_CHANGED` | Potentiometer überschreitet den adaptiven Schwellwert | `control_event_t *` mit `steps = 0..100` |

Diese Codes werden von `control_events_init()` mithilfe von `lv_event_register_id()` registriert, das eindeutige Ganzzahlen oberhalb von `LV_EVENT_LAST` zurückgibt. Die globalen Variablen sind in `control_types.h` als `extern` deklariert und für alle Ansichten sichtbar.

**Verwendung in Ansichten:**

```c
// Register in a screen's create() function
lv_obj_add_event_cb(screen_obj, my_handler, LV_EVENT_SWITCH_PRESSED,       NULL);
lv_obj_add_event_cb(screen_obj, my_handler, LV_EVENT_POTENTIOMETER_CHANGED, NULL);

// In the handler
void my_handler(lv_event_t *e) {
    control_event_t *ctrl = (control_event_t *)lv_event_get_user_data(e);

    if (ctrl->family_id == CONTROL_FAMILY_SWITCH) {
        uint32_t position = ctrl->btn_id;   // 0-3
    }
    if (ctrl->family_id == CONTROL_FAMILY_POTENTIOMETER) {
        int32_t value = ctrl->steps;        // 0-100
    }
}
```

Primäre Konsumenten dieser Ereignisse: [`cnc_shared_screens`](cnc_shared.md) (`jog_screen`, `status_screen`, `macros_screen`).

---

## 9b. Board-Änderungen für a14

| Datei | Änderung |
|---|---|
| `board_config.h` | `BUZZER_PWM_DUTY_PERCENT` = 15 (Duty-Cycle des Tasttons = Lautstärke, 1–50 %, 50 = am lautesten). Von 50 gesenkt: Es wird vermutet, dass die Stromspitzen des SC8002B-Verstärkers bei schnell aufeinanderfolgenden Tastton-Beeps BROWNOUT-Resets verursachen (2026-11-01, auf der Hardware nicht bestätigt). |
| `buzzer_def.h` | `.duty_percent = BUZZER_PWM_DUTY_PERCENT` wird an `buzzer_configure()` übergeben (siehe [bsp_buzzer.md](bsp_buzzer.md)). |
| `tasks_def.h` | `STREAM_TASK_PRIORITY` 0 → **13**. Bei Priorität 0 lief das TX-Drain (letzter Schritt jedes Jogs und jedes Befehls) nur in der Zeit, die LVGL (15) und der gcode-Host (14) auf Kern 1 übrig ließen: pro Jog wurden 10–40 ms Scheduling-Latenz gemessen, und bis zu 500 ms mehr, wenn die UART-Retry-Schleife ansprang. 13 hält ihn unter dem Host und LVGL, aber direkt nach ihnen schedbar; der Task schläft weiterhin 10 ms pro Schleifendurchlauf, kann also niemanden verhungern lassen (Latenz-Audit 2026-10-17, Risiko B2). |
| `lv_conf.h` | Für LVGL 9.6 neu generiert (mit `CONFIG_LV_CONF_SKIP=n` in den sdkconfig-Dateien, siehe [Board_Support_Packages.md](Board_Support_Packages.md)). |

Das Partitionslayout der PiBot 8 MB (3-MB-App-Slots, `ui_resources` bei 0x620000, Factory bei 0x780000) ist in [Board_Support_Packages.md](Board_Support_Packages.md) beschrieben.

---

## 10. Feature-Flags

Alle optionale Hardware wird über Compile-Time-Flags gesteuert, die in `board_config.h` (oder `sdkconfig`) definiert sind. Das BSP kompiliert mit jeder Kombination fehlerfrei:

| Flag | Schützt |
|------|--------|
| `ESP3D_DISPLAY_FEATURE` | Das gesamte Display- und LVGL-Subsystem |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | Initialisierung der Hintergrundbeleuchtung per PWM |
| `ESP3D_TOUCH_FEATURE` | `init_touch_controller`, `touch_read_cb`, `touch_indev` |
| `ESP3D_HARDWARE_BUTTONS_FEATURE` | `button_read_cb`, `button_indev` |
| `ESP3D_HARDWARE_ENCODER_FEATURE` | `encoder_read_cb`, `encoder_indev` |
| `ESP3D_HARDWARE_SWITCH_FEATURE` | `switch_read_cb`, `switch_indev`, `LV_EVENT_SWITCH_*` |
| `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | `potentiometer_read_cb`, `potentiometer_indev`, `LV_EVENT_POTENTIOMETER_CHANGED` |
| `ESP3D_BUZZER_FEATURE` | `buzzer_configure` |
| `ESP3D_SNAPSHOT_FEATURE` | Snapshot-Block in `lvgl_flush_cb` und `snapshot_state_t` |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | Reserviert `lvgl_buf2` (DMA-Doppelpuffer) |
| `ENCODER_INVERT_ROTATION` | Vertauscht die Drehrichtung des Encoders im Uhrzeigersinn/gegen den Uhrzeigersinn |

Kombinationen der Build-Varianten werden von [`pibot_pendant_v1_0_build`](pibot_pendant_v1_0_build_scripts.md) verwaltet.

---

## 11. Abhängigkeiten

```mermaid
graph LR
    BSP[pibot_pendant_v1_0_bsp]

    BSP --> ILI9341["disp_ili9341_spi\ndisplay_drivers_spi"]
    BSP --> BACKLIGHT["disp_backlight\ndisplay_drivers_spi"]
    BSP --> FT6336["touch_ft6336u\ntouch_drivers"]
    BSP --> I2C["bus_i2c\ncommunication_bus_drivers"]
    BSP --> ENCODER["phy_encoder\nphysical_input_drivers"]
    BSP --> BUTTONS["phy_buttons\nphysical_input_drivers"]
    BSP --> SWITCH["phy_switch\nphysical_input_drivers"]
    BSP --> POTENT["phy_potentiometer\nphysical_input_drivers"]
    BSP --> BUZZER["buzzer\nbuzzer_driver"]
    BSP --> ACT[activity_manager]
    BSP --> LVGL["lvgl\nlvgl_system"]
    BSP --> ESP_LCD["esp_lcd\nESP-IDF"]
    BSP --> ESP_TIMER["esp_timer\nESP-IDF"]
    BSP --> FREERTOS["FreeRTOS\nESP-IDF"]
```

| Abhängigkeit | Zweck |
|-----------|---------|
| [`display_drivers_spi`](display_drivers_spi.md) | Treiber für das ILI9341-SPI-Panel und Treiber für die Hintergrundbeleuchtung |
| [`touch_drivers`](touch_drivers.md) | Kapazitiver Touch-Treiber für FT6336U |
| [`communication_bus_drivers`](bus_drivers.md) | Gemeinsame I2C-Bus-Initialisierung für den Touch-Controller |
| [`physical_input_drivers`](physical_input.md) | Encoder (PCNT), GPIO-Tasten, 4-Stellung-Schalter, Potentiometer (ADC) |
| [`buzzer_driver`](buzzer.md) | Ausgabe von Tönen über den Buzzer |
| [`activity_manager`](esp3d_activity_manager.md) | Verwaltung von Bildschirm-Timeout und Aufwachen |
| ``lvgl_system`` | LVGL-Kern sowie die Subsysteme für Display, Indev, Events und Timer |
| `esp_lcd` (ESP-IDF) | IO-Abstraktion für das LCD-Panel und DMA-Abschluss-Callbacks |
| `esp_timer` (ESP-IDF) | Tick-Timer mit hoher Auflösung, der `lv_tick_inc` antreibt |
| `FreeRTOS` (ESP-IDF) | `SemaphoreHandle_t`-Mutex, der im Snapshot-Status verwendet wird |

---

## 12. Verwandte Module

| Modul | Beziehung |
|--------|-------------|
| [`pibot_pendant_v1_0_factory_app`](pibot_pendant_v1_0_factory_app.md) | Werks-Testanwendung für dieselbe Hardware; verwendet einen eigenen schlanken ILI9341-Treiber (`ili9341.c`) ohne LVGL |
| [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) | Eigener Bootloader mit tastengesteuerter OTA-Wiederherstellung (`is_button_pressed`, `backup_and_erase_otadata`, `beep_confirm`) |
| [`pibot_pendant_v1_0_build`](pibot_pendant_v1_0_build_scripts.md) | Bau-Skripte (`build_one.py`, `variants.py`, `common.py`), die steuern, welche Feature-Flags einkompiliert werden |
| [`bsp`](bsp.md) | Alle anderen Board-BSPs — Referenz, um zu verstehen, was gemeinsam ist (Touch, Display, Tasten) und was für dieses Board einzigartig ist (Encoder, Schalter, Potentiometer) |
| [`cnc_shared_screens`](cnc_shared.md) | Hauptverwender von `LV_EVENT_SWITCH_PRESSED`, `LV_EVENT_POTENTIOMETER_CHANGED` und der `control_event_t`-Nutzlast |
| ``lvgl_system`` | Besitzt `esp3d_snapshot_deinit()` und `lv_timer_pause_all/resume_all`, die zusammen mit der Snapshot-Aufnahme-Funktion verwendet werden |
| [`activity_monitoring`](activity_monitoring.md) | Aktivitätsüberwachung auf der UI-Seite, die die BSP-seitige `activity_manager`-Integration ergänzt |


## Entwurfsdokumente (Repository)

- [pibot-cnc-pendant-hardware-documentation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md)
