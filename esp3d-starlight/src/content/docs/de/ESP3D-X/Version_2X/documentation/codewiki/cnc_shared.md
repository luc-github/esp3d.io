---
title: "cnc_shared"
---

# cnc_shared

## Übersicht

Das Modul **cnc_shared** (`main/display/cnc/`) ist die gemeinsame CNC-Benutzeroberflächenschicht der Firmware des CNC-Handbediengeräts. Es implementiert jeden Bildschirm und jede Komponente, die **für alle drei unterstützten CNC-Firmware-Ziele gemeinsam sind** — FluidNC, grblHAL und grbl — damit die firmware-spezifischen Module ([fluidnc_module](fluidnc_module.md), [grbl_module](grbl_module.md), [grblhal_module](grblhal_module.md)) nur noch ihr protokollspezifisches Verhalten bereitstellen müssen (Status-Parsing, Befehlsdialekte, Datei-/Sondenabläufe).

Es enthält:

- **Die Anwendungs-Bildschirme** (`screens/`) — die Benutzeroberfläche für den Bediener: Jogging, Status in Echtzeit, Makros, Einstellungen, Informationen und Firmware-Status
- **Die Firmware-Status-Komponente** (`components/firmware_status.*`) — die gemeinsame Anzeige für Verbindung/Zustand, die vom Echtzeit-Wertsystem gespeist wird
- **Gemeinsame Definitionen** — `esp3d_firmware_states.h` (die kanonische Maschinenzustands-Aufzählung, abgebildet auf Farben/Bezeichnungen) und `esp3d_system_translations_defs.inc` (Bildschirmübersetzungen)
- **Ressourcen pro Auflösung** (`res_320_240/`, `res_480_272/`, `res_480_320/`, `res_800_480/`) — Schriftarten, Bilder und Layout-Konstanten für jede unterstützte Displaygröße

> **Übergeordnetes Modul:** [UI_Framework_&_Screens](UI_Framework_and_Screens.md) — cnc_shared baut auf dem generischen Bildschirm-Framework ([ui_core](ui_core.md), [ui_components](ui_components.md)) und den wiederverwendbaren Komponenten auf, die es bereitstellt (virtuelle Buttons, Kreismenü, Listenmenüs, Nachrichtenfenster).

---

## Architekturübersicht

```mermaid
flowchart TD
    MAIN["main_screen\nNavigationszentrale (Kreismenü)"]
    JOG["jog_screen\nJogging über mehrere Achsen"]
    STATUS["status_screen\nMaschinenstatus in Echtzeit"]
    MACROS["macros_screen + macro_manager\nG-code-Makros des Benutzers"]
    SETTINGS["settings_screen + settings_list_screen\nEinstellungen der Firmware"]
    INFO["information_screen\nSysteminformationen"]
    FWSTAT["firmware_status-Komponente\nAnzeige für Verbindung & Zustand"]

    MAIN --> JOG
    MAIN --> STATUS
    MAIN --> MACROS
    MAIN --> SETTINGS
    MAIN --> INFO
    FWSTAT -.->|"Zustands-/Verbindungsrückmeldung"| STATUS
    FWSTAT -.-> MAIN

    subgraph FW["firmware-spezifische Module"]
        FLUIDNC["fluidnc_module"]
        GRBL["grbl_module"]
        GRBLHAL["grblhal_module"]
    end

    JOG & STATUS & MACROS & SETTINGS -->|"Befehle / Abfragen"| FW
    FW -->|"parsierte Statusberichte"| FWSTAT
```

---

## Untermodul

### [firmware_status](firmware_status.md) — Firmware-Status-Komponente

