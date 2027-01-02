---
title: "pibot_pendant_v1_0_factory_app_main"
---

# pibot_pendant_v1_0_factory_app_main

## Übersicht

Das Modul `pibot_pendant_v1_0_factory_app_main` ist die **Kernlogikschicht der PiBot Pendant v1.0 Factory-Recovery-Anwendung**. Es läuft als eigenständiges ESP-IDF-Firmware-Image, das in die OTA-Partition `factory` geflasht wird, und stellt eine eigenständige, in sich geschlossene Recovery-Umgebung bereit, die vollständig außerhalb der Haupt-Firmware des Handbediengeräts arbeitet.

Wenn der Benutzer beim Einschalten **BTN3** gedrückt hält, erkennt der benutzerdefinierte Bootloader den Druck, sichert die OTA-Partitionstabelle (`otadata`) in einen reservierten Flash-Sektor, löscht die aktive `otadata` (damit der ESP-IDF-ROM-Bootloader die Factory-Partition auswählt) und führt einen Software-Reset durch. Danach startet die Factory-App, stellt `otadata` aus dem Backup wieder her, zeigt ein navigierbares Menü auf dem ILI9341-Display an und ermöglicht es dem Bediener, einen bestimmten OTA-Slot zu starten oder neue Firmware-/UI-Ressourcen direkt von einer microSD-Karte zu flashen.

Dieses Modul ist der Einstiegspunkt und der Orchestrator dieser Recovery-Umgebung. Es übernimmt den Kontrollfluss auf oberster Ebene, die Zustandsmaschine des Menüs, alle Rendering-Aufrufe und alle Schreibsequenzen auf den Flash-Speicher.

> **Verwandte Module:**
> - Hardwareabstraktion des Displays → [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md)
> - Eingabeperipherie (Tasten, Encoder, Touch, Summer) → [pibot_pendant_v1_0_factory_app_input.md](pibot_pendant_v1_0_factory_app_input.md)
> - SD-Kartenspeicher → [pibot_pendant_v1_0_factory_app_storage.md](pibot_pendant_v1_0_factory_app_storage.md)
> - Bootloader-Hooks, die die Recovery auslösen → [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md)
> - Board Support Package (Haupt-Firmware) → [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md)

---

## Architektur

### Modulgrenze

Die Factory-Recovery-App ist ein **vollständig separates Firmware-Image** im Vergleich zur Haupt-Firmware des Handbediengeräts. Sie befindet sich im Verzeichnisbaum `boards/pibot_pendant_v1_0/Factory/` und wird unabhängig gebaut. Zur Laufzeit gibt es keine gemeinsamen Codepfade mit der Haupt-Firmware.

```mermaid
graph TD
    subgraph "Flash-Layout"
        BL["Bootloader\n0x0000"]
        PT["Partition Table\n0xC000"]
        NVS["NVS\n0xD000"]
        FACTORY["factory partition\n(Factory App)"]
        APP0["app0 / ota_0\n(Main Firmware)"]
        APP1["app1 / ota_1\n(Main Firmware - 8MB only)"]
        OTADATA["otadata\n0x10000"]
        BACKUP["Backup Sector\n0xB000 (pre-partition)"]
        UIRES["ui_resources\n(Custom Data Partition)"]
    end

    BL --> PT --> NVS
    PT --> FACTORY
    PT --> APP0
    PT --> APP1
    PT --> OTADATA
    PT --> UIRES
    BL -.-> BACKUP

    style FACTORY fill:#2a4a7a,color:#fff
    style BACKUP fill:#5a3030,color:#fff
    style OTADATA fill:#3a5a3a,color:#fff
```

### Interne Modulstruktur

```mermaid
graph TD
    MAIN["main.c\n(pibot_pendant_v1_0_factory_app_main)\n- app_main, Menü-FSM, OTA-Aktionen"]

    subgraph Anzeigeschicht - pibot_pendant_v1_0_factory_app_display
        GFX["gfx.c\n- Framebuffer, Zeichenprimitive,\nSnapshot-Aufnahme"]
        ILI["ili9341.c\n- SPI-Panel-Treiber,\nILI9341-Initialisierungssequenz, flush"]
    end

    subgraph Eingabeschicht - pibot_pendant_v1_0_factory_app_input
        BTN["buttons.c\n- GPIO-Polling, Entprellung"]
        ENC["encoder.c\n- PCNT-Quadraturdekodierung"]
        TCH["touch.c\n- FT6336U I2C-Polling"]
        BUZ["buzzer.c\n- GPIO-Tonerzeugung"]
    end

    subgraph Speicherschicht - pibot_pendant_v1_0_factory_app_storage
        SDC["sdcard.c\n- SPI+FAT-VFS-Einhängen/Aushängen"]
    end

    MAIN --> GFX
    GFX --> ILI
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> TCH
    MAIN --> BUZ
    MAIN --> SDC

    style MAIN fill:#2a4a7a,color:#fff
```

