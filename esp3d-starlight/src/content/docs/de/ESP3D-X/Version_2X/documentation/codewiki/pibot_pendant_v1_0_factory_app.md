---
title: "pibot_pendant_v1_0_factory_app"
---

# pibot_pendant_v1_0_factory_app

## Übersicht

Die **PiBot Pendant v1.0 Factory App** ist eine eigenständige Wiederherstellungsfirmware, die von einer dedizierten `factory`-Flash-Partition startet und vollständig unabhängig von den OTA-Partitionen der Hauptanwendung ist. Sie stellt ein Wiederherstellungsmenü bereit, das sich per Touch und Tasten navigieren lässt und es den Benutzern ermöglicht:

- **Zu booten** in die OTA-Partitionen `app0` oder `app1`
- **Firmware flashen** von einer SD-Karte (`esp3dfw.bin`) auf eine OTA-Partition über die ESP-IDF-OTA-API
- **UI-Ressourcen zu flashen** von einer SD-Karte (`ui_resources.bin`) auf die Partition `ui_resources`
- **otadata wiederherzustellen** aus einem vom Bootloader geschriebenen Backup, sodass ein Abschalten während der Wiederherstellung immer zur zuvor aktiven OTA-Partition zurückkehrt

Dieses Modul ist bewusst minimal gehalten — es verwendet leichtgewichtige, eigenständige C-Treiber (kein LVGL, kein esp3d-Framework) und kommuniziert direkt mit der Hardware, um die Wiederherstellungspartition klein und zuverlässig zu halten.

