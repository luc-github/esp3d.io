---
title: "PiBot Pendant v1.0 — Eigener Bootloader"
---

# PiBot Pendant v1.0 — Eigener Bootloader

## Übersicht

Das Modul `pibot_pendant_v1_0_bootloader` implementiert **benutzerdefinierte ESP-IDF-Bootloader-Hooks** für die Hardware des PiBot CNC Pendant v1.0. Seine einzige Aufgabe besteht darin, eine **hardwaregesteuerte Wiederherstellung ab Werk** ohne Host-PC und ohne serielle Verbindung zu ermöglichen.

Wenn das Gerät mit **gedrückter Taste BTN3 (GPIO17)** eingeschaltet wird, fängt der Bootloader die Boot-Sequenz ab, sichert die aktuellen OTA-Routing-Daten in einem reservierten Flash-Sektor, löscht die aktiven OTA-Daten, damit der ESP-IDF-Bootloader beim nächsten Boot die Werkspartition auswählt, und führt anschließend einen Software-Reset durch. Sobald der Benutzer die Taste wieder loslässt, bootet das Gerät direkt in die [Werk-App](pibot_pendant_v1_0_factory_app.md), welche die OTA-Routing-Daten aus dem Backup wiederherstellt — dadurch kehrt ein anschließender Netzschaltvorgang zu jener OTA-Partition zurück, die vor der Wiederherstellung aktiv war.

Dieses Modul arbeitet **bevor FreeRTOS startet** und verwendet daher nur Primitiven auf ROM-Ebene (`esp_rom_*`, `gpio_ll_*`). Keine IDF-Treiber, kein LVGL, kein Heap.

---

## Quellstruktur des Moduls

```
boards/pibot_pendant_v1_0/Factory/
├── bootloader_components/
│   └── custom_bootloader/
│       └── hooks.c          ← ESP-IDF v5 component integration path
└── custom_bootloader/
    └── hooks.c              ← Legacy integration path (identical logic)
```

Beide Dateien implementieren genau dieselbe Logik. Der Pfad **`bootloader_components/`** ist die aktuelle, von ESP-IDF 5.x empfohlene Einbindungsmethode (neben dem Hauptprojekt als Komponente abgelegt). Der Pfad **`custom_bootloader/`** ist die ältere Methode. Beide werden beibehalten, um unterschiedliche Build-Konfigurationen zu unterstützen.

---

## Architektur

### Position in der Boot-Sequenz

```
Power-on / Reset
      │
      ▼
ESP32 ROM Bootloader
      │
      ▼
Custom Bootloader binary @ 0x1000
      ├── bootloader_before_init()   [reserved / no-op]
      │
      ├── IDF Bootloader Init (flash, clock, etc.)
      │
      └── bootloader_after_init()    ← custom hook fires here
            │
            ├── BTN3 not held ──► IDF Partition Selection via otadata
            │                           │
            │                           ├── otadata valid ──► OTA App Partition (main firmware)
            │                           └── otadata erased ──► Factory Partition
            │
            └── BTN3 held ──► Recovery Sequence
                                    │
                                    └── Software Reset ──► (loop back to bootloader)
                                                                 │
                                                                 └── Factory Partition
                                                                       │
                                                                       └── Factory App restores otadata backup
```

### Beziehungen zwischen den Komponenten

```
┌─────────────────────────────────────────────────────────┐
│              Bootloader Space (before FreeRTOS)         │
│                                                         │
│  hooks.c                                                │
│  bootloader_after_init()                                │
│       │                                                 │
│       ├── is_button_pressed()  ← GPIO17 (BTN3)         │
│       ├── buzzer_tone / beep_* ← GPIO26 (Buzzer)       │
│       └── backup_and_erase_otadata()                    │
│                 │                                       │
└─────────────────┼───────────────────────────────────────┘
                  │  ROM SPI flash ops
                  ▼
┌──────────────────────────────────────────────────┐
│                SPI Flash Layout                  │
│                                                  │
│  otadata       @ 0x10000  (2 × 4 KB sectors)    │
│  Backup sector @ 0xB000   (4 KB — copy + magic) │
│  Partition table @ 0xC000                        │
└──────────────────────┬───────────────────────────┘
                       │
                       ▼  (after reset → factory boots)
┌──────────────────────────────────────────────────┐
│            Factory App (app_main)                │
│  restore_otadata_from_backup()                   │
│    reads magic from 0xB000                       │
│    restores otadata @ 0x10000                    │
│    erases backup sector                          │
└──────────────────────────────────────────────────┘
```

