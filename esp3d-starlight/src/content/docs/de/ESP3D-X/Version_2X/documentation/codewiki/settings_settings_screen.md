---
title: "settings_settings_screen"
---

# settings_settings_screen

## Einführung

`settings_settings_screen` ist die **Konfigurationsansicht des CNC-Handbediengeräts auf oberster
Ebene**. Sie zeigt ein kreisförmiges (radiales) Menü, in dem jeder Kreisabschnitt einem
konfigurierbaren Aspekt des Handbediengeräts zugeordnet ist — von kosmetischen Auswahlmöglichkeiten
(Design, Sprache, Hintergrundbeleuchtung) bis zur Datenübertragung (serielle Baudrate,
Bluetooth-Gerätesuche, WiFi-Server-Suche) und zu destruktiven Aktionen (Werksreset, Werksneustart).

**Quelldatei:** `main/display/cnc/screens/settings_screen.cpp`

Die Ansicht basiert auf [`CircularMenuScreen`](screen_base_infrastructure.md) und erbt daher die
Standard-Infrastruktur für radiale Navigation, zweistufiges Abbauen sowie Encoder-/Touch-Ziehen.
Sie enthält außerdem zwei Overlay-Komponenten — `ConnectionStatusComponent` und
`FirmwareStatusComponent` — konsistent mit anderen CNC-Arbeitsansichten.

---

## Architekturübersicht

```mermaid
graph TD
    subgraph cnc_shared["cnc_shared (UI_Framework_&_Screens)"]
        SS["settingsScreen::create()\nmain/display/cnc/screens/settings_screen.cpp"]
        CMS["CircularMenuScreen\n(Basisklasse)"]
        GS["GenericScreen\n(Basisklasse)"]
        CSC["ConnectionStatusComponent"]
        FSC["FirmwareStatusComponent"]
    end

    subgraph child_screens["Untergeordnete Ansichten"]
        LANG["languages_screen"]
        SLS["settings_list_screen"]
        BR["baudrate_screen"]
        WS["wifi_scan_screen"]
        BT["scan_bt_screen"]
        SRV["server_scan_screen"]
        OPS["output_selection_screen"]
        MB["message_box_screen"]
    end

    subgraph parent["Übergeordneter Bildschirm"]
        MAIN["main_screen"]
    end

    subgraph settings_nvm["Dauerhafter Speicher"]
        NVS["ESP3DSettings (NVS)\nesp3d_output_client\nesp3d_brightness_level\nesp3d_hide_lock\nesp3d_orientation\nesp3d_theme"]
    end

    MAIN -->|"navigiert zu"| SS
    SS --> CMS --> GS
    SS -->|"überlagert"| CSC
    SS -->|"überlagert"| FSC
    SS -->|"Abschnitt Sprache"| LANG
    SS -->|"Abschnitt Settings Editor"| SLS
    SS -->|"Ausgabe-Konfiguration seriell/uart"| BR
    SS -->|"Ausgabe-Konfiguration wifi/ws"| WS
    SS -->|"Ausgabe-Konfiguration BT"| BT
    SS -->|"Abschnitt Server Scan"| SRV
    SS -->|"Abschnitt Auswahl der Ausgabe"| OPS
    SS -->|"Bestätigung"| MB
    SS -->|"Lesen/Schreiben"| NVS
```

## Abschnittsübersicht

Das kreisförmige Menü besteht aus Abschnitten, die zur **Compile-Zeit** über Präprozessor-Flags
ein- oder ausgeschlossen werden. Die Abschnitte erhalten fortlaufende IDs (das `SettingsSections`-Enum),
beginnend bei 0; die Gesamtzahl ist `ESP3D_TOTAL_SECTIONS`.