---

## Boot- und Recovery-Handshake

Der Wiederherstellungsablauf der Factory-Version umfasst drei klar getrennte Phasen über den Bootloader und die Factory-App hinweg. Dieses Handshake zu verstehen ist unerlässlich, bevor eine der beiden Seiten geändert wird.

```mermaid
sequenceDiagram
    participant User
    participant Bootloader as Benutzerdefinierter Bootloader<br/>(hooks.c)
    participant ROM as ROM-Bootloader
    participant Factory as Factory-App<br/>(main.c)
    participant Flash as SPI-Flash

    User->>Bootloader: BTN3 beim Einschalten gedrückt halten
    Bootloader->>Bootloader: BTN3-Tastendruck erkennen (Entprellung mit 5 Abtastungen)
    Bootloader->>Bootloader: beep_short() - Bestätigung
    Bootloader->>Flash: backup_and_erase_otadata()<br/>• Otadata-Sektoren lesen → 0xB000<br/>• Magic-Wert 0xAA55AA55 bei 0xB040 schreiben<br/>• Aktuelles Otadata löschen (0x10000)
    Bootloader->>Bootloader: beep_confirm() - Erfolg
    Bootloader->>ROM: esp_rom_software_reset_system()
    ROM->>Factory: Factory-Partition booten<br/>(otadata leer → Factory ausgewählt)
    Factory->>Flash: restore_otadata_from_backup()<br/>• Magic bei 0xB040 prüfen<br/>• Einträge aus 0xB000 lesen<br/>• Zurück nach 0x10000 schreiben<br/>• Backup-Sektor löschen
    Factory->>User: Wiederherstellungsmenü anzeigen
    Note over Factory,User: Ausschalten zu jedem Zeitpunkt führt jetzt<br/>zum richtigen OTA-Slot zurück
```

> **Sicherheitsgarantie:** `restore_otadata_from_backup()` wird als allererste Aktion in `app_main()` ausgeführt, bevor irgendeine Hardware initialisiert wird. Dadurch wird sichergestellt, dass das Gerät auch bei einem sofortigen Ausschalten nach dem Start der Wiederherstellung in den zuvor aktiven OTA-Slot zurückkehrt.

---

## Komponentenreferenz

### `app_main` — Einstiegspunkt und Hauptschleife

**Datei:** `boards/pibot_pendant_v1_0/Factory/main/main.c`

`app_main()` ist der Einstiegspunkt auf oberster Ebene, der von der ESP-IDF-Startaufgabe aufgerufen wird. Er führt eine strikt geordnete Initialisierungssequenz aus, baut das Menü auf und steuert anschließend eine Ereignisschleife.

#### Reihenfolge der Initialisierung

```mermaid
flowchart TD
    A["factory_log_silence_sd_stack()"] --> B["restore_otadata_from_backup()"]
    B --> C["ili9341_init() + ili9341_backlight(true)"]
    C --> D["gfx_init()"]
    D --> E["buttons_init()"]
    E --> F["encoder_init()"]
    F --> G["touch_init()"]
    G --> H["buzzer_init()"]
    H --> I["Partitionen erkennen\n(app0 immer, app1 falls vorhanden)"]
    I --> J["Dateien auf der SD-Karte prüfen\nprobe_sd_files()"]
    J --> K["menu_items[] erstellen"]
    K --> L["draw_menu()"]
    L --> M["Haupt-Ereignisschleife"]

    style A fill:#3a3a5a,color:#fff
    style B fill:#5a3a3a,color:#fff
    style M fill:#2a4a2a,color:#fff
```

Wenn `ili9341_init()` fehlschlägt, ruft `app_main()` nach einer 200-ms-Flush-Verzögerung der UART-Schnittstelle `abort()` auf — das Display ist eine harte Abhängigkeit; es gibt keinen alternativen Rendering-Pfad.

