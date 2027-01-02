---
title: "BSP USB-Seriell-Modul"
---

# BSP USB-Seriell-Modul

Das Modul `bsp_usb_serial` stellt den USB-OTG-Host-Treiber auf niedriger Ebene für die USB-serielle Kommunikation in der Firmware des Pibot CNC Pendant bereit. Es läuft auf der integrierten USB-OTG-Peripherie des ESP32-S3, initialisiert den USB-Host-Stack, verwaltet eine eigene FreeRTOS-Event-Task und registriert eine Reihe von Virtual-COM-Port-(VCP)-Treibern, die die gängigsten Chipsätze für USB-serielle Adapter abdecken, wie sie auf CNC-Steuerungen und deren Zubehör zu finden sind.

Dieses Modul liegt am Ende des USB-seriellen Transport-Stacks. Die obere Schicht — `ESP3DUsbSerialClient` (siehe [serial_transports.md](Communication_Transports.md)) — baut auf diesem Treiber auf, um den vollständigen Verbindungslebenszyklus, die RX/TX-Pufferung, die Aushandlung der Baudrate und die GCode-Host-Integration zu implementieren.

---

## Architekturübersicht

```mermaid
graph TB
    subgraph HAL["Hardware-Abstraktionsschicht (bsp_usb_serial)"]
        direction TB
        PHY["USB-OTG-PHY\n(intern, Host-Modus)"]
        HOST["ESP-IDF-USB-Host-Bibliothek\nusb_host_install / usb_host_uninstall"]
        TASK["usb_lib_task\n(FreeRTOS - usb_lib)"]
        CDC["CDC-ACM-Host-Treiber\ncdc_acm_host_install"]
        VCP_SVC["VCP-Dienst\nesp_usb::VCP"]

        subgraph BUILTIN["Integrierte VCP-Treiber (ESP-IDF)"]
            FT["FT23x (FTDI)"]
            CP["CP210x (Silicon Labs)"]
            CH34["CH34x (WCH)"]
        end

        subgraph CUSTOM["Benutzerdefinierte VCP-Treiber (Projekt)"]
            PL["PL2303 (Prolific)"]
            CH91["CH9102 (WCH)"]
            STM["STM32 VCP\n(STMicroelectronics)"]
        end

        PHY --> HOST
        HOST --> TASK
        HOST --> CDC
        CDC --> VCP_SVC
        VCP_SVC --> BUILTIN
        VCP_SVC --> CUSTOM
    end

    subgraph APP["Anwendungsschicht"]
        USB_CLIENT["ESP3DUsbSerialClient\n(serial_transports)"]
    end

    CUSTOM --> USB_CLIENT
    BUILTIN --> USB_CLIENT
    USB_CLIENT -->|"connectDevice() / VCP::open()"| VCP_SVC
```

## Modulkomponenten

### Dateizuordnung

| Datei | Rolle |
|------|------|
| `hardware/drivers_usb_otg/usb_serial/usb_serial.cpp` | Host-Init/Deinit, USB-Lib-Task, Registrierung des VCP-Treibers |
| `hardware/drivers_usb_otg/usb_serial/ch9102/usb_host_ch9102_vcp.c` | Benutzerdefinierter VCP-Treiber — WCH CH9102(F/X) |
| `hardware/drivers_usb_otg/usb_serial/pl2303/usb_host_pl2303_vcp.c` | Benutzerdefinierter VCP-Treiber — Prolific PL2303 |
| `hardware/drivers_usb_otg/usb_serial/stm32/usb_host_stm32_vcp.c` | Benutzerdefinierter VCP-Treiber — STM32 nativer USB-VCP |

---

## Kernfunktionen

### `usb_serial.cpp` — Host-Lebenszyklus

#### `usb_serial_init()`

Initialisiert den internen USB-OTG-PHY im Host-Modus und installiert anschließend die USB-Host-Bibliothek von ESP-IDF.