| Section-Enum | Standard-ID | Compile-Guard | Label-Schlüssel | Verhalten |
|---|---|---|---|---|
| `ESP3D_SECTION_LOCK_UI` | 0 | immer | `show_lock_ui` / `hide_lock_ui` | Sichtbarkeit der UI-Sperre umschalten (wird in NVS gespeichert, Symbol wird direkt aktualisiert) |
| `ESP3D_SECTION_SOUND` | 1 | `ESP3D_BUZZER_FEATURE` | `enable_sound` / `disable_sound` | Ton ein/aus schalten (gespeichert, `esp3d_sound.enable()`, siehe [buzzer.md](buzzer.md)) |
| `ESP3D_SECTION_ROTATION` | 2 | `ESP3D_DYNAMIC_ROTATION_FEATURE` | `orientation` | Bearbeitungsmodus für die Rotation öffnen; Encoder durchläuft 0→90→180→270 Grad |
| `ESP3D_SECTION_BACKLIGHT` | 3 | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | rohes `"N%"` | Bearbeitungsmodus für die Hintergrundbeleuchtung öffnen; Encoder-Schritte ±5% (0–100%) |
| `ESP3D_SECTION_LANGUAGE` | +0 | immer | `ui_language` | Zu `languages_screen` navigieren |
| `ESP3D_SECTION_THEME` | +1 | immer | `theme` + Designname | Bearbeitungsmodus zur Designauswahl öffnen; Live-Vorschau bei jedem Encoder-Schritt |
| `ESP3D_SECTION_RESET_SETTINGS` | +2 | immer | `reset_settings` | Bestätigungsdialog, dann `esp3dXsettings.reset()` + `esp_restart()` |
| `ESP3D_SECTION_FACTORY_REBOOT` | +3 | `ESP3D_FACTORY_FEATURE && ESP3D_SHOW_MENU_FACTORY` | `factory_reboot` | Bestätigungsdialog, dann `esp3dCommands.rebootToFactory()` + `esp_restart()` |
| `ESP3D_SECTION_SETTINGS_EDITOR` | +n | immer | `settings_editor` | Zu `settings_list_screen` navigieren |
| `ESP3D_SECTION_OUTPUT_SELECTION` | +n+1 | `ESP3D_BT_SERIAL_FEATURE or ESP3D_BT_BLE_FEATURE or ESP3D_WIFI_FEATURE or ESP3D_UART_EXT_FEATURE` | dynamisch | Zu `output_selection_screen` navigieren |
| `ESP3D_SECTION_OUTPUT_CONFIGURATION` | +n+2 | immer | dynamisch je nach Client-Typ | Zu `baudrate_screen`, `wifi_scan_screen` oder `scan_bt_screen` navigieren, abhängig vom **laufenden** Ausgabeclienten |
| `ESP3D_SECTION_SERVER_SCAN` | +n+3 | `ESP3D_IP_CNC_CLIENT_FEATURE` | `server_scan` | Zu `server_scan_screen` navigieren; ausgeblendet, sofern nicht `socket_client` oder `websocket_client` die aktive Ausgabe ist |

### Dynamisches Routing der Ausgabekonfiguration

Das Navigationsziel des Abschnitts `ESP3D_SECTION_OUTPUT_CONFIGURATION` wird zur Laufzeit aus dem
**laufenden** Ausgabeclienten (`esp3dCommands.getOutputClient()`) ermittelt, ebenso der in
`create()` (a14) angezeigte Abschnitt. Der NVS-Wert (`esp3d_output_client`) ist der Modus für den
nächsten Start: Nach "WiFi auswählen + Neustart ablehnen" befindet sich das Gerät weiterhin über
seriell, und die Anzeige von WiFi (Scan-Schaltflächen …) bot Aktionen an, die nur mit "invalid mode"
fehlschlagen konnten, bis der Neustart erfolgte. Siehe
[settings_selection_screens.md](settings_selection_screens.md) für die Auswahlansicht der Ausgabe.

| `ESP3DClientType` | Zielansicht |
|---|---|
| `serial` | `baudrate_screen` |
| `uart_ext` (falls `ESP3D_UART_EXT_FEATURE`) | `baudrate_screen` |
| `socket_client` (falls `ESP3D_IP_CNC_CLIENT_FEATURE`) | `wifi_scan_screen` |
| `websocket_client` (falls `ESP3D_WS_CLIENT_SERVICE_FEATURE`) | `wifi_scan_screen` |
| `bt_serial` / `bt_ble` (falls `ESP3D_BT_*_FEATURE`) | `scan_bt_screen` |

---

## Encoder-Modi

Der Encoder kann für drei Abschnitte von der Menünavigation zur Wertebearbeitung
**umfunktioniert** werden. Der aktive Modus wird in `CircularMenuComponent::encoderEnabledFor()`
verfolgt und von `onEncoderEvent` abgefragt.

