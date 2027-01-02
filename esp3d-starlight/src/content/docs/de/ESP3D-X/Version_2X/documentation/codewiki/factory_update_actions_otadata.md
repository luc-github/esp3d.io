---
title: "factory_update_actions_otadata"
---

# factory_update_actions_otadata

## Übersicht

Das Modul `factory_update_actions_otadata` implementiert den **Backup- und Wiederherstellungsmechanismus der OTA-Datenpartition**, den die Wiederherstellungsanwendung der Factory verwendet. Sein einziger Einstiegspunkt, `restore_otadata_from_backup()`, läuft als **allererste Operation** innerhalb von `app_main()` — vor der Display-Initialisierung, vor jedem Hardware-Treiber, vor jeder anderen Wiederherstellungslogik — um sicherzustellen, dass die Auswahl der Boot-Partition des ESP32 sicher wiederhergestellt wird, selbst wenn der Benutzer unmittelbar nach dem Betreten der Wiederherstellungsumgebung die Stromversorgung trennt.

Dieses Modul ist die empfangende Seite eines zweiteiligen Protokolls, dessen sendende Seite im Befehls-Handler `esp444.cpp` der Haupt-Firmware liegt. Beide Seiten müssen **identische Flash-Adressen und denselben Magic-Wert** verwenden; bei jeder Abweichung wird die Wiederherstellung stillschweigend übersprungen und das Gerät bleibt auf der Factory-Partition feststecken.

> **Verwandte Dokumentation**
> - Übergeordnetes Modul: [factory_update_actions.md](factory_update_actions.md) — SD-Flash- und Partition-Boot-Aktionen, die vor ihrer Ausführung von einem gültigen otadata abhängen
> - Geschwistermodul: [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) — SD-Firmware-/Ressourcen-Flash-Vorgänge
> - Geschwistermodul: [factory_update_actions_dispatch.md](factory_update_actions_dispatch.md) — Dispatch von Menüaktionen
> - Gegenstück im Bootloader: [custom_bootloader.md](factory_app.md) — Bootloader-Hook des pibot-Handbediengeräts, der in einem noch früher Stadium eine entsprechende Sicherung durchführt
> - Einstieg der Factory-Anwendung: [factory_app_entry.md](factory_app_entry.md) — vollständiger Lebenszyklus von `app_main()` und Initialisierungsreihenfolge
> - Factory-Menü: [factory_menu_system.md](factory_menu_system.md) — Wiederherstellungsmenü, das nach dieser Wiederherstellung läuft
> - Factory-Dokumentation des Projekts: `docs/Factory/`

---

## Position in der Architektur

```mermaid
graph TD
    FW["Haupt-Firmware\nesp444.cpp - Befehl ESP444 FACTORY"]
    BACKUP["Sichert otadata → 0xB000\nLöscht otadata → startet ab Werk"]
    FACTORY_BOOT["Factory-App startet\napp_main()"]
    RESTORE["restore_otadata_from_backup()\n← factory_update_actions_otadata"]
    MENU["Wiederherstellungsmenü\nfactory_menu_system"]
    SD["SD-Flash-Aktionen\nfactory_update_actions_sd_flash"]
    BOOT_ACT["Aktion für Boot-Partition\nfactory_update_actions_dispatch"]

    FW --> BACKUP
    BACKUP --> FACTORY_BOOT
    FACTORY_BOOT --> RESTORE
    RESTORE --> MENU
    MENU --> SD
    MENU --> BOOT_ACT
```

Die Wiederherstellung läuft **synchron und bedingungslos** beim Start ab. Wird kein Backup gefunden (Magic-Abweichung oder ausschließlich 0xFF-Einträge), gibt die Funktion `false` zurück und die Wiederherstellungsanwendung läuft normal weiter. Wird ein Backup gefunden, wird das ursprüngliche OTA-Boot-Ziel wiederhergestellt, bevor eine Benutzerinteraktion stattfindet.

---

## Flash-Layout

Um dieses Modul zu verstehen, muss der Flash-Adressraum verstanden werden, in dem es arbeitet:

```mermaid
block-beta
    columns 1
    A["0x0000 - Bootloader der zweiten Stufe"]
    B["~0x8000 - Bootloader-Ende (typisch)"]
    C["0xB000 - ⭐ OTADATA_BACKUP_OFFSET  (Backup-Sektor - 4 KB)"]
    D["0xC000 - Partitionstabelle  (CONFIG_PARTITION_TABLE_OFFSET)"]
    E["0xD000 - NVS-Partition  (erste Benutzerpartition)"]
    F["  ..."]
    G["0x10000 - ⭐ OTADATA_OFFSET  (OTA-Daten - 2 × 4-KB-Sektoren)"]
    H["0x12000 - app0 / OTA-Slot der Hauptfirmware"]
```

| Konstante | Wert | Zweck |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Standard-ESP-IDF-OTA-Datenpartition (zwei Sektoren à 4 KB) |
| `OTADATA_SECTOR_SIZE` | `0x1000` | Ein Flash-Sektor = 4 KB |
| `OTADATA_ENTRY_SIZE` | `32` | Größe eines OTA-Status-Eintrags (Bytes) |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Backup-Sektor — zwischen dem Ende des Bootloaders und der Partitionstabelle |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Offset des Magic-Worts innerhalb des Backup-Sektors |
| `BACKUP_MAGIC` | `0xAA55AA55` | Sentinel, der das Vorhandensein eines gültigen Backups bestätigt |

### Platzierungsbeschränkungen

Der Backup-Sektor bei `0xB000` erfüllt alle vier harten Anforderungen:

1. **Nach dem Ende des Bootloaders** — der Bootloader zweiter Stufe passt auf allen unterstützten Boards innerhalb von `0x0000–0x8000`.
2. **Vor der Partitionstabelle** — `CONFIG_PARTITION_TABLE_OFFSET = 0xC000` in allen Factory-sdkconfigs.
3. **Keine Überschneidung mit einer Partition** — die erste Partition (NVS) beginnt bei `0xD000`.
4. **4-KB-ausgerichtet** — `0xB000 % 0x1000 == 0` ✓

> ⚠️ **Bei der Portierung auf ein neues Board:** `OTADATA_BACKUP_OFFSET` für das Ziel-Flash-Layout neu berechnen. **Beide** Dateien `boards/<board>/Factory/main/main.c` und die Haupt-Firmware `esp444.cpp` mit demselben Wert aktualisieren. Die beiden Kopien müssen identisch sein.

---

## Erforderliche Build-Konfiguration

Der Backup-Sektor `0xB000` liegt **unterhalb der ersten registrierten Partition**. Der Flash-Treiber von ESP-IDF bricht Schreibvorgänge auf solche Adressen standardmäßig ab (`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`). Die Factory-sdkconfig muss dies ausdrücklich erlauben:

```
CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y
```

Dies ist absichtlich so: Die Factory-Anwendung ist ein **privilegiertes Wiederherstellungswerkzeug**, das den Flash-Speicher direkt außerhalb der Beschränkungen der normalen Partitionstabelle verwaltet. Keine Produktions-Hauptfirmware-Anwendung sollte dieses Muster übernehmen.

---

## Kernfunktion

### `restore_otadata_from_backup()`

**Signatur** (auf allen Boards identisch):
```c
static bool restore_otadata_from_backup(void);
```

**Rückgabe:** `true`, wenn ein gültiges Backup gefunden und wiederhergestellt wurde; `false`, wenn kein Backup vorhanden war oder die Einträge leer waren.

**Aufruf aus:** `app_main()` — als allererste Anweisung, vor Anzeige, Hardware-Treibern oder jeder anderen Initialisierung.

### Datenfluss Schritt für Schritt

