---
title: "Factory — Aktionen für das SD-Flash-Update"
---

# Factory — Aktionen für das SD-Flash-Update

## Einführung

`factory_update_actions_sd_flash` ist das Sub-Modul der Factory-Wiederherstellungsanwendung,
das für **das Flashen von Firmware und UI-Ressourcen von einer SD-Karte in den internen
Flash-Speicher** zuständig ist. Es stellt drei Funktionen bereit, die den Kern des
SD-basierten Update-Pfads bilden:

| Funktion | Zweck |
|---|---|
| `probe_sd_files` | Nicht destruktiver SD-Scan — erkennt, welche Update-Dateien vorhanden sind |
| `action_sd_update` | Flashet `esp3dfw.bin` von der SD-Karte in eine benannte OTA-App-Partition |
| `action_sd_update_res` | Flashet `ui_resources.bin` von der SD-Karte in die Datenpartition `ui_resources` |

Diese Funktionen sind boardübergreifend: dieselbe Logik ist in der `Factory/main/main.c`
jedes Boards repliziert, wobei sich zwischen den Varianten nur die Einbindung des
Display-Treibers und einige boardspezifische Layout-Konstanten unterscheiden.

---

## Kontext in der Factory-Anwendung

Die Factory-Wiederherstellungsanwendung ist eine eigenständige ESP-IDF-Anwendung, die in
einer dedizierten `factory`-Partition abgelegt ist. Aufgerufen wird sie entweder über den
eigenen Bootloader (Boards mit physischem Recovery-Button) oder über den Software-Trigger
`[ESP444]FACTORY` der Haupt-Firmware. Siehe [factory_app_entry.md](factory_app_entry.md)
für den vollständigen Einstiegspunkt der Factory-Anwendung und
[factory_update_actions_otadata.md](factory_update_actions_otadata.md) für den
OTA-Daten-Wiederherstellungsschritt, der ausgeführt wird, bevor das Menü angezeigt wird.

```mermaid
graph TD
    subgraph "Factory-App"
        A[app_main] --> B[restore_otadata_from_backup]
        B --> C[draw_menu]
        C --> D{Benutzer wählt Aktion aus}
        D --> E[execute_selected_action]
        E --> F[action_boot_partition]
        E --> G["action_sd_update(label)"]
        E --> H[action_sd_update_res]
    end

    subgraph "factory_update_actions_sd_flash - dieses Modul"
        I[probe_sd_files]
        G
        H
    end

    C --> I
    G --> I
    H --> I

    style G fill:#1e3a5f,color:#cce5ff,stroke:#4a90d9
    style H fill:#1e3a5f,color:#cce5ff,stroke:#4a90d9
    style I fill:#1e3a5f,color:#cce5ff,stroke:#4a90d9
```

### Position des Moduls in der Factory-Hierarchie

```mermaid
graph TD
    FA["Factory_Application_&_Bootloader"]
    APP["factory_app / factory_app_core"]
    CORE["factory_core"]
    UA["factory_update_actions"]
    OTAD["factory_update_actions_otadata"]
    FLASH["factory_update_actions_sd_flash ◀ dieses Modul"]
    DISP["factory_update_actions_dispatch"]

    FA --> APP --> CORE --> UA
    UA --> OTAD
    UA --> FLASH
    UA --> DISP

    style FLASH fill:#1e3a5f,color:#cce5ff,stroke:#4a90d9
```

Geschwistermodule:

- [`factory_update_actions_otadata.md`](factory_update_actions_otadata.md) —
  stellt das OTA-Daten-Backup beim Start wieder her, damit ein Ausschalten aus
  dem Recovery-Modus zur richtigen Anwendungspartition zurückkehrt.
- [`factory_update_actions.md`](factory_update_actions.md) — Übersicht des
  übergeordneten Moduls, das alle drei Update-Action-Untermodule zusammenfasst.

---

## Komponentenübersicht

### `probe_sd_files`

