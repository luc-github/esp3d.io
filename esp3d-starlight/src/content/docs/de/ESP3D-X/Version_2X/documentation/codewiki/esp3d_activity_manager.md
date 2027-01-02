---
title: "ESP3D Activity Manager"
---

# ESP3D Activity Manager

## Übersicht

Das Modul `esp3d_activity_manager` stellt ein **zentrales System zur Erkennung von Benutzeraktivität und zur Benachrichtigung** für die Firmware des Handbediengeräts bereit. Seine Hauptaufgaben sind:

- **Erkennung von Benutzereingaben** (Touch, Tasten, Encoder, Potentiometer) in den BSP-Eingabe-Callbacks jedes Boards.
- **Übertragen von Aktivitätsereignissen** an alle interessierten Empfänger über einen leichtgewichtigen Broadcaster ohne Heap-Nutzung.
- **Verwaltung von Inaktivitäts-Timeouts** pro Empfänger, mit dem Auslösen von Schlaf- und Wake-up-Callbacks sowie einer zugehörigen Verblass-Animation zum Abdunkeln des Bildschirms.
- **Steuern des Eingabeverbrauchs**: Wenn der Bildschirm aus dem Schlaf aufwacht, wird das erste Touch-Ereignis verschluckt, damit nicht versehentlich ein UI-Element aktiviert wird.

Das Modul ist eine erforderliche ESP-IDF-Komponente, die von der BSP jedes unterstützten Boards mit `board_init()` initialisiert wird und aus der UI-Schicht über den Namespace `ActivityMonitoring` verwendet wird.

---

## Architektur

Das Modul ist in drei Schichten gegliedert, von denen jede eine klar abgegrenzte Aufgabe hat:

```mermaid
graph TD
    subgraph "ESP-IDF-Komponente (components/esp3d_activity_manager/)"
        AM["activity_manager.c/.h<br/><b>C-Broadcaster</b><br/>Statisches Array mit 4 Registrierungs-Slots<br/>activity_manager_init()<br/>activity_manager_register/unregister()<br/>activity_process_event()"]
        AS["ActivitySubscriber.h/.cpp<br/><b>C++-RAII-Wrapper</b><br/>Zustandsmaschine für den Timeout<br/>Wake-/Sleep-Callbacks<br/>Flag zur Fade-Unterbrechung"]
    end

    subgraph "UI-Ebene (main/display/)"
        AMon["activity_monitoring.cpp<br/><b>Namespace ActivityMonitoring</b><br/>g_screenSubscriber<br/>LVGL-Timer (1 s)<br/>setup()"]
    end

    subgraph "BSP-Ebene (boards/*/components/bsp/)"
        BSP["board_init.c<br/>touch_read_cb()<br/>button_read_cb()<br/>encoder_read_cb()<br/>…"]
    end

    BSP -->|"activity_manager_init() beim Booten"| AM
    BSP -->|"activity_process_event() bei jedem Eingabereignis"| AM
    AM -->|"Sendet an registrierte Slots"| AS
    AS -->|"enable() / disable() registrieren/deregistrieren Slot"| AM
    AS -->|"im Besitz von"| AMon
    AMon -->|"LVGL-Timer ruft handle() alle 1 s auf"| AS
    AMon -->|"registriert den server_status-Wert"| AM
```

### Komponentendateien

| Datei | Sprache | Rolle |
|---|---|---|
| `components/esp3d_activity_manager/activity_manager.h` | C | Öffentliche C-API, Typen, Konstanten |
| `components/esp3d_activity_manager/activity_manager.c` | C | Implementierung des Broadcasters |
| `components/esp3d_activity_manager/ActivitySubscriber.h` | C++ | Deklaration des RAII-Wrappers |
| `components/esp3d_activity_manager/ActivitySubscriber.cpp` | C++ | Implementierung des RAII-Wrappers |
| `main/display/activity_monitoring.h` | C++ | Öffentliche API von `ActivityMonitoring` |
| `main/display/activity_monitoring.cpp` | C++ | Bildschirm-Subscriber + LVGL-Timer |

---

## C-Ebene: `activity_manager`

### Typen und Konstanten

