---
title: "esp32s3_8048_touch_lcd_7"
---

# esp32s3_8048_touch_lcd_7

## Einführung

Das Modul `esp32s3_8048_touch_lcd_7` ist das Board Support Package (BSP) für ein ESP32-S3-basiertes 7-Zoll-LCD-Board mit kapazitivem Touch in 800×480. Es stellt die gesamte hardwarenahe Initialisierung und die Wiederherstellungswerkzeuge bereit, die erforderlich sind, damit die ESP3D-TFT-Firmware des Handbediengeräts auf dieser bestimmten Hardwarevariante läuft.

Anders als Boards, die SPI-Displays verwenden, steuert dieses Board sein Panel über eine **parallele RGB-Schnittstelle** (ST7262-kompatibel) an, was einen eigenen VSYNC-Synchronisierungspfad erfordert, um Bildrisse zu verhindern. Das Board führt den Chip-Select der SD-Karte außerdem über einen **CH422G I2C-IO-Expander** und nicht über einen direkten GPIO, und es hat **keine physischen Tasten, keinen Drehgeber und keinen Summer** — die Benutzerinteraktion in der Factory-App zur Wiederherstellung erfolgt vollständig über kapazitive Berührung.

Das Modul besteht aus drei Submodulen:

| Submodul | Pfad | Zweck |
|---|---|---|
| [BSP-Komponente](esp32s3_8048_touch_lcd_7_bsp.md) | `components/bsp/` | Hardware-Initialisierung: RGB-Display, GT911-Touch, LVGL-Integration, Pixel-Takt-Patch für den Dateisystemzugriff |
| [Factory-App](esp32s3_8048_touch_lcd_7_factory.md) | `Factory/main/` | Recovery-Partition: OTA-Flashen, Aktualisierung der UI-Ressourcen, per Touch navigierbares Menü |
| [Build-Skripte](esp32s3_8048_touch_lcd_7_build_scripts.md) | `build_scripts/` | Variantenmatrix, Build-Automatisierung, Ressourcengenerierung, Installer-Packaging |

---

## Hardwareübersicht

| Eigenschaft | Wert |
|---|---|
| SoC | ESP32-S3 |
| Flash | 8 MB |
| PSRAM | Ja (SPIRAM, verwendet für die LVGL-Zeichenpuffer) |
| Display | 7 Zoll, 800×480, paralleles RGB (ST7262) |
| Touch | GT911 kapazitiv, I2C |
| IO-Expander | CH422G (I2C) — SD-Karten-CS + Reset-Leitungen für LCD/Touch |
| SD-Karte | SPI (Chip-Select über CH422G EXIO3) |
| Physische Tasten | Keine (GPIO_NUM_NC für alle BTN/ENCODER/BUZZER-Pins) |
| Recovery-Trigger | Nur Software — Befehl `[ESP444]FACTORY` aus der Hauptfirmware |

---

## Architekturübersicht

```mermaid
graph TD
    subgraph esp32s3_8048_touch_lcd_7
        BSP["BSP-Komponente\n(board_init.c)"]
        FACTORY["Factory-App\n(main.c)"]
        BUILD["Build-Skripte\n(variants.py / common.py)"]
    end

    subgraph Hardware
        LCD["7-Zoll-RGB-LCD\n800x480 ST7262"]
        TOUCH["GT911\nI2C-Touch"]
        EXPANDER["CH422G\nI2C-IO-Expander"]
        SD["SD-Karte\n(SPI über CH422G CS)"]
    end

    subgraph Firmware_Stack
        LVGL["LVGL v8/v9\n(Core 1)"]
        ESP_IDF["ESP-IDF 5.x"]
        MAIN_FW["Hauptfirmware\n(ESP3D-TFT)"]
    end

    BSP -->|"disp_st7262_configure()"| LCD
    BSP -->|"touch_gt911_configure()"| TOUCH
    BSP -->|"io_ch422g_configure()"| EXPANDER
    EXPANDER -->|"EXIO3 CS aktiv"| SD
    BSP -->|"lv_display_create()"| LVGL
    LVGL -->|"VSYNC-synchroner Flush"| LCD
    MAIN_FW -->|"board_init()"| BSP

    FACTORY -->|"st7262_init()"| LCD
    FACTORY -->|"touch_gt911_configure()"| TOUCH
    FACTORY -->|"io_ch422g_configure()"| EXPANDER
    FACTORY -->|"sdspi_mount()"| SD

    BUILD -->|"idf.py build"| ESP_IDF
    BUILD -->|"generate_resources.py"| MAIN_FW
```

