---
title: "BSP-Board-Initialisierungsmodul"
---

# BSP-Board-Initialisierungsmodul

## Übersicht

Das Modul `bsp_bsp_board_initialization` ist die **boardspezifische Hardware-Initialisierungsschicht** für die zweite Stufe der unterstützten Boards in der ESP32/ESP32-S3-Handbediengerät-Firmware. Jede Board-Variante in diesem Modul stellt eine konkrete Implementierung von `board_init.c` bereit, die ihre spezifische Kombination aus Display-Controller, Touch-Controller, physischen Eingaben und LVGL-Framework in der richtigen Reihenfolge hochfährt.

Dieses Modul ist untergeordnet dem umfassenderen [`bsp`](bsp.md)-Modul und fungiert als Integrationsschnittstelle auf unterster Ebene zwischen den unverarbeiteten Hardware-Treibern und dem LVGL-basierten Benutzeroberflächensystem. Es verantwortet den **LVGL-Tick-Timer**, die **Display-Flush-Pipeline**, die **Registrierung der Eingabegeräte** und den **optionalen PCLK-Patch für den Dateisystemzugriff** für Boards mit RGB-Panel.

---

## Abgedeckte Boards

| Board | SoC | Display | Bus | Touch | Zusätzliche Eingänge |
|---|---|---|---|---|---|
| `esp32s3_8048s070c` | ESP32-S3 | EK9716 | RGB parallel | GT911 | — |
| `esp32s3_bzm_tft35_gt911` | ESP32-S3 | ST7796 | SPI | GT911 | — |
| `esp32s3_hmi43v3` | ESP32-S3 | RM68120 | Intel 8080 (i80) | FT5x06 | TCA9554 IO-Expander |
| `esp32s3_zx3d50ce02s_usrc_4832` | ESP32-S3 | ST7796 | Intel 8080 (i80) | FT5x06 | — |
| `fysetc_wifi_pro` | ESP32-S3 | — | — | — | WiFi+SD ohne Display |
| `pibot_pendant_v1_0` | ESP32 | ILI9341 | SPI | FT6336U | Tasten, Encoder, 4-Stufen-Schalter, Potentiometer, Summer |

---

## Architektur

### Position des Moduls in der BSP-Hierarchie

```mermaid
graph TD
    HAL["Hardware_Abstraction_Layer"]
    BSP["bsp (übergeordnetes Modul)"]
    THIS["bsp_bsp_board_initialization\n(this module)"]
    CTRL["bsp_bsp_control_events"]
    DISP_SPI["bsp_display_drivers_spi"]
    DISP_I80["bsp_display_drivers_i80"]
    DISP_RGB["bsp_display_drivers_rgb"]
    TOUCH["bsp_touch_controllers"]
    IO_EXP["bsp_io_expanders"]
    BUS["bsp_bus_drivers"]
    PHY["bsp_physical_inputs"]
    BUZZ["bsp_buzzer"]

    HAL --> BSP
    BSP --> THIS
    BSP --> CTRL
    BSP --> DISP_SPI
    BSP --> DISP_I80
    BSP --> DISP_RGB
    BSP --> TOUCH
    BSP --> IO_EXP
    BSP --> BUS
    BSP --> PHY
    BSP --> BUZZ

    THIS --> CTRL
    THIS --> DISP_SPI
    THIS --> DISP_I80
    THIS --> DISP_RGB
    THIS --> TOUCH
    THIS --> IO_EXP
    THIS --> BUS
    THIS --> PHY
    THIS --> BUZZ
```

### Einbindung in die Firmware

```mermaid
graph LR
    MAIN["main.cpp\napp_main()"]
    CORE["Kernplattform\nESP3DX::begin()"]
    BOARD["board_init()\n(dieses Modul)"]
    LVGL["LVGL-Framework\ntft_ui_task - Core 1"]
    UI["UI-Framework\nUIManager / Ansichten"]
    HW["Hardware-Treiber\nAnzeige / Touch / Eingaben"]

    MAIN --> CORE
    CORE --> BOARD
    BOARD --> HW
    BOARD --> LVGL
    LVGL --> UI

    style BOARD fill:#f0ad4e,color:#000
```

`board_init()` wird früh in der Systemstartsequenz aufgerufen. Er muss abgeschlossen sein, bevor `tft_ui_task` damit beginnt, LVGL auf Core 1 auszuführen. Alle LVGL-Aufrufe nach diesem Zeitpunkt müssen durch das von `get_lvgl_lock()` zurückgegebene Mutex `lvgl_api_lock` geschützt werden.

---

## Komponentenbeziehungen pro Board

