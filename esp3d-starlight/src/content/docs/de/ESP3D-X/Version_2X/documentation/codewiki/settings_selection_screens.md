---
title: "Auswahlbildschirme für Einstellungen"
---

# Auswahlbildschirme für Einstellungen

## Übersicht

Das Modul **Auswahlbildschirme für Einstellungen** ist eine Sammlung von fünf Listenauswahlbildschirmen mit jeweils einer einzigen Aufgabe, mit denen der Benutzer einen Wert aus einer vordefinierten Auswahl an Optionen wählen und in NVS (Non-Volatile Storage) speichern kann. Jeder Bildschirm ist auf [`ListMenuScreen`](UI_Framework_and_Screens.md) aufgebaut und folgt einem strikt einheitlichen Lifecycle-Muster, wodurch sie konsistent, speichersicher und unbedenklich im Zerstören aus LVGL-Event-Callbacks sind.

Die fünf Bildschirme sind:

| Bildschirm | Namespace | Geänderte Einstellung |
|---|---|---|
| Baudrate | `baudrateScreen` | `esp3d_baud_rate` |
| Abfrageintervall | `pollingScreen` | `esp3d_polling_interval` (über den GCode-Handler) |
| Bildschirm-Timeout | `screenTimeoutScreen` | `esp3d_screen_timeout` |
| Ausgabe-Client | `outputSelectionScreen` | `esp3d_output_client` / `esp3d_radio_mode` |
| Sprache | `languagesScreen` | aktives Übersetzungspaket |

---

## Architektur

### Position in der UI-Hierarchie

Die Auswahlbildschirme für Einstellungen sind Blattknoten, die über den Navigationsfluss der Einstellungen erreicht werden:

```
main_screen
  └── settings_screen (circular menu)
        ├── baudrate_screen          ← this module
        ├── output_selection_screen  ← this module
        ├── languages_screen         ← this module
        └── settings_list_screen
              ├── polling_screen              ← this module
              └── screen_timeout_screen (*)   ← this module
                  (* requires ESP3D_BRIGHTNESS_CONTROL_FEATURE)
```

Keiner der Bildschirme in diesem Modul öffnet weitere Unterbildschirme, außer `output_selection_screen`, das vor dem Neustart einen Bestätigungsdialog `message_box_screen` öffnen kann.

### Abhängigkeiten der Komponenten

| Abhängigkeit | Verwendet von |
|---|---|
| `ListMenuScreen` | alle fünf Bildschirme (Basisklasse) |
| `UIManager` (`esp3d_ui.h`) | alle fünf Bildschirme |
| `ESP3DSettings` | baudrate, polling, screen\_timeout, output\_selection |
| `ESP3DTranslationService` | alle fünf Bildschirme (Beschriftungen und Sprachliste) |
| `esp3d_resources` (Symbole) | alle fünf Bildschirme (`back_b`, `ok_b`, `refresh_b`) |
| `message_box_screen` | output\_selection (Bestätigung des Neustarts) |
| `ActivityMonitoring` | screen\_timeout (Live-Aktualisierung des Timeouts) |
| `ESP3DGCodeHandlerService` | polling (Live-Aktualisierung des Intervalls) |
| `ESP3DSerialClient` / `ESP3DUartExtClient` | baudrate (Live-Änderung der Baudrate) |
| `ESP3DNetwork` | output\_selection (Umschalten des Funkmodus) |

---

## Gemeinsamer Bildschirm-Lebenszyklus

Alle fünf Bildschirme implementieren dieselbe Zustandsmaschine, die über gemeinsame Makros
(`ESP3D_TRANSITION_START`, `ESP3D_TRANSITION_RESET`, `ESP3D_CLEANUP_TIMER_BODY`,
`ESP3D_PREPARE_DESTRUCTION_GUARD`, `ESP3D_TRANSITION_TIMER_BODY`) erzwungen wird.

