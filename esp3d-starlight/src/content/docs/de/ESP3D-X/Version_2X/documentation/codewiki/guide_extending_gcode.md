---
title: "Erweiterung der G-code-Unterstützung"
---

# Erweiterung der G-code-Unterstützung
Relevante Quelldateien

- [docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md?plain=1)
- [docs/ux_flows/grblhal/jog_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/jog_screen.md?plain=1)
- [docs/ux_flows/grblhal/macros_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/macros_screen.md?plain=1)
- [docs/ux_flows/grblhal/probe_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/probe_screen.md?plain=1)
- [docs/ux_flows/grblhal/status_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/status_screen.md?plain=1)
- [main/display/cnc/screens/firmware_status_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp)
- [main/display/screens/update_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp)
- [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h)
- [main/target/cnc/grblhal/esp3d_gcode_handler_service.h](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_gcode_handler_service.h)

Zweck: Dieses Dokument leitet Entwickler dabei an, den G-code-Handler-Service zu erweitern, um neue Firmware-Befehle zu unterstützen, zusätzliche Statusinformationen zu parsen und eigene Funktionen in die Firmware FluidNC/grblHAL zu integrieren. Es behandelt die Befehlsklassifizierung, das Parsen des Status, die Verarbeitung von Antworten und die Integration in das System für Echtzeitwerte.

Informationen zur Gesamtarchitektur des G-code-Handler-Services und zum System zur Registrierung von Werten finden Sie unter [G-code-Handler-Service](UI_Framework_and_Screens.md) und [System für Echtzeitwerte](ui_core.md). Weitere Informationen zum Hinzufügen neuer Echtzeitwerte zum System finden Sie unter [Hinzufügen von Echtzeitwerten](guide_adding_realtime_values.md).

---

## System zur Befehlsklassifizierung

Der G-code-Handler klassifiziert Befehle in mehrere Kategorien, um die angemessene Verarbeitung, die Anforderungen an die Bestätigung und die Übertragungsprotokolle zu bestimmen.

### Aufzählung der Befehlstypen