#### Haupt-Event-Loop

Die Schleife fragt alle Eingabequellen ab, ohne zwischen den Quellen durch das RTOS blockiert zu werden (kurzes 100-ms-Timeout auf `button_wait_press`):

```mermaid
flowchart LR
    LOOP(["Endlos schleifen"]) --> SNAP["snapshot_check()\nnur ENABLE_SNAPSHOT"]
    SNAP --> ENC["encoder_read()\nenc>0 → menu_move(-1)\nenc<0 → menu_move(+1)"]
    ENC --> BTN["button_wait_press(100ms)\n→ dispatch_button()"]
    BTN --> TCH["touch_read()\nHit-Test → dispatch_button()"]
    TCH --> LOOP
```

Touch-Ereignisse enthalten eine **visuelle und akustische Rückmeldung**, bevor `dispatch_button()` aufgerufen wird:
1. `draw_button_hint_pressed(vbtn)` — zeichnet den Kreis in Violett neu
2. `buzzer_beep_short()` — kurzer Ton
3. 80 ms Verzögerung
4. `draw_button_hints()` — stellt die normalen Farben wieder her
5. `dispatch_button(vbtn)` — führt die Aktion aus

---

### OTA-Datenverwaltung

#### `restore_otadata_from_backup`

Liest das vom Bootloader an `0xB000` geschriebene Backup, prüft das Magic Word `0xAA55AA55` am Offset `0x40`, schreibt die beiden `otadata`-Einträge zurück nach `0x10000` / `0x11000` und löscht anschließend den Backup-Sektor, damit die Wiederherstellung bei jedem weiteren Boot von dieser Factory-Partition sich nicht wiederholt.

```c
// Flash layout used by this function — must match bootloader hooks.c EXACTLY
#define OTADATA_OFFSET          0x10000   // Live otadata sector 1
#define OTADATA_SECTOR_SIZE     0x1000    // 4 KB per sector
#define OTADATA_ENTRY_SIZE      32        // Bytes per otadata entry
#define OTADATA_BACKUP_OFFSET   0xB000    // Reserved backup sector (pre-partition)
#define BACKUP_MAGIC_OFFSET     0x40      // Magic word offset within backup sector
#define BACKUP_MAGIC            0xAA55AA55
```

> ⚠️ **Hinweis zum Portieren:** `OTADATA_BACKUP_OFFSET` muss drei Bedingungen gleichzeitig erfüllen:
> 1. Nach dem Ende des Bootloaders (~0x5980 für dieses Board)
> 2. Vor der Partitionstabelle (`CONFIG_PARTITION_TABLE_OFFSET = 0xC000`)
> 3. An 4 KB ausgerichtet
>
> `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` muss in der `sdkconfig` der Factory-App gesetzt werden, da `esp_flash_erase_region()` eine Adresse unterhalb der ersten Partition anspricht.

#### `boot_partition`

Sucht die angeforderte Partitionsbezeichnung mit `esp_partition_find_first()`, legt sie über `esp_ota_set_boot_partition()` als Boot-Partition fest und ruft `esp_restart()` auf. Bei einem Fehler wird das Menü mit einem Fehlerstatus neu gezeichnet.

---

### Menüsystem

#### Datenmodell

```c
typedef struct {
    const char   *label;      // Display text
    menu_action_t action;     // BOOT_APP0 | BOOT_APP1 | SD_UPDATE_APP0 | SD_UPDATE_APP1 | SD_UPDATE_RES
    uint16_t      color;      // RGB565 text colour when not selected
} menu_item_t;

static menu_item_t menu_items[MENU_MAX_ITEMS];  // Up to 8 entries
static int menu_count    = 0;                   // Populated entries
static int menu_selected = 0;                   // Highlighted index
```

Menüpunkte werden immer aus demselben Satz aufgebaut; `app1`-Einträge erscheinen nur, wenn die Partition erkannt wird:

| Elementbezeichnung | Aktions-Enum | Angezeigt, wenn |
|---|---|---|
| `Boot app0` | `MENU_ACTION_BOOT_APP0` | Immer |
| `Boot app1` | `MENU_ACTION_BOOT_APP1` | `has_app1 == true` |
| `SD -> app0` | `MENU_ACTION_SD_UPDATE_APP0` | Immer |
| `SD -> app1` | `MENU_ACTION_SD_UPDATE_APP1` | `has_app1 == true` |
| `SD -> resources` | `MENU_ACTION_SD_UPDATE_RES` | Immer |