```mermaid
graph TD
    subgraph rgb ["esp32s3_8048s070c - RGB-Panel"]
        B1_INIT["board_init()"]
        B1_EK["disp_ek9716_configure()"]
        B1_I2C["bus_i2c_init()"]
        B1_GT["touch_gt911_configure()"]
        B1_LVGL["init_lvgl()"]
        B1_VSYNC["disp_on_vsync_event() - VSYNC-ISR"]
        B1_FLUSH["lvgl_flush_cb()"]
        B1_FS["bsp_accessFs() / bsp_releaseFs()"]

        B1_INIT --> B1_EK
        B1_INIT --> B1_I2C --> B1_GT
        B1_INIT --> B1_LVGL --> B1_FLUSH
        B1_VSYNC -.->|VSYNC-Semaphore| B1_FLUSH
        B1_FS -.->|PCLK drosseln| B1_EK
    end

    subgraph spi_bzm ["esp32s3_bzm_tft35_gt911 - SPI-Panel"]
        B2_INIT["board_init()"]
        B2_ST["st7796_spi_configure()"]
        B2_GT2["touch_gt911_configure()"]
        B2_LVGL2["init_lvgl()"]
        B2_CB["notify_lvgl_flush_ready() - DMA-ISR"]
        B2_FLUSH2["lvgl_flush_cb()"]

        B2_INIT --> B2_ST
        B2_INIT --> B2_GT2
        B2_INIT --> B2_LVGL2 --> B2_FLUSH2
        B2_CB -.->|DMA abgeschlossen| B2_LVGL2
    end

    subgraph i80_hmi ["esp32s3_hmi43v3 - i80-Panel + IO-Expander"]
        B3_INIT["board_init()"]
        B3_I2C["bus_i2c_init()"]
        B3_TCA["io_tca9554_configure()"]
        B3_RM["disp_rm68120_configure()"]
        B3_FT["touch_ft5x06_configure()"]
        B3_LVGL3["init_lvgl()"]
        B3_CB3["i80_flush_ready_cb() - i80-ISR"]
        B3_FLUSH3["lvgl_flush_cb()"]

        B3_INIT --> B3_I2C --> B3_TCA --> B3_RM
        B3_INIT --> B3_FT
        B3_INIT --> B3_LVGL3 --> B3_FLUSH3
        B3_CB3 -.->|Übertragung abgeschlossen| B3_LVGL3
    end

    subgraph pibot ["pibot_pendant_v1_0 - SPI + alle physischen Eingänge"]
        P_INIT["board_init()"]
        P_ILI["ili9341_spi_configure()"]
        P_FT6["touch_ft6336u_configure()"]
        P_BTN["phy_buttons_configure()"]
        P_ENC["phy_encoder_configure()"]
        P_SW["phy_switch_configure()"]
        P_POT["phy_potentiometer_configure()"]
        P_BUZ["buzzer_configure()"]
        P_LVGL["init_lvgl()"]
        P_DONE["notify_lvgl_flush_ready() - DMA-ISR"]

        P_INIT --> P_ILI
        P_INIT --> P_FT6
        P_INIT --> P_BTN
        P_INIT --> P_ENC
        P_INIT --> P_SW
        P_INIT --> P_POT
        P_INIT --> P_BUZ
        P_INIT --> P_LVGL
        P_DONE -.->|DMA abgeschlossen| P_LVGL
    end
```

---

## Initialisierungsabläufe

### `board_init()` — Allgemeiner Ablauf

```mermaid
flowchart TD
    START(["board_init() aufgerufen"])
    ACT["activity_manager_init()"]
    BL_OFF["backlight_set(0)\nif ESP3D_BRIGHTNESS_CONTROL_FEATURE"]
    IO_EXP["init_io_expander()\nnur hmi43v3"]
    DISP["Displaytreiber konfigurieren\nboardspezifisch"]
    TOUCH_INIT["init_touch_controller()\nif ESP3D_TOUCH_FEATURE"]
    PHYS["Physische Eingänge initialisieren\nnur pibot: Tasten / Encoder / Schalter / Potentiometer / Summer"]
    LVGL_INIT["init_lvgl()"]
    BL_ON["backlight_set(DEFAULT_LEVEL)\nif ESP3D_BRIGHTNESS_CONTROL_FEATURE"]
    CTRL["control_events_init()"]
    DONE(["board_init() → ESP_OK"])

    START --> ACT --> BL_OFF --> IO_EXP --> DISP --> TOUCH_INIT --> PHYS --> LVGL_INIT --> BL_ON --> CTRL --> DONE

    style START fill:#27ae60,color:#fff
    style DONE fill:#27ae60,color:#fff
    style IO_EXP fill:#e8d5a3,color:#000
    style BL_OFF fill:#e8d5a3,color:#000
    style BL_ON fill:#e8d5a3,color:#000
    style PHYS fill:#e8d5a3,color:#000
```

