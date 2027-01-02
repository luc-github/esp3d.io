---
title: "Navigationsbildschirme"
---

# Navigationsbildschirme

> **Modul:** `cnc_shared > navigation_screens`
> **Dateien:** `main/display/cnc/screens/main_screen.cpp`, `main/display/cnc/screens/information_screen.cpp`

---

## Übersicht

Das Modul `navigation_screens` enthält die beiden Bildschirme, die die Navigationsebene oberster Ebene der CNC-Handbediengerät-UI bilden.

- **Hauptbildschirm** — radialer Knotenpunkt; erster Bildschirm nach dem Splash. Bietet Zugriff auf alle Funktionbildschirme über ein kreisförmiges Menü. Beherbergt die Overlay-Komponenten für den Verbindungsstatus und den Firmware-Status. Besitzt die für den Benutzer sichtbare Sperrtaste und reagiert in Echtzeit auf Änderungen der CNC-Verbindung.
- **Informationsbildschirm** schreibgeschütztes Systeminformationspanel; Zugriff über Abschnitt 1 des Hauptbildschirms. Zeigt acht beschriftete Zeilen mit statischen oder zur Laufzeit ermittelten Daten an.

Beide Bildschirme folgen dem sicheren Übergabeprotokoll und bauen auf der Bildschirm-Basisinfrastruktur auf. Keiner der beiden Bildschirme nimmt innerhalb eines LVGL-Event-Callbacks eine Änderung an der UI vor.

---

## Position im Bildschirmbaum

```
Splash
  └── Main  ←── this module
        ├── Settings
        ├── Information  ←── this module
        ├── Status
        ├── Jog
        ├── Files
        ├── Macros        (optional, NVS flag)
        ├── Probe         (optional, NVS flag)
        └── Change Tool   (optional, NVS flag; disabled for GRBL targets)
```

---

## Hauptbildschirm

### Dateien

| Datei | Namespace |
|---|---|
| `main/display/cnc/screens/main_screen.h` | `mainScreen` |
| `main/display/cnc/screens/main_screen.cpp` | `mainScreen` |

### Öffentliche API

```cpp
namespace mainScreen {
    void create();
}
```

`create()` ist der einzige öffentliche Einstiegspunkt. Es wird von `createScreen(ESP3DScreenType::main)` aus dem Übergangssystem aufgerufen.

---

### Basisklasse

`CircularMenuScreen` — ergänzt der `GenericScreen`-Grundlage einen radialen Bereichsauswähler (`CircularMenuComponent`). Siehe [ui_core.md](ui_core.md) für die Basisinfrastruktur der Bildschirme.

---

### Bereiche des Circular-Menüs

Der Hauptbildschirm definiert 8 Bereiche in einem festen `circular_menu_section_conf_t`-Array. Der Bereichsindex wird direkt in `onMenuSectionRelease` auf den `ESP3DScreenType` abgebildet:

| Index | Symbol | Beschriftung | Zielbildschirm | Sperrabhängig | Aktiviert |
|:---:|---|---|---|:---:|---|
| 0 | `settings_m` | `ESP3DLabel::settings` | `settings` | Nein | Immer |
| 1 | `information_m` | `ESP3DLabel::information` | `information` | Nein | Immer |
| 2 | `positions_m` | `ESP3DLabel::status` | `status` | Nein | Immer |
| 3 | `jog_m` | `ESP3DLabel::jog` | `jog` | **Ja** | Immer |
| 4 | `files_m` | `ESP3DLabel::files` | `files` | **Ja** | Immer |
| 5 | `macros_m` | `ESP3DLabel::macros` | `macros` | **Ja** | NVS `esp3d_macros_enabled` |
| 6 | `probe_m` | `ESP3DLabel::probe` | `probe` | **Ja** | NVS `esp3d_probe_enabled` |
| 7 | `changetool_m` | `ESP3DLabel::change_tool` | `change_tool` | **Ja** | NVS `esp3d_change_tool_enabled`; für `TARGET_IS_GRBL` immer **`false`** |

