---
title: "BSP-Board-Initialisierung — Touch-Subsystem"
---

# BSP-Board-Initialisierung — Touch-Subsystem

Das Modul `bsp_board_initialization_touch` stellt die Initialisierung des Touch-Controllers und die Integrationsschicht für das LVGL-Eingabegerät für jedes Board bereit, das über einen kapazitiven Touchscreen verfügt. Es liegt im BSP auf Board-Ebene und wird als Teil von `board_init()` aufgerufen, wobei ein Hardware-Touch-IC über eine gemeinsame Zustandsmaschine an das Modell des Pointer-Eingabegeräts von LVGL angebunden wird, die auch Weck-Ereignisse des Activity-Managers behandelt.

---

## Inhaltsverzeichnis

1. [Übersicht](#übersicht)
2. [Position des Moduls in der BSP-Hierarchie](#position-des-moduls-in-der-bsp-hierarchie)
3. [Unterstützte Boards und Touch-Controller](#unterstützte-boards-und-touch-controller)
4. [Architektur](#architektur)
5. [Beschreibung der Komponenten](#komponentenbeschreibungen)
   - [init_touch_controller](#init_touch_controller)
   - [touch_read_cb](#touch_read_cb)
6. [Zustandsmaschine zum Aufwecken](#weckzustandsautomat)
7. [Datenfluss](#datenfluss)
8. [Board-spezifische Varianten](#boardspezifische-abweichungen)
9. [LVGL-Integration](#lvgl-integration)
10. [Initialisierungsablauf](#initialisierungsabfolge)
11. [Abhängigkeiten](#abhängigkeiten)
12. [Wichtige Einschränkungen](#wichtige-einschränkungen)

---

## Übersicht

Jedes von diesem Modul unterstützte Board verwendet einen kapazitiven Touch-IC, der über I2C angeschlossen ist. Das Modul ist für zwei Aufgaben zuständig:

- **Hardware-Initialisierung** (`init_touch_controller`): Den I2C-Bus hochfahren und den Treiber des Touch-IC so konfigurieren, dass er rohe Touch-Koordinaten liefert.
- **LVGL-Brücke** (`touch_read_cb`): Als Lese-Callback des LVGL-Eingabegeräts fungieren und rohe Touch-Daten in LVGL-Pointer-Ereignisse übersetzen, wobei das Weck-Protokoll des Activity-Managers eingehalten wird.

Das Modul ist durch das Compile-Time-Flag `ESP3D_TOUCH_FEATURE` geschützt; auf Boards, auf denen dieses Flag deaktiviert ist, werden die Funktionen vollständig herauskompiliert.

---

## Position des Moduls in der BSP-Hierarchie

```mermaid
graph TD
    board_init["board_init()"]
    init_touch["init_touch_controller()"]
    init_lvgl["init_lvgl() - [bsp_board_initialization_lvgl]"]
    touch_cb["touch_read_cb() - als lv_indev registriert"]
    display_cb["lvgl_flush_cb() - [bsp_board_initialization_display]"]
    activity["activity_manager - [Core Platform]"]
    touch_drv["Touch-IC-Treiber - [bsp_touch_controllers]"]
    i2c_bus["bus_i2c - [bsp_bus_drivers]"]

    board_init --> init_touch
    board_init --> init_lvgl
    init_touch --> i2c_bus
    init_touch --> touch_drv
    init_lvgl --> touch_cb
    init_lvgl --> display_cb
    touch_cb --> touch_drv
    touch_cb --> activity
```

`bsp_board_initialization_touch` ist ein untergeordnetes Modul von [`bsp_board_initialization`](bsp_board_initialization.md). Die Schwester-Submodule sind:

| Schwestermodul | Verantwortung |
|---|---|
| [`bsp_board_initialization_lvgl`](bsp_board_initialization_lvgl.md) | Initialisierung der LVGL-Bibliothek, Tick-Timer, Zeichenpuffer |
| [`bsp_board_initialization_display`](bsp_board_initialization_display.md) | `lvgl_flush_cb`, VSYNC/i80-Callbacks für Flush-Bereitschaft |
| [`bsp_board_initialization_inputs`](bsp_board_initialization_inputs.md) | Tasten, Encoder, Schalter, Potentiometer (nur pibot) |

---

## Unterstützte Boards und Touch-Controller

| Board | Quelldatei | Touch-IC | I2C-Bus-Setup | Koordinatenskalierung |
|---|---|---|---|---|
| `esp32s3_8048s070c` | `boards/esp32s3_8048s070c/components/bsp/board_init.c` | **GT911** | Eigener Port | **Ja** — native Auflösung des GT911 → Bildschirmpixel |
| `esp32s3_bzm_tft35_gt911` | `boards/esp32s3_bzm_tft35_gt911/components/bsp/board_init.c` | **GT911** | Eigener Port | Nein |
| `esp32s3_hmi43v3` | `boards/esp32s3_hmi43v3/components/bsp/board_init.c` | **FT5x06** | Geteilt mit TCA9554-IO-Expander | Nein |
| `esp32s3_zx3d50ce02s_usrc_4832` | `boards/esp32s3_zx3d50ce02s_usrc_4832/components/bsp/board_init.c` | **FT5x06** | Eigener Port | Nein |
| `pibot_pendant_v1_0` | `boards/pibot_pendant_v1_0/components/bsp/board_init.c` | **FT6336U** | Eigener Port | Nein |

Details zu den Treibern für GT911, FT5x06 und FT6336U sind in [`bsp_touch_controllers`](bsp_touch_controllers.md) dokumentiert.

---

## Architektur

```mermaid
graph LR
    subgraph Hardware
        IC_GT911["GT911\n(I2C)"]
        IC_FT5X06["FT5x06\n(I2C)"]
        IC_FT6336U["FT6336U\n(I2C)"]
    end

    subgraph bsp_touch_controllers
        drv_gt911["touch_gt911_read()\ntouch_gt911_configure()"]
        drv_ft5x06["touch_ft5x06_read()\ntouch_ft5x06_configure()"]
        drv_ft6336u["touch_ft6336u_read()\ntouch_ft6336u_configure()"]
    end

    subgraph bsp_board_initialization_touch
        init_touch["init_touch_controller()"]
        read_cb["touch_read_cb()"]
        state["Statischer Zustand\nlast_pressed_state\ntouch_consumed_for_wakeup"]
    end

    subgraph activity_manager
        activity["activity_process_event()"]
    end

    subgraph LVGL
        indev["lv_indev_t POINTER\nlv_indev_data_t"]
    end

    IC_GT911 -->|I2C| drv_gt911
    IC_FT5X06 -->|I2C| drv_ft5x06
    IC_FT6336U -->|I2C| drv_ft6336u

    drv_gt911 --> init_touch
    drv_ft5x06 --> init_touch
    drv_ft6336u --> init_touch

    drv_gt911 --> read_cb
    drv_ft5x06 --> read_cb
    drv_ft6336u --> read_cb

    read_cb <--> state
    read_cb --> activity
    read_cb --> indev
```

---

## Komponentenbeschreibungen

### `init_touch_controller`

```c
static esp_err_t init_touch_controller(void);
```

**Zweck:** Den I2C-Bus hochfahren und den board-spezifischen Touch-IC konfigurieren.

**Verhalten (alle Boards außer hmi43v3):**

```mermaid
flowchart TD
    A([init_touch_controller aufgerufen]) --> B["bus_i2c_init\n(port, SDA, SCL, freq)"]
    B --> C{I2C OK?}
    C -- Nein --> D[esp3d_log_e\nreturn ESP_FAIL]
    C -- Ja --> E["touch_xxx_configure\n(default_config)"]
    E --> F{Konfiguration OK?}
    F -- Nein --> G[esp3d_log_e\nreturn ESP_FAIL]
    F -- Ja --> H([return ESP_OK])
```

**Sonderfall — `esp32s3_hmi43v3`:**

Auf diesem Board wird der I2C-Bus zwischen dem IO-Expander TCA9554 (Backlight-Freigabe, Touch-Reset) und dem FT5x06 geteilt. Der Bus wird daher in `init_io_expander()` initialisiert, das in `board_init()` vor `init_touch_controller()` ausgeführt wird. Folglich ruft `init_touch_controller()` auf hmi43v3 **nur** `touch_ft5x06_configure()` auf — ein Aufruf von `bus_i2c_init()` erfolgt nicht.

```mermaid
sequenceDiagram
    participant board_init
    participant init_io_expander
    participant bus_i2c
    participant io_tca9554
    participant init_touch_controller
    participant touch_ft5x06

    board_init->>init_io_expander: call
    init_io_expander->>bus_i2c: bus_i2c_init(shared port)
    init_io_expander->>io_tca9554: io_tca9554_configure()
    board_init->>init_touch_controller: call
    Note over init_touch_controller: I2C bereits aktiv - bus_i2c_init wird übersprungen
    init_touch_controller->>touch_ft5x06: touch_ft5x06_configure()
```

**I2C-Konfiguration pro Board:**

| Board | Port-Konstante | SDA | SCL | Frequenz |
|---|---|---|---|---|
| esp32s3_8048s070c | `I2C_PORT_IDX` | `I2C_SDA_PIN` | `I2C_SCL_PIN` | `I2C_FREQ_HZ` |
| esp32s3_bzm_tft35_gt911 | `TOUCH_I2C_PORT_IDX` | `TOUCH_I2C_SDA_PIN` | `TOUCH_I2C_SCL_PIN` | `TOUCH_I2C_FREQ_HZ` |
| esp32s3_hmi43v3 | `TOUCH_I2C_PORT_IDX` *(über io_expander)* | `TOUCH_I2C_SDA_PIN` | `TOUCH_I2C_SCL_PIN` | `TOUCH_I2C_FREQ_HZ` |
| esp32s3_zx3d50ce02s_usrc_4832 | `TOUCH_I2C_PORT_IDX` | `TOUCH_I2C_SDA_PIN` | `TOUCH_I2C_SCL_PIN` | `TOUCH_I2C_FREQ_HZ` |
| pibot_pendant_v1_0 | aus `touch_ft6336u_default_config.i2c_port` | `TOUCH_SDA_PIN` | `TOUCH_SCL_PIN` | aus der Konfigurationsstruktur |

Alle Pin- und Port-Konstanten sind pro Board in `board_config.h` definiert (nicht Teil dieses Moduls).

---

### `touch_read_cb`

```c
static void touch_read_cb(lv_indev_t *indev, lv_indev_data_t *data);
```

**Zweck:** Lese-Callback des LVGL-Eingabegeräts für den Touch-Zeiger. Wird von der LVGL-Eingabeaufgabe alle **10 ms** aufgerufen (die Periode wird explizit über `lv_timer_set_period(lv_indev_get_read_timer(touch_indev), 10)` gesetzt).

**Aufgaben:**
1. Rohe Touch-Daten vom board-spezifischen Treiber lesen.
2. Bei Bedarf die Koordinatenskalierung anwenden (nur esp32s3_8048s070c).
3. Den Zustandsautomat zum Aufwecken des Aktivitäts-Managers ausführen.
4. `data->state` und `data->point` für LVGL befüllen.

**Statische Zustandsvariablen (pro Callback-Instanz):**

| Variable | Typ | Zweck |
|---|---|---|
| `last_pressed_state` | `bool` | Erfasst, ob die vorherige Abfrage einen Druck gemeldet hat — wird zur Erkennung von Flankenübergängen verwendet |
| `touch_consumed_for_wakeup` | `bool` | Wird gesetzt, wenn der anfängliche Druck nur zum Aufwecken des Systems verwendet wurde; unterdrückt das zugehörige Loslassereignis |
| `last_x`, `last_y` | `uint16_t` | Gespeicherte skalierte Koordinaten — nur esp32s3_8048s070c, für eine stabile Meldung eines anhaltenden Drückens |

---

## Weckzustandsautomat

Alle Boards implementieren dasselbe Weckprotokoll. `activity_process_event()` wird **nur bei Druck- und Loslassübergängen** aufgerufen, niemals während eines anhaltenden Drückens.

```mermaid
stateDiagram-v2
    [*] --> Idle : Systemstart

    Idle --> PressTransition : Touch gedrückt UND war zuvor losgelassen

    PressTransition --> ActivePress : activity_process_event gibt true zurück\ndeliver PRESSED\ntouch_consumed_for_wakeup = false
    PressTransition --> SuppressedPress : activity_process_event gibt false zurück\ndeliver RELEASED\ntouch_consumed_for_wakeup = true

    ActivePress --> ActivePress : weiterhin gedrückt\ndeliver PRESSED\npoint.x und point.y aktualisieren
    SuppressedPress --> SuppressedPress : weiterhin gedrückt\ndeliver RELEASED

    ActivePress --> ReleaseTransition : Touch losgelassen UND war zuvor gedrückt
    SuppressedPress --> SuppressedRelease : Touch losgelassen UND war zuvor gedrückt

    ReleaseTransition --> Idle : activity_process_event\ndeliver RELEASED
    SuppressedRelease --> Idle : touch_consumed_for_wakeup zurücksetzen\nLoslassen wird von LVGL stillschweigend ignoriert
```

**Zusammenfassung der Regeln:**

| Bedingung | `data->state`, das an LVGL übergeben wird | Aktivität gemeldet |
|---|---|---|
| Übergang released→pressed, System aktiv | `LV_INDEV_STATE_PRESSED` | Ja (gibt `true` zurück) |
| Übergang released→pressed, System im Schlafmodus | `LV_INDEV_STATE_RELEASED` | Ja (gibt `false` zurück, System wacht auf) |
| Anhaltender Druck, kein Weckdruck | `LV_INDEV_STATE_PRESSED` | Nein |
| Anhaltender Druck, war ein Weckdruck | `LV_INDEV_STATE_RELEASED` | Nein |
| Übergang pressed→released, normal | `LV_INDEV_STATE_RELEASED` | Ja |
| Übergang pressed→released, war ein Weckvorgang | `LV_INDEV_STATE_RELEASED` | Nein (Loslassen wird stillschweigend ignoriert) |

---

## Datenfluss

```mermaid
sequenceDiagram
    participant LVGL_Timer as LVGL-Timer 10 ms
    participant touch_read_cb
    participant touch_driver as Touch-IC-Treiber
    participant activity as activity_manager
    participant LVGL_Core as LVGL-Core

    LVGL_Timer->>touch_read_cb: poll
    touch_read_cb->>touch_driver: touch_xxx_read()
    touch_driver-->>touch_read_cb: touch_xxx_data_t {is_pressed, x, y}

    alt Touch gedrückt und Übergang von released zu pressed
        touch_read_cb->>activity: activity_process_event()
        activity-->>touch_read_cb: true aktiv oder false Aufwachen

        alt System aktiv
            touch_read_cb->>LVGL_Core: state=PRESSED, point={x,y}
        else Aufwachen
            touch_read_cb->>LVGL_Core: state=RELEASED, Druck verbraucht
        end

    else Touch weiterhin gedrückt
        touch_read_cb->>LVGL_Core: state=PRESSED, wenn kein Aufweckereignis, sonst RELEASED

    else Touch losgelassen und Übergang von gedrückt zu losgelassen
        alt Normales Loslassen
            touch_read_cb->>activity: activity_process_event()
            touch_read_cb->>LVGL_Core: state=RELEASED
        else Loslassen durch Aufwecken
            touch_read_cb->>LVGL_Core: state=RELEASED wird stillschweigend ignoriert
        end
    end
```

---

## Boardspezifische Abweichungen

### Skalierung der Koordinaten — `esp32s3_8048s070c` (GT911)

Die interne Touch-Auflösung des GT911 ist unabhängig vom Pixelraster des Panels. Auf diesem Board kann der Touch-Bereich größer als das Display sein, daher müssen die Rohkoordinaten gemappt werden:

```c
uint16_t x = touch_data.x * DISPLAY_WIDTH_PX  / touch_gt911_get_x_max();
uint16_t y = touch_data.y * DISPLAY_HEIGHT_PX / touch_gt911_get_y_max();
```

`touch_gt911_get_x_max()` und `touch_gt911_get_y_max()` werden vom GT911-Treiber bereitgestellt (siehe [`bsp_touch_controllers`](bsp_touch_controllers.md)). Das skalierte Ergebnis wird in den statischen Variablen `last_x`/`last_y` zwischengespeichert, damit die Meldungen bei anhaltendem Druck stabil bleiben, auch wenn nachfolgende Rohablesungen leicht abweichende Zwischenwerte liefern.

### Gemeinsamer I2C-Bus — `esp32s3_hmi43v3` (FT5x06 + TCA9554)

Dieses Board führt die Hintergrundbeleuchtungsfreigabe und den Touch-Reset über einen TCA9554 IO-Expander, der den I2C-Bus mit dem FT5x06 Touch-IC teilt. Der Bus muss aktiv sein, bevor der IO-Expander konfiguriert wird, und der IO-Expander muss konfiguriert sein, bevor der Touch-IC aus dem Reset entlassen wird. `board_init()` erzwingt diese strikte Reihenfolge:

```
activity_manager_init()
→ init_io_expander()        ← bus_i2c_init() + io_tca9554_configure()
→ disp_rm68120_configure()
→ init_touch_controller()   ← touch_ft5x06_configure() only (bus already up)
→ init_lvgl()
```

Details zum TCA9554-Treiber finden Sie in [`bsp_io_expanders`](bsp_io_expanders.md).

### Positions-Caching bei Dauertouch — nur `esp32s3_8048s070c`

Da die Koordinatenskalierung bei jedem Lesen angewendet wird, speichert die Variante 8048s070c die letzte gültige skalierte Position in `last_x`/`last_y` und verwendet sie erneut, wenn ein fortgeführter Touch gemeldet wird. Die anderen vier Boards geben `touch_data.x`/`touch_data.y` direkt ohne Caching weiter, da keine Zuordnung erforderlich ist.

---

## LVGL-Integration

Die Touch-Registrierung erfolgt innerhalb von `init_lvgl()` (verantwortet von [`bsp_board_initialization_lvgl`](bsp_board_initialization_lvgl.md)), unmittelbar nachdem LVGL initialisiert wurde:

```c
touch_indev = lv_indev_create();
lv_indev_set_type(touch_indev, LV_INDEV_TYPE_POINTER);
lv_indev_set_read_cb(touch_indev, touch_read_cb);
lv_indev_set_display(touch_indev, lvgl_display);
lv_timer_set_period(lv_indev_get_read_timer(touch_indev), 10);  // 10 ms
```

Der Handle `touch_indev` wird über `get_touch_indev()` für die Verwendung durch die UI-Schicht bereitgestellt.

**Kritische LVGL-Einschränkungen:**
- `touch_read_cb` wird auf **Core 1** innerhalb der LVGL-Aufgabe ausgeführt — keine blockierenden Aufrufe, keine Heap-Allokierung, keine Erstellung von FreeRTOS-Tasks.
- Der Callback muss schnell zurückkehren; er wird alle 10 ms bedingungslos vom Eingabe-Timer von LVGL aufgerufen.
- `LV_INDEV_TYPE_POINTER` bedeutet, dass LVGL dies als absoluten Zeiger (Touchscreen) behandelt, nicht als relatives Encoder- oder Tastenfeldgerät.

---

## Initialisierungsabfolge

```mermaid
flowchart TD
    A([board_init called]) --> B[activity_manager_init]
    B --> C{ESP3D_DISPLAY_FEATURE?}
    C -- Nein --> Z([return ESP_OK])
    C -- Ja --> D[backlight_configure\nbacklight_set 0]
    D --> E["Display-IC konfigurieren\nz. B. disp_ek9716_configure"]
    E --> F{ESP3D_TOUCH_FEATURE?}
    F -- Nein --> G[init_lvgl]
    F -- Ja --> H[init_touch_controller]
    H --> H1["bus_i2c_init\naußer hmi43v3 - bereits erledigt"]
    H1 --> H2[touch_xxx_configure]
    H2 --> G
    G --> I1[lv_init]
    I1 --> I2[lv_display_create / Puffer setzen]
    I2 --> I3[lv_display_set_flush_cb → lvgl_flush_cb]
    I3 --> I4[esp_timer starten → increase_lvgl_tick]
    I4 --> I5{ESP3D_TOUCH_FEATURE?}
    I5 -- Ja --> I6["lv_indev_create POINTER\nlv_indev_set_read_cb → touch_read_cb\nTimerperiode = 10 ms"]
    I6 --> J[backlight_set DEFAULT_LEVEL]
    I5 -- Nein --> J
    J --> K[control_events_init]
    K --> Z
```

---

## Abhängigkeiten

### Interne Abhängigkeiten

| Abhängigkeit | Rolle | Dokumentation |
|---|---|---|
| `bus_i2c` | I2C-Bus-Initialisierung (`bus_i2c_init`) | [`bsp_bus_drivers`](bsp_bus_drivers.md) |
| Touch-IC-Treiber (GT911, FT5x06, FT6336U) | Auslesen der Rohtouchdaten, Treiberkonfiguration, Abfragen der Maximalauflösung | [`bsp_touch_controllers`](bsp_touch_controllers.md) |
| `io_tca9554` | IO-Expander auf hmi43v3; der gemeinsame I2C-Bus muss vor dem Touch initialisiert werden | [`bsp_io_expanders`](bsp_io_expanders.md) |
| `activity_manager` | Verfolgung von Wake-up-Ereignissen über `activity_process_event()` | [`bsp_board_initialization`](bsp_board_initialization.md) |
| `bsp_board_initialization_lvgl` | Besitzt `init_lvgl()`, in dem das LVGL-Indev erstellt und registriert wird | [`bsp_board_initialization_lvgl`](bsp_board_initialization_lvgl.md) |
| `bsp_board_initialization_display` | Besitzt den Display-Flush-Pfad; Touch und Display teilen den Aufruf von `init_lvgl()` | [`bsp_board_initialization_display`](bsp_board_initialization_display.md) |

### Verwendete externe ESP-IDF-/LVGL-APIs

| API | Zweck |
|---|---|
| `lv_indev_create()` | LVGL-Eingabegerät erstellen |
| `lv_indev_set_type(…, LV_INDEV_TYPE_POINTER)` | Als absoluten Zeiger (Touchscreen) deklarieren |
| `lv_indev_set_read_cb(…, touch_read_cb)` | Den Lese-Callback registrieren |
| `lv_indev_set_display()` | Eingabegerät mit dem Display verbinden |
| `lv_timer_set_period(lv_indev_get_read_timer(…), 10)` | Standard-Abfrageperiode auf 10 ms überschreiben |
| `touch_gt911_get_x_max()` / `touch_gt911_get_y_max()` | Native Auflösung des GT911 für die Skalierung der Koordinaten abfragen |

---

## Wichtige Einschränkungen

| Einschränkung | Detail |
|---|---|
| **Einzelner LVGL-Thread** | `touch_read_cb` läuft auf Core 1 innerhalb der LVGL-Aufgabe. Es darf nicht blockieren, keinen Speicher dynamisch zuweisen und keine API aufrufen, die bei dieser Priorität nicht task-sicher ist. |
| **Aktivitätsmanager-Protokoll** | `activity_process_event()` wird **nur bei Druck-/Loslass-Übergängen** aufgerufen, niemals bei einem dauerhaften Druck. Ein Aufruf bei jeder Abfrage würde zu ungewollten Aktivitäts-Resets und einer falschen Wake-up-Erkennung führen. |
| **Unterdrückung des Drucks beim Aufwachen** | Der erste Druck nach einem Aufwachen wird LVGL bewusst verborgen, damit versehentliche Berührungen beim Aufwecken des Bildschirms keine UI-Aktionen auslösen. |
| **Verfügbarkeit der Koordinatenskalierung (8048s070c)** | `touch_gt911_get_x_max()` und `touch_gt911_get_y_max()` müssen gültige Werte liefern, nachdem `init_touch_controller()` zurückgekehrt ist. Diese werden vom GT911-Treiber während `touch_gt911_configure()` gefüllt. |
| **Reihenfolge des I2C-Busses (hmi43v3)** | Auf hmi43v3 muss `init_io_expander()` **zwingend** vor `init_touch_controller()` ausgeführt werden. Der TCA9554-Expander steuert die Reset-Leitung des FT5x06; wenn `touch_ft5x06_configure()` aufgerufen wird, bevor der Expander bereit ist, verbleibt der Touch-IC im Reset-Zustand und die Initialisierung schlägt fehl. |
| **Abfrageperiode von 10 ms** | Die Standard-Eingabeabfrageperiode von LVGL ist `LV_DEF_REFR_PERIOD` (~30 ms). Dieses Modul überschreibt sie mit 10 ms, um die Latenz zwischen Berührung und Ereignis zu verringern und das Verpassen schneller Druck-/Loslass-Zyklen auf allen unterstützten Boards zu vermeiden. |
| **Keine Heap-Allokierung im Callback** | Touchdaten werden als lokale Stack-Variablen innerhalb von `touch_read_cb` deklariert — keine dynamische Allokierung pro Abfragezyklus. |
