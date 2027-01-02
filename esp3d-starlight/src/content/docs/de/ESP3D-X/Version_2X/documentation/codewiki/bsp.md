---
title: "BSP — Board Support Package"
---

# BSP — Board Support Package

## Übersicht

Die BSP (Board Support Package) ist die **Hardware-Abstraktionsschicht** der Firmware des Pibot CNC-Handbediengeräts. Sie überbrückt die Kluft zwischen der Anwendungsschicht (LVGL-Benutzeroberfläche, CNC-Ansichten) und der physikalischen Hardware jeder unterstützten Board-Variante. Jedes Board-Ziel erhält seine eigene BSP-Komponente, die einen einzigen, einheitlichen Initialisierungsvertrag (`board_init()`) implementiert, wodurch der Rest der Firmware boardunabhängig bleibt.

Die BSP übernimmt:
- Initialisierung des Display-Controllers und LVGL-Integration (Flush-Callback, Tick-Timer, Farbumkehrung)
- Initialisierung des Touchscreen-Controllers und Anbindung des LVGL-Eingabegeräts
- Physische Bedienelemente: Drehgeber, Tasten, Schalter mit 4 Stellungen, Potentiometer
- Steuerung der Hintergrundbeleuchtung (PWM)
- Buzzer-Treiber und Tonsequencer
- IO-Expander-Chips (über I²C angeschlossene GPIO-Erweiterer)
- Kommunikationsbusse (I²C, Software-SPI), die von mehreren Peripheriegeräten geteilt werden
- USB-OTG-Seriell-Host-Stack (Virtual-COM-Port-Adapter)
- Auslesen analoger Sensoren (ADC)
- Eigene LVGL-Event-IDs für Hardware-Bedienelemente
- Aufnahme von Bildschirm-Snapshots (Pixeldump in eine Datei während des LVGL-Flushs)
- Integration des Activity-Managers (Display-Aufwachen bei der ersten Berührung/Eingabe)

---

## Unterstützte Boards

| Board | MCU | Display | Schnittstelle | Touch-IC | Zusätzliche Eingaben |
|---|---|---|---|---|---|
| `dlc32_max_lcd` | ESP32 | ST7796 | SPI | FT6336U (I²C) | — |
| `esp32_2432s028r` | ESP32 | ILI9341 | SPI | XPT2046 (SW SPI) | — |
| `esp32_3248s035c` | ESP32 | ST7796 | SPI | GT911 (I²C) | — |
| `esp32_3248s035r` | ESP32 | ST7796 | SPI | XPT2046 (gemeinsames SPI) | — |
| `esp32s3_4827s043c` | ESP32-S3 | ILI9485 | RGB | GT911 (I²C) | — |
| `esp32s3_8048_touch_lcd_7` | ESP32-S3 | ST7262 | RGB | GT911 (I²C) | CH422G-Expander (SD-CS) |
| `esp32s3_8048s043c` | ESP32-S3 | ST7262 | RGB | GT911 (I²C) | — |
| `esp32s3_8048s050c` | ESP32-S3 | ST7262 | RGB | GT911 (I²C) | — |
| `esp32s3_8048s070c` | ESP32-S3 | ST7262 | RGB | GT911 (I²C) | — |
| `esp32s3_bzm_tft35_gt911` | ESP32-S3 | ST7796 | SPI | GT911 (I²C) | — |
| `esp32s3_hmi43v3` | ESP32-S3 | RM68120 | Intel 8080 | GT911 (I²C) | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ESP32-S3 | ST7796 | Intel 8080 | FT5x06 (I²C) | — |
| `fysetc_wifi_pro` | ESP32-S3 | — | — | — | Ohne Display (nur WiFi+SD) |
| `pibot_pendant_v1_0` | ESP32-S3 | ILI9341 | SPI | XPT2046 (SW SPI) | Encoder, Tasten, Schalter, Potentiometer, Buzzer |

---

## Architekturübersicht