---

## Layout des Flash-Speichers

Der Bootloader und sein Sicherungssektor müssen sorgfältig platziert werden, um Überschneidungen mit der Partitionstabelle oder einer Datenpartition zu vermeiden. Die Einschränkungen sind in `hooks.c` direkt im Code dokumentiert und unten zusammengefasst.

```
Address         Contents
────────────────────────────────────────────────────────────
0x1000          Bootloader start
0x1000–0x5980   Bootloader binary (~18 KB, 0x4980 bytes)
0x6000–0xAFFF   Free gap (no content, all 0xFF)
0xB000          ◄── OTA data BACKUP sector (4 KB)
                    [0x000] otadata entry 1 copy  (32 B)
                    [0x020] otadata entry 2 copy  (32 B)
                    [0x040] magic 0xAA55AA55      ( 4 B)
                    [0x044–0xFFF] 0xFF (erased)
0xC000          Partition table
0xD000          NVS (first data partition)
  ...
0x10000         otadata  (2 × 4 KB = 8 KB, 2 sectors)
0x12000         factory partition
  ...           OTA_0 / OTA_1 partitions
```

### Beschränkungen des Backup-Sektors

| Beschränkung | Wert / Begründung |
|---|---|
| **Mindestadresse** | `≥ 0x6000` — muss nach dem Ende der Bootloader-Binärdatei liegen (~0x5980) |
| **Maximaladresse** | `≤ 0xB000` — muss vor der Partitionstabelle bei 0xC000 liegen (Backup + 4 KB ≤ 0xC000) |
| **Ausrichtung** | Muss 4 KB-ausgerichtet sein (Grenze des Flash-Sektors) |
| **Außerhalb von Partitionen** | `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS` von ESP-IDF (Standard) bricht Schreibvorgänge auf Adressen bekannter Partitionen ab. 0xB000 liegt vor NVS bei 0xD000, therefore ist es sicher. |
| **Gewählter Offset** | **0xB000** (erfüllt alle Beschränkungen für das 8-MB-Layout von pibot_pendant_v1_0) |

> ⚠️ **Warnung beim Portieren**: Bei der Anpassung an ein anderes Board muss `OTADATA_BACKUP_OFFSET` anhand der tatsächlichen Größe der Bootloader-Binärdatei und `CONFIG_PARTITION_TABLE_OFFSET` neu berechnet werden. **Derselbe Wert muss identisch definiert sein** in `hooks.c` (Bootloader) und `main.c` (Factory-App).

> ⚠️ **Anforderung an die SDK-Konfiguration**: Die sdkconfig der Factory-App **muss** `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` setzen, damit `esp_flash_erase_region()` den Backup-Sektor löschen kann (der unterhalb der ersten Partition liegt). Siehe `sdkconfig.8mb` und `docs/Factory/factory_app_technical_doc.md`.

---

## Wiederherstellungsablauf (detaillierter Ablauf)