Bindet die SD-Karte ein, versucht, jede erwartete Update-Datei zu öffnen, und
setzt die globalen Flags `sd_has_fw` / `sd_has_res`. Diese Flags werden von
`draw_sd_indicators()` (Teil von [factory_visual_feedback](factory_menu_system.md)
) gelesen, um die Beschriftungen "FW" und "RES" im Menükopf anzuzeigen oder
auszublenden.

```mermaid
flowchart LR
    A([probe_sd_files]) --> B{sdcard_mount}
    B -- Fehler --> Z([return - Flags bleiben false])
    B -- ok --> C{fopen esp3dfw.bin}
    C -- gefunden --> D[sd_has_fw = true\nfclose]
    C -- nicht gefunden --> E[sd_has_fw = false]
    D --> F{fopen ui_resources.bin}
    E --> F
    F -- gefunden --> G[sd_has_res = true\nfclose]
    F -- nicht gefunden --> H[sd_has_res = false]
    G --> I([sdcard_unmount])
    H --> I
```

**Aufrufstellen:**
- `app_main` — einmal während der Initialisierung aufgerufen, vor dem ersten
  `draw_menu`.
- `action_sd_update` (Fehlerpfad) — nach einem fehlgeschlagenen Flash-Versuch
  aufgerufen, damit das neu gezeichnete Menü den aktuellen SD-Zustand
  widerspiegelt (die Umbenennung in `.bad` hat die ursprüngliche `.bin`
  entfernt).
- `action_sd_update_res` (Fehlerpfad) — gleicher Grund.

---

### `action_sd_update`

Flashet eine Firmware-Binärdatei von der SD-Karte in eine benannte
OTA-Anwendungspartition mithilfe der ESP-IDF OTA API. Das Label der
Zielpartition wird vom Aufrufer übergeben (`"app0"` oder `"app1"`), sodass
dieselbe Funktion beide Menüeinträge bedient.

#### Firmware-Flashen — Erfolgsfall

```mermaid
sequenceDiagram
    participant M as Menü-Dispatch
    participant U as action_sd_update
    participant SD as SD-Karte
    participant OTA as ESP-IDF OTA API
    participant DISP as Anzeige (visual_feedback)
    participant SNAP as Snapshot (ENABLE_SNAPSHOT)

    M->>U: action_sd_update("app0")
    U->>OTA: esp_partition_find_first(APP, label)
    OTA-->>U: update_part
    U->>SD: sdcard_mount()
    SD-->>U: ESP_OK
    U->>SD: fopen("/sdcard/esp3dfw.bin")
    SD-->>U: fw_file
    U->>SD: fseek/ftell - fw_size abrufen
    U->>DISP: draw_flashing_screen()
    U->>SNAP: snapshot_check()
    U->>OTA: esp_ota_begin(update_part, fw_size)
    OTA-->>U: ota_handle

    loop Jeder 1024-Byte-Block, bis geschrieben == fw_size
        U->>SD: fread(buf, 1, 1024, fw_file)
        SD-->>U: read_len Bytes
        U->>OTA: esp_ota_write(ota_handle, buf, read_len)
        U->>DISP: draw_progress(percent) [bei Änderung des Prozentwerts]
        U->>SNAP: snapshot_check()
    end

    U->>SD: fclose(fw_file)
    U->>OTA: esp_ota_end(ota_handle)
    U->>OTA: esp_ota_set_boot_partition(update_part)
    U->>DISP: draw_result(true, "Erfolg! Neustart ...")
    U->>SNAP: snapshot_check()
    U->>SD: esp3dfw.bin → esp3dfw.ok umbenennen
    U->>SD: sdcard_unmount()
    U->>OTA: esp_restart()
```

#### Firmware-Flashen — Fehlerpfade