Die Bereiche 0–2 sind unabhängig vom Sperrzustand zugänglich. Die Bereiche 3–7 sind deaktiviert, wenn die Benutzeroberfläche gesperrt ist. Die Bereiche 5–7 können zur Laufzeit zusätzlich durch NVS-Einstellungen entfernt werden.

Wenn das Menü erstmals angezeigt wird, wählt `activateFirstAllowedSection()` den ersten Bereich aus, der sowohl aktiviert als auch unter dem aktuellen Sperrzustand zulässig ist.

---

### Virtuelle Tasten

| Button-Index | Rolle | Symbol | Bedingung |
|:---:|---|---|---|
| 0 (Taste 1) | OK — bestätigt den hervorgehobenen Bereich | `ok_b` | Immer sichtbar |
| 1 (Taste 2) | Leer (keine Aktion) | — | Immer leer |
| 2 (Taste 3) | Sperren / Entsperren umschalten | `lock_b` / `unlock_b` | Nur sichtbar, wenn verbunden und `getHideLock()` false ist |

**Verhalten der OK-Taste:** `onOKButtonPress` ruft `simulate_click()` für den aktuellen Bereich auf, wenn die Aktion erlaubt ist; `onOKButtonRelease` ruft `releaseSection()` auf, um die Tipp-Geste abzuschließen.

**Verhalten der Sperrtaste:** `onLockButtonPress` schaltet `userSetLockState()` sofort um, aktualisiert das Symbol der Taste, führt `activateFirstAllowedSection()` erneut aus und gibt `ESP3D_LOCK_BEEP` oder `ESP3D_UNLOCK_BEEP` aus (a14: Entsperren hat ein eigenes Sound-Ereignis, zuvor wurde der Auswahlsignalton verwendet). Der Sperrzustand wird über `UIManager` gespeichert.

---

### Sperrsystem mit Verbindungsbezug

Der Hauptbildschirm verwaltet zwei unabhängige Sperrebenen über `UIManager`:

| Ebene | Gespeichert | Festgelegt durch | Gelöscht durch |
|---|:---:|---|---|
| **Benutzersperre** (`userSetLockState`) | Ja (NVS) | Drücken der Sperrtaste | Drücken der Sperrtaste |
| **Systemsperre** (`systemSetLockState`) | Nein | Trennungsereignis | Verbindungsereignis |

`getLockState()` gibt `true` zurück, wenn eine der beiden Ebenen aktiv ist.

**Zum Zeitpunkt von `create()`:**
1. `locked_at_startup_` erfasst den aktuellen Benutzersperrzustand aus NVS.
2. Wenn die CNC-Verbindung bereits `"C"` (Connected) ist, wird die Systemsperre sofort aufgehoben und die Benutzersperre auf `locked_at_startup_` wiederhergestellt.
3. Wenn keine Verbindung besteht, wird die Systemsperre auf `true` gesetzt und die Sperrtaste ausgeblendet.

**Bei Änderung des Verbindungsstatus** (`onConnectionStatusUpdate`):

```
status == "C"  →  systemSetLockState(false)
               →  userSetLockState(locked_at_startup_)
               →  show lock button
               →  update button icon to current user lock state

status != "C"  →  hide lock button
               →  systemSetLockState(true)
```

`ESP3D_NO_CONNECTION_LOCK_FEATURE` (Flag für den Entwicklungsbau): erzwingt `is_connected = true`, damit die Sperrtaste immer angezeigt wird und auch ohne aktive CNC-Verbindung getestet werden kann. Die Systemsperre selbst bleibt gelöst.

---

### Registrierung des Werts `server_status`