```mermaid
flowchart TD
    START([app_main startet]) --> READ_MAGIC

    READ_MAGIC["esp_flash_read: Magic-Word\n@ OTADATA_BACKUP_OFFSET + BACKUP_MAGIC_OFFSET\n= 0xB040"]
    READ_MAGIC --> MAGIC_CHECK{magic == 0xAA55AA55\nUND Lesen OK?}

    MAGIC_CHECK -- "Nein" --> NO_BACKUP["Log: kein Backup gefunden\nreturn false"]
    MAGIC_CHECK -- "Ja" --> READ_ENTRIES

    READ_ENTRIES["esp_flash_read: Eintrag1 (32 Bytes @ 0xB000)\nesp_flash_read: Eintrag2 (32 Bytes @ 0xB020)"]
    READ_ENTRIES --> EMPTY_CHECK{Beide Einträge\nalles 0xFF?}

    EMPTY_CHECK -- "Ja (leeres Backup))" --> SKIP_WRITE["Log: leeres Backup\nSchreiben überspringen\ngoto clear_backup"]
    EMPTY_CHECK -- "Nein (gültige Daten)en)" --> ERASE_OTADATA

    ERASE_OTADATA["esp_flash_erase_region: Sektor 0 @ 0x10000\nesp_flash_erase_region: Sektor 1 @ 0x11000"]
    ERASE_OTADATA --> WRITE_ENTRIES

    WRITE_ENTRIES["if !entry1_empty: esp_flash_write entry1 → 0x10000\nif !entry2_empty: esp_flash_write entry2 → 0x11000"]
    WRITE_ENTRIES --> CLEAR_BACKUP

    SKIP_WRITE --> CLEAR_BACKUP
    CLEAR_BACKUP["esp_flash_erase_region: Sektor des Backups @ 0xB000\n(Idempotenz-Schutz - verhindert ein doppeltes Wiederherstellen)"]
    CLEAR_BACKUP --> DONE(["return true"])

    NO_BACKUP --> CONTINUE(["app_main wird fortgesetzt\nnormaler Wiederherstellungsablauf"])
    DONE --> CONTINUE
```

### Hinweise zur Implementierung

| Eigenschaft | Detail |
|---|---|
| **Idempotenz-Schutz** | Der Backup-Sektor wird nach einem Wiederherstellungsversuch **immer gelöscht**, unabhängig davon, ob Daten geschrieben wurden. Dies verhindert eine zweite Wiederherstellung, wenn die Factory-Anwendung erneut aufgerufen wird, ohne dass zuerst ein neues Backup geschrieben wurde. |
| **Teilweise Wiederherstellung** | Jeder OTA-Eintrag wird nur dann einzeln geschrieben, wenn er Daten ungleich 0xFF enthält. Boards mit nur einem OTA-Slot (nur `app0`, kein `app1`) haben einen leeren `entry2` — er wird ohne Fehler übersprungen. |
| **Keine Heap-Allokierung** | Alle Puffer (`entry1[32]`, `entry2[32]`) werden auf dem Stack alloziert, im Einklang mit den Regeln des Projekts zu Speicherbeschränkungen für ESP32-Einbettungsziele. |
| **Raw-Flash-API** | `esp_flash_read` / `esp_flash_write` / `esp_flash_erase_region` verwenden `NULL` als Chip-Handle (Standardchip) und arbeiten mit absoluten Adressen. Dies umgeht die Partition-API bewusst, da `0xB000` außerhalb aller registrierten Partitionen liegt. |
| **Keine Fehlerweiterleitung beim Schreiben** | Die Rückgabewerte von Löschen und Schreiben werden nach der Magic-Prüfung nicht überprüft. Zu diesem Zeitpunkt ist keine Anzeige initialisiert, daher können Fehler nicht angezeigt werden. Ein Schreibfehler ist hier auf einem intakten Flash-Speicher äußerst unwahrscheinlich und würde implizit erkannt (das Gerät würde die erwartete Partition nicht booten). |

---

## Backup-Protokoll — Sequenz mit zwei Firmwaren