#### Funktionen zur Menünavigation

| Funktion | Beschreibung |
|---|---|
| `menu_move(direction)` | Verschiebt die Auswahl um `±1`, an den Grenzen läuft sie um |
| `menu_select(index)` | Setzt `menu_selected`, löscht den Status, zeichnet nur die alten und neuen Elemente neu |
| `dispatch_button(btn)` | BTN1 → `menu_move(-1)`, BTN2 → `menu_move(+1)`, BTN3 → `execute_selected_action()` |
| `execute_selected_action()` | Verzweigt über `menu_items[menu_selected].action` und ruft die entsprechende Aktion auf |

---

### Renderingsystem

Das Renderingsystem verwendet einen **direkten Scanline-Push**: Primitive berechnen Pixeldaten in kleinen Stack-Puffern und schreiben sie sofort über SPI in den ILI9341. Es gibt keinen gespeicherten LVGL-Szenengraphen und keinen Vollbild-Framebuffer im RAM.

#### Bildschirm-Layout

```
┌──────────────────────────────────────┐  y=0
│  PiBot Recovery vX.X.X              │  y=10  (title, centered)
│  ─────────────────────────────────  │  y=30  (separator line)
│  Active: app0                        │  y=40  (active OTA slot)
│  SD: FW RES                          │  y=61  (SD file indicators)
│  ─────────────────────────────────  │  y=78  (separator line)
│  [ Boot app0             ]           │  y=83  (menu item 0, MENU_START_Y)
│  > SD -> app0            <           │  y=113 (selected item, highlighted)
│  [ SD -> resources       ]           │  y=143 (menu item 2)
│  ─────────────────────────────────  │  STATUS_Y-5
│  Power off to cancel                 │  STATUS_Y  (footer / status message)
│══════════════════════════════════════│  BTN_HINT_BASE_Y (separator line)
│   ↑          ↓          ✓           │  BTN_HINT_CY  (button circles)
└──────────────────────────────────────┘  y=SCREEN_HEIGHT
```

#### Zeichenfunktionen

| Funktion | Was sie zeichnet |
|---|---|
| `draw_header()` | Löscht den Bildschirm schwarz, weißer Rahmen, Titelzeile, erste Trennlinie |
| `draw_menu()` | Vollständiges Neuzeichnen: Kopfzeile + OTA-Informationen + SD-Anzeigen + alle Einträge + Fußzeile + Hinweisleiste |
| `draw_menu_item(index)` | Einzelner Eintrag: Bereich löschen, hervorgehobenes Rechteck bei Auswahl, Beschriftung in der richtigen Farbe |
| `draw_sd_indicators()` | `SD:`-Beschriftung + `FW` (grün) und/oder `RES` (cyan), wenn Dateien auf der SD erkannt werden |
| `draw_footer_zone()` | Statusmeldung oder Standardtext "Power off to cancel", zentriert |
| `draw_flashing_screen()` | Kopfzeile + Titel "Flashing…" + Warnung "Do NOT power off!" |
| `draw_progress(percent)` | Zentrierter Umriss des Fortschrittsbalkens + proportionale Füllung + Prozenttext |
| `draw_result(success, msg)` | Erfolg (grünes `msg`) oder Misserfolg (rotes "FAILED! Power cycle.") im unteren Bereich |
| `draw_button_hints()` | Trennlinie + drei Schaltflächen mit Kreis-Icon in der Hinweisleiste |
| `draw_button_hint_at(cx, cy, btn, color)` | Ein doppelt gezeichneter Kreis + zentriertes Icon an der angegebenen Pixelposition |
| `draw_button_hint_pressed(btn)` | Färbt eine Schaltfläche für das Druck-Feedback in `BTN_PRESSED_COLOR` (Violett) um |

#### Primitive Icon-Zeichnung

Icons werden mit direkten `gfx_hline()`-Aufrufen gezeichnet (ohne Schrift- oder Bitmap-Suche). Alle Icon-Funktionen nehmen `(cx, cy)` als Icon-Mittelpunkt an und sind so ausgelegt, dass sie in einen Kreis mit dem Radius 20 passen:

```mermaid
graph LR
    CIRCLE["draw_circle(cx,cy,r,color)\nMidpoint-Algorithmus\nKontur mit doppelter Strichbreite"]
    UP["draw_up_arrow(cx,cy,color)\nPfeilspitze aus 7 Zeilen + Schaft aus 10 Zeilen"]
    DOWN["draw_down_arrow(cx,cy,color)\nSchaft aus 10 Zeilen + Pfeilspitze aus 7 Zeilen"]
    CHECK["draw_check_mark(cx,cy,color)\n×2 skaliert, 3px dick, Verbindungszeile"]
    HINT["draw_button_hint_at()\nKombination aus Kreis und Symbol"]

    CIRCLE --> HINT
    UP --> HINT
    DOWN --> HINT
    CHECK --> HINT
```

#### Status- / Footer-Verwaltung

```c
static char     last_status_msg[40] = "";
static uint16_t last_status_color   = 0;
```

- `show_status(msg, color)` — speichert die Meldung und zeichnet nur den Footer-Bereich neu
- `clear_status()` — löscht die Meldung und stellt den Standard "Power off to cancel" wieder her
- `draw_footer_zone()` — idempotentes Neuzeichnen, gesteuert durch `last_status_msg`

---

### SD-Dateierkennung

`probe_sd_files()` bindet die SD-Karte ein, prüft auf `esp3dfw.bin` und `ui_resources.bin` und bindet sie danach wieder aus. Die Ergebnisse (`sd_has_fw`, `sd_has_res`) sind boolesche Variablen auf Modulebene, die von `draw_sd_indicators()` verwendet werden.

```
/sdcard/
├── esp3dfw.bin          ← detected → sd_has_fw = true
├── esp3dfw.ok           ← renamed from esp3dfw.bin on successful flash
├── esp3dfw.bad          ← renamed from esp3dfw.bin on failed flash
├── ui_resources.bin     ← detected → sd_has_res = true
├── ui_resources.ok      ← renamed on successful flash
└── ui_resources.bad     ← renamed on failed flash
```

Die Menüpunkte des SD-Updates werden **immer angezeigt**, unabhängig von der Dateierkennung. Die Erkennung steuert nur die Anzeigezeile bei `y=61`. Der Bediener kann nach dem Aufruf des Recovery-Modus eine SD-Karte einlegen und die Menüpunkte sofort verwenden.

---

### Firmware-Flash-Aktion — `action_sd_update`

Flashet `esp3dfw.bin` von der SD-Karte in die Ziel-OTA-Partition mithilfe der ESP-IDF-OTA-API (`esp_ota_begin` / `esp_ota_write` / `esp_ota_end`).

```mermaid
flowchart TD
    A["Zielpartition finden\nesp_partition_find_first()"] --> B["SD-Karte einhängen\nsdcard_mount()"]
    B --> C["fopen('/sdcard/esp3dfw.bin')"]
    C --> D["Größe überprüfen\n0 < size <= Partitionsgöße"]
    D --> E["draw_flashing_screen()"]
    E --> F["esp_ota_begin(update_part, fw_size)"]
    F --> G{{"1-KB-Block lesen\nfread(buf, 1024)"}}
    G --> H["esp_ota_write(ota_handle, buf, len)"]
    H --> I["draw_progress(percent)"]
    I -->|weitere Daten| G
    I -->|alles geschrieben| J["esp_ota_end(ota_handle)"]
    J --> K["esp_ota_set_boot_partition(update_part)"]
    K --> L["draw_result(true, 'Success! Rebooting...')"]
    L --> M["umbenennen → esp3dfw.ok\nsdcard_unmount()\n2 s Verzögerung\nesp_restart()"]

    B -->|Fehler| ERR["show_status-Fehler\nreturn"]
    C -->|Fehler| ERR
    D -->|Fehler| ERR
    F -->|Fehler| ERR2["show_status Fehler\nreturn"]
    H -->|Fehler| FAIL_FLAG["ok = false\nbreak"]
    J -->|Fehler| FAIL_FLAG
    K -->|Fehler| FAIL_FLAG
    FAIL_FLAG --> FAIL["esp_ota_abort()\ndraw_result(false)\nUmbenennen → esp3dfw.bad\n3 s Verzögerung\ndraw_menu()"]
```

Das 1-KB-Lese-/Schreib-Chunk ist ein Stack-Puffer — im Hot Path ist keine Heap-Allokierung erforderlich.

---

