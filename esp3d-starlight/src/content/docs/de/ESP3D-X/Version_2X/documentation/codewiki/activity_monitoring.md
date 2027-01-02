---
title: "Aktivitätsüberwachung"
---

# Aktivitätsüberwachung

## Einführung

`activity_monitoring` (`main/display/activity_monitoring.cpp/.h`) ist das Modul der Display-Schicht, das den Timeout bei Inaktivität des Bildschirms und das Aufwach-/Schlafverhalten für das Display des CNC-Handbediengeräts implementiert. Es verbindet die plattformnahe Komponente [`esp3d_activity_manager`](esp3d_activity_manager.md) mit dem restlichen UI-System: Es liest den konfigurierten Timeout aus den NVS-Einstellungen, bindet die Animation zum Ausblenden der Hintergrundbeleuchtung ein, registriert sich als Aktivitätsquelle für Änderungen des Verbindungsstatus und steuert die periodische Timeout-Prüfung über einen LVGL-Timer.

Wenn `ESP3D_BRIGHTNESS_CONTROL_FEATURE` aktiviert ist, dimmt das Modul den Bildschirm nach einer konfigurierbaren Zeitspanne ohne Aktivität allmählich auf Schwarz ab und stellt die volle Helligkeit bei der nächsten Berührung durch den Benutzer oder bei einem Systemereignis wieder her. Ist die Funktion deaktiviert, initialisiert das Modul seinen LVGL-Timer trotzdem (leerer Funktionskörper), damit Aufrufer nicht gegen das Build-Flag absichern müssen.

Das gesamte Modul läuft auf **Core 1** (dem LVGL-Task). Es werden keine Aufrufe über Core-Grenzen hinweg ausgeführt.

---

## Position in der UI-Schicht

```mermaid
graph TD
    subgraph "UI-Ebene - main/display/"
        ACT["activity_monitoring\n(dieses Modul)"]
        UI["ui_core\nUIManager / LVGL-Task"]
        SCR["common_screens\nSplash-Bildschirm → Aufrufer von setup()"]
        CNC["cnc_shared\nHauptbildschirm → Aufrufer von setup()"]
    end

    subgraph "Plattform-Komponente"
        MGR["esp3d_activity_manager\nC-Broadcaster + ActivitySubscriber"]
    end

    subgraph "Plattform-Dienste"
        SETS["ESP3DSettings\n(NVS)"]
        VALS["ESP3DValues\nserver_status"]
        BL["disp_backlight\nbacklight_set()"]
    end

    SCR -->|"ActivityMonitoring::setup()"| ACT
    CNC -->|"ActivityMonitoring::setup()"| ACT
    ACT -->|"ActivitySubscriber\nactivity_process_event"| MGR
    ACT -->|"lv_timer_create (1000 ms)"| UI
    ACT -->|"readUint32 / readByte"| SETS
    ACT -->|"subscribe server_status"| VALS
    ACT -->|"backlight_set()"| BL

    MGR -->|"BSP Touch-/Button-Callbacks\nactivity_process_event()"| BSP["BSP board_init\n(alle Boards)"]
```

Die vollständige Architektur von `esp3d_activity_manager` (Broadcaster, Zustandsmaschine `ActivitySubscriber`, BSP-Integrationsmuster) finden Sie in [esp3d_activity_manager.md](esp3d_activity_manager.md).

---

## Modularchitektur

Das Modul hat zwei konkrete Artefakte: ein **globales Subscriber-Objekt** und einen **privaten LVGL-Timer**, die durch die einzige öffentliche Funktion `setup()` verbunden werden.

```mermaid
graph LR
    subgraph "activity_monitoring.cpp"
        GS["g_screenSubscriber\nActivitySubscriber\n(linkedToUI=true)"]
        TIMER["LVGL Timer\n1000 ms"]
        SETUP["setup()"]
        INIT["initialize()\n(einmal aufgerufen)"]
        SRV["onServerStatusActivity()\nserver_status-Beobachter"]
    end

    SETUP --> INIT
    INIT -->|"setTimeout(ms)"| GS
    INIT -->|"lv_timer_create"| TIMER
    INIT -->|"esp3dXValues.subscribe"| SRV
    SETUP -->|"enable()"| GS

    TIMER -->|"activity_timer_callback()"| GS
    SRV  -->|"activity_process_event()"| GS
```

### `g_screenSubscriber` — globaler Bildschirm-Subscriber