```
create()
  ├── reset transition state  (ESP3D_TRANSITION_RESET)
  ├── build item list
  ├── new ListMenuScreen(...)  [std::nothrow + try/catch]
  ├── ui_manager.registerScreen(type, screen, prepareForDestruction)
  ├── lv_obj_add_event_cb(..., LV_EVENT_DELETE, onScreenDestroy)
  └── move_to_index(initial_selection)

─── user presses Back ───────────────────────────────────────────
  └── onBackButtonRelease()
        └── ESP3D_TRANSITION_START → cleanup_timer_cb scheduled

cleanup_timer_cb()
  ├── prepareForDestruction()
  │     └── screen->prepareForDestruction()   [idempotent guard]
  └── schedule transition_timer_cb(delay)

transition_timer_cb()
  └── createScreen(next_screen_target)   [dispatches to target]

─── LVGL deletes screen object ──────────────────────────────────
  └── onScreenDestroy()
        ├── prepareForDestruction()  (if not already called)
        ├── ui_manager.unregisterScreen(...)
        └── delete instance_ptr; ptr = nullptr
```

### Wichtige Lebenszyklusfunktionen

| Funktion | Rolle |
|---|---|
| `create()` | Erstellt die Elementliste, erzeugt `ListMenuScreen`, registriert sich beim `UIManager` (mit dessen `prepareForDestruction`, damit ein globales Overlay wie der kritische Hinweis den Bildschirm abbauen kann, siehe [ui_core.md](ui_core.md)), hängt den `LV_EVENT_DELETE`-Callback an |
| `onScreenDestroy()` | LVGL-Lösch-Callback: löst `prepareForDestruction()` aus, falls dies noch nicht geschehen ist, deregistriert anschließend und gibt den `ListMenuScreen` frei |
| `prepareForDestruction()` | Idempotent (über `ESP3D_PREPARE_DESTRUCTION_GUARD`): ruft `screen->prepareForDestruction()` auf, um ausstehende LVGL-Timer und Callbacks abzubrechen |
| `cleanup_timer_cb()` | Wird nach dem Loslassen der Taste ausgelöst; ruft `prepareForDestruction()` auf und plant danach `transition_timer_cb` |
| `transition_timer_cb()` | Wird nach `ESP3D_TRANSITION_SCREEN_DELAY_MS` ausgelöst; ruft `createScreen(next_screen_target)` auf |

### Einheitliches Button-Layout

| Position | Standardzuweisung | `languages_screen` |
|---|---|---|
| Taste 1 (links) | OK | Set / Select |
| Taste 2 (Mitte) | *(leer)* | Refresh |
| Taste 3 (rechts) | Back | Back |

### Speichersicherheit

Alle `new`-Aufrufe verwenden `std::nothrow` innerhalb eines `try/catch`-Blocks. Ein nicht abgefangenes `std::bad_alloc` innerhalb eines LVGL-Callbacks würde `std::terminate` aufrufen und den ESP32 zurücksetzen. Bei einem Fehler protokolliert die Funktion den Fehler und kehrt zurück, wobei der vorherige Bildschirm unverändert bleibt.

Auch die Vektoren der Elementliste werden in `try/catch` eingebettet: Schlägt die Speicherverteilung vor dem Ende fehl, erkennt `create()` die leere oder teilweise Liste und kehrt frühzeitig zurück, ohne einen defekten Bildschirm zu erstellen.

### Anzeigemuster für Listenelemente

Der `display*Item()`-Callback jedes Bildschirms folgt demselben Layout:

1. `lv_obj_clean(container)` — vor dem erneuten Zeichnen leeren.
2. Wenn das Element der aktuell aktive Wert ist: `LV_SYMBOL_OK`-Beschriftung bei `LV_ALIGN_LEFT_MID` mit `ESP3D_INDICATOR_SUCCESS_COLOR` erstellen.
3. Textbeschriftung mit dem Versatz `ESP3D_LIST_START_TEXT` und der Auslassungsbehandlung `LV_LABEL_LONG_DOT` erstellen.
4. Rollbalken sowohl an der Beschriftung als auch am Container deaktivieren.

---

## Bildschirmreferenz

### `baudrate_screen`

**Datei:** `main/display/screens/baudrate_screen.cpp`

**Zweck:** Ermöglicht dem Benutzer, eine serielle Baudrate aus `SupportedBaudList` auszuwählen. Die Änderung wird ohne Neustart sofort auf den UART-Treiber angewendet.

#### Struktur der Elemente

```cpp
struct BaudrateItem {
    uint32_t baudrate;   // e.g. 115200
    std::string display; // e.g. "115200 bps"
};
```

#### Datenfluss bei der Auswahl

```
onBaudrateItemClick(item)
  ├── esp3dXsettings.writeUint32(esp3d_baud_rate, value)
  └── serialClient.change_baud_rate(value)        [or uartExtClient if active]
        └── on success → refresh_visible_items()  [update checkmark]
```

