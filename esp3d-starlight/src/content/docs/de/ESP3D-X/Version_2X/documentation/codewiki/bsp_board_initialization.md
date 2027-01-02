---
title: "BSP-Board-Initialisierung"
---

# BSP-Board-Initialisierung

## Übersicht

Das Modul **BSP-Board-Initialisierung** ist der Einstiegspunkt der Hardwareabstraktion für jedes unterstützte Board in der ESP3D-Handbediengerät-Firmware. Jedes Board wird mit einer eigenen `board_init.c` geliefert, die eine gemeinsame C-Schnittstelle (`board_init.h`) implementiert, die von der Anwendung einmal beim Start über `ESP3DX::begin()` aufgerufen wird.

Das Modul ist verantwortlich für:
- Einschalten und Konfigurieren des Displaypanels (SPI / I80 / RGB parallel)
- Einrichten der LVGL-Zeichenpuffer, der Flush-Pipeline und des Tick-Timers
- Registrieren der Eingabegeräte für Touch, Tasten, Encoder, Schalter und Potentiometer bei LVGL
- Initialisieren des Aktivitätsmanagers (Arbitrierung von Aufwachen/Schlafen des Bildschirms)
- Delegieren an `control_events_init()`, um boardspezifische LVGL-Custom-Events zu registrieren

Boards ohne Display (z. B. `fysetc_wifi_pro`) implementieren einen minimalen Stub, der die Schnittstelle dennoch erfüllt.

---

## Unterstützte Boards

| Board-ID | Display | Bus | Touch-IC | Zusätzliche Eingaben |
|---|---|---|---|---|
| `esp32s3_8048s070c` | EK9716 800×480 | RGB parallel | GT911 | — |
| `esp32s3_bzm_tft35_gt911` | ST7796 480×320 | SPI | GT911 | — |
| `esp32s3_hmi43v3` | RM68120 800×480 | I80 | FT5x06 | TCA9554 I/O-Expander |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 480×320 | I80 | FT5x06 | — |
| `fysetc_wifi_pro` | *(keines)* | — | — | — |
| `pibot_pendant_v1_0` | ILI9341 320×240 | SPI | FT6336U | Tasten, Encoder, 4-Stufen-Schalter, Potentiometer, Summer |

---

## Architekturübersicht

```mermaid
graph TD
    APP["app_main / ESP3DX::begin()"]
    BI["board_init()"]
    AM["activity_manager_init()"]
    BL["backlight_configure() + set(0)"]
    DISP["Display-Panel konfigurieren\n(SPI / I80 / RGB)"]
    TC["init_touch_controller()"]
    LVGL["init_lvgl()"]
    CE["control_events_init()"]
    BL_ON["backlight_set(DEFAULT_LEVEL)"]

    APP --> BI
    BI --> AM
    BI --> BL
    BI --> DISP
    BI --> TC
    BI --> LVGL
    LVGL --> CE
    BI --> BL_ON

    subgraph "init_lvgl()"
        LVI["lv_init()"]
        LVD["lv_display_create()"]
        LVB["Zeichenpuffer zuweisen\nDMA / SPIRAM"]
        LVF["lv_display_set_flush_cb()"]
        LVT["esp_timer_create(increase_lvgl_tick)"]
        LVR["lv_indev_create() × N"]

        LVI --> LVD --> LVB --> LVF --> LVT --> LVR
    end
```

---

## Initialisierungsabfolge

```mermaid
sequenceDiagram
    participant App as Anwendung
    participant BI as board_init()
    participant AM as ActivityManager
    participant Panel as Anzeigepanel
    participant Touch as Touch-IC
    participant LVGL as LVGL

    App->>BI: board_init()
    BI->>AM: activity_manager_init()
    AM-->>BI: ESP_OK
    BI->>Panel: konfigurieren (SPI/I80/RGB)
    Panel-->>BI: ESP_OK + Panel-Handle
    BI->>Touch: init_touch_controller()
    Touch-->>BI: ESP_OK
    BI->>LVGL: init_lvgl()
    LVGL->>LVGL: lv_init()
    LVGL->>LVGL: lv_display_create()
    LVGL->>LVGL: heap_caps_malloc(draw buf)
    LVGL->>LVGL: flush_cb / Tick-Timer registrieren
    LVGL->>LVGL: lv_indev_create() pro Gerät
    LVGL-->>BI: ESP_OK
    BI->>Panel: backlight_set(DEFAULT)
    BI-->>App: ESP_OK
```

---

## Varianten der Display-Flush-Pipeline

Die `lvgl_flush_cb()` jedes Boards überträgt eine gerenderte Pixelregion an das Panel und verwendet dabei eine von drei Synchronisierungsstrategien, bestimmt durch den Bustyp des Displays:

```mermaid
graph LR
    LVGL["LVGL-Render-Engine"]

    subgraph "SPI (ILI9341 / ST7796)"
        SPI_CB["lvgl_flush_cb()"]
        SPI_DMA["esp_lcd_panel_draw_bitmap()"]
        SPI_DONE["notify_lvgl_flush_ready()\n(on_color_trans_done ISR)"]
        SPI_CB --> SPI_DMA --> SPI_DONE
    end

    subgraph "I80 (RM68120 / ST7796-I80)"
        I80_CB["lvgl_flush_cb()"]
        I80_DMA["esp_lcd_panel_draw_bitmap()"]
        I80_ISR["i80_flush_ready_cb()\n(ISR bei fertigem I80-Bus)"]
        I80_CB --> I80_DMA --> I80_ISR
    end

    subgraph "RGB parallel (EK9716)"
        RGB_CB["lvgl_flush_cb()"]
        RGB_SEM1["xSemaphoreGive(sem_gui_ready)"]
        RGB_SEM2["xSemaphoreTake(sem_vsync_end)"]
        RGB_DMA["esp_lcd_panel_draw_bitmap()"]
        RGB_VSYNC["disp_on_vsync_event()\n(VSYNC-ISR)"]
        RGB_CB --> RGB_SEM1
        RGB_VSYNC --> RGB_SEM2
        RGB_SEM1 --> RGB_SEM2 --> RGB_DMA
    end

    LVGL --> SPI_CB
    LVGL --> I80_CB
    LVGL --> RGB_CB
```

---

## Diagramm der Komponenteninteraktion

```mermaid
graph TD
    BSP["bsp_board_initialization\n(board_init.c)"]

    BSP -->|"konfiguriert"| DISP_DRV["Anzeigetreiber\n(SPI / I80 / RGB)"]
    BSP -->|"konfiguriert"| TOUCH_DRV["Touch-Controller\n(GT911 / FT5x06 / FT6336U)"]
    BSP -->|"liefert"| PHY_IN["Physische Eingaben\n(Tasten / Drehgeber / Schalter / Potentiometer)"]
    BSP -->|"versorgt"| LVGL_INT["LVGL-Integration\n(Anzeige + indev-Registrierung)"]
    BSP -->|"initialisiert"| ACT_MGR["Aktivitätsmanager\n(Arbitrierung von Wake/Sleep)"]
    BSP -->|"delegiert"| CE["Control Events\n(board-specific LVGL events)"]
    BSP -->|"verwendet"| BUS_DRV["Bus Drivers\n(I2C / SPI)"]
    BSP -->|"verwendet"| IO_EXP["IO Expanders\n(TCA9554 on hmi43v3)"]
    BSP -->|"verwendet (PiBot)"| BUZZ["Buzzer"]

    LVGL_INT -->|"läuft auf"| LVGL_CORE["LVGL (Core 1)"]
    DISP_DRV -->|"Panel-Handle →"| LVGL_INT
    TOUCH_DRV -->|"Touchdaten →"| LVGL_INT
    PHY_IN -->|"Eingabeereignisse →"| LVGL_INT
```

---

## Dokumentation der Submodule

Das Modul `bsp_board_initialization` wird in vier Submodul-Dateien weiter dokumentiert. Jede Datei ist in sich abgeschlossen und behandelt einen Funktionsbereich, der zwischen den Board-Varianten gemeinsam (oder spezialisiert) ist.

| Submodul-Datei | Umfang | Abgedeckte Boards |
|---|---|---|
| [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md) | `init_lvgl()`, `increase_lvgl_tick()`, Zuweisung des Zeichenpuffers (DMA vs. SPIRAM), Registrierung der LVGL-Display-/Indev-Funktion, Zugriffsfunktionen (`get_lvgl_display`, `get_lvgl_lock`, `get_touch_indev`) | Alle Display-Boards |
| [bsp_board_initialization_display.md](bsp_board_initialization_display.md) | `lvgl_flush_cb()` pro Bustyp, `notify_lvgl_flush_ready` (SPI), `i80_flush_ready_cb` (I80), `disp_on_vsync_event` + Synchronisierung mit zwei Semaphoren (RGB), Pixel-Takt-Patch `bsp_accessFs` / `bsp_releaseFs` | Alle Display-Boards |
| [bsp_board_initialization_touch.md](bsp_board_initialization_touch.md) | `init_touch_controller()`, `touch_read_cb()` Zustandsmaschine zum Aufwecken (Übergangserkennung, Flag für verbrauchtes Aufweckereignis), Koordinatenabbildung von nativen GT911-Werten auf das Panel | Alle Touch-Boards |
| [bsp_board_initialization_inputs.md](bsp_board_initialization_inputs.md) | `button_read_cb()` (3 Tasten, Aufwecken pro Taste, `LV_EVENT_PRESSED/RELEASED`), `encoder_read_cb()` (adaptive Geschwindigkeit, Normierung auf ±1 Schritt), `switch_read_cb()` (4 Positionen, Absicherung gegen ungültigen Zustand), `potentiometer_read_cb()` (ADC→0–100-Abbildung, adaptiver Schwellwert, Timeout bei Inaktivität) | nur `pibot_pendant_v1_0` |

---

## Board ohne Anzeige — fysetc_wifi_pro