Wird zur Zeit der statischen Initialisierung erzeugt, bevor `setup()` aufgerufen wird. Sein Timeout beginnt bei `0` (deaktiviert) und wird in `initialize()` auf den NVS-Wert gesetzt.

**Wake-up-Lambda** (wird ausgelöst, wenn `activity_process_event()` den schlafenden Subscriber aufweckt):

```
1. ActivitySubscriber::interruptFade() — clears _fading to stop any running fade loop
2. ESP3D_WAKEUP_SOUND macro — plays audible wake tone (board-dependent)
3. backlight_set( readByte(esp3d_brightness_level) ) — restores saved brightness
```

**Sleep-Lambda** (wird ausgelöst, wenn `handle()` erkennt, dass die verstrichene Zeit ≥ dem Timeout entspricht):

```
1. _fading = true
2. Read current brightness from NVS
3. Loop: backlight_set(brightness); vTaskDelay(50 ms); brightness -= 10
   Exit condition: brightness <= 0  OR  _fading == false (interrupted by wake-up)
4. backlight_set(0) if loop ended naturally
5. _fading = false
```

> **LVGL-Hinweis:** `vTaskDelay()` wird innerhalb des Sleep-Lambdas aufgerufen, das in einem LVGL-Timer-Callback ausgeführt wird. Die Verzögerung ist begrenzt (~1,25 s maximal für einen vollständigen Fade) und kann sofort über `interruptFade()` unterbrochen werden. Fügen Sie diesem Callback keine aufwendigere Arbeit hinzu.

---

## Ablauf der Initialisierung

```mermaid
flowchart TD
    A["ActivityMonitoring::setup()"] --> B{system_initialized?}

    B -- Nein --> C["esp3d_screen_timeout lesen\n(NVS, uint32_t Sekunden → ms)"]
    C --> D["g_screenSubscriber.setTimeout(timeout_ms)"]
    D --> E["esp3dXValues.subscribe(\n  server_status, onServerStatusActivity)"]
    E --> F["lv_timer_create(\n  activity_timer_callback, 1000 ms, nullptr)"]
    F --> G["system_initialized = true"]
    G --> H

    B -- Ja --> H{ESP3D_BRIGHTNESS\n_CONTROL_FEATURE?}

    H -- Nein --> Z["return"]
    H -- Ja --> I{"g_screenSubscriber\n.isEnabled()?"}
    I -- Ja --> Z
    I -- Nein --> J["g_screenSubscriber.enable()\nregistriert Slot beim activity_manager\n_isActive = true"]
    J --> Z
```

`setup()` ist **idempotent** — es ist unbedenklich, es von mehreren Ansichten aus aufzurufen:

| Aufruf | Wirkung |
|---|---|
| Erster Aufruf (z. B. Splash-Screen) | Führt die vollständige Initialisierung aus: liest NVS, startet den LVGL-Timer, registriert sich für `server_status`, aktiviert den Empfänger |
| Spätere Aufrufe (z. B. Hauptansicht) | Keine Aktion, wenn der Empfänger bereits aktiviert ist; aktiviert ihn erneut, wenn er ausdrücklich deaktiviert wurde |

---

## Datenflüsse

### Regelmäßige Timeout-Prüfung (LVGL-Timer → Sleep)

```mermaid
sequenceDiagram
    participant LVGL as LVGL Task (Core 1)
    participant TCB as activity_timer_callback
    participant GS as g_screenSubscriber.handle()
    participant BL as Treiber der Hintergrundbeleuchtung

    loop Alle 1000 ms
        LVGL->>TCB: Timer auslösen
        TCB->>GS: handle()
        GS->>GS: elapsed = now - _lastActivityMs

        alt elapsed >= timeout AND _isActive
            GS->>GS: _isActive = false
            GS->>BL: Sleep-Lambda → auf 0 ausblenden (50-ms-Schritte)
        else
            GS->>GS: No-op - weiterhin innerhalb des Timeout-Fensters
        end
    end
```

### Verbindungsstatus-Ereignis → Aufwachen des Bildschirms

