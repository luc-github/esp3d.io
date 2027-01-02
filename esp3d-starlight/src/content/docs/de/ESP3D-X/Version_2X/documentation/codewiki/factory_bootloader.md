---
title: "Modul Factory-Bootloader"
---

# Modul Factory-Bootloader

## Einführung

Das Modul `factory_bootloader` implementiert benutzerdefinierte ESP-IDF-Bootloader-Hooks der 2. Stufe, die auf allen unterstützten Board-Varianten einen **hardwaregesteuerten Wiederherstellungsmodus ab Werk** ermöglichen. Wird ein dafür vorgesehener Wiederherstellungstaste beim Einschalten gedrückt gehalten, sichert der Bootloader die Metadaten zur Auswahl der OTA-Partition (`otadata`) transparent, löscht sie, um den nächsten Start in die Factory-Anwendung zu erzwingen, und führt einen Software-Reset durch — alles, bevor die Benutzeranwendung überhaupt ausgeführt wird.

Die [Factory-Anwendung](factory_app.md) stellt das gesicherte `otadata` während ihres eigenen Starts wieder her und sorgt so dafür, dass ein Ausschalten aus dem Wiederherstellungsmenü das Gerät beim nächsten regulären Start zur richtigen OTA-Firmware zurückbringt.

Dieses Modul ist der Einstiegspunkt des Wiederherstellungssystems ab Werk. Es arbeitet Hand in Hand mit:
- **[factory_app](factory_app.md)** — die Benutzeroberfläche zur Wiederherstellung (Flashen, Partitionsauswahl, SD-Update)
- **[factory_tools](factory_tools.md)** — Flash-Skripte, die das komplette Factory-Firmware-Bündel bereitstellen
- **[build_system](tools_build_scripts.md)** — Build-Pipelines für die einzelnen Board-Varianten

---

## Architektur des Systemstarts

```mermaid
graph TB
    subgraph "Einschalten / Reset"
        ROM[ROM-Bootloader]
    end

    ROM --> BL["ESP-IDF-Bootloader der 2. Stufe\n(eigene Hooks eingebunden)"]

    BL --> BEFORE["bootloader_before_init()\n- reserviert, derzeit ohne Funktion"]
    BEFORE --> AFTER["bootloader_after_init()\n- Erkennung des Recovery-Triggers"]

    AFTER -- "Taste NICHT gedrückt" --> READ_OTA["otadata lesen\nOTA-Partition auswählen"]
    READ_OTA --> OTA_APP["Normale OTA-Anwendung\n(app0 / app1)"]

    AFTER -- "Taste gedrückt\n→ Backup + otadata löschen\n→ Software-Reset" --> BL2["Bootloader läuft erneut\notadata leer → wählt factory"]
    BL2 --> FACTORY["Factory-Anwendung\n(Factory-Partition)"]

    FACTORY --> RESTORE["restore_otadata_from_backup()\n- erster Aufruf in app_main"]
    RESTORE --> MENU["Recovery Menu\n(flash / boot / SD update)"]
    MENU -- "Benutzer wählt OTA-Boot" --> OTA_APP

    style ROM fill:#555,color:#fff
    style BL fill:#2a5298,color:#fff
    style BL2 fill:#2a5298,color:#fff
    style FACTORY fill:#8b4513,color:#fff
    style OTA_APP fill:#1a6e1a,color:#fff
```

> **Zentrale Erkenntnis:** Der Bootloader und die Factory-App arbeiten über einen einzigen gemeinsamen Flash-Sektor (den Sicherungssektor) zusammen. Der Bootloader schreibt darauf; die Factory-App liest und löscht ihn. Weder IPC noch gemeinsamer Arbeitsspeicher sind beteiligt — nur Flash.

---

## Modulstruktur

Jedes Board stellt die Bootloader-Hooks an zwei parallelen Orten innerhalb seines `Factory/`-Verzeichnisbaums bereit:

```
boards/<BOARD>/Factory/
├── bootloader_components/
│   └── custom_bootloader/
│       └── hooks.c          ← ESP-IDF bootloader component integration point
└── custom_bootloader/
    └── hooks.c              ← Source-directory copy (used by some build configurations)
```

Für ein gegebenes Board sind beide Dateien funktional identisch. Der Pfad `bootloader_components/` ist der kanonische Integrationsspfad: ESP-IDF erkennt automatisch jede Komponente, die dort abgelegt wird, und bindet sie ein, wenn der Bootloader gebaut wird.

### Boards mit diesem Modul

| Board | Modul-Tag | Wiederherstellungstaste | Buzzer-Feedback |
|---|---|---|---|
| `ESP32_S3_WROOM_CAM` | `factory_bootloader` (dieses Modul) | GPIO0 (BOOT-Taste) | Nein |
| `pibot_pendant_v1_0` | `pibot_pendant_v1_0_bootloader` | BTN3 | Ja |

> Alle anderen Boards im Projekt (esp32_3248s035c, esp32s3_8048s043c usw.) verwenden denselben Wiederherstellungsmechanismus, implementieren ihn aber nur in der [factory_app](factory_app.md); sie enthalten keine eigene Bootloader-Komponente. Das Bootloader-Modul ist boardspezifisch und wird getrennt von der Haupt-Firmware kompiliert.

---

## Komponentenarchitektur

```mermaid
graph LR
    subgraph "hooks.c - benutzerdefinierter Bootloader"
        BHI["bootloader_hooks_include()"]
        BBI["bootloader_before_init()"]
        BAI["bootloader_after_init()"]
        IBP["is_button_pressed()"]
        BAE["backup_and_erase_otadata()"]
    end

    subgraph "ESP-IDF ROM / HAL - nur Bootloader-Kontext"
        GPIO["gpio_ll_*\nesp_rom_gpio_*"]
        FLASH["esp_rom_spiflash_*"]
        SYS["esp_rom_delay_us()\nesp_rom_software_reset_system()"]
        LOG["ESP_LOGx()"]
    end

    subgraph "nur Variante PiBot Pendant v1.0"
        BZT["buzzer_tone()"]
        BSH["beep_short()"]
        BCF["beep_confirm()"]
        BER["beep_error()"]
    end

    BHI -. "linker symbol\nkeeps component linked" .-> BAI
    BAI --> IBP
    IBP --> GPIO
    BAI --> BAE
    BAI --> SYS
    BAE --> FLASH
    BAE --> LOG
    BAI --> BSH
    BAI --> BCF
    BAE --> BER
    BSH --> BZT
    BCF --> BZT
    BZT --> GPIO
```

> **Beschränkungen des Bootloader-Kontexts:** Die benutzerdefinierten Hooks laufen im 2. Bootloader-Stufe von ESP-IDF. Kein FreeRTOS, kein Heap-Allocator, keine Peripherie-Treiber — nur ROM-Funktionen und die GPIO-/SPI-Flash-APIs auf Register Ebene des HAL stehen zur Verfügung.

---

## Ablauf des Recovery-Triggers