```mermaid
flowchart TD
    A([action_sd_update]) --> B{Partition gefunden?}
    B -- Nein --> ERR1[show_status\nPartition nicht gefunden!]
    B -- Ja --> C{sdcard_mount OK?}
    C -- Nein --> ERR2[show_status\nKeine SD-Karte!]
    C -- Ja --> D{fopen esp3dfw.bin OK?}
    D -- Nein --> ERR3[show_status\nKeine esp3dfw.bin auf der SD-Karte!]
    D -- Ja --> E{0 < fw_size ≤ Teilgröße?}
    E -- Nein --> ERR4[show_status\nUngültige Firmware-Größe!]
    E -- Ja --> F{esp_ota_begin OK?}
    F -- Nein --> ERR5[show_status\nOTA-Start fehlgeschlagen!]
    F -- Ja --> G[Chunk-Schleife]
    G --> H{Alle Chunks geschrieben?}
    H -- Lesefehler --> FAIL
    H -- Schreibfehler --> FAIL
    H -- Ja --> I{esp_ota_end OK?}
    I -- Nein --> FAIL
    I -- Ja --> J{set_boot_partition OK?}
    J -- Nein --> FAIL
    J -- Ja --> K["rename → .ok\nesp_restart()"]

    FAIL[ok = false] --> L[esp_ota_abort\ndraw_result false]
    L --> N["rename → .bad\nsdcard_unmount"]
    N --> O[probe_sd_files]
    O --> P[draw_menu]

    ERR1 & ERR2 & ERR3 & ERR4 & ERR5 --> Q([return])
```

---

### `action_sd_update_res`

Flashet eine Binärdatei für UI-Ressourcen von der SD-Karte in die DATA-Partition
`ui_resources`. Dieser Pfad verwendet die rohe Partitions-API
(`esp_partition_erase_range` + `esp_partition_write`), weil `ui_resources` eine
DATA-Partition ist, keine OTA-App-Partition, und keine OTA-Integritätsmetadaten
besitzt.

#### Ressourcen-Flashen — Erfolgspfad

```mermaid
sequenceDiagram
    participant M as Menü-Dispatch
    participant U as action_sd_update_res
    participant SD as SD-Karte
    participant PART as ESP-IDF Partition API
    participant DISP as Anzeige (visual_feedback)
    participant SNAP as Snapshot (ENABLE_SNAPSHOT)

    M->>U: action_sd_update_res()
    U->>PART: esp_partition_find_first(DATA, "ui_resources")
    PART-->>U: res_part
    U->>SD: sdcard_mount()
    SD-->>U: ESP_OK
    U->>SD: fopen("/sdcard/ui_resources.bin")
    SD-->>U: res_file
    U->>SD: fread(bin_hdr, 16) - Build-Header lesen
    Note over U: Magic 'ESP3' prüfen + Variantenzeichenkette protokollieren<br/>(nur Warnung, bricht bei Abweichung nicht ab)
    U->>SD: fseek(0, SEEK_END) / ftell - res_size ermitteln
    U->>DISP: draw_flashing_screen()
    U->>SNAP: snapshot_check()
    U->>PART: esp_partition_erase_range(res_part, 0, res_part->size)

    loop Jeder 1024-Byte-Chunk, bis written == res_size
        U->>SD: fread(buf, 1, 1024, res_file)
        SD-->>U: read_len Byte
        U->>PART: esp_partition_write(res_part, offset, buf, read_len)
        U->>DISP: draw_progress(percent) [bei Änderung des Prozentwerts]
        U->>SNAP: snapshot_check()
    end

    U->>SD: fclose(res_file)
    U->>DISP: draw_result(ok, "Done! Rebooting...")
    U->>SNAP: snapshot_check()
    U->>SD: ui_resources.bin → ui_resources.ok umbenennen
    U->>SD: sdcard_unmount()
    U->>PART: esp_restart()
```

---

## SD-Dateiprotokoll

Das Modul definiert ein deterministisches Umbenennungsprotokoll, das als
dauerhafter Ergebnismarker dient und jeden anschließenden Neustart übersteht:

```mermaid
stateDiagram-v2
    [*] --> Present : Datei auf SD-Karte platziert

    state "esp3dfw.bin vorhanden" as Present
    state "Flashen läuft" as InProgress
    state "esp3dfw.ok - Erfolg" as OK
    state "esp3dfw.bad - Fehler" as BAD

    Present --> InProgress : action_sd_update aufgerufen
    InProgress --> OK : Flashen erfolgreich\n.bin → .ok umbenennen
    InProgress --> BAD : Flashen fehlgeschlagen\n.bin → .bad umbenennen

    OK --> Present : Benutzer benennt .ok → .bin um\n(manueller erneuter Versuch)
    BAD --> Present : Benutzer benennt .bad → .bin um\n(manueller erneuter Versuch)
```

Der identische Zustandsautomat gilt für `ui_resources.bin / .ok / .bad`.

### Definierte Dateinamen

```c
#define FW_FILENAME      "/sdcard/esp3dfw.bin"
#define FW_OK_FILENAME   "/sdcard/esp3dfw.ok"
#define FW_BAD_FILENAME  "/sdcard/esp3dfw.bad"

#define RES_FILENAME     "/sdcard/ui_resources.bin"
#define RES_OK_FILENAME  "/sdcard/ui_resources.ok"
#define RES_BAD_FILENAME "/sdcard/ui_resources.bad"
```

### Begründung des Protokolls

| Eigenschaft | Vorteil |
|---|---|
| **Sicherheit beim erneuten Start** | Nach einem Neustart zurück in die Factory-App fehlt die `.bin`-Datei, sodass kein automatisches erneutes Flashen stattfindet |
| **Auswertung im Nachhinein** | Ein Techniker kann die SD-Karte prüfen, um das Ergebnis des letzten Flashens ohne UART-Logs zu ermitteln |
| **Manueller erneuter Versuch** | Das Umbenennen von `.bad` → `.bin` auf einem Host-Rechner reiht einen erneuten Versuch in die Warteschlange ein, ohne die Originalbinärdatei erneut zu kopieren |

---

## Validierung des Build-Headers (nur Ressourcen)

`action_sd_update_res` liest die ersten 16 Bytes von `ui_resources.bin`, bevor
irgendein Löschen erfolgt:

```
Offset  Size  Content
0       4     Magic bytes: 'E' 'S' 'P' '3'
4       12    Variant string (null-padded, e.g. "fluidnc_ser")
```

Die Variantenzeichenfolge (geschrieben von `generate_resources.py`, seit dem
Header eingeführt wurde) kodiert die Kombination aus Firmware-Typ und
Transport. Eine Abweichung zwischen der Binärvariante und der Konfiguration des
Ziel-Boards wird als Warnung protokolliert, bricht das Flashen aber **nicht** ab
— so bleibt die Kompatibilität mit älteren Binärdateien erhalten, die vor dem
Header entstanden sind.

