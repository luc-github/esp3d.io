---
title: "esp32s3_8048s043c — Factory-/Recovery-Anwendung"
---

# esp32s3_8048s043c — Factory-/Recovery-Anwendung

## Einführung

Das Modul `esp32s3_8048s043c_factory` ist die eigenständige Recovery-Firmware für das **ESP32-S3 8048S043C**-Board: ein LCD-Board mit kapazivem Touch und 800 × 480, angesteuert von einem ST7262-Panel mit paralleler RGB-Schnittstelle und einem GT911-Touchcontroller über I2C.

Anders als Boards, die beim Einschalten durch Gedrückthalten einer physischen Taste in den Recovery-Modus gelangen (z. B. `pibot_pendant_v1_0`), **hat dieses Board keine physischen Tasten, Encoder oder Summer bestückt** — alle drei Peripheriegeräte sind mit `GPIO_NUM_NC` verdrahtet. Der Recovery-Modus wird ausschließlich über den Softwarebefehl `[ESP444]FACTORY` aufgerufen, der von der Haupt-Firmware gesendet wird; diese sichert die OTA-Datenpartition, bevor sie die Boot-Partition auf `factory` umschaltet. Die Factory-Anwendung stellt diese Sicherung beim Start wieder her, sodass ein anschließendes Aus- und Einschalten zur korrekten Anwendungspartition zurückkehrt.

Die Factory-Anwendung ist vollständig eigenständig: Sie implementiert einen eigenen leichtgewichtigen Grafik-Stack (kein LVGL), einen eigenen Touch-Treiber und einen eigenen Display-Treiber — alles ohne jede Abhängigkeit von der Infrastruktur der Haupt-Firmware.

> **Wesentlicher Unterschied dieses Boards zu ähnlichen Factory-Anwendungen:** Der ST7262 ist ein Panel mit paralleler RGB-Schnittstelle, das einen Framebuffer im PSRAM benötigt. Alle anderen bisher portierten Boards verwenden SPI-Panels (ST7796, ILI9341, ILI9485). Das bedeutet, dass `st7262_flush()` die Byte-Reihenfolge umkehren muss, bevor `esp_lcd_panel_draw_bitmap()` aufgerufen wird, während SPI-Panels Big-Endian-Daten direkt auf der Leitung verarbeiten.

---

## Speicherort des Moduls

```
boards/esp32s3_8048s043c/Factory/
├── main/
│   ├── main.c            # App entry point, recovery menu, OTA actions
│   ├── gfx.c             # Graphics primitives + optional snapshot capture
│   ├── st7262.c          # ST7262 RGB-parallel display driver wrapper
│   ├── touch.c           # GT911 I2C touch controller wrapper
│   ├── touch.h           # touch_point_t type + API declaration
│   ├── sdcard.c          # SD card mount / unmount (SPI, FAT-VFS)
│   ├── buttons.c         # Button driver (no-op on this board)
│   ├── buzzer.c          # Buzzer driver (no-op on this board)
│   ├── encoder.c         # Rotary encoder driver (no-op on this board)
│   └── factory_log.h     # Compile-time debug logging gate
├── CMakeLists.txt
└── sdkconfig             # Base sdkconfig (+ sdkconfig.prod_log overlay)
```

> **Kein eigenes Bootloader-Verzeichnis:** Dieses Board hat keine physische Taste, die beim Einschalten erkannt werden könnte, daher ist `ENABLE_CUSTOM_BOOT_LOADER` nicht gesetzt und es gibt weder einen Ordner `custom_bootloader/` noch `bootloader_components/`. Die Sicherung und Wiederherstellung der OTA-Daten ist vollständig in Software umgesetzt.

---

## Architekturübersicht