```
usb_new_phy()          — USB_PHY_CTRL_OTG, USB_PHY_TARGET_INT, USB_OTG_MODE_HOST
usb_host_install()     — skip_phy_setup=true, ESP_INTR_FLAG_LEVEL1
```

Muss vor `usb_serial_create_task()` aufgerufen werden. Gibt `ESP_FAIL` zurück, wenn der Host nicht installiert werden kann.

#### `usb_serial_create_task()`

Erstellt den FreeRTOS-Task `usb_lib` und führt das vollständige Hochfahren des CDC+VCP-Stacks durch:

1. Bindet den `usb_lib_task` an den konfigurierten Kern mit `ESP3D_USB_LIB_TASK_PRIORITY` / `ESP3D_USB_LIB_TASK_SIZE`.
2. Ruft `cdc_acm_host_install(NULL)` auf.
3. Registriert alle sechs VCP-Treiber (siehe [VCP-Treiber-Registrierung](#registrierung-des-vcp-treibers) unten).

Gibt `ESP_FAIL` zurück, wenn der Task nicht erstellt werden kann oder die Installation von CDC-ACM fehlschlägt.

#### `usb_lib_task(void *arg)`

Dauerhafter FreeRTOS-Task (läuft auf `ESP3D_USB_LIB_TASK_CORE`). Ruft `usb_host_lib_handle_events()` in einer blockierenden Schleife auf — eingebettet in `try/catch`, um unerwartete Ausnahmen aufzufangen, die beim Trennen des Geräts auftreten können. Reagiert auf zwei Event-Flags:

| Flag | Aktion |
|------|--------|
| `USB_HOST_LIB_EVENT_FLAGS_NO_CLIENTS` | Ruft `usb_host_device_free_all()` auf |
| `USB_HOST_LIB_EVENT_FLAGS_ALL_FREE` | Protokolliert, fährt fort (unterstützt erneutes Verbinden) |

#### `usb_serial_deinit()`

Fährt den Stack in umgekehrter Reihenfolge herunter:

```
usb_serial_delete_task()   →  cdc_acm_host_uninstall / vTaskDelete
usb_host_device_free_all()
usb_host_uninstall()
usb_del_phy()
```

> **Hinweis:** `usb_host_uninstall()` gibt `ESP_ERR_INVALID_STATE` zurück, wenn ein Gerät noch verbunden ist; der Fehler wird protokolliert, die Deinitialisierung wird aber fortgesetzt.

#### `usb_serial_delete_task()`

Versucht zuerst `cdc_acm_host_uninstall()`. Schlägt dies fehl, wird der Task-Handle erzwungen gelöscht und `ESP_OK` zurückgegeben, damit der Aufrufer das Abbauen trotzdem fortsetzen kann.

---

### Registrierung des VCP-Treibers

Alle sechs Treiber werden während `usb_serial_create_task()` über das Template `esp_usb::VCP::register_driver<T>()` registriert:

```mermaid
graph LR
    REG["VCP Service\nesp_usb::VCP"]
    REG --> FT["FT23x - FTDI\n(in ESP-IDF enthalten)"]
    REG --> CP["CP210x - Silicon Labs\n(in ESP-IDF enthalten)"]
    REG --> CH34["CH34x - WCH\n(in ESP-IDF enthalten)"]
    REG --> PL["PL2303 - Prolific\n(projekteigen)"]
    REG --> CH91["CH9102 - WCH\n(projekteigen)"]
    REG --> STM["STM32VCP - STMicroelectronics\n(projekteigen)"]
```

Wenn `VCP::open()` von der höheren Schicht aufgerufen wird, prüft der Dienst die registrierten Treiber der Reihe nach und wählt den ersten aus, dessen VID/PID zum angeschlossenen Gerät passt. Benutzerdefinierte Treiber hängen ihre eigenen Callbacks `line_coding_set` / `set_control_line_state` (und optional `line_coding_get`) beim Öffnen direkt in die Funktionstabelle der Schnittstelle `cdc_acm_dev_hdl_t` ein.

---

## Details zu benutzerdefinierten VCP-Treibern

### CH9102 (`usb_host_ch9102_vcp.c`)

Adressiert die Chipsätze WCH CH9102F und CH9102X (VID `0x1A86`). Diese Chips verwenden eine herstellerspezifische Register-Schnittstelle (`CMD_WRITE = 0x9A`) anstelle standardmäßiger CDC-Klassenanfragen.

#### Unterstützte PIDs (Reihenfolge der automatischen Erkennung)

| PID | Variante |
|-----|---------|
| `CH9102F_PID` | CH9102F |
| `CH9102X_PID` | CH9102X |

#### Algorithmus für die Baudrate

Ein 16-Bit-Registerwert wird aus einer benutzerdefinierten Formel für den Taktteiler berechnet. Die Taktquelle wird in Bereichen ausgewählt:

| Baudbereich | Taktquelle | Teiler-Byte `b` |
|---|---|---|
| > 23 529 bps | 6 000 000 | 3 |
| > 2 941 bps | 750 000 | 2 |
| > 367 bps | 93 750 | 1 |
| ≤ 367 bps | 11 719 | 0 |

Sonderfälle: 921 600 bps → `(0xF3, 7)` und 307 200 bps → `(0xD9, 7)`.

Der resultierende Wert wird in das Register `0x1312` mit gesetztem Bit 7 geschrieben: `wValue = (factor << 8) | divisor | 0x80`.

#### Register für die Leitungssteuerung (LCR — `0x2518`)

| Bitfeld | Bedeutung |
|---|---|
| `0x80` | RX aktivieren |
| `0x40` | TX aktivieren |
| `0x20` | Auswahl der Mark/Space-Parität |
| `0x10` | Gerade Parität |
| `0x08` | Parität aktivieren |
| `0x04` | 2 Stopbits |
| `0x03/02/01/00` | 8/7/6/5 Datenbits |

#### Modemsteuerung (`CMD_MODEM_OUT = 0xA4`)

DTR → Bit 5 (`0x20`), RTS → Bit 6 (`0x40`). Beide Signale werden in einer einzigen Herstelleranfrage geschrieben.

---

### PL2303 (`usb_host_pl2303_vcp.c`)

Adressiert Prolific PL2303 und Varianten (VID `0x067B`).

#### Unterstützte PIDs (Reihenfolge der automatischen Erkennung)

| PID-Konstante | Variante |
|---|---|
| `PL2303_PID` | Standard |
| `PL2303_PID_HXD` | HXD-Variante |
| `PL2303_PID_RSAQ2` | RSAQ2 |
| `PL2303_PID_DCU11` | DCU11 |

#### Baudrate

Die Baudrate wird auf die Felder `wValue` (obere 16 Bit) und `wIndex` (untere 16 Bit) einer Herstelleranfrage `SET_LINE_CTL (0x20)` aufgeteilt, entsprechend dem Protokoll des PL2303-HX-Linux-Treibers.

#### Leitungssteuerung

Alle Leitungsparameter (Datenbits, Parität, Stopbits) werden in einen 16-Bit-Wert kodiert und über eine zweite `SET_LINE_CTL`-Anfrage geschrieben:

| Parameter | Kodierung |
|---|---|
| Datenbits | 5→`0x00`, 6→`0x01`, 7→`0x02`, 8→`0x03` |
| Parität | Keine/Ungerade/Gerade/Mark/Space → `0x00/0x08/0x18/0x28/0x38` |
| Stopbits | 1→`0x00`, 2→`0x04` |

#### Modemsteuerung

DTR und RTS werden mit separaten Herstelleranfragen gesetzt bzw. aufgehoben:

| Signal | Setzanfrage | Löschanfrage |
|---|---|---|
| DTR | `0x12` | `0x11` |
| RTS | `0x14` | `0x13` |

---

### STM32 VCP (`usb_host_stm32_vcp.c`)

Adressiert STM32-Mikrocontroller, die als USB-VCP konfiguriert sind (VID `0x0483`). Anders als die Chips von WCH und Prolific implementiert die STM32-Firmware standardmäßige CDC-Klassenanfragen — es sind keine Herstellerbefehle erforderlich.

#### Unterstützte PIDs (Reihenfolge der automatischen Erkennung)

| PID-Konstante | Board |
|---|---|
| `STM32F4_DISCOVERY_PID` | STM32F4 Discovery |
| `STM32F1_BLUEPILL_PID` | STM32F1 Blue Pill |
| `STM32G0_NUCLEO_PID` | STM32G0 Nucleo |
| `STM32H7_NUCLEO_PID` | STM32H7 Nucleo |
| `STM32L4_NUCLEO_PID` | STM32L4 Nucleo |

#### Verwendete CDC-Klassenanfragen

| Funktion | CDC-Anfrage | Richtung |
|---|---|---|
| `stm32_line_coding_set` | `SET_LINE_CODING` | Klasse, Schnittstelle OUT |
| `stm32_line_coding_get` | `GET_LINE_CODING` | Klasse, Schnittstelle IN |
| `stm32_set_control_line_state` | `SET_CONTROL_LINE_STATE` | Bitmap: DTR=Bit0, RTS=Bit1 |

STM32VCP ist der einzige Treiber in diesem Modul, der zusätzlich `line_coding_get` bereitstellt.

---

## Übersicht der unterstützten Geräte

| Chipsatz | Hersteller | VID | Treiberquelle | Hinweise |
|---|---|---|---|---|
| FT23x | FTDI | `0x0403` | In ESP-IDF integriert | Gängige USB-UART-Bridge |
| CP210x | Silicon Labs | `0x10C4` | In ESP-IDF integriert | Sehr verbreitet auf Entwicklungsboards |
| CH34x | WCH | `0x1A86` | In ESP-IDF integriert | Serie CH340/CH341 |
| PL2303 | Prolific | `0x067B` | Projekteigen | PL2303, HXD, RSAQ2, DCU11 |
| CH9102F/X | WCH | `0x1A86` | Projekteigen | Neuere WCH-Bridge |
| STM32 VCP | STMicroelectronics | `0x0483` | Projekteigen | Boards F1/F4/G0/H7/L4 |

---

## Sequenz für Initialisierung und Abbau

```mermaid
sequenceDiagram
    participant App as ESP3DUsbSerialClient<br/>(Anwendungsschicht)
    participant Init as usb_serial.cpp
    participant PHY as USB OTG PHY
    participant Host as USB-Host-Bibliothek
    participant Task as usb_lib_task
    participant CDC as CDC-ACM-Treiber
    participant VCP as VCP-Dienst

    App->>Init: usb_serial_init()
    Init->>PHY: usb_new_phy() - Host-Modus
    Init->>Host: usb_host_install()
    Init-->>App: ESP_OK

    App->>Init: usb_serial_create_task()
    Init->>Task: xTaskCreatePinnedToCore(usb_lib_task)
    Init->>CDC: cdc_acm_host_install()
    Init->>VCP: registrieren FT23x, CP210x, CH34x
    Init->>VCP: registrieren PL2303, CH9102, STM32VCP
    Init-->>App: ESP_OK

    loop USB-Ereignisschleife
        Task->>Host: usb_host_lib_handle_events()
        Host-->>Task: event_flags
        alt NO_CLIENTS
            Task->>Host: usb_host_device_free_all()
        else ALL_FREE
            Task->>Task: protokollieren und fortfahren (Unterstützung für die Wiederverbindung)
        end
    end

    App->>Init: usb_serial_deinit()
    Init->>CDC: cdc_acm_host_uninstall()
    Init->>Task: vTaskDelete(usb_serial_xHandle)
    Init->>Host: usb_host_device_free_all()
    Init->>Host: usb_host_uninstall()
    Init->>PHY: usb_del_phy()
```

---

## Ablauf der Geräteverbindung

```mermaid
sequenceDiagram
    participant Conn as Verbindungs-Task<br/>(esp3d_usb_serial_connection_task)
    participant Client as ESP3DUsbSerialClient
    participant VCP as VCP-Dienst
    participant Driver as Zugeordneter VCP-Treiber<br/>(CH9102 / PL2303 / STM32 / …)
    participant CDC as CDC-ACM-Host

    Conn->>Client: connectDevice()
    Client->>VCP: VCP::open(pid, interface, config)
    VCP->>Driver: xxx_vcp_open(pid, interface, config)
    Driver->>CDC: cdc_acm_host_open(VID, PID, ...)
    CDC-->>Driver: cdc_hdl
    Driver->>Driver: Callbacks von intf_func einhängen\n(line_coding_set, set_control_line_state)
    Driver-->>VCP: ESP_OK + cdc_hdl
    VCP-->>Client: CdcAcmDevice-Handle

    Client->>Driver: line_coding_set() - Baudrate / Format
    Client->>Driver: set_control_line_state() - DTR / RTS

    loop RX-Daten
        CDC-->>Client: rx_callback(data, len)
        Client->>Client: handle_rx() → an RX-Warteschlange übergeben
    end

    alt Ereignis für getrenntes Gerät
        CDC-->>Client: handle_event(DEVICE_DISCONNECTED)
        Client->>Client: setConnected(false)\n_disconnect_pending = true
    end
```

---

## Abhängigkeiten

```mermaid
graph TD
    subgraph This["bsp_usb_serial"]
        usb_serial["usb_serial.cpp"]
        ch9102["ch9102/\nusb_host_ch9102_vcp.c"]
        pl2303["pl2303/\nusb_host_pl2303_vcp.c"]
        stm32["stm32/\nusb_host_stm32_vcp.c"]
    end

    subgraph IDF["ESP-IDF-Komponenten"]
        usb_host_lib["usb/usb_host.h"]
        cdc_acm["usb/cdc_acm_host.h"]
        usb_phy["esp_private/usb_phy.h"]
        cdc_common["esp_private/cdc_host_common.h"]
        usb_types["usb/usb_types_ch9.h"]
        vcp_idf["usb/vcp.hpp\nvcp_ch34x / vcp_cp210x / vcp_ftdi"]
    end

    subgraph App["Anwendungsschicht"]
        usb_client["ESP3DUsbSerialClient\nserial_transports"]
    end

    subgraph Log["Protokollierung"]
        esp3d_log["esp3d_log\nKernplattform"]
    end

    usb_serial --> usb_host_lib
    usb_serial --> cdc_acm
    usb_serial --> usb_phy
    usb_serial --> vcp_idf
    usb_serial --> ch9102
    usb_serial --> pl2303
    usb_serial --> stm32
    ch9102 --> cdc_acm
    ch9102 --> cdc_common
    ch9102 --> usb_types
    pl2303 --> cdc_acm
    pl2303 --> cdc_common
    pl2303 --> usb_types
    stm32 --> cdc_acm
    stm32 --> cdc_common
    stm32 --> usb_types
    usb_serial --> Log
    App --> usb_serial
```

### Externe Abhängigkeiten

| Abhängigkeit | Quelle | Zweck |
|---|---|---|
| `usb/usb_host.h` | ESP-IDF | USB-Host-Bibliothek (Installation, Event-Loop, Geräteverwaltung) |
| `usb/cdc_acm_host.h` | ESP-IDF | Host-Treiber der CDC-ACM-Klasse |
| `esp_private/usb_phy.h` | ESP-IDF | Interne Steuerung des USB-OTG-PHY |
| `esp_private/cdc_host_common.h` | ESP-IDF | Interne von `cdc_acm_dev_hdl_t` zum Einhängen von `intf_func` |
| `usb/vcp.hpp` + Chip-Header | ESP-IDF | VCP-Abstraktion + eingebaute FT23x, CP210x, CH34x |
| `freertos/task.h` | ESP-IDF | Task erstellen, binden, löschen |
| `esp3d_log` | Core Platform | Strukturiertes Logging (siehe [logging.md](esp3d_log.md)) |

---

## Zusammenfassung des FreeRTOS-Tasks

| Taskname | Funktion | Stack | Priorität | Kern |
|---|---|---|---|---|
| `usb_lib` | `usb_lib_task` | `ESP3D_USB_LIB_TASK_SIZE` | `ESP3D_USB_LIB_TASK_PRIORITY` | `ESP3D_USB_LIB_TASK_CORE` |

Die Task-Konstanten sind in `usb_serial_def.h` definiert. Der Task läuft über die gesamte Lebensdauer des seriellen USB-Dienstes und darf nicht verhungern, da er alle USB-Host-Events antreibt, einschließlich der Geräteenumerierung und der Geräteabtrennung.

---

## Design-Hinweise

### Fehlerbehandlung in `usb_lib_task`

Der Aufruf von `usb_host_lib_handle_events()` ist in `try/catch(...)` eingebettet. Das ist absichtlich: ein bekanntes ESP-IDF-Problem kann bei Events des heißen Entfernens von Geräten unbegründete C++-Ausnahmen erzeugen. Ihr Abfangen verhindert, dass der Task abstürzt, und erhält die Fähigkeit zum Wiederaufbau der Verbindung.

### Verschobene Trennung

`ESP3DUsbSerialClient::handle_event()` zerstört das `CdcAcmDevice` nicht direkt, wenn `CDC_ACM_HOST_DEVICE_DISCONNECTED` ausgelöst wird (dieses Event kommt aus dem Kontext des USB-Host-Tasks). Stattdessen setzt es `_connected = false` und `_disconnect_pending = true`. Die eigentliche Zerstörung des Geräts wird an `handle()` oder `end()` verschoben, die den TX-Mutex besitzen und das Objekt gefahrlos freigeben können, ohne mit dem blockierenden Pfad `tx_blocking()` in Konflikt zu geraten.

### PHY-Eigentümerschaft

`usb_serial_init()` übernimmt über `usb_new_phy()` die exklusive Eigentümerschaft am internen USB-OTG-PHY und übergibt `skip_phy_setup = true` an `usb_host_install()`, um zu verhindern, dass die Host-Bibliothek das PHY neu konfiguriert. Der Handle wird in der modulinternen statischen Variable `phy_hdl` gespeichert und nur in `usb_serial_deinit()` freigegeben.

### Muster für benutzerdefinierte Treiber-Hooks

Alle drei projektspezifischen Treiber folgen demselben Integrationsschema:

1. Öffnen des CDC-ACM-Geräts über `cdc_acm_host_open()` mit dem spezifischen VID und PID des Chips.
2. Abrufen des rohen `cdc_acm_dev_hdl_t`.
3. Überschreiben von `intf_func.line_coding_set` und `intf_func.set_control_line_state` (und `line_coding_get` für STM32) durch chip-spezifische Implementierungen.

Das bedeutet, dass die öffentlichen Aufrufe `cdc_acm_host_line_coding_set()` und `cdc_acm_host_set_control_line_state()` der CDC-ACM-Host-Schicht transparen an das richtige Chipprotokoll weitergeleitet werden, ohne dass Änderungen in der höheren Schicht nötig sind.

---

## Verwandte Dokumentation

- [serial_transports.md](Communication_Transports.md) — `ESP3DUsbSerialClient`: der USB-serielle Client auf Anwendungsebene, der diesen Treiber verwendet
- [bsp.md](bsp.md) — Vollständige Übersicht des BSP-Moduls und der Schwester-Treibermodule
- [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) — Board-Initialisierungssequenz, die bestimmt, welcher Transport aktiv ist
- [logging.md](esp3d_log.md) — Makro-Referenz zu `esp3d_log` / `esp3d_log_e`
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — Verbindungslebenszyklus und Statuscodes transportübergreifend