```mermaid
flowchart TD
    START([bootloader_after_init aufgerufen]) --> INIT_GPIO["GPIO der Recovery-Taste konfigurieren:\n Pad-Auswahl · Eingangsfreigabe · Pull-up-Aktivierung\n→ 100 ms Stabilisierungsverzögerung"]

    INIT_GPIO --> INIT_BUZ{PiBot-Variante?}
    INIT_BUZ -- Ja --> EN_BUZ["gpio_ll_output_enable\nBUZZER_PIN"]
    INIT_BUZ -- Nein --> CHECK
    EN_BUZ --> CHECK

    CHECK{"is_button_pressed()?\n5 Messungen × 5 ms\n≥ 3 von 5 LOW = gedrückt"}
    CHECK -- "Nicht gedrückt" --> NORMAL([Return - normaler Boot wird fortgesetzt])
    CHECK -- "Gedrückt" --> BEEP1{PiBot?}
    BEEP1 -- Ja --> SH["beep_short()\nKurzer Bestätigungston"]
    BEEP1 -- Nein --> WAIT
    SH --> WAIT

    WAIT["Abfrage des Tastenloslassens\n10-ms-Intervalle, max. 5 Sekunden"]
    WAIT --> TO{"Timeout?"}
    TO -- "≥ 5 s weiterhin gedrückt" --> ABORT([Abbruch - Rückkehr zum normalen Bootvorgang])
    TO -- "Innerhalb von 5 s losgelassen" --> DELAY1["100-ms-Verzögerung"]

    DELAY1 --> BACKUP["backup_and_erase_otadata()"]
    BACKUP --> SUCCESS{Erfolg?}
    SUCCESS -- "Fehler in einem beliebigen Schritt" --> ERR_BEEP{PiBot?}
    ERR_BEEP -- Ja --> BEEP_ERR["beep_error()\nFehlerton"]
    ERR_BEEP -- Nein --> RETURN_ERR([Zurück - normaler Boot])
    BEEP_ERR --> RETURN_ERR

    SUCCESS -- OK --> BEEP2{PiBot?}
    BEEP2 -- Ja --> CF["beep_confirm()\n2700 Hz → 3200 Hz Zweiton"]
    BEEP2 -- Nein --> DELAY2
    CF --> DELAY2["200 ms Verzögerung"]
    DELAY2 --> RESET["esp_rom_software_reset_system()"]
    RESET --> REBOOT([Neustart - Bootloader wählt Werkseinstellungen])
```

### Debouncing-Algorithmus für die Taste

`is_button_pressed()` nimmt fünf GPIO-Abtastungen im Abstand von 5 ms vor und gibt `true` nur zurück, wenn mindestens drei davon LOW lesen. Dieses 25-ms-Fenster filtert elektrische Störungen auf der Eingangsleitung, ohne dass eine Hardware-Entprellschaltung erforderlich ist.

```c
static bool is_button_pressed(int pin) {
    int pressed_count = 0;
    for (int i = 0; i < 5; i++) {
        if (gpio_ll_get_level(&GPIO, pin) == 0) { pressed_count++; }
        esp_rom_delay_us(5000);
    }
    return pressed_count >= 3;  // majority vote
}
```

---

## Aufbau des Flash-Speichers und Backup-Strategie

```mermaid
graph TD
    A["<b>0x0000 - 0x8FFF</b><br/>Bootloader - ROM + 2. Stufe<br/><i>Eigene Hooks hier eingebunden</i>"]
    B["<b>0x8000</b><br/>Partitionstabelle"]
    C["<b>0x9000 - 0xCFFF</b><br/>NVS - NVS der Hauptanwendung"]
    D["<b>0xD000 - 0xEFFF</b><br/>NVS-Backupbereich - Sektoren A &amp; B"]
    E["<b>⭐ 0xF000 - 0xFFFF  ← BACKUP-SEKTOR</b><br/>[entry1 32B] [entry2 32B] [magic 4B] [0xFF rest]<br/><i>Vom Bootloader geschrieben, von der Factory-App gelöscht</i>"]
    F["<b>0x10000 - 0x11FFF  ← otadata  (2 × 4 KB)</b><br/>Vom Bootloader gelöscht → erzwingt die Auswahl der Factory-Partition"]
    G["<b>Factory-Partition</b><br/>Wiederherstellungsanwendung"]
    H["<b>ota_0  (app0)</b><br/>Normale Firmware"]
    I["<b>ota_1  (app1)</b><br/>Alternative Firmware - falls vorhanden"]

    A --> B --> C --> D --> E --> F --> G --> H --> I

    style A fill:#444,color:#fff
    style B fill:#444,color:#fff
    style E fill:#7a4800,color:#fff
    style F fill:#1a4a1a,color:#fff
    style G fill:#1a1a7a,color:#fff
```