`onScreenCreated()` registriert sich bei `ESP3DValuesIndex::server_status` über `esp3dXValues.subscribe()`. Der Callback `onConnectionStatusUpdate` wird bei jeder Statusänderung ausgelöst:

| Wert | Bedeutung |
|---|---|
| `"C"` | Mit CNC verbunden |
| `"T"` | Versuch (Verbindungsaufbau) |
| `"U"` | Unbekannt |
| `"?"` | Getrennt / Verbindung verloren |

Die Registrierung wird in `prepareForDestruction()` über `esp3dXValues.unsubscribe()` entfernt, bevor LVGL-Objekte ungültig gemacht werden. Siehe [values.md](values.md) für das vollständige `ESP3DValues`-Registrierungssystem.

---

### Overlay-Komponenten

Zwei Overlay-Komponenten werden innerhalb von `main_screen_obj_instance->getContainer()` erstellt:

| Komponente | Klasse | Fehlerverhalten |
|---|---|---|
| `ConnectionStatusComponent` | `components/connection_status.h` | Degradierter Betrieb: Ansicht bleibt nutzbar, Overlay wird weggelassen |
| `FirmwareStatusComponent` | `components/firmware_status.h` | Degradierter Betrieb: Ansicht bleibt nutzbar, Overlay wird weggelassen |

Beide Komponenten erhalten `prepareForDestruction` als Callback, sodass sie aus ihren eigenen Event-Handlern einen Ansichtswechsel zurück zu `ESP3DScreenType::main` einleiten können, ohne einen rohen Zeiger auf den Namenspace der Ansicht zu halten. Siehe [ui_components.md](ui_components.md).

Reihenfolge der Zerstörung in `onScreenDestroy`:
1. `connection_status_component` wird zuerst gelöscht.
2. `firmware_status_component` wird zweitens gelöscht.
3. Die Ansicht wird von `UIManager` abgemeldet.
4. `main_screen_obj_instance` wird zuletzt gelöscht.

---

### ActivityMonitoring

`ActivityMonitoring::setup()` wird in `create()` aufgerufen, nicht in der Splash-Ansicht. Das ist absichtlich: Die Aktivitätsüberwachung darf nicht starten, bevor die Hauptansicht bereit ist, denn ihre Idle-Callbacks können Ansichtswechsel auslösen. Siehe [activity_monitoring.md](activity_monitoring.md).

---

### Statusvariablen auf Modulebene

```cpp
lv_timer_t *transition_timer;                    // created by cleanup_timer_cb
static lv_timer_t *cleanup_timer;                // created by ESP3D_TRANSITION_START
static bool is_prepared_for_destruction_;
static bool cleanup_executed_;
static ESP3DScreenType next_screen_target;
ConnectionStatusComponent *connection_status_component;
FirmwareStatusComponent   *firmware_status_component;
CircularMenuScreen        *main_screen_obj_instance;
static bool locked_at_startup_;                  // user lock state captured at create()
```

---

### Lebenszyklus