```mermaid
block-beta
  columns 3

  block:hardware["Hardware"]:1
    ST7262["ST7262\nRGB-Parallelpanel\n800×480 nativ Querformat"]
    GT911["GT911\nI2C kapazitives Touchpanel"]
    SDCARD["SD-Karte\nSPI / FAT-VFS"]
    NOPHY["Tasten / Encoder / Buzzer\n(GPIO_NUM_NC - nicht bestückt)"]
  end

  block:drivers["Treiber-Wrapper"]:1
    st7262c["st7262.c\nRGB-Panel-Init + Flush\n(PSRAM-Framebuffer)"]
    touchc["touch.c\nGT911 konfigurieren + lesen\n+ Koordinaten-Reskalierung"]
    sdcardc["sdcard.c\nSPI-Bus + FAT-Mount"]
    buttonsc["buttons.c\n(schützt vor GPIO_NUM_NC)"]
    buzzerc["buzzer.c\n(schützt vor GPIO_NUM_NC)"]
    encoderc["encoder.c\n(schützt vor GPIO_NUM_NC)"]
  end

  block:app["Anwendung"]:1
    gfxc["gfx.c\nPixeldarstellung\n+ Snapshot auf SD-Karte"]
    mainc["main.c\nWiederherstellungsmenü\nOTA + SD-Flash\nTouch-Navigation"]
    factorylog["factory_log.h\nBedingtes Log-Gate"]
  end

  ST7262 --> st7262c
  GT911 --> touchc
  SDCARD --> sdcardc
  NOPHY --> buttonsc
  NOPHY --> buzzerc
  NOPHY --> encoderc

  st7262c --> gfxc
  touchc --> mainc
  sdcardc --> mainc
  buttonsc --> mainc
  buzzerc --> mainc
  encoderc --> mainc
  gfxc --> mainc
  factorylog --> mainc
```

---

## Start- und Initialisierungsablauf

```mermaid
flowchart TD
    A([Einschalten\nper Software-Trigger von ESP444]) --> B[app_main]
    B --> C[factory_log_silence_sd_stack\nSD/FAT- und ESP-IDF-Tags stummschalten]
    C --> D[restore_otadata_from_backup\n0xB000 auf Magic 0xAA55AA55 prüfen]

    D --> E{Backup gefunden?}
    E -- Nein --> F[Wiederherstellung überspringen]
    E -- Ja --> G[Zwei OTA-Einträge\naus dem Backup @ 0xB000 lesen]
    G --> H{Beide Einträge\nvollständig 0xFF?}
    H -- Ja --> I[Schreiben überspringen]
    H -- Nein --> J[otadata löschen\n@ 0x10000 + 0x11000]
    J --> K[Einträge zurückschreiben\nin die otadata-Sektoren]
    K --> I
    I --> L[Backup-Sektor löschen\n@ 0xB000]

    F --> M
    L --> M[st7262_init\nGPIO-Hintergrundbeleuchtung + RGB-Panel + PSRAM-FB]
    M --> N{Init OK?}
    N -- Nein --> O[Abbruch nach 200 ms UART-Flush]
    N -- Ja --> P[st7262_backlight EIN\ngfx_init]
    P --> Q[buttons_init\nencoder_init\ntouch_init\nbuzzer_init]
    Q --> R[app1-Partition erkennen]
    R --> S[menu_items-Array erstellen]
    S --> T[probe_sd_files\nesp3dfw.bin + ui_resources.bin erkennen]
    T --> U[draw_menu]
    U --> V([Hauptschleife für Ereignisse])
```

---

## Haupt-Event-Loop — Weiterleitung der Eingaben

Alle Eingabequellen werden über `dispatch_button(button_id_t)` vereinheitlicht, sodass physische Tasten, Drehungen des Encoders und virtuelle Touch-Tasten zu identischen Ergebnissen führen. Auf diesem Board liefern physische Tasten und Encoder immer `BTN_NONE` / 0.

```mermaid
flowchart LR
    LOOP([Schleifen-Tick]) --> SNAP

    subgraph opt ["ENABLE_SNAPSHOT (optional)"]
        SNAP[snapshot_check\nGPIO0-Entprellung]
    end

    SNAP --> ENC[encoder_read\nPCNT-Impulse ÷ 4]
    ENC --> |CW → menu_move −1\nCCW → menu_move +1| LOOP2[ ]
    ENC --> BTN[button_wait_press\n100-ms-Timeout]
    BTN --> |BTN_1/2/3| DISPATCH
    BTN --> TCH[touch_read\nGT911-Abfrage]
    TCH --> |nicht gedrückt| LOOP
    TCH --> HIT[touch_hint_hit_test\nx/y → virtuelles BTN_1/2/3]
    HIT --> |BTN_NONE| LOOP
    HIT --> |vbtn| FB[draw_button_hint_pressed\nbuzzer_beep_short\n80 ms Verzögerung\ndraw_button_hints]
    FB --> DISPATCH[dispatch_button]
    DISPATCH --> |BTN_1| UP[menu_move −1\n← Hoch]
    DISPATCH --> |BTN_2| DN[menu_move +1\n← Runter]
    DISPATCH --> |BTN_3| EX[execute_selected_action]
    UP --> LOOP
    DN --> LOOP
    EX --> LOOP
```

---

## Menüsystem

### Menüelement-Typ