> Schritte mit beigem Hintergrund sind von Compile-time-Feature-Flags abhängig (`ESP3D_BRIGHTNESS_CONTROL_FEATURE`, `ESP3D_TOUCH_FEATURE`, `ESP3D_HARDWARE_BUTTONS_FEATURE` usw.). `fysetc_wifi_pro` überspringt alle Anzeige- und Eingabeschritte — sein `board_init()` protokolliert den Zustand ohne Display und gibt sofort zurück.

### `init_lvgl()` — Interner Ablauf

```mermaid
flowchart TD
    START2(["init_lvgl() aufgerufen"])
    LVINIT["lv_init()"]
    GET_HANDLE["Get panel/IO handle\nfrom display driver (board-specific getter)"]
    CREATE_DISP["lv_display_create(WIDTH, HEIGHT)"]
    ALLOC["heap_caps_malloc(draw_buf_size)\nSPIRAM for RGB - DMA for SPI and i80"]
    SET_BUF["lv_display_set_buffers(buf1, buf2, size)\nLV_DISPLAY_RENDER_MODE_PARTIAL"]
    SET_FMT["lv_display_set_color_format(LV_COLOR_FORMAT_RGB565)"]
    SET_FLUSH["lv_display_set_flush_cb(lvgl_flush_cb)"]
    TICK_TIMER["esp_timer_create() + esp_timer_start_periodic()\nincrease_lvgl_tick every LVGL_TICK_PERIOD_MS"]
    REG_CB["Register driver completion callback\nnotify_lvgl_flush_ready / i80_flush_ready_cb /\ndisp_on_vsync_event (board-specific)"]
    TOUCH_INDEV["lv_indev_create(LV_INDEV_TYPE_POINTER)\ntouch_read_cb - if ESP3D_TOUCH_FEATURE"]
    EXTRA_INDEV["Register extra indevs\nbutton / encoder / switch / potentiometer\npibot_pendant_v1_0 only"]
    DONE2(["init_lvgl() → ESP_OK"])

    START2 --> LVINIT --> GET_HANDLE --> CREATE_DISP --> ALLOC --> SET_BUF --> SET_FMT --> SET_FLUSH --> TICK_TIMER --> REG_CB --> TOUCH_INDEV --> EXTRA_INDEV --> DONE2

    style START2 fill:#2980b9,color:#fff
    style DONE2 fill:#2980b9,color:#fff
    style EXTRA_INDEV fill:#e8d5a3,color:#000
```

---

## Display-Flush-Pipeline nach Bus-Typ

Jeder Bus-Typ verwendet einen anderen Mechanismus, um LVGL zu signalisieren, dass die Frame-Daten von der Hardware verarbeitet wurden.

### SPI — ILI9341 (pibot) und ST7796-SPI (bzm_tft35)

```mermaid
sequenceDiagram
    participant LVGL as LVGL (Core 1)
    participant FLUSH as lvgl_flush_cb()
    participant DRV as SPI-DMA
    participant ISR as notify_lvgl_flush_ready() [ISR]

    LVGL->>FLUSH: Rendering abgeschlossen → flush_cb aufrufen
    FLUSH->>FLUSH: Pixelaufnahme des Snapshots [falls ESP3D_SNAPSHOT_FEATURE]
    FLUSH->>FLUSH: lv_draw_sw_rgb565_swap() [falls DISPLAY_SWAP_COLOR_FLAG]
    FLUSH->>DRV: esp_lcd_panel_draw_bitmap() - asynchroner DMA-Transfer
    Note over DRV,ISR: DMA-Transfer läuft im Hintergrund
    DRV-->>ISR: on_color_trans_done wird ausgelöst
    ISR->>LVGL: lv_display_flush_ready()
    LVGL->>LVGL: Nächstes Rendering planen
```

### Intel 8080 / i80 — RM68120 (hmi43v3) und ST7796-i80 (zx3d50)

```mermaid
sequenceDiagram
    participant LVGL as LVGL (Core 1)
    participant FLUSH as lvgl_flush_cb()
    participant DRV as i80-Bus
    participant ISR as i80_flush_ready_cb() [ISR]

    LVGL->>FLUSH: Render abgeschlossen → flush_cb aufrufen
    FLUSH->>FLUSH: Snapshot-Pixelaufnahme [wenn ESP3D_SNAPSHOT_FEATURE]
    FLUSH->>FLUSH: lv_draw_sw_rgb565_swap() [wenn DISPLAY_SWAP_COLOR_FLAG]
    FLUSH->>DRV: esp_lcd_panel_draw_bitmap()
    DRV-->>ISR: Transfer abgeschlossen - bei der Konfiguration registriert
    ISR->>LVGL: lv_display_flush_ready()
    LVGL->>LVGL: Nächstes Render planen
```