```c
// Maximum number of simultaneous subscribers (compile-time, default 4)
#ifndef ACTIVITY_MANAGER_MAX_SUBSCRIBERS
#define ACTIVITY_MANAGER_MAX_SUBSCRIBERS 4
#endif

// Subscriber handle type
typedef uint8_t activity_subscriber_id_t;
#define ACTIVITY_SUBSCRIBER_ID_INVALID 0xFF

// Callback signature:
// - user_data:    context pointer provided at registration
// - is_ui_linked: output — set true if this subscriber is tied to the UI
// - returns true  on wake-up (first activity after sleep) → event consumed
// - returns false for normal activity                     → event processed
typedef bool (*activity_callback_t)(void *user_data, bool *is_ui_linked);
```

Die interne Empfänger-Tabelle ist ein **statisches Array** im DRAM — keine Heap-Allokierung, kein Fragmentierungsrisiko:

```c
typedef struct {
    activity_callback_t callback;
    void *user_data;
} subscriber_entry_t;

static subscriber_entry_t subscribers[ACTIVITY_MANAGER_MAX_SUBSCRIBERS];
```

### Öffentliche API

| Funktion | Beschreibung |
|---|---|
| `activity_manager_init()` | Füllt die Empfänger-Tabelle mit Nullen. Wird einmal vom BSP `board_init()` aufgerufen. |
| `activity_manager_register(callback, user_data)` | Sucht den ersten freien Slot und speichert den Callback. Gibt den Slot-Index (ID) oder `ACTIVITY_SUBSCRIBER_ID_INVALID` zurück. |
| `activity_manager_unregister(id)` | Löscht den Slot. Gibt `ESP_ERR_INVALID_ARG` oder `ESP_ERR_NOT_FOUND` bei Missbrauch zurück. |
| `activity_process_event()` | Ruft jeden Nicht-Null-Callback auf. Gibt **`true`** zurück, wenn das Event an LVGL weitergeleitet werden soll, **`false`**, wenn ein UI-gebundener Empfänger gerade aufgewacht ist und das Event verbraucht werden muss. |
| `activity_manager_get_subscriber_count()` | Gibt die Anzahl der aktiven (nicht Null) Slots zurück. |
| `activity_process_system_event()` | Wie `activity_process_event()`, für ein Event, das **keine Benutzereingabe** ist (Änderung des Verbindungsstatus). Während seines Broadcasts gibt `activity_event_is_user_input()` `false` zurück. |
| `activity_event_is_user_input()` | Für einen Empfänger-Callback: `true`, wenn das Event von einer Benutzereingabe kommt (Touch, Taste, Encoder, Schalter, Potentiometer), `false` innerhalb von `activity_process_system_event()`. Ein Benutzer-Event, das zur gleichen Zeit von einem anderen Task gesendet wird, wird dann als System-Event gesehen (harmlos). |

### Empfänger

| Empfänger | UI-gebunden | Rolle |
|---|---|---|
| `ActivityMonitoring::g_screenSubscriber` | Ja | Bildschirm-Timeout: Schlaf (Ausblenden) und Aufwachen (Helligkeit wiederhergestellt); der Aufweck-Touch wird verbraucht |
| grblHAL MPG (`ESP3DGCodeHandlerService::_onActivityEvent`, registriert in `begin()`) | Nein | Nur Benutzereingabe: holt ein zurückgegebenes MPG-Token zurück oder startet die Verzögerung für die Idle-Freigabe neu, solange es gehalten wird (siehe `docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md` §4.5). Verbraucht die Eingabe nie. |

### Verarbeitungslogik der Events

```mermaid
flowchart TD
    A["activity_process_event() aufgerufen"] --> B["Alle Subscriber-Slots durchlaufen"]
    B --> C{"slot.callback\n!= NULL?"}
    C -- Nein --> B
    C -- Ja --> D["callback(user_data, &is_ui_linked) aufrufen"]
    D --> E{"true zurückgegeben\n(Aufwachen)?"}
    E -- Nein --> B
    E -- "Ja + is_ui_linked = true" --> F["any_ui_wake_up = true"]
    F --> B
    E -- "Ja + is_ui_linked = false" --> G["Nicht-UI-Aufwachen protokollieren\n(blockiert die Eingabe NICHT)"]
    G --> B
    B --> H{"any_ui_wake_up?"}
    H -- Ja --> I["return false\n(Ereignis verbraucht)"]
    H -- Nein --> J["return true\n(Ereignis normal verarbeitet)"]
```

---

## C++-Schicht: `ActivitySubscriber`

`ActivitySubscriber` ist ein **nur verschiebbares RAII-Objekt**, das einen Subscriber-Slot mit Folgendem kapselt:

- Ein konfigurierbarer **Timeout** bei Inaktivität (`uint64_t`, Millisekunden, gemessen über FreeRTOS-Ticks).
- Ein **Wake-up-Callback** (`std::function<void()>`), der beim ersten erkannten Aktivität aufgerufen wird, nachdem der Subscriber geschlafen hat.
- Ein **Sleep-Callback**, der aufgerufen wird, sobald der Timeout abläuft, ohne dass zwischendurch Aktivität auftrat.
- Ein Flag **`linkedToUI`**, das steuert, ob ein Aufwachen dazu führt, dass das auslösende Eingabeevent von LVGL verbraucht wird oder nicht.
- Ein **gemeinsames Flag `_fading`** (statisch, volatile), das ein sauberes Unterbrechen der Fade-Schleife des Schlafens durch ein gleichzeitiges Aufwachen ermöglicht.

### Zustandsautomat

```mermaid
stateDiagram-v2
    [*] --> Disabled : konstruiert
    Disabled --> Active : enable()\nregistriert Slot\n_isActive = (timeout > 0)
    Active --> Sleeping : handle() erkennt\nelapsed >= timeout\nonSleep() ausgelöst
    Sleeping --> Active : onNotify() wird vom Broadcaster aufgerufen\nonWakeUp() ausgelöst\ngibt true zurück (Aufwachen)
    Active --> Active : onNotify() wird aufgerufen\ngibt false zurück (normale Aktivität)\n_lastActivityMs aktualisiert
    Active --> Disabled : disable() oder Destruktor
    Sleeping --> Disabled : disable() oder Destruktor
```

### Wichtige Methoden

| Methode | Beschreibung |
|---|---|
| `enable()` | Registriert beim Aktivitätsmanager; startet die Inaktivitätsuhr. Idempotente Absicherung — gibt `false` zurück, wenn bereits registriert. |
| `disable()` | Meldet den Slot ab. Wird automatisch vom Destruktor aufgerufen. |
| `handle()` | Wird vom LVGL-Timer alle 1 s aufgerufen. Prüft `elapsed >= _timeoutMs`; wenn true, wechselt er in den Schlafzustand und löst `_onSleep` aus. |
| `onNotify(is_ui_linked*)` | Interner Callback, der über einen statischen Trampoline aufgerufen wird. Aktualisiert `_lastActivityMs`. Gibt `true` beim Übergang zum Aufwachen zurück, `false` bei normaler Aktivität. Setzt `*is_ui_linked` aus `_linkedToUI`. |
| `setTimeout(ms)` | Aktualisiert das Timeout und setzt die Aktivitätsuhr zurück. Kann aufgerufen werden, solange die Registrierung aktiv ist. |
| `getElapsedTime()` | Gibt die Millisekunden seit der letzten erkannten Aktivität zurück. |
| `isActive()` | `true`, solange der Empfänger wach ist und das Timeout nicht abgelaufen ist. |
| `isFading()` / `setFading()` / `interruptFade()` | Statische Helfer zur Koordination der Fade-Animation der Hintergrundbeleuchtung zwischen den Schlaf- und Wake-Callbacks. |

### `linkedToUI`-Flag

Dieses Flag unterscheidet zwei Klassen von Empfängern:

| `linkedToUI` | Verhalten beim Aufwachen |
|---|---|
| `true` (z. B. Bildschirm-Hintergrundbeleuchtung) | `activity_process_event()` gibt `false` zurück → Das BSP **unterdrückt die Eingabe**, damit die erste Berührung keine UI-Aktion auslöst. |
| `false` (z. B. MPG-Drehgeber) | `activity_process_event()` gibt `true` zurück → Das BSP **verarbeitet die Eingabe normal** — die physischen Bedienelemente reagieren immer sofort, auch wenn der Bildschirm aufgeweckt wird. |

---

## UI-Ebene: Namespace `ActivityMonitoring`

Dieser Namespace ist in `main/display/activity_monitoring.h/.cpp` definiert, besitzt den konkreten Bildschirm-Empfänger und bindet ihn an die LVGL-Event-Schleife.

### Globaler Bildschirm-Empfänger

```cpp
ActivitySubscriber g_screenSubscriber(
    0,              // timeout disabled initially; set by initialize() from NVS
    wakeUpCallback, // restores saved brightness; emits ESP3D_WAKEUP_SOUND
    sleepCallback,  // gradual fade: current brightness → 0 in 50 ms steps,
                    //               interruptible by concurrent wake-up
    true            // linkedToUI: consume first touch on wake-up
);
```