---

## Beschreibungen der Submodule

### BSP Component — [`esp32s3_8048_touch_lcd_7_bsp.md`](esp32s3_8048_touch_lcd_7_bsp.md)

Das BSP ist die Hardware-Abstraktionsschicht, die von der Haupt-Firmware verwendet wird. Sein Einstiegspunkt ist `board_init()`, das die folgenden Schritte steuert:

1. **Bildschirminitialisierung** über `disp_st7262_configure()` — richtet das parallele RGB-Panel ein und gibt einen `esp_lcd_panel_handle_t` zurück.
2. **VSYNC-Synchronisierung** — registriert `disp_on_vsync_event()` am RGB-Panel-Treiber; `lvgl_flush_cb` verwendet ein Paar binärer Semaphores (`sem_gui_ready` / `sem_vsync_end`), um sicherzustellen, dass jeder LVGL-Frame während des sicheren Blanking-Fensters übertragen wird.
3. **Touch-Controller** — `init_touch_controller()` initialisiert den gemeinsamen I2C-Bus, konfiguriert den IO-Expander CH422G (aktiviert SD_CS) und konfiguriert anschließend den GT911. `touch_read_cb` bildet rohe GT911-Koordinaten mithilfe von `touch_gt911_get_x_max()`/`get_y_max()` auf LVGL-Anzeigekoordinaten ab, da die vom GT911 gemeldete Auflösung von der physischen Auflösung des Panels mit 800×480 abweicht.
4. **LVGL-Initialisierung** — `init_lvgl()` alloziert Zeichenpuffer aus dem SPIRAM, registriert den Flush-Callback und startet den Tick-Timer.
5. **Patch für den Pixeltakt bei FS-Zugriff** — `bsp_accessFs()` / `bsp_releaseFs()` drosseln den RGB-Pixeltakt während des SD-/Flash-Zugriffs, um Speicherbus-Konflikte zu verhindern, die den RGB-Framebuffer beschädigen könnten.
6. **Steuerereignisse** — registriert benutzerdefinierte LVGL-Ereignis-IDs über `control_events_init()`.

Wesentlicher Unterschied zu Boards mit SPI-Display: Der RGB-Treiber führt einen kontinuierlichen DMA-Scan-out aus, daher kann der Flush-Callback keine Pixel zu beliebigen Zeiten schreiben — er muss auf VSYNC warten.

---

### Factory-App — [`esp32s3_8048_touch_lcd_7_factory.md`](esp32s3_8048_touch_lcd_7_factory.md)

Die Factory-/Recovery-Partition wird ausgeführt, wenn die Haupt-Firmware einen `[ESP444]FACTORY`-Befehl sendet. Da dieses Board keinen Hardware-Boot-Knopf hat, **gibt es keinen eigenen Bootloader-Hook** — die Haupt-Firmware sichert `otadata` in einem reservierten Flash-Sektor (bei `0xB000`), bevor sie die Boot-Partition auf Factory umschaltet; die Factory-App stellt sie beim Start mit `restore_otadata_from_backup()` wieder her.

Die Factory-App implementiert ein **per Touch navigierbares Menü** mit virtuellen Schaltflächen am Bildschirm (Up ↑ / Down ↓ / OK ✓), die mit einer Bare-Metal-Grafikschicht (`gfx.c` auf `st7262.c`) gezeichnet werden. Die Navigation funktioniert auch über einen Drehgeber und physische Tasten, diese sind auf diesem Board jedoch mit `GPIO_NUM_NC` verdrahtet — der Code bleibt für Hardware-Varianten portabel, bei denen diese Bauteile bestückt sind.

Recovery actions:
- **Boot app0 / app1** — legt die OTA-Boot-Partition fest und startet neu.
- **SD → app0 / app1** — überträgt `esp3dfw.bin` von der SD-Karte in den Flash-Speicher mithilfe von `esp_ota_begin/write/end`.
- **SD → resources** — löscht den Inhalt und schreibt `ui_resources.bin` in die Partition `ui_resources`.

Eine optionale **Snapshot-Funktion** (`ENABLE_SNAPSHOT`) zeichnet rohe RGB565-Framebuffer-Daten zur visuellen Fehlersuche auf die SD-Karte auf.

---