#### Hinweise zum Verhalten

- Die Elementliste wird aus den board-spezifischen Compile-Time-Konstanten `SupportedBaudList[]` / `SupportedBaudListSize` aufgebaut.
- Jeder Eintrag wird mit `"<value> bps"` beschriftet, wobei die Übersetzung `ESP3DLabel::bps` verwendet wird.
- Wenn `ESP3D_UART_EXT_FEATURE` aktiviert ist, wird die Änderung der Baudrate live an `uartExtClient.change_baud_rate()` weitergeleitet, sofern dies der aktive Ausgabeclient ist.
- **Navigation:** Zurück → `ESP3DScreenType::settings`

---

### `polling_screen`

**Datei:** `main/display/screens/polling_screen.cpp`

**Zweck:** Ermöglicht dem Benutzer, das Abfrageintervall für den CNC-Statusbericht aus `SupportedPollingList` auszuwählen. Die Änderung wird live über den GCode-Handler-Service angewendet.

#### Struktur der Elemente

```cpp
struct PollingItem {
    uint32_t interval;   // milliseconds; 0 = disabled
    std::string display; // e.g. "200 ms", "1 sec", "None"
};
```

#### Datenfluss bei der Auswahl

```
onPollingItemClick(item)
  └── esp3dGcodeHandler.updateReportingInterval(interval_ms)
        ├── saves to NVS (esp3d_polling_interval)
        ├── updates live reporting timer
        └── on success → refresh_visible_items()  [update checkmark]
```

#### Hinweise zum Verhalten

- Anzeigeformatierung: `0` → `"None"`, `< 1000 ms` → `"X ms"`, `≥ 1000 ms` → `"X sec"`.
- **grblHAL-Einschränkung:** Werte `> 1000 ms` werden aus der Liste übersprungen, da das Auto-Report-Intervall `$481` von grblHAL auf 1000 ms begrenzt ist.
- Der Aufruf `updateReportingInterval()` übernimmt sowohl die NVS-Persistenz als auch die Live-Aktualisierung des Timers in einem Schritt.
- **Navigation:** Back → `ESP3DScreenType::settings_list`

---

### `screen_timeout_screen`

**Datei:** `main/display/screens/screen_timeout_screen.cpp`

**Compile-Guard:** `ESP3D_BRIGHTNESS_CONTROL_FEATURE`

**Zweck:** Erlaubt dem Benutzer, einen Timeout für die automatische Bildschirmabschaltung aus `SupportedTimeoutList` auszuwählen. Die Änderung wird in NVS gespeichert und sofort auf den Abonnenten der Aktivitätsüberwachung angewendet.

#### Struktur der Elemente

```cpp
struct TimeoutItem {
    uint32_t timeout_seconds; // 0 = disabled
    std::string display;      // e.g. "30 sec", "5 min", "1 hour", "None"
};
```

#### Datenfluss bei der Auswahl

```
onTimeoutItemClick(item)
  ├── esp3dXsettings.writeUint32(esp3d_screen_timeout, seconds)
  └── ActivityMonitoring::g_screenSubscriber.setTimeout(seconds * 1000)
        └── on success → refresh_visible_items()  [update checkmark]
```

#### Hinweise zum Verhalten

- Anzeigeformatierung: `0` → `"None"`, `< 60 s` → `"X sec"`, `< 3600 s` → `"X min"`, `≥ 3600 s` → `"X hour"`.
- Der Timeout-Wert wird in Millisekunden umgerechnet, bevor er an `ActivitySubscriber::setTimeout()` übergeben wird.
- Diese Ansicht fehlt im Build, wenn `ESP3D_BRIGHTNESS_CONTROL_FEATURE` nicht definiert ist. Der `settings_list_screen` lässt seinen Menüeintrag unter derselben Bedingung ebenfalls weg.
- **Navigation:** Back → `ESP3DScreenType::settings_list`

---

### `output_selection_screen`

**Datei:** `main/display/screens/output_selection_screen.cpp`

**Compile-Guard:** `(ESP3D_BT_SERIAL_FEATURE || ESP3D_BT_BLE_FEATURE) || ESP3D_WIFI_FEATURE || ESP3D_UART_EXT_FEATURE`