### Ressourcen-Flash-Aktion — `action_sd_update_res`

Flashet `ui_resources.bin` von der SD-Karte in die benutzerdefinierte Datenpartition `ui_resources` mithilfe der direkten Partition-API (`esp_partition_erase_range` + `esp_partition_write`). Die OTA-API wird nicht verwendet, da es sich nicht um eine App-Partition handelt.

Wesentliche Unterschiede zu `action_sd_update`:
- Liest einen 16 Byte langen Build-Header (`ESP3`-Magie + 12-Zeichen-Variantenzeichenkette) bei Datei-Offset 0 und protokolliert ihn vor dem Flashen, was eine frühzeitige Erkennung von Variantenabweichungen ermöglicht.
- Verwendet `esp_partition_erase_range()` (komplettes Löschen der Partition) vor dem Schreiben.
- Die Zielpartition wird über den Namen `"ui_resources"` und den Typ `ESP_PARTITION_TYPE_DATA` gesucht.

```mermaid
flowchart TD
    A["Datenpartition 'ui_resources' finden"] --> B["Mount SD\nfopen('/sdcard/ui_resources.bin')"]
    B --> C["Read 16-byte header\nLog variant string if 'ESP3' magic present"]
    C --> D["Validate size\n0 < size <= partition size"]
    D --> E["draw_flashing_screen()"]
    E --> F["esp_partition_erase_range(res_part, 0, res_part->size)"]
    F --> G{{"1-KB-Datenblock lesen"}}
    G --> H["esp_partition_write(res_part, offset, buf, len)"]
    H --> I["draw_progress(percent)"]
    I -->|weitere Daten| G
    I -->|alles geschrieben| J["draw_result(ok, 'Done! Rebooting...')"]
    J -->|Erfolg| K["rename → ui_resources.ok\nesp_restart()"]
    J -->|Fehler| L["rename → ui_resources.bad\n3s delay\ndraw_menu()"]
```

---

### Touch-Trefferprüfung

Die virtuelle Tastenleiste belegt die unteren `BTN_HINT_H` Pixel des Bildschirms. Die Trefferprüfungszone ist bewusst größer als die gezeichneten Kreise: Die gesamte Bildschirmbreite wird in drei gleich große Spalten unterteilt, damit jeder Tipp im unteren Drittel korrekt erkannt wird.

```
Screen width (240 px)
┌──────────┬──────────┬──────────┐
│  x < 80  │ 80–159   │ x ≥ 160  │
│  BTN_1   │  BTN_2   │  BTN_3   │
│   (↑)    │   (↓)    │   (✓)    │
└──────────┴──────────┴──────────┘
  y ≥ BTN_HINT_BASE_Y only
```

`touch_hint_hit_test(x, y)` gibt `BTN_NONE` zurück, wenn `y < BTN_HINT_BASE_Y` ist (Berührungen oberhalb der Hinweisleiste werden von dieser Funktion ignoriert und an das Menü zurückgegeben, damit eine künftige Auswahl per Touch unterstützt werden kann).

---

### Snapshot-System — `ENABLE_SNAPSHOT` (optional)

Wenn mit `ENABLE_SNAPSHOT` kompiliert wird, speichert das Drücken der **BOOT-Taste (GPIO0)** zu jedem Zeitpunkt während der Ausführung einen unverarbeiteten Screenshot auf der SD-Karte.

```mermaid
flowchart TD
    POLL["snapshot_check()\nWird aus der Hauptschleife und innerhalb der Flash-Aktionen aufgerufen"] --> CHK{"GPIO0 == 0?"}
    CHK -->|Nein| DONE["return (nicht blockierend)"]
    CHK -->|Ja| DEB["50ms-Entprellung\nGPIO0 erneut prüfen"]
    DEB -->|losgelassen| DONE
    DEB -->|weiterhin 0| MOUNT["sdcard_mount()\nNächste snap###.raw finden\n(vorhandene Dateien beim ersten Aufruf scannen)"]
    MOUNT --> BEGIN["gfx_snapshot_begin('/sdcard/snap000.raw')\n• 8-Byte-Header schreiben: Breite + Höhe\n• Dateiinhalt mit Nullen vorfüllen"]
    BEGIN --> REDRAW["Bildschirm vollständig neu zeichnen\ns_snap_in_flash==false → draw_menu()\ns_snap_in_flash==true  → draw_flashing_screen()\n                         + draw_progress(s_flash_last_percent)"]
    REDRAW --> END["gfx_snapshot_end()\nfclose, s_snap_file = NULL"]
    END --> WAIT["Auf Freigabe von GPIO0 warten + 50 ms Entprellzeit"]
    WAIT --> DONE
```