```mermaid
sequenceDiagram
    participant User
    participant MainFW as Haupt-Firmware (esp444.cpp)
    participant Flash
    participant FactoryApp as Werkseinstellungs-App (restore_otadata_from_backup)

    User->>MainFW: [ESP444]FACTORY-Befehl empfangen
    MainFW->>Flash: otadata-Eintrag1 @ 0x10000 gelesen (32 Bytes)
    MainFW->>Flash: otadata-Eintrag2 @ 0x11000 gelesen (32 Bytes)
    MainFW->>Flash: Eintrag1 → 0xB000 geschrieben
    MainFW->>Flash: Eintrag2 → 0xB020 geschrieben
    MainFW->>Flash: BACKUP_MAGIC (0xAA55AA55) → 0xB040 geschrieben
    MainFW->>Flash: otadata-Sektoren löschen (0x10000, 0x11000)
    MainFW->>Flash: esp_ota_set_boot_partition(factory)
    MainFW->>MainFW: esp_restart()
    Note over Flash: Gerät startet in die Factory-Partition neu

    FactoryApp->>Flash: Magic @ 0xB040 gelesen
    Flash-->>FactoryApp: 0xAA55AA55 ✓
    FactoryApp->>Flash: entry1 @ 0xB000, entry2 @ 0xB020 lesen
    FactoryApp->>Flash: Original-otadata löschen (0x10000, 0x11000)
    FactoryApp->>Flash: entry1 → 0x10000 schreiben
    FactoryApp->>Flash: entry2 → 0x11000 schreiben
    FactoryApp->>Flash: Backup-Sektor @ 0xB000 löschen
    Note over FactoryApp: otadata im Zustand vor der Werkseinstellung wiederhergestellt
    FactoryApp->>FactoryApp: Weiter → Displayinitialisierung → Wiederherstellungsmenü
```

**Design-Begründung:** Eine frühzeitige Wiederherstellung von otadata bedeutet, dass das Gerät in die zuvor aktive OTA-Partition neu startet, wenn der Benutzer die Stromversorgung zu einem beliebigen Zeitpunkt während der Factory-Session unterbricht (vor einem SD-Flash-Vorgang oder einer expliziten Auswahl der Boot-Partition). Ohne diese Wiederherstellung würde das Gerät nach einem Stromausfall unbegrenzt in die Factory-App starten.

---

## Zusammenhang mit dem Custom-Bootloader

Auf dem Board **pibot_pendant_v1_0** gibt es eine zusätzliche Ebene. Der Custom-Bootloader erstellt ein gleichwertiges Backup, wenn die physische BOOT-Taste beim Einschalten gedrückt gehalten wird, noch bevor eine Anwendung die Möglichkeit hat, zu laufen:

```mermaid
graph LR
    BL["Benutzerdefinierter Bootloader\nhooks.c - backup_and_erase_otadata\nWird ausgeführt, wenn die BOOT-Taste beim Einschalten gedrückt gehalten wird"]
    FA["Factory-App\nrestore_otadata_from_backup\nWird bedingungslos beim Start von app_main ausgeführt"]

    BL -- "schreibt das Backup nach 0xB000\n(gleiche Konstanten, gleiches Protokoll)" --> FA
    FA -- "stellt aus dem Backup wieder her\nlöscht den Backup-Sektor" --> DONE["otadata wiederhergestellt"]
```

- Der benutzerdefinierte Bootloader-Pfad behandelt den Fall, in dem die **Hauptfirmware nicht bootfähig ist** (z. B. nach einem fehlgeschlagenen OTA-Flashen): Das Backup wird in der Bootloader-Phase geschrieben, bevor eine App läuft.
- Die Wiederherstellung der Factory-App wird weiterhin aufgerufen und findet das Backup, das der Bootloader geschrieben hat — das Protokoll ist in jedem Fall identisch.
- Auf allen anderen Boards (kein physischer Button / kein benutzerdefinierter Bootloader) ist der einzige Einstiegspfad der Softwarebefehl `[ESP444]FACTORY`, und die Hauptfirmware schreibt das Backup.

Siehe [custom_bootloader.md](factory_app.md) für vollständige Details zu den Bootloader-Hooks.

---

## Integration in `app_main()`

Die Aufrufreihenfolge in `app_main()` ist vom Design her festgelegt. `restore_otadata_from_backup()` muss der **erste Aufruf** bleiben:

```c
void app_main(void)
{
    factory_log_silence_sd_stack();           /* silence noisy SD stack logs */

    /* ① Restore otadata — MUST be first, before any hardware init */
    restore_otadata_from_backup();

    /* ② Display driver + GFX layer */
    st7796_init();          /* board-specific: ili9341_init / ili9485_init / st7262_init / ... */
    st7796_backlight(true);
    gfx_init();

    /* ③ Input devices */
    buttons_init();
    encoder_init();
    touch_init();
    buzzer_init();

    /* ④ Probe SD and build recovery menu */
    probe_sd_files();
    draw_menu();

    /* ⑤ Main input loop */
    while (1) { /* ... encoder / button / touch polling ... */ }
}
```

