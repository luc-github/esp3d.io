---
title: "Bildschirme des Systemlebenszyklus"
---

# Bildschirme des Systemlebenszyklus

## Einführung

Das **Modul Systemlebenszyklus-Bildschirme** umfasst die zwei Bildschirme, die das Betriebsleben der Firmware einrahmen: den **Splash-Bildschirm**, der unmittelbar beim ersten Booten angezeigt wird, und den **Update-Bildschirm**, der angezeigt wird, sobald von der SD-Karte aus ein Firmware-Update, ein Ressourcen-Update oder ein Konfigurations-Update angewendet wird. Beide Bildschirme liegen außerhalb des normalen Navigationsbaums des CNC-Workflows — sie werden von der Boot-Sequenz bedingungslos betreten und nur wieder verlassen, sobald ihr einmaliger Auftrag abgeschlossen ist (Übergang zum Hauptbildschirm oder Neustart).

**Quelldateien:**
- `main/display/screens/splash_screen.cpp`
- `main/display/screens/update_screen.cpp`

---

## Rolle in der gesamten Boot-Sequenz

Die beiden Bildschirme nehmen unterschiedliche, sich nicht überlappende Phasen des Gerätelebenszyklus ein:

```mermaid
sequenceDiagram
    participant Boot as ESP3DX::begin()
    participant Update as ESP3DUpdateService
    participant UI as tft_ui_task (Core 1)
    participant Splash as splashScreen
    participant UpdateScr as updateScreen
    participant Main as main_screen / status_screen

    Boot->>Update: detect() - SD nach fw/config/resources-Dateien durchsuchen
    alt Ausstehendes Update gefunden
        Boot->>UI: createScreen(ESP3DScreenType::update)
        UI->>UpdateScr: updateScreen::create()
        Boot->>Update: executeXxxUpdate(updateCallbackWithDisplay)
        Update-->>UpdateScr: updateCallbackWithDisplay(percent, status)
        UpdateScr-->>UI: esp3dXValues.set_value(update_progress / update_status)
        UpdateScr-->>UI: onUpdateValueChange() - Fortschrittsbalken aktualisieren
        alt Erfolg
            UpdateScr->>UI: showSuccess() - notifyUpdateCompletionRendered()
            Boot->>Boot: waitUpdateCompletionRendered() - esp_restart()
        else Fehler
            UpdateScr->>UI: showError() - OK-Schaltfläche anzeigen
            UI-->>Boot: Benutzer tippt auf OK - esp_restart()
        end
    else Kein Update
        Boot->>UI: createScreen(ESP3DScreenType::splash)
        UI->>Splash: splashScreen::create()
        Splash->>Splash: Makros laden, 1500-ms-Timer starten
        Splash->>Main: createScreen(ESP3DScreenType::main)
    end
```

---

## Modularchitektur

```mermaid
graph TD
    subgraph system_lifecycle_screens["system_lifecycle_screens (dieses Modul)"]
        SS[splashScreen\nsplash_screen.cpp]
        US[updateScreen\nupdate_screen.cpp]
    end

    subgraph ui_core["UI Core (siehe ui_core.md)"]
        XUI[ESP3DXUi\nesp3dXui]
        UIM[UIManager\nui_manager]
        GS[GenericScreen]
    end

    subgraph common_screens["Gemeinsame Ansichten (siehe common_screens.md)"]
        VB[VirtualButtonsComponent]
    end

    subgraph core_platform["Core Platform (siehe core_platform.md)"]
        VAL[ESP3DValues\nesp3dXValues]
        SET[ESP3DSettings\nesp3dXsettings]
        TR[ESP3DTranslationService\nesp3dTranslationService]
    end

    subgraph storage["Speicherung und Aktualisierung (siehe storage_and_configuration.md)"]
        UPD[ESP3DUpdateService\nesp3dUpdateService]
        MM[macroManager]
    end

    SS -->|set_current_screen| XUI
    SS -->|loadFromFile| MM
    SS -->|readByte macros_enabled| SET
    SS -->|lv_timer_create createScreen| GS

    US -->|new GenericScreen| GS
    US -->|getVirtualButtons| VB
    US -->|registrieren / Registrierung aufheben| VAL
    US -->|set_value update_progress| VAL
    US -->|getPendingUpdate / getStatus| UPD
    US -->|updateCallbackWithDisplay| UPD
    US -->|translate| TR
    US -->|registerScreen / unregisterScreen| UIM
    US -->|waitUpdateCompletionRendered| XUI
    US -->|applyLabelStyle| UIM
```

