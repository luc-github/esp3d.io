---
title: "Dispatch der Factory-Update-Aktionen"
---

# Dispatch der Factory-Update-Aktionen

## Einführung

Das Modul `factory_update_actions_dispatch` ist der **zentrale Aktions-Router** in der
Factory-Recovery-Anwendung. Es liegt an der Schnittstelle zwischen dem Menü-/Eingabesystem
und den konkreten Update-Vorgängen und übersetzt die Menüauswahl eines Benutzers in eine
konkrete Aktion — entweder das Umschalten der aktiven OTA-Boot-Partition oder die
Weitergabe an die Flash-Pipeline der SD-Karte.

Es hat drei klar abgegrenzte Aufgaben:

| Aufgabe | Funktionen |
|---|---|
| OTA-Partitionsumschaltung auf niedriger Ebene | `boot_partition()` |
| Boot-Aktion mit UI-Bezug und Benutzerfeedback | `action_boot_partition()` |
| Dispatch-Switch für Menüaktionen | `execute_selected_action()` |

Das Modul ist in jeder Board-Variante identisch vorhanden:
`esp32_2432s028r`, `esp32_3248s035c/r`, `esp32s3_4827s043c`,
`esp32s3_8048_touch_lcd_7`, `esp32s3_8048s043c/050c/070c`,
`esp32s3_bzm_tft35_gt911`, `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832`,
und `pibot_pendant_v1_0`.

---

## Architekturübersicht

### Position in der Factory-Anwendung

```mermaid
graph TD
    subgraph Factory_Application["Factory-Anwendung"]
        entry["factory_app_entry<br/>(app_main)"]
        menu["factory_menu_system<br/>(draw_menu, menu_move, menu_select)"]
        input["factory_input_dispatch<br/>(dispatch_button, touch_hint_hit_test)"]

        subgraph update_actions["factory_update_actions"]
            otadata["factory_update_actions_otadata<br/>(restore_otadata_from_backup)"]
            sd_flash["factory_update_actions_sd_flash<br/>(action_sd_update, action_sd_update_res,<br/>probe_sd_files)"]
            dispatch["factory_update_actions_dispatch<br/>(boot_partition, action_boot_partition,<br/>execute_selected_action)"]
        end

        visual["factory_visual_feedback<br/>(draw_progress, draw_result,<br/>draw_flashing_screen)"]
        hw["factory_hardware_drivers<br/>(buttons, encoder, touch, LCD, SD)"]
    end

    entry --> otadata
    entry --> menu
    menu --> input
    input -->|"BTN_3 / touch OK"| dispatch
    dispatch -->|"BOOT_APP0 / APP1"| dispatch
    dispatch -->|"SD_UPDATE_APP0/APP1/RES"| sd_flash
    dispatch --> visual

    style dispatch fill:#1a3a5c,color:#7ec8e3
    style update_actions fill:#0d2135,color:#aaa
```

### Beziehung zu verwandten Modulen

```mermaid
graph LR
    input["factory_input_dispatch<br/>dispatch_button()"]
    dispatch["factory_update_actions_dispatch<br/><b>execute_selected_action()</b><br/><b>action_boot_partition()</b><br/><b>boot_partition()</b>"]
    otadata["factory_update_actions_otadata<br/>restore_otadata_from_backup()"]
    sd_flash["factory_update_actions_sd_flash<br/>action_sd_update()<br/>action_sd_update_res()<br/>probe_sd_files()"]
    visual["factory_visual_feedback<br/>show_status()<br/>draw_menu()<br/>draw_result()"]
    esp_idf["ESP-IDF OTA API<br/>esp_ota_set_boot_partition()<br/>esp_restart()"]

    input -->|"BTN_3"| dispatch
    otadata -.->|"wird vor dispatch<br/>(beim Start) ausgeführt"| dispatch
    dispatch -->|"SD-Aktionen"| sd_flash
    dispatch -->|"Statusmeldungen"| visual
    dispatch --> esp_idf

    style dispatch fill:#1a3a5c,color:#7ec8e3
```