### RGB-Parallel — EK9716 (8048s070c) — Tearing-frei mit VSYNC

```mermaid
sequenceDiagram
    participant LVGL as LVGL (Core 1)
    participant FLUSH as lvgl_flush_cb()
    participant DRV as RGB-Panel
    participant VSYNC as disp_on_vsync_event() [VSYNC ISR]

    Note over LVGL,VSYNC: Zwei binäre Semaphoren: sem_gui_ready und sem_vsync_end

    LVGL->>FLUSH: Render abgeschlossen → flush_cb aufrufen
    FLUSH->>FLUSH: Pixelaufnahme des Snapshots [wenn ESP3D_SNAPSHOT_FEATURE]
    FLUSH->>FLUSH: lv_draw_sw_rgb565_swap() [wenn DISPLAY_SWAP_COLOR_FLAG]
    FLUSH->>FLUSH: xSemaphoreGive(sem_gui_ready)
    FLUSH->>FLUSH: xSemaphoreTake(sem_vsync_end, portMAX_DELAY) - BLOCKIERT
    Note over DRV,VSYNC: Hardware-VSYNC-Interrupt wird ausgelöst
    DRV-->>VSYNC: on_vsync-Callback
    VSYNC->>VSYNC: xSemaphoreTakeFromISR(sem_gui_ready)
    VSYNC->>VSYNC: xSemaphoreGiveFromISR(sem_vsync_end)
    FLUSH->>DRV: esp_lcd_panel_draw_bitmap()
    FLUSH->>LVGL: lv_display_flush_ready()
    LVGL->>LVGL: Nächsten Render-Vorgang planen
```

> **Warum VSYNC-Synchronisierung?** RGB-Panels geben kontinuierlich Bildinhalte aus einem gemeinsamen Frame-Buffer im PSRAM aus. Ohne diese Synchronisierung gerät das Schreiben neuer Pixeldaten in einen Wettlauf mit dem laufenden Scanout und erzeugt sichtbares Tearing. Die beiden Semaphoren stellen sicher, dass Pixeldaten nur während des Vertical-Blanking-Intervalls geschrieben werden. Siehe [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) für das vollständige RGB-Treibermodell.

---

## Touch-Eingabe und Wake-Up-Behandlung

Alle Boards mit Touch implementieren dasselbe **Wake-Up-Consumption-Muster** in `touch_read_cb()`. Das erste Touch-Ereignis nach einem Inaktivitäts-Timeout weckt den Bildschirm, wird aber **nicht an die Benutzeroberfläche weitergeleitet**, und verhindert so versehentliche Aktivierungen.

```mermaid
flowchart TD
    READ["Touch-Treiber lesen\nGT911 / FT5x06 / FT6336U"]
    PRESSED{is_pressed?}

    FIRST{Erstmals gedrückt?\nnot last_pressed_state}
    WAKE_CHK["activity_process_event()\ngibt false zurück = System war im Ruhezustand"]
    CONSUME["touch_consumed_for_wakeup = true\nMeldung: STATE_RELEASED"]
    NORM_PRESS["touch_consumed_for_wakeup = false\nMeldung: STATE_PRESSED bei x,y"]

    STILL_HELD{Immer noch gehalten\nund nicht verarbeitet?}
    HOLD_PRESS["Meldung: STATE_PRESSED"]
    HOLD_REL["Meldung: STATE_RELEASED"]

    WAS_PRESS{Zuvor\ngedrückt?}
    IGNORE_REL["Consumed-Flag zurücksetzen\nRelease ignorieren (Aufwachzyklus)"]
    NORM_REL["activity_process_event()\nMeldung: STATE_RELEASED"]
    IDLE["Bericht: STATE_RELEASED"]

    READ --> PRESSED
    PRESSED -->|ja| FIRST
    PRESSED -->|nein| WAS_PRESS

    FIRST -->|ja - Übergang| WAKE_CHK
    WAKE_CHK -->|schlief| CONSUME
    WAKE_CHK -->|war aktiv| NORM_PRESS

    FIRST -->|nein - weiterhin gehalten| STILL_HELD
    STILL_HELD -->|nicht verbraucht| HOLD_PRESS
    STILL_HELD -->|verbraucht| HOLD_REL

    WAS_PRESS -->|ja - Freigabeübergang| IGNORE_REL
    IGNORE_REL -->|wurde verbraucht| IGNORE_REL
    IGNORE_REL -->|war normal| NORM_REL
    WAS_PRESS -->|nein| IDLE
```