**Zweck:** Ermöglicht dem Benutzer die Auswahl des Ausgabeclients für die CNC-Kommunikation. Seit a14 wird **jede** Änderung in NVS gespeichert und nach einem Board-Neustart wirksam, in jedem Build.

#### Verfügbare Clients (nach Feature-Flag)

| Client-Typ | Feature-Flag | Anzeigetext |
|---|---|---|
| `serial` | immer enthalten | `ESP3DLabel::serial` |
| `bt_serial` | `ESP3D_BT_SERIAL_FEATURE` | `ESP3DLabel::bluetooth` |
| `bt_ble` | `ESP3D_BT_BLE_FEATURE` | `ESP3DLabel::bluetooth_ble` |
| `socket_client` | `ESP3D_SOCKET_CLIENT_FEATURE` | `ESP3DLabel::wifi` |
| `websocket_client` | `ESP3D_WS_CLIENT_SERVICE_FEATURE` | `ESP3DLabel::wifi_websocket` |
| `uart_ext` | `ESP3D_UART_EXT_FEATURE` | `ESP3DLabel::external_module` |

#### Zeilenindikatoren

Der laufende Client (`esp3dCommands.getOutputClient()`) und der gespeicherte (`esp3d_output_client` in NVS) können sich bis zum nächsten Start unterscheiden, daher zeigt jede Zeile einen von drei Zuständen:

| Indikator | Bedeutung |
|---|---|
| `LV_SYMBOL_OK` (Erfolgsfarbe) | Läuft und gespeichert: aktiv und dauerhaft |
| `->` (Erfolgsfarbe) | Läuft, aber für den nächsten Start ist ein anderer Client gespeichert |
| `LV_SYMBOL_WARNING` (Warnfarbe) | Für den nächsten Start gespeichert, läuft noch nicht |

Vor a14 zeigte der gespeicherte Client sofort ein Häkchen, was den Eindruck erweckte, der Wechsel sei bereits erfolgt (Feldbericht 2026-10-14).

#### Entscheidungsablauf bei der Auswahl

```
onOutputItemClick(item)
  ├── [item == running client?]      → beep, return
  ├── [item == client saved in NVS?] → beep, showRestartConfirmation(), return
  ├── writeByte(esp3d_output_client, new_client)
  ├── writeByte(esp3d_radio_mode, derived_radio_mode)
  ├── refresh the visible rows
  └── showRestartConfirmation()
        ├── [confirmed] → show_information("Board will restart...")
        │                  → esp_restart() after 2 s
        └── [cancelled] → stay; the row shows the warning icon
```

Ein Klick auf eine Zeile, die bereits für den nächsten Bootvorgang gespeichert ist, bietet den Neustart erneut an, sodass der Benutzer ihn auch nach dem Abbrechen noch auslösen kann.

#### Geschriebene NVS-Felder

| Feld | Typ | Hinweise |
|---|---|---|
| `esp3d_output_client` | `uint8_t` | Der ausgewählte `ESP3DClientType` |
| `esp3d_radio_mode` | `uint8_t` | Abgeleitet aus dem Client-Typ: `off`, `wifi_sta`, `bluetooth_serial`, `bluetooth_ble` |

#### Hinweise zum Verhalten

- Beide, `esp3d_output_client` und `esp3d_radio_mode`, werden atomar geschrieben, damit sie über Neustarts hinweg konsistent bleiben.
- Jede Änderung erfordert einen Neustart. Der frühere Live-Wechsel zwischen seriell und WiFi wurde entfernt: `setOutputClient()` änderte das Routing sofort, während `setModeAsync()` Sekunden zum Verbinden brauchte, und Bytes, die auf dem alten Kanal noch unterwegs waren, wurden mitten in einer G-code-Zeile abgeschnitten (Feldbericht vom 2026-10-14). BT und UART Ext brauchten immer einen Neustart (Funkschicht, Client-Auswahl beim Booten). Der alte Zweig für die Live-Übernahme ist weiterhin im Quellcode enthalten, aber nicht erreichbar (`constexpr bool needs_restart = true`).
- `esp3d_radio_mode` wird aus dem Client abgeleitet: `bluetooth_serial` / `bluetooth_ble` für BT, `wifi_sta` für Socket- und WebSocket-Clients, `off` andernfalls. In Debug-Builds, die über das Netzwerk loggen (`ESP3D_LOG_BACKEND` 3 = telnet oder 4 = WebSocket), wird der aktuelle Funkmodus für seriell / UART Ext beibehalten, damit die Logs erreichbar bleiben.
- Der Funktionszeiger `prepareForDestruction` wird an `message_box_screen` übergeben, damit der aktuelle Bildschirm ordnungsgemäß abgebaut wird, bevor der Dialog erscheint.
- **Navigation:** Back → `ESP3DScreenType::settings`