| Moduskonstante | Wert | Aktiv bei | Wirkung der Encoderdrehrichtung |
|---|---|---|---|
| `ESP3D_MENU_SELECTION` | Basis | Standard | Zu benachbartem Abschnitt navigieren |
| `ESP3D_ENCODER_ROTATION` | `ESP3D_MENU_SELECTION + 1` | Rotationsabschnitt eingeschaltet | Ausrichtung 0/900/1800/2700 (Zehntelgrade) durchschalten, mit Umbruch |
| `ESP3D_ENCODER_BACKLIGHT` | `ESP3D_MENU_SELECTION + 2` | Hintergrundbeleuchtungsabschnitt eingeschaltet | Helligkeit um ±5% anpassen (begrenzt auf 0–100%) |
| `ESP3D_ENCODER_THEME` | `ESP3D_MENU_SELECTION + 3` | Designabschnitt eingeschaltet | Zum nächsten/vorherigen Design mit Live-Vorschau durchschalten |

Der **Abschnitt wechselt beim ersten Tippen in den Bearbeitungsmodus** und **verlässt ihn beim
zweiten Tippen und speichert**; die Schaltfläche "Back" bricht ab und stellt den vorherigen
zwischengespeicherten Wert wieder her. Abschnittsbogen und Symbolfarben ändern sich im aktiven
Zustand zu `ESP3D_ACCENT_ACTIVE_COLOR`, um visuelles Feedback zu geben.

```mermaid
stateDiagram-v2
    direction LR
    [*] --> SelectionMode : create()
    SelectionMode --> RotationEdit : Abschnitt Rotation antippen (1.)
    SelectionMode --> BacklightEdit : Abschnitt Hintergrundbeleuchtung antippen (1.)
    SelectionMode --> ThemeEdit : Abschnitt Design antippen (1.)
    RotationEdit --> SelectionMode : Abschnitt Rotation antippen (2.) - anwenden
    RotationEdit --> SelectionMode : Zurück drücken - abbrechen und cached_orientation_ wiederherstellen
    BacklightEdit --> SelectionMode : Abschnitt Hintergrundbeleuchtung antippen (2.) - in NVS speichern
    BacklightEdit --> SelectionMode : Zurück drücken - abbrechen und cached_backlight_level_ wiederherstellen
    ThemeEdit --> SelectionMode : Abschnitt Design antippen (2.) - in NVS speichern
    ThemeEdit --> SelectionMode : Zurück drücken - abbrechen und cached_theme_ wiederherstellen
```

## Virtuelle Buttons

Am unteren Rand des Bildschirms sind drei virtuelle Buttons definiert:

| Button-Slot | Symbol (Auswahlmodus) | Symbol (Bearbeitungsmodus, nur Touch) | Verhalten beim Drücken | Verhalten beim Loslassen |
|---|---|---|---|---|
| Button 0 (OK) | Bestätigungssymbol | Bestätigungssymbol | `simulate_click(current_section)` am radialen Menü | `releaseSection(current_section)` |
| Button 1 (Drehen im Uhrzeigersinn) | ausgeblendet | `arrow_up_b` | Sendet `+1` Encoder-Schritt über `emitEncoderStep(1)` | Keine Aktion |
| Button 2 (Zurück / Drehen gegen den Uhrzeigersinn) | `back_b` | `arrow_down_b` | Auswahlmodus: Piepton. Bearbeitung mit HW-Encoder: no-op. Nur-Touch-Bearbeitung: sendet `-1` Encoder-Schritt | Auswahlmodus: Navigation zu `main_screen`. Bearbeitung mit HW-Encoder: abbrechen und den im Cache gespeicherten Wert wiederherstellen |

`ShowEncoderControls(bool state)` wird nach jedem Drücken/Loslassen eines Abschnitts aufgerufen, um
Button 1 ein-/auszublenden und das Symbol von Button 2 zwischen `back_b` und `arrow_down_b` zu
wechseln, sodass die Button-Leiste zum aktuellen Encoder-Modus passt. Diese Funktion ist bei
Builds mit Hardware-Encoder ein no-op (`ESP3D_HARDWARE_ENCODER_FEATURE`).

---

## Funktionsreferenz

### `create()`

Einstiegspunkt, der vom Screen-Router aufgerufen wird, wenn `ESP3DScreenType::settings`
angefordert wird.

1. Setzt alle statischen Transition-Guard-Flags über `ESP3D_TRANSITION_RESET` zurück.
2. Löst `std::runtime_error` aus, wenn bereits eine Instanz existiert (weist auf einen Fehler im
   Screen-Management hin).
3. Erbaut das statische Array `settings_menu_sections[]` (zur Compile-Zeit nach Feature-Flags
   gefiltert).
4. Erstellt einen `CircularMenuScreen` mit `std::nothrow`; validiert mit `isValid()`.
5. Initialisiert den Text des Design-Abschnitts vor `showMenu()` vorab (vermeidet ein kurzes
   Aufblitzen eines reinen "Theme"-Labels beim ersten Booten, während das statische
   Sections-Array noch `Translatable` ist).