Die Funktion `activity_process_event()` wird von der Komponente `activity_manager` bereitgestellt. Details zur Struktur `control_event_t` und zur Ereignisregistrierung finden Sie in [`bsp_bsp_control_events.md`](bsp_bsp_control_events.md).

---

## Callbacks für physische Eingaben (nur PiBot Pendant v1.0)

Das Board `pibot_pendant_v1_0` ist die variante mit den meisten Eingabemöglichkeiten. Zusätzlich zum Touch registriert es fünf LVGL-Eingabegeräte, die alle eigene Ereignisse an die aktive LVGL-Ansicht weiterleiten.

### Übersicht der Eingabegeräte

```mermaid
graph LR
    subgraph indevs ["LVGL-Eingabegeräte - pibot_pendant_v1_0"]
        TD["touch_indev\nLV_INDEV_TYPE_POINTER\nTimer: Abfrage alle 10 ms"]
        BD["button_indev\nLV_INDEV_TYPE_BUTTON\n3 physische Tasten"]
        ED["encoder_indev\nLV_INDEV_TYPE_ENCODER\nPCNT-basiert"]
        SD["switch_indev\nLV_INDEV_TYPE_BUTTON\nDrehgeber mit 4 Positionen"]
        PD["potentiometer_indev\nLV_INDEV_TYPE_POINTER\nADC 12 Bit"]
    end

    FT6["FT6336U-Treiber"] --> TD
    PHY_BTN["phy_buttons-Treiber"] --> BD
    PHY_ENC["phy_encoder / PCNT"] --> ED
    PHY_SW["phy_switch-Treiber"] --> SD
    PHY_POT["phy_potentiometer / ADC"] --> PD

    TD & BD & ED & SD & PD -->|Benutzerdefinierte Ereignisse auf der aktiven Ansicht| SCR["lv_screen_active()"]
```

Tasten- und Schalterereignisse enthalten eine `control_event_t`-Nutzlast mit `family_id` (BUTTONS / ENCODER / SWITCH / POTENTIOMETER), `btn_id` und `steps`. Encoder-Ereignisse werden als `LV_EVENT_KEY` mit `LV_KEY_LEFT` / `LV_KEY_RIGHT` weitergeleitet. Potentiometer-Ereignisse verwenden `LV_EVENT_POTENTIOMETER_CHANGED` mit `steps` = zugeordneter Wert 0–100.

### Adaptive Drehgeschwindigkeit des Encoders

Der Encoder-Callback implementiert eine mehrstufige Ratenbegrenzung, um ein Überfluten von LVGL-Ereignissen zu verhindern, dabei aber auf schnelle Drehungen zu reagieren:

```mermaid
flowchart TD
    ENC_READ["phy_encoder_read(&clicks)"]
    NO_CHG{"clicks == 0?"}
    SKIP["data->state = RELEASED - return"]
    WAKE2{"activity_process_event() gibt false zurück?"}
    CONSUME2["Consume für Aufwecken - return"]
    INTERVAL["time_since_last = now − last_output_time"]
    SPEED{"Schwellwert für time_since_last"}
    S1["≥ SLOW_MS\nmin_interval = 80 ms"]
    S2["≥ NORMAL_MS\nmin_interval = 40 ms"]
    S3["≥ FAST_MS\nmin_interval = 20 ms"]
    S4["sehr schnell\nmin_interval = 10 ms"]
    GATE{"time_since_last ≥ min_interval?"}
    EMIT["LV_EVENT_KEY pro Klick senden\nmax. 5 Ereignisse pro Aufruf\nstep = ±1, key = LEFT oder RIGHT"]

    ENC_READ --> NO_CHG
    NO_CHG -->|ja| SKIP
    NO_CHG -->|nein| WAKE2
    WAKE2 -->|schläft| CONSUME2
    WAKE2 -->|aktiv| INTERVAL --> SPEED
    SPEED --> S1 & S2 & S3 & S4 --> GATE
    GATE -->|zu früh| SKIP
    GATE -->|bereit| EMIT
```

### Adaptive Schwellenwertlogik des Potentiometers

Der Potentiometer-Callback verwendet einen adaptiven Schwellenwert, um echte Benutzerbewegung von ADC-Rauschen zu unterscheiden, insbesondere nach einer Phase ohne Aktivität:

```mermaid
flowchart TD
    POT_READ["phy_potentiometer_read(&adc)\nmapped = adc × 100 / 4095"]
    DELTA["delta = mapped − last_mapped_value"]
    INACT{Zeit seit letzter echter\nAktivität > INACTIVITY_THRESHOLD?}
    TH_WAKE["threshold = POT_WAKE_THRESHOLD_MAPPED\nhoch - filtert Rauschen nach Inaktivität"]
    DIR_CHG2{Richtung\ngeändert?}
    TH_DIR["threshold = 1\nultrasensibel bei Richtungswechsel"]
    DESCEND{delta < 0?}
    TH_DESC["threshold = 2\nsensibler bei Abwärtsbewegung"]
    TH_NORM["threshold = 3\nnormal bei Aufwärtsbewegung"]
    GATE2{"abs(delta) ≥ threshold?"}
    EMIT2["last_activity_time aktualisieren\nactivity_process_event()\nLV_EVENT_POTENTIOMETER_CHANGED senden\nsteps = mapped_value (0-100)"]
    IDLE2["data->state = RELEASED"]

    POT_READ --> DELTA --> INACT
    INACT -->|ja| TH_WAKE
    INACT -->|nein| DIR_CHG2
    DIR_CHG2 -->|ja| TH_DIR
    DIR_CHG2 -->|nein| DESCEND
    DESCEND -->|ja| TH_DESC
    DESCEND -->|nein| TH_NORM
    TH_WAKE & TH_DIR & TH_DESC & TH_NORM --> GATE2
    GATE2 -->|ja| EMIT2
    GATE2 -->|nein| IDLE2
```

---

## PCLK-Patch für den Dateisystemzugriff (RGB-Boards)

Auf Boards mit einem RGB-Parallelpanel (`esp32s3_8048s070c` und ähnliche) konkurrieren der Pixelclock des Displays und der SPI/SDIO-Bus für den Zugriff auf die SD-Karte um den PSRAM-Bus des ESP32-S3. Gleichzeitiger Zugriff führt zu Bandbreitenkonflikten und zu einer möglichen Beschädigung von Daten.

Das Paar `bsp_accessFs()` / `bsp_releaseFs()` (wird kompiliert, wenn `ESP3D_PATCH_FS_ACCESS_RELEASE` definiert ist) reduziert den Pixelclock des Displays vor jedem Dateisystemzugriff vorübergehend und stellt ihn danach wieder her:

```mermaid
sequenceDiagram
    participant APP as ESP3DFlash / ESP3DSd
    participant BSP as board_init.c
    participant PANEL as RGB-Panel-Treiber

    APP->>BSP: bsp_accessFs()
    BSP->>PANEL: esp_lcd_rgb_panel_set_pclk(DISPLAY_PATCH_FS_FREQ_HZ)
    BSP->>BSP: vTaskDelay(DISPLAY_PATCH_FS_DELAY_MS)
    Note over APP: SD- oder Flash-Lesen/Schreiben
    APP->>BSP: bsp_releaseFs()
    BSP->>PANEL: esp_lcd_rgb_panel_set_pclk(DISPLAY_PCLK_FREQ_HZ)
    BSP->>BSP: vTaskDelay(DISPLAY_PATCH_FS_DELAY_MS)
```

Die Verzögerung nach jeder PCLK-Änderung lässt das RGB-Panel stabilisieren. Beide Funktionen schützen gegen ein `disp_panel`-Handle vom Typ NULL und geben sofort `ESP_OK` zurück, wenn das Display nicht initialisiert wurde.

Siehe [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) (§ Serial CNC + WiFi remote — Playbook zur Fragmentierung) für eine vollständige Analyse der PSRAM-Bus-Konkurrenz.

---

## Integration der Snapshot-Funktion

Alle displayfähigen Boards enthalten bedingt Pixel-Capture-Logik innerhalb von `lvgl_flush_cb()`, wenn `ESP3D_SNAPSHOT_FEATURE` aktiviert ist. Während eines Captures führt der Flush-Callback:

1. eine Prüfung von `g_snapshot.ongoing` (gesetzt durch den Snapshot-Trigger) durch.
2. einen Versuch, `g_snapshot.mutex` **ohne Blockierung** zu sperren (`xSemaphoreTake(..., 0)`).
3. schreibt Pixeldaten aus `px_map` in **120-Byte-Chunks** nach `g_snapshot.file` — dimensioniert, damit sie in den begrenzten Stack und den fragmentierten Heap des ESP32 passen.
4. erhöht `g_snapshot.captured_pixels`; löscht `g_snapshot.ongoing`, wenn `captured_pixels >= expected_pixels`.
5. gibt den Mutex frei und fährt dann mit dem normalen Display-Flush-Pfad fort.