---

## Komponenten

### `boot_partition(label)` — Umschalten der OTA-Partition auf niedriger Ebene

**Signatur:** `static void boot_partition(const char *label)`

Das Primitiv, das das nächste Boot-Ziel festlegt und sofort neu startet. Es ist
eine **Einbahnstraße**: Bei Erfolg ruft es `esp_restart()` auf und kehrt nie
zurück. Bei einem Fehler (Partition nicht gefunden, Fehler der OTA-API)
protokolliert es den Fehler und gibt die Kontrolle an den Aufrufer zurück,
damit die Weboberfläche eine Fehlermeldung anzeigen kann.

```c
static void boot_partition(const char *label)
{
    const esp_partition_t *part = esp_partition_find_first(
        ESP_PARTITION_TYPE_APP, ESP_PARTITION_SUBTYPE_ANY, label);

    if (!part) {
        ESP_LOGE(TAG, "Partition '%s' not found", label);
        return;
    }

    esp_err_t err = esp_ota_set_boot_partition(part);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "Failed to set boot partition: %s", esp_err_to_name(err));
        return;
    }

    FACTORY_LOGD(TAG, "Boot partition set to '%s', rebooting...", label);
    esp_restart();
}
```

**Voraussetzung:** Der otadata-Sektor muss durch
`restore_otadata_from_backup()` wiederhergestellt worden sein (siehe
[factory_update_actions_otadata.md](factory_update_actions_otadata.md)),
bevor diese Funktion aufgerufen wird. Ohne gültige otadata kann
`esp_ota_set_boot_partition()` stillschweigend den falschen Slot markieren oder
die Boot-Kette beschädigen.

**Verwendete Partitionsbezeichnungen:**

| Bezeichnung | Slot | Verfügbarkeit |
|---|---|---|
| `"app0"` | Primärer OTA-Slot | Immer vorhanden |
| `"app1"` | Sekundärer OTA-Slot | Nur 8-MB-Boards |

---

### `action_boot_partition(label)` — Boot-Wrapper mit Rückmeldung an die Weboberfläche

**Signatur:** `static void action_boot_partition(const char *label)`

Kapselt `boot_partition()` mit für den Benutzer sichtbarer Rückmeldung: Es zeigt
eine Statusmeldung in Cyan an, wartet 500 ms, damit der Benutzer sie lesen kann,
und delegiert dann an `boot_partition()`. Wenn der Aufruf zurückkehrt
(Fehlerpfad), wird das Menü neu gezeichnet und eine rote Fehlermeldung angezeigt.

```
show_status("Booting <label>...", CYAN)
       │
  vTaskDelay(500 ms)
       │
  boot_partition(label)
       │
  success ──→ [esp_restart — never returns]
  failure ──→ draw_menu() → show_status("<label> not found!", RED)
```

Dies ist die einzige Boot-Aktion, die `execute_selected_action()` bereitgestellt wird; das reine
`boot_partition()`-Primitiv wird aus der Dispatch-Schicht niemals direkt aufgerufen.

---

### `execute_selected_action()` — Zentrale Dispatch-Verzweigung

**Signatur:** `static void execute_selected_action(void)`

Liest `menu_items[menu_selected].action` (ein `menu_action_t`-Enum-Wert, der beim Start von
`app_main` erstellt wird) und leitet an den richtigen Handler weiter.

```c
static void execute_selected_action(void)
{
    switch (menu_items[menu_selected].action) {
        case MENU_ACTION_BOOT_APP0:      action_boot_partition("app0"); break;
        case MENU_ACTION_BOOT_APP1:      action_boot_partition("app1"); break;
        case MENU_ACTION_SD_UPDATE_APP0: action_sd_update("app0");      break;
        case MENU_ACTION_SD_UPDATE_APP1: action_sd_update("app1");      break;
        case MENU_ACTION_SD_UPDATE_RES:  action_sd_update_res();        break;
    }
}
```

