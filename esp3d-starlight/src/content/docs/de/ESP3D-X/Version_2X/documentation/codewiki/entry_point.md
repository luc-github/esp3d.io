---
title: "Modul Einstiegspunkt"
---

# Modul Einstiegspunkt

## Übersicht

Das Modul **Einstiegspunkt** ist die Brücke aus einer einzigen Datei zwischen der ESP-IDF-Laufzeitumgebung und der gesamten ESP3D-X-Firmware. Es besteht aus `main/main.cpp`, das nur die von ESP-IDF vorgeschriebene Funktion `app_main()` enthält. Die eigentliche Boot-Logik wird sofort an `ESP3DX::begin()` delegiert, wodurch dieses Modul ein schlankes, aber architektonisch bedeutendes Tor bildet.

```cpp
// main/main.cpp  — the complete file
static ESP3DX myTft;
extern "C" void app_main(void) { myTft.begin(); }
```

Die Klasse `ESP3DX` (definiert in `main/core/includes/esp3d_x.h`, implementiert in `main/core/esp3d_x.cpp`) koordiniert den Start jedes Subsystems in einer strikten, durch die Abhängigkeiten festgelegten Reihenfolge. Diese Reihenfolge zu verstehen ist für alle wesentlich, die am Boot-Verhalten, an der Freigabe von Funktionen oder am Speicherbudget arbeiten.

---

## Architektur

### Position im System

```mermaid
graph TD
    ESPIDF["ESP-IDF-Laufzeitumgebung\n(FreeRTOS-Scheduler startet)"]
    MAIN["main/main.cpp\napp_main()"]
    ESP3DX["ESP3DX::begin()\nmain/core/esp3d_x.cpp"]

    BOARD["BSP: board_init()\nboards/&lt;target&gt;/components/bsp/"]
    NVS["NVS-Flash\nDauerspeicherung der Einstellungen"]
    SETTINGS["ESP3DSettings\nNVS-basierte Konfiguration"]
    FS["Flash-Dateisystem\nFlash + optional SD-Karte"]
    VALUES["ESP3DValues\nBeobachtbarer Systemzustand"]
    UI["ESP3DXUi → tft_ui_task\nLVGL auf Core 1"]
    STREAM["ESP3DXStream\nGCode-Pipeline"]
    NETWORK["ESP3DXNetwork → networkTask\nWiFi / BT auf Core 0"]

    ESPIDF --> MAIN
    MAIN --> ESP3DX
    ESP3DX --> BOARD
    ESP3DX --> NVS
    NVS --> SETTINGS
    ESP3DX --> FS
    ESP3DX --> VALUES
    ESP3DX --> UI
    ESP3DX --> STREAM
    ESP3DX --> NETWORK
```

`app_main()` wird einmal vom ESP-IDF-Scheduler auf **Core 0** aufgerufen, nachdem alle Hardware-Peripheriegeräte bereit sind. Es handelt sich um ein Symbol mit `C`-Bindung (`extern "C"`), da der Startcode von ESP-IDF in C geschrieben ist, die Firmware jedoch in C++.

---

## Beziehungen zwischen den Komponenten

```mermaid
graph LR
    MAIN["main/main.cpp"]
    X["esp3d_x.h / esp3d_x.cpp\nESP3DX"]
    LOG["esp3d_log\nBackend für serielles Logging"]
    BSP["board_init.h\nBSP (board-spezifisch)"]
    NVS_LIB["nvs_flash (ESP-IDF)"]
    SETTINGS["esp3d_settings.h\nESP3DSettings"]
    FS["esp3d_flash.h / esp3d_sd.h\nDateisystem"]
    UPDATE["esp3d_update_service.h\nOTA + Ressourcenaktualisierung"]
    VALUES["esp3d_values.h\nESP3DValues"]
    TRANS["esp3d_translation_service.h\nÜbersetzungen"]
    UI["esp3d_x_ui.h\nESP3DXUi"]
    STREAM["esp3d_x_stream.h\nESP3DXStream"]
    NET["esp3d_x_network.h\nESP3DXNetwork"]
    BUZZER["esp3d_sound.h"]
    SENSOR["esp3d_sensor.h"]
    LUA["EspLuaEngine"]
    CAM["camera.h"]

    MAIN -->|"instantiiert &\nruft begin() auf"| X
    X --> LOG
    X --> BSP
    X --> NVS_LIB
    X --> SETTINGS
    X --> FS
    X --> UPDATE
    X --> VALUES
    X --> TRANS
    X --> UI
    X --> STREAM
    X --> NET
    X -.->|"#if ESP3D_BUZZER_FEATURE"| BUZZER
    X -.->|"#if ESP3D_SENSOR_FEATURE"| SENSOR
    X -.->|"#if ESP3D_LUA_INTERPRETER_FEATURE"| LUA
    X -.->|"#if ESP3D_CAMERA_FEATURE"| CAM
```