```mermaid
sequenceDiagram
    participant NET as Netzwerk/Transport
    participant VAL as ESP3DValues
    participant SRV as onServerStatusActivity
    participant AM as activity_manager
    participant GS as g_screenSubscriber

    NET->>VAL: setValue(server_status, new_value)
    VAL->>SRV: onServerStatusActivity(idx, value, action)
    SRV->>AM: activity_process_event()
    AM->>GS: onNotifyStatic → _lastActivityMs = now
    alt Bildschirm war im Ruhezustand
        GS->>GS: _isActive = true
        GS->>BL: Wake-Lambda → Helligkeit wiederherstellen
    end
```

Dies stellt sicher, dass der Bildschirm aufwacht, sobald eine CNC-Verbindung hergestellt oder getrennt wird, auch ohne physische Benutzereingabe.

### Hardware-Eingabe → Aufwachen / Durchreichen

Dieser Pfad wird von der BSP-Schicht verwaltet, nicht von diesem Modul. Siehe [esp3d_activity_manager.md](esp3d_activity_manager.md) — *BSP Integration Pattern* und *Data Flow: Input Event to Screen Wake-Up* für die vollständige Abfolge, einschließlich der Frage, wie `activity_process_event()` `false` zurückgibt, um die erste Berührung beim Aufwachen zu unterdrücken.

---

## Helligkeits-Fade-Animation

```mermaid
flowchart LR
    A["_onSleep() aufgerufen\n_isActive → false"] --> B["_fading = true"]
    B --> C["brightness = readByte(esp3d_brightness_level)"]
    C --> D{"brightness > 0\nUND _fading?"}
    D -- Ja --> E["backlight_set(brightness)\nvTaskDelay(50 ms)\nbrightness -= 10"]
    E --> D
    D -- Nein --> F{"_fading weiterhin true?"}
    F -- Ja --> G["backlight_set(0)\n_fading = false\n(abgeschlossen)"]
    F -- Nein --> H["Unterbrochen durch Aufwachen\nkein weiterer Schreibvorgang"]

    style G fill:#222,color:#eee
    style H fill:#f90,color:#111
```

Der Aufruf von `interruptFade()` innerhalb der Wake-up-Lambda löscht `_fading` atomar, wodurch die Fade-Schleife in ihrer nächsten Iteration endet, ohne `backlight_set(0)` zu schreiben. Die Wake-up-Lambda schreibt unmittelbar danach die Zielhelligkeit.

---

## Laufzeitkonfiguration

### Bei der Initialisierung gelesene Einstellungen

| Einstellungsindex | Typ | Verwendung |
|---|---|---|
| `esp3d_screen_timeout` | `uint32_t` (Sekunden) | Schwellwert für Inaktivität; `0` deaktiviert das Timeout |
| `esp3d_brightness_level` | `uint8_t` | Beim Aufwachen wiederhergestellte Helligkeit; Ausgangswert des Fades |

Beide werden über `esp3dXsettings` gelesen. Siehe [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) für die `ESP3DSettings`-NVS-API.

### Aktualisierung des Timeouts zur Laufzeit

Die Einstellungsansicht für das Bildschirm-Timeout (`screen_timeout_screen.cpp`) aktualisiert das Timeout zur Laufzeit, ohne das System neu zu starten:

```cpp
// From screen_timeout_screen.cpp (after user confirms a new value)
ActivityMonitoring::g_screenSubscriber.setTimeout(new_timeout_ms);
```

`setTimeout()` setzt die Inaktivitätsuhr zurück und setzt `_isActive = true`, wodurch ein ungewolltes sofortiges Eingehen des Sleep-Modus verhindert wird, falls der Timeout zuvor abgelaufen war.

---

## Build-Konfiguration

```cmake
# CMakeLists.txt
option(ESP3D_BRIGHTNESS_CONTROL_FEATURE "Enable display brightness / screen timeout" OFF)
```

| Symbol | Wenn AUS |
|---|---|
| `g_screenSubscriber` | Nicht kompiliert |
| Wake-/Sleep-Lambdas | Nicht kompiliert |
| `onServerStatusActivity` | Nicht kompiliert |
| LVGL-Timer | Wird erstellt, Callback-Body ist ein leerer No-op |
| `setup()` | Kann sicher aufgerufen werden; protokolliert `system_initialized`, erstellt den Timer |

Die Aufrufer benötigen keinen Compile-Time-Guard um `ActivityMonitoring::setup()` herum.

---

## Öffentliche API

### `ActivityMonitoring::setup()`

```cpp
// main/display/activity_monitoring.h
namespace ActivityMonitoring {
    void setup();
}
```

