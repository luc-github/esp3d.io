---
title: "Firmware Simulator (`tools/fw_simulator`)"
---

# Firmware Simulator (`tools/fw_simulator`)

Der Firmware-Simulator ist ein **Entwicklungswerkzeug auf der PC-Seite**, das die Firmware von CNC- und 3D-Druckern über eine physische oder virtuelle serielle Schnittstelle nachahmt. Es erlaubt Entwicklern, die Firmware des Handbediengeräts durchgehend zu testen – einschließlich GCode-Absendung, Positionsaktualisierungen, Temperatur-Rückmeldungen und Statusabfragen –, ohne dass echte CNC-Hardware angeschlossen sein muss.

Es ist Teil der umfangreichen Familie [Build- und Entwicklungstools](tools_build_scripts.md) und ergänzt sich natürlich mit den [Kommunikations-Clients](tools_communication_clients.md) (BT, seriell, telnet, WebSocket), die auf demselben Arbeitsplatz verwendet werden können.

---

## Inhaltsverzeichnis

1. [Zweck und Umfang](#1-zweck-und-umfang)
2. [Modularchitektur](#2-modularchitektur)
3. [Dateiübersicht](#3-dateiübersicht)
4. [Einstiegspunkt – `fw_simulator.py`](#4-einstiegspunkt--fw_simulatorpy)
5. [Gemeinsame Dienstprogramme – `esp3d_common.py`](#5-gemeinsame-hilfsprogramme--esp3d_commonpy)
6. [Firmware-Module](#6-firmware-module)
   - 6.1 [FluidNC (`fluidnc.py`)](#61-fluidnc-fluidncpy)
   - 6.2 [Marlin (`marlin.py`)](#62-marlin-marlinpy)
   - 6.3 [Repetier (`repetier.py`)](#63-repetier-repetierpy)
   - 6.4 [Smoothieware (`smoothieware.py`)](#64-smoothieware-smoothiewarepy)
7. [Abdeckung der GCode-Befehle](#7-abdeckung-der-gcode-befehle)
8. [Datenfluss](#8-datenfluss)
9. [Zustandsverwaltung](#9-zustandsverwaltung)
10. [Modell der Temperatursimulation](#10-modell-der-temperatursimulation)
11. [Rotation des FluidNC-Statusberichts](#11-rotation-des-fluidnc-statusberichts)
12. [Hinzufügen eines neuen Firmware-Moduls](#12-hinzufügen-eines-neuen-firmware-moduls)
13. [Verwendung](#13-verwendung)
14. [Beziehung zu anderen Modulen](#14-beziehung-zu-anderen-modulen)

---

## 1. Zweck und Umfang

Die auf dem ESP32 laufende Firmware des Handbediengeräts kommuniziert mit dem CNC-/3D-Drucker-Controller über einen von mehreren Transports (seriell, USB-seriell, Bluetooth, Socket). Während der Entwicklung ist es unpraktikabel, an jedem Arbeitsplatz echte CNC-Hardware anzuschließen. Der Firmware-Simulator schließt diese Lücke:

- Akzeptiert denselben GCode- und proprietären Befehlssatz, den auch die echte Firmware akzeptieren würde.
- Verfolgt den Maschinenzustand (Positionen, Bewegungsmodus, Temperaturen) und erzeugt realistische, protokollkorrekte Antworten.
- Spiegelt Logzeilen vom Handbediengerät auf der Konsole, damit der Entwickler beide Seiten der Unterhaltung überwachen kann.
- Unterstützt das zeilenbasierte serielle Protokoll des Handbediengeräts sowie das Echtzeit-Einzelbyte-Befehlsmodell, das von Firmwaren der Grbl-Familie verwendet wird.

**Umfang:** Nur für Entwicklung/Tests. Der Simulator läuft auf einem Arbeitsplatz (Python 3) und kommuniziert mit dem ESP32-Handbediengerät über ein echtes oder virtuelles Paar serieller Schnittstellen (z. B. `socat` unter Linux).

---

## 2. Modularchitektur

```mermaid
graph TD
    subgraph "tools/fw_simulator/"
        FWS["fw_simulator.py\n(Einstiegspunkt / Dispatcher)"]
        CMN["esp3d_common.py\n(Gemeinsame Hilfsprogramme)"]
        FLU["fluidnc.py\n(FluidNC CNC)"]
        MAR["marlin.py\n(Marlin 3D)"]
        REP["repetier.py\n(Repetier 3D)"]
        SMO["smoothieware.py\n(Smoothieware 3D)"]
    end

    FWS -->|Importe| CMN
    FWS -->|wählt & ruft processLine auf| FLU
    FWS -->|wählt & ruft processLine auf| MAR
    FWS -->|wählt & ruft processLine auf| REP
    FWS -->|wählt & ruft processLine auf| SMO

    FLU -->|Importe| CMN
    MAR -->|Importe| CMN
    REP -->|Importe| CMN
    SMO -->|Importe| CMN

    SERIAL["Serieller Port\n(115200 Baud)"] <-->|Lesen/Schreiben| FWS
    ESP32["ESP32 Pendant\n(serial_client / usb_serial_client)"] <-->|UART| SERIAL
```

Jedes **Firmware-Modul** ist ein eigenständiges Plugin. Der Dispatcher (`fw_simulator.py`) besitzt die serielle Schnittstelle und die Leseschleife; die Firmware-Module implementieren nur die Befehlsverarbeitung und die Zustandslogik.

---

## 3. Dateiübersicht

| Datei | Rolle |
|---|---|
| `fw_simulator.py` | CLI-Einstiegspunkt. Durchsucht serielle Schnittstellen, öffnet die Verbindung, wählt das Firmware-Plugin aus und führt die Hauptschleife zum Lesen aus. |
| `esp3d_common.py` | Gemeinsame ANSI-Farbhelfer, Millisekunden-Timer und `send_echo()` / `wait()`-Hilfsfunktionen, die von allen Firmware-Modulen verwendet werden. |
| `fluidnc.py` | Simuliert **FluidNC** (CNC, 6-Achsen). Implementiert `processLine()` und das vollständige Grbl-kompatible Statusbericht-Format. |
| `marlin.py` | Simuliert **Marlin** (3D-Druck). Implementiert `processLine()` sowie die Temperaturphysik für Extruder und beheiztes Bett. |
| `repetier.py` | Simuliert **Repetier** (3D-Druck). Strukturell identisch mit `marlin.py`; gleiche GCode-Oberfläche. |
| `smoothieware.py` | Simuliert **Smoothieware** (3D-Druck). Strukturell identisch mit `marlin.py`; gleiche GCode-Oberfläche. |

---

## 4. Einstiegspunkt – `fw_simulator.py`

### `main()`

```
python fw_simulator.py <firmware>
```

wobei `<firmware>` eine der folgenden Varianten ist: `marlin`, `repetier`, `smoothieware`, `grbl`, `fluidnc`.

**Startsequenz:**

```mermaid
flowchart TD
    A([Start]) --> B{argc >= 2?}
    B -- Nein --> USAGE[Verwendung ausgeben und beenden]
    B -- Ja --> C[fw_name in Kleinbuchstaben umwandeln]
    C --> D{Bekannte Firmware?}
    D -- Nein --> ERR[Fehler ausgeben und beenden]
    D -- Ja --> E[Firmware-Modul laden]
    E --> F[Serielle Schnittstellen auflisten]
    F --> G{Port mit SERIAL\nin der Beschreibung?}
    G -- Nein --> NOPORT[Fehler ausgeben und beenden]
    G -- Ja --> H[Port mit 115200 Baud öffnen]
    H --> I{Hat fw eine run-Methode?}
    I -- Ja --> J[fw.run aufrufen - Schleife auf Byte-Ebene]
    I -- Nein --> K[Hauptschleife auf Basis von readline]
    K --> L{ser.in_waiting?}
    L -- Nein --> L
    L -- Ja --> M[readline + decode UTF-8]
    M --> N{Beginnt mit Klammer?}
    N -- Ja --> L
    N -- Nein --> O[fw.processLine line ser]
    O --> P{Antwort nicht leer?}
    P -- Ja --> Q[common.send_echo ser response]
    Q --> L
    P -- Nein --> L
    J --> END([KeyboardInterrupt - Beenden])
    K --> END
```

### Port-Erkennung

Der Dispatcher durchläuft `serial.tools.list_ports.comports()` und wählt den ersten Port aus, dessen **Beschreibung** die Zeichenkette `"SERIAL"` enthält (Groß-/Kleinschreibung wird unterschieden). Unter Linux ist dies typischerweise ein USB-serieller Adapter; unter Windows entspricht dies den COM-Ports, die von der USB-Brücke des Handbediengeräts bereitgestellt werden. Der Port wird mit einer festen Baudrate von **115 200** geöffnet.

### Filtern von Logzeilen

Zeilen, die mit `[` beginnen, werden stillschweigend ignoriert. Das betrifft:
- ESP3D-Logzeilen: `[esp...]`
- ANSI-Escape-Sequenzen: `[0;...`, `[1;...`

Dadurch wird verhindert, dass die eigene Debug-Ausgabe des Handbediengeräts zurück in den GCode-Prozessor gespeist wird.

### Optionales `run()`-Protokoll

Wenn das ausgewählte Firmware-Modul eine Funktion `run(ser)` exportiert, delegiert der Dispatcher die gesamte Event-Schleife an sie. Auf diese Weise werden Firmwaren unterstützt (z. B. Grbl-Echtzeitbefehle), die ein Lesen auf Byte-Ebene statt auf Zeilenebene erfordern.

---

## 5. Gemeinsame Hilfsprogramme – `esp3d_common.py`

### `bcolors`

ANSI-Farbenkonstanten für Terminals, die in allen Modulen für die Konsolenausgabe verwendet werden:

| Konstante | Farbe | Verwendung für |
|---|---|---|
| `COL_BLUE` | Blau | Zeilen, die vom Handbediengerät empfangen werden |
| `COL_GREEN` | Grün | Status-/Info-Meldungen vom Simulator |
| `COL_RED` | Rot | Fehlermeldungen |
| `COL_PURPLE` | Violett | Zeilen, die während der `wait()`-Verzögerungen empfangen werden |
| `COL_ORANGE` | Orange | (verfügbar, derzeit nicht zugewiesen) |
| `COL_CYAN` | Cyan | (verfügbar, derzeit nicht zugewiesen) |
| `BOLD` / `UNDERLINE` | — | Textauszeichnungen |
| `END_COL` | Zurücksetzen | Beendet Farbfolgen |

### `current_milli_time()`

Gibt `round(time.time() * 1000)` zurück — einen Zeitstempel mit Millisekundengenauigkeit, der von den Spin-Loops von `wait()` und von der Temperatur-Simulation der Marlin-Familie verwendet wird.

### `wait(durationms, ser)`

Läuft `durationms` Millisekunden lang, während alle eingehenden seriellen Daten abgegriffen und jede empfangene Zeile violett ausgegeben wird. Von den Firmware-Modulen verwendet, um eine Verzögerung bei der Befehlsausführung zu simulieren, ohne den seriellen RX-Pfad zu blockieren.

### `send_echo(ser, msg)`

Schreibt `msg + "\n"` in die serielle Schnittstelle (UTF-8-kodiert), führt einen Flush aus und gibt die Meldung ohne Farbmarkierungen auf stdout aus.

---

## 6. Firmware-Module

### 6.1 FluidNC (`fluidnc.py`)

Simuliert **FluidNC v3.x** — die auf Grbl basierende CNC-Firmware, die mit dem Handbediengerät verwendet wird. Im Gegensatz zu den 3D-Drucker-Modulen:
- Verfolgt **sechs Achsen**: X, Y, Z, A, B, C.
- Meldet den Status im Grbl-Echtzeitformat (`<Status|MPos:...|FS:...|Bf:...|WCO:...|...>`).
- Reagiert auf Befehle mit `$`-Präfix (`$H`, `$J=`, `$I`).
- Verwendet einen rotierenden **Berichtszähler**, um optionale Statusfelder über aufeinanderfolgende `?`-Abfragen hinweg zu zyklisieren.

#### Unterstützte Befehle

| Befehlspräfix | Handler | Beschreibung |
|---|---|---|
| `G0` | `G0_G1_response()` | Eilfahrt (6 Achsen) |
| `G1` | `G0_G1_response()` | Linearfahrt (6 Achsen) |
| `G90` | `G90_response()` | Absoluter Positionierungsmodus |
| `G91` | `G91_response()` | Relativer Positionierungsmodus |
| `$H` | `Home_response()` | Anfahren aller oder ausgewählter Achsen |
| `$J=` | `Jog_response()` | Jog-Fahrt (entfernt die Präfixe G90/G91/G21) |
| `$I` | `info_response()` | Gibt die Firmware-Versionszeichenkette zurück |
| `?` | `status_response()` | Echtzeit-Statusbericht |
| Beliebige `M`, `G`, `N`, `$` | — | Allgemeine Bestätigung `ok (cmd)` |

#### Format des Statusberichts

```
<Idle|MPos:X,Y,Z,A,B,C|FS:0,0|Bf:15,128|[WCO|Ov|A:S|Pn]>
```

Optionale Felder rotieren im Zyklus von 10 Reports (siehe [§11](#11-rotation-des-fluidnc-statusberichts)).

#### `ok()`-Hilfsfunktion

Entfernt, falls vorhanden, das Zeilennummernpräfix `N<num>` und das Suffix `*<checksum>` und gibt anschließend `ok <N>` oder `ok (cmd)` zurück.

---

### 6.2 Marlin (`marlin.py`)

Simuliert **Marlin** — die dominierende Firmware für 3D-Drucker. Verfolgt die Position über drei Achsen (X, Y, Z) und zwei Temperaturkanäle (E0 Extruder, B beheiztes Bett) mit physikbasierter Simulation von Heizen und Kühlen.

#### Unterstützte Befehle

| Befehlspräfix | Handler | Beschreibung |
|---|---|---|
| `G0` / `G1` | `G0_G1_response()` | Bewegung (3 Achsen, absolut oder relativ) |
| `G28` | `G28_response()` | Anfahren der Home-Position (mit 3 Sekunden andauernder Busy-Simulation) |
| `G29 V4` | `G29_V4_response()` | Automatische Bettnivellierung (4×4-Raster, insgesamt ~48 s) |
| `G90` | `G90_response()` | Absoluter Modus |
| `G91` | `G91_response()` | Relativer Modus |
| `M104` | `M104_response()` | Extrusortemperatur setzen (nicht blockierend) |
| `M105` | `M105_response()` | Temperaturen abfragen |
| `M106` | `M106_response()` | Lüfter ein |
| `M107` | `M107_response()` | Lüfter aus |
| `M109` | `M109_response()` | Extrusortemperatur setzen und **warten** |
| `M114` | `M114_response()` | Aktuelle Position abfragen |
| `M140` | `M140_response()` | Bettemperatur setzen (nicht blockierend) |
| `M190` | `M190_response()` | Bettemperatur setzen und **warten** |
| `M220` | `M220_response()` | Vorschubrate in Prozent setzen |
| `M108` | (Erkennung in der Schleife) | Warten auf die Heizung abbrechen (während M109/M190) |

#### Format der Temperaturantwort

```
ok T:210.25 /215.00 B:59.80 /60.00 @:127 B@:0
```

---

### 6.3 Repetier (`repetier.py`)

Simuliert die **Repetier**-Firmware. Die Implementierung ist **strukturell identisch** mit `marlin.py` — gleiche GCode-Abdeckung, gleiche Temperatursimulation, gleiche Befehls-Dispatch-Tabelle. Die Unterscheidung ist wichtig, weil die Firmware des CNC-Handbediengeräts möglicherweise Repetier-spezifisches Parsen von Antworten anwendet. Ein eigenes Modul hält die Tür für Repetier-spezifische Abweichungen offen, ohne das Marlin-Modul zu verändern.

---

### 6.4 Smoothieware (`smoothieware.py`)

Simuliert **Smoothieware**. Wiederum strukturell identisch zu `marlin.py`. Smoothieware war eine beliebte Hybrid-Firmware für 3D-Drucker / CNC; die Simulation bietet dieselbe Marlin-kompatible GCode-Oberfläche, damit dieselben Abläufe der Benutzeroberfläche des CNC-Handbediengeräts getestet werden können.

---

## 7. Abdeckung der GCode-Befehle

| Befehl | FluidNC | Marlin | Repetier | Smoothieware |
|---|:---:|:---:|:---:|:---:|
| G0 / G1 (Bewegung) | ✓ (6-Achsen) | ✓ (3-Achsen) | ✓ (3-Achsen) | ✓ (3-Achsen) |
| G28 (Anfahren) | `$H`-Variante | ✓ | ✓ | ✓ |
| G29 V4 (Bettnivellierung) | — | ✓ | ✓ | ✓ |
| G90 (absoluter Modus) | ✓ | ✓ | ✓ | ✓ |
| G91 (relativer Modus) | ✓ | ✓ | ✓ | ✓ |
| M104 (Extrudertemperatur setzen) | — | ✓ | ✓ | ✓ |
| M105 (Temperaturen abfragen) | — | ✓ | ✓ | ✓ |
| M106 / M107 (Lüfter) | — | ✓ | ✓ | ✓ |
| M108 (Warten abbrechen) | — | ✓ | ✓ | ✓ |
| M109 (auf Extrudertemperatur warten) | — | ✓ | ✓ | ✓ |
| M114 (Position abfragen) | — | ✓ | ✓ | ✓ |
| M140 (Betttemperatur setzen) | — | ✓ | ✓ | ✓ |
| M190 (auf Betttemperatur warten) | — | ✓ | ✓ | ✓ |
| M220 (Vorschubgeschwindigkeit %) | — | ✓ | ✓ | ✓ |
| ? (Statusmeldung) | ✓ | — | — | — |
| $H (Anfahren) | ✓ | — | — | — |
| $J= (Jog-Bewegung) | ✓ | — | — | — |
| $I (Firmware-Informationen) | ✓ | — | — | — |
| Alle anderen M / G / N / $ | Generisch ok | Generisch ok | Generisch ok | Generisch ok |

---

## 8. Datenfluss

```mermaid
sequenceDiagram
    participant P as ESP32-Handbediengerät
    participant S as Serielle Schnittstelle
    participant FWS as fw_simulator.py
    participant FW as Firmware-Modul
    participant CMN as esp3d_common

    P->>S: GCode-Zeile, z. B. G0 X10 Y20
    S->>FWS: ser.readline()
    FWS->>FWS: UTF-8 dekodieren und Whitespace entfernen
    alt Zeile beginnt mit Klammer
        FWS->>FWS: ignorieren - Logzeile des Handbediengeräts
    else normaler GCode
        FWS->>FW: processLine(line, ser)
        FW->>FW: N-Präfix und Prüfsummen-Suffix entfernen
        FW->>FW: mit der Methodenliste abgleichen
        alt Befehl erkannt
            FW->>FW: internen Zustand aktualisieren
            FW-->>FWS: Antwort-String zurückgeben
        else Unbekannter Befehl
            FW-->>FWS: echo:Unbekannter Befehl ... ok
        end
        FWS->>CMN: send_echo(ser, response)
        CMN->>S: Antwort + Zeilenumbruch schreiben
        S->>P: Firmware-Antwort
    end
```

### Busy-/blockierende Befehle

Einige Befehle (Homing, Bett-Nivellierung, Warten auf Temperatur) blockieren, bis eine Bedingung erfüllt ist. Während der Warteschleife ruft das Modul:
1. `send_busy(ser, n)` auf, das periodische `echo:busy: processing`-Nachrichten sendet.
2. Leert die eingehenden seriellen Bytes, damit der Heartbeat des CNC-Handbediengeräts nicht verpasst wird.
3. Prüft bei M109/M190 auf `M108`-Abbruchbefehle, die während des Wartens empfangen wurden.

```mermaid
sequenceDiagram
    participant P as ESP32 Pendant
    participant FW as Firmware-Modul

    P->>FW: M109 S215
    loop Bis T innerhalb von 2 Grad vom Ziel entfernt ist
        FW->>P: echo:busy: processing
        FW->>FW: updateTemperatures()
        FW->>P: T:195.20 /215.00 B:59.10 /0.00 @:127 B@:0
        alt M108 während des Wartens empfangen
            P->>FW: M108
            FW->>FW: stop_heating = True - break loop
        end
    end
    FW->>P: ok (M109 S215)
```

---

## 9. Zustandsverwaltung

Jedes Firmware-Modul verwaltet einen globalen Zustand auf Modulebene, der über mehrere Befehlsaufrufe innerhalb einer Sitzung hinweg besteht:

```mermaid
classDiagram
    class FluidNCState {
        +dict positions: X Y Z A B C
        +dict modes: absolute
        +int report_counter
        +G0_G1_response() aktualisiert Positionen
        +Home_response() setzt ausgewählte Achsen auf null
        +Jog_response() delegiert an G0_G1
        +status_response() liest Positionen und report_counter
    }

    class Marlin3DState {
        +dict positions: X Y Z
        +dict modes: absolute
        +bool stop_heating
        +G0_G1_response() aktualisiert Positionen
        +G28_response() setzt ausgewählte Achsen auf null
        +M104_response() aktualisiert E0-Sollwert
        +M109_response() blockiert, bis E0 nahe am Sollwert
        +M140_response() aktualisiert B-Sollwert
        +M190_response() blockiert, bis B nahe am Sollwert
    }

    class TemperatureChannel {
        +float value
        +float target
        +int lastTime
        +float heatspeed
        +float coolspeed
        +float variation
    }

    Marlin3DState "1" *-- "2" TemperatureChannel : E0-Extruder + B-Bett
```

> **Hinweis:** Der Zustand ist pro Python-Prozess global. Ein Neustart des Simulators setzt alle Positionen auf 0 und alle Temperaturen auf Raumtemperatur zurück.

---

## 10. Modell der Temperatursimulation

Die drei 3D-Drucker-Module (Marlin, Repetier, Smoothieware) nutzen dieselbe Temperaturphysik, die in `updateTemperatures(entry, timestp)` implementiert ist:

```mermaid
flowchart LR
    subgraph Physics["updateTemperatures()"]
        direction TB
        T["Aktueller Wert"] --> D1{Wert + 5 < Ziel?}
        D1 -- Ja, schnell heizen --> INC["value += heatspeed x delta_t / 1000"]
        D1 -- Nein --> D2{Wert - 5 > Ziel?}
        D2 -- Ja, schnell kühlen --> DEC["value -= coolspeed x delta_t / 1000"]
        D2 -- Nein --> D3{Wert innerhalb von 2 am Ziel?}
        D3 -- Ja, am Sollwert --> RAND["value = target + variation x random -0.5 to 0.5"]
        D3 -- Nein --> D4{Wert < Ziel?}
        D4 -- Ja, heizt langsam --> INC2["value += heatspeed/3 x delta_t / 1000"]
        D4 -- Nein, kühlt langsam --> DEC2["value -= coolspeed/3 x delta_t / 1000"]
    end
```

### Standard-Kanalparameter

| Kanal | heatspeed | coolspeed | variation |
|---|---|---|---|
| E0 (Extruder) | 0,6 °C/s | 0,8 °C/s | ± 0,25 °C |
| B (Heizbett) | 0,2 °C/s | 0,8 °C/s | ± 0,25 °C |

- Das Heizbett hegt langsamer auf als der Extruder (größere thermische Masse).
- Innerhalb von ± 2 °C um den Zielwert wird ein zufälliger Variationsterm angewendet, um realistischen Sensorrauschen zu simulieren.
- Wenn Ziel = 0 ist, kühlt der Kanal in Richtung Raumtemperatur (20 °C).

---

## 11. Rotation des FluidNC-Statusberichts

Die Antwort auf den FluidNC-Befehl `?` variiert bei aufeinanderfolgenden Abfragen, um verschiedene Pfade der Benutzeroberfläche des CNC-Handbediengeräts abzudecken. Die Variable `report_counter` durchläuft 1 → 10 und legt fest, welche optionalen Statusfelder an jede Antwort angehängt werden:

```mermaid
stateDiagram-v2
    [*] --> Count1 : Erste Fragezeichen-Abfrage
    Count1 --> Count2 : Nächste Abfrage
    Count2 --> Count3 : Nächste Abfrage
    Count3 --> Count4to10 : Nächste Abfrage
    Count4to10 --> Count4to10 : Wiederholt bis 10
    Count4to10 --> Count1 : Zähler erreicht 11 und wird auf 1 zurückgesetzt

    Count1 : report_counter = 1\nWCO-Feld angehängt\nWCO 0.000 0.000 0.000 1.000 1.000 1.000
    Count2 : report_counter = 2\nOv- und Pn-Felder angehängt\nOv 100 100 100 und Pn XYZ
    Count3 : report_counter = 3\nA- und Pn-Felder angehängt\nA S und Pn P
    Count4to10 : report_counter = 4 bis 10\nA- und Pn-Felder angehängt\nA S und Pn P
```

**Anatomie der vollständigen Statusantwort:**

```
<Idle|MPos:0.000,0.000,0.000,0.000,0.000,0.000|FS:0,0|Bf:15,128|WCO:...|Ov:...|A:S|Pn:P>
  ^    ^                                          ^      ^          ^       ^      ^    ^
  |    6-axis machine position (X Y Z A B C)      |      |          |       |      |    Pin state
  |                                          Feed+Speed  |          |       |      Accessory state
  Machine status                           Planner buffer     WCO offset  Overrides
```

---

## 12. Hinzufügen eines neuen Firmware-Moduls

Um Unterstützung für eine neue Firmware hinzuzufügen (z. B. `grblhal`):

**1.** Erstellen Sie `tools/fw_simulator/grblhal.py` und importieren Sie das gemeinsame Modul:

```python
import esp3d_common as common
```

**2.** Definieren Sie den Zustand auf Modulebene:

```python
positions = {"X": 0.0, "Y": 0.0, "Z": 0.0}
modes = {"absolute": True}
```

**3.** Implementieren Sie Handler-Funktionen mit der Standardsignatur:

```python
def my_cmd_response(cmd, line, ser):
    # cmd  = stripped command string (no N-prefix, no checksum)
    # line = raw original line (used for N-number extraction in ok())
    # ser  = serial.Serial instance (for blocking commands that need to read/write)
    return "response string\n"
```

**4.** Definieren Sie die Dispatch-Liste `methods`:

```python
methods = [
    {"str": "G0", "fn": G0_G1_response},
    {"str": "G1", "fn": G0_G1_response},
    # ...
]
```

**5.** Implementieren Sie `processLine(line, ser)` nach dem Standardmuster:

```python
def processLine(line, ser):
    time.sleep(0.01)
    cmd = line
    if line.startswith("N"):
        p = line.find(' ')
        cmd = line[p+1:]
        p = cmd.rfind('*')
        cmd = cmd[:p]
    for method in methods:
        if cmd.startswith(method["str"]):
            return method["fn"](cmd, line, ser)
    if line.startswith(("M", "G", "N", "$")):
        return ok(line)
    if "[esp" in line or "[0;" in line or "[1;" in line:
        return ""
    return 'echo:Unknown command: "' + line + '"\nok'
```

**6.** Registrieren Sie den Namen in `fw_simulator.py`:

```python
elif fw_name == "grblhal":
    fw = grblhal
```

> Wenn die Firmware byte-weises (nicht zeilenweises) Lesen erfordert (z. B. für Echtzeit-Einzelbyte-Befehle), implementieren Sie `run(ser)` anstelle von `processLine()`. Der Dispatcher ruft `run()` bevorzugt auf, wenn es existiert.

---

## 13. Verwendung

### Voraussetzungen

```bash
pip install pyserial
```

### Ausführung

```bash
cd tools/fw_simulator
python fw_simulator.py <firmware>
```

| Argument | Simuliert |
|---|---|
| `fluidnc` | FluidNC CNC (6-Achsen, Grbl-kompatibel) |
| `marlin` | Marlin 3D-Drucker |
| `repetier` | Repetier 3D-Drucker |
| `smoothieware` | Smoothieware |
| `grbl` | Grbl (im Dispatcher referenziert, Modul in diesem Verzeichnisbaum nicht enthalten) |

### Beispielhafte Sitzung (FluidNC)

```
Serial ports detected:
 - /dev/ttyUSB0: USB SERIAL converter
Found /dev/ttyUSB0 for TFT
Open port /dev/ttyUSB0
Now Simulating: fluidnc
```

### Farblegende der Konsole

| Farbe | Bedeutung |
|---|---|
| Blau | Zeilen, die vom ESP32-Handbediengerät empfangen wurden |
| Violett | Zeilen, die während blockierender Warteschleifen empfangen wurden |
| (Standard) | Antworten, die an das Handbediengerät zurückgesendet werden |
| Grün | Statusmeldungen des Simulators |
| Rot | Fehlerzustände |

### Virtuelles Paar serieller Schnittstellen (ohne Hardware)

Unter Linux kann mit `socat` ein Null-Modem-Paar erstellt werden, um den Simulator ohne physische Hardware auszuführen:

```bash
# Create the pair
socat -d -d pty,raw,echo=0,link=/tmp/ttyFW pty,raw,echo=0,link=/tmp/ttyPendant

# Terminal 1: start the simulator (auto-detects /tmp/ttyFW if description matches)
python fw_simulator.py fluidnc

# Terminal 2: connect the pendant or a test client to /tmp/ttyPendant
```

---

## 14. Beziehung zu anderen Modulen

```mermaid
graph LR
    SIM["tools_firmware_simulator\ndieses Modul"]

    subgraph "ESP32 Pendant Firmware"
        SC["serial_client\nmain/modules/serial/"]
        USC["usb_serial_client\nmain/modules/usb_serial/"]
        GCH["CNC_Firmware_Integration\nGCode-Host + Handler"]
    end

    subgraph "Andere Entwicklungstools"
        CC["tools_communication_clients\nbt_client serial_client telnet"]
        BS["tools_build_scripts\nbuild_mgr size_report"]
    end

    SIM <-->|UART 115200 Baud| SC
    SIM <-->|USB-Seriell-Brücke| USC
    SC --> GCH
    USC --> GCH
    CC -.->|alternativer Testpfad| SIM
    BS -.->|Build-Kontext| SIM
```

| Verwandtes Modul | Beziehung |
|---|---|
| [serial_client](serial_client.md) | Der primäre Transport auf der Seite des CNC-Handbediengeräts, der sich mit der seriellen Schnittstelle des Simulators verbindet. Aus Sicht dieses Moduls ersetzt der Simulator den physischen CNC-Controller. |
| [CNC Firmware Integration](CNC_Firmware_Integration.md) | Der GCode-Host-Dienst und die firmwareabhängigen Antwort-Parser (`cnc_fluidnc`, `cnc_grbl`, `cnc_grblhal`), die auf dem ESP32 laufen und vom Simulator Ende-zu-Ende getestet werden. |
| [usb_serial](usb_serial.md) | Alternativer Transport; der Simulator kann auch über einen USB-seriellen VCP-Adapter erreicht werden, der mit dem USB-OTG-Port des CNC-Handbediengeräts verbunden ist. |
| [tools_communication_clients](tools_build_scripts.md) | Alternative Test-Clients (BT, telnet, WebSocket), die unabhängig vom seriellen Simulator GCode in dieselbe Handbediengerät-Pipeline einschleusen können. |
| [tools_build_scripts](tools_build_scripts.md) | Kontext der Build-Verwaltung; der Simulator ist ein Begleitwerkzeug für die Entwicklungszeit, kein Build-Artefakt und keine geflashte Komponente. |

> **Abgrenzung:** Der Simulator testet nur den Pfad für **Kommunikation und GCode-Parsing**. Die UI-Darstellung mit LVGL, die hardwarebezogene BSP-Initialisierung und das FreeRTOS-Scheduling werden von diesem Werkzeug nicht getestet. Für Tests auf UI-Ebene siehe die Dokumentation [UI Framework & Screens](UI_Framework_and_Screens.md) und die Werks-Testanwendungen in [Board Support Packages](bsp.md).


## Design-Dokumente (Repository)

- [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md)