```
mainScreen::create()
    │
    ├── ActivityMonitoring::setup()
    ├── ESP3D_TRANSITION_RESET(...)          reset transition state
    ├── locked_at_startup_ = userGetLockState()
    ├── [optional] systemSetLockState(true)  if not connected at creation
    ├── new (nothrow) CircularMenuScreen(...)  LVGL screen + menu
    ├── showMenu()
    ├── new (nothrow) ConnectionStatusComponent(...)  overlay (degraded on failure)
    ├── new (nothrow) FirmwareStatusComponent(...)    overlay (degraded on failure)
    ├── ui_manager.registerScreen(main, ...)
    ├── lv_obj_add_event_cb(..., LV_EVENT_DELETE, onScreenDestroy)
    └── onScreenCreated()
            ├── esp3dXValues.subscribe(server_status, onConnectionStatusUpdate)
            ├── sync lock state with current server_status
            ├── configure lock button visibility
            └── activateFirstAllowedSection()

--- user selects a menu section ---

onMenuSectionRelease(section_id, duration_ms)
    └── ESP3D_TRANSITION_START(cleanup_timer, ..., cleanup_timer_cb)

cleanup_timer_cb()  [0 ms — runs outside LVGL event context]
    └── ESP3D_CLEANUP_TIMER_BODY(...)
            ├── prepareForDestruction()
            │       ├── esp3dXValues.unsubscribe(server_status, ...)
            │       ├── connection_status_component->prepareForDestruction()
            │       ├── firmware_status_component->prepareForDestruction()
            │       └── screen->prepareForDestruction()
            └── lv_timer_create(transition_timer_cb, ESP3D_TRANSITION_SCREEN_DELAY_MS)

transition_timer_cb()  [ESP3D_TRANSITION_SCREEN_DELAY_MS later]
    └── createScreen(next_screen_target)

--- LVGL destroys the old screen object ---

onScreenDestroy(LV_EVENT_DELETE)
    ├── [emergency] prepareForDestruction() if not already called
    ├── delete connection_status_component
    ├── delete firmware_status_component
    ├── ui_manager.unregisterScreen(main)
    └── delete main_screen_obj_instance
```

---

### Sicherheit bei der Speicherallokierung

`CircularMenuScreen`, `ConnectionStatusComponent` und `FirmwareStatusComponent` werden alle mit `new (std::nothrow)` innerhalb eines `try/catch` alloziert. Ein nicht abgefangenes `std::bad_alloc` im LVGL-Task-Kontext würde `std::terminate` aufrufen und das Board neu starten.

- Fehlerfall von `CircularMenuScreen` → `create()` kehrt früh zurück; es wird keine Ansicht angezeigt.
- Fehlerfall eines der beiden Overlays → die Ansicht läuft im eingeschränkten Modus weiter; es wird keine Exception geworfen.
- Fehlerfall von `ui_manager.registerScreen` → `std::runtime_error` wird geworfen (fatal; die Ansicht kann ohne UIManager-Registrierung nicht funktionieren).

---

## Informationsansicht

### Dateien

| Datei | Namespace |
|---|---|
| `main/display/cnc/screens/information_screen.h` | `informationScreen` |
| `main/display/cnc/screens/information_screen.cpp` | `informationScreen` |

### Öffentliche API

```cpp
namespace informationScreen {
    void create();
}
```

### Basisklasse

`GenericScreen` — Basisklasse, die LVGL-Bildschirm, Vollbild-Container und virtuelle Tasten bereitstellt. Keine Drehgeber-Menü-Komponente. Siehe [ui_core.md](ui_core.md).

---

### Virtuelle Tasten

| Tastenindex | Rolle | Symbol |
|:---:|---|---|
| 0 (Taste 1) | Leer | — |
| 1 (Taste 2) | Leer | — |
| 2 (Taste 3) | Zurück → kehrt zu `main` zurück | `back_b` |

`onBackButtonPress` gibt `ESP3D_BACK_BEEP` wieder. `onBackButtonRelease` ruft `ESP3D_TRANSITION_START` mit dem Ziel `ESP3DScreenType::main` auf (definiert über die Konstante `RETURN_SCREEN`).

---

### Inhaltszeilen

Der Bildschirm rendert 8 linksbündige Beschriftungen, die vertikal übereinander angeordnet sind mit:

```cpp
const int line_height = ESP3D_MENU_LINE_HEIGHT - 1;
```

Die Verringerung um 1 px verhindert, dass die letzte Zeile (Achsenanzahl) an der Unterkante des Containers abgeschnitten wird.

**Zeilenplatzierung (a14):** Jedes Label wird von `placeInfoLine()` platziert: volle Containerbreite (zur Layout-Zeit aufgelöst, folgt also der Rotation des Containers), der frühere linke Versatz (`ESP3D_BUTTON_VERTICAL_OFFSET`) als linker und rechter Innenabstand, eine maximale Höhe von einer Zeile und `LV_LABEL_LONG_DOT`, damit ein langer Text mit `...` endet, anstatt über den Bildschirm hinauszufließen (der long-Modus benötigt eine begrenzte Höhe, sonst wird das Label umgebrochen).