---

## Startbildschirm

### Zweck

Der Startbildschirm ist der allererste Bildschirm, den der Benutzer nach dem Einschalten sieht. Seine Ziele sind:

1. Einen "loading"-Moment mit Markenname anzeigen, während die Hintergrundinitialisierung abgeschlossen wird.
2. Die Makroliste aus der SD-/Flash-Datei laden (`macroManager::loadFromFile`), während das Logo sichtbar ist.
3. Automatisch zum Hauptbildschirm für den Betrieb übergehen.

### Konfiguration

| Symbol | Wirkung |
|---|---|
| `ESP3D_SPLASH_DELAY` | Wenn `0`, wird der Startbildschirm **komplett übersprungen** — `create()` ruft sofort `createScreen(NEXT_SCREEN)` auf und gibt zurück. Andernfalls wird das Logo für etwa 1 500 ms angezeigt. |
| `ESP3D_STARTING_SOUND` | Makro, das bei erfolgreicher Bildschirm-Erzeugung ausgelöst wird; startet die Startmelodie des Buzzers. |
| `ESP3DSettingIndex::esp3d_macros_enabled` | NVS-Byte. Wenn gesetzt, wird `macroManager::loadFromFile()` während der Verzögerung des Startbildschirms aufgerufen. |

### Bildschirmaufbau

```
┌─────────────────────────────────────┐
│                                     │
│                                     │
│           ┌───────────┐             │
│           │  [LOGO]   │  (centered) │
│           └───────────┘             │
│                                     │
│  Black background, no scrollbar     │
└─────────────────────────────────────┘
```

Das Logo-Bild (`logo`) wird zur Laufzeit aus der Partition `ui_resources` geladen. Seine Rotation wird über `ui_manager.getOrientationAngle()` an die aktuelle Displayausrichtung angepasst, wofür die LVGL-Styles `transform_angle` / `transform_pivot` direkt auf dem Bild-Widget angewendet werden — so wird vermieden, das gesamte Bildschirmobjekt zu rotieren.

### Erstellungsablauf

```mermaid
flowchart TD
    A([splashScreen::create]) --> B{ESP3D_SPLASH_DELAY == 0?}
    B -- Ja --> C[createScreen NEXT_SCREEN\nsofortiger Sprung zum Hauptbildschirm]
    B -- Nein --> D[lv_obj_create screen\nlv_screen_load]
    D --> E{vorheriger Bildschirm gültig?}
    E -- Ja --> F[lv_obj_del vorheriger Bildschirm\nvTaskDelay 50 ms]
    E -- Nein --> G[Schwarzen Hintergrund setzen\nScrollbar aus]
    F --> G
    G --> H[lv_image_create img\nset_src logo\nalign CENTER]
    H --> I[Read orientation angle\nSet transform_pivot_x/y\nSet transform_angle]
    I --> J[set_current_screen splash\nESP3D_STARTING_SOUND]
    J --> K{macros_enabled?}
    K -- Ja --> L[macroManager::loadFromFile]
    K -- Nein --> M[lv_timer_create 1500 ms]
    L --> M
    M --> N([Splash sichtbar - Timer abwarten])
    N --> O[Timer fires: lv_timer_delete\ncreateScreen NEXT_SCREEN]
```

### Lebenszyklus-Callbacks

| Callback | Auslöser | Aktion |
|---|---|---|
| `onDestroy` | `LV_EVENT_DELETE` am Bildschirmobjekt | Protokolliert die freie Heap-Größe; ruft `ui_manager.debugPrintAllInstances()` in Debug-Builds auf. Führt **keine** Bereinigung von Ressourcen durch — von dieser Ansicht werden keine Registrierungen vorgenommen und keine Heap-Allokationen erzeugt. |

### Timer-Sicherheit

Das Modul schützt davor, Timer erneut (re-entrant) zu erzeugen:

```cpp
if (transition_timer) {
    lv_timer_delete(transition_timer);
    transition_timer = nullptr;
}
```