---

### `languages_screen`

**Dateien:** `main/display/screens/languages_screen.cpp`, `main/display/screens/languages_screen.h`

**Zweck:** Ermöglicht dem Benutzer, eine Oberflächensprache aus den Sprachpaketen auszuwählen, die in der Partition `ui_resources` gespeichert sind. Die Änderung wird sofort übernommen — ein Neustart ist nicht erforderlich. Die Titelleiste aktualisiert sich selbst, um die neue Sprache widerzuspiegeln.

#### Struktur `LanguageInfo` (aus `languages_screen.h`)

```cpp
struct LanguageInfo {
    std::string code;    // e.g. "fr-fr", "default"
    std::string display; // e.g. "Français", "English"

    LanguageInfo(const std::string& c, const std::string& d) : code(c), display(d) {}
};
```

#### Datenfluss

```
create()
  └── build_language_list()
        ├── esp3dTranslationService.getLanguagesList()
        └── populate scanned_languages_ from values[] + labels[]
  └── ListMenuScreen(...)
  └── onScreenCreated() → select_current_language()

─── user taps item or Set button ────────────────────────────────
onLanguageItemClick(item)
  └── ui_manager.setLanguage(code)
        ├── on success → update_title_text(translate(select_language))
        └── refresh_visible_items()   [update checkmark]

─── user presses Refresh button ─────────────────────────────────
onRefreshButtonRelease()
  └── refresh_language_list()
        ├── build_language_list()          [re-read partition slots]
        ├── updateItemList(...)
        └── select_current_language()      [scroll to active entry]
```

#### Hinweise zum Verhalten

- Die Sprachdaten stammen aus `esp3dTranslationService`, das die verfügbaren Sprachslots direkt aus der Partition `ui_resources` liest — es ist kein Dateisystem-Scan erforderlich und der Vorgang erfolgt sofort.
- `select_current_language()` scrollt die Liste zu dem Eintrag, dessen `code` mit `esp3dTranslationService.getLanguageCode()` übereinstimmt, mit `"default"` als Fallback, falls keiner gesetzt ist.
- Nach einer Sprachänderung wird `update_title_text()` mit dem neu übersetzten Label `select_language` aufgerufen, damit der Titel der Ansicht sofort die neue Sprache widerspiegelt.
- Die Refresh-Schaltfläche liest die Partition erneut ein, falls ein Sprachpaket über ein SD-Karten-Update hinzugefügt wurde, ohne dass neu gestartet wurde.
- **Navigation:** Back → `ESP3DScreenType::settings`

---

### `range_editor_screen`

**Dateien:** `main/display/screens/range_editor_screen.cpp`, `main/display/screens/range_editor_screen.h` (neu in a14)

**Zweck:** Allgemeiner Editor für einen begrenzten Ganzzahlwert (zum Beispiel 0–100). Ein Bogen zeigt den Wert innerhalb seines Bereichs, mit dem Titel oben und in der Mitte einer optionalen Beschreibung des aktuellen Werts sowie dem Wert selbst. Es ist kein `ListMenuScreen`.

#### Bedienelemente

| Eingabe | Aktion |
|---|---|
| Drehung des Encoders | Wert − / + ein `step` pro Rasterung |
| Tasten 0 / 2 (links / rechts) | `-` / `+` oder `Set` / `Back` |
| Taste 1 (Mitte) | Wechselt die Tasten 0 / 2 zwischen den beiden Modi (öffnet im Modus `-` / `+`) |
| Touch | Der Bogen kann gezogen werden |

#### `RangeEditorScreenData`

