---
title: "esp32s3_8048s050c_factory"
---

# esp32s3_8048s050c_factory

## Einführung

Das Modul `esp32s3_8048s050c_factory` ist die **Anwendung für die Recovery-/Factory-Partition** für das Board ESP32S3-8048S050C. Es läuft als eigenständiges Firmware-Image von einer dedizierten `factory`-Partition, vollständig getrennt von der Hauptanwendung des CNC-Handbediengeräts. Sein Hauptzweck ist es, eine minimale, sichere Umgebung für Folgendes bereitzustellen:

- Wiederherstellen der OTA-Boot-Daten, die von der Haupt-Firmware gesichert wurden, bevor sie die Kontrolle an die Factory-Partition übertrug
- Flashen aktualisierter Firmware (`esp3dfw.bin`) oder von UI-Ressourcen (`ui_resources.bin`) von einer SD-Karte
- Auswählen der aktiven Boot-Partition (`app0` / `app1`)

Dieses Board hat in seiner Standardkonfiguration **keine physischen Tasten, keinen Buzzer und keinen Drehgeber** — alle drei sind als `GPIO_NUM_NC` definiert. Die Navigation erfolgt vollständig per Touch über drei virtuelle Tasten auf dem Bildschirm. Der Code ist strukturell identisch mit der Referenzimplementierung in [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md), sodass er unverändert funktioniert, falls diese Board-Variante irgendwann mit diesen physischen Bauteilen bestückt wird.