| Zeile | Label-Schlüssel | Datenquelle | Fallback |
|:---:|---|---|---|
| 0 | `version` | `ESP3D_X_VERSION` (Konstante zur Kompilierzeit) | — |
| 1 | `target_firmware` | `ESP3DValuesIndex::fw_version` → `target_fw_info` | `ESP3D_TARGET_NAME` |
| 2 | `unit` | `ESP3DValuesIndex::current_unit` (`"1"` = Zoll, sonst mm) | — |
| 3 | `communications` | `esp3dCommands.getOutputClient()` (switch + Compile-Guards) | `"???"` |
| 4 | `board_name` | `ESP3DValuesIndex::board_name` → `target_fw_info` | `ESP3D_TARGET_NAME` |
| 5 | `ui_language` | `esp3dTranslationService.translate(ESP3DLabel::language)` | — |
| 6 | `lock_state` | `ui_manager.getLockState()` | — |
| 7 | `axis_count` | `ESP3DValuesIndex::axis_count` | — |

**Zielfirmware (Zeile 1) und Boardname (Zeile 4)** verwenden denselben zweistufigen Fallback: Primärer Wert → `target_fw_info` → `ESP3D_TARGET_NAME`. Der Fallback wird ausgelöst, wenn der Wert leer ist oder `"?"` (noch nicht vom CNC-Controller empfangen).

Alle Beschriftungstexte werden zum Zeitpunkt von `create()` aufgelöst. Der Bildschirm ist statisch — die Werte werden nicht aktualisiert, solange er angezeigt wird. Wenn man navigiert und zurückkehrt, werden neue Werte angezeigt.

---

### Abbildung des Kommunikationsmodus

Zeile 3 wird aus `esp3dCommands.getOutputClient()` mit Compile-Time-Guards aufgebaut:

| `ESP3DClientType` | Angezeigte Zeichenkette | Guard |
|---|---|---|
| `serial` | `ESP3DLabel::serial` | immer |
| `uart_ext` | `ESP3DLabel::external_module` | `#if ESP3D_UART_EXT_FEATURE` |
| `bt_serial` | `ESP3DLabel::bluetooth` | immer |
| `bt_ble` | `ESP3DLabel::bluetooth_ble` | immer |
| `socket_client` | `ESP3DLabel::socket_tcp` | `#if ESP3D_SOCKET_CLIENT_FEATURE` |
| `websocket_client` | `ESP3DLabel::wifi_websocket` | `#if ESP3D_WS_CLIENT_SERVICE_FEATURE` |
| default | `"???"` | — |

Die Implementierung von `getOutputClient()` finden Sie in [esp3d_commands.md](esp3d_commands.md).

---

### Lebenszyklus

```
informationScreen::create()
    │
    ├── ESP3D_TRANSITION_RESET(...)
    ├── new (nothrow) GenericScreen(...)
    ├── showContainerFrame(true)
    ├── [create 8 lv_label objects with line_height stride]
    ├── ui_manager.registerScreen(information, ...)
    ├── lv_obj_add_event_cb(..., LV_EVENT_DELETE, onScreenDestroy)
    └── rotateContainer(ui_manager.getOrientationAngle())

--- back button release ---

onBackButtonRelease()
    └── ESP3D_TRANSITION_START(cleanup_timer, ..., RETURN_SCREEN=main)

cleanup_timer_cb()  [0 ms]
    └── prepareForDestruction()
            └── screen->prepareForDestruction()
        lv_timer_create(transition_timer_cb, ESP3D_TRANSITION_SCREEN_DELAY_MS)

transition_timer_cb()
    └── createScreen(ESP3DScreenType::main)

onScreenDestroy(LV_EVENT_DELETE)
    ├── [emergency] prepareForDestruction() if not already called
    ├── ui_manager.unregisterScreen(information)
    └── delete information_screen_obj_instance
```