Dies läuft **innerhalb des LVGL-Flush-Callbacks auf Core 1** und darf am Mutex nicht blockieren. Wird der Mutex von einem anderen Task gehalten (z. B. von der Snapshot-Schließsequenz), überspringt der Flush das Schreiben für diesen Frame einfach. Siehe `esp3d_snapshot.h` im Modul [`display_core`](ui_core.md) für die Struktur `g_snapshot`.

---

## Öffentliche API

Die `board_init.c` jedes Boards exportiert die folgenden Symbole über `board_init.h`:

| Funktion | Rückgabe | Beschreibung |
|---|---|---|
| `board_init()` | `esp_err_t` | Vollständige Hardware- und LVGL-Initialisierung. Muss abgeschlossen sein, bevor `tft_ui_task` startet. |
| `board_get_name()` | `const char *` | Lesbarer Board-Name aus `BOARD_NAME_STR`. |
| `board_get_version()` | `const char *` | Board-Versionsstring aus `BOARD_VERSION_STR`. |
| `get_lvgl_display()` | `lv_display_t *` | LVGL-Display-Handle. Gibt `NULL` zurück, wenn die Display-Funktion deaktiviert ist. |
| `get_lvgl_lock()` | `_lock_t *` | LVGL-API-Mutex. Muss von jedem Aufrufer von LVGL-APIs außerhalb von Core 1 gehalten werden. |
| `get_touch_indev()` | `lv_indev_t *` | Touch-Eingabegerät (`ESP3D_TOUCH_FEATURE`). |
| `get_button_indev()` | `lv_indev_t *` | Tasteneingabegerät — nur pibot (`ESP3D_HARDWARE_BUTTONS_FEATURE`). |
| `get_encoder_indev()` | `lv_indev_t *` | Encoder-Eingabegerät — nur pibot (`ESP3D_HARDWARE_ENCODER_FEATURE`). |
| `get_switch_indev()` | `lv_indev_t *` | Schaltergerät mit 4 Positionen — nur pibot (`ESP3D_HARDWARE_SWITCH_FEATURE`). |
| `get_potentiometer_indev()` | `lv_indev_t *` | Potentiometer — nur pibot (`ESP3D_HARDWARE_POTENTIOMETER_FEATURE`). |
| `bsp_accessFs()` | `esp_err_t` | PCLK des Displays drosseln vor dem FS-Zugriff — RGB-Boards (`ESP3D_PATCH_FS_ACCESS_RELEASE`). |
| `bsp_releaseFs()` | `esp_err_t` | PCLK des Displays nach dem FS-Zugriff wiederherstellen — RGB-Boards (`ESP3D_PATCH_FS_ACCESS_RELEASE`). |

---

## Referenz der Feature-Flags