```
[Power-on, BTN3 held]

bootloader_after_init()
  │
  ├── Configure GPIO26 output (buzzer)
  ├── Configure GPIO17 input + pull-up (BTN3)
  ├── wait 100 ms  (pull-up stabilise)
  │
  ├── is_button_pressed(GPIO17)?  ← 5 samples over 25 ms, need ≥ 3 LOW
  │       │
  │       └── NO → return   (normal boot, nothing modified)
  │
  ├── beep_short()           2700 Hz, 100 ms
  │
  ├── Poll every 10 ms, max 5 s:
  │       is_button_pressed(GPIO17)?
  │           YES → keep waiting
  │           NO  → proceed
  │
  ├── Held > 5 s? → HOOK_LOGW, return  (abort, normal boot)
  │
  ├── wait 100 ms
  │
  ├── backup_and_erase_otadata()
  │       ├── Read otadata sector 1 @ 0x10000  (32 B)
  │       ├── Read otadata sector 2 @ 0x11000  (32 B)
  │       ├── Erase backup sector   @ 0xB000
  │       ├── Write backup sector   @ 0xB000   (entry1 + entry2 + magic)
  │       ├── Erase otadata sector 1 @ 0x10000
  │       └── Erase otadata sector 2 @ 0x11000
  │
  ├── beep_confirm()          2700 Hz 150 ms + 100 ms silence + 3200 Hz 150 ms
  ├── wait 200 ms
  └── esp_rom_software_reset_system()

[Second boot — otadata all 0xFF]

bootloader selects factory partition
  │
  └── Factory App (app_main)
        ├── Read magic @ 0xB040 → 0xAA55AA55 (valid backup)
        ├── Restore otadata entry1 → 0x10000
        ├── Restore otadata entry2 → 0x11000
        └── Erase backup sector @ 0xB000  (invalidate)

[Normal factory UI — user can power off safely]
[Next power cycle → OTA partition restored]
```

---

## API-Referenz

Alle Funktionen sind `static` (modulintern), außer den drei ESP-IDF-Hook-Einstiegspunkten. Es wird keine Header-Datei veröffentlicht; die Hooks werden vom IDF-Bootloader-Framework anhand der Namenskonvention aufgerufen.

### Einstiegspunkte der Bootloader-Hooks

#### `void bootloader_hooks_include(void)`

**Zweck**: Vom Linker sichtbares Symbol, das vom ESP-IDF-Mechanismus für benutzerdefinierte Bootloader-Hooks benötigt wird. Der Aufruf dieser Funktion erzwingt, dass der Linker die Hook-Objektdatei einbindet. Enthält keine Logik.

---

#### `void bootloader_before_init(void)`

**Zweck**: Wird vom IDF-Bootloader-Framework **vor** der Hardware-Initialisierung aufgerufen. Derzeit für die zukünftige Verwendung reserviert (leerer Rumpf).

**Zeitpunkt**: Vor der Initialisierung von Taktung, Flash-Speicher oder GPIO.

---

#### `void bootloader_after_init(void)`

**Zweck**: Haupt-Hook-Einstiegspunkt. Wird **nachdem** der IDF-Bootloader seine eigene Hardware-Initialisierung abgeschlossen hat, aufgerufen. Implementiert die vollständige Logik zur Auslösung der Wiederherstellung.

**Ablauf**:
1. GPIO26 als Ausgang aktivieren (Buzzer).
2. GPIO17 als Eingang mit Pull-up aktivieren (BTN3).
3. 100 ms warten, damit sich der Pull-up stabilisiert.
4. GPIO17 abtasten; wenn nicht gedrückt → sofort zurückkehren (normaler Boot).
5. Wenn gedrückt → `beep_short()`, auf das Loslassen warten (max. 5 s).
6. Wenn länger als 5 s gehalten → `HOOK_LOGW`, Abbruch → Rückkehr (normaler Boot).
7. `backup_and_erase_otadata()` → `beep_confirm()` → Software-Reset.

**Einschränkungen**: Darf keine IDF-Treiber-API, FreeRTOS, Heap-Allokierung oder LVGL verwenden. Verwendet nur die Primitiven `esp_rom_*` und `gpio_ll_*`.

---

### Interne Funktionen

#### `static bool is_button_pressed(gpio_num_t pin)`

**Zweck**: Entprelltes Auslesen des Buttons. Tastet den GPIO 5-mal innerhalb von 25 ms ab und gibt `true` zurück, wenn ≥ 3 Abtastungen LOW ergeben (Tasten mit aktivem Pegel niedrig, Pull-up aktiviert).

| Parameter | Beschreibung |
|---|---|
| `pin` | GPIO-Nummer, die abgetastet werden soll |