| Eigenschaft | Detail |
|---|---|
| Thread | Muss aus dem LVGL-Task (Core 1) aufgerufen werden |
| Idempotent | Ja — kann aus beliebiger Ansicht beliebig oft aufgerufen werden |
| Nebeneffekte beim ersten Aufruf | Liest NVS, startet den LVGL-Timer, registriert sich für `server_status`, aktiviert den Subscriber |
| Nebeneffekte bei weiteren Aufrufen | Aktiviert den Subscriber, falls er deaktiviert ist; No-op, falls er bereits aktiviert ist |
| Feature-Guard erforderlich | Nein — immer sicher, unabhängig von `ESP3D_BRIGHTNESS_CONTROL_FEATURE` |

### `ActivityMonitoring::g_screenSubscriber` (nur mit aktiviertem Feature)

```cpp
#if ESP3D_BRIGHTNESS_CONTROL_FEATURE
extern ActivitySubscriber g_screenSubscriber;
#endif
```

Für zwei Anwendungsfälle bereitgestellt:
1. **Aktualisierung des Runtime-Timeouts** — `g_screenSubscriber.setTimeout(ms)` aus der Einstellungsansicht.
2. **Zustandsabfrage** — `g_screenSubscriber.isActive()`, `g_screenSubscriber.getElapsedTime()` für Diagnoseansichten.

Für den Standard-Benachrichtigungspfad "Benutzer hat etwas getan" rufen Sie `activity_process_event()` vom Activity-Manager auf (die BSP-Callbacks tun dies bereits).

---

## Wichtige Designentscheidungen

| Entscheidung | Begründung |
|---|---|
| LVGL-Timer (keine FreeRTOS-Task) | Die Timeout-Prüfung ist eine leichte Prüfung, die nur einmal pro Sekunde erfolgt. Sie im LVGL-Timer auszuführen vermeidet einen eigenen Task, die Speicherallokation für den Stack und jeglichen Synchronisationsaufwand. |
| `_fading` als `static volatile bool` | Das Sleep-Lambda läuft im LVGL-Timer-Callback auf Core 1. Der Aufweckpfad läuft ebenfalls auf Core 1 (über `activity_process_event()` aus dem LVGL-Input-Callback). Ein `volatile`-Flag genügt; ein Mutex ist nicht nötig, da beide Pfade denselben Core nutzen. |
| `linkedToUI = true` für den Bildschirm-Subscriber | Der erste Touch muss den Bildschirm aufwecken und kein UI-Element auslösen. Dies wird dadurch erzwungen, dass `activity_process_event()` dem BSP-Input-Callback `false` zurückgibt, dieser anschließend `LV_INDEV_STATE_RELEASED` meldet, anstatt die Koordinaten an LVGL weiterzuleiten. |
| `server_status`-Registrierung | Verbindungsereignisse sind sinnvolle UI-Übergänge. Der Bildschirm sollte während Verbindungs-/Trennsequenzen unabhängig von der physischen Aktivität wach sein. |
| Idempotentes `setup()` | Bildschirme werden erstellt und zerstört. Der Aufrufer von `setup()` (z. B. der Hauptbildschirm) weiß nicht, ob der Splash-Bildschirm die Initialisierung bereits ausgeführt hat. Ein einziger idempotenter Einstiegspunkt vermeidet die Notwendigkeit einer Koordination. |

---

## Verwandte Dokumentation

| Dokument | Thema |
|---|---|
| [esp3d_activity_manager.md](esp3d_activity_manager.md) | Vollständige ActivitySubscriber-Zustandsmaschine, C-Broadcaster-API, BSP-Integrationsmuster, Ablauf des Eingabe-Konsums |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Bildschirm-Lebenszyklus; wo `setup()` in den `create()`-Funktionen des Splash- und des Hauptbildschirms aufgerufen wird |
| [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | Sichere LVGL-Timer-Muster; Objektlebenszeitregeln, die für den Activity-Timer gelten |
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | `disp_backlight`-API (`backlight_set`, `backlight_config_t`), die von den Wake-/Sleep-Lambdas verwendet wird |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) | NVS-Lesezugriffe von `ESP3DSettings` und die Registrierungs-API von `ESP3DValues` |
| [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) | Wie der Rückgabewert von `activity_process_event()` den Aufweck-Touch in der BSP-Eingabe-Pipeline unterdrückt |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Heap-Budget-Kontext, der das Design der statischen Subscriber-Tabelle erklärt |