> **Verwandte Module:**
> - [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) — der benutzerdefinierte Bootloader, der langes Halten der Wiederherstellungstaste erkennt, `otadata` sichert und löscht und zur Factory-App springt
> - [`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md) — das BSP der Hauptfirmware (auf LVGL basierend); es nutzt dieselbe Hardware, ist aber eine eigenständige Firmware mit vollem Funktionsumfang

---

## Architekturübersicht

```mermaid
flowchart TD
    BL["Benutzerdefinierter Bootloader\n(pibot_pendant_v1_0_bootloader)"]
    FA["Factory-App - app_main\npibot_pendant_v1_0_factory_app_main"]
    DISP["Display-Schicht\npibot_pendant_v1_0_factory_app_display"]
    INPUT["Eingabeschicht\npibot_pendant_v1_0_factory_app_input"]
    STOR["Speicherschicht\npibot_pendant_v1_0_factory_app_storage"]
    TOOLS["Python-Werkzeuge\npibot_pendant_v1_0_factory_app_tools"]

    BL -->|"BTN3 beim Booten gedrückt halten:\notadata sichern → springen"| FA
    FA --> DISP
    FA --> INPUT
    FA --> STOR
    TOOLS -.->|"Bereitstellung über esptool\n(Entwicklung / Produktion)"| FA
```

### Kontext des Partitions-Layouts

```mermaid
block-beta
    columns 1
    block:FLASH["ESP32 SPI-Flash (8 MB)"]:1
        BL2["Bootloader  0x0001000"]
        BK["otadata-Backup (Rohdaten)  0x000B000"]
        PT["Partitionstabelle  0x000C000"]
        OD["otadata  0x0010000"]
        NVS["nvs"]
        APP0["app0 (ota_0)  0x0020000"]
        APP1["app1 (ota_1)"]
        RES["ui_resources"]
        FS["flashfs"]
        FAC["factory  0x07A0000"]
    end
```

Die Partition `factory` befindet sich im 8-MB-Layout bei `0x7A0000`. Bei jedem Aufruf der Recovery führt der benutzerdefinierte Bootloader Folgendes aus:
1. Liest beide `otadata`-Einträge und sichert sie unverändert unter `0xB000` (einen rohen Sektor außerhalb aller Partitionen), versehen mit dem Magic Word `0xAA55AA55`
2. Löscht `otadata`, damit die ROM keine OTA-App lädt, bevor die Factory-App sie wiederherstellen kann
3. Springt zur Partition `factory`

Beim Start stellt `app_main` `otadata` **sofort aus dem Backup wieder her**, bevor irgendeine Hardware initialisiert wird, sodass ein Power-Cycle aus dem Recovery-Menü immer zur zuletzt bekannten intakten OTA-Partition zurückkehrt.

---

## Struktur der Submodule

```mermaid
graph LR
    subgraph pibot_pendant_v1_0_factory_app["Factory-App-Modul"]
        MAIN["Hauptanwendung\nmain.c\n─────────────────\nMenüsystem\nOTA-Flash-Aktionen\nOtadata-Wiederherstellung\nSnapshot-Aufnahme"]
        DISP["Display\ngfx.c · ili9341.c\n─────────────────\nILI9341-SPI-Treiber\nSoftware-GFX-Schicht\nSnapshot-Pipe"]
        INPUT["Eingabetreiber\nbuttons.c · encoder.c\ntouch.c\n─────────────────\nEntprellte Tasten\nPCNT-Encoder\nFT6336U I²C-Touch"]
        STOR["Speicher\nsdcard.c\n─────────────────\nSPI-SD-Ein-/Aushängen\nOTA-Partition schreiben"]
        TOOLS["Python-Tools\nflash_all.py · flash_factory.py\ngenerate_font.py · snap2png.py\n─────────────────\nFlashen · Fontgenerierung\nSnapshot-Konvertierung"]
    end

    MAIN --> DISP
    MAIN --> INPUT
    MAIN --> STOR
```

| Submodul | Quelldateien | Dokumentation |
|---|---|---|
| **Hauptanwendung** | `main.c`, `factory_log.h` | [pibot_pendant_v1_0_factory_app_main.md](pibot_pendant_v1_0_factory_app_main.md) |
| **Anzeige** | `gfx.c`, `ili9341.c` | [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md) |
| **Eingabetreiber** | `buttons.c`, `encoder.c`, `touch.c/h` | [pibot_pendant_v1_0_factory_app_input.md](pibot_pendant_v1_0_factory_app_input.md) |
| **Speicher** | `sdcard.c` | [pibot_pendant_v1_0_factory_app_storage.md](pibot_pendant_v1_0_factory_app_storage.md) |
| **Python-Tools** | `flash_all.py`, `flash_factory.py`, `generate_font.py`, `snap2png.py` | [pibot_pendant_v1_0_factory_app_tools.md](pibot_pendant_v1_0_factory_app_tools.md) |

---

## Ablauf des Anwendungsstarts

```mermaid
sequenceDiagram
    participant BL as Benutzerdefinierter Bootloader
    participant APP as app_main
    participant FLASH as ESP flashen
    participant DISP as ILI9341-Display
    participant SD as SD-Karte

    BL->>FLASH: Otadata lesen, Backup bei 0xB000 schreiben + Magic 0xAA55AA55
    BL->>FLASH: Otadata löschen (beide Sektoren)
    BL->>APP: Zur Factory-Partition springen

    APP->>APP: factory_log_silence_sd_stack()
    APP->>FLASH: restore_otadata_from_backup()
    note right of FLASH: Liest 0xB000, prüft Magic,<br/>stellt Einträge wieder her, löscht Backup
    APP->>DISP: ili9341_init() → Hintergrundbeleuchtung ein
    APP->>APP: gfx_init()
    APP->>APP: buttons_init()
    APP->>APP: encoder_init() [PCNT]
    APP->>APP: touch_init() [FT6336U I²C]
    APP->>APP: buzzer_init()
    APP->>SD: sdcard_mount() → FW- und RES-Dateien prüfen
    APP->>DISP: draw_menu()

    loop Haupt-Ereignisschleife
        APP->>APP: encoder_read() → menu_move()
        APP->>APP: button_wait_press(100ms) → dispatch_button()
        APP->>APP: touch_read() → touch_hint_hit_test() → dispatch_button()
    end
```

---

## Wiederherstellungsmenü

Das Menü wird beim Start dynamisch aufgebaut, abhängig von den erkannten Flash-Partitionen und dem Inhalt der SD-Karte:

| Menüpunkt | Wird angezeigt, wenn | Aktion |
|---|---|---|
| **Boot app0** | Immer | `esp_ota_set_boot_partition("app0")` → `esp_restart()` |
| **Boot app1** | Partition `app1` vorhanden | `esp_ota_set_boot_partition("app1")` → `esp_restart()` |
| **SD → app0** | Immer | `esp3dfw.bin` von der SD-Karte über die OTA-API nach `app0` flashen |
| **SD → app1** | Partition `app1` vorhanden | `esp3dfw.bin` von der SD-Karte über die OTA-API nach `app1` flashen |
| **SD → resources** | Immer | `ui_resources.bin` von der SD-Karte in die Partition `ui_resources` flashen |

### Navigationsmodell

```mermaid
flowchart LR
    BTN1["BTN1 ▲ Hoch"] --> MoveUp["menu_move(-1)"]
    BTN2["BTN2 ▼ Runter"] --> MoveDown["menu_move(+1)"]
    BTN3["BTN3 ✓ Auswählen"] --> Execute["execute_selected_action()"]
    ENC_CW["Encoder im Uhrzeigersinn"] --> MoveUp
    ENC_CCW["Encoder gegen den Uhrzeigersinn"] --> MoveDown
    TOUCH["Tippen auf die virtuelle Schaltflächenleiste"] --> HitTest["touch_hint_hit_test(x,y)"] --> Dispatch["dispatch_button(vbtn)"]
```

### Lebenszyklus der SD-Dateien

| SD-Datei | Zweck | Bei Erfolg | Bei Fehler |
|---|---|---|---|
| `esp3dfw.bin` | Firmware-Binary | Umbenannt → `esp3dfw.ok` | Umbenannt → `esp3dfw.bad` |
| `ui_resources.bin` | UI-Ressourcenpaket | Umbenannt → `ui_resources.ok` | Umbenannt → `ui_resources.bad` |

Das Umbenennen bietet eine klare Nachvollziehbarkeit: Nach einem erfolgreichen Flashen bleibt die Originaldatei mit der Erweiterung `.ok` erhalten, sodass das erneute Einlegen derselben SD-Karte nicht versehentlich ein weiteres Flashen auslöst.

---

## Wichtige Design-Entscheidungen

### Kein LVGL / Kein esp3d-Framework
Die Factory-App verwendet eine eigenständige Software-GFX-Schicht (`gfx.c`), die Pixelzeilen direkt über SPI-Polling an den ILI9341 schreibt. Dadurch bleibt die Factory-Partition klein und es gibt keine Abhängigkeit von der speicherintensiven LVGL-Task-Infrastruktur.

### Otadata-Backup-/Restore-Protokoll
Der Bootloader sichert `otadata` in einen rohen Flash-Sektor bei `0xB000` (zwischen dem Ende des Bootloaders und der Partitionstabelle, außerhalb aller Partitionseinträge) und versieht ihn mit dem Magic Word `0xAA55AA55`. Die Factory-App liest dieses Backup beim Start und stellt `otadata` wieder her, bevor sie etwas anderes tut. Zwei Invarianten werden beibehalten:
- **Abschalt-Sicherheit:** Ein Power-Cycle während der Wiederherstellung kehrt zur korrekten OTA-Partition zurück, da `otadata` in den ersten Zeilen von `app_main` wiederhergestellt wird
- **Einmalige Wiederherstellung:** Nach der Wiederherstellung wird der Backup-Sektor sofort gelöscht, damit ein anschließender Cold Boot in die Factory-App nicht zu einer doppelten Wiederherstellung führt

> ⚠️ `OTADATA_BACKUP_OFFSET` (`0xB000`) muss in beiden Dateien `main.c` und `hooks.c` **identisch** sein. Beim Portieren auf ein neues Board diesen Wert für die neue Bootloader-Größe neu berechnen und beide Dateien gemeinsam aktualisieren.

### Flash-Sicherheits-Flag
`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` muss in der Factory-`sdkconfig` gesetzt sein. Die Factory-App löscht den Backup-Sektor `0xB000` — eine Adresse unterhalb des ersten Partitionseintrags — was ESP-IDF standardmäßig ablehnt. Das ist beabsichtigt: Die Factory-App ist ein privilegiertes Wiederherstellungswerkzeug, das den Flash-Speicher direkt verwaltet.

### Snapshot-Aufnahme (`ENABLE_SNAPSHOT`)
Wenn mit `ENABLE_SNAPSHOT` kompiliert wird, erfasst das Drücken von GPIO0 (die physische BOOT-Taste) den aktuellen Bildschirmzustand in einer `.raw`-Datei auf der SD-Karte. Die `gfx.c`-Schicht schreibt alle Zeichenaufrufe gleichzeitig sowohl in das Display als auch in die offene Capture-Datei (Zeile für Zeile, während das Zeichnen geschieht), sodass sich Bildschirmzustände mitten im Flash-Vorgang erfassen lassen. Das begleitende Python-Tool `snap2png.py` konvertiert `.raw` → `.png` zur Überprüfung. Details zum Dateiformat siehe [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md).

### Firmware-Flashen in 1-KB-Chunks
Das Lesen und Schreiben des Flash-Speichers erfolgt in statischen Chunks von 1024 Bytes (`uint8_t buf[1024]`). Das begrenzt den Stack-Verbrauch, vermeidet das Erreichen der Grenzen für einzelne SPI-DMA-Übertragungen und ermöglicht eine schrittweise Fortschrittsanzeige.

---

## Referenz zur Pin-Belegung

Alle Pin-Zuweisungen sind in `hw_config.h` definiert (board-spezifisch, von jedem Treiber referenziert). Wichtige Zuweisungen für das PiBot Pendant v1.0:

| Signalgruppe | Pins | Treiber |
|---|---|---|
| TFT SPI (ILI9341) | `TFT_MOSI`, `TFT_CLK`, `TFT_CS`, `TFT_DC`, `TFT_LED` | `ili9341.c` |
| SD-Karten-SPI | `SD_MOSI`, `SD_MISO`, `SD_CLK`, `SD_CS` | `sdcard.c` |
| Drehgeber | `ENCODER_A_PIN`, `ENCODER_B_PIN` | `encoder.c` (PCNT) |
| Taster | `BUTTON_1_PIN`, `BUTTON_2_PIN`, `BUTTON_3_PIN` | `buttons.c` (active low, Pull-up) |
| Touch I²C | `TOUCH_SDA_PIN`, `TOUCH_SCL_PIN` | `touch.c` (FT6336U, Polling) |
| Summer | `BUZZER_PIN` | `buzzer.c` (Bit-Bang-Rechtecksignal) |
| Snapshot-Trigger | `GPIO_NUM_0` (BOOT-Taste) | `main.c` (nur `ENABLE_SNAPSHOT`) |

---

## Abhängigkeitsgraph der Komponenten

```mermaid
graph TD
    MAIN["main.c - app_main"]
    ILI["ili9341.c\nSPI-Anzeigetreiber"]
    GFX["gfx.c\nSoftware-GFX + Momentaufnahme"]
    BTN["buttons.c\nEntprellter GPIO"]
    ENC["encoder.c\nPCNT-Quadratur"]
    TCH["touch.c\nFT6336U I²C-Abfrage"]
    BUZ["buzzer.c\nBit-bang-Rechtecksignal"]
    SDC["sdcard.c\nSPI-VFS-FAT-Einbindung"]
    LOG["factory_log.h\nLog-Gate zur Kompilierzeit"]
    HW["hw_config.h\nPin-Definitionen"]

    MAIN --> GFX
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> TCH
    MAIN --> BUZ
    MAIN --> SDC
    MAIN --> LOG
    GFX --> ILI
    ILI --> HW
    BTN --> HW
    ENC --> HW
    TCH --> HW
    BUZ --> HW
    SDC --> HW
```

---

## Verwandte Dokumentation

- [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) — Eigene Bootloader-Hooks: `is_button_pressed`, `backup_and_erase_otadata`, `beep_confirm`
- [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) — BSP der Haupt-Firmware: LVGL, vollständiges Bedieneignis-System, Treiber-Stack für die Produktion
- [`docs/Factory/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/) — Design-Notizen zur Factory-Version und Details zum Partitionslayout