**Rückgabe**: `true`, wenn der Button als gedrückt gilt (Mehrheitsentscheidung).

**Warum Debouncing auf ROM-Ebene**: In der Bootloader-Phase steht weder ein Interrupt noch ein Hardwarefilter zur Verfügung. Die Mehrheitsentscheidung über 5 Abtastungen innerhalb von 25 ms beseitigt Kontaktprellung und kurze Störimpulse, ohne dass ein Timer-Peripheriegerät erforderlich ist.

---

#### `static void backup_and_erase_otadata(void)`

**Zweck**: Liest beide otadata-Sektoren aus dem Flash-Speicher, schreibt sie zusammen mit einem Magic-Marker in den Sicherungssektor bei `OTADATA_BACKUP_OFFSET` und löscht anschließend die aktiven otadata-Sektoren. Nach der Rückkehr dieser Funktion findet der IDF-Bootloader (beim nächsten Reset) leeres otadata und greift auf die Factory-Partition zurück.

**Flash-Operationen** (alle über `esp_rom_spiflash_*`):

| Schritt | Operation | Adresse |
|---|---|---|
| 1 | otadata-Eintrag 1 lesen (32 B) | `0x10000` |
| 2 | otadata-Eintrag 2 lesen (32 B) | `0x11000` |
| 3 | Sicherungssektor löschen (4 KB) | `0xB000` |
| 4 | Sicherungssektor schreiben (entry1 + entry2 + magic) | `0xB000` |
| 5 | otadata-Sektor 1 löschen (4 KB) | `0x10000` |
| 6 | otadata-Sektor 2 löschen (4 KB) | `0x11000` |

**Fehlerbehandlung**: Jeder ROM-SPI-Fehler löst `beep_error()` (400 Hz, 500 ms) und eine vorzeitige Rückkehr aus. Die Funktion führt **kein** Reset durch; die Wiederherstellungssequenz des Aufrufers wird abgebrochen und ein normaler Boot wird fortgesetzt.

**Aufbau des Sicherungssektors** (innerhalb eines einzelnen 4-KB-Sektors bei 0xB000):

```
Offset  Size  Content
0x000   32 B  otadata entry 1 copy
0x020   32 B  otadata entry 2 copy
0x040    4 B  magic marker: 0xAA55AA55
0x044  rest   0xFF (erased flash)
```

---

#### `static void buzzer_tone(uint32_t frequency, uint32_t duration_ms)`

**Zweck**: Buzzer-Treiber für eine Rechteckwelle durch Bit-Banging. Schaltet GPIO26 mit der angeforderten Frequenz für die angeforderte Dauer und verwendet dafür Busy-Wait-Schleifen mit `esp_rom_delay_us`.

| Parameter | Beschreibung |
|---|---|
| `frequency` | Tonfrequenz in Hz |
| `duration_ms` | Tondauer in Millisekunden |

**Warum Bit-Banging**: Die Peripheriegeräte LEDC und RMT sind in der Bootloader-Phase noch nicht initialisiert. `esp_rom_delay_us` ist die einzige verfügbare Timing-Primitive.

---

#### `static void beep_short(void)`

Gibt einen kurzen Bestätigungston wieder: **2700 Hz für 100 ms**. Wird sofort ausgelöst, wenn BTN3 als gedrückt erkannt wird, und liefert so ein akustisches Feedback, dass der Wiederherstellungsmodus aufgerufen wurde.

#### `static void beep_confirm(void)`

Spielt eine zweistufige Bestätigung ab: **2700 Hz für 150 ms**, 100 ms Stille, **3200 Hz für 150 ms**. Wird abgespielt, nachdem `backup_and_erase_otadata()` erfolgreich abgeschlossen wurde, direkt vor dem Software-Reset.

---

#### `static void beep_error(void)` *(intern)*

Gibt einen tiefen Fehlerton aus: **400 Hz für 500 ms**. Wird bei jedem Fehler beim Lesen oder Schreiben des Flash-Speichers innerhalb von `backup_and_erase_otadata()` abgespielt.

---

## Pin-Belegung der Hardware