Der **Sleep-Callback** führt ein blockierendes Ausblenden in einer `vTaskDelay`-Schleife aus. Bei jedem Durchlauf prüft er `ActivitySubscriber::isFading()` — wenn ein gleichzeitiges Aufwachen das Flag über `interruptFade()` löscht, verlässt die Schleife vorzeitig und lässt die Hintergrundbeleuchtung auf dem aktuellen Level. Der **Wake-up-Callback** stellt sie anschließend auf die in NVS gespeicherte Helligkeit wieder her (`esp3d_brightness_level`).

### Initialisierungsablauf

```mermaid
sequenceDiagram
    participant BSP as BSP board_init()
    participant AM as activity_manager.c
    participant UI as ActivityMonitoring::setup()
    participant Sub as g_screenSubscriber
    participant Val as ESP3DValues / ESP3DSettings

    BSP->>AM: activity_manager_init()
    Note over AM: Subscribertabelle auf null gesetzt

    UI->>UI: initialize() [nur beim ersten Aufruf]
    UI->>Val: esp3dXsettings.readUint32(esp3d_screen_timeout)
    UI->>Sub: setTimeout(timeout_ms)
    UI->>Val: esp3dXValues.subscribe(server_status, onServerStatusActivity)
    UI->>AM: lv_timer_create(activity_timer_callback, 1000 ms)
    Note over AM: LVGL-Timer löst handle() jede Sekunde aus

    UI->>Sub: enable()
    Sub->>AM: activity_manager_register(onNotifyStatic, this)
    AM-->>Sub: subscriber_id (z. B. Slot 0)
```

`ActivityMonitoring::setup()` ist **idempotent**: Es ist sicher, es von mehreren Ansichten aus aufzurufen. Das interne Flag `system_initialized` stellt sicher, dass `initialize()` nur einmal ausgeführt wird. Ein anschließender Aufruf ruft lediglich `enable()` auf, wenn der Subscriber noch nicht registriert ist.

Aufruf aus: `main/display/cnc/screens/main_screen.cpp` (Funktion `create()`).

### Serverstatus als Aktivitätsquelle

Zusätzlich zur direkten Hardware-Eingabe löst jede Änderung des beobachteten Werts `server_status` (siehe [values](values.md)) ein Aktivitätsereignis aus:

```cpp
static bool onServerStatusActivity(ESP3DValuesIndex idx,
                                    const char *value,
                                    ESP3DValuesCbAction action)
{
    if (idx == ESP3DValuesIndex::server_status) {
        activity_process_system_event();   // keeps screen awake on connection events
    }
    return true;   // remain subscribed
}
```

Dies verhindert, dass der Bildschirm bei Änderungen des CNC-Verbindungsstatus (Verbindungsaufbau, verbunden, Verbindungsabbau) dunkel wird. Es handelt sich um ein **System**-Ereignis und nicht um eine Benutzereingabe: Der MPG-Subscriber ignoriert es (das Zurückgeben des MPG-Tokens ändert den Status; als Benutzereingabe würde es das Token sofort wieder an sich nehmen).

### Timeout-Konfiguration

Der Timeout-Wert wird bei der Initialisierung aus NVS gelesen:

```
ESP3DSettingIndex::esp3d_screen_timeout  →  uint32_t (seconds)  →  converted to ms
```

Er kann zur Laufzeit über die Einstellungsansicht Screen Timeout aktualisiert werden (`main/display/screens/screen_timeout_screen.cpp`):

```cpp
ActivityMonitoring::g_screenSubscriber.setTimeout(timeout_ms);
```

Ein `setTimeout()`-Aufruf, solange der Subscriber aktiviert ist, setzt die Inaktivitätsuhr zurück und setzt `_isActive = true`, wodurch ein sofortiges ungewolltes Auslösen des Sleep-Modus verhindert wird.

---

## Datenfluss: Eingabereignis bis zum Aufwecken des Bildschirms

```mermaid
sequenceDiagram
    participant HW as Hardware (Touch / Taste / Drehgeber)
    participant BSP as BSP-Eingabe-Callback
    participant AM as activity_manager.c
    participant Sub as g_screenSubscriber
    participant LVGL as LVGL-Engine

    HW->>BSP: Roheingabe erkannt
    BSP->>AM: activity_process_event()
    AM->>Sub: onNotifyStatic(userData, &is_ui_linked)
    Sub->>Sub: _lastActivityMs = now (FreeRTOS-Ticks)

    alt Bildschirm schlief (_isActive == false)
        Sub->>Sub: _isActive = true
        Sub->>Sub: _onWakeUp() - stellt Helligkeit wieder her
        Sub-->>AM: return true (Aufwachen), *is_ui_linked = true
        AM-->>BSP: return false (Ereignis verarbeitet)
        BSP->>LVGL: Eingabe unterdrücken (state = RELEASED)
    else Bildschirm war bereits aktiv (_isActive == true)
        Sub-->>AM: return false (normale Aktivität), *is_ui_linked = true
        AM-->>BSP: return true (normal verarbeiten)
        BSP->>LVGL: Eingabekoordinaten weiterleiten
    end
```