```c
typedef struct {
    const char *label;      // Text shown in the menu list
    menu_action_t action;   // Action executed on BTN_3 / touch OK
    uint16_t color;         // Foreground color when not selected
} menu_item_t;
```

### Verfügbare Menüaktionen

| Aktion | Wird angezeigt, wenn | Beschreibung |
|---|---|---|
| `MENU_ACTION_BOOT_APP0` | Immer | `esp_ota_set_boot_partition("app0")` → `esp_restart()` |
| `MENU_ACTION_BOOT_APP1` | Partition `app1` vorhanden | `esp_ota_set_boot_partition("app1")` → `esp_restart()` |
| `MENU_ACTION_SD_UPDATE_APP0` | Immer | `/sdcard/esp3dfw.bin` über die OTA-API auf `app0` flashen |
| `MENU_ACTION_SD_UPDATE_APP1` | `app1` vorhanden | `/sdcard/esp3dfw.bin` über die OTA-API auf `app1` flashen |
| `MENU_ACTION_SD_UPDATE_RES` | Immer | `/sdcard/ui_resources.bin` in die Partition `ui_resources` flashen |

> Dieses Board wird nur mit `app0` ausgeliefert; der `app1`-Zweig ist kompiliert, aber die Menüpunkte dafür werden zur Laufzeit unterdrückt, wenn die Partition fehlt.

---

## OTA-Daten: Sicherung und Wiederherstellung

Dieses Board verwendet keinen eigenen Bootloader. Die `esp444.cpp` der Haupt-Firmware schreibt das otadata-Backup, bevor zur Factory-Partition gewechselt wird; `restore_otadata_from_backup()` wird als allererste Operation in `app_main()` ausgeführt.

Siehe [factory_update_actions_otadata.md](factory_update_actions_otadata.md) für das allgemeine Design der Sicherung/Wiederherstellung. Die board-spezifischen Konstanten sind:

| Konstante | Wert | Einschränkung |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Standardposition des otadata bei ESP32-S3 |
| `OTADATA_SECTOR_SIZE` | `0x1000` (4 KB) | Zwei Sektoren (einer pro OTA-Slot) |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Nach dem Ende des Bootloaders, vor der Partitionstabelle (`0xC000`) |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Offset innerhalb des Backup-Sektors |
| `BACKUP_MAGIC` | `0xAA55AA55` | Sentinelwert, der exakt zu `esp444.cpp` passt |

> ⚠️ **`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` erforderlich.** Die Factory-App schreibt auf `0xB000`, was unterhalb der ersten Partition liegt. Das Standard-`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS` von ESP-IDF würde diesen Schreibvorgang abbrechen. Die sdkconfig der Factory-App muss `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` aktivieren. Dies ist absichtlich — die Factory-App ist ein privilegiertes Wiederherstellungswerkzeug.

```mermaid
sequenceDiagram
    participant MF as Haupt-Firmware\nesp444.cpp
    participant Flash as SPI-Flash
    participant FA as Factory-App\nmain.c

    MF->>Flash: otadata-Einträge @ 0x10000 lesen
    MF->>Flash: Einträge in Backup @ 0xB000 schreiben
    MF->>Flash: Magic-Wert 0xAA55AA55 @ 0xB040 schreiben
    MF->>Flash: esp_ota_set_boot_partition(factory)
    MF->>MF: esp_restart()

    Note over FA: Factory-App startet (app_main)

    FA->>Flash: Magic-Wert @ 0xB040 lesen
    alt Magic-Wert gültig (0xAA55AA55)
        FA->>Flash: entry1, entry2 aus 0xB000 lesen
        FA->>Flash: otadata @ 0x10000 und 0x11000 löschen
        FA->>Flash: Einträge zurück in die otadata-Sektoren schreiben
        FA->>Flash: Backup-Sektor @ 0xB000 löschen
    else Kein gültiges Backup
        FA->>FA: Wiederherstellung überspringen - normal fortfahren
    end
    FA->>FA: Mit der Anzeige-Initialisierung und dem Menü fortfahren
```

---

## Ablauf des SD-Firmware-Updates

Siehe auch [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) für die boardübergreifende Beschreibung dieses Musters.