| Signal | GPIO | Richtung | Hinweise |
|---|---|---|---|
| Buzzer | GPIO26 | Ausgang | Durch Software erzeugte Rechteckwelle |
| BTN3 | GPIO17 | Eingang | Active-Low, interner Pull-up aktiviert |
| BTN1 | GPIO4 | — | **Beim Booten nicht verwendet** — GPIO4 ist bei ESP32 ein Strapping-Pin; die Verwendung in der Bootloader-Phase birgt das Risiko, den Boot-Modus zu ändern |
| BTN2 | GPIO16 | — | Vom Bootloader nicht verwendet |

---

## Protokollierung

Der Bootloader läuft, bevor das Standard-Logsystem von ESP-IDF verfügbar ist. Die `ESP_LOG*`-Makros werden durch `CONFIG_BOOTLOADER_LOG_LEVEL_NONE` entfernt. Dieses Modul definiert eigene dünne Wrapper um `esp_rom_printf`:

| Makro | Immer ausgegeben | Gesteuert durch `FACTORY_LOG_LEVEL` |
|---|---|---|
| `HOOK_LOGE` | ✅ Fehler | — |
| `HOOK_LOGW` | ✅ Warnungen | — |
| `HOOK_LOGI` | — | ✅ gesetzt über `ENABLE_FACTORY_DEBUG_LOG` in CMakeLists.txt |

`FACTORY_LOG_LEVEL` hat standardmäßig den Wert `0` (Info-Logs unterdrückt). Die Debug-Ausgabe wird aktiviert, indem `ENABLE_FACTORY_DEBUG_LOG=1` in der `CMakeLists.txt` des Boards gesetzt wird.

---

## Wichtige Konstanten

| Konstante | Wert | Beschreibung |
|---|---|---|
| `FLASH_SECTOR_SIZE` | `0x1000` | 4 KB — lokal definiert; im Bootloader-Kontext nicht verfügbar |
| `BUZZER_PIN` | `GPIO_NUM_26` | Buzzer-Ausgang |
| `BUTTON_3_PIN` | `GPIO_NUM_17` | Taster zur Auslösung der Wiederherstellung |
| `OTADATA_OFFSET` | `0x10000` | Start der otadata im Flash-Speicher — muss mit der Partitionstabelle übereinstimmen |
| `OTADATA_SECTOR_1` | `0x10` (16) | Sektorindex des otadata-Eintrags 1 |
| `OTADATA_SECTOR_2` | `0x11` (17) | Sektorindex des otadata-Eintrags 2 |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Reservierter Backup-Sektor — **muss mit `main.c` der Factory-App übereinstimmen** |
| `OTADATA_BACKUP_SECTOR` | `0x0B` (11) | Sektorindex des Backups |
| `OTADATA_ENTRY_SIZE` | `32` | Größe eines otadata-Eintrags (Bytes) |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Offset des Magic-Markers innerhalb des Backup-Sektors |
| `BACKUP_MAGIC` | `0xAA55AA55` | Magic-Wert — signalisiert der Factory-App ein gültiges Backup |
| `RELEASE_TIMEOUT_US` | `5,000,000` | Max. Wartezeit von 5 s bis zur Tastenfreigabe |
| `POLL_INTERVAL_US` | `10,000` | Abfrageintervall von 10 ms während der Wartezeit |

---

## Beziehung zur Factory-App

Der Bootloader und die Factory-App bilden einen **Wiederherstellungs-Handshake in zwei Phasen**. Der Bootloader schreibt das Backup und löst den Boot der Factory-App aus; die Factory-App liest das Backup und stellt die OTA-Weiterleitung wieder her, bevor sie eine Benutzeroberfläche anzeigt.

```
Custom Bootloader                    Flash @ 0xB000         Factory App
─────────────────                    ──────────────         ───────────
Write otadata copy
  + magic 0xAA55AA55  ─────────────►
Erase live otadata
  @ 0x10000
Software reset

                                                    Read magic @ 0xB040
                                                    magic == 0xAA55AA55 ─► YES
                                                    Restore entry1 @ 0x10000
                                                    Restore entry2 @ 0x11000
                                                    Erase backup  @ 0xB000
                                                    (User can power off safely)
                                                    (Next boot → OTA partition)
```