```mermaid
graph TD
    APP["Anwendungsschicht\n(LVGL-Benutzeroberfläche / CNC-Bildschirme)"]

    subgraph BSP["BSP - Board-Unterstützungspaket"]
        BI["board_init()"]
        LVGL_INT["LVGL-Integration\n(flush_cb / tick / indev)"]
        CE["Steuereignisse\n(eigene LVGL-Ereignis-IDs)"]
        AM["Aktivitätsmanager\n(Aufwecken des Bildschirms)"]

        subgraph DISP["Anzeigetreiber"]
            SPI_D["SPI: ILI9341 / ST7796"]
            I80_D["I80: RM68120 / ST7796-i80"]
            RGB_D["RGB: ILI9485 / ST7262 / EK9716"]
        end

        subgraph TOUCH["Touch-Controller"]
            T1["GT911 (I²C)"]
            T2["FT5x06 / FT6336U (I²C)"]
            T3["XPT2046 (SPI)"]
        end

        subgraph PHY["Physische Eingänge (pibot)"]
            ENC["Drehgeber (PCNT)"]
            BTN["Tasten (GPIO)"]
            SW["Schalter mit 4 Positionen"]
            POT["Potentiometer (ADC)"]
        end

        subgraph BUS["Busse"]
            I2C["I²C-Bus"]
            SWSPI["Software-SPI-Bus"]
        end

        subgraph IO["IO-Expander"]
            CH422G_C["CH422G (I²C)"]
            TCA9554_C["TCA9554 (I²C)"]
        end

        BUZZER["Buzzer / Tonsequencer"]
        USB_S["USB-Seriell-Host\n(CH9102 / PL2303 / STM32)"]
        SENSOR["Analoger Sensor (ADC)"]
        SNAP["Snapshot (Pixeldump)"]
        BL["Hintergrundbeleuchtung (PWM)"]
    end

    APP -- "get_lvgl_display()\nget_lvgl_lock()\nget_touch_indev()" --> BSP
    BI --> BL
    BI --> DISP
    BI --> TOUCH
    BI --> PHY
    BI --> LVGL_INT
    BI --> CE
    BI --> AM
    TOUCH --> BUS
    IO --> BUS
    LVGL_INT --> SNAP
```

---

## Initialisierungsablauf

Jeder `board_init()` folgt dieser geordneten Sequenz, wobei optionale Schritte durch CMake-Feature-Flags geschützt sind:

```mermaid
sequenceDiagram
    participant APP as Anwendung
    participant BI as board_init()
    participant BL as Hintergrundbeleuchtung
    participant DISP as Anzeigetreiber
    participant TOUCH as Touch-Controller
    participant PHY as Physische Eingaben
    participant LVGL as LVGL

    APP->>BI: board_init()
    BI->>BI: activity_manager_init()
    BI->>BL: backlight_configure() → set(0%)
    BI->>DISP: [spi/i80/rgb]_configure()
    BI->>TOUCH: bus_i2c_init() / bus_sw_spi_init()
    BI->>TOUCH: touch_xxx_configure()
    BI->>PHY: phy_encoder / phy_buttons / phy_switch / phy_potentiometer
    note over PHY: nur pibot_pendant_v1_0
    BI->>LVGL: lv_init() + lv_display_create()
    BI->>LVGL: flush_cb / Tick-Timer / indev registrieren
    BI->>LVGL: control_events_init()
    BI->>BL: backlight_set(default %)
    BI-->>APP: ESP_OK
```

---

## Architektur der Display-Schnittstelle

Es werden drei unterschiedliche Display-Bustypen verwendet, jeder mit einer eigenen LVGL-Flush-Strategie:

### SPI-Displays (ESP32-Boards)

Boards: `dlc32_max_lcd`, `esp32_2432s028r`, `esp32_3248s035c`, `esp32_3248s035r`, `esp32s3_bzm_tft35_gt911`, `pibot_pendant_v1_0`

Die SPI-Übertragung ist **asynchron über DMA**. `notify_lvgl_flush_ready` ist als Callback `on_color_trans_done` des Panel-IO registriert und wird vom SPI-Interrupt ausgelöst, um LVGL zu signalisieren, dass der Framebuffer frei ist.

```mermaid
sequenceDiagram
    participant LVGL
    participant flush_cb
    participant LCD_PANEL as esp_lcd-Panel (SPI)

    LVGL->>flush_cb: lvgl_flush_cb(area, px_map)
    flush_cb-->>flush_cb: optionales Erfassen eines Snapshots
    flush_cb-->>flush_cb: optionales RGB565-Byte-Swap
    flush_cb->>LCD_PANEL: esp_lcd_panel_draw_bitmap()
    Note over LCD_PANEL: DMA-Übertragung (async)
    LCD_PANEL-->>flush_cb: on_color_trans_done-ISR
    flush_cb->>LVGL: lv_display_flush_ready()
```