```mermaid
flowchart TD
    START([action_sd_update\ntarget_label]) --> FIND[esp_partition_find_first\nAPP nach Bezeichnung]
    FIND --> |Nicht gefunden| E1[show_status: Partition nicht gefunden]
    FIND --> MOUNT[sdcard_mount]
    MOUNT --> |Fehlgeschlagen| E2[show_status: Keine SD-Karte]
    MOUNT --> OPEN[fopen /sdcard/esp3dfw.bin]
    OPEN --> |Fehlgeschlagen| E3[show_status: Keine esp3dfw.bin auf SD]
    OPEN --> SIZE[fseek SEEK_END\nGröße ≤ Partitionsgröße prüfen]
    SIZE --> |Ungültig| E4[show_status: Ungültige Firmware-Größe]
    SIZE --> FLASH[draw_flashing_screen\nesp_ota_begin]
    FLASH --> LOOP["Schleife: fread 1 KB\nesp_ota_write\ndraw_progress(%)"]
    LOOP --> |Fehler beim Lesen/Schreiben| FAIL
    LOOP --> |Alle Bytes geschrieben| OTAEND[esp_ota_end\nesp_ota_set_boot_partition]
    OTAEND --> |Fehlgeschlagen| FAIL
    OTAEND --> OK[draw_result: Erfolg\nrename → esp3dfw.ok\nsdcard_unmount\n2 s\nesp_restart]
    FAIL[draw_result: FEHLGESCHLAGEN\nrename → esp3dfw.bad\nsdcard_unmount\n3 s\ndraw_menu]
```

---

## Ablauf des SD-Ressourcen-Updates

```mermaid
flowchart TD
    START([action_sd_update_res]) --> FIND[esp_partition_find_first\nDATA: ui_resources]
    FIND --> |Nicht gefunden| E1[show_status: Keine ui_resources-Partition]
    FIND --> MOUNT[sdcard_mount]
    MOUNT --> |Fehlgeschlagen| E2[show_status: Keine SD-Karte]
    MOUNT --> OPEN[fopen /sdcard/ui_resources.bin]
    OPEN --> |Fehlgeschlagen| E3[show_status: Keine ui_resources.bin]
    OPEN --> HDR["16-Byte-Build-Header lesen\nVariablen-String loggen, wenn magic == 'ESP3'"]
    HDR --> SIZE[Dateigröße ≤ Partitiongröße prüfen]
    SIZE --> |Ungültig| E4[show_status: Ungültige Ressourcengröße]
    SIZE --> ERASE[esp_partition_erase_range\ngesamte ui_resources-Partition]
    ERASE --> |Fehlgeschlagen| FAIL
    ERASE --> LOOP["Schleife: fread 1 KB\nesp_partition_write\ndraw_progress(%)"]
    LOOP --> |Fehler| FAIL
    LOOP --> |Fertig| OK[draw_result: Fertig\nrename → ui_resources.ok\nsdcard_unmount\n2 s\nesp_restart]
    FAIL[draw_result: FEHLGESCHLAGEN\nrename → ui_resources.bad\nsdcard_unmount\n3 s\ndraw_menu]
```

---

## Anzeigetreiber — `st7262.c`

Dünner Wrapper über der gemeinsamen Komponente `hardware/drivers_video_rgb/disp_st7262`. Siehe [display_drivers_rgb.md](display_drivers_rgb.md) für die Referenz zum gemeinsamen Treiber.

### Unterschiede zu SPI-Panel-Boards

| Aspekt | SPI-Boards (ST7796 / ILI9341 / ILI9485) | Dieses Board — ST7262 RGB |
|---|---|---|
| Framebuffer | Keiner (Pixel werden per SPI-DMA gestreamt) | PSRAM zwingend erforderlich (`fb_in_psram=true`) |
| Zeichen-API | `lcd_panel_draw_bitmap` → SPI-Transaktion | `esp_lcd_panel_draw_bitmap` → PSRAM-Kopie |
| Byte-Reihenfolge | Big-Endian auf der Leitung (SPI-Konvention) | Native Endianness im PSRAM |
| Hintergrundbeleuchtung | Oft PWM / LEDC | Einfaches GPIO-Schalten (`TFT_LED`) |
| Ausrichtung | Oft um 90° gedreht (Portrait-Gehäuse) | Native Landscape — `DISP_ST7262_ORIENTATION_LANDSCAPE` (reine Weitergabe, kein `swap_xy/mirror`) |

### Byte-Swap in `st7262_flush()`

`gfx.c` schreibt Pixel im **Big-Endian-RGB565**-Format (gemeinsame Konvention über alle Boards hinweg). `st7262_flush()` muss für den PSRAM-Framebuffer die Byte-Reihenfolge zurückswapen, um die native Reihenfolge herzustellen:

```c
for (size_t i = 0; i < count; i++) {
    uint16_t v = data[i];
    scratch[i] = (uint16_t)((v >> 8) | (v << 8));  // big-endian → native
}
esp_lcd_panel_draw_bitmap(s_panel, x0, y0, x1 + 1, y1 + 1, scratch);
```