### Aufbau des Backup-Sektors (bei `0xF000`)

| Offset | Größe | Inhalt |
|--------|------|---------|
| `0x000` | 32 B | `otadata`-Eintrag 1 — Kopie von Sektor 1 |
| `0x020` | 32 B | `otadata`-Eintrag 2 — Kopie von Sektor 2 |
| `0x040` | 4 B  | Magic Word `0xAA55AA55` — Marker für gültiges Backup |
| `0x044` | rest | `0xFF` — gelöscht, unbenutzt |

Das Magic Word ist der Sentinel, der von der Factory-App beim Start geprüft wird. Fehlt es oder ist es falsch, wird kein Restore versucht und die Factory-App läuft normal (z. B. wurde sie vom Benutzer über einen Partition-Boot-Befehl und nicht über den Recovery-Trigger gestartet).

---

## Backup- und Restore-Zyklus der OTA-Daten

```mermaid
sequenceDiagram
    participant User as Benutzer
    participant BL as Benutzerdefinierter Bootloader
    participant Flash as SPI-Flash
    participant FA as Factory-App
    participant OTA as OTA-Anwendung

    Note over User,OTA: Phase 1 - Recovery ausgelöst (Taste beim Einschalten gedrückt gehalten)

    User->>BL: Recovery-Taste beim Einschalten gedrückt halten
    BL->>Flash: otadata[0x10000] lesen → entry1 (32 B)
    BL->>Flash: otadata[0x11000] lesen → entry2 (32 B)
    BL->>Flash: Backup-Sektor [0xF000] löschen
    BL->>Flash: [entry1 | entry2 | 0xAA55AA55] bei 0xF000 schreiben
    BL->>Flash: otadata-Sektor 1 [0x10000] löschen
    BL->>Flash: otadata-Sektor 2 löschen [0x11000]
    BL->>BL: esp_rom_software_reset_system()

    Note over BL,Flash: Bootloader läuft erneut - leeres otadata → wählt Factory-Partition aus

    BL->>FA: Factory-Anwendung starten

    Note over User,OTA: Phase 2 - Start der Factory-Anwendung (Wiederherstellung vor der Benutzeroberfläche)

    FA->>Flash: Magic-Wert bei 0xF040 lesen
    Flash-->>FA: 0xAA55AA55 → gültiges Backup bestätigt
    FA->>Flash: entry1 aus 0xF000 lesen (32 B)
    FA->>Flash: entry2 aus 0xF020 lesen (32 B)
    FA->>Flash: otadata-Sektor 1 löschen [0x10000]
    FA->>Flash: otadata-Sektor 2 löschen [0x11000]
    FA->>Flash: entry1 schreiben → 0x10000
    FA->>Flash: entry2 schreiben → 0x11000
    FA->>Flash: Backupsektor löschen [0xF000]  ← entfernt Markierung

    Note over User,OTA: Phase 3 - Interaktion mit dem Recovery-Menü

    FA->>User: Recovery-Menü anzeigen
    alt Benutzer flasht neue Firmware über die SD-Karte
        User->>FA: Auswählen "SD → app0" / "SD → app1"
        FA->>Flash: Neue Firmware in die OTA-Partition schreiben
    else Benutzer wählt eine Partition zum Booten aus
        User->>FA: Auswählen "Boot app0" / "Boot app1"
    end
    FA->>OTA: esp_restart() → Bootloader liest wiederhergestellte otadata → bootet korrekte OTA-App

    Note over Flash: Backupsektor gelöscht - kein ungewolltes Wiederherstellen beim nächsten Einschalten
```

---

## Funktionsreferenz