6. Ruft `showMenu()` auf, um das radiale Menü darzustellen.
7. Registriert den Screen beim `UIManager` und hängt den `LV_EVENT_DELETE`-Handler
   (`onScreenDestroy`) am LVGL-Root-Objekt an, um ein sicheres automatisches Bereinigen zu
   ermöglichen.
8. Ruft `onScreenCreated()` auf, um den zur Laufzeit bekannten Anfangszustand auf jeden Abschnitt
   anzuwenden.
9. Bei Touch-only-Builds wird Button 1 zunächst ausgeblendet (er wird nur während der
   Wertebearbeitung angezeigt).
10. Erstellt die Overlays `ConnectionStatusComponent` und `FirmwareStatusComponent` mit
    `std::nothrow`; protokolliert und überspringt sauber, wenn die Zuweisung fehlschlägt.

### `onScreenDestroy(lv_event_t *e)`

LVGL-`LV_EVENT_DELETE`-Handler, der am Root-Screen-Objekt registriert ist.

- Falls `prepareForDestruction()` noch nicht aufgerufen wurde (Notfallpfad), wird es jetzt
  aufgerufen.
- Löscht `firmware_status_component` und `connection_status_component`.
- Ruft `ui_manager.unregisterScreen(ESP3DScreenType::settings)` auf.
- Löscht `settings_screen_obj_instance` und setzt alle statischen Pointer auf null.

### `onMenuSectionPress(int32_t section_id)`

Wird von `CircularMenuComponent` bei jedem Ereignis zum Drücken eines Abschnitts aufgerufen.

- Schützt gegen einen ungültigen Screen-Zustand und Transition-Locks (`isActionAllowed`).
- Spielt `ESP3D_SELECTION_BEEP` ab.

### `onMenuSectionRelease(int32_t section_id, uint32_t duration_ms)`

Der zentrale Aktions-Dispatcher. Er behandelt beim Loslassen die abschnittsspezifische Logik.

| Abschnitt | Ausgeführte Aktion |
|---|---|
| `LOCK_UI` | Toggelt `ui_manager.getHideLock()` und aktualisiert Symbol + Label des Abschnitts direkt |
| `SOUND` | Toggelt `esp3d_sound.enable(!esp3d_sound.enabled(), true)` (wird in den Einstellungen gespeichert) und aktualisiert Symbol + Label des Abschnitts direkt |
| `ROTATION` | Toggelt den Modus `ESP3D_ENCODER_ROTATION`; beim Verlassen wird die ausstehende Ausrichtung über `ui_manager.setOrientationFromAngle()` angewendet |
| `BACKLIGHT` | Toggelt den Modus `ESP3D_ENCODER_BACKLIGHT`; beim Verlassen wird `esp3d_brightness_level` bei Änderung in NVS geschrieben |
| `LANGUAGE` | `navigateTo(ESP3DScreenType::languages)` |
| `THEME` | Toggelt den Modus `ESP3D_ENCODER_THEME`; beim Verlassen wird `ui_manager.setTheme()` bei Änderung aufgerufen. Bei Live-Vorschau und wenn ein Design angewendet wird, erhalten die Komponenten für Verbindungsstatus und Firmware-Status `updateThemeColor()` (a14), genau wie die virtuellen Buttons und das radiale Menü |
| `RESET_SETTINGS` | Öffnet das Bestätigungs-`message_box_screen`; bei Bestätigung: `esp3dXsettings.reset()`, dann Informationsbox, dann 2-s-Timer, dann `esp_restart()` |
| `FACTORY_REBOOT` | Öffnet das Bestätigungs-`message_box_screen`; bei Bestätigung: `esp3dCommands.rebootToFactory()`, dann Informationsbox, dann 2-s-Timer, dann `esp_restart()` |
| `SETTINGS_EDITOR` | `navigateTo(ESP3DScreenType::settings_list)` |
| `OUTPUT_SELECTION` | `navigateTo(ESP3DScreenType::output_selection)` |
| `OUTPUT_CONFIGURATION` | Verwendet den laufenden Output-Client (`getOutputClient()`); leitet zu `baudrate`, `wifi_scan` oder `scan_bt` weiter |
| `SERVER_SCAN` | `navigateTo(ESP3DScreenType::server_scan)` |

Nach jedem Loslassen wird `ShowEncoderControls` aufgerufen, um die Sichtbarkeit der Buttons an den
neuen Encoder-Modus anzupassen.