Die Factory-Anwendung wird ausschließlich über den Software-Trigger `[ESP444]FACTORY` in der Haupt-Firmware aufgerufen. Anders als bei Boards wie `pibot_pendant_v1_0` gibt es **keinen Hook für einen eigenen Bootloader**, da beim Booten keine physische Taste zur Verfügung steht, die erkannt werden könnte. Einen allgemeinen Kontext zum Design der Factory-Partition finden Sie in [`docs/Factory/factory_app_technical_doc.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md).

---

## Modulübersicht

| Eigenschaft | Wert |
|---|---|
| **Board** | ESP32S3-8048S050C (RGB-Parallel-Panel mit 5,0 Zoll, kapazitive Touch) |
| **MCU** | ESP32-S3 |
| **Partition** | `factory` (dediziertes Recovery-Image) |
| **Display-Treiber** | ST7262, 16-Bit RGB parallel, Framebuffer im PSRAM |
| **Touch-Controller** | GT911, I²C |
| **Physische Tasten** | Keine (`GPIO_NUM_NC`) |
| **Drehgeber** | Keiner (`GPIO_NUM_NC`) |
| **Buzzer** | Keiner (`GPIO_NUM_NC`) |
| **SD-Karte** | SPI-Schnittstelle |
| **Eigener Bootloader** | Nicht verwendet (keine physische Boot-Hold-Taste auf diesem Board) |
| **Quellpfad** | `boards/esp32s3_8048s050c/Factory/main/` |

### Dateiübersicht

| Datei | Zweck |
|---|---|
| `main.c` | Einstiegspunkt der App, OTA-Wiederherstellung, Menüsystem, alle Aktionen, Hauptschleife |
| `gfx.c` | Grafische Grundfunktionen in Software (statischer Zeilenpuffer + optionales Snapshot-Routing) |
| `st7262.c` | Dünner Wrapper über dem gemeinsamen RGB-Parallel-Panel-Treiber |
| `touch.c` | Wrapper für den kapazitiven Touch-Treiber GT911 mit Umrechnung der Koordinaten |
| `touch.h` | `touch_point_t`-Struktur und API |
| `sdcard.c` | Einhängen/Aushängen der SD-Karte über SPI-VFS |
| `buttons.c` | GPIO-Tasten-Treiber (keine Aktion, wenn alle Pins `GPIO_NUM_NC` sind) |
| `buzzer.c` | Buzzer-Treiber mit Bit-Banging (keine Aktion, wenn `BUZZER_PIN` `GPIO_NUM_NC` ist) |
| `encoder.c` | PCNT-basierter Drehgeber (keine Aktion, wenn die Pins `GPIO_NUM_NC` sind) |
| `factory_log.h` | Log-Schalter zur Compile-Zeit (`FACTORY_LOGD`) und Stummschaltung des SD-Stacks |

---

## Architekturübersicht

```mermaid
graph TD
    subgraph Factory_App["Factory-Anwendung  ·  Factory-Partition"]
        MAIN["main.c · app_main()"]
        GFX["gfx.c · Grafikprimitive"]
        MENU["Menüsystem\ndraw_menu / dispatch_button"]
        OTA["OTA-Manager\nrestore_otadata / action_boot_partition"]
        SD_ACT["SD-Aktionen\naction_sd_update / action_sd_update_res"]
        SNAP["Snapshot-System\nENABLE_SNAPSHOT  (optional)"]
    end

    subgraph Board_Drivers["Treiber auf Boardebene"]
        ST7262["st7262.c · RGB-Paralleldisplay"]
        TOUCH["touch.c · GT911 I²C-Touch"]
        SDCARD["sdcard.c · SPI-SD-Karte"]
        BTN["buttons.c · (GPIO_NUM_NC an diesem Board)"]
        BUZ["buzzer.c · (GPIO_NUM_NC auf diesem Board)"]
        ENC["encoder.c · (GPIO_NUM_NC auf diesem Board)"]
    end

    subgraph Shared_HW["Gemeinsame Hardware-Komponenten"]
        DISP_ST7262["hardware/drivers_video_rgb/\ndisp_st7262"]
        TOUCH_GT911["hardware/common/drivers/\ntouch_gt911"]
        BUS_I2C["hardware/common/drivers/\nbus_i2c"]
    end

    subgraph ESP_IDF["ESP-IDF / Flash-Ebene"]
        OTA_OPS["esp_ota_ops\nesp_partition"]
        FLASH["esp_flash\n(direkter Sektor-Lese-/Schreibzugriff)"]
        VFS_FAT["esp_vfs_fat\nSD-VFS-Ebene"]
    end

    MAIN --> GFX
    MAIN --> MENU
    MAIN --> OTA
    MAIN --> SD_ACT
    MAIN --> SNAP
    MAIN --> ST7262
    MAIN --> TOUCH
    MAIN --> SDCARD
    MAIN --> BTN
    MAIN --> BUZ
    MAIN --> ENC

    GFX --> ST7262
    SNAP --> GFX
    SD_ACT --> SDCARD
    OTA --> OTA_OPS
    OTA --> FLASH

    ST7262 --> DISP_ST7262
    TOUCH --> TOUCH_GT911
    TOUCH --> BUS_I2C
    SDCARD --> VFS_FAT
```

---

## Boot-Sequenz

Die Startreihenfolge ist absichtlich gewählt: Die OTA-Daten werden **vor** der Initialisierung des Displays wiederhergestellt, damit auch bei einem Display-Ausfall die Boot-Kette intakt bleibt.

```mermaid
sequenceDiagram
    participant ROM as ESP-IDF-Bootloader
    participant APP as app_main()
    participant OTA as OTA / Flashen
    participant DISP as ST7262-Display
    participant GFX as gfx.c
    participant HW as Touch / Tasten / Encoder / Buzzer
    participant SD as SD-Karte (Probe)
    participant MENU as Menüsystem

    ROM->>APP: Steuerung an die Factory-Partition übertragen
    APP->>APP: factory_log_silence_sd_stack()
    APP->>OTA: restore_otadata_from_backup()
    Note over OTA: Magic-Wert bei OTADATA_BACKUP_OFFSET+0x40 lesen<br/>Wenn gültig: Einträge zurück nach 0x10000 kopieren<br/>Backup-Sektor dennoch löschen
    OTA-->>APP: true (wiederhergestellt) / false (kein Backup)

    APP->>DISP: st7262_init()
    DISP-->>APP: ESP_OK  (abort() bei Fehler)
    APP->>DISP: st7262_backlight(true)
    APP->>GFX: gfx_init()

    APP->>HW: buttons_init()  [keine Funktion - GPIO_NUM_NC]
    APP->>HW: encoder_init()  [keine Funktion - GPIO_NUM_NC]
    APP->>HW: touch_init()    [GT911 über I²C]
    APP->>HW: buzzer_init()   [keine Aktion - GPIO_NUM_NC]

    APP->>APP: Vorhandensein der app1-Partition erkennen
    APP->>SD: probe_sd_files()
    Note over SD: mount → fopen esp3dfw.bin / ui_resources.bin → unmount
    APP->>MENU: draw_menu()
    APP->>APP: Hauptschleife der Ereignisse betreten
```

---

## Details zu den Komponenten

### `app_main()` — Einstiegspunkt und Hauptschleife

`app_main()` ist der einzige Einstiegspunkt. Nach der Hardware-Initialisierung geht es in eine bloße `while(1)`-Schleife über, die alle drei Eingabequellen abfragt und die vereinheitlichte Funktion `dispatch_button(button_id_t)` aufruft:

```
[optional] snapshot_check()          — GPIO0 (BOOT button), ENABLE_SNAPSHOT
encoder_read()     → menu_move(±1)
button_wait_press(100 ms timeout)   → dispatch_button()
touch_read()
  → touch_hint_hit_test(x, y)
  → draw_button_hint_pressed(vbtn)  — visual feedback
  → buzzer_beep_short()             — audible feedback (no-op here)
  → 80 ms delay
  → draw_button_hints()             — restore hint bar
  → dispatch_button(vbtn)
```

`dispatch_button()` ordnet Button-IDs die Menüaktionen zu:

| Button | Aktion |
|---|---|
| `BTN_1` | `menu_move(-1)` — nach oben scrollen |
| `BTN_2` | `menu_move(+1)` — nach unten scrollen |
| `BTN_3` | `execute_selected_action()` — bestätigen |

---

### OTA-/Boot-Verwaltung

#### `restore_otadata_from_backup()`

Bevor etwas gerendert wird, prüft die App auf ein Backup, das von `esp444.cpp` der Haupt-Firmware geschrieben wurde. Das Backup verwendet ein 4 Byte langes Magic-Sentinel (`0xAA55AA55`) an der Position `OTADATA_BACKUP_OFFSET + BACKUP_MAGIC_OFFSET`.

```mermaid
flowchart TD
    A["Magic bei 0xB040 lesen"] --> B{"magic == 0xAA55AA55?"}
    B -- Nein --> Z["false zurückgeben - kein Backup"]
    B -- Ja --> C["Eintrag1 von 0xB000 lesen\nEintrag2 von 0xB020 lesen"]
    C --> E{"Beide Einträge ausschließlich 0xFF?"}
    E -- Ja --> F["Schreiben überspringen → zu Löschen"]
    E -- Nein --> G["0x10000 löschen  (4 KB)"]
    G --> H["0x11000 löschen  (4 KB)"]
    H --> I{"entry1 nicht leer?"}
    I -- Ja --> J["entry1 nach 0x10000 schreiben"]
    I -- Nein --> K
    J --> K{"entry2 nicht leer?"}
    K -- Ja --> L["entry2 nach 0x11000 schreiben"]
    K -- Nein --> F
    L --> F["Backup-Sektor bei 0xB000 löschen"]
    F --> M["true zurückgeben - wiederhergestellt"]
```

**Flash-Offset-Tabelle** — muss exakt mit `esp444.cpp` in der Haupt-Firmware übereinstimmen:

| Symbol | Offset | Bedingung |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Standard-ESP-IDF-OTA-Datenpartition |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 4 KB pro OTA-Eintragsslot |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Nach dem Ende des Bootloaders; vor der Partitionstabelle (`0xC000`) |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Gespeichert bei `OTADATA_BACKUP_OFFSET + 0x40` |
| `BACKUP_MAGIC` | `0xAA55AA55` | Sentinel-Wert |

> ⚠️ **`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`** ist in der Factory-`sdkconfig` erforderlich. `esp_flash_erase_region()` zielt auf `0xB000`, was unterhalb der ersten Partition liegt. ESP-IDF bricht solche Aufrufe standardmäßig ab (`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`). Die Factory-App ist ein absichtlich privilegiertes Wiederherstellungswerkzeug.

#### `boot_partition(label)` und `action_boot_partition(label)`

`boot_partition()` ruft `esp_partition_find_first()` → `esp_ota_set_boot_partition()` → `esp_restart()` auf. `action_boot_partition()` kapselt dies mit einer Statusanzeige und behandelt den Fehlerfall, dass die Partition nicht gefunden wird.

---

### Anzeigesystem

#### `st7262.c` — RGB-Parallel-Display-Treiber

`st7262.c` ist ein dünner Wrapper um die gemeinsame Komponente `hardware/drivers_video_rgb/disp_st7262` (siehe [display_rgb_drivers.md](display_rgb_drivers.md)). Wichtige Eigenschaften dieser Integration:

- **16-Bit-RGB-Parallelbus** — 16 Daten-GPIO-Leitungen + HSYNC / VSYNC / DE / PCLK / Hintergrundbeleuchtung
- **PSRAM-Framebuffer zwingend erforderlich** (`fb_in_psram = true`) — der RGB-Panel-Controller holt die Pixel kontinuierlich per DMA aus dem PSRAM; `esp_lcd_panel_draw_bitmap()` kopiert die Daten in diesen Puffer
- **Native Querformat-Ausrichtung** — `DISP_ST7262_ORIENTATION_LANDSCAPE` ist eine reine Weitergabe ohne `swap_xy` / `mirror`. Dies steht im Gegensatz zu `esp32s3_4827s043c`, wo das Panel physisch um 90° gedreht montiert ist und im Treiber eine Korrektur der Ausrichtung erforderlich ist
- **Byte-Swap in `st7262_flush()`** — `gfx.c` speichert die Pixel in SPI Big-Endian RGB565 (gemeinsame Konvention über alle Boards hinweg). Der RGB-Parallelbus erfordert natives RGB565. `st7262_flush()` tauscht jedes Pixel in einen lokalen Puffer `scratch[SCREEN_WIDTH]`, bevor `esp_lcd_panel_draw_bitmap()` aufgerufen wird. Die Verwendung eines Scratch-Puffers — anstatt direkt im Place zu tauschen — verhindert Beschädigungen bei Fülloperationen über mehrere Zeilen, bei denen `gfx_hline()` / `gfx_fill_rect()` denselben Zeilenpuffer über mehrere aufeinanderfolgende `st7262_flush()`-Aufrufe hinweg wiederverwenden

```mermaid
sequenceDiagram
    participant GFX as gfx.c (Aufrufer)
    participant FLUSH as st7262_flush()
    participant SCRATCH as scratch[SCREEN_WIDTH]
    participant DRAW as esp_lcd_panel_draw_bitmap()
    participant PSRAM as PSRAM-Framebuffer

    GFX->>FLUSH: data[] Big-Endian RGB565, Pixelanzahl
    FLUSH->>SCRATCH: Jedes Pixel in natives RGB565 tauschen
    FLUSH->>DRAW: (x0, y0, x1+1, y1+1, scratch)
    DRAW->>PSRAM: Pixel in den Framebuffer-Bereich kopieren
    Note over PSRAM: RGB-Panel-DMA liest kontinuierlich → Anzeige
```

#### `gfx.c` — Software-Grafikebene

`gfx.c` stellt alle Zeichenprimitiven über dem Panel-Treiber bereit. Ein einziger statischer `line_buf[SCREEN_WIDTH]` wird für alle horizontalen Fülloperationen wiederverwendet, um Zuweisungen pro Zeile zu vermeiden.

| Funktion | Beschreibung |
|---|---|
| `gfx_init()` | Keine Aktion (Snapshot erfolgt ausschließlich bei Bedarf) |
| `gfx_clear(color)` | Vollbild-Füllung mit horizontalem Scan über den Zeilenpuffer |
| `gfx_draw_char(x,y,c,fg,bg)` | Zeichen einer 12×24-Bitmap-Schrift (auf die Bildschirmgrenzen begrenzt) |
| `gfx_draw_string(x,y,str,fg,bg)` | Null-terminierte Zeichenkette durch wiederholtes `gfx_draw_char()` |
| `gfx_hline(x,y,w,color)` | Horizontale Linie — ein Aufruf von `gfx_flush()` |
| `gfx_vline(x,y,h,color)` | Vertikale Linie — ein `gfx_flush()` pro Zeile |
| `gfx_rect(x,y,w,h,color)` | Rechteckumriss durch vier Linienaufrufe |
| `gfx_fill_rect(x,y,w,h,color)` | Gefülltes Rechteck durch horizontalen Linien-Scan |
| `gfx_snapshot_begin(path)` | Snapshot-Datei öffnen, 8-Byte-Header schreiben, mit Nullen vorfüllen |
| `gfx_snapshot_end()` | Snapshot-Datei schließen |
| `snap_write(...)` | Pixeldaten an den richtigen Byte-Offset in der Snapshot-Datei weiterleiten |

Alle Zeichenaufrufe laufen über den internen `gfx_flush()`-Wrapper, der `st7262_flush()` aufruft und, wenn ein Snapshot aktiv ist, zusätzlich `snap_write()` aufruft.

---

### Eingabesystem

Alle drei Eingabequellen laufen in einem einzigen Aufruf von `dispatch_button(button_id_t)` zusammen:

```mermaid
flowchart LR
    ENC["Drehgeber\nencoder_read()"]
    PHY["Physische Tasten\nbutton_wait_press(100 ms)"]
    TCH["Touch\ntouch_read()"]
    HIT["touch_hint_hit_test(x, y)"]
    DISP["dispatch_button()"]
    UP["menu_move(-1)"]
    DOWN["menu_move(+1)"]
    EXEC["execute_selected_action()"]

    ENC -->|"Klicks > 0 → BTN_1"| DISP
    ENC -->|"Klicks < 0 → BTN_2"| DISP
    PHY --> DISP
    TCH --> HIT
    HIT -->|"BTN_1 / BTN_2 / BTN_3"| DISP
    DISP -->|BTN_1| UP
    DISP -->|BTN_2| DOWN
    DISP -->|BTN_3| EXEC
```

#### `touch.c` — GT911 kapazitive Touch

Kapselt die gemeinsame Komponente `touch_gt911` (siehe [touch_drivers.md](touch_drivers.md)) und `bus_i2c`. Der GT911 meldet seine eigenen `x_max` / `y_max` aus internen Konfigurationsregistern. Auf diesem Board stimmen diese Werte **nicht** mit der physischen Panelauflösung überein (auf echter Hardware wurden etwa 468×253 gemessen). Rohkoordinaten werden in `touch_read()` neu skaliert:

```c
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

#### `touch_hint_hit_test(x, y)` — Touch-Bereiche virtueller Buttons

Drei virtuelle Buttons werden bei `BTN_HINT_CX1`, `BTN_HINT_CX2` und `BTN_HINT_CX3` gezeichnet (geballt um die horizontale Bildschirmmitte). Die Touch-Bereiche erstrecken sich über die volle Höhe der Hinweisleiste. Die Spaltengrenzen verwenden **Mittelpunkte zwischen benachbarten Button-Mittelpunkten** — nicht gleich große Drittel der Bildschirmbreite —, denn gleich große Drittel würden auf einer breiten Querformat-Leinwand, auf der alle Symbole nahe der Mitte gebündelt sind, die falsche Touch-Spalte jedem Button zuordnen:

```c
int boundary_1_2 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2;
int boundary_2_3 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2;
```

#### `buttons.c` — Treiber für physische Tasten

Berechnet zur Laufzeit eine kombinierte GPIO-Pin-Maske mit `GPIO_IS_VALID_GPIO()`. Sind alle drei Tasten-Pins `GPIO_NUM_NC`, ist die Maske `0`, und `buttons_init()` kehrt sofort zurück, ohne einen GPIO zu konfigurieren. `button_wait_press()` läuft dann bei jedem Abfragezyklus in einen Timeout, sodass der Hauptschleife nur die konfigurierte Timeout-Latenz hinzugefügt wird.

#### `encoder.c` — PCNT-Drehgeber

Prüft beide Encoder-Pins auf `GPIO_NUM_NC`, bevor eine PCNT-Einheit erstellt wird. Sind sie belegt, wird die vollständige Quadraturdekodierung mit `PULSES_PER_DETENT = 4` verwendet und der Hardware-Zähler nach jedem Lesen gelöscht. Das 100-ms-Timeout von `button_wait_press()` in der Hauptschleife legt das effektive Abfrageintervall des Encoders fest.

#### `buzzer.c` — Bit-Bang-Buzzer

Prüft sowohl in `buzzer_init()` als auch in `buzzer_beep_short()` auf `GPIO_NUM_NC`. Sind sie belegt, wird mit `esp_rom_delay_us()` eine Rechteckspannung mit 2700 Hz für 40 ms erzeugt — es ist kein LEDC/PWM-Peripherie erforderlich.

---

### SD-Karten-Verwaltung

#### `sdcard.c` — SPI-SD-Karte

Wird über `esp_vfs_fat_sdspi_mount()` in `/sdcard` eingebunden. Der SPI-Bus wird einmal initialisiert und über Mount-/Unmount-Zyklen hinweg aktiv gehalten — ihn freizugeben und neu zu initialisieren, kann auf Boards mit gemeinsam genutztem Bus den SPI-Bus des Displays stören. Der Pointer `card` wird beim Unmounten auf `NULL` gesetzt, um nach einem Kartenwechsel ein sauberes erneutes Einbinden zu ermöglichen.

**Von der Factory-App verwaltete Dateien:**

| Pfad | Rolle |
|---|---|
| `/sdcard/esp3dfw.bin` | Haupt-Firmware-Image zum Flashen |
| `/sdcard/esp3dfw.ok` | Nach erfolgreichem Firmware-Flashen aus `.bin` umbenannt |
| `/sdcard/esp3dfw.bad` | Nach fehlgeschlagenem Firmware-Flashen aus `.bin` umbenannt |
| `/sdcard/ui_resources.bin` | Image der UI-Ressourcen-Partition |
| `/sdcard/ui_resources.ok` | Nach erfolgreichem Flashen der Ressourcen aus `.bin` umbenannt |
| `/sdcard/ui_resources.bad` | Nach fehlgeschlagenem Flashen der Ressourcen aus `.bin` umbenannt |
| `/sdcard/snap###.raw` | Bildschirm-Snapshots (optional, `ENABLE_SNAPSHOT`) |

`probe_sd_files()` bindet ein, prüft beide Dateien und mountet anschließend aus. Die resultierenden Flags `sd_has_fw` und `sd_has_res` steuern die SD-Anzeigzeile im Menükopf.

---

### Menüsystem

Das Menü ist eine flache Liste von `menu_item_t`-Einträgen mit einer hervorgehobenen Cursor-Position im Immediate-Mode. Es gibt keinen gespeicherten Widget-Zustand.

```mermaid
classDiagram
    class menu_item_t {
        +const char* label
        +menu_action_t action
        +uint16_t color
    }

    class menu_action_t {
        <<enumeration>>
        MENU_ACTION_BOOT_APP0
        MENU_ACTION_BOOT_APP1
        MENU_ACTION_SD_UPDATE_APP0
        MENU_ACTION_SD_UPDATE_APP1
        MENU_ACTION_SD_UPDATE_RES
    }

    menu_item_t --> menu_action_t
```

#### Bildschirm-Layout (logische Leinwand, Hochformat im Gehäuse des CNC-Handbediengeräts)

```
┌──────────────────────────────────────┐  y=0
│       Recovery vX.Y.Z                │  Title  (CYAN)
│  ────────────────────────────────    │  y=40  separator
│  Active: app0                        │  y=45  active partition (YELLOW)
│  SD: FW  RES                         │  y=68  SD file indicators
│  ────────────────────────────────    │  y=88  separator
│  ┌──────────────────────────────┐    │  y=94  MENU_START_Y
│  │  Boot app0                   │    │        34 px per item
│  ├──────────────────────────────┤    │
│  │  SD -> app0   ◀ HIGHLIGHTED  │    │        selected item
│  ├──────────────────────────────┤    │
│  │  SD -> resources             │    │
│  └──────────────────────────────┘    │
│  ────────────────────────────────    │  STATUS_Y − 7  separator
│      Power off to cancel             │  STATUS_Y  footer / status message
│  ────────────────────────────────    │  BTN_HINT_BASE_Y  separator
│  [↑ circle]  [↓ circle]  [✓ circle] │  Virtual button hints
└──────────────────────────────────────┘  y=SCREEN_HEIGHT
```

Die Menüpunkte werden dynamisch aus den Ergebnissen der Partitionserkennung aufgebaut:

| Bezeichnung | Bedingung |
|---|---|
| `Boot app0` | Immer vorhanden |
| `Boot app1` | Nur wenn die Partition `app1` im Flash-Speicher vorhanden ist |
| `SD -> app0` | Immer vorhanden |
| `SD -> app1` | Nur wenn die Partition `app1` im Flash-Speicher vorhanden ist |
| `SD -> resources` | Immer vorhanden |

---

### SD-Update-Aktionen

#### `action_sd_update(target_label)` — Ablauf des Firmware-Flashens

```mermaid
flowchart TD
    A["Partition nach Bezeichnung finden"] --> B{"Partition gefunden?"}
    B -- Nein --> ERR1["show_status: Partition nicht gefunden"]
    B -- Ja --> C["sdcard_mount()"]
    C --> D{"Eingebunden?"}
    D -- Nein --> ERR2["show_status: Keine SD-Karte!"]
    D -- Ja --> E["fopen /sdcard/esp3dfw.bin"]
    E --> F{"Datei vorhanden?"}
    F -- Nein --> ERR3["show_status: Keine esp3dfw.bin auf der SD-Karte!"]
    F -- Ja --> G["fseek → Dateigröße ermitteln"]
    G --> H{"Gültige Größe\n> 0 und ≤ Partitionsgröße?"}
    H -- Nein --> ERR4["show_status: Ungültige Firmware-Größe!"]
    H -- Ja --> I["draw_flashing_screen()"]
    I --> J["esp_ota_begin()"]
    J --> K{"OTA-Start OK?"}
    K -- Nein --> ERR5["show_status: OTA-Start fehlgeschlagen!"]
    K -- Ja --> L["Lese-/Schreibschleife: 1-KB-Blöcke\ndraw_progress(percent)"]
    L --> M{"Alle Bytes geschrieben?"}
    M -- Nein --> L
    M -- Ja --> N["esp_ota_end()"]
    N --> O["esp_ota_set_boot_partition()"]
    O --> P{"Alles in Ordnung?"}
    P -- Nein --> FAIL["rename → .bad\ndraw_result(false)\nprobe_sd_files / draw_menu"]
    P -- Ja --> OK["rename → .ok\ndraw_result(true)\nesp_restart()"]
```

#### `action_sd_update_res()` — Flashen der Ressourcen

Folgt der gleichen Struktur, zielt aber auf die Datenpartition `ui_resources` ab und verwendet `esp_partition_erase_range()` + `esp_partition_write()` anstelle der OTA-API. Vor dem Löschen liest und protokolliert sie einen optionalen 16 Byte langen Build-Header (Magic `ESP3` + 12-Zeichen-Variantenzeichenkette, geschrieben von `generate_resources.py`), um Abweichungen bei der Variante früh zu erkennen, ohne destruktive Nebenwirkungen zu verursachen.

---

### Snapshot-System (optional — `ENABLE_SNAPSHOT`)

Wenn aktiviert, dient **GPIO0 (die BOOT-Taste)** als Snapshot-Trigger. Dieser Pin ist auf ESP32-S3-Modulen immer verfügbar, unabhängig von der Bestückung der Board-Peripherie.

**Rohes Dateiformat:**

| Bytes | Inhalt |
|---|---|
| 0–3 | `SCREEN_WIDTH` als `uint32_t` in Little-Endian-Reihenfolge |
| 4–7 | `SCREEN_HEIGHT` als `uint32_t` in Little-Endian-Reihenfolge |
| 8 … Ende | Rohe RGB565-Pixel, native Byte-Reihenfolge, zeilenweise |

**Erfassungsmechanismus:** `gfx_snapshot_begin()` öffnet die Ausgabedatei, schreibt den 8 Byte langen Header und füllt den Pixelbereich vorab mit Nullen. Der Aufrufer führt anschließend eine **vollständige Neuzzeichnung des Bildschirms** durch — jeder Aufruf von `gfx_flush()` leitet die Pixeldaten gleichzeitig an den Bildschirm und an `snap_write()` weiter. `snap_write()` wandelt die in `gfx.c` intern verwendete Big-Endian-Byte-Reihenfolge zurück in natives RGB565, bevor an der jeweils korrekten Datei-Position pro Zeile geschrieben wird.

```mermaid
sequenceDiagram
    participant GPIO0 as GPIO0 (BOOT-Taste)
    participant CHECK as snapshot_check()
    participant SNAP as snapshot_take()
    participant SD as SD-Karte
    participant GFX as gfx.c (alle Zeichenaufrufe)
    participant DISP as Display

    GPIO0->>CHECK: level == 0 (gedrückt)
    CHECK->>CHECK: 50 ms Entprellung
    CHECK->>SNAP: snapshot_take() aufrufen
    SNAP->>SD: sdcard_mount()
    SNAP->>GFX: gfx_snapshot_begin("/sdcard/snap###.raw")
    Note over GFX: Datei geöffnet, 8-Byte-Header geschrieben, mit Nullen aufgefüllt
    SNAP->>GFX: Vollständiges Neuzeichnen (draw_menu oder draw_flashing_screen + draw_progress)
    GFX->>DISP: st7262_flush() pro Bereich
    GFX->>SD: snap_write() pro Bereich (Bytes entswappt, fseek auf Zeilenoffset, fwrite)
    SNAP->>GFX: gfx_snapshot_end()
    Note over SD: Datei geschlossen - s_snapshot_count++
    CHECK->>CHECK: Auf Freigabe von GPIO0 + 50 ms Entprellzeit warten
```

Snapshots können mit `snap2png.py` von einem Board, das das Tool mitliefert (z. B. `boards/esp32s3_8048s070c/Factory/tools/raw2png/snap2png.py`), in PNG konvertiert werden.

---

### Logging-System

`factory_log.h` stellt ein zweistufiges Log-Gate bereit, das unabhängig von den `sdkconfig`-Log-Leveln ist:

| Makro / Aufruf | `FACTORY_LOG_LEVEL == 1` | `FACTORY_LOG_LEVEL == 0` |
|---|---|---|
| `FACTORY_LOGD(tag, fmt, …)` | → `ESP_LOGI()` | → leeres `do {} while(0)` |
| `ESP_LOGE` / `ESP_LOGW` | Immer aktiv | Immer aktiv |
| `factory_log_silence_sd_stack()` | Schaltet 8 SD/FAT-Tags zur Laufzeit stumm | Schaltet 8 SD/FAT-Tags zur Laufzeit stumm |

`FACTORY_LOG_LEVEL` wird zur Kompilierzeit durch `ENABLE_FACTORY_DEBUG_LOG` in `Factory/CMakeLists.txt` gesetzt. Interne ESP-IDF-Logs, die vor `app_main()` ausgegeben werden (Startbanner, Partitionsscan, Initialisierung des Flash-Treibers), werden separat über `sdkconfig.prod_log` stummgeschaltet, angewendet von `cmake/targets.cmake`, wenn das Debug-Logging deaktiviert ist — sie können nicht zur Laufzeit gesteuert werden, da sie ausgelöst werden, bevor `app_main()` ausgeführt wird.

Siehe [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) für die wichtigsten Firmware-Logging-Muster.

---

## Datenflussdiagramme

### Datenpfad des Firmware-Flashens

```mermaid
flowchart LR
    subgraph SD_Card["SD-Karte  (SPI VFS)"]
        BIN["/sdcard/esp3dfw.bin\nbinäres Lesen · 1-KB-Chunks"]
    end
    subgraph CPU_Buf["CPU  (Stackpuffer)"]
        BUF["uint8_t buf[1024]"]
    end
    subgraph Flash["Interner Flash-Speicher"]
        OTA_PART["app0 / app1\nOTA-Partition"]
    end
    BIN -->|fread| BUF
    BUF -->|esp_ota_write| OTA_PART
    OTA_PART -.->|"esp_ota_set_boot_partition + esp_restart()"| OTA_PART
```

### Datenpfad der Display-Pixel

```mermaid
flowchart LR
    subgraph GFX_Layer["gfx.c"]
        LB["line_buf[SCREEN_WIDTH]\nstatisch · Big-Endian RGB565"]
    end
    subgraph ST7262_Layer["st7262.c · st7262_flush()"]
        SCR["scratch[SCREEN_WIDTH]\nnatives RGB565 nach dem Byte-Swap"]
        DRAW["esp_lcd_panel_draw_bitmap()"]
    end
    subgraph PSRAM_FB["PSRAM"]
        FB["RGB-Panel-Framebuffer\nkontinuierlicher DMA zum LCD"]
    end
    LB -->|"gfx_flush() übergibt einen Pointer"| SCR
    SCR -->|"(v >> 8) | (v << 8) per pixel"| SCR
    SCR --> DRAW
    DRAW --> FB
```

### Zuordnung der Touch-Koordinaten

```mermaid
flowchart LR
    subgraph GT911_HW["GT911-Hardware"]
        RAW["Roh x / y\n0..x_max / 0..y_max\n(~468 × 253 vom Gerät gemeldet)"]
    end
    subgraph TOUCH_C["touch.c"]
        SCALE["x = raw_x × SCREEN_WIDTH  / x_max\ny = raw_y × SCREEN_HEIGHT / y_max"]
    end
    subgraph MAIN_C["main.c"]
        HIT["touch_hint_hit_test(x, y)\n→ BTN_1 / BTN_2 / BTN_3 / BTN_NONE"]
    end
    RAW --> SCALE
    SCALE --> HIT
```

---

## Build- und Konfiguration

### CMake-Feature-Flags (`Factory/CMakeLists.txt`)

| Flag | Wirkung |
|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | `FACTORY_LOG_LEVEL=1`; hebt die sdkconfig-Loggrenze auf `INFO` an |
| `ENABLE_SNAPSHOT` | Ergänzt eine über GPIO0 ausgelöste Bildschirmaufnahme auf SD |
| `ENABLE_CUSTOM_BOOT_LOADER` | **Nicht verwendet** auf diesem Board |

### Anforderungen an `sdkconfig`

| Schlüssel | Erforderlicher Wert | Begründung |
|---|---|---|
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` | `y` | `esp_flash_erase_region()` zielt auf eine Adresse unterhalb der ersten Partition (`0xB000`) |
| `CONFIG_SPIRAM` | `y` | Das ST7262-RGB-Panel erfordert einen PSRAM-Framebuffer (`fb_in_psram = true`) |

---

## Beziehungen zu anderen Modulen

| Modul | Beziehung |
|---|---|
| [esp32s3_8048s050c_bsp.md](esp32s3_8048s050c_bsp.md) | **Schwestermodul** — BSP für die Haupt-Firmware auf demselben Board; teilt `hw_config.h`, `disp_st7262` und `touch_gt911`, belegt aber eine andere Flash-Partition |
| [esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md) | **Nahezu identisches Schwestermodul** — gleiche Fabrik-Architektur (ST7262 + GT911, natives Querformat) für die 4,3-Zoll-Variante |
| [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | **Referenzimplementierung** — strukturell identisch; unterscheidet sich nur im Panel-Treiber (ILI9341 vs. ST7262), im Touch-Controller (XPT2046 vs. GT911) und in der Peripherie-Bestückung |
| [esp32s3_8048s070c_factory_app.md](esp32s3_8048s070c_factory_app.md) | **Schwestermodul** — gleiches Fabrik-Muster für die 7-Zoll-Variante |
| [display_rgb_drivers.md](display_rgb_drivers.md) | **Abhängigkeit** — die Komponente `disp_st7262` wird von `st7262.c` gekapselt |
| [touch_drivers.md](touch_drivers.md) | **Abhängigkeit** — die Komponenten `touch_gt911` und `bus_i2c` werden von `touch.c` gekapselt |
| [esp32s3_8048s050c_build_scripts.md](esp32s3_8048s050c_build_scripts.md) | **Schwestermodul** — Python-Build-Skripte für die Firmware-Varianten dieses Boards |

---

## Zentrale Designentscheidungen

### Kein eigener Bootloader

Boards mit einem physischen BOOT/RESET-Taster (z. B. `pibot_pendant_v1_0`) erkennen langes Drücken in einem Bootloader-Hook und wechseln selbstständig in die Fabrik-Partition. Der ESP32S3-8048S050C hat keinen solchen Taster, daher wird die Fabrik-Partition **nur** über den Befehl `[ESP444]FACTORY` der Haupt-Firmware erreicht, der:

1. die aktuellen OTA-Daten nach `OTADATA_BACKUP_OFFSET` sichert
2. `esp_ota_set_boot_partition("factory")` + `esp_restart()` aufruft

Die Logik von `restore_otadata_from_backup()` ist über alle Boards hinweg identisch, unabhängig davon, wie sie in die Fabrik-Partition gelangen.

### Doppelter Byte-Swap zwischen `gfx.c` und `st7262.c`

`gfx.c` wird in allen Fabrik-Apps dieses Projekts geteilt. Es wendet den SPI-Byte-Swap in Big-Endian einmal an, was der nativen Pixelerwartung jedes über SPI angeschlossenen Panels entspricht (ILI9341, ST7796, …). Der ST7262-RGB-Parallelbus ist der einzige Panel-Typ, der natives Little-Endian-RGB565 erfordert, daher kehrt `st7262.c` den Swap lokal in `st7262_flush()` um — `gfx.c` bleibt dadurch über alle Board-Varianten hinweg unverändert.

### SD-Menüeinträge sind immer vorhanden

Die SD-Update-Menüeinträge werden immer gebaut, unabhängig davon, ob `probe_sd_files()` die Dateien beim Start gefunden hat. Die SD-Prüfung ist eine Best-Effort-Prüfung; der Benutzer kann die SD-Karte erst nach dem Booten einlegen. Fehlt eine Datei zum Zeitpunkt der Aktion, geben `action_sd_update()` und `action_sd_update_res()` einen klaren Fehlerstatus aus und kehren ohne destruktive Nebenwirkungen zurück.
