---
title: "Hinzufügen von Echtzeitwerten"
---

# Hinzufügen von Echtzeitwerten
Relevante Quelldateien

- [main/display/cnc/esp3d_system_translations_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/esp3d_system_translations_defs.inc)
- [main/display/cnc/screens/firmware_status_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp)
- [main/display/cnc/screens/main_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp)
- [main/display/cnc/screens/settings_list_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/settings_list_screen.cpp)
- [main/display/esp3d_translations_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_defs.inc)
- [main/display/screens/polling_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/polling_screen.cpp)
- [main/display/screens/screen_timeout_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/screen_timeout_screen.cpp)
- [main/display/screens/update_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp)
- [main/target/cnc/esp3d_system_values_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/esp3d_system_values_defs.inc)
- [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h)

Diese Seite erklärt, wie das Pub/Sub-System ESP3DValues erweitert wird, um neue Echtzeit-Datenströme hinzuzufügen, die vom G-code-Handler oder von den Netzwerkmodulen zu den UI-Ansichten weitergeleitet werden. Dies ist unerlässlich, um neue Firmware-Informationen, Maschinenzustände oder Sensordaten in der Benutzeroberfläche des Handbediengeräts anzuzeigen.

---

## Systemarchitektur

Das System `ESP3DValues` stellt eine zentrale Pub/Sub-Architektur bereit, um Echtzeitdaten aus verschiedenen Diensten ohne starke Kopplung an mehrere UI-Komponenten zu verteilen. Die Singleton-Instanz `esp3dXValues` verwaltet alle globalen Zustände. Daten treten dem System in der Regel über `set_value()` bei und verlassen es über Callback-Benachrichtigungen an die Empfänger.

### Datenflussdiagramm

Titel: "Weiterleitung von Echtzeitwerten"

```mermaid
flowchart LR
    subgraph subGraph4 ["Empfänger (Ansichten)"]
        UPDATE_SCR["update_screen.cpp onUpdateValueChange"]
        FW_STATUS_SCR["firmware_status_screen.cpp onFirmwareStatusUpdate"]
        FW_COMP["FirmwareStatusComponent static_on_status_update"]
        MAIN_SCR["main_screen.cpp onConnectionStatusUpdate"]
    end
    subgraph subGraph3 ["Registrierungs-API"]
        SUBSCRIBE["subscribe(index, callback)"]
        UNSUBSCRIBE["unsubscribe(index, callback)"]
        GET_VALUE["get_value(index)"]
    end
    subgraph subGraph2 ["Veröffentlichungs-API"]
        SET_VALUE["set_value(index, value, action)"]
        NOTIFY["Alle Empfänger benachrichtigen"]
    end
    subgraph subGraph1 ["ESP3DValues-Kern"]
        VALUES_MGR["esp3dXValues (globale Instanz)"]
        INDEX_ENUM["ESP3DValuesIndex (enum)"]
        STORAGE["Wertspeicher (_buffer_pool)"]
        SUBSCRIBERS["Empfängerregister (_subscriber_pool)"]
    end
    subgraph subGraph0 ["Datenquellen"]
        GCODE_HANDLER["ESP3DGCodeHandlerService processStatus()"]
        NETWORK["ESP3DWebsocketClient onWebsocketEvent()"]
        UPDATE["update_screen.cpp updateCallbackWithDisplay()"]
    end
    GCODE_HANDLER --> SET_VALUE
    NETWORK --> SET_VALUE
    UPDATE --> SET_VALUE
    SET_VALUE --> VALUES_MGR
    VALUES_MGR --> STORAGE
    VALUES_MGR --> NOTIFY
    NOTIFY --> SUBSCRIBERS
    SUBSCRIBE --> SUBSCRIBERS
    UNSUBSCRIBE --> SUBSCRIBERS
    GET_VALUE --> STORAGE
    SUBSCRIBERS --> UPDATE_SCR
    SUBSCRIBERS --> FW_STATUS_SCR
    SUBSCRIBERS --> FW_COMP
    SUBSCRIBERS --> MAIN_SCR
```