> Siehe [`ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md), um die
> vollständige Spezifikation des Binärformats und die `generate_resources.py`-Pipeline
> zu sehen.

---

## Wichtige Designentscheidungen

### Fester 1024-Byte-Stack-Puffer — keine Heap-Allokierung

```c
uint8_t buf[1024];
```

Beide Flash-Funktionen verwenden einen festen, auf dem Stack allokierten Chunk-Puffer mit 1024 Bytes.
Das ist absichtlich so:

- Die Recovery-App ab Werk läuft ohne LVGL-, WiFi- oder BT-Stacks — der Heap ist
  größer als in der Produktions-Firmware, aber weiterhin begrenzt und nach dem
  SD-Mount möglicherweise fragmentiert.
- Ein `malloc`-Fehler mitten im Flashen würde die Partition in einem halb
  geschriebenen Zustand hinterlassen, ohne einen ordnungsgemäßen
  Wiederherstellungsweg.
- 1024 Bytes liegen innerhalb des projektspezifischen sicheren Grenzwerts für
  Stack-Puffer (siehe
  [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)).

### OTA-API vs. Roher Partitions-Schreibzugriff

| Zielpartition | Verwendete API | Grund |
|---|---|---|
| `app0` / `app1` | `esp_ota_begin` / `esp_ota_write` / `esp_ota_end` | App-Partitionen benötigen OTA-Integritätsmetadaten für das Rollback-Tracking von ESP-IDF |
| `ui_resources` | `esp_partition_erase_range` + `esp_partition_write` | DATA-Partition — keine OTA-Metadaten, der rohe Schreibzugriff ist korrekt und einfacher |

### Snapshot-Integration

Bei der Kompilierung mit `ENABLE_SNAPSHOT` rufen beide Flash-Funktionen
`snapshot_check()` an drei Stellen auf:

1. Unmittelbar nach `draw_flashing_screen()` — erfasst den anfänglichen
   Bildschirmzustand.
2. Innerhalb der Chunk-Schleife, einmal pro Änderung des Prozentwerts
   (`s_flash_last_percent` speichert den letzten Wert, damit ein vollständiges
   Neuzeichnen nach einem Snapshot konsistent mit dem tatsächlichen Fortschritt
   zum Zeitpunkt des Snapshots ist).
3. Nach `draw_result()` — erfasst den finalen Bildschirm bei Erfolg oder Fehler.

Das Flag `s_snap_in_flash` teilt dem Snapshot-Subsystem mit, welches Bildschirm-Layout
während einer Aufnahme neu gezeichnet werden soll (`draw_flashing_screen` + `draw_progress`
gegenüber `draw_menu`).

> Siehe [factory_snapshot.md](factory_snapshot.md) für den vollständigen
> Snapshot-Mechanismus.

---

## Abhängigkeiten

```mermaid
graph LR
    subgraph THIS["factory_update_actions_sd_flash"]
        PSF[probe_sd_files]
        ASU[action_sd_update]
        ASUR[action_sd_update_res]
    end

    subgraph SDMOD["factory_sdcard"]
        MOUNT[sdcard_mount]
        UMOUNT[sdcard_unmount]
    end

    subgraph VF["factory_visual_feedback"]
        DFS[draw_flashing_screen]
        DP[draw_progress]
        DR[draw_result]
        DM[draw_menu]
        SS[show_status]
    end

    subgraph SNAP["factory_snapshot (ENABLE_SNAPSHOT)"]
        SC[snapshot_check]
    end

    subgraph IDF["ESP-IDF"]
        OTAAPI["esp_ota_begin / write / end / abort\nesp_ota_set_boot_partition"]
        PAPI["esp_partition_find_first\nesp_partition_erase_range\nesp_partition_write"]
        SYS["esp_restart\nesp_get_free_heap_size"]
    end

    PSF --> MOUNT & UMOUNT
    ASU --> MOUNT & UMOUNT & DFS & DP & DR & DM & SS & SC & OTAAPI & PAPI & SYS
    ASUR --> MOUNT & UMOUNT & DFS & DP & DR & DM & SS & SC & PAPI & SYS
```

---

## Boardspezifische Hinweise

Die drei Funktionen sind über alle Boards hinweg **in ihrer Logik identisch**. Board-Unterschiede
beschränken sich auf:

- Den `#include` des Display-Treibers (`st7796.h`, `st7262.h`, `ili9341.h` usw.)
- Layout-Konstanten (`MENU_START_Y`, `FONT_WIDTH`, `BTN_CIRCLE_R` usw.), die nur die Helfer für
  das visuelle Feedback steuern, nicht die Flash-Logik.

Eine board-spezifische Vorbedingung existiert außerhalb dieses Moduls: Auf
**`esp32s3_8048_touch_lcd_7`** muss der IO-Expander CH422G initialisiert und seine SD_CS-Leitung
(`EXIO3`) aktiviert werden, **bevor** `sdcard_mount()` aufgerufen wird. Dies wird in `app_main`
über `io_ch422g_configure()` erledigt, das ausgeführt wird, nachdem `touch_init()` den
gemeinsamen I2C-Bus hochgefahren hat. Die Funktionen in diesem Modul rufen `sdcard_mount()`
direkt auf und setzen voraus, dass diese Initialisierung bereits erfolgt ist.

### Unterstützte Boards

| Board | Firmware-Flash | Ressourcen-Flash |
|---|---|---|
| `esp32_3248s035c` | ✓ | ✓ |
| `esp32_3248s035r` | ✓ | ✓ |
| `esp32s3_4827s043c` | ✓ | ✓ |
| `esp32s3_8048_touch_lcd_7` | ✓ | ✓ |
| `esp32s3_8048s043c` | ✓ | ✓ |
| `esp32s3_8048s050c` | ✓ | ✓ |
| `esp32s3_8048s070c` | ✓ | ✓ |
| `esp32s3_bzm_tft35_gt911` | ✓ | ✓ |
| `esp32s3_hmi43v3` | ✓ | ✓ |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ✓ |
| `pibot_pendant_v1_0` | ✓ | ✓ |

---

## Sicherheitsbeschränkungen beim Flashen

### Erlaubnis für gefährliche Schreibvorgänge

Die `sdkconfig` der Factory muss `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` setzen.
`action_sd_update_res` ruft `esp_partition_erase_range` auf, was möglicherweise Flash-Adressen
betreffen kann, die von der Standard-Richtlinie `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS` von
ESP-IDF abgelehnt würden. Dies ist absichtlich — die Factory-App ist ein privilegiertes
Wiederherstellungswerkzeug mit expliziter Befugnis zur Flash-Verwaltung.

### `OTADATA_BACKUP_OFFSET` und Partitions-Grenzen

Der OTA-Daten-Backup-Sektor (geschrieben von `esp444.cpp` der Haupt-Firmware) liegt in dem
Bereich unterhalb der Partitionstabelle. Der Firmware-Flash-Pfad darf diesen Bereich nicht
überschneiden. `OTADATA_BACKUP_OFFSET` (0xB000) und `OTADATA_OFFSET` (0x10000) sind so definiert,
dass sie deutlich unterhalb der ersten Anwendungspartition liegen, und werden zwischen dieser
Factory-App und der Haupt-Firmware synchron gehalten. Beim Portieren auf ein neues Board sollte
überprüft werden, ob beide Werte für das Ziel-Flash-Layout noch gültig sind.

### Protokollierung während des Flashens

Das Factory-Logging verwendet das Makro `FACTORY_LOGD` aus `factory_log.h`. Der SD-Stack
(FatFS/SDMMC) wird über `factory_log_silence_sd_stack()` stummgeschaltet, das in `app_main`
aufgerufen wird, um das UART-Rauschen während der Anzeige des Flash-Fortschritts zu reduzieren.
Debug-Heap-Werte werden beim Einstieg ins Flashen und nach dem SD-Mount über
`esp_get_free_heap_size()` zu Diagnosezwecken protokolliert.

> Siehe [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) für die allgemeine
> Logging-Konvention. `FACTORY_LOGD` ist eine bare-C-Anpassung des gleichen Musters, das in der
> Haupt-Firmware verwendet wird.

---

## Verwandte Dokumentation

| Dokument | Thema |
|---|---|
| [factory_app_entry.md](factory_app_entry.md) | Einstiegspunkt der Factory-App (`app_main`) — Hardware-Initialisierung und Menü-Bootstrap |
| [factory_update_actions.md](factory_update_actions.md) | Übermodul — alle Update-Aktionen zusammen |
| [factory_update_actions_otadata.md](factory_update_actions_otadata.md) | Wiederherstellung des OTA-Daten-Backups vor dem Menü |
| [factory_menu_system.md](factory_menu_system.md) | Zeichnung des Menüs, Navigation, SD-Anzeigen |
| [factory_sdcard.md](factory_sdcard.md) | Implementierung des Ein- und Aushängens der SD-Karte |
| [factory_snapshot.md](factory_snapshot.md) | Bildschirm-Snapshot-Aufnahme auf SD (Debug-Funktion) |
| [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | Binärformat von `ui_resources` und Build-Pipeline |
| [guides/tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | Host-seitige Flash-Helfer (`flash_factory.py`, `flash_all.py`) |
| [guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Heap- und Fragmentierungsbeschränkungen |