Siehe [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) für die Implementierung von `restore_otadata_from_backup` in `main.c`.

---

## Integrationspfade

Das Modul stellt zwei Verzeichnislayouts bereit, die zwei ESP-IDF-Integrationsmethoden entsprechen:

### `bootloader_components/custom_bootloader/` (aktuell, ESP-IDF 5.x)

Wird als **Komponente** neben dem Factory-App-Projekt abgelegt. ESP-IDF findet sie automatisch und bindet die Hooks zur Build-Zeit in das Bootloader-Binary ein. Empfohlen für ESP-IDF-5.x-Projekte.

### `custom_bootloader/` (veraltet)

Der ältere ESP-IDF-Ansatz: ein `custom_bootloader`-Verzeichnis auf Projektwurzelebene. Von ESP-IDF 4.x verwendet. Aus Kompatibilitätsgründen beibehalten.

Beide Pfade kompilieren und linken identisch; wählen Sie entsprechend der verwendeten ESP-IDF-Version.

---

## Vergleich mit anderen Board-Bootloadern

Das Board `ESP32_S3_WROOM_CAM` verwendet ein strukturell identisches Bootloader-Hook-Muster (`backup_and_erase_otadata`, `is_button_pressed`, `bootloader_after_init`), jedoch ohne die Feedback-Funktionen des Buzzers. Der pibot_pendant_v1_0-Bootloader erweitert diese Basis um ein Audio-Feedback, das zum physischen Buzzer des CNC-Handbediengeräts passt.

| Funktion | ESP32_S3_WROOM_CAM | pibot_pendant_v1_0 |
|---|---|---|
| `bootloader_before_init` | ✅ (no-op) | ✅ (no-op) |
| `bootloader_after_init` | ✅ | ✅ |
| `backup_and_erase_otadata` | ✅ | ✅ |
| `is_button_pressed` | ✅ | ✅ |
| `buzzer_tone` / `beep_*` | ❌ | ✅ (GPIO26) |
| GPIO der Recovery-Taste | boardspezifisch | GPIO17 (BTN3) |

---

## Hinweise zum Build

- **Ziel**: ESP32 (Xtensa LX6 Dual-Core), 8 MB SPI-Flash
- **ESP-IDF-Version**: 5.x
- **Größe des Bootloader-Binaries**: ~18 816 Bytes (~0x4980) — bestimmt die Adresse des minimalen Backup-Sektors
- **Offset der Partitionstabelle**: `CONFIG_PARTITION_TABLE_OFFSET = 0xC000`
- **`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`** muss in der sdkconfig der **Factory-App** gesetzt werden (nicht in der sdkconfig des Bootloaders). Siehe `sdkconfig.8mb`.
- Debug-Logging: Setzen Sie `ENABLE_FACTORY_DEBUG_LOG=1` in `boards/pibot_pendant_v1_0/Factory/CMakeLists.txt`

---

## Verwandte Module

| Modul | Rolle |
|---|---|
| [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md) | Factory-Anwendung: stellt das otadata-Backup wieder her, bietet SD-Update und Verwaltungsoberfläche für Partitionen |
| [pibot_pendant_v1_0_bsp](pibot_pendant_v1_0_bsp.md) | Board Support Package: Treiber für LVGL, Touch, Encoder, Taste, Potentiometer und Schalter für die Haupt-Firmware |
| [pibot_pendant_v1_0_build_scripts](pibot_pendant_v1_0_build_scripts.md) | Python-Skripte zur Build-Automatisierung für Variant-Builds |

Für den Hardware-Pinplan und die Schaltpläne siehe `docs/hardware/pibot-cnc-pendant-hardware-documentation.md`.  
Für die technischen Einschränkungen der Factory-App (dangerous-write, sdkconfig) siehe `docs/Factory/factory_app_technical_doc.md`.


## Design-Dokumente (Repository)

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
- [bootloader_technical_doc](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/bootloader_technical_doc.md)