### `bootloader_hooks_include()`

```c
void bootloader_hooks_include(void);
```

Leere Funktion, deren einziger Zweck darin besteht, zu verhindern, dass der Linker die benutzerdefinierte Bootloader-Komponente verwirft. Der Bootloader-Link-Schritt von ESP-IDF verwirft Objektdateien ohne referenzierte Symbole stillschweigend. Diese Funktion ist im Bootloader-Hook-Header von ESP-IDF als `extern` deklariert; die Referenzierung über den Namen zieht die gesamte Translationseinheit in den Link.

---

### `bootloader_before_init()`

```c
void bootloader_before_init(void);
```

Wird vom Bootloader der 2. Stufe von ESP-IDF **vor** der Initialisierung irgendeiner Hardware-Peripherie aufgerufen. Derzeit ein No-op, reserviert für zukünftige Verwendung wie die frühe Taktkonfiguration oder das Sequencing der Spannungsversorgungen.

---

### `bootloader_after_init()`

```c
void bootloader_after_init(void);
```

Wird vom Bootloader **nachdem** die gesamte Standard-Hardware-Initialisierung abgeschlossen ist, aufgerufen. Dies ist der primäre Einstiegspunkt für den Wiederherstellungs-Trigger. Schritte:

1. Konfiguriert den GPIO der Wiederherstellungstaste als Eingang mit internem Pull-up.
2. Aktiviert optional den GPIO-Ausgang des Buzzer (nur PiBot-Variante).
3. Wartet 100 ms, damit sich die Pull-up-Spannung stabilisiert.
4. Liest die Taste mit `is_button_pressed()` ab.
5. Wenn nicht gedrückt → kehrt sofort zurück (der normale Boot-Pfad wird fortgesetzt).
6. Wenn gedrückt → wartet auf Loslassen (max. 5 s), ruft dann `backup_and_erase_otadata()` auf und stößt `esp_rom_software_reset_system()` an.

---

### `is_button_pressed(pin)`

```c
static bool is_button_pressed(int pin);           // ESP32-S3-WROOM-CAM variant
static bool is_button_pressed(gpio_num_t pin);    // PiBot Pendant v1.0 variant
```

Gibt `true` zurück, wenn der angegebene GPIO-Pin bei mindestens 3 von 5 Messwerten, die im Abstand von 5 ms aufgenommen werden, LOW liest. Tastenlogik mit aktivem LOW-Pegel; der GPIO muss vor dem Aufruf als Eingang mit Pull-up konfiguriert sein.

---

### `backup_and_erase_otadata()`

```c
static void backup_and_erase_otadata(void);
```

Zentrale Routine zur Manipulation des Flash-Speichers mithilfe der ROM-SPI-Flash-APIs (im Bootloader-Kontext verfügbar). Die Operationen werden in dieser Reihenfolge ausgeführt:

| Schritt | ROM-API | Flash-Adresse |
|------|---------|---------------|
| `otadata`-Eintrag 1 lesen | `esp_rom_spiflash_read` | `0x10000` (32 B) |
| `otadata`-Eintrag 2 lesen | `esp_rom_spiflash_read` | `0x11000` (32 B) |
| Backup-Sektor löschen | `esp_rom_spiflash_erase_sector` | Sektor `0xF` → `0xF000` |
| Backup + Magic-Wert schreiben | `esp_rom_spiflash_write` | `0xF000` (4096 B) |
| `otadata`-Sektor 1 löschen | `esp_rom_spiflash_erase_sector` | Sektor `0x10` → `0x10000` |
| `otadata`-Sektor 2 löschen | `esp_rom_spiflash_erase_sector` | Sektor `0x11` → `0x11000` |

Jeder Schritt wird einzeln überprüft. Bei einem Fehler protokolliert die Funktion den Fehler und gibt (auf dem PiBot) `beep_error()` aus, danach kehrt sie frühzeitig zurück — `otadata` bleibt dabei unversehrt, und ein normaler Boot kann sauber durchgeführt werden.