Ein lokaler Puffer `scratch[SCREEN_WIDTH]` wird anstelle des In-Place-Swappons verwendet, weil `gfx_hline()` / `gfx_fill_rect()` / `gfx_clear()` `line_buf` **einmal** füllen und `gfx_flush()` einmal pro Zeile mit dem **gleichen Pointer** aufrufen — ein In-Place-Swappen würde bei jedem zweiten Aufruf alternierende Zeilen mit falscher Farbe erzeugen.

---

## Grafik-Layer — `gfx.c`

Ein minimaler Pixel-Renderer ohne LVGL. Eine Beschreibung des boardübergreifenden Designs finden Sie in [factory_graphics.md](factory_graphics.md).

### Rendering-Pipeline

```mermaid
flowchart LR
    APP["Anwendung\ngfx_clear / gfx_fill_rect\ngfx_draw_string / gfx_rect\ngfx_hline / gfx_vline"] --> PREP["gfx.c\nFarbbytes tauschen → big-endian\nStatisches line_buf[SCREEN_WIDTH] füllen"]
    PREP --> FLUSH["gfx_flush(x0,y0,x1,y1,data,count)"]
    FLUSH --> ST7262["st7262_flush()\nZurücktauschen → native Endianness\nin scratch[SCREEN_WIDTH]\nesp_lcd_panel_draw_bitmap"]
    FLUSH --> |ENABLE_SNAPSHOT| SNAP["snap_write()\nfseek auf Pixel-Offset\nfwrite nativer RGB565"]
    ST7262 --> PANEL["ST7262-Panel\nPSRAM-Framebuffer\n→ Anzeige"]
    SNAP --> FILE["/sdcard/snap###.raw"]
```

### Format der Snapshot-Datei (`ENABLE_SNAPSHOT`)

| Offset | Größe | Inhalt |
|---|---|---|
| 0 | 4 B | Breite in Pixel (little-endian `uint32`) |
| 4 | 4 B | Höhe in Pixel (little-endian `uint32`) |
| 8 | W × H × 2 B | Rohe RGB565-Pixel, native Endianness, zeilenweise |

In PNG konvertieren mit `tools/images_converter/raw2png.py`. Siehe [factory_snapshot.md](factory_snapshot.md) für das vollständige Snapshot-Design.

---

## Touch-Treiber — `touch.c`

Wrapper um die gemeinsame Komponente `hardware/common/drivers/touch_gt911`. Siehe [factory_touch.md](factory_touch.md) für das boardübergreifende Touch-Treiber-Muster und [touch_controllers.md](touch_controllers.md) für den gemeinsamen GT911-Hardwaretreiber.

### Neuskalierung der GT911-Koordinaten

Die internen Register `x_max` / `y_max` des GT911 stimmen **nicht** mit der physischen Panelauflösung von 800 × 480 auf diesem Board überein (auf echter Hardware wurden etwa 468 × 253 gemessen). Rohe Koordinaten müssen neuskaliert werden:

```c
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

Dies entspricht genau der Art, wie die `board_init.c` der Haupt-Firmware denselben Controller behandelt (siehe [esp32s3_8048s043c.md](esp32s3_8048s043c.md)).

### Trefferprüfung virtueller Buttons

Drei Symbole virtueller Buttons (Pfeil nach oben / Pfeil nach unten / Häkchen) werden im Bereich der unteren Leiste gezeichnet. `touch_hint_hit_test()` ordnet eine rohe Touch-Koordinate mithilfe der Spaltenmittelpunkte zwischen den tatsächlichen Symbolzentren einem `button_id_t` zu — **nicht** einer einfachen Aufteilung der Bildschirmbreite ÷ 3, was die gruppierten Symbole auf einer breiten 800-px-Leinwand falsch zuordnen würde:

```
SCREEN_WIDTH = 800 px

BTN_HINT_CX1 = 400 − 100 = 300   (BTN_1 — Up)
BTN_HINT_CX2 = 400               (BTN_2 — Down)
BTN_HINT_CX3 = 400 + 100 = 500   (BTN_3 — OK)

boundary_1_2 = (300 + 400) / 2 = 350
boundary_2_3 = (400 + 500) / 2 = 450

x < 350  →  BTN_1 (Up)
x < 450  →  BTN_2 (Down)
x ≥ 450  →  BTN_3 (OK)
```

---

## Bildschirm-Layout

```
y=  0  ┌────────────────────────────────────────────────────────────────────────────┐
       │ ╔══════════════════════════════════════════════════════════════════════════╗ │
       │ ║                Recovery <version>               ← title, cyan           ║ │
       │ ╚══════════════════════════════════════════════════════════════════════════╝ │