### Intel 8080 (I80)-Displays (ESP32-S3)

Boards: `esp32s3_hmi43v3` (RM68120), `esp32s3_zx3d50ce02s_usrc_4832` (ST7796-i80)

Verwendet den ESP-IDF-I80-Treiber für den Parallelbus. Anstelle des Callbacks für die abgeschlossene SPI-Übertragung wird ein eigener `i80_flush_ready_cb` registriert. Der Flush wird synchron abgeschlossen, bevor LVGL benachrichtigt wird. Die panelspezifische API ist in [display_drivers_i80.md](display_drivers_i80.md) beschrieben.

### RGB-Parallel-Displays (ESP32-S3)

Boards: `esp32s3_4827s043c`, `esp32s3_8048_touch_lcd_7`, `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c`

RGB-Panels streamen kontinuierlich aus einem gemeinsamen Frame-Puffer. Tearing wird verhindert, indem der LVGL-Flush mit dem VSYNC-Signal des Panels mithilfe von zwei binären Semaphoren synchronisiert wird:

```mermaid
sequenceDiagram
    participant LVGL
    participant flush_cb as lvgl_flush_cb
    participant VSYNC_ISR as disp_on_vsync_event (ISR)
    participant RGB as RGB-Panel-DMA

    LVGL->>flush_cb: Rendering abgeschlossen → flush_cb aufrufen
    flush_cb-->>flush_cb: Snapshot / Byte-Swap
    flush_cb->>flush_cb: xSemaphoreGive(sem_gui_ready)
    VSYNC_ISR->>VSYNC_ISR: VSYNC-Impuls des Panels wird ausgelöst
    VSYNC_ISR->>VSYNC_ISR: xSemaphoreTake(sem_gui_ready)
    VSYNC_ISR->>flush_cb: xSemaphoreGive(sem_vsync_end)
    flush_cb->>flush_cb: xSemaphoreTake(sem_vsync_end) wird freigegeben
    flush_cb->>RGB: esp_lcd_panel_draw_bitmap()
    flush_cb->>LVGL: lv_display_flush_ready()
```

> **Konflikt zwischen RGB und SD-Karte (`ESP3D_PATCH_FS_ACCESS_RELEASE`):** Auf Boards, auf denen sich die SPI-Datenpins mit dem Pfad des RGB-Pixeltakts überschneiden, führt der Zugriff auf die SD-Karte, während das RGB-Panel mit voller Geschwindigkeit läuft, zu Störungen oder Datenbeschädigung. Das BSP stellt `bsp_accessFs()` und `bsp_releaseFs()` bereit, um die Pixel-Takt-Frequenz (`DISPLAY_PATCH_FS_FREQ_HZ`) während SD-Vorgängen vorübergehend zu senken. Siehe [display_drivers_rgb.md](display_drivers_rgb.md).

---

## Aufweckmuster für Touch

Alle Implementierungen von `touch_read_cb` für Touch verwenden dasselbe Wake-up-Protokoll des Aktivitätsmanagers: **Das erste Berührungsereignis nach einer Phase, in der das Display untätig war, wird stillschweigend verbraucht** — es weckt den Bildschirm, wird aber nicht an LVGL weitergeleitet, um versehentliche UI-Aktionen beim Aufwecken zu verhindern.

```mermaid
stateDiagram-v2
    [*] --> Released
    Released --> FirstPress: touch_data.is_pressed\n(Bildschirm war im Leerlauf)
    FirstPress --> WakeUpConsumed: activity_process_event() == false\n(war im Schlafmodus)
    FirstPress --> NormalPress: activity_process_event() == true\n(bereits aktiv)
    WakeUpConsumed --> Released: Finger angehoben\n(Ereignis an LVGL unterdrückt)
    NormalPress --> Released: Finger angehoben\n(Ereignis an LVGL weitergeleitet)
    Released --> NormalPress: touch_data.is_pressed\n(Bildschirm bereits aktiv)
```

---

## Bildschirm-Snapshot-Funktion

Wenn `ESP3D_SNAPSHOT_FEATURE` aktiviert ist, fängt `lvgl_flush_cb` den Pixel-Puffer bei jedem Flush ab und schreibt ihn in Chunks zu 120 Bytes in eine Datei. Die Struktur `snapshot_state_t` koordiniert den Zugriff zwischen dem LVGL-Task (Schreiben) und jedem Task, der einen Snapshot auslöst:

```c
typedef struct {
    FILE*             file;              // Open output file
    volatile bool     error;            // Write error flag
    uint32_t          expected_pixels;  // Full-frame pixel count
    volatile uint32_t captured_pixels;  // Pixels flushed so far
    SemaphoreHandle_t mutex;            // Guards concurrent flush access
    volatile bool     initialized;      // Snapshot system ready
    volatile bool     ongoing;          // Capture in progress
} snapshot_state_t;
```

Der Snapshot gilt als abgeschlossen, wenn `captured_pixels >= expected_pixels` ist.

---

## Dokumentation der Sub-Module

| Sub-Modul | Beschreibung | Datei |
|---|---|---|
| **Board-Initialisierung** | `board_init()` pro Board, LVGL-Puffer-Zuweisung, Flush-Strategien | [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) |
| **Steuerungseignisse** | Registrierung eigener LVGL-Ereigniscodes für Schalter und Potentiometer | [bsp_bsp_control_events.md](bsp_bsp_control_events.md) |
| **SPI-Display-Treiber** | ILI9341- und ST7796-SPI-Panel-Treiber + PWM-Backlight-Controller | [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md) |
| **Intel-8080-Display-Treiber** | RM68120- und ST7796-i80-Parallelbus-Panel-Treiber | [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md) |
| **RGB-Display-Treiber** | ILI9485-, ST7262- und EK9716-RGB-Parallelpanel-Konfiguration | [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md) |
| **Touch-Controller** | GT911-, FT5x06-, FT6336U- und XPT2046-Touch-IC-Treiber | [bsp_touch_controllers.md](bsp_touch_controllers.md) |
| **IO-Expander** | CH422G- und TCA9554-I²C-GPIO-Expander | [bsp_io_expanders.md](bsp_io_expanders.md) |
| **Bus-Treiber** | Gemeinsamer I²C-Bus- und Software-(bitbang-)SPI-Bus-Treiber | [bsp_bus_drivers.md](bsp_bus_drivers.md) |
| **Physische Eingaben** | Drehgeber (PCNT), Taster, Schalter mit 4 Positionen, Potentiometer | [bsp_physical_inputs.md](bsp_physical_inputs.md) |
| **USB-serieller Host** | USB-OTG-Host-Stack und CH9102-/PL2303-/STM32-VCP-Implementierungen | [bsp_usb_serial.md](bsp_usb_serial.md) |
| **Buzzer** | PWM-Buzzer-Treiber und FreeRTOS-Tonsequencer-Task | [bsp_buzzer.md](bsp_buzzer.md) |
| **Analoger Sensor** | ADC-basierter Analog-Sensor-Treiber | [bsp_sensor_analog.md](bsp_sensor_analog.md) |

---

## Zusammenhang mit anderen Modulen

- **[UI-Framework](ui_core.md)** (`ESP3DXUi` / `tft_ui_task`): ruft `get_lvgl_display()`, `get_lvgl_lock()` und `get_touch_indev()` auf, nachdem `board_init()` abgeschlossen ist, um die LVGL-Ereignisschleife auf Core 1 anzusteuern.
- **[Core-Plattform](esp3d_core.md)** (`esp3d_lvgl.cpp`): verwendet `lv_timer_pause_all()` / `lv_timer_resume_all()` und bindet den Snapshot-Deinit-Hook ein.
- **[Dateisystem](filesystem.md)** (`ESP3DFlash`, `ESP3DSd`): ruft `bsp_accessFs()` / `bsp_releaseFs()` auf Boards mit Konflikten um den Pixel-Takt bzw. den SPI-Bus auf (RGB-Display + SD-Karte) auf.
- **[Sound-Modul](buzzer.md)** (`main/modules/buzzer/esp3d_sound.h`): das `ESP3DSound` auf Anwendungsebene (`esp3d_sound`) steuert den BSP-Buzzer-Treiber in `hardware/common/drivers/buzzer/` über sein Ton-Backend.
- **[Activity Manager](esp3d_core.md)**: wird von `board_init()` initialisiert und bei jedem Touch- oder physischen Eingabereignis abgefragt, um den Leerlauf- bzw. Aufwachzustand des Bildschirms zu verwalten.