### `onEncoderEvent(int32_t direction, int32_t step, int32_t total_steps)`

Verteilt Encoder-Schritte entsprechend dem aktuellen Encoder-Modus:

- **`ESP3D_ENCODER_ROTATION`**: Erhöht oder verringert `pending_orientation_` um 900
  (Zehntelgrade), mit Umbruch an der Grenze [0, 2700]. Ruft `setCenterTextRotation` für
  die Live-Vorschau auf.
- **`ESP3D_ENCODER_BACKLIGHT`**: Passt `pending_backlight_level_` um `direction * 5` an,
  begrenzt auf [0, 100]. Ruft `backlight_set()` auf und aktualisiert die Beschriftung des
  Roh-Text-Labels des Abschnitts.
- **`ESP3D_ENCODER_THEME`**: Ruft `ui_manager.nextTheme(false)` oder `previousTheme(false)` auf,
  aktualisiert den Text des Design-Abschnitts und erzwingt ein Neuzeichnen der virtuellen Buttons
  und des Kreismenüs für eine vollständige Live-Vorschau über `lv_obj_invalidate`.
- **`ESP3D_MENU_SELECTION`** (Standard): Keine Aktion hier; die Basisklasse übernimmt die
  Abschnittsnavigation automatisch.

### `onBackButtonPress(int32_t button_idx, void *user_data)`

- **Auswahlmodus**: spielt `ESP3D_BACK_BEEP` ab.
- **Bearbeitungsmodus, Hardware-Encoder**: spielt keinen Ton ab; die Abbruchaktion wird beim
  Loslassen ausgelöst.
- **Bearbeitungsmodus, nur Touch**: sendet einen Encoder-Schritt `-1` über
  `VirtualButtonsComponent::emitEncoderStep(-1)` (Button 2 dient zusätzlich als Drehung gegen
  den Uhrzeigersinn).

### `onBackButtonRelease(int32_t button_idx, uint32_t duration_ms, void *user_data)`

- **Nur Touch, Bearbeitungsmodus**: keine Aktion beim Loslassen (die Aktion wurde bereits beim
  Drücken ausgeführt).
- **Hardware-Encoder, Bearbeitungsmodus**: setzt den Encoder auf `ESP3D_MENU_SELECTION` zurück und
  stellt die zwischengespeicherten Werte wieder her:
  - **Rotation**: stellt `cached_orientation_` über `updateOrientation` +
    `setCenterTextRotation` wieder her.
  - **Hintergrundbeleuchtung**: stellt `cached_backlight_level_` über `backlight_set()` wieder her
    und aktualisiert die Beschriftung.
  - **Design**: stellt `cached_theme_` über `ui_manager.setTheme(cached_theme_, false)` wieder her
    und erzwingt eine Aktualisierung der Designfarbe auf den virtuellen Buttons und dem Kreismenü.
- **Auswahlmodus**: ruft `navigateTo(RETURN_SCREEN)` auf (`ESP3DScreenType::main`).

### `onOKButtonPress(int32_t button_idx, void *user_data)`

Simuliert einen Druck auf den Abschnitt von `get_current_section()` über
`CircularMenuComponent::simulate_click`.

### `onOKButtonRelease(int32_t button_idx, uint32_t duration_ms, void *user_data)`

Gibt den simulierten Abschnittsdruck über `CircularMenuComponent::releaseSection` frei.

### `onRotatePress(int32_t button_idx, void *user_data)`

Nur Builds ohne Hardware-Encoder (`!ESP3D_HARDWARE_ENCODER_FEATURE`).

Sendet einen Encoder-Schritt `+1` über `VirtualButtonsComponent::emitEncoderStep(1)`. Button 1
dient im Uhrzeigersinn als Encoder-Ersatz, solange der Modus zum Bearbeiten von Werten aktiv ist.

### `cleanup_timer_cb(lv_timer_t *timer)`

Erste Stufe des zweistufigen Abbaus. Ruft `prepareForDestruction()` für den Bildschirm und alle
Overlay-Komponenten auf, startet die LVGL-Ladeanimation zum Zielbildschirm und aktiviert
anschließend `transition_timer_cb` mit `ESP3D_TRANSITION_SCREEN_DELAY_MS`.

### `transition_timer_cb(lv_timer_t *timer)`

Zweite Stufe des Abbaus. Wird ausgelöst, nachdem die LVGL-Animation abgeschlossen ist. Ruft
`createScreen(next_screen_target)` auf, um den Zielbildschirm zu instanziieren, und löscht
`transition_in_progress_`.