Die Snapshot-Pipeline ist transparent: `gfx_flush()` spiegelt jeden SPI-Pixel-Write in die offene Snapshot-Datei über `snap_write()`, das für jede rechteckige Region (`x0,y0` → `x1,y1`) den richtigen Datei-Offset anspringt und RGB565-Pixel in nativer Endianness schreibt.

**Format der Rohdatei:**
- Bytes 0–3: Bildschirmbreite (little-endian `uint32_t`)
- Bytes 4–7: Bildschirmhöhe (little-endian `uint32_t`)
- Bytes 8+: RGB565-Pixel in Zeilenreihenfolge (native Endian), insgesamt `width × height × 2` Bytes

`boards/pibot_pendant_v1_0/Factory/tools/raw2png/snap2png.py` verwenden, um `.raw`-Dateien zur Inspektion in PNG zu konvertieren.

---

### Protokollierung — `factory_log.h`

Das Makro `FACTORY_LOGD` ist ein Schalter auf Compile-Zeit-Ebene, gesteuert über die CMake-Option `ENABLE_FACTORY_DEBUG_LOG`:

```c
#if FACTORY_LOG_LEVEL        // 1 when ENABLE_FACTORY_DEBUG_LOG=ON, 0 otherwise
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)  // Zero overhead in production
#endif
```

`factory_log_silence_sd_stack()` wird als **erste Anweisung** in `app_main()` aufgerufen. Sie schaltet acht interne ESP-IDF-Treiber-Tags zur Laufzeit stumm (`sdmmc`, `vfs_fat_sdmmc`, `sdmmc_periph`, `sdmmc_req`, `sdmmc_common`, `fatfs`, `sdspi`, `sd_diskio`), um zu verhindern, dass die vielen Log-Meldungen des SD-Stacks die serielle Ausgabe verunreinigen, insbesondere in Debug-Builds, in denen die Log-Obergrenze der sdkconfig auf INFO angehoben ist.

`ESP_LOGW` und `ESP_LOGE` werden **niemals gefiltert** — sie werden immer ausgegeben, unabhängig von `FACTORY_LOG_LEVEL`.

---

## Zusammenfassung des Datenflusses

```mermaid
flowchart LR
    subgraph Inputs
        BTN_HW["Physische Tasten\nBTN1 / BTN2 / BTN3\nGPIO, aktiv LOW"]
        ENC_HW["Drehgeber\nPCNT-Quadratur"]
        TCH_HW["Kapazitiver Touch\nFT6336U über I2C"]
        SD_HW["SD-Karte\nSPI + FAT VFS"]
        SNAP_BTN["GPIO0 (BOOT)\nSnapshot-Trigger"]
    end

    subgraph "Factory App Main (dieses Modul)"
        RESTORE["restore_otadata_from_backup()\nErste Aktion in app_main"]
        DISPATCH["dispatch_button()\nEinheitlicher Eingabe-Handler"]
        MENU_FSM["Menü-FSM\nmenu_move / menu_select\nexecute_selected_action"]
        OTA_FLASH["OTA-Flash-Aktionen\naction_sd_update()\naction_sd_update_res()"]
        RENDER["Rendering\ndraw_menu / draw_flashing_screen\ndraw_progress / draw_result"]
    end

    subgraph Outputs
        DISPLAY["ILI9341-Display\n240×320 RGB565 über SPI"]
        FLASH_OUT["SPI Flash\nOTA partitions\nui_resources partition\notadata sector"]
        BUZZER_OUT["Buzzer\nFeedback tone on touch"]
        SNAP_FILE["SD: snap###.raw\nScreenshot files"]
    end

    BTN_HW --> DISPATCH
    TCH_HW --> DISPATCH
    ENC_HW --> MENU_FSM
    DISPATCH --> MENU_FSM
    MENU_FSM --> OTA_FLASH
    MENU_FSM --> RENDER
    OTA_FLASH --> RENDER
    SD_HW --> OTA_FLASH
    RESTORE --> FLASH_OUT
    OTA_FLASH --> FLASH_OUT
    RENDER --> DISPLAY
    SNAP_BTN --> SNAP_FILE
    DISPATCH --> BUZZER_OUT
```