Gestrichelte Linien stellen **zur Compile-Zeit optionale** Teilsysteme dar, die über CMake-Feature-Flags gesteuert werden.

---

## Initialisierungsreihenfolge (Boot-Ablauf)

`ESP3DX::begin()` wird auf der Hauptaufgabe (Core 0) ausgeführt und folgt einer strengen, sequenziellen Reihenfolge. Mit `[optional]` markierte Schritte werden nur dann mit kompiliert, wenn das entsprechende CMake-Feature-Flag aktiviert ist.

```mermaid
sequenceDiagram
    participant IDF as ESP-IDF-Laufzeit
    participant MAIN as app_main()
    participant X as ESP3DX::begin()
    participant BSP as board_init()
    participant NVS as nvs_flash
    participant SET as ESP3DSettings
    participant FS as Flash-/SD-Dateisystem
    participant UPD as UpdateService
    participant VAL as ESP3DValues
    participant UI as ESP3DXUi
    participant STR as ESP3DXStream
    participant NET as ESP3DXNetwork

    IDF->>MAIN: app_main() [Kern 0]
    Note over MAIN: ESP3DX-Konstruktor → esp3d_log_init()
    MAIN->>X: myTft.begin()

    X->>NVS: nvs_flash_init() [bei Beschädigung löschen]
    X->>BSP: board_init() [LCD, Touch, LVGL-Tick]
    X->>SET: isValidSettingsNvs() → lesen oder reset()

    Note over X: [optional] Buzzer, Lua, Sensor, USB, Kamera

    X->>FS: flashFs.begin()
    X->>FS: sd.begin() [optional: SD_CARD_FEATURE]

    X->>UPD: detect() [optional: UPDATE_FEATURE]
    Note over UPD: SD nach Firmware/Konfiguration/Ressourcen durchsuchen - wird noch NICHT angewendet

    X->>VAL: esp3dXValues.initialize()

    X->>UI: esp3dTranslationService.begin() + esp3dXui.begin() [optional: DISPLAY_FEATURE]
    Note over UI: startet tft_ui_task auf Kern 1 (LVGL-Schleife)

    alt Update ausstehend [UPDATE_FEATURE]
        X->>UI: waitFirstFrameRendered(3000ms)
        X->>UPD: begin() → Update anwenden + Neustart
        Note over X: Gibt false zurück - System startet neu
    else Kein Update
        X->>STR: esp3dXstream.begin() [GCode-Pipeline]
        X->>NET: esp3dXnetwork.begin() [optional: WIFI oder BT]
        Note over NET: Erzeugt networkTask auf Kern 0
        X-->>MAIN: return true
    end
```

### Wichtige Beobachtungen

| Schritt | Anmerkungen |
|---|---|
| `esp3d_log_init()` | Wird im **Konstruktor** von `ESP3DX` aufgerufen, vor `begin()`. Das serielle Log-Backend ist ab der allerersten Zeile aktiv. |
| `board_init()` | BSP-spezifisch. Initialisiert das Display-Panel, den Touch-Controller, den LVGL-Tick-Timer und alle board-spezifischen GPIOs. Siehe [Dokumentation der Board Support Packages](Board_Support_Packages.md). |
| NVS-Validierung | Wenn NVS beschädigt ist oder eine abweichende Version enthält, wird `ESP3DSettings::reset()` aufgerufen, um die Werkseinstellungen wiederherzustellen, bevor sonst etwas aus den Einstellungen gelesen wird. |
| `esp3dXValues.initialize()` | Wird immer ausgeführt, unabhängig vom Display-Feature-Flag. Netzwerk- und CNC-Code kann `set_value` / `get_value` auch in Builds ohne Benutzeroberfläche aufrufen. |
| `esp3dXui.begin()` | Gibt sofort zurück, nachdem `tft_ui_task` gestartet wurde. Die UI läuft unabhängig auf **Core 1**. Der aufrufende Task blockiert nur, wenn ein Update aussteht. |
| Update-Pfad | Wenn ein Update erkannt wird, wartet `begin()`, bis der Update-Bildschirm sichtbar ist (`waitFirstFrameRendered`), wendet das Update an und **gibt anschließend `false` zurück**. Das System startet neu. Der normale Boot-Pfad wird nie ausgeführt. |
| `esp3dXnetwork.begin()` | Startet `networkTask`, das den TCP/IP-Stack initialisiert (`esp_netif_init`) und je nach Build-Konfiguration WiFi oder Bluetooth startet. WiFi und Bluetooth schließen sich gegenseitig aus (Hardware-Bedingung). |

