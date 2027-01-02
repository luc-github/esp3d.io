---
title: "Kernplattform & Infrastruktur"
---

# Kernplattform & Infrastruktur

## Zweck

`Core_Platform_&_Infrastructure` ist die Basisschicht der ESP3D-X-CNC-Handbediengerät-Firmware. Sie verwaltet den vollständigen Lebenszyklus der Firmware vom Einstiegspunkt `app_main` des ESP-IDF über die Initialisierung aller Subsysteme hinweg und stellt die gemeinsamen Dienste bereit, von denen alle anderen Module abhängen: persistente Einstellungen, den Nachrichtenbus zwischen den Modulen, den `[ESPxxx]`-Befehlsdispatcher, ein beobachtbares System für den Laufzeitzustand, ein strukturiertes Logging-Subsystem mit austauschbaren Backends, einen mehrsprachigen Übersetzungsdienst und ein zentralisiertes System zur Verfolgung der Benutzeraktivität. Alle anderen Module (UI, CNC-Integration, Netzwerk, Transportschichten) bauen auf den hier definierten Diensten auf.

---

## Architektur

### Zusammensetzung der Module

```mermaid
graph TB
    subgraph CPI["Kernplattform & Infrastruktur"]
        direction TB
        EP["entry_point\nmain/main.cpp\napp_main()"]
        CORE["esp3d_core\nmain/core/\nESP3DX · Einstellungen · Nachrichten\nBefehle · HAL · LVGL-Hilfsfunktionen"]
        CMD["esp3d_commands\nmain/core/commands/\nESP0…ESP950-Handler"]
        LOG["esp3d_log\ncomponents/esp3d_log/\nMakros · Backends · Hooks"]
        VAL["values\nmain/modules/values/\nESP3DValues Observable-Bus"]
        ACT["esp3d_activity_manager\ncomponents/esp3d_activity_manager/\nEingabeerkennung · Inaktivitäts-Timeouts"]
        TRANS["translations\nmain/modules/translations/\nESP3DTranslationService\nLNG1-Blob-Format"]
    end

    EP --> CORE
    CORE --> CMD
    CORE --> LOG
    CORE --> VAL
    CORE --> TRANS
    ACT --> VAL
    CMD --> VAL
    CMD --> CORE
```

### Initialisierungsablauf

```mermaid
sequenceDiagram
    participant IDF as ESP-IDF Runtime
    participant EP  as app_main()
    participant X   as ESP3DX::begin()
    participant NVS as nvs_flash
    participant BSP as board_init()
    participant SET as ESP3DSettings
    participant LOG as esp3d_log_init()
    participant VAL as ESP3DValues
    participant TR  as ESP3DTranslationService
    participant UI  as ESP3DXUi (LVGL-Task Kern 1)
    participant STR as ESP3DXStream
    participant NET as ESP3DXNetwork

    IDF->>EP: app_main() [Kern 0]
    EP->>X: ESP3DX::begin()
    X->>LOG: esp3d_log_init()
    X->>NVS: nvs_flash_init()
    X->>BSP: board_init() - Anzeige, Touch, LVGL-Tick
    X->>SET: NVS-Schema validieren / bei Bedarf reset()
    X->>VAL: initialize() - Pufferpool zuweisen
    X->>TR: begin() - LNG1-Blob aus Partition pinnen
    X->>UI: begin() - tft_ui_task auf Core 1 starten
    X->>STR: begin() - GCode-Pipeline
    X->>NET: begin() - WiFi- oder BT-networkTask
```

### FreeRTOS-Task-Layout nach dem Booten

```mermaid
graph LR
    subgraph "Kern 0"
        NET["networkTask\nESP3DXNetwork"]
        STR["streamTask\nESP3DXStream"]
        SER["esp3d_serial_rx_task"]
    end
    subgraph "Kern 1"
        UI["tft_ui_task\nLVGL-Handler"]
    end
    subgraph "Gemeinsame Dienste"
        VAL2["ESP3DValues\n(observable, mutex-geschützt)"]
        SET2["ESP3DSettings\n(NVS)"]
        LOG2["esp3d_log\n(mutex-geschützt)"]
    end
    NET <--> VAL2
    STR <--> VAL2
    UI  <--> VAL2
    NET <--> SET2
    UI  <--> SET2
```

### Datenfluss des Message-Bus

```mermaid
flowchart TD
    SERIAL["Serieller RX-Task"] -->|ESP3DMessage| CMD2["ESP3DCommands\nprocess()"]
    BT["BT RX-Task"]         -->|ESP3DMessage| CMD2
    HTTP["HTTP-Handler"]      -->|ESP3DMessage| CMD2
    CMD2 -->|"[ESPxxx] → ausführen"| HANDLER["ESPxxx-Handler"]
    CMD2 -->|"GCode → weiterleiten"| GCODE["GCode-Host"]
    HANDLER -->|"dispatch() normal"| TXQ["Ziel-TX-Warteschlange (hinten)"]
    HANDLER -->|"dispatch() high"| TXF["Ziel-TX-Warteschlange (vorne)"]
    TXQ --> TX["Transport TX"]
    TXF --> TX
```