y= 40  │────────────────────────────────────────────────────────────────────────────│ hline
y= 45  │             Active: <partition label>             ← yellow                  │
y= 68  │ SD:   FW (green)   RES (cyan)                   ← right-aligned SD status  │
y= 88  │────────────────────────────────────────────────────────────────────────────│ hline
y= 94  │ ┌──────────────────────────────────────────────────────────────────────┐    │ ← MENU_START_Y
       │ │ ▶ Boot app0          ← highlight box (dark blue) + bright-blue text  │    │   item 0, h=34
       │ └──────────────────────────────────────────────────────────────────────┘    │
       │   SD -> app0           ← green                                              │   item 1
       │   SD -> app1           ← green  (if app1 exists)                           │   item 2
       │   SD -> resources      ← cyan                                               │   item 3
       │                                                                              │
       │────────────────────────────────────────────────────────────────────────────│ STATUS_Y−7 hline
STATUS_Y  │   Power off to cancel   OR   <status message>  ← footer zone            │
BTN_BASE  │━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ │ separator
       │       ⬆ blue (CX1=300)      ⬇ blue (CX2=400)      ✓ green (CX3=500)       │ virtual btns
y=480  └────────────────────────────────────────────────────────────────────────────┘
```

### Layout-Konstanten

| Konstante | Wert | Ableitung |
|---|---|---|
| `MENU_START_Y` | `94` | Skaliert ×0,85 von den 320×480-Hochformat-Referenzboards |
| `MENU_ITEM_H` | `34` | Zeilenhöhe eines Eintrags (einschließlich 2 px Abstand) |
| `MENU_PAD_X` | `20` | Horizontaler Rand |
| `FONT_WIDTH` | `12` | Spaltenbreite der Monospace-Schrift (`font12x24`) |
| `FONT_HEIGHT` | `24` | Zeilenhöhe der Monospace-Schrift |
| `BTN_CIRCLE_R` | `30` | Radius des Kreises des virtuellen Buttons |
| `BTN_HINT_CX1/2/3` | `300 / 400 / 500` | Symbolzentren (gruppiert um `SCREEN_WIDTH/2 = 400`) |

---

## SD-Karten-Treiber — `sdcard.c`

Die SD-Karte verwendet SPI (nicht SDIO) mit der ESP-IDF-FAT-VFS-Schicht und wird unter `/sdcard` eingebunden. Siehe [factory_sdcard.md](factory_sdcard.md) für das boardübergreifende Muster.

### Lebenszyklus der SD-Dateien

| Datei | Status nach erfolgreichem Flashen | Status nach fehlgeschlagenem Flashen |
|---|---|---|
| `/sdcard/esp3dfw.bin` | Umbenannt in `esp3dfw.ok` | Umbenannt in `esp3dfw.bad` |
| `/sdcard/ui_resources.bin` | Umbenannt in `ui_resources.ok` | Umbenannt in `ui_resources.bad` |
| `/sdcard/snap###.raw` | Wird von der Snapshot-Funktion erstellt | — |

> Der SPI-Bus wird einmal initialisiert und zwischen den Mount-/Unmount-Zyklen nie freigegeben, um Störungen bei anderen SPI-Peripheriegeräten zu vermeiden (Muster, das für alle Factory-SD-Treiber gilt).

---

## Treiber für physische Peripheriegeräte

Alle drei Peripherie-Treiber folgen demselben Schutzmechanismus — sie prüfen auf `GPIO_NUM_NC` und werden auf diesem Board zu No-ops. Der Code ist identisch mit dem anderer Boards, funktioniert also unverändert, wenn diese Bauteile irgendwann bestückt werden.

Siehe [factory_buttons.md](factory_buttons.md), [factory_encoder.md](factory_encoder.md) und [factory_buzzer.md](factory_buzzer.md) für die boardübergreifenden Treiberentwürfe.

| Treiber | Pin | Verhalten auf diesem Board |
|---|---|---|
| `buttons.c` — `buttons_init()` | `BUTTON_1/2/3_PIN = GPIO_NUM_NC` | `pin_mask == 0` → frühzeitige Rückkehr; `button_wait_press()` gibt nach dem Timeout immer `BTN_NONE` zurück |
| `encoder.c` — `encoder_init()` | `ENCODER_A/B_PIN = GPIO_NUM_NC` | `!GPIO_IS_VALID_GPIO()` → PCNT wird übersprungen; `encoder_read()` gibt immer `0` zurück |
| `buzzer.c` — `buzzer_beep_short()` | `BUZZER_PIN = GPIO_NUM_NC` | `!GPIO_IS_VALID_GPIO()` → frühzeitige Rückkehr |