---

## Datenfluss: Inaktivitäts-Timeout → Bildschirm-Sleep

```mermaid
sequenceDiagram
    participant Timer as LVGL-Timer (1 s)
    participant Sub as g_screenSubscriber
    participant BL as Treiber der Hintergrundbeleuchtung

    Timer->>Sub: handle()
    Sub->>Sub: elapsed = now - _lastActivityMs

    alt elapsed >= _timeoutMs
        Sub->>Sub: _isActive = false
        Sub->>Sub: _onSleep() - Ausblenden beginnen
        Sub->>BL: setFading(true)
        loop alle 50 ms, Helligkeitsschritt -10
            Sub->>BL: backlight_set(brightness--)
            alt Weckereignis während des Ausblendens
                Note over Sub,BL: interruptFade() löscht das Flag _fading
                Sub->>Sub: Schleife vorzeitig verlassen
            end
        end
        Sub->>BL: backlight_set(0), falls nicht unterbrochen
        Sub->>Sub: setFading(false)
    else elapsed < _timeoutMs
        Note over Sub: Bildschirm bleibt aktiv, nichts zu tun
    end
```

---

## BSP-Integrationsmuster

Das `board_init()` jedes unterstützten Boards folgt dem gleichen Muster:

```c
// 1. Initialize at board startup (before LVGL starts)
ret = activity_manager_init();

// 2a. In touch / button callbacks — on press start:
//     Check if the event should reach LVGL or be consumed for wake-up.
if (activity_process_event()) {
    // Event processed normally — forward coordinates to LVGL
    data->state   = LV_INDEV_STATE_PRESSED;
    data->point.x = x;
    data->point.y = y;
} else {
    // Event consumed for screen wake-up — do not forward to LVGL
    data->state = LV_INDEV_STATE_RELEASED;
    touch_consumed_for_wakeup = true;
}

// 2b. On release — always signal activity (sustains screen while gesture runs)
if (!touch_consumed_for_wakeup) {
    activity_process_event();
}
```

Das lokale Flag `touch_consumed_for_wakeup` sorgt dafür, dass beim Aufwachen die **gesamte Sequenz aus Drücken, Ziehen und Loslassen** unterdrückt wird und nicht nur der anfängliche Touch-down.

---

## Speicher und Einschränkungen

| Eigenschaft | Wert |
|---|---|
| Maximale Anzahl Subscribers | 4 (Compile-Zeit `ACTIVITY_MANAGER_MAX_SUBSCRIBERS`) |
| DRAM-Verbrauch | `4 × sizeof(subscriber_entry_t)` ≈ 32 Bytes |
| Heap-Allokierungen | **Keine** — nur statisches Array |
| FreeRTOS-Abhängigkeit | `xTaskGetTickCount()` für ms-Zeitstempel über `pdTICKS_TO_MS()` |
| Threadsicherheit | Alle Aufrufe stammen aus dem LVGL-Task (Core 1). Für den aktuellen Subscriber-Set ist keine Synchronisierung über Core-Grenzen hinweg nötig. |
| Flag `_fading` | `volatile bool` — sichtbar über jede potenzielle Task-Grenze zwischen Sleep-Fade- und Wake-Callbacks. |

> ⚠️ **LVGL-Threadregel**: `ActivitySubscriber::handle()` und alle `ActivityMonitoring`-Aufrufe laufen auf Core 1 (LVGL-Task). Ein Aufruf von `activity_process_event()` aus einem Task auf Core 0 würde einen Mutex um die Subscribertabelle erfordern.

---

## Abhängigkeiten

```mermaid
graph LR
    AM["esp3d_activity_manager\n(Komponente)"] --> LOG["esp3d_log\n(Komponente)"]
    AM --> IDF["ESP-IDF\nesp_err.h / FreeRTOS"]
    AMon["activity_monitoring.cpp"] --> AM
    AMon --> LVGL["LVGL\nlv_timer_create"]
    AMon --> VAL["ESP3DValues\nserver_status-Abonnement"]
    AMon --> SET["ESP3DSettings\nesp3d_screen_timeout\nesp3d_brightness_level"]
    AMon --> BL["disp_backlight BSP-Treiber\nbacklight_set()"]
    BSP["BSP board_init.c\n(alle Boards)"] --> AM
```