### Ablauf der Aktualisierung von Observable-Werten

```mermaid
sequenceDiagram
    participant T as Transport-Task (Core 0)
    participant V as ESP3DValues
    participant Q as Update-Warteschlange (30 Slots)
    participant L as LVGL-Task (Core 1)
    participant CB as Bildschirm-Callback

    T->>V: set_value(index, "1.234", Update)
    V->>Q: einreihen (oder Duplikat ersetzen)
    loop bei jedem LVGL-Tick
        L->>V: handle()
        V->>Q: aus der Warteschlange nehmen → Pufferpool schreiben
        V->>V: Snapshot der Liste der Registrierten
        V->>CB: Callbacks aufrufen (außerhalb des Mutex)
        CB->>CB: LVGL-Widget aktualisieren (sicher auf Core 1)
    end
```

---

## Referenz der Sub-Module

| Sub-Modul | Pfad | Rolle |
|---|---|---|
| `entry_point` | `main/main.cpp` | Schlanke `app_main`-Brücke → `ESP3DX::begin()` |
| `esp3d_core` | `main/core/` | `ESP3DX`, `ESP3DSettings`, `ESP3DJsonSettings`, `ESP3DClient`/`ESP3DMessage`, `ESP3DCommands`, `esp3d_hal`, Hilfsfunktionen für LVGL-Snapshots, Verlauf der Systemnachrichten, String-Helfer |
| `esp3d_commands` | `main/core/commands/` | Implementierungen der `[ESP0]`–`[ESP950]`-Handler |
| `esp3d_log` | `components/esp3d_log/` | Makros mit Schweregradfilter (`esp3d_log`, `_d`, `_w`, `_e`), per Mutex serialisierte Ausgabe, 5 austauschbare Backends, Hook-API zur Laufzeit |
| `values` | `main/modules/values/` | `ESP3DValues` Pub/Sub-Bus — Pool mit einzelnen Blöcken, zirkuläre Aktualisierungs-Warteschlange, verkettete Listen der Registrierungen, alle Callbacks auf Core 1 |
| `esp3d_activity_manager` | `components/esp3d_activity_manager/` | Aggregation der BSP-Eingaben → Timeout bei Inaktivität → Verblassen/Aufwachen der Hintergrundbeleuchtung, Unterdrückung des ersten Touchs |
| `translations` | `main/modules/translations/` | `ESP3DTranslationService` — binäre Suche im LNG1-Blob im gemappten Flash-Speicher, `.rodata`-Fallback in Englisch, Aktualisierung des Sprachpakets auf der SD-Karte |

---

## Wichtige Einschränkungen

| Einschränkung | Detail |
|---|---|
| LVGL läuft nur auf **Core 1** | LVGL-APIs niemals aus Tasks oder ISR von Core 0 aufrufen |
| `ESP3DValues::handle()` wird aus dem LVGL-Task aufgerufen | Alle Callbacks der Registrierungen sind daher UI-sicher |
| Log-Makros werden bei `ESP3D_LOG=0` zu Null kompiliert | Immer in `{}` einschließen, um ein verwaistes `if` zu vermeiden, wenn das Logging entfernt wird |
| NVS-Schreibvorgänge per Mutex serialisiert | Nicht rekursiv; `write` niemals innerhalb eines Lese-Callbacks aufrufen |
| Zuweisung einzelner Blöcke aus dem Puffer-Pool | Minimiert die Fragmentierung des Arbeitsspeichers bei ~10 KB verfügbarem Heap (BT-Modus) |
| `std::string` in heißen Pfaden verboten | `snprintf` in feste Puffer verwenden; jeden `std::string` mit `try/catch(std::bad_alloc)` schützen |

---

## Dokumentationsreferenzen

| Dokument | Inhalt |
|---|---|
| `docs/guides/esp32_memory_constraints.md` | Leitfaden zur Fragmentierung des Arbeitsspeichers; RAM-Budgets im Worst Case pro Konfiguration |
| `docs/guides/esp3d_log_guide.md` | Stufen der Log-Makros, Backend-Auswahl, Registrierung von Hooks zur Laufzeit |
| `docs/architecture/connection_management.md` | Wie Transports die Observable-Werte `connection_status` und `server_status` setzen |
| `docs/architecture/gcode_host_architecture.md` | Wie GCode-Handler CNC-Werte in `ESP3DValues` schreiben |
| `docs/architecture/screens_architecture.md` | Wie UI-Ansichten Werte registrieren und über Callbacks darauf reagieren |
| `docs/ui_resources/development.md` | Format der Partition `ui_resources`; Blob-Pipeline für Schriftarten/Bilder/Sprachen |
| `docs/features/feature_resource_matrix.md` | Kompatibilitätsmatrix der Feature-Flags; Regeln für den gegenseitigen Ausschluss |
| `cmake/sanity_check.cmake` | Durchsetzung der Einschränkungen für Feature-Flags zur Build-Zeit |

## Design-Dokumente (Repository)

- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
- [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)