`action_sd_update()` und `action_sd_update_res()` sind in
[factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) definiert.

#### `menu_action_t`-Enum

Identisch in der `main.c` jedes Boards definiert:

| Wert | Bedeutung | Verarbeitet durch |
|---|---|---|
| `MENU_ACTION_BOOT_APP0` | Neustart in `app0` | `action_boot_partition("app0")` |
| `MENU_ACTION_BOOT_APP1` | Neustart in `app1` | `action_boot_partition("app1")` |
| `MENU_ACTION_SD_UPDATE_APP0` | `esp3dfw.bin` flashen → `app0` | `action_sd_update("app0")` |
| `MENU_ACTION_SD_UPDATE_APP1` | `esp3dfw.bin` flashen → `app1` | `action_sd_update("app1")` |
| `MENU_ACTION_SD_UPDATE_RES` | `ui_resources.bin` flashen → Partition `ui_resources` | `action_sd_update_res()` |

Einträge für `app1` und das zugehörige SD-Update werden nur dann zu `menu_items[]` hinzugefügt,
wenn beim Start eine `app1`-Partition mittels `esp_partition_find_first()` erkannt wird.
Auf 4-MB-Boards erreicht die Verzweigung diese beiden Fälle nie.

---

## Datenfluss

### Ablauf der Boot-Aktion

```mermaid
sequenceDiagram
    participant Input as factory_input_dispatch<br/>(dispatch_button)
    participant Dispatch as factory_update_actions_dispatch<br/>(execute_selected_action)
    participant Action as action_boot_partition
    participant Prim as boot_partition
    participant OTA as ESP-IDF OTA API
    participant Visual as factory_visual_feedback<br/>(show_status / draw_menu)

    Input->>Dispatch: execute_selected_action()
    Dispatch->>Action: action_boot_partition("app0" | "app1")
    Action->>Visual: show_status("Booting ...", CYAN)
    Action->>Action: vTaskDelay(500 ms)
    Action->>Prim: boot_partition("app0" | "app1")
    Prim->>OTA: esp_partition_find_first()
    alt Partition gefunden
        Prim->>OTA: esp_ota_set_boot_partition()
        Prim->>OTA: esp_restart()
        Note over Prim,OTA: System startet neu - keine Rückkehr
    else Partition nicht gefunden oder OTA-Fehler
        Prim-->>Action: Rückgabe (Fehler)
        Action->>Visual: draw_menu()
        Action->>Visual: show_status("... not found!", RED)
    end
```

### Ablauf der SD-Update-Aktion

```mermaid
sequenceDiagram
    participant Input as factory_input_dispatch
    participant Dispatch as factory_update_actions_dispatch<br/>(execute_selected_action)
    participant SdFlash as factory_update_actions_sd_flash<br/>(action_sd_update / action_sd_update_res)

    Input->>Dispatch: execute_selected_action()
    Dispatch->>SdFlash: action_sd_update("app0" | "app1")<br/>ODER action_sd_update_res()
    Note over SdFlash: Vollständige SD-Flash-Pipeline<br/>Siehe factory_update_actions_sd_flash.md
```

---

## Prozessablauf — Lebenszyklus des vollständigen Recovery-Menüs