---

## Lebenszyklus und Abbau

```mermaid
sequenceDiagram
    participant User
    participant SS as settingsScreen
    participant UIManager
    participant LVGL

    User->>SS: Back-Taste antippen (Auswahlmodus)
    SS->>SS: navigateTo(main)
    SS->>SS: prepareForDestruction() - Schutzvariable für Bildschirm und Overlays gesetzt
    SS->>LVGL: lv_timer_create(cleanup_timer_cb, 1 tick)

    LVGL->>SS: cleanup_timer_cb wird ausgelöst
    SS->>LVGL: lv_screen_load_anim(main_screen, ...)
    SS->>LVGL: lv_timer_create(transition_timer_cb, delay)

    LVGL->>SS: transition_timer_cb wird ausgelöst
    SS->>UIManager: createScreen(main)

    LVGL->>SS: LV_EVENT_DELETE am alten Bildschirmobjekt
    SS->>SS: onScreenDestroy() - Overlays löschen, Deregistrierung, Instanz löschen
```

Das Flag `is_prepared_for_destruction_` ist eine einmalige Verriegelung. Sobald es gesetzt ist,
kehren alle Callbacks für das Drücken eines Abschnitts, für Encoder und für Tasten vorzeitig
zurück, ohne LVGL-Objekte zu berühren. Das Flag `cleanup_executed_` verhindert, dass
`prepareForDestruction()` zweimal ausgeführt wird, wenn sowohl eine explizite Navigation als auch
das LVGL-Löschevent eintreffen.

---

## Datenfluss: Wertebearbeitungsmodus (Beispiel Hintergrundbeleuchtung)

```mermaid
sequenceDiagram
    participant User
    participant SS as settingsScreen
    participant CM as CircularMenuComponent
    participant HW as backlight_set()
    participant NVS as esp3dXsettings

    User->>SS: Backlight-Abschnitt antippen (1. Antippen, Bearbeitungsmodus aktivieren)
    SS->>CM: enableEncoderFor(ESP3D_ENCODER_BACKLIGHT)
    SS->>CM: update_section_color(ESP3D_ACCENT_ACTIVE_COLOR)
    SS->>SS: Cache und Pending-Wert auf aktuelle Stufe gesetzt

    User->>SS: Encoder im Uhrzeigersinn drehen
    SS->>SS: pending_backlight_level_ += 5
    SS->>HW: backlight_set(pending_)
    SS->>CM: updateSectionRawText("75%")

    User->>SS: Backlight-Abschnitt antippen (2. Antippen - bestätigen)
    SS->>CM: enableEncoderFor(ESP3D_MENU_SELECTION)
    SS->>CM: update_section_color(ESP3D_MENU_ICON_COLOR)
    SS->>NVS: writeByte(esp3d_brightness_level, pending_)

    alt Benutzer drückt anstelle des Bestätigens auf Back
        User->>SS: Loslassen der Back-Taste (HW-Encoder)
        SS->>HW: backlight_set(cached_backlight_level_)
        SS->>CM: updateSectionRawText("50%")
        SS->>CM: enableEncoderFor(ESP3D_MENU_SELECTION)
    end
```

---

## Bestätigungsablauf für Reset / Werksneustart

Beide destruktiven Aktionen verwenden ein zweistufiges MessageBox-Muster, um eine versehentliche
Ausführung zu verhindern:

```mermaid
flowchart TD
    A["Benutzer tippt auf Reset Settings\nor Factory Reboot"] --> B["messageBoxScreen::show_confirmation()"]
    B --> C{Benutzerauswahl}
    C -- "Abbrechen" --> D["Zurück zu settings_screen\nkein Zustandswechsel"]
    C -- "Bestätigen" --> E["Aktion ausführen\nreset() oder rebootToFactory()"]
    E --> F["200-ms-Timer\nBestätigungsbox schließen lassen"]
    F --> G["messageBoxScreen::show_information()\nBoard startet neu..."]
    G --> H["2000-ms-Timer\nBenutzer liest die Nachricht"]
    H --> I["esp_restart()"]
```

`prepareForDestruction` wird an `show_confirmation` übergeben, damit die Einstellungsansicht
sicher abgebaut wird, bevor die MessageBox darüber gerendert wird.

---

## Initialer Abschnittszustand (`onScreenCreated`)

Nachdem das radiale Menü gerendert wurde, wendet `onScreenCreated()` Laufzeit-Overrides an, die
nicht im statischen Array `settings_menu_sections[]` kodiert werden können:

| Abschnitt | Initialisierung |
|---|---|
| `LOCK_UI` | Symbol und Beschriftung werden an `ui_manager.getHideLock()` angepasst |
| `SOUND` | Symbol und Beschriftung werden an `esp3d_sound.enabled()` angepasst |
| `BACKLIGHT` | Rohe Textbeschriftung wird aus `backlight_get_current()` auf `"N%"` gesetzt |
| `THEME` | Bogenfarbe wird auf `ESP3D_ACCENT_SELECT_COLOR` gesetzt; Beschriftung wird über `getCurrentThemeName()` auf den aktuellen Design-Namen aktualisiert |
| `OUTPUT_SELECTION` | Symbol und Beschriftung werden an den aktuellen `esp3d_output_client` angepasst |
| `OUTPUT_CONFIGURATION` | Symbol und Beschriftung werden an den aktuellen `esp3d_output_client` angepasst |
| `SERVER_SCAN` | Ausgeblendet (`UIItemType::Hidden`) für alle Clients außer `socket_client` / `websocket_client` |

---

## Overlay-Komponenten

Beide Overlay-Komponenten werden mit `std::nothrow` erstellt. Schlägt die Zuweisung fehl, bleibt
der Bildschirm voll funktionsfähig, jedoch ohne diesen Overlay-Indikator.

### `ConnectionStatusComponent`

Zeigt den Live-Verbindungsstatus (Transport + Server) als kleines Symbol in der oberen Ecke an.
Ein Tippen navigiert zu `connection_status_screen` mit
`return_screen = ESP3DScreenType::settings`. Eine detaillierte Schnittstellenbeschreibung finden
Sie in [`grbl_module_connection_status.md`](grbl_module_connection_status.md); die
Einstellungsansicht verwendet dieselbe Komponente wie andere CNC-Bildschirme.

### `FirmwareStatusComponent`

Zeigt das Symbol für den Live-Firmware-Status an. Ein Tippen navigiert zu
`firmware_status_screen`; über Back wird wieder zu `settings_screen` zurückgekehrt.

Beide Overlays übergeben `prepareForDestruction` als ihren
`prepare_parent_screen_destruction`-Hook, damit beim Verlassen der Einstellungsansicht durch ein
Tippen auf ein Overlay die Einstellungsansicht korrekt abgebaut wird, bevor der Zielbildschirm
des Overlays geöffnet wird.

---

## Statische Zustandsvariablen

| Variable | Typ | Zweck |
|---|---|---|
| `settings_screen_obj_instance` | `CircularMenuScreen *` | Einziger Instanzzeiger; null zwischen den Navigationen |
| `connection_status_component` | `ConnectionStatusComponent *` | Instanz des Verbindungs-Overlays |
| `firmware_status_component` | `FirmwareStatusComponent *` | Instanz des Firmware-Overlays |
| `transition_timer` | `lv_timer_t *` | Handle des Timers für den zweiten Abbauabschnitt |
| `cleanup_timer` | `lv_timer_t *` | Handle des Timers für den ersten Abbauabschnitt |
| `is_prepared_for_destruction_` | `bool` | Einmalige Verriegelung, gesetzt durch `prepareForDestruction()` |
| `cleanup_executed_` | `bool` | Verhindert die doppelte Ausführung der Bereinigung |
| `next_screen_target` | `ESP3DScreenType` | Zielbildschirm, der vor dem Start des Übergangs gespeichert wird |
| `cached_orientation_` | `int32_t` | Ausrichtung zum Zeitpunkt, als der Bearbeitungsmodus für die Rotation gestartet wurde |
| `pending_orientation_` | `int32_t` | Arbeitswert für die Ausrichtung während der Rotationsbearbeitung |
| `cached_backlight_level_` | `int` | Helligkeit zum Zeitpunkt, als der Bearbeitungsmodus für die Hintergrundbeleuchtung gestartet wurde |
| `pending_backlight_level_` | `int` | Arbeitswert für die Helligkeit während der Bearbeitung der Hintergrundbeleuchtung |
| `cached_theme_` | `Theme` | Design zum Zeitpunkt, als der Bearbeitungsmodus für das Design gestartet wurde |

---

## LVGL-Objekthierarchie