---

## Zusammenfassung der Feature-Gates

Das Verhalten des Einstiegspunkts ändert sich erheblich je nach den Compile-Zeit-Flags, die in `CMakeLists.txt` gesetzt werden:

```mermaid
graph TD
    FLAGS["CMake-Feature-Flags"]
    DISPLAY["ESP3D_DISPLAY_FEATURE\n→ UI-Task, Übersetzungen,\n  Bildschirm aktualisieren"]
    UPDATE["ESP3D_UPDATE_FEATURE\n→ SD-Update-Erkennung und\n  Anwendung vor dem normalen Booten"]
    WIFI["ESP3D_WIFI_FEATURE\n→ networkTask mit TCP/IP-Stack"]
    BT["ESP3D_BT_SERIAL_FEATURE /\nESP3D_BT_BLE_FEATURE\n→ networkTask mit Bluetooth\n(schließt WiFi wechselseitig aus)"]
    SD["ESP3D_SD_CARD_FEATURE\n→ SD-Dateisystem-Init, Update-Erkennung"]
    USB["ESP3D_USB_SERIAL_FEATURE\n→ USB-OTG-Host-Init/Deinit"]
    BUZZER["ESP3D_BUZZER_FEATURE\n→ Soundmodul (esp3d_sound)"]
    SENSOR["ESP3D_SENSOR_FEATURE\n→ sensor.begin()"]
    LUA["ESP3D_LUA_INTERPRETER_FEATURE\n→ lua_interpreter.begin()"]
    CAM["ESP3D_CAMERA_FEATURE\n→ camera.begin()"]

    FLAGS --> DISPLAY
    FLAGS --> UPDATE
    FLAGS --> WIFI
    FLAGS --> BT
    FLAGS --> SD
    FLAGS --> USB
    FLAGS --> BUZZER
    FLAGS --> SENSOR
    FLAGS --> LUA
    FLAGS --> CAM
```

Siehe `cmake/features.cmake` für Makro-Definitionen und `cmake/sanity_check.cmake` für Regeln zum gegenseitigen Ausschluss (z. B. WiFi + BT, Socket-Client + WebUI).

**Quellen in `main/CMakeLists.txt` (a14):**