```mermaid
flowchart TD
    A([app_main startet]) --> B[restore_otadata_from_backup]
    B --> C[Hardware / LCD / Touch initialisieren]
    C --> D[Partitionen erkennen / menu_items erstellen]
    D --> E[probe_sd_files]
    E --> F[draw_menu]
    F --> G{Ereignisschleife}

    G -->|Encoder- / Taster- / Touch-Ereignis| H{dispatch_button}
    H -->|BTN_1 Hoch| I[menu_move -1]
    H -->|BTN_2 Runter| J[menu_move +1]
    H -->|BTN_3 OK| K["execute_selected_action()"]
    I --> G
    J --> G

    K --> L{menu_action_t}
    L -->|BOOT_APP0| M["action_boot_partition('app0')"]
    L -->|BOOT_APP1| N["action_boot_partition('app1')"]
    L -->|SD_UPDATE_APP0| O["action_sd_update('app0')"]
    L -->|SD_UPDATE_APP1| P["action_sd_update('app1')"]
    L -->|SD_UPDATE_RES| Q[action_sd_update_res]

    M -->|Erfolg| R([esp_restart])
    M -->|Fehler| G
    N -->|Erfolg| R
    N -->|Fehler| G
    O -->|Erfolg| R
    O -->|Fehler| G
    P -->|Erfolg| R
    P -->|Fehler| G
    Q -->|Erfolg| R
    Q -->|Fehler| G

    style K fill:#1a3a5c,color:#7ec8e3
    style M fill:#1a4a2a,color:#90ee90
    style N fill:#1a4a2a,color:#90ee90
    style O fill:#2a2a00,color:#ffd700
    style P fill:#2a2a00,color:#ffd700
    style Q fill:#2a0000,color:#ff8080
    style R fill:#4a0000,color:#ff6060
```

---

## Board-Varianten

Die Dispatch-Logik und die `menu_action_t`-Enum sind auf jedem unterstützten
Board **identisch**. Unterschiede sind boardspezifisch und liegen an anderer
Stelle:

| Aspekt | Was unterscheidet sich | Verantwortlich |
|---|---|---|
| LCD-Treiber | `st7796_init()` / `st7262_init()` / `ili9341_init()` | [factory_hardware_drivers](factory_app.md) |
| Berechnung der Touch-Treffer-Spalten | Boards mit breiter Zeichenfläche verwenden Symbolmittelpunkte anstelle von Bildschirm-Dritteln | [factory_input_dispatch](factory_input_dispatch.md) |
| Recovery-Trigger | Bootloader-Hook (pibot) vs. Software-`[ESP444]FACTORY`-Befehl (alle anderen) | [custom_bootloader](factory_app.md) |
| Verfügbarkeit von `app1` | Menüpunkte werden beim Start bedingt anhand der Partitionserkennung hinzugefügt | `factory_app_entry` (`app_main`) |

Alle Boards verwenden denselben `OTADATA_BACKUP_OFFSET = 0xB000` und
`BACKUP_MAGIC = 0xAA55AA55`. Diese Werte **müssen** exakt mit der `esp444.cpp`
der Haupt-Firmware übereinstimmen.

---

## Abhängigkeiten

### Intern (gleiche Factory-Anwendung)

| Modul | Rolle |
|---|---|
| [factory_update_actions_otadata](factory_update_actions_otadata.md) | Stellt die otadata wieder her, bevor eine Boot-Aktion ausgeführt wird |
| [factory_update_actions_sd_flash](factory_update_actions_sd_flash.md) | Implementiert `action_sd_update()` und `action_sd_update_res()` — die vollständige SD-Flash-Pipeline |
| [factory_input_dispatch](factory_input_dispatch.md) | Ruft `execute_selected_action()` auf, wenn BTN_3 / Touch-OK ausgelöst wird |
| [factory_menu_system](factory_menu_system.md) | Stellt `menu_items[]`, `menu_selected`, `draw_menu()`, `show_status()`, `clear_status()` bereit |
| [factory_visual_feedback](factory_visual_feedback.md) | `draw_flashing_screen()`, `draw_progress()`, `draw_result()` werden von den SD-Flash-Aktionen verwendet |

### Extern (ESP-IDF)