Die gemeinsame Komponente (`components/firmware_status.*`), die den Zustand der angeschlossenen CNC-Firmware verfolgt — Verbindungs-Lebenszyklus, Maschinenzustands-Aufzählung (`esp3d_firmware_states.h`) und die visuelle Zustandsanzeige, die auf allen Bildschirmen wiederverwendet wird. Sie normalisiert, was jedes Firmware-Ziel meldet, damit die Benutzeroberfläche identisch reagiert, ob die Maschine mit FluidNC, grblHAL oder grbl läuft.

### [status_screen](status_screen.md) — Bildschirm für Status in Echtzeit

Die Live-Ansicht der Maschine für den Bediener: Achspositionen (Werkstück-/Maschinenkoordinaten), Vorschub- und Spindel-Overrides, aktiver Zustand und Fortschritt des laufenden Auftrags. Sie ist beim Echtzeit-Wertsystem registriert und aktualisiert sich daher kontinuierlich, während Statusberichte von der Firmware einströmen — keine Abfrageschleife in der Benutzeroberfläche selbst.

### [jog_screen](jog_screen.md) — Jog-Bildschirm

Jogging-Schnittstelle für mehrere Achsen: Achsauswahl, Jogging-Distanzstufen, kontinuierliche gegenüber inkrementellen Bewegungen und Geschwindigkeitsregler. Sie ist sowohl für die Bedienung per Touch (virtuelle Buttons) als auch über den physischen Drehgeber bzw. die physischen Tasten auf Boards, die diese haben, ausgelegt, mit einer Eingabemimulation auf dem Bildschirm für Boards ohne Touch.

### [macro_system](macro_system.md) — Makrosystem

Vom Benutzer definierte G-code-Makros: `macro_manager.*` übernimmt die Speicherung und Ausführung benannter Makro-Sequenzen, und `macros_screen.*` stellt die Listenmenü-Benutzeroberfläche bereit, um sie zu durchsuchen, zu starten und zu verwalten. Die Makros werden über dieselbe Befehlspipeline wie manuelle Eingaben an die Firmware gesendet.

### [settings](settings.md) — Einstellungsbildschirme

Verwaltung der Firmware-Einstellungen: `settings_screen.*` zum Bearbeiten einzelner Einstellungen (mit Validierung) und `settings_list_screen.*` zum Durchsuchen der vollständigen Einstellungstabelle, die von der Firmware bereitgestellt wird (z. B. über den Befehl `ESP400` auf ESP3D-artigen Zielen). Die Werte werden beim Öffnen des Bildschirms gelesen und über den aktiven Transport zurückgeschrieben.

### [navigation_screens](navigation_screens.md) — Navigations- und Informationsbildschirme

Das Rückgrat der Navigation: `main_screen.*` — die zentrale Ansicht, die nach dem Booten angezeigt wird und von der aus jeder Funktionsbildschirm erreicht wird (Kreismenü) — und `information_screen.*`, das System- und Firmware-Informationen meldet (Versionen, IP-Adressen, Build-Optionen).

---

## Beziehung zu den firmware-spezifischen Modulen

cnc_shared enthält bewusst **keine Protokolllogik**. Befehlsformatierung, Parsen von Statusberichten, Dateiübertragung, Sondenfahren und Werkzeugwechsel-Workflows liegen in den Modulen pro Ziel:

- [fluidnc_module](fluidnc_module.md) — FluidNC-Ziel (`main/display/cnc/fluidnc/`)
- [grbl_module](grbl_module.md) — grbl-Ziel (`main/display/cnc/grbl/`)
- [grblhal_module](grblhal_module.md) — grblHAL-Ziel (`main/display/cnc/grblhal/`)

Die gemeinsamen Bildschirme geben Befehle aus und verbrauchen Status über die gemeinsamen G-code-Handler- und Client-Transportschichten (siehe [gcode_host](gcode_host.md) und [Communication_Transports](Communication_Transports.md)); das erlaubt es, mit einer einzigen Bildschirmsimplementierung alle drei Firmware-Dialekte zu bedienen.


## Designdokumente (Repository)

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- [fluidnc](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/)
- [grblhal](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/)