Der Timer-Callback ist ein Lambda, das sich selbst löscht (`lv_timer_delete(transition_timer)`), bevor `createScreen` aufgerufen wird, und so einen Use-after-free vermeidet, falls `create()` unerwartet erneut aufgerufen wird.

---

## Update-Ansicht

### Zweck

Die Update-Ansicht verarbeitet die visuelle Rückmeldung für alle von der SD-Karte ausgelösten Update-Typen:

| Update-Typ | `ESP3DUpdateType` | Schlüssel der Titelübersetzung |
|---|---|---|
| Firmware-Binärdatei | `firmware` | `ESP3DLabel::firmware_update` |
| UI-Ressourcen-Partition | `resources` | `ESP3DLabel::resources_update` |
| Ressourcen-Patches | `resource_patches` | `ESP3DLabel::resources_update` |
| Design-Farben | `theme_colors` | `ESP3DLabel::resources_update` |
| UI-Sounds (`/esp3dsound.ini`, a14) | `sounds` | `ESP3DLabel::resources_update` |
| Konfigurations-INI | *(alle anderen)* | `ESP3DLabel::settings_update` |

Abgesichert durch die Compile-Time-Feature-Flag `ESP3D_UPDATE_FEATURE`.

### Layout der Ansicht

```
┌──────────────────────────────────────┐
│  [Title: "Firmware Update" / ...]    │  ← title_label (montserrat_14)
│                                      │
│  ┌────────────────────────────────┐  │
│  │░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░│  │  ← progress_bar (animated)
│  └────────────────────────────────┘  │
│                  42%                 │  ← percent_label
│                                      │
│          Please wait…                │  ← status_label
│       (or error / success msg)       │
│                                      │
│  [     ]  [    OK    ]  [     ]      │  ← VirtualButtonsComponent
│   hidden   (error only)   hidden     │
└──────────────────────────────────────┘
```

Alle Schriftartverweise in dieser Ansicht sind auf `lv_font_montserrat_14` erzwungen — eine Schriftart, die direkt in das Firmware-Binary kompiliert ist — und nicht auf die benutzerdefinierten XIP-Schriftarten, die aus der Partition `ui_resources` geladen werden. Das ist absichtlich: Eine **Aktualisierung der Ressourcen** löscht und schreibt diese Partition neu, während die Ansicht aktiv ist, wodurch XIP-Schriftartzeiger unsicher werden. Aus demselben Grund verwendet auch das OK-Button-Bild ein statisch kompiliertes Symbol `ok_b_static`.

### Zustandsautomat

```mermaid
stateDiagram-v2
    [*] --> Created : "updateScreen.create()"

    Created --> InProgress : "updateCallbackWithDisplay(pct, status)"

    InProgress --> InProgress : "Fortschritts-Callback\nonUpdateValueChange()\nFortschrittsbalken + Prozentbeschriftung aktualisieren"

    InProgress --> Success : "ESP3DUpdateStatus.success\ncompletion_handled = true"
    InProgress --> Failed : "ESP3DUpdateStatus.failed\ncompletion_handled = true"

    Success --> Rebooting : "showSuccess()\nESP3D_SUCCESS_SOUND\nService ruft esp_restart() auf"
    Rebooting --> [*]

    Failed --> WaitingUser : "showError()\nStatusbeschriftung rot\nESP3D_ERROR_BEEP\nOK-Schaltfläche eingeblendet"
    WaitingUser --> Rebooting : "Benutzer tippt auf OK\nonOkButtonRelease()\nesp_restart()"
```

### Fortschritts-Callback-Kette

Externe Aufrufer (`ESP3DUpdateService`, ausgeführt auf Core 0 / dem Boot-Task) melden den Fortschritt über `updateCallbackWithDisplay`. Die Update-Ansicht greift niemals direkt von Core 0 auf LVGL-Objekte zu — alle Änderungen werden über die `ESP3DValues`-Warteschlange geleitet und auf Core 1 vom LVGL-Task ausgeführt.