---

### PiBot Pendant v1.0 — Buzzer-Hilfsfunktionen

Diese Funktionen existieren nur in der Variante `pibot_pendant_v1_0_bootloader`. Sie verwenden direktes GPIO-Bit-Banging — keinen Hardware-Timer, keine PWM-Peripherie — was mit der Ausführungsumgebung des Bootloaders kompatibel ist.

#### `buzzer_tone(frequency, duration_ms)`

```c
static void buzzer_tone(uint32_t frequency, uint32_t duration_ms);
```

Erzeugt ein Rechtecksignal an `BUZZER_PIN`, indem der GPIO für die angeforderte Dauer mit der angeforderten Frequenz umgeschaltet wird. Halbperiode = `1 000 000 / (2 × frequency)` µs. Zeitsteuerung über `esp_rom_delay_us()`.

#### `beep_short()`

Ein einzelner kurzer Ton, der abgespielt wird, sobald der Druck auf die Recovery-Taste erstmals bestätigt ist. Gibt dem Benutzer sofort akustische Rückmeldung, dass die Geste erkannt wurde.

#### `beep_confirm()`

Zwei-Ton-Folge mit steigender Tonhöhe — 2700 Hz, dann 3200 Hz mit einer Pause von 100 ms — die abgespielt wird, nachdem `otadata` erfolgreich gesichert und gelöscht wurde. Signalisiert, dass die Rücksetzung auf den Werkzustand ausgeführt wird.

#### `beep_error()`

Fehlerton, der bei jedem Fehler beim Lesen oder Schreiben im Flash innerhalb von `backup_and_erase_otadata()` abgespielt wird. Signalisiert, dass die Recovery-Sequenz nicht abgeschlossen werden konnte und das System auf einen normalen Boot-Vorgang zurückfällt.

---

## Vergleich der Board-Varianten

| Eigenschaft | `ESP32_S3_WROOM_CAM` | `pibot_pendant_v1_0` |
|---|---|---|
| Modul-Kennung | `factory_bootloader` | `pibot_pendant_v1_0_bootloader` |
| Recovery-Taste | GPIO0 (BOOT, aktiv LOW) | BTN3 (GPIO, aktiv LOW) |
| Buzzer | Keiner | Ja — GPIO bit-bang |
| Ton bei Tastendruck | — | `beep_short()` |
| Ton bei erfolgreichem Backup | — | `beep_confirm()` |
| Ton bei Flash-Fehler | — | `beep_error()` |
| Display während der Recovery | Keines (Board ohne Display) | ILI9341 (über die Factory-App) |
| Partitions-CSV | `partitions_16mb.csv` | Board-spezifische CSV |

---

## Konfigurationskonstanten

In der `hooks.c` jedes Boards definiert. **Muss** mit der CSV-Datei der Partitionstabelle des Boards synchron bleiben.

| Konstante | Wert | Beschreibung |
|---|---|---|
| `FLASH_SECTOR_SIZE` | `0x1000` | Flash-Löscheinheit — 4096 B |
| `BOOT_BUTTON_PIN` | `0` (WROOM-CAM) | GPIO-Pin für den Recovery-Trigger |
| `OTADATA_OFFSET` | `0x10000` | Startadresse der Partition `otadata` |
| `OTADATA_SECTOR_1` | `0x10` | Flash-Sektorindex — Eintrag 1 von `otadata` |
| `OTADATA_SECTOR_2` | `0x11` | Flash-Sektorindex — Eintrag 2 von `otadata` |
| `OTADATA_BACKUP_OFFSET` | `0xF000` | Startadresse des Backup-Sektors |
| `OTADATA_BACKUP_SECTOR` | `0xF` | Flash-Sektorindex — Backup |
| `OTADATA_ENTRY_SIZE` | `32` | Größe eines `otadata`-Eintrags in Bytes |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Offset des Magic-Words innerhalb des Backup-Sektors |
| `BACKUP_MAGIC` | `0xAA55AA55` | Sentinel-Wert für gültiges Backup |
| `RELEASE_TIMEOUT_US` | `5 000 000` | Maximale Wartezeit auf Tastenfreigabe (5 s) |
| `POLL_INTERVAL_US` | `10 000` | Abtastperiode der Taste (10 ms) |