```mermaid
graph TD
    SCR["lv_screen root\nbei UIManager registriert\nLV_EVENT_DELETE löst onScreenDestroy aus"]
    CON["container_\ndrehbares untergeordnetes Element im Vollbild"]
    CIR["CircularMenuComponent\nradiäre Segmente und zentrale Scheibe"]
    VBT["VirtualButtonsComponent\nLeiste mit 3 Buttons am unteren Rand"]
    CSC["ConnectionStatusComponent\nOverlay oben rechts"]
    FSC["FirmwareStatusComponent\nOverlay oben links"]

    SCR --> CON
    CON --> CIR
    CON --> VBT
    CON --> CSC
    CON --> FSC
```

---

## Navigationsübersicht

```mermaid
flowchart LR
    MAIN["main_screen"] -->|"Abschnitt Einstellungen"| SS["settings_screen"]
    SS -->|"Abschnitt Sprache"| LANG["languages_screen"]
    SS -->|"Abschnitt Settings Editor"| SLS["settings_list_screen"]
    SS -->|"Output Config seriell oder uart_ext"| BR["baudrate_screen"]
    SS -->|"Output Config socket oder websocket"| WS["wifi_scan_screen"]
    SS -->|"Output Config bt_serial oder bt_ble"| BT["scan_bt_screen"]
    SS -->|"Server Scan-Abschnitt"| SRV["server_scan_screen"]
    SS -->|"Output Selection-Abschnitt"| OPS["output_selection_screen"]
    SS -->|"Zurücksetzen oder Bestätigung der Werkseinstellungen"| MB["message_box_screen"]
    SS -->|"Schaltfläche Zurück"| MAIN
    SS -->|"Tippen auf ConnectionStatus"| CSS["connection_status_screen"]
    SS -->|"Tippen auf FirmwareStatus"| FS["firmware_status_screen"]
```

---

## Abhängigkeiten

| Abhängigkeit | Rolle |
|---|---|
| [`CircularMenuScreen`](screen_base_infrastructure.md) | Basisklasse — radiales Menü, Ausrichtung, virtuelle Tasten, zweistufiger Abbau |
| [`ConnectionStatusComponent`](grbl_module_connection_status.md) | Live-Overlay für den Verbindungsstatus; dieselbe Komponente wie auf den Jog-/Status-/Probe-Ansichten |
| `FirmwareStatusComponent` (`cnc/components/firmware_status.h`) | Live-Overlay für den Firmware-Status |
| [`messageBoxScreen`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Bestätigungs- und Informationsdialoge für Reset Settings und Factory Reboot |
| `UIManager` (`esp3d_ui.h`) | Design-Verwaltung (`getTheme`, `setTheme`, `nextTheme`, `previousTheme`, `getCurrentThemeName`), Ausrichtung (`setOrientationFromAngle`, `getOrientationAngle`), Zustand der Ausblendsperre |
| `ESP3DSettings` / `esp3dXsettings` | NVS-Lesen/Schreiben für `esp3d_output_client`, `esp3d_brightness_level` |
| `esp3d_sound` | Umschalten von Ton an/aus und Abfrage des Aktivierungszustands |
| `backlight_set` / `backlight_get_current` | Steuerung der Hintergrundbeleuchtung (erfordert `ESP3D_BRIGHTNESS_CONTROL_FEATURE`) |
| `esp3dCommands.rebootToFactory()` | OTA-Partitionsumschaltung für den Factory Reboot (erfordert `ESP3D_FACTORY_FEATURE`) |
| `ESP3DTranslationService` | Label-Übersetzung zur Laufzeit für Bestätigungs- und Informationsnachrichtentexte |
| LVGL | Alle Darstellungen, Timer und Ereignisweiterleitung |

---

## Verwandte Dokumentation

- [`screen_base_infrastructure.md`](screen_base_infrastructure.md) — `GenericScreen`, `CircularMenuScreen`, Muster für den zweistufigen Abbau
- [`screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — vollständige Ansichts-Verbindungskarte und Hardware-Matrix
- [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — Details zum timerbasierten Übergangsprotokoll
- [`settings_settings_list_screen.md`](settings_settings_list_screen.md) — untergeordnete Ansicht für die erweiterten Einstellungen des CNC-Handbediengeräts (Jog-Schritte/Vorschübe, Netzwerkparameter, Polling usw.)
- [`grbl_module_connection_status.md`](grbl_module_connection_status.md) — API-Referenz von `ConnectionStatusComponent`
- [`ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) — Referenz zu Design-Tokens (`ESP3D_ACCENT_ACTIVE_COLOR`, `ESP3D_ACCENT_SELECT_COLOR` usw.)
- [`theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) — semantische Farbtoken-Definitionen für das Designsystem