`rotateContainer()` wird aufgerufen, nachdem alle LVGL-Objekte erstellt wurden, damit die Orientierungstransformation in einem Schritt auf den vollständig erstellten Container angewendet wird.

---

### Sicherheit bei der Allokierung

Die `GenericScreen`-Instanz verwendet `new (std::nothrow)` mit einer expliziten Prüfung auf null/Gültigkeit. Bei einem Fehler löscht `create()` das teilweise erstellte Objekt und kehrt frühzeitig zurück (kein Throw). Der Bildschirm wird einfach nicht angezeigt. Ein Fehler von `registerScreen` löst einen `std::runtime_error` aus.

---

## Gemeinsames Übergangsmuster

Beide Bildschirme implementieren das identische Zwei-Timer-Protokoll:

```
button release  (runs inside LVGL event dispatch — nothing can be invalidated here)
    └── ESP3D_TRANSITION_START  →  creates cleanup_timer (0 ms)

cleanup_timer_cb  (next LVGL scheduler cycle — safe to invalidate objects)
    ├── prepareForDestruction()
    └── creates transition_timer (ESP3D_TRANSITION_SCREEN_DELAY_MS)

transition_timer_cb
    └── createScreen(next_screen_target)

LV_EVENT_DELETE  (LVGL tears down the old screen object)
    └── deallocate objects + unregister from UIManager
```

Der 0-ms-Cleanup-Timer ist zwingend erforderlich, da `prepareForDestruction()` LVGL-Objekte ungültig macht, auf die das Eingabegerät (`indev`) während des aktuellen Ticks möglicherweise noch verweist. Die Verzögerung auf den nächsten LVGL-Zyklus stellt sicher, dass der Event-Handler abgeschlossen ist, bevor irgendwelche Objekte berührt werden.

Wichtige Makros:

| Makro | Zweck |
|---|---|
| `ESP3D_TRANSITION_RESET` | Initialisiert den gesamten Übergangsstatus bei `create()` mit Nullen |
| `ESP3D_TRANSITION_START` | Schützt gegen einen doppelten Start; erstellt `cleanup_timer` |
| `ESP3D_CLEANUP_TIMER_BODY` | Rumpf des 0-ms-Timers; ruft `prepareForDestruction()` auf und erstellt anschließend `transition_timer` |
| `ESP3D_TRANSITION_TIMER_BODY` | Rumpf des Verzögerungstimers; ruft `createScreen()` auf |
| `ESP3D_PREPARE_DESTRUCTION_GUARD` | Idempotenz-Schutz am Anfang von `prepareForDestruction()` |

---

## Verwandte Dokumentation

- [ui_core.md](ui_core.md) — Basisklassen `GenericScreen` und `CircularMenuScreen`
- [ui_components.md](ui_components.md) — `ConnectionStatusComponent` und `FirmwareStatusComponent`
- [system_lifecycle_screens.md](system_lifecycle_screens.md) — Startbildschirm und Boot-Sequenz
- [settings_selection_screens.md](settings_selection_screens.md) — Einstellungen-Bildschirm (Abschnitt 0 des Hauptmenüs)
- [values.md](values.md) — Registrierungssystem von `ESP3DValues`, Index `server_status`
- [translations.md](translations.md) — `ESP3DLabel`-Schlüssel und Übersetzungsdienst
- [activity_monitoring.md](activity_monitoring.md) — `ActivityMonitoring::setup()`, das hier aufgerufen wird
- [esp3d_commands.md](esp3d_commands.md) — `getOutputClient()`, verwendet im Informationsbildschirm


## Designdokumente (Repository)

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