| Feld | Rolle |
|---|---|
| `title`, `unit` | Wird über dem Bogen angezeigt / an den Wert angehängt (zum Beispiel `%`). Der Titel wird in `rangeEditorScreen::shared_title` kopiert, weil `translate()` einen gemeinsamen Puffer zurückgibt |
| `min_value`, `max_value`, `step`, `value` | Bereich, Änderung pro Rasterung oder Tastendruck, Anfangswert (begrenzt) |
| `describe(value, user_data)` | Optionaler Text für den aktuellen Wert |
| `on_change(value, user_data)` | Optionale Live-Vorschau bei jeder Änderung (zum Beispiel Helligkeit) |
| `on_set(value, user_data)` | Wird bei Set mit dem endgültigen Wert aufgerufen: hier speichern |
| `on_back(initial_value, user_data)` | Optional, wird bei Back aufgerufen (zum Beispiel eine Vorschau zurücknehmen) |
| `return_screen` | Ansicht, die nach Set oder Back geöffnet wird |
| `prepare_current_screen_destruction` | Aufräumfunktion des Aufrufers, wird in einem 0-ms-Timer ausgeführt, bevor der Editor erstellt wird |

#### Lebenszyklus

Dasselbe Muster wie `inputScreen` / `messageBoxScreen` ([screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md), Muster 3): Der Aufrufer ruft `rangeEditorScreen::create(data)` direkt aus seinem Click-Handler auf (kein `ESP3D_TRANSITION_START`). Die Aufräumfunktion des Aufrufers läuft in einem 0-ms-Timer, danach wird der Editor in einem verzögerten Timer erstellt. Set und Back kehren mit dem standardmäßigen `ESP3D_TRANSITION_START`-Ablauf zu `return_screen` zurück. Der Bogen verwendet `applyRangeArcStyle()` ([ui_core.md](ui_core.md)).

Aktueller Aufrufer: `settings_list_screen` → `onWheelSensitivityClick()` (`ESP3D_HARDWARE_ENCODER_FEATURE`), das `esp3d_jog_wheel_sensitivity` bearbeitet (0 = klassischer Jog, 1–100 = proportional, siehe [handwheel_jog.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md)).

---

## Referenz der Aufrufer

Die folgende Tabelle fasst zusammen, von wo aus die einzelnen Ansichten geöffnet werden und welche Funktion den Übergang auslöst.

| Ansicht | Geöffnet aus | Auslösende Funktion |
|---|---|---|
| `baudrate_screen` | `settings_screen` | Callback des Menüeintrags für die Baudrate |
| `output_selection_screen` | `settings_screen` | Callback des Menüeintrags für den Output-Client |
| `languages_screen` | `settings_screen` | Callback des Menüeintrags für die Sprache |
| `polling_screen` | `settings_list_screen` | `onPollingClick()` |
| `screen_timeout_screen` | `settings_list_screen` | `onScreenTimeoutClick()` |
| `range_editor_screen` | `settings_list_screen` | `onWheelSensitivityClick()` (direktes `create()`, siehe oben) |

Alle Aufrufer der Listenansichten verwenden das Makro `ESP3D_TRANSITION_START`, das die aktuelle Scrollposition (`last_selected_index`) speichert, die aufrufende Ansicht für die Zerstörung vorbereitet und die Erstellung der Zielansicht über `transition_timer_cb` einplant.

---

## Verwandte Dokumentation

- **[UI_Framework_&_Screens](UI_Framework_and_Screens.md)** — `ListMenuScreen`, `UIManager`, Makros für den Lebenszyklus von Ansichten, Basisklasse `GenericScreen`
- **[Core_Platform_&_Infrastructure](Core_Platform_and_Infrastructure.md)** — `ESP3DSettings` (NVS lesen/schreiben), `ESP3DTranslationService`
- **[Communication_Transports](Communication_Transports.md)** — `ESP3DSerialClient` (`change_baud_rate`), `ESP3DSocketClient`, `ESP3DBTSerialClient`
- **[Network_&_Web_Services](Network_and_Web_Services.md)** — `ESP3DNetwork` (`setModeAsync`)
- **[CNC_Firmware_Integration](CNC_Firmware_Integration.md)** — `ESP3DGCodeHandlerService` (`updateReportingInterval`)
- **[screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)** — Vollständige Referenz zur Architektur der Ansichten
- **[screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)** — Timing der Übergänge und Details zu den Makros
- **[ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md)** — Style-Tokens und Verwendung von `applyLabelStyle` / `applyListNodeStyle`
- **[theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md)** — `ESP3D_INDICATOR_SUCCESS_COLOR` und verwandte Farb-Tokens
- **[development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)** — Partition `ui_resources`: Binärformat von Sprachpaketen und Arbeitsablauf für das SD-Karten-Update