---

## Snapshot-Funktion (`ENABLE_SNAPSHOT`)

Ein optionaler Mechanismus zur Bildschirmaufnahme, der durch Drücken der BOOT-Taste (`GPIO_NUM_0`) ausgelöst wird. Siehe [factory_snapshot.md](factory_snapshot.md) für das vollständige Design.

```mermaid
flowchart TD
    CHK[snapshot_check] --> G0{GPIO0 == 0?}
    G0 -- Nein --> RET([return])
    G0 -- Ja --> DEB1[50 ms Entprellung]
    DEB1 --> G0B{Weiterhin gedrückt?}
    G0B -- Nein --> RET
    G0B -- Ja --> MT[sdcard_mount]
    MT --> NUM[snap_find_next_number\nerste snap###.raw nicht auf SD-Karte]
    NUM --> BEGIN[gfx_snapshot_begin\nDatei erstellen, Header schreiben,\nmit Nullen vorfüllen]
    BEGIN --> RDR{s_snap_in_flash?}
    RDR -- Ja --> FP[draw_flashing_screen\ndraw_progress last %]
    RDR -- Nein --> MP[draw_menu\nshow_status, wenn ausstehend]
    FP --> END[gfx_snapshot_end\nDatei schließen]
    MP --> END
    END --> WAIT[Warten auf Freigabe von GPIO0 + 50 ms]
    WAIT --> RET
```

`snapshot_check()` wird aufgerufen:
- Bei jedem Tick der Hauptschleife
- Zu Beginn von `action_sd_update()` (vor dem OTA-Start)
- Bei jeder Fortschrittsmeldung während des Flashens der Firmware / Ressourcen
- Nachdem `draw_result()` abgeschlossen ist

---

## Logging — `factory_log.h`

Siehe [factory_logging.md](factory_logging.md) für das boardübergreifende Logging-Design. Dieses Board folgt dem Standardmuster.

| Makro | Aktiv, wenn | Wird zugeordnet zu |
|---|---|---|
| `ESP_LOGE` / `ESP_LOGW` | Immer | ESP-IDF-Fehler / Warnung |
| `FACTORY_LOGD(tag, fmt, ...)` | `FACTORY_LOG_LEVEL != 0` | `ESP_LOGI` |
| `FACTORY_LOGD(tag, fmt, ...)` | `FACTORY_LOG_LEVEL == 0` | Kein Vorgang |

`factory_log_silence_sd_stack()` schaltet die folgenden ESP-IDF-Tags zur Laufzeit stumm: `sdmmc`, `vfs_fat_sdmmc`, `sdmmc_periph`, `sdmmc_req`, `sdmmc_common`, `fatfs`, `sdspi`, `sd_diskio`.

---

## Build-Konfiguration

| CMake-Option | Wirkung |
|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | `FACTORY_LOG_LEVEL=1` → `FACTORY_LOGD` aktiv; das sdkconfig-Log-Limit auf INFO angehoben |
| `ENABLE_SNAPSHOT` | Kompiliert den GPIO0-Snapshot-Trigger und `gfx_snapshot_begin/end/snap_write` |
| `ENABLE_CUSTOM_BOOT_LOADER` | **Nicht gesetzt** auf diesem Board — keine Bootloader-Hooks |

Wenn `ENABLE_FACTORY_DEBUG_LOG` OFF ist, wird `sdkconfig.prod_log` zusätzlich zum Basis-`sdkconfig` angewendet, wodurch die ESP-IDF-Startprotokolle stummgeschaltet werden, die vor `app_main()` ausgegeben werden.

---

## Sequenz der Komponenteninteraktion