```mermaid
sequenceDiagram
    participant Svc as ESP3DUpdateService (Core 0)
    participant CB as updateCallbackWithDisplay (Core 0)
    participant Val as ESP3DValues (threadsichere Warteschlange)
    participant LVGL as LVGL-Task (Core 1)
    participant Bar as progress_bar / percent_label / status_label

    Svc->>CB: updateCallbackWithDisplay(42, "writing...")
    CB->>Val: set_value(update_progress, "42")
    CB->>Val: set_value(update_status, "writing...")
    Note over Val: Updates sicher in die Warteschlange eingereiht
    LVGL->>Val: esp3dXValues.handle() innerhalb der UI-Schleife
    Val-->>LVGL: onUpdateValueChange(update_progress, "42")
    LVGL->>Bar: lv_bar_set_value(42, LV_ANIM_ON)
    LVGL->>Bar: lv_label_set_text("42%")
    LVGL->>LVGL: checkCompletionState()
    Note over LVGL: completion_handled schützt\nvor doppelten Aufrufen
```

### Synchronisation der Boot-Sequenz

`ESP3DXUi` stellt zwei semaphorgestützte Methoden bereit, mit denen der Boot-Task mit dem LVGL-Task abgestimmt wird:

| Methode | Signalisiert, wann | Konsument |
|---|---|---|
| `waitFirstFrameRendered(timeout_ms)` | Erster LVGL-Renderdurchlauf nach der Bildschirmerstellung | Der Boot-Task wartet, bevor `executeXxxUpdate()` aufgerufen wird, um sicherzustellen, dass der Bildschirm sichtbar ist |
| `waitUpdateCompletionRendered(timeout_ms)` | Nachdem `isCompletionHandled()` `true` ist und der Endzustand gezeichnet wurde | Der Boot-Task wartet, bevor `esp_restart()` aufgerufen wird, um sicherzustellen, dass der Benutzer das Ergebnis sieht |

`isCompletionHandled()` ist das öffentliche Prädikat, das der LVGL-Task zwischen den Renderzyklen abfragt, um zu entscheiden, wann `notifyUpdateCompletionRendered()` aufgerufen wird.

### Lebenszyklus-Callbacks

| Callback | Auslöser | Aktion |
|---|---|---|
| `onScreenDestroy` | `LV_EVENT_DELETE` am Bildschirmobjekt | Hebt die Registrierung von `update_progress` und `update_status` auf; ruft `ui_manager.unregisterScreen` auf; löscht die `GenericScreen`-Instanz; setzt alle Widget-Pointer auf null. |
| `onOkButtonPress` | Drücken der virtuellen Taste (Index 1, Mitte) | Spielt `ESP3D_SELECTION_BEEP` ab. |
| `onOkButtonRelease` | Loslassen der virtuellen Taste (Index 1, Mitte) | `esp_hal::wait(100)`, danach `esp_restart()`. |

### Hinweise zum Ressourcenmanagement

- Die `GenericScreen`-Instanz wird mit `new (std::nothrow)` im Heap alloziert, um bei einem Allokationsfehler keinen Abbruch zu verursachen; der Code prüft den Pointer und kehrt kontrolliert zurück, anstatt eine Exception zu werfen.
- `completion_handled` wird am Anfang jedes `create()`-Aufrufs auf `false` zurückgesetzt, sodass die Flag auch dann korrekt ist, wenn der Bildschirm neu erstellt wird.
- Alle vier Widget-Pointer (`progress_bar`, `status_label`, `title_label`, `percent_label`) werden in `onScreenDestroy` explizit auf null gesetzt, bevor der Destruktor von `GenericScreen` läuft; so wird die Verwendung veralteter Pointer in einem noch laufenden Value-Callback verhindert.

## Abhängigkeitsübersicht