Das Board `fysetc_wifi_pro` hat kein Display, kein Touchpanel und keine Hardware-Bedienelemente. Sein `board_init()` ist ein minimaler Stub:

```c
esp_err_t board_init(void)
{
    esp3d_log("Initializing %s %s", BOARD_NAME_STR, BOARD_VERSION_STR);
    esp3d_log("Headless WiFi+SD board — no display, no touch, no hardware controls");
    return ESP_OK;
}
```

Dieses Board dient rein als Netzwerk- und SD-Gateway; die gesamte Benutzeroberfläche läuft über die WebUI, die von der Schicht [Netzwerk, Webdienste & Discovery](Network_and_Web_Services.md) bereitgestellt wird.

---

## Beziehungen zu anderen Modulen

| Verwandtes Modul | Beziehung |
|---|---|
| [BSP-Steuereignisse](bsp_control_events.md) | `control_events_init()` wird am Ende von `board_init()` aufgerufen, um board-spezifische LVGL-Eigenereignisse und die Bindungen der Eingabegerätegruppen zu registrieren |
| [Display-Treiber — SPI](display_drivers_spi.md) | `board_init` ruft `ili9341_spi_configure()` / `st7796_spi_configure()` auf, um die Panel- und IO-Handles zu erhalten, die in `init_lvgl()` verwendet werden |
| [Display-Treiber — I80](display_drivers_i80.md) | `board_init` ruft `disp_rm68120_configure()` / `disp_st7796_i80_configure()` auf und übergibt den ISR `i80_flush_ready_cb` |
| [Display-Treiber — RGB](display_drivers_rgb.md) | `board_init` ruft `disp_ek9716_configure()` auf und registriert `disp_on_vsync_event` über `esp_lcd_rgb_panel_register_event_callbacks()` |
| [Touch-Controller](touch_controllers.md) | `init_touch_controller()` delegiert an `touch_gt911_configure()`, `touch_ft5x06_configure()` oder `touch_ft6336u_configure()` |
| [IO-Expander](io_expanders.md) | `esp32s3_hmi43v3` ruft `io_tca9554_configure()` vor der Display- oder Touch-Initialisierung auf, um den gemeinsamen I2C-Bus zu schalten |
| [Bus-Treiber](bus_drivers.md) | Alle Touch-Treiber nutzen einen gemeinsamen I2C-Bus, der durch `bus_i2c_init()` innerhalb von `init_touch_controller()` initialisiert wird |
| [Physische Eingaben](physical_inputs.md) | Das PiBot-Handbediengerät konfiguriert `phy_buttons`, `phy_encoder`, `phy_switch`, `phy_potentiometer` innerhalb von `board_init()` |
| [Buzzer](buzzer.md) | Das PiBot-Handbediengerät ruft `buzzer_configure()` innerhalb von `board_init()` auf |
| [UI-Framework — display_core](ui_core.md) | Der LVGL-Task (`tft_ui_task`) übernimmt das von `get_lvgl_display()` / `get_lvgl_lock()` zurückgegebene Display-Handle und den Lock |
| [Core-Plattform — activity_manager](esp3d_activity_manager.md) | `activity_manager_init()` ist der erste Aufruf in jedem `board_init()`; `activity_process_event()` wird in jedem Callback zum Lesen von Eingaben verwendet |

---

## Wichtige Feature-Flags zur Build-Zeit

| Flag | Wirkung |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | Schützt alle Display- und LVGL-Initialisierungen; ohne sie ruft `board_init()` nur `activity_manager_init()` auf |
| `ESP3D_TOUCH_FEATURE` | Aktiviert `init_touch_controller()` und registriert `touch_indev` in LVGL |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | Aktiviert `backlight_configure()` und das Auf-0-Setzen bzw. Zurücksetzen auf den Standardwert um die Display-Initialisierung herum |
| `ESP3D_SNAPSHOT_FEATURE` | Aktiviert die Pixel-Aufnahme in `lvgl_flush_cb` in eine Datei (Screenshot auf SD) |
| `ESP3D_PATCH_FS_ACCESS_RELEASE` | Aktiviert `bsp_accessFs()` / `bsp_releaseFs()`, um den RGB-Pixeltakt während des SD-Zugriffs zu drosseln |
| `ESP3D_HARDWARE_BUTTONS_FEATURE` | Aktiviert `button_read_cb()` und `button_indev` (nur PiBot) |
| `ESP3D_HARDWARE_ENCODER_FEATURE` | Aktiviert `encoder_read_cb()` und `encoder_indev` (nur PiBot) |
| `ESP3D_HARDWARE_SWITCH_FEATURE` | Aktiviert `switch_read_cb()` und `switch_indev` (nur PiBot) |
| `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | Aktiviert `potentiometer_read_cb()` und `potentiometer_indev` (nur PiBot) |
| `ESP3D_BUZZER_FEATURE` | Aktiviert `buzzer_configure()` (nur PiBot) |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | Reserviert einen zweiten Zeichenpuffer, um Tearing auf SPI-/I80-Boards zu reduzieren |