### Build-Skripte — [`esp32s3_8048_touch_lcd_7_build_scripts.md`](esp32s3_8048_touch_lcd_7_build_scripts.md)

Die Build-Skripte definieren die vollständige Variantentabelle für dieses Board und steuern die gesamte Build-Pipeline:

- **`variants.py`** — definiert `VARIANTS` (normale Firmware) und `FACTORY_VARIANTS` (Recovery-Partition), wobei jeweils CMake-Flags, Arbeitsverzeichnis und Build-Ausgabepfad angegeben werden. Das Board unterstützt nur 8 MB Flash-Speicher; als Übertragungswege dienen WiFi + Socket-Client und seriell (kein Bluetooth — kein PSRAM-sicheres BT auf dieser Variante).
- **`common.py`** — implementiert `build_variant()`, das: UI-Ressourcen erzeugt (`generate_resources.py`), `idf.py build` ausführt, Factory-Artefakte (Bootloader, Partitionstabelle) kopiert, `ui_resources_*.bin` in das Installationsverzeichnis kopiert, das für den Benutzer bestimmte `ui_resources_kit` packt und die Flash-Map erzeugt.
- **`build_one.py`** — CLI-Einstiegspunkt zum Bauen einer einzelnen benannten Variante.

Der Pixel-Takt-Patch `bsp_accessFs` / `bsp_releaseFs` und das Fehlen eines Hooks für einen benutzerdefinierten Bootloader spiegeln sich in den CMake-Flags wider: `ENABLE_CUSTOM_BOOT_LOADER` ist für dieses Board **OFF**.

---

## Diagramm der Komponenteninteraktion

```mermaid
sequenceDiagram
    participant MainFW as Hauptfirmware
    participant BSP as board_init.c
    participant ST7262 as RGB-Display
    participant I2C as I2C-Bus
    participant GT911 as GT911-Touch
    participant CH422G as CH422G-Expander
    participant LVGL as LVGL-Engine
    participant SD as SD-Karte

    MainFW->>BSP: board_init()
    BSP->>ST7262: disp_st7262_configure()
    BSP->>I2C: bus_i2c_init()
    BSP->>CH422G: io_ch422g_configure() [aktiviert SD_CS]
    CH422G-->>SD: CS niedrig - SD ausgewählt
    BSP->>GT911: touch_gt911_configure()
    BSP->>LVGL: lv_init() + lv_display_create()
    BSP->>ST7262: VSYNC-Callback registrieren

    loop Jeder LVGL-Frame
        LVGL->>BSP: lvgl_flush_cb(area, px_map)
        BSP->>BSP: xSemaphoreGive(sem_gui_ready)
        ST7262->>BSP: disp_on_vsync_event() [ISR]
        BSP->>BSP: xSemaphoreGive(sem_vsync_end)
        BSP->>ST7262: esp_lcd_panel_draw_bitmap()
        BSP->>LVGL: lv_display_flush_ready()
    end

    loop Alle 10 ms
        LVGL->>BSP: touch_read_cb()
        BSP->>GT911: touch_gt911_read()
        GT911-->>BSP: Rohwerte (x, y)
        BSP->>BSP: auf Anzeigekoordinaten skalieren
        BSP-->>LVGL: LV_INDEV_STATE_PRESSED / RELEASED
    end

    MainFW->>BSP: bsp_accessFs() [FS I/O]
    BSP->>ST7262: set_pclk(LOW) + Verzögerung
    MainFW->>SD: Lesen/Schreiben
    MainFW->>BSP: bsp_releaseFs()
    BSP->>ST7262: set_pclk(NORMAL)
```

---

## Wichtige Designentscheidungen

### Paralleles RGB-Schnittstelle + VSYNC-Synchronisierung

Das ST7262-Panel verwendet eine parallele RGB-Schnittstelle, die vom LCD-Peripherie des ESP32-S3 im kontinuierlichen DMA-Modus angesteuert wird. Anders als bei SPI-Panels, bei denen die Übertragung vollständig softwaregesteuert ist, läuft der RGB-DMA unabhängig. Pixel zum falschen Zeitpunkt relativ zum Auslesen zu schreiben, verursacht sichtbare Bildrisse. Das BSP verwendet ein Paar aus zwei binären Semaphoren: `lvgl_flush_cb` meldet `sem_gui_ready`, bevor der Panel-Treiber das Schreibfenster übernehmen kann, und `disp_on_vsync_event` (ISR) meldet `sem_vsync_end`, um den Flush freizugeben, sobald das sichere Fenster geöffnet ist.