Würde die Wiederherstellung bis nach der Initialisierung des Displays oder der SD-Karte verschoben, würde ein Stromausfall während dieser Phasen das otadata in einem gelöschten Zustand hinterlassen (bei jedem folgenden Einschalten würde in die Factory gebootet).

---

## Board-Abdeckung

Dieselbe Implementierung von `restore_otadata_from_backup()` (quelltextidentisch über alle Boards hinweg) wird in die Factory-Partition jedes unterstützten Boards kompiliert. Die Konstanten des Flash-Layouts werden derzeit über alle Boards hinweg geteilt:

| Board | Chip | Werksdisplay | Benutzerdefinierter Bootloader |
|---|---|---|---|
| `esp32_2432s028r` | ESP32 | ILI9341 (SPI) | Nein |
| `esp32_3248s035c` | ESP32 | ST7796 (SPI) | Nein |
| `esp32_3248s035r` | ESP32 | ST7796 (SPI) | Nein |
| `esp32s3_4827s043c` | ESP32-S3 | ILI9485 (RGB) | Nein |
| `esp32s3_8048_touch_lcd_7` | ESP32-S3 | ST7262 (RGB) | Nein |
| `esp32s3_8048s043c` | ESP32-S3 | ST7262 (RGB) | Nein |
| `esp32s3_8048s050c` | ESP32-S3 | ST7262 (RGB) | Nein |
| `esp32s3_8048s070c` | ESP32-S3 | RGB-Panel | Nein |
| `esp32s3_bzm_tft35_gt911` | ESP32-S3 | ST7796 (SPI) | Nein |
| `esp32s3_hmi43v3` | ESP32-S3 | RM68120 (i80) | Nein |
| `esp32s3_zx3d50ce02s_usrc_4832` | ESP32-S3 | ST7796 (i80) | Nein |
| `pibot_pendant_v1_0` | ESP32-S3 | ILI9341 (SPI) | **Ja** |

---

## Zusammenfassung der Fehlerbehandlung

| Bedingung | Verhalten |
|---|---|
| `esp_flash_read` schlägt für das Magic-Wort fehl | Warnung protokollieren, `false` zurückgeben, App normal fortsetzen |
| Magic-Wort stimmt nicht überein (kein Backup) | Debug-Meldung protokollieren, `false` zurückgeben, App normal fortsetzen |
| Beide Einträge bestehen nur aus 0xFF (leeres Backup) | Warnung protokollieren, Schreibphase überspringen, Backup-Sektor trotzdem löschen, `goto clear_backup` |
| Ein Eintrag besteht nur aus 0xFF, einer gültig | Nur den nicht leeren Eintrag schreiben; den anderen überspringen |
| `esp_flash_erase_region` / `esp_flash_write` schlagen fehl | Rückgabewerte werden nicht geprüft (Display ist noch nicht verfügbar, um Fehler anzuzeigen) |

---

## Checkliste für das Portieren

Wenn ein neues Board hinzugefügt oder das Flash-Layout geändert wird:

- [ ] `OTADATA_BACKUP_OFFSET` neu berechnen — alle vier Platzierungsbedingungen prüfen (nach dem Bootloader, vor der Partitionstabelle, keine Überschneidung mit Partitionen, an 4 KB ausgerichtet).
- [ ] `boards/<board>/Factory/main/main.c` mit dem neuen Offset aktualisieren.
- [ ] `main/core/commands/esp444.cpp` in der Hauptfirmware mit dem **gleichen** Offset aktualisieren.
- [ ] `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` in der `sdkconfig` des Factory-Boards bestätigen.
- [ ] Wenn das Board einen benutzerdefinierten Bootloader hat, `boards/<board>/Factory/custom_bootloader/hooks.c` mit demselben Offset aktualisieren.
- [ ] Den vollständigen Durchlauf testen: Hauptfirmware → `[ESP444]FACTORY` → Power-Cycle mitten in der Sitzung → Gerät startet in die ursprünglich aktive OTA-Partition (nicht in die Factory-Partition).