- **[esp3d_log](esp3d_log.md)**: Die Makros `esp3d_log()` / `esp3d_log_e()` werden durchgängig verwendet.
- **[values](values.md)**: Observable-Wertsystem; das `server_status`-Abonnement hält den Bildschirm bei Verbindungsereignissen aktiv.
- **ESP3DSettings**: NVS-basierte Einstellungen; `esp3d_screen_timeout` und `esp3d_brightness_level` werden bei der Initialisierung bzw. beim jeweiligen Aufwachen gelesen.
- **[bsp_board_initialization](bsp_board_initialization.md)**: Bei jedem Board ruft `board_init()` als ersten Schritt `activity_manager_init()` auf und verknüpft alle weiteren Eingabe-Callbacks mit `activity_process_event()`.
- **Treiber für das Display-Backlight des BSP**: `disp_backlight.h` / `backlight_set()` — Helligkeitssteuerung auf Hardware-Ebene, geschützt durch das Compiler-Flag `ESP3D_BRIGHTNESS_CONTROL_FEATURE`.
- **LVGL**: `lv_timer_create()` steuert den periodischen `handle()`-Aufruf in 1-Sekunden-Intervallen.

---

## Build-Konfiguration

Die Komponente ist als Abhängigkeit in der `CMakeLists.txt` des BSP jedes Boards deklariert:

```cmake
# boards/<board>/components/bsp/CMakeLists.txt
idf_component_register(
    ...
    REQUIRES "esp3d_activity_manager"
)
```

Die Komponente selbst benötigt nur `esp3d_log`:

```cmake
# components/esp3d_activity_manager/CMakeLists.txt
idf_component_register(
    SRCS "activity_manager.c" "ActivitySubscriber.cpp"
    INCLUDE_DIRS .
    REQUIRES "esp3d_log"
)
```

Die CMake-Option `ESP3D_BRIGHTNESS_CONTROL_FEATURE` schaltet die gesamte Fade-Logik der Hintergrundbeleuchtung in `activity_monitoring.cpp` frei. Wenn sie deaktiviert ist, wird der LVGL-Timer weiterhin erstellt (zur Erweiterbarkeit), aber `g_screenSubscriber` wird nicht instanziiert und es werden keine Aufrufe der Hintergrundbeleuchtung ausgeführt.

---

## Einen neuen Empfänger hinzufügen

Um einen zweiten Empfänger hinzuzufügen (z. B. eine MPG-Aufweckanzeige):

```cpp
// 1. Construct with linkedToUI = false — physical input is never blocked
ActivitySubscriber mpgSubscriber(
    30000,                          // 30-second inactivity timeout
    []() { /* wake indication */ },
    []() { /* sleep indication */ },
    false                           // linkedToUI = false: never consumes input
);

// 2. Enable during setup (before LVGL starts processing events)
mpgSubscriber.enable();

// 3. handle() must be called periodically.
//    Either reuse the existing LVGL timer in activity_monitoring.cpp,
//    or create a dedicated lv_timer_create() call for this subscriber.
```

Die Empfängertabelle unterstützt bis zu `ACTIVITY_MANAGER_MAX_SUBSCRIBERS` (Standard 4) gleichzeitige Slots. Erhöhen Sie diese Konstante, wenn mehr Empfänger benötigt werden — der DRAM-Verbrauch beträgt 8 Bytes pro zusätzlichem Slot.

---

## Verwandte Dokumentation

- [bsp_board_initialization](bsp_board_initialization.md) — in `board_init()` jedes Boards ist dieses Modul integriert.
- [bsp_board_initialization_inputs](bsp_board_initialization_inputs.md) — Muster für BSP-Eingabecallbacks, in denen `activity_process_event()` bedingt aufgerufen wird.
- [bsp_board_initialization_display](bsp_board_initialization_display.md) — Initialisierung von Anzeige und Hintergrundbeleuchtung, die von den Sleep-/Wake-Callbacks gesteuert wird.
- [values](values.md) — beobachtbares Wertesystem; `server_status` löst Aktivitätsereignisse aus.
- [esp3d_log](esp3d_log.md) — Logging-Makros, die in diesem Modul durchgängig verwendet werden.