### CH422G IO-Expander für SD_CS

Der Chip-Select der SD-Karte ist auf diesem Board kein freier GPIO — er ist über `EXIO3` des onboard CH422G I2C-Expanders geführt. Sowohl das BSP als auch die Factory-App müssen den Expander initialisieren und `EXIO3` auf low ziehen, bevor auf die SD-Karte zugegriffen wird. Die Konstante `CH422G_INITIAL_OUTPUT = 0x2E & ~(1<<3)` ist der bekannte, funktionierende Vendor-Zustand mit erzwungen low auf EXIO3. Dieser Wert **muss in `board_init.c` und in der `main.c` der Factory-App identisch bleiben**.

### Pixel-Takt-Patch für den Dateisystemzugriff

Gleichzeitiger SD-/Flash-DMA und RGB-DMA konkurrieren um den Speicherbus des ESP32-S3. Um eine Beschädigung des RGB-Framebuffers zu verhindern, reduziert `bsp_accessFs()` den Pixeltakt vor jedem Dateisystemaufruf auf eine sichere niedrigere Frequenz, und `bsp_releaseFs()` stellt ihn danach wieder her. Die Verzögerung (`DISPLAY_PATCH_FS_DELAY_MS`) ermöglicht es dem Panel, bei dem neuen Takt neu zu synchronisieren. Dieser Mechanismus fehlt bei Boards mit SPI-Display.

### Factory-Navigation nur per Touch

Alle physischen Eingangs-Pins (Tasten, Encoder, Summer) sind `GPIO_NUM_NC`. Die Eingangs-Treiber der Factory-App (`buttons.c`, `encoder.c`, `buzzer.c`) sichern jeden GPIO-Vorgang mit `GPIO_IS_VALID_GPIO()`-Prüfungen ab und führen bei ungültigen Pins lautlos keine Aktion aus. Das Factory-Menü wird ausschließlich durch Antippen virtueller Schaltflächensymbole am Bildschirm navigiert — ihre Touch-Ziele verwenden Mittelpunkt-Grenzen zwischen den Symbolzentren statt gleicher Drittel der Bildschirmbreite, sodass die gruppierten Symbole im Querformat korrekt zugeordnet werden.

### Kein eigener Bootloader-Hook

Boards mit physischen Tasten (z. B. `pibot_pendant_v1_0`) erkennen beim Booten in einem eigenen Bootloader-Hook eine gehaltene Taste, um in die Recovery zu gelangen. Dieses Board hat keine Taste, daher wird die Recovery nur durch den Befehl `[ESP444]FACTORY` der Hauptfirmware ausgelöst. Die Hauptfirmware schreibt vor dem Neustart in den Factory-Modus ein `otadata`-Backup in Sektor `0xB000`; die Factory-App stellt es beim Start wieder her, damit ein Ausschalten über das Recovery-Menü zum richtigen OTA-Slot zurückkehrt.

---

## Beziehung zu anderen Board-Modulen

Dieses Board teilt seine BSP-Architektur mit anderen ESP32-S3-Boards mit parallelem RGB im Repository:

| Board | Display-Schnittstelle | bsp_accessFs | CH422G | Eigener Bootloader |
|---|---|---|---|---|
| `esp32s3_8048_touch_lcd_7` | Paralleles RGB | ✅ | ✅ | ❌ |
| `esp32s3_8048s043c` | Paralleles RGB | ✅ | ✅ | ❌ |
| `esp32s3_8048s050c` | Paralleles RGB | ✅ | ✅ | ❌ |
| `esp32s3_8048s070c` | Paralleles RGB | ✅ | ✅ | ❌ |
| `pibot_pendant_v1_0` | SPI (ILI9341) | ❌ | ❌ | ✅ |

Die Treiberebene der Hardware (`disp_st7262`, `touch_gt911`, `io_ch422g`, `bus_i2c`) wird über `hardware/common/drivers/` und `hardware/drivers_video_rgb/` boardsübergreifend genutzt — siehe die Moduldokumentation [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md).

Das Build-System der Hauptfirmware, die Kernplattform und das UI-Framework sind in [Core_Platform_&_Infrastructure](Core_Platform_and_Infrastructure.md), [UI_Framework_&_Screens](UI_Framework_and_Screens.md) und [Build_&_Development_Tools](Build_and_Development_Tools.md) dokumentiert.