Das System definiert die Befehlstypen in [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#82-86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L82-L86):

```
enum class ESP3DCommandType : int8_t {
    unknown = -1,
    normal = 0,
    realtime = 1
};
```

### Klassifizierungs-Arrays

Kommandos werden in der Implementierung mithilfe statischer Arrays klassifiziert. So identifiziert `screenCommands` Anzeigekommandos der Benutzeroberfläche wie `M117`, die an die Statusleiste weitergeleitet werden.

Sources: [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#82-86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L82-L86)[main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#157](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L157-L157)

---

## Senden von G-code-Kommandos

### Die sendGcode()-Schnittstelle

Die primäre Methode zum Senden von G-code ist `ESP3DGCodeHandlerService::sendGcode()`, definiert in [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#134-138](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L134-L138)

```
bool sendGcode(const char* data, 
               ESP3DClientType origin = ESP3DClientType::system,
               ESP3DRequest requestId = {.id = 0},
               ESP3DCommandType cmdType = ESP3DCommandType::unknown,
               ESP3DMessagePriority priority = ESP3DMessagePriority::normal);
```

### Ablaufdiagramm der Befehle

Dieses Diagramm zeigt, wie `ESP3DGCodeHandlerService` mit den Entitäten `ESP3DCommands` und `ESP3DClient` interagiert, um G-Code zu übermitteln.

Title: "Ablauf der G-Code-Übermittlung"

```mermaid
flowchart TD
    A["sendGcode(data, origin, requestId, cmdType)"]
    B["cmdType?"]
    C["needsNewline = false"]
    D["needsNewline = (data#91;len-1#93; != '\n')"]
    E["isRealTimeCommand(data)"]
    F["esp3dCommands.canSendData()"]
    G["return false"]
    H["ESP3DClient::newMsg()"]
    I["needsNewline?"]
    J["tempBuffer = data + '\n'"]
    K["Daten unverändert verwenden"]
    L["setDataContent()"]
    M["request_id, Typ setzen"]
    N["esp3dCommands.dispatch()"]
    O["return result"]
    A --> B
    B --> C
    B --> D
    B --> E
    E --> C
    E --> D
    C --> F
    D --> F
    F --> G
    F --> H
    H --> I
    I --> J
    I --> K
    J --> L
    K --> L
    L --> M
    M --> N
    N --> O
```

### Echtzeit- vs. normale Befehlsverarbeitung

Das System unterstützt die standardmäßigen GRBL-Echtzeitbefehle, die als Makros in [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#42-79](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L42-L79) definiert sind:

- Kernbefehle: `GRBL_RT_STATUS_REPORT` (`?`), `GRBL_RT_FEED_HOLD` (`!`), `GRBL_RT_SOFT_RESET` (`0x18`) [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#46-49](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L46-L49)
- Overrides: Vorschub (`0x90`-`0x94`), Eilgang (`0x95`-`0x97`) und Spindel (`0x99`-`0x9E`) [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#57-74](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L57-L74)

Sources: [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#42-86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L42-L86)[main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#134-138](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L134-L138)

---

## Erweitern der Statusanalyse

### Format der Statusmeldung

Statusberichte von FluidNC und grblHAL folgen dem Muster `<State|Field1:Value1|Field2:Value2|...>`. Der Parser extrahiert die Felder und übermittelt sie an das Values-System.

### Architektur der Statusverarbeitung

Title: "Architektur der Firmware-Statusanalyse"

```mermaid
flowchart TD
    A["processStatus(data)"]
    B["isStatus(data)"]
    C["return false"]
    D["Firmware-Status extrahieren (zwischen '<' und '|')"]
    E["esp3dTftValues.set_value (firmware_status)"]
    F["MPos, WPos, WCO parsen"]
    G["WCO vorhanden?"]
    H["Gespeichertes WCO aus esp3dTftValues laden"]
    I["WCO-Werte speichern"]
    J["Fehlende Positionen berechnen WPos = MPos - WCO"]
    K["Positionen an position_wx/wy/wz/wa/wb/wc übergeben"]
    L["Vorschub extrahieren (FS oder F)"]
    M["Spindeldrehzahl extrahieren (FS oder S)"]
    N["Übersteuerungen extrahieren (Ov)"]
    O["Pin-Zustände extrahieren (Pn)"]
    P["Pufferinformationen extrahieren (Bf)"]
    Q["Auftragsfortschritt extrahieren (SD)"]
    R["return true"]
    A --> B
    B --> C
    B --> D
    D --> E
    E --> F
    F --> G
    G --> H
    G --> I
    H --> J
    I --> J
    J --> K
    K --> L
    L --> M
    M --> N
    N --> O
    O --> P
    P --> Q
    Q --> R
```

### grblHAL-spezifische Erweiterungen

Bei grblHAL implementiert der Handler eine MPG-Zustandsmaschine zur Verwaltung von Steuerungstokens [main/target/cnc/grblhal/esp3d_gcode_handler_service.h#104-109](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_gcode_handler_service.h#L104-L109):

- `DISCONNECTED`: Keine Transportverbindung.
- `UNKNOWN`: Transport verbunden, MPG-Status noch nicht ermittelt.
- `PASSIVE`: Verbunden, schreibgeschützt (Token wird von einem anderen Sender gehalten).
- `ACTIVE`: Verbunden, volle Steuerung (Token wird von diesem Handbediengerät gehalten).

Verwendet werden spezifische Echtzeitbefehle wie `GRBLHAL_RT_MPG_MODE_TOGGLE` (`0x8B`), um das Token zu erlangen [main/target/cnc/grblhal/esp3d_gcode_handler_service.h#86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_gcode_handler_service.h#L86-L86)

Sources: [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#149](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L149-L149)[main/target/cnc/grblhal/esp3d_gcode_handler_service.h#104-109](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_gcode_handler_service.h#L104-L109)

---

## Neue Antworttypen verarbeiten

### Ablauf der Befehlsverarbeitung

Der zentrale Dispatcher `processCommand()` leitet eingehende Firmware-Antworten anhand von Präfixen weiter [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#149](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L149-L149):

Title: "Ablauf des Antwort-Dispatchers"

```mermaid
flowchart LR
    A["processCommand(data)"]
    B["Antworttyp?"]
    C["return true (bestätigt)"]
    D["isStatus(data)"]
    E["processStatus(data)"]
    F["Firmware-Identifikation"]
    G["connection_status = 'C' setzen"]
    H["Fehlercode parsen"]
    I["Text über fluidnc_error_text(N) nachschlagen"]
    J["Alarmcode parsen"]
    K["Text über fluidnc_alarm_text(N) nachschlagen"]
    Q["Parser-Status"]
    R["Modale Befehle extrahieren"]
    S["parser_state-Wert setzen"]
    T["Fehlermeldung"]
    U["addMessageToHistory(ERR)"]
    W["Informationsmeldung"]
    X["addMessageToHistory(INFO)"]
    A --> B
    B --> C
    B --> D
    D --> E
    B --> F
    F --> G
    B --> H
    H --> I
    B --> J
    J --> K
    B --> Q
    Q --> R
    R --> S
    B --> T
    T --> U
    B --> W
    W --> X
```

Sources: [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#149](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L149-L149)

---

## System zur Nachrichtenhistorie

### Architektur

Das System zur Nachrichtenhistorie stellt einen Ringpuffer für Firmware-Nachrichten (`MSG:ERR` und `MSG:INFO`) in [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#102-114](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L102-L114) bereit:

Titel: "Struktur der Nachrichtenhistorie"

```mermaid
classDiagram
    class FirmwareMessageType {
        <<enumeration>>
        INFO = 0
        ERR = 1
    }
    class FirmwareMessage {
        +FirmwareMessageType type
        +string content
    }
    class ESP3DGCodeHandlerService {
        -deque<FirmwareMessage> _message_history
        -MAX_FIRMWARE_MESSAGE_HISTORY = 30
        +addMessageToHistory(type, content)
        +getMessageHistory() : deque<FirmwareMessage>
    }
    ESP3DGCodeHandlerService --> FirmwareMessage
    FirmwareMessage --> FirmwareMessageType
```

### Verwenden der Nachrichtenhistorie

Der `FirmwareStatusScreen` registriert sich für Aktualisierungen der Nachrichtenhistorie, um die Nachrichtenliste der Benutzeroberfläche zu aktualisieren [main/display/cnc/screens/firmware_status_screen.cpp#77](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L77-L77) Er verwendet `refreshMessageList()`, um Daten aus dem Verlaufsbuffer des `esp3dGcodeHandler` abzurufen [main/display/cnc/screens/firmware_status_screen.cpp#80](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L80-L80)

Sources: [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#102-114](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L102-L114)[main/display/cnc/screens/firmware_status_screen.cpp#77-80](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L77-L80)

---

## Praxisbeispiele

### Beispiel: Zustandsmaschine für den Werkzeugwechsel

Der Bildschirm für den Werkzeugwechsel zeigt eine komplexe G-code-Integration mit Zustandsverfolgung:

1. IDLE: Warten auf Benutzereingabe.
2. MOVING_TO_CHANGE: Befehl `M6T<num>` gesendet.
3. WAITING_USER: Firmware im Zustand `HOLD`.
4. PROBING: Benutzer hat fortgesetzt; die Maschine führt die ETS-Tasterung aus.
5. SUCCESS/FAILED: Endzustände des Vorgangs.

### Beispiel: Extrahieren von Parser-Zustandswerten

Hilfsfunktionen im Handler ermöglichen das Extrahieren bestimmter modaler Werte aus der `$G`-Parser-Zustandsantwort. Beispielsweise extrahiert `parseMCodes` die Zustände von Spindel und Kühlmittel [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#88-95](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L88-L95)

Sources: [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#88-95](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L88-L95)

---

## Zusammenfassung als Checkliste

Wenn Sie die Unterstützung von G-Code erweitern:

- Kommandotyp klassifizieren: Ermitteln Sie, ob das Kommando `realtime` (sofort, ohne Zeilenumbruch) oder `normal` ist [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#82-86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L82-L86)
- Status-Parsing erweitern: Aktualisieren Sie `processStatus`, um neue Felder im Statusbericht `<...>` zu verarbeiten [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#149](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L149-L149)
- An Values weiterleiten: Verwenden Sie `esp3dTftValues.set_value()`, um die geparsten Daten an die Benutzeroberfläche weiterzugeben.
- Startvorgang behandeln: Fügen Sie Initialisierungskommandos in `sendStartupCommands()` hinzu, wenn die neue Funktion eine Maschinenkonfiguration erfordert [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#163](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L163-L163)

Sources: [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#82-163](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L82-L163)