```mermaid
sequenceDiagram
    participant ML as Hauptschleife
    participant ENC as encoder.c
    participant BTN as buttons.c
    participant TCH as touch.c / GT911
    participant GFX as gfx.c
    participant DSP as st7262.c
    participant SD as sdcard.c
    participant OTA as ESP-IDF OTA

    ML->>ENC: encoder_read() → 0 (kein Encoder)
    ML->>BTN: button_wait_press(100 ms) → BTN_NONE
    ML->>TCH: touch_read()
    TCH-->>ML: {pressed=true, x=410, y=440}
    ML->>ML: touch_hint_hit_test(410, 440) → BTN_3
    ML->>GFX: draw_button_hint_pressed(BTN_3)
    GFX->>DSP: st7262_flush(pixels)
    ML->>ML: execute_selected_action → action_sd_update("app0")
    ML->>SD: sdcard_mount()
    SD-->>ML: ESP_OK
    ML->>GFX: draw_flashing_screen()
    loop pro 1-KB-Abschnitt
        ML->>SD: fread(buf, 1, 1024, fw_file)
        ML->>OTA: esp_ota_write(handle, buf, len)
        ML->>GFX: draw_progress(percent)
        GFX->>DSP: st7262_flush(Pixel der Fortschrittsleiste)
    end
    ML->>OTA: esp_ota_end()
    ML->>OTA: esp_ota_set_boot_partition("app0")
    ML->>GFX: draw_result(true, "Erfolg! Neustart...")
    ML->>SD: sdcard_unmount()
    ML->>ML: vTaskDelay(2000 ms) → esp_restart()
```

## Board-Hardware-Referenz

| Eigenschaft | Wert |
|---|---|
| MCU | ESP32-S3 |
| Display-Controller | ST7262 RGB parallel |
| Panelauflösung | 800 × 480 (physisch quer, ohne Drehung) |
| Datenbus | 16-Bit-RGB-parallel |
| Framebuffer | PSRAM, 1 Frame (`fb_in_psram=true`) |
| Ausrichtungseinstellung | `DISP_ST7262_ORIENTATION_LANDSCAPE` (direkt durchgereicht) |
| Touch-Controller | GT911 |
| Touch-Bus | I2C |
| Skalierung der Touch-Koordinaten | Erforderlich (GT911 meldet ~468 × 253, nicht 800 × 480) |
| Physische Tasten | Keine — `GPIO_NUM_NC` |
| Drehgeber | Keine — `GPIO_NUM_NC` |
| Buzzer | Keine — `GPIO_NUM_NC` |
| SD-Karten-Schnittstelle | SPI |
| Recovery-Zugang | Nur Software (ESP444 aus der Haupt-Firmware) |
| Benutzerdefinierter Bootloader | Nicht verwendet |
| Snapshot-Trigger | GPIO0 (BOOT-Taste), wenn `ENABLE_SNAPSHOT` |

---

## Verwandte Dokumentation

| Dokument | Beziehung |
|---|---|
| [esp32s3_8048s043c.md](esp32s3_8048s043c.md) | Boardübersicht; Haupt-Firmware-BSP für dieses Board |
| [Factory_Application_&_Bootloader.md](factory_app.md) | Übersicht der Factory-App auf oberster Ebene über alle Boards hinweg |
| [factory_app_core.md](factory_app.md) | Design des Factory-App-Kerns (Menü, OTA, gemeinsame Muster) |
| [factory_graphics.md](factory_graphics.md) | Design der boardübergreifenden `gfx.c`-Grafikebene |
| [factory_touch.md](factory_touch.md) | Boardübergreifendes Muster für den Touch-Treiber |
| [factory_sdcard.md](factory_sdcard.md) | Boardübergreifendes Muster für den SD-Karten-Treiber |
| [factory_buttons.md](factory_buttons.md) | Boardübergreifendes Muster für den Tasten-Treiber |
| [factory_encoder.md](factory_encoder.md) | Boardübergreifendes Muster für den Encoder-Treiber |
| [factory_buzzer.md](factory_buzzer.md) | Boardübergreifendes Muster für den Buzzer-Treiber |
| [factory_snapshot.md](factory_snapshot.md) | Design der Snapshot-Funktion |
| [factory_logging.md](factory_logging.md) | Bedingtes Logging in `factory_log.h` |
| [factory_update_actions_otadata.md](factory_update_actions_otadata.md) | Design für OTA-Daten-Backup/-Wiederherstellung |
| [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) | Design des SD-Firmware-Flash-Flows |
| [display_drivers_rgb.md](display_drivers_rgb.md) | Gemeinsamer Hardware-Treiber `disp_st7262` |
| [touch_controllers.md](touch_controllers.md) | Gemeinsamer Hardware-Treiber `touch_gt911` |
| [bus_drivers.md](bus_drivers.md) | Gemeinsames `bus_i2c`, verwendet in `touch.c` |
| [esp32s3_4827s043c_factory.md](esp32s3_4827s043c_factory.md) | Ähnliche ESP32-S3-Factory-App (RGB-Panel, GT911) |
| [esp32s3_8048_touch_lcd_7_factory.md](esp32s3_8048_touch_lcd_7_factory.md) | Ähnliche ESP32-S3-Factory-App (RGB-Panel, GT911, 7 Zoll) |