---

## Integration — Hinzufügen eines neuen Boards

Um einem neuen Board die Recovery des Factory-Bootloaders hinzuzufügen:

1. **Verzeichnis der Komponente erstellen:**
   ```
   boards/<NEW_BOARD>/Factory/bootloader_components/custom_bootloader/
   ```

2. **`hooks.c` kopieren** aus der nächstliegenden vorhandenen Variante und anpassen:
   - Die GPIO-Konstante des Recovery-Buttons an die Board-Hardware anpassen.
   - `OTADATA_OFFSET` und `OTADATA_BACKUP_OFFSET` an die Partition-CSV des neuen Boards anpassen.
   - Helferaufrufe `buzzer_tone()` / `beep_*()` hinzufügen, falls das Board einen Buzzer hat.

3. **`CMakeLists.txt` hinzufügen** in `custom_bootloader/`:
   ```cmake
   idf_component_register(SRCS "hooks.c" INCLUDE_DIRS ".")
   ```

4. **Partition-CSV überprüfen** — die Adresse des Backup-Sektors darf nicht mit einer von der Anwendung definierten Partition überlappen.

5. **Factory-App aktualisieren** (`main.c`), damit dieselben Werte für `OTADATA_BACKUP_OFFSET` und `BACKUP_MAGIC` verwendet werden, damit `restore_otadata_from_backup()` das vom Bootloader geschriebene Backup finden kann.

6. **Bereitstellen** mit den Factory-Tools-Skripten des Boards — siehe [factory_tools](factory_tools.md) für die Helfer `flash_all.py` und `flash_factory.py`.

---

## Sicherheitseigenschaften

| Eigenschaft | Wie sie garantiert wird |
|---|---|
| Kein Datenverlust, wenn die Taste zu lange gedrückt wird | Timeout beim Loslassen (5 s): Wird nicht losgelassen, wird `backup_and_erase_otadata()` nie aufgerufen |
| Kein Datenverlust bei Flash-Fehler | Jeder Flash-Vorgang wird einzeln überprüft; die Funktion kehrt frühzeitig zurück, bevor `otadata` gelöscht wird |
| Idempotenter Factory-Boot | Der Backup-Sektor wird von der Factory-App nach einem erfolgreichen Restore geleert; ein erneutes Betreten des Factory-Modus ohne Tastendruck findet keinen gültigen Magic-Wert und überspringt das Restore |
| Keine FreeRTOS-/Heap-Abhängigkeit | Es werden nur ROM-SPI-Flash- und ROM-Delay-Funktionen verwendet — im Bootloader-Kontext gültig |
| Partitionsausrichtung | Die Konstanten in `hooks.c` müssen der CSV entsprechen; Abweichungen werden während der Board-Inbetriebnahme entdeckt |

---

## Verwandte Dokumentation

- [factory_app.md](factory_app.md) — Recovery-Menü, `restore_otadata_from_backup()`, SD-Flash-Workflow
- [factory_tools.md](factory_tools.md) — Bereitstellungsskripte `flash_all.py` und `flash_factory.py`
- [build_system.md](tools_build_scripts.md) — Build-Varianten-Pipeline pro Board
- [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) — Bootloader-Variante PiBot Pendant v1.0 mit Buzzer-Unterstützung


## Entwurfsdokumente (Repository)

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
- [bootloader_technical_doc](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/bootloader_technical_doc.md)