| Flag | Wirkung auf board_init |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | Steuert den gesamten Init-Pfad für Display + LVGL. |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | Aktiviert die Konfiguration der Hintergrundbeleuchtung und die anfänglichen Aufrufe zum Dunkelschalten/Wiederherstellen. |
| `ESP3D_TOUCH_FEATURE` | Aktiviert die Initialisierung des Touch-Treibers und die LVGL-Registrierung von `touch_indev`. |
| `ESP3D_HARDWARE_BUTTONS_FEATURE` | Aktiviert den GPIO-Treiber für 3 Tasten und `button_indev`. |
| `ESP3D_HARDWARE_ENCODER_FEATURE` | Aktiviert den PCNT-basierten Drehgeber und `encoder_indev`. |
| `ESP3D_HARDWARE_SWITCH_FEATURE` | Aktiviert den Treiber für den Schalter mit 4 Positionen und `switch_indev`. |
| `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | Aktiviert den ADC-Potentiometer-Treiber und `potentiometer_indev`. |
| `ESP3D_BUZZER_FEATURE` | Aktiviert die Initialisierung des Buzzer-PWM-Treibers. |
| `ESP3D_SNAPSHOT_FEATURE` | Kompiliert den Pixel-Capture-Pfad in `lvgl_flush_cb()` ein. |
| `ESP3D_PATCH_FS_ACCESS_RELEASE` | Kompiliert die PCLK-Drosselung in `bsp_accessFs()` / `bsp_releaseFs()` ein. |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | Reserviert einen zweiten Zeichenpuffer (`lvgl_buf2`) neben `lvgl_buf1`. |
| `DISPLAY_SWAP_COLOR_FLAG` | Ruft `lv_draw_sw_rgb565_swap()` im Flush-Callback auf, bevor die Pixel gesendet werden. |

---

## Strategie der Speicherallokation

Die Allokation der Zeichenpuffer folgt strikt den ESP32-Speicherbeschränkungen. Das Capability-Flag muss dem entsprechen, was die DMA-Engine des Displays benötigt:

| Bustyp | Boards | Allokations-Cap | Begründung |
|---|---|---|---|
| RGB parallel | 8048s070c | `MALLOC_CAP_SPIRAM` | Puffer zu groß für den internen RAM; die RGB-Engine liest direkt aus dem PSRAM |
| SPI | bzm_tft35, pibot | `MALLOC_CAP_DMA` | Die SPI-DMA-Engine benötigt DMA-fähigen internen SRAM |
| Intel 8080 (i80) | hmi43v3, zx3d50 | `MALLOC_CAP_DMA` | Die i80-DMA-Engine benötigt DMA-fähigen internen SRAM |

Bei einer Allokationsfehler gibt `board_init()` sofort `ESP_ERR_NO_MEM` zurück. Es gibt keinen Fallback — ein Fehlschlag bei der Pufferallokation des Displays gilt als nicht wiederherstellbar. Ist der Double-Buffer-Modus aktiviert und schlägt die zweite Allokation fehl, wird der erste Puffer vor der Rückgabe freigegeben.

Siehe [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) für die Analyse der Heap-Fragmentierung und Hinweise zur Pufferdimensionierung.

---

## Thread-Beschränkungen von LVGL

> ⚠️ **Kritisch:** LVGL ist single-threaded und läuft ausschließlich auf **Core 1** innerhalb von `tft_ui_task`. Siehe [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md).

Die folgenden Regeln gelten für alle von diesem Modul registrierten Callbacks:

- **`touch_read_cb`, `button_read_cb`, `encoder_read_cb`, `switch_read_cb`, `potentiometer_read_cb`** — werden vom LVGL-Task auf Core 1 aufgerufen. Sie dürfen nicht blockieren. Aufwendige Berechnungen oder I2C/SPI-Transaktionen müssen ausgelagert werden.
- **`increase_lvgl_tick`** — wird von einem ESP-Timer-Task mit hoher Priorität aufgerufen. Er ruft nur `lv_tick_inc()` auf, das als ISR-sicher dokumentiert ist.
- **`notify_lvgl_flush_ready`** (SPI-DMA-ISR), **`i80_flush_ready_cb`** (i80-ISR), **`disp_on_vsync_event`** (VSYNC-ISR) — werden aus dem ISR-Kontext aufgerufen. Sie dürfen nur ISR-sichere Funktionen aufrufen: `lv_display_flush_ready()` oder die `FromISR`-Varianten von FreeRTOS. Standard-LVGL-APIs dürfen in diesen Callbacks niemals aufgerufen werden.
- Jeder Task **außer Core 1**, der LVGL-APIs aufrufen muss (z. B. zum Auslösen einer Bildschirmaktualisierung), muss vor dem Aufruf den von `get_lvgl_lock()` zurückgegebenen Mutex sperren und ihn unmittelbar danach wieder freigeben.

---

## Verwandte Module und Dokumentation

| Referenz | Beschreibung |
|---|---|
| [`bsp.md`](bsp.md) | Übergeordnetes BSP-Modul — Boards der ersten Ebene (esp32_2432s028r, esp32_3248s035*, esp32s3_4827s043c, esp32s3_8048s043/050/touch_lcd_7) |
| [`bsp_bsp_control_events.md`](bsp_bsp_control_events.md) | Definition von `control_event_t` und `control_events_init()` — benutzerdefinierte LVGL-Ereignistypen |
| [`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md) | SPI-Panel-Treiber für ILI9341 und ST7796 |
| [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) | Parallel-Bustreiber für RM68120 und ST7796-i80 |
| [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) | RGB-Parallel-Panel-Treiber EK9716 |
| [`bsp_touch_controllers.md`](bsp_touch_controllers.md) | Touch-Treiber GT911, FT5x06, FT6336U |
| [`bsp_physical_inputs.md`](bsp_physical_inputs.md) | Treiber für phy_buttons, phy_encoder, phy_switch, phy_potentiometer |
| [`bsp_bus_drivers.md`](bsp_bus_drivers.md) | Initialisierung des I2C- und Software-SPI-Busses |
| [`bsp_io_expanders.md`](bsp_io_expanders.md) | IO-Expander-Treiber TCA9554 und CH422G |
| [`bsp_buzzer.md`](bsp_buzzer.md) | Buzzer-PWM-Treiber |
| [`display_core.md`](ui_core.md) | `esp3d_snapshot.h`, LVGL-UI-Task (`tft_ui_task`), UIManager |
| [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Treiberarchitektur SPI vs. RGB, Rotationsmathematik, PCLK-Semantik |
| [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Thread-Modell von LVGL auf Core 1, Lebenszyklus der Bildschirme |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Heap-Fragmentierung, PSRAM-Bus-Konkurrenz, Playbook zur Pufferdimensionierung |