- `TFT_UI_SERVICE` mit `UI_TIER` = `SMALL` kompiliert nur `display/small_ui` (in sich geschlossenes Dashboard der 1.47"-Boards, nichts aus dem Handbediengerät-UI); jedes andere Tier kompiliert das vollständige Handbediengerät-UI.
- `USB_CDC_DEVICE_SERVICE` fügt `modules/usb_cdc_device` hinzu (USB-CDC-Geräteclient, siehe [Communication_Transports.md](Communication_Transports.md)).
- `ESP3D_LOG_BACKEND` = 5 fügt `modules/log/usb_cdc` hinzu (siehe [logging_backends.md](logging_backends.md)).

---

## FreeRTOS-Task-Topologie nach dem Booten

Sobald `begin()` erfolgreich abgeschlossen ist, stabilisiert sich das System in der folgenden Task-Struktur:

```mermaid
graph LR
    subgraph "Kern 0"
        MAIN_TASK["Haupttask\n(app_main gibt zurück,\nTask wird gelöscht)"]
        NET_TASK["networkTask\n(ESP3DXNetwork)"]
        STREAM_TASK["streamTask\n(ESP3DXStream)"]
        SERIAL_TASK["esp3d_serial_rx_task\n(optional)"]
        USB_TASK["usb_lib_task\n(optional)"]
        CAM_TASK["Kamera-Task\n(optional)"]
    end

    subgraph "Kern 1"
        UI_TASK["tft_ui_task\n(LVGL-Handler)"]
    end

    subgraph Gemeinsamer Zustand
        VALUES_SYS["ESP3DValues\n(mutex-geschützt)"]
        SETTINGS_SYS["ESP3DSettings\n(NVS)"]
    end

    NET_TASK <--> VALUES_SYS
    STREAM_TASK <--> VALUES_SYS
    UI_TASK <--> VALUES_SYS
    NET_TASK <--> SETTINGS_SYS
    UI_TASK <--> SETTINGS_SYS
```

> ⚠️ **Kritische Einschränkung**: LVGL ist single-threaded und läuft ausschließlich auf **Core 1** innerhalb von `tft_ui_task`. Alle anderen Tasks dürfen niemals LVGL-APIs direkt aufrufen. Gemeinsame Daten werden über `ESP3DValues` ausgetauscht (observable, Mutex-geschützt). Siehe [Dokumentation zum UI-Framework und den Ansichten](UI_Framework_and_Screens.md) für das vollständige LVGL-Thread-Modell.

---

## Details zum Boot-Pfad beim Update

Wenn auf der SD-Karte ein Firmware- oder Ressourcen-Update erkannt wird, weicht die Boot-Sequenz vom normalen Betrieb ab:

```mermaid
flowchart TD
    A["begin() startet"] --> B[FS + SD-Init]
    B --> C{SD verfügbar?}
    C -- Nein --> D[Updateerkennung überspringen]
    C -- Ja --> E["UpdateService::detect()"]
    E --> F{Update gefunden?}
    F -- Nein --> D
    D --> G["esp3dXValues.initialize()"]
    G --> H["esp3dXui.begin()"]
    H --> I["esp3dXstream.begin()"]
    I --> J["esp3dXnetwork.begin()"]
    J --> K[return true - normaler Betrieb]

    F -- Ja --> L["esp3dXValues.initialize()"]
    L --> M["esp3dXui.begin()\nzeigt update_screen"]
    M --> N[waitFirstFrameRendered 3000ms]
    N --> O["UpdateService::begin()\nFirmware / Ressourcen / Konfiguration anwenden"]
    O --> P{Erfolgreich?}
    P -- Ja --> Q[waitUpdateCompletionRendered\n+ feste Verzögerung]
    P -- Nein --> Q
    Q --> R[Systemneustart]
    R --> A
```

---

## Verwandte Module

| Modul | Beziehung |
|---|---|
| [Core-Plattform & Infrastruktur](Core_Platform_and_Infrastructure.md) | Definiert `ESP3DX`, `ESP3DSettings`, `ESP3DValues`, `ESP3DCommands` und das beim Booten initialisierte Logging-System |
| [Board-Unterstützungspakete](Board_Support_Packages.md) | `board_init()` wird direkt in `begin()` aufgerufen — stellt für jedes Hardware-Ziel Anzeige, Touch und LVGL-Tick bereit |
| [UI-Framework & Ansichten](UI_Framework_and_Screens.md) | `ESP3DXUi::begin()` startet den LVGL-Task; der Einstiegspunkt startet den Update-Ablauf erst nach `waitFirstFrameRendered` |
| [CNC-Firmware-Integration](CNC_Firmware_Integration.md) | `ESP3DXStream::begin()` startet den GCode-Pipeline-Task nach der Update-Prüfung |
| [Netzwerk & Web-Dienste](Network_and_Web_Services.md) | `ESP3DXNetwork::begin()` startet den Netzwerk-Task (WiFi oder Bluetooth, build-exklusiv) |
| [Speicher & Konfiguration](Storage_and_Configuration.md) | Flash- und SD-Dateisysteme werden früh in `begin()` initialisiert – vor allen Diensten, die Dateien lesen |
| [Hardware-Peripherie-Treiber](Hardware_Peripheral_Drivers.md) | Low-Level-Treiber, die von `board_init()` für Anzeige, Touch, Encoder und Buzzer verwendet werden |
