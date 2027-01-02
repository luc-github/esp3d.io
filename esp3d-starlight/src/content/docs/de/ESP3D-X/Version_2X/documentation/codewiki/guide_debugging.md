---
title: "Debuggen und Testen"
---

# Debuggen und Testen
Relevante Quelldateien

- [boards/pibot_pendant_v1_0/components/bsp/board_init.h](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/components/bsp/board_init.h)
- [boards/pibot_pendant_v1_0/components/bsp/control_event.h](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/components/bsp/control_event.h)
- [cmake/dev_tools.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake)
- [components/esp3d_log/CMakeLists.txt](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/CMakeLists.txt)
- [components/esp3d_log/esp3d_log.c](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c)
- [components/esp3d_log/esp3d_log.h](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h)
- [components/esp3d_log/esp3d_log_backend.h](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log_backend.h)
- [components/esp3d_log/library.json](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/library.json)
- [docs/architecture/authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md?plain=1)
- [docs/features/features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md?plain=1)
- [docs/guides/esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md?plain=1)
- [main/display/components/panel_component.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp)
- [main/display/components/panel_component.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h)
- [main/modules/log/sd/esp3d_log_sd_backend.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/sd/esp3d_log_sd_backend.cpp)
- [main/modules/log/uart2/esp3d_log_uart2_backend.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/uart2/esp3d_log_uart2_backend.cpp)
- [main/modules/log/websocket/esp3d_log_websocket_backend.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/websocket/esp3d_log_websocket_backend.cpp)
- [sdkconfig](https://github.com/luc-github/ESP3D-X/blob/main/sdkconfig)
- [tools/bt_client/fluidnc_ble.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/bt_client/fluidnc_ble.py)
- [tools/bt_client/fluidnc_bt.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/bt_client/fluidnc_bt.py)
- [tools/fonts/Conversions.txt](https://github.com/luc-github/ESP3D-X/blob/main/tools/fonts/Conversions.txt)
- [tools/fw_simulator/fluidnc.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/fluidnc.py)
- [tools/fw_simulator/fw_simulator.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/fw_simulator.py)
- [tools/fw_simulator/grbl.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/grbl.py)

## Zweck und Umfang

Diese Seite bietet eine praktische Anleitung zum Debuggen und Testen der PiBot CNC Pendant-Firmware. Sie behandelt das zentralisierte Protokollierungssystem, die Inspektion von Nachrichten-Warteschlangen, die Validierung von Wert-Registrierungen, das Debuggen von Ansichtsübergängen und die Fehlerbehebung beim Kommunikationsprotokoll. Diese Werkzeuge sind unerlässlich, um die Stabilität der auf LVGL basierenden Benutzeroberfläche und die Echtzeitkommunikation mit FluidNC/grblHAL-Controllern aufrechtzuerhalten.

---

## Protokollierungssystem

Die Firmware verwendet eine spezialisierte Protokollierungskomponente `esp3d_log`, die mehrzeilige Ausgabe, Zeitstempel und austauschbare Backends unterstützt.

### Konfiguration der Log-Ebenen

Die Log-Ebenen sind in `esp3d_log.h` definiert und werden global über `cmake/dev_tools.cmake` konfiguriert.

| Ebene | Makro | Beschreibung |
| --- | --- | --- |
| 0 | N/A | Protokollierung deaktiviert |
| 1 | `esp3d_log_e` | Nur Fehlermeldungen |
| 2 | `esp3d_log_w` | Warnungen und Fehler |
| 3 | `esp3d_log_d` | Debug, Warnungen und Fehler |
| 4 | `esp3d_log` | Alle Meldungen (Verbose) |

Sources:[components/esp3d_log/esp3d_log.h#28-32](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h#L28-L32)[cmake/dev_tools.cmake#37-44](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L37-L44)

### Implementierung der Protokollierung

Die zentrale Ausgabefunktion `esp3d_log_output` übernimmt das Aufteilen mehrzeiliger Ausgaben und die Zusammenstellung in einem finalen Puffer. Sie stellt einen Header mit Dateiname, Zeilennummer und Funktionsnamen voran [components/esp3d_log/esp3d_log.c#200-201](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L200-L201) Der Zugriff auf die internen statischen Formatierungspuffer wird durch `s_log_mutex` geschützt, um die Thread-Sicherheit über UI- und Kommunikations-Tasks hinweg zu gewährleisten [components/esp3d_log/esp3d_log.c#49-50](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L49-L50)

```
// Example usage in code
esp3d_log_d("Initializing %s at baud %d", client_name, baud);
esp3d_log_e("Failed to allocate message buffer");
```

Das System enthält ein Hilfsprogramm `esp3d_log_u64_to_str` (Alias `U64_STR(x)`), weil einige `printf`-Implementierungen der Standardbibliothek auf ESP32 keine Unterstützung für `%llu` bieten [components/esp3d_log/esp3d_log.h#108-111](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h#L108-L111) Es verwendet 4 rotierende Puffer, um mehrere Aufrufe innerhalb einer einzigen Log-Zeile zu ermöglichen [components/esp3d_log/esp3d_log.c#100-102](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L100-L102)

Sources:[components/esp3d_log/esp3d_log.c#49-129](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L49-L129)[components/esp3d_log/esp3d_log.h#108-118](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h#L108-L118)

### Erweiterte Konfiguration und Backends

Entwickler können das Protokollierungsverhalten in `cmake/dev_tools.cmake` anpassen:

- `ESP3D_LOG_TIMESTAMP`: Stellt `[+SSSSs.MMM]` (Sekunden/ms seit dem Booten) jeder Zeile voran [cmake/dev_tools.cmake#56-57](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L56-L57)
- `DISABLE_COLOR_LOG`: Schaltet ANSI-Farbcodes für serielle Terminals um [cmake/dev_tools.cmake#50-51](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L50-L51)
- `ESP3D_LOG_BUFFER_SIZE`: Legt die maximale Größe einer formatierten Log-Zeile fest (Standard 512 Bytes) [cmake/dev_tools.cmake#68-69](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L68-L69)
- `ESP3D_LOG_PREFIX`: Standardmäßig `;`, damit Log-Ausgaben, die über eine gemeinsame serielle CNC-Leitung gesendet werden, von der Ziel-Firmware als Kommentar behandelt werden [components/esp3d_log/esp3d_log.h#50-52](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h#L50-L52)

Die Firmware unterstützt fünf Backends, die zur Compile-Zeit über `ESP3D_LOG_BACKEND` ausgewählt werden [components/esp3d_log/esp3d_log.h#37-41](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h#L37-L41):

1. Seriell (0): Standard-UART-Ausgabe über `esp_log_write`[components/esp3d_log/CMakeLists.txt#25-26](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/CMakeLists.txt#L25-L26)
2. SD-Karte (1): Schreibt Logs auf die SD-Karte [main/modules/log/sd/esp3d_log_sd_backend.cpp#1-10](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/sd/esp3d_log_sd_backend.cpp#L1-L10)
3. UART2 (2): Ausgabe an eine sekundäre UART-Schnittstelle [main/modules/log/uart2/esp3d_log_uart2_backend.cpp#1-10](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/uart2/esp3d_log_uart2_backend.cpp#L1-L10)
4. Telnet (3): Streamt Logs über eine Telnet-Verbindung [main/modules/log/telnet/esp3d_log_telnet_backend.cpp#1-10](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/telnet/esp3d_log_telnet_backend.cpp#L1-L10)
5. WebSocket (4): Sendet Logs per Broadcast an verbundene WebSocket-Clients [main/modules/log/websocket/esp3d_log_websocket_backend.cpp#1-10](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/websocket/esp3d_log_websocket_backend.cpp#L1-L10)

Quellen:[cmake/dev_tools.cmake#59-69](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L59-L69)[components/esp3d_log/CMakeLists.txt#3-10](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/CMakeLists.txt#L3-L10)[docs/guides/esp3d_log_guide.md#101-110](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md?plain=1#L101-L110)

---

## Debuggen von Nachrichten-Warteschlangen

### Übersicht der Warteschlangen-Architektur

Das Kommunikationssystem stützt sich auf eine Dual-Queue-Architektur (RX und TX), die in der Basisklasse `ESP3DClient` implementiert ist.

Titel: Code-Entitäten der Nachrichten-Warteschlange

```mermaid
flowchart TD
    subgraph Consumer
        GCODE["GcodeHandler"]
    end
    subgraph subGraph1 ["ESP3DClient-Basisklasse"]
        RXQ["_rx_queue (std::deque)"]
        TXQ["_tx_queue (std::deque)"]
        RXM["_rx_mutex"]
        TXM["_tx_mutex"]
        ADDRX["addRxData()"]
        POPRX["popRx()"]
    end
    subgraph subGraph0 ["Transportimplementierungen"]
        SERIAL["ESP3DSerialClient"]
        USB["ESP3DUsbSerialClient"]
        BT["ESP3DBTSerialClient"]
        BLE["ESP3DBTBleClient"]
    end
    SERIAL --> ADDRX
    USB --> ADDRX
    ADDRX --> RXQ
    RXQ --> POPRX
    POPRX --> GCODE
    RXM -.-> RXQ
    TXM -.-> TXQ
```

Quellen:[main/core/esp3d_client.cpp#34-247](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_client.cpp#L34-L247)[docs/architecture/connection_management.md#52-58](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md?plain=1#L52-L58)

### Zustand der Warteschlange prüfen

Zum Debuggen von Kommunikationsverzögerungen oder "feststeckenden" Befehlen können Entwickler die Warteschlangengrößen und die Speichernutzung mit `getRxMsgsCount()` und `getTxMsgsCount()` prüfen[main/core/esp3d_client.cpp#114-147](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_client.cpp#L114-L147)

---

## Debuggen von Wert-Registrierungen

Der Dienst `esp3dTftValues` ist ein Pub/Sub-System für CNC-Daten in Echtzeit (Positionen, Overrides, Status).

Titel: Datenfluss der Werteregistrierung

```mermaid
flowchart LR
    subgraph subGraph2 ["UI-Abonnenten"]
        JOG["JogScreen::on_value_changed"]
        STAT["StatusScreen::on_value_changed"]
    end
    subgraph subGraph1 ["Registry: ESP3DValues"]
        VAL_SET["set_value(ESP3DValuesIndex, value)"]
        MAP["_values_map"]
    end
    subgraph subGraph0 ["Datenquelle"]
        PARSER["GcodeHandler::processStatus()"]
    end
    PARSER --> VAL_SET
    VAL_SET --> MAP
    MAP --> JOG
    MAP --> STAT
```

### Gängige Debugging-Muster

1. Registrierungen nachverfolgen: Jedes Mal, wenn ein Callback ausgelöst wird, protokollieren, um sicherzustellen, dass der Parser die Daten korrekt extrahiert.
2. Abmeldung überprüfen: Sicherstellen, dass `unsubscribe()` in `prepareForDestruction()` aufgerufen wird. Wird dies versäumt, kommt es zu Abstürzen, wenn das Pub/Sub-System versucht, eine Methode an einem gelöschten Ansichtsobjekt aufzurufen [main/display/cnc/screens/jog_screen.cpp#1123-1161](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/jog_screen.cpp#L1123-L1161)

Quellen:[main/display/cnc/screens/jog_screen.cpp#1123-1161](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/jog_screen.cpp#L1123-L1161)[docs/architecture/connection_management.md#52-58](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md?plain=1#L52-L58)

---

## Debuggen der UI-Komponente: PanelComponent

Die `PanelComponent` verwaltet interaktive Elemente mit der Navigation über Drehgeber. Ein häufiges Problem ist die "Phantom-Navigation", bei der Encoder-Impulse von einer vorherigen Ansicht die neue Ansicht beeinflussen. Der Konstruktor ruft explizit `VirtualButtonsComponent::resetEncoderSteps()` auf, um dies zu verhindern [main/display/components/panel_component.cpp#41-45](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L41-L45)

### Debuggen des Encoder-Modus

`PanelComponent` arbeitet in zwei Modi: `PANEL_NAVIGATION_MODE` und `PANEL_EDITING_MODE`[main/display/components/panel_component.h#34-35](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L34-L35) Wenn ein Element nicht auf den Encoder reagiert, prüfen, ob `enableEncoderFor()` mit dem richtigen Modus aufgerufen wurde [main/display/components/panel_component.cpp#333-356](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L333-L356)

Quellen:[main/display/components/panel_component.cpp#29-62](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L29-L62)[main/display/components/panel_component.h#34-53](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L34-L53)

---

## Testwerkzeuge

### Firmware-Simulator

Das Verzeichnis `tools/fw_simulator/` enthält Python-Skripte zur Simulation von CNC-Steuerungen (Marlin, Grbl, FluidNC). Damit lässt sich das Handbediengerät ohne physische CNC-Hardware testen [tools/fw_simulator/fw_simulator.py#1-11](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/fw_simulator.py#L1-L11)

- `fw_simulator.py`: Der Haupteinstiegspunkt. Er erkennt serielle Schnittstellen und leitet G-Code an die jeweilige Firmware-Logik weiter [tools/fw_simulator/fw_simulator.py#12-32](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/fw_simulator.py#L12-L32)
- `fluidnc.py`: Simuliert FluidNC-Statusberichte und Jog-Befehle.

Sources:[tools/fw_simulator/fw_simulator.py#1-75](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/fw_simulator.py#L1-L75)

### Build-System & Dev-Tools

Die Datei `cmake/dev_tools.cmake` stellt mehrere Flags bereit, die die Entwicklung unterstützen:

- `NO_CONNECTION_LOCK`: In Dev-Builds auf `1` setzen, damit die Weboberfläche interaktiv bleibt, auch wenn kein CNC angeschlossen ist [cmake/dev_tools.cmake#83-88](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L83-L88)
- `ESP3D_SNAPSHOT_FEATURE`: Aktiviert die LVGL-Snapshot-API, um die Bildschirminhalte auf die SD-Karte zu schreiben [cmake/dev_tools.cmake#74-75](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L74-L75)
- `-Werror=unused-variable`: Zur Compile-Zeit erzwungen, um die Sauberkeit des Codes zu gewährleisten [cmake/dev_tools.cmake#11](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L11-L11)

Sources:[cmake/dev_tools.cmake#1-90](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L1-L90)

---

## Checkliste zur Fehlerbehebung

| Symptom | Mögliche Ursache | Debug-Schritt |
| --- | --- | --- |
| UI-Freeze | Mutex-Deadlock | Verwendung von `s_log_mutex` in der `esp3d_log`-Ausgabe prüfen [components/esp3d_log/esp3d_log.c#49-50](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L49-L50) |
| Absturz beim Bildschirmwechsel | Fehlende Abmeldung | Prüfen, ob `esp3dTftValues.unsubscribe` in `prepareForDestruction` aufgerufen wird. |
| Veraltete Positionsdaten | Parser-Fehler | `fw_simulator.py` verwenden, um bekannte Statuszeilen zu senden, und die Log-Ausgabe prüfen. |
| Keine serielle Kommunikation | Abweichende Baudrate | `ESP3D_LOG` auf "Serial initialized" prüfen und die NVS-Einstellungen kontrollieren. |
| Phantom-Encoder-Klicks | Puffer nicht geleert | Sicherstellen, dass der Konstruktor von `PanelComponent` den Encoder-Puffer leert [main/display/components/panel_component.cpp#41-45](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L41-L45) |

Quellen:[main/core/esp3d_client.cpp#42-80](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_client.cpp#L42-L80)[main/display/components/panel_component.cpp#41-45](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L41-L45)[cmake/dev_tools.cmake#83-88](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L83-L88)[components/esp3d_log/esp3d_log.c#49-50](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L49-L50)