| API | Zweck |
|---|---|
| `esp_partition_find_first()` | Eine OTA-Partition anhand der Bezeichnung finden |
| `esp_ota_set_boot_partition()` | Das Ziel für den nächsten Boot in die otadata schreiben |
| `esp_restart()` | Einen sofortigen Systemneustart auslösen |
| `esp_ota_get_boot_partition()` | Den aktuell aktiven OTA-Slot abfragen (wird von `get_active_ota_label()` für die Menüüberschrift verwendet) |

---

## Zentrale Designentscheidungen

**`boot_partition()` ist bewusst eine Einbahnstraße.**
Bei Erfolg startet es sofort neu. Der UI-bewusste Wrapper `action_boot_partition()`
übernimmt den Fehlerpfad, damit `boot_partition()` minimal bleibt und keine
UI-Angelegenheiten enthält. Jeder Aufrufer, der ein Fallback-Verhalten benötigt,
muss prüfen, ob `boot_partition()` zurückgegeben hat.

**`execute_selected_action()` verwaltet keinen Zustand.**
Es liest nur `menu_items[menu_selected].action` und leitet die Aktion weiter.
Der gesamte SD-Flash-Zustand (Datei-Handles, OTA-Handles, Byte-Zähler, Fortschritt)
liegt in `factory_update_actions_sd_flash`. Der gesamte Zustand des Menü-Cursors
liegt in `factory_menu_system`. Dadurch bleibt die Dispatch-Schicht dünn und
leicht zu überprüfen.

**`app1`-Einträge werden zur Laufzeit ausgelassen, nicht zur Übersetzungszeit.**
Das Flag `has_app1` wird beim Start durch Abfragen der Partitionstabelle gesetzt.
Eine einzige Firmware-Binärdatei funktioniert korrekt sowohl auf 4-MB-Flash-Varianten
(nur app0) als auch auf 8-MB-Flash-Varianten (app0 + app1), ohne dass separate
Builds oder `#ifdef`-Guardianen im Dispatch-Switch nötig wären.

**Otadata muss wiederhergestellt werden, bevor dieses Modul läuft.**
`restore_otadata_from_backup()` wird als allererste Anweisung in `app_main`
aufgerufen, vor der Hardware-Initialisierung. Würde dieser Schritt übersprungen,
würde `esp_ota_set_boot_partition()` in ein veraltetes oder gelöschtes otadata-Sektor
schreiben, sodass das Gerät nach Abschluss der Wiederherstellung nicht korrekt
booten könnte.

**`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` ist in der Factory-sdkconfig erforderlich.**
Das Otadata-Backup bei `0xB000` liegt unterhalb der ersten Partition.
ESP-IDF bricht Flash-Schreibvorgänge in diesen Bereich standardmäßig ab
(`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`). Gefährliche Schreibvorgänge sind
absichtlich aktiviert — die Factory-Anwendung ist ein privilegiertes
Wiederherstellungswerkzeug mit direktem Flash-Zugriff und keine normale
Anwendung im User-Space.

---

## Verwandte Dokumentation

- [factory_update_actions.md](factory_update_actions.md) — übergeordnetes Modul: alle Update-Aktions-Submodule zusammen
- [factory_update_actions_otadata.md](factory_update_actions_otadata.md) — Mechanismus für Otadata-Backup/-Wiederherstellung
- [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) — OTA-Flash-Pipeline für die SD-Karte
- [factory_input_dispatch.md](factory_input_dispatch.md) — Weiterleitung von Button-/Encoder-/Touch-Events, die `execute_selected_action()` aufruft
- [factory_menu_system.md](factory_menu_system.md) — Menüdarstellung, Navigation und das Array `menu_items[]`
- [factory_visual_feedback.md](factory_visual_feedback.md) — Fortschrittsbalken, Ergebnisanzeige und Overlay mit blinkendem Bildschirm
- [factory_app_entry.md](factory_app_entry.md) — `app_main`: Hardware-Initialisierung, Partitionsprüfung und Menüaufbau