Sources:

- `set_value`-Verwendung im Update: [main/display/screens/update_screen.cpp#58-71](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L58-L71)
- `subscribe`-Verwendung in main: [main/display/cnc/screens/main_screen.cpp#74-85](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L74-L85)
- `subscribe`-Verwendung in der Statusansicht: [main/display/cnc/screens/firmware_status_screen.cpp#76-84](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L76-L84)

---

## Definition des Wertindex

Alle Echtzeitwerte werden über die `ESP3DValuesIndex`-Enum identifiziert. Dieses System verwendet ein X-Macro-Muster, um die Konsistenz zwischen der Aufzählung und den statischen Definitionen im RAM/Flash zu gewährleisten.

### Wichtige Dateien für die Definitionen

1. `esp3d_system_values_defs.inc`: Enthält systemweite Werte einschließlich Positions-Strings (`position_wx`), Overrides und Daten zur Auftragsverwaltung [main/target/cnc/esp3d_system_values_defs.inc#1-110](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/esp3d_system_values_defs.inc#L1-L110)
2. `esp3d_target_values_defs.inc`: Enthält firmware-spezifische Werte, die pro Ziel definiert sind (z. B. FluidNC vs. grblHAL).
3. `esp3d_values.h`: Deklariert die `ESP3DValuesIndex`-Aufzählung dynamisch mithilfe der obigen Include-Dateien.

### Gängige Wertekategorien

| Index | Zweck | Beispiel für Empfänger |
| --- | --- | --- |
| `server_status` | Verbindungsstatus: 'C' (Connected), 'T' (Connecting), '?' (Disconnected) | `onConnectionStatusUpdate` in `main_screen.cpp`[main/display/cnc/screens/main_screen.cpp#74-85](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L74-L85) |
| `firmware_status` | Maschinenstatus (Idle, Run, Hold, Alarm) | `firmware_status_screen.cpp`[main/display/cnc/screens/firmware_status_screen.cpp#76-86](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L76-L86) |
| `message_history` | Puffer für MSG:ERR- oder MSG:INFO-Nachrichten | `firmware_status_screen.cpp`[main/display/cnc/screens/firmware_status_screen.cpp#77](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L77-L77) |
| `update_progress` | Flash-Fortschritt in Prozent (0-100) | `update_screen.cpp`[main/display/screens/update_screen.cpp#138-149](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L138-L149) |

Sources:

- Inhalt von `esp3d_system_values_defs.inc`: [main/target/cnc/esp3d_system_values_defs.inc#18-105](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/esp3d_system_values_defs.inc#L18-L105)
- Behandlung des Verbindungsstatus: [main/display/cnc/screens/main_screen.cpp#74-85](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L74-L85)
- Behandlung des Update-Fortschritts: [main/display/screens/update_screen.cpp#138-149](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L138-L149)

---

## Hinzufügen eines neuen Wertindex

Um einen neuen Echtzeitwert hinzuzufügen, wie folgt vorgehen:

### 1. Das Definitions-Include aktualisieren

Den neuen Wert mit dem Makro `ESP3D_VAL_DEF` zu `esp3d_system_values_defs.inc` hinzufügen. Die Puffergröße (in Bytes), die zum Speichern der Zeichenketten-Darstellung des Werts erforderlich ist, muss angegeben werden.

```
// Format: ESP3D_VAL_DEF(name, type, size, initial_value)
ESP3D_VAL_DEF(probe_result, string_t, 32, "0.000")
```

*Referenz zu den aktuellen Definitionen:*[main/target/cnc/esp3d_system_values_defs.inc#102-106](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/esp3d_system_values_defs.inc#L102-L106)

### 2. Veröffentlichen des Werts

Die Methode `set_value` auf der globalen Instanz `esp3dXValues` verwenden.

Beispiel aus `update_screen.cpp`: Der Update-Dienst ruft die UI über einen Callback zurück, die den Fortschritt an das globale Wertesystem weiterleitet: [main/display/screens/update_screen.cpp#62-63](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L62-L63)

```
esp3dXValues.set_value(ESP3DValuesIndex::update_progress, 
                        std::to_string(percent).c_str());
```

---

## Registrieren von Werten in Ansichten

Ansichten und UI-Komponenten registrieren sich für Wertaktualisierungen, um in Echtzeit zu reagieren.

### Zuordnung von Code-Entitäten: Lebenszyklus der Registrierung

Titel: "Lebenszyklus der Registrierung in GenericScreen"

```mermaid
sequenceDiagram
    participant SCR as firmwareStatusScreen
    participant VAL as esp3dXValues
    participant LVGL as lv_label_t
    Note over SCR: Bildschirmerstellung
    SCR->>VAL: subscribe(ESP3DValuesIndex::firmware_status | onFirmwareStatusUpdate)
    VAL-->>SCR: return true (registriert)
    Note over SCR: Handler empfängt Status
    VAL->>SCR: onFirmwareStatusUpdate(index | value | Update)
    SCR->>LVGL: lv_label_set_text(title_label_ | value)
    Note over SCR: Bildschirmzerstörung
    SCR->>VAL: unsubscribe(ESP3DValuesIndex::firmware_status | onFirmwareStatusUpdate)
    VAL-->>SCR: return true (entfernt)
```

Sources:

- Registrierung der Statusansicht: [main/display/cnc/screens/firmware_status_screen.cpp#76-86](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L76-L86)
- Registrierung der Hauptansicht: [main/display/cnc/screens/main_screen.cpp#74-85](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L74-L85)

### Implementierungsmuster

1. Callback definieren: Die Signatur des Callbacks muss `bool(ESP3DValuesIndex, const char *, ESP3DValuesCbAction)` sein.
2. Aktionen filtern: Prüfen Sie immer, ob `action == ESP3DValuesCbAction::Update`[main/display/screens/update_screen.cpp#131-133](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L131-L133)
3. LVGL-Objekte aktualisieren: Stellen Sie sicher, dass Sie die Gültigkeit des Objekts mit `lv_obj_is_valid()` prüfen, bevor Sie UI-Elemente aktualisieren [main/display/screens/update_screen.cpp#140-141](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L140-L141)
4. Abregistrieren: Entfernen Sie in `prepareForDestruction()` die Registrierung, damit das System nicht mehr auf einen Zeiger einer zerstörten Ansicht aufruft.

---

## Best Practices

| Anforderung | Implementierungsdetail |
| --- | --- |
| Abregistrieren | Muss in `prepareForDestruction` für System- und Zielwerte aufgerufen werden [main/display/cnc/screens/main_screen.cpp#56-59](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L56-L59) |
| Erste Synchronisierung | Nach der Registrierung wird der Callback nicht automatisch ausgelöst. Möglicherweise müssen Sie `get_value(index)` aufrufen, um den anfänglichen UI-Zustand einzustellen. |
| Heap-Sicherheit | Vermeiden Sie komplexe Logik im Callback; aktualisieren Sie nur Beschriftungen, Stile oder Symbole. |
| Rückgabewert | Geben Sie `true` zurück, um die Registrierung beizubehalten. Geben Sie `false` zurück, entfernt `esp3dXValues` den Empfänger automatisch. |

Sources:

- Verwendung der Zerstörungsabsicherung: [main/display/screens/polling_screen.cpp#103-106](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/polling_screen.cpp#L103-L106)
- Logik der Callback-Rückgabe: [main/display/screens/update_screen.cpp#162](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L162-L162)
- Muster für die UI-Aktualisierung: [main/display/cnc/screens/firmware_status_screen.cpp#76-86](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L76-L86)