| Abhängigkeit | Modul | Zweck |
|---|---|---|
| `GenericScreen` | [common_screens](common_screens.md) | Bildschirm-Container + virtuelle Tastenleiste |
| `VirtualButtonsComponent` | [common_screens](common_screens.md) | Untere Leiste mit drei Tasten; die mittlere Taste wird dynamisch ein- und ausgeblendet |
| `UIManager` / `ui_manager` | [ui_core](ui_core.md) | Registrierung des Bildschirms, Anwendung des Stils, Ausrichtungswinkel |
| `ESP3DXUi` / `esp3dXui` | [ui_core](ui_core.md) | Verfolgung des aktuellen Bildschirms; Semaphoren der Boot-Sequenz |
| `ESP3DValues` / `esp3dXValues` | [core_platform](Core_Platform_and_Infrastructure.md) | Threadsicherer Wertebus, der Fortschrittsaktualisierungen von Core 0 mit den LVGL-Änderungen auf Core 1 verbindet |
| `ESP3DSettings` / `esp3dXsettings` | [core_platform](Core_Platform_and_Infrastructure.md) | NVS-Byte-Lesen für `esp3d_macros_enabled` |
| `ESP3DTranslationService` | [core_platform](Core_Platform_and_Infrastructure.md) | Alle für den Benutzer sichtbaren Zeichenketten werden zur Laufzeit übersetzt |
| `ESP3DUpdateService` / `esp3dUpdateService` | [storage_and_configuration](Storage_and_Configuration.md) | Abfrage von Update-Typ und -Status; empfängt `updateCallbackWithDisplay` als Fortschritts-Hook |
| `macroManager` | [cnc_shared](cnc_shared.md) | Makroliste, die während der Verzögerung des Startbildschirms aus einer Datei geladen wird |
| `esp3d_log` / `esp3d_log_e` | [core_platform](Core_Platform_and_Infrastructure.md) | Heap- und Statusprotokollierung über beide Bildschirme hinweg |

---

## Designentscheidungen

### Warum der Startbildschirm `GenericScreen` nicht verwendet

Der Startbildschirm hat keine Tastenleiste, keinen Container und keine Registrierung bei einem Wertesystem. Die Verwendung von `GenericScreen` würde während des kurzen Startfensters, in dem der Speicherdruck am höchsten ist, einen unnötigen Speicher-Overhead verursachen. Ein nackter `lv_obj_create(NULL)`-Bildschirm ist ausreichend und verursacht keine zusätzlichen Allokationen.

### Warum der Update-Bildschirm in die Firmware eingebettete Schriftarten und Bilder verwendet

Während eines **Updates der Ressourcen-Partition** wird die Flash-Speicher-Partition `ui_resources` gelöscht und neu geschrieben, während der Update-Bildschirm aktiv ist. Jeder Zeiger in diese Partition (XIP-Schriftart, Bilddeskriptor aus `esp3d_resources.cpp`) verweist auf Speicher, der gerade aktiv geändert wird, was zu einer Datenbeschädigung oder einem Kohärenzfehler des Flash-Cache führen würde. Der Update-Bildschirm ist der einzige Bildschirm im Projekt, der:

- `ui_manager.applyLabelStyle()` mit einem festen `lv_font_montserrat_14`-Verweis überschreibt (in die Firmware-ELF kompiliert).
- Ein statisch kompiliertes Bildsymbol `ok_b_static` verwendet (zur Build-Zeit in `res_320_240/ok_b_static.c` oder `res_480_320/ok_b_static.c` generiert).

Siehe `docs/ui_resources/development.md` für das Binärformat der `ui_resources`-Partition und die Update-Mechanismen.

### Warum Fortschrittsaktualisierungen über `ESP3DValues` laufen

Das Update wird auf Core 0 (der Boot-Task) ausgeführt, während alle Änderungen an LVGL-Objekten auf Core 1 (dem LVGL-Task) erfolgen müssen, um die Single-Thread-Einschränkung von LVGL einzuhalten. Das Senden von Werten über `ESP3DValues` stellt eine threadsichere FIFO bereit, die von `esp3dXValues.handle()` innerhalb der LVGL-Task-Schleife abgearbeitet wird, wodurch jeder explizite Mutex oder `xTaskNotify` im eigenen Code des Bildschirms entfällt. Siehe `docs/architecture/screens_architecture.md` für das umfassendere LVGL-Threading-Modell.

### Absicherung des Abschlusses (`completion_handled`)

`checkCompletionState()` wird bei jedem Aufruf von `onUpdateValueChange` aufgerufen. Ohne die Absicherung `completion_handled` könnte eine schnelle Folge von Fortschritts-Callbacks nahe 100 % (gefolgt von einer abschließenden Statusaktualisierung) `showSuccess()` oder `showError()` mehrfach aufrufen, den Zustand des Widgets beschädigen oder ein doppeltes `esp_restart()` auslösen.


## Designdokumente (Repository)

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