---

## Referenz der wichtigsten Konstanten

| Konstante | Wert | Zweck |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Flash-Adresse der aktiven OTA-Daten (Sektor 1) |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Adresse des Backup-Sektors im Bootloader |
| `BACKUP_MAGIC` | `0xAA55AA55` | Sentinel zur Prüfung, ob ein Backup vorhanden ist |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | Quelldatei für das Firmware-Update |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | Quelldatei für das Ressourcen-Update |
| `MENU_START_Y` | `83` | Y-Koordinate des ersten Menüpunkts |
| `MENU_ITEM_H` | `30` | Höhe eines Menüpunkts in Pixel |
| `STATUS_Y` | `SCREEN_HEIGHT − 25 − BTN_HINT_H` | Y-Position der Statusmeldung in der Fußzeile |
| `BTN_CIRCLE_R` | `20` | Radius der Kreise für die Button-Hinweise |
| `BTN_HINT_H` | `49` | Gesamthöhe der Button-Hinweis-Leiste in Pixel |
| `MENU_MAX_ITEMS` | `8` | Maximale Anzahl an Menüeinträgen |
| `BTN_HINT_CX1/CX2/CX3` | `45 / 120 / 195` | X-Mittelpunkte der Kreise für BTN1 / BTN2 / BTN3 |

---

## Erstellen und Flashen

Die Factory-App wird separat von der Haupt-Firmware erstellt. Die Flash-Werkzeuge befinden sich in [pibot_pendant_v1_0_factory_app_tools](pibot_pendant_v1_0_factory_app_tools.md).

```bash
# Build the factory app
idf.py -C boards/pibot_pendant_v1_0/Factory build

# Flash only factory partition + custom bootloader + partition table
python boards/pibot_pendant_v1_0/Factory/tools/flash_factory.py

# Flash everything (factory + main firmware + resources)
python boards/pibot_pendant_v1_0/Factory/tools/flash_all.py
```

**CMake-Feature-Flags** (gesetzt in `Factory/CMakeLists.txt`):

| Flag | Wirkung |
|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | Aktiviert die `FACTORY_LOGD` → `ESP_LOGI` Ausgabe (`FACTORY_LOG_LEVEL=1`) |
| `ENABLE_SNAPSHOT` | Kompiliert die GPIO0-Screenshot-Aufnahme über `snapshot_check()` ein |

---

## Designentscheidungen und Einschränkungen

| Entscheidung | Begründung |
|---|---|
| `restore_otadata_from_backup()` wird vor jeder Hardware-Initialisierung ausgeführt | Garantiert einen sicheren Abschaltzustand, auch wenn das Display nicht initialisiert werden kann |
| 1-KB-Stack-Puffer für Flash-Lese-/Schreib-Chunks | Keine Heap-Allokierung; sicher auch bei einem im Worst Case fragmentierten ESP32-Heap im Factory-Kontext |
| SD-Einträge sind immer sichtbar, unabhängig von der Dateiprüfung | Der Bediener kann eine SD-Karte einlegen, nachdem er die Recovery aufgerufen hat, ohne die Erkennung erneut auszuführen |
| Der Touch-Zielbereich ist die volle Spaltenbreite (80 px) und nicht der gezeichnete Kreis (40 px) | Einfacher genau zu treffen, auch unter Stress oder ohne präzise Fingerplatzierung |
| `button_wait_press(100ms)` mit nicht blockierendem Timeout | Hält das Encoder-Polling reaktionsfähig — ein längeres Blockieren würde Encoder-Ticks verwerfen |
| Quelldatei nach dem Flashen in `.ok` / `.bad` umbenennen | Erlaubt dem Bediener, eine bereits verwendete Update-Datei von einer neuen zu unterscheiden, ohne einen PC |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` ist erforderlich | Die Factory-App schreibt absichtlich in den Bereich vor der Partition; dies ist ein privilegiertes Recovery-Werkzeug |
| SD-Ausgaben zur Laufzeit über `factory_log_silence_sd_stack()` stummschalten | Debug-Builds heben die sdkconfig-Loggrenze auf INFO an, wodurch der SD-Stack wortreich wird — das Stummschalten hält die Factory-Log-Ausgabe auf die Recovery-Logik fokussiert |
