---
title: "USB-Seriell-Modul"
---

# USB-Seriell-Modul

Das Modul `usb_serial` stellt serielle USB-OTG-Kommunikation im Host-Modus auf niedriger Ebene für die Pibot CNC Pendant Firmware bereit. Es initialisiert den in den ESP32-S3 integrierten USB-OTG-Peripheriecontroller im Host-Modus, installiert die ESP-IDF USB-Host-Bibliothek und den CDC-ACM-Host-Treiber und registriert eine Reihe von Treibern für Virtual COM Port (VCP)-Chips, die zusammen die gängigsten USB-zu-seriell-Adapter auf CNC-Controller-Boards abdecken. Es ist in `hardware/drivers_usb_otg/usb_serial/` implementiert und wird von der anwendungsschichtigen [`ESP3DUsbSerialClient`](Communication_Transports.md) verwendet, die die Pufferung, die Wiederverbindung und die Einbindung in die GCode-Pipeline übernimmt.

---

## Zweck und Umfang des Moduls

| Aspekt | Eigentümer |
|---|---|
| Initialisierung der USB-PHY (Host-Modus) | Dieses Modul |
| Lebenszyklus der USB-Host-Bibliothek | Dieses Modul |
| Installation des CDC-ACM-Host-Treibers | Dieses Modul |
| Registrierung der VCP-Treiber (6 Chipsätze) | Dieses Modul |
| USB-Host-Event-Loop (`usb_lib_task`) | Dieses Modul |
| Öffnen des Geräts / Baudrate / Verhandlung der Steuerleitungen | Dieses Modul (VCP-Treiber) |
| Verbindungs-Polling, RX-Pufferung, GCode-Pipeline | [`ESP3DUsbSerialClient`](Communication_Transports.md) |
| Board-weite Pinbelegung und BSP-Integration | [`bsp_usb_serial`](bsp_usb_serial.md) |

---

## Architekturübersicht

```mermaid
graph TB
    subgraph AppLayer["Anwendungsschicht"]
        USC["ESP3DUsbSerialClient\nmain/modules/usb_serial/"]
    end

    subgraph HWDriver["USB-serieller Hardware-Treiber (dieses Modul)\nhardware/drivers_usb_otg/usb_serial/"]
        direction TB
        INIT["usb_serial_init()\nusb_serial_create_task()\nusb_serial_deinit()"]
        TASK["usb_lib_task()\nFreeRTOS - Ereignisschleife des USB-Hosts"]
        CDC["CDC-ACM-Host-Treiber\ncdc_acm_host_install()"]
        VCPSVC["VCP-Dienst\nesp_usb::VCP"]

        subgraph BUILTIN["Integrierte VCP-Treiber (ESP-IDF)"]
            FT["FT23x\n(FTDI)"]
            CP["CP210x\n(Silicon Labs)"]
            CH34["CH34x\n(WCH)"]
        end

        subgraph CUSTOM["Benutzerdefinierte VCP-Treiber (Projekt)"]
            PL["PL2303\n(Prolific)\npl2303/"]
            CH91["CH9102\n(WCH)\nch9102/"]
            STM["STM32 VCP\n(STMicroelectronics)\nstm32/"]
        end

        INIT --> TASK
        INIT --> CDC
        CDC --> VCPSVC
        VCPSVC --> BUILTIN
        VCPSVC --> CUSTOM
    end

    subgraph ESPIDF["ESP-IDF-USB-Stack"]
        PHY["USB-OTG-PHY\n(intern, Host-Modus)"]
        HOSTLIB["usb_host-Bibliothek"]
    end

    INIT --> PHY
    INIT --> HOSTLIB
    HOSTLIB --> TASK
    AppLayer -->|"usb_serial_init/create_task\nVCP::open()"| HWDriver
```

---

## Verzeichnisstruktur

```
hardware/drivers_usb_otg/usb_serial/
├── usb_serial.cpp          ← PHY init, host library install, task creation, VCP registration
├── usb_serial.h            ← Public C API declarations
├── usb_serial_def.h        ← Task stack / priority / core constants
├── ch9102/
│   ├── usb_host_ch9102_vcp.c   ← CH9102 VCP driver (baud algorithm, LCR, modem control)
│   ├── vcp_ch9102.hpp          ← C++ VCP wrapper (auto-detect + open)
│   └── vcp_ch9102.h            ← VID/PID constants
├── pl2303/
│   ├── usb_host_pl2303_vcp.c   ← PL2303 VCP driver
│   ├── vcp_pl2303.hpp
│   └── vcp_pl2303.h
└── stm32/
    ├── usb_host_stm32_vcp.c    ← STM32 native USB CDC driver
    ├── vcp_stm32.hpp
    └── vcp_stm32.h
```

> FT23x, CP210x und CH34x werden von den integrierten VCP-Treibern der ESP-IDF-Komponente `usb_host` behandelt. Für diese Chipsätze ist keine eigene `.c`-Datei erforderlich.

---

## Zusammenhang der Komponenten

```mermaid
graph LR
    subgraph BSP["Hardware-Abstraktionsschicht"]
        BSP_USB["bsp_usb_serial\n(BSP-Komponentengruppe)"]
    end

    subgraph MOD["usb_serial-Modul"]
        CORE["usb_serial.cpp\n(Init / Task / Registrierung)"]
        CH9102["ch9102/\nusb_host_ch9102_vcp.c"]
        PL2303["pl2303/\nusb_host_pl2303_vcp.c"]
        STM32["stm32/\nusb_host_stm32_vcp.c"]
    end

    subgraph TRANS["Kommunikationstransporte"]
        CLIENT["ESP3DUsbSerialClient\nmain/modules/usb_serial/"]
    end

    subgraph GCODE["CNC-Protokoll & GCode-Engine"]
        HOST["ESP3DGCodeHostService"]
    end

    BSP_USB --> MOD
    CORE --> CH9102
    CORE --> PL2303
    CORE --> STM32
    CLIENT --> CORE
    CLIENT --> HOST
```

---

## Kernfunktionen

### `usb_serial_init()`

Initialisiert den USB-Host-Stack. Muss einmal aufgerufen werden, bevor ein VCP-Gerät geöffnet werden kann.

```c
esp_err_t usb_serial_init();
```

Interne Sequenz:
```
usb_new_phy()         ← USB_PHY_CTRL_OTG / USB_PHY_TARGET_INT / USB_OTG_MODE_HOST / speed auto
usb_host_install()    ← skip_phy_setup=true, ESP_INTR_FLAG_LEVEL1, no enum filter
```

Der PHY-Handle wird in der modulinternen statischen Variable `phy_hdl` gespeichert; `skip_phy_setup = true` verhindert, dass die Host-Bibliothek den bereits initialisierten PHY neu konfiguriert.

---

### `usb_serial_create_task()`

Erstellt die FreeRTOS-Task `usb_lib` und schließt den Aufbau des Stacks ab.

```c
esp_err_t usb_serial_create_task();
```

Ausgeführte Schritte:
1. `xTaskCreatePinnedToCore(usb_lib_task, "usb_lib", ...)` — gebunden an `ESP3D_USB_LIB_TASK_CORE`
2. `cdc_acm_host_install(NULL)`
3. Sechs Aufrufe von `VCP::register_driver<T>()` (in der Reihenfolge: FT23x, CP210x, CH34x, PL2303, CH9102, STM32VCP)

Gibt `ESP_FAIL` zurück, wenn der Task nicht erstellt werden kann oder die CDC-ACM-Installation fehlschlägt.

---

### `usb_lib_task(void *arg)`

Dauerhafter FreeRTOS-Task. Blockiert auf `usb_host_lib_handle_events(portMAX_DELAY, &event_flags)` und reagiert auf Bibliotheksereignisse:

| Ereignis-Flag | Aktion |
|---|---|
| `USB_HOST_LIB_EVENT_FLAGS_NO_CLIENTS` | Ruft `usb_host_device_free_all()` auf, um den Gerätespeicher freizugeben, wenn kein Client einen offenen Handle hält |
| `USB_HOST_LIB_EVENT_FLAGS_ALL_FREE` | Protokolliert das Ereignis; setzt die Schleife fort, um erneutes Anschließen ohne Neustart zu unterstützen |

Der Aufruf von `usb_host_lib_handle_events()` ist in einen `try/catch(...)`-Block eingebettet, um unvorhergesehene C++-Ausnahmen zu absorbieren, die der IDF-USB-Stack bei bestimmten Race Conditions beim Abziehen des Geräts erzeugt. Das Abfangen der Ausnahme verhindert, dass der Task abstürzt, und erhält die Fähigkeit zum erneuten Verbinden.

---

### `usb_serial_deinit()`

Baut den gesamten USB-Stack in umgekehrter Reihenfolge ab:

```c
esp_err_t usb_serial_deinit();
```

```
usb_serial_delete_task()    → cdc_acm_host_uninstall() then vTaskDelete
usb_host_device_free_all()
usb_host_uninstall()        ← may return ESP_ERR_INVALID_STATE if device still connected (logged, not fatal)
usb_del_phy(phy_hdl)
phy_hdl = NULL
```

### `usb_serial_delete_task()`

Versucht zuerst `cdc_acm_host_uninstall()`. Schlägt dies fehl (z. B. weil das Gerät noch aktiv ist), wird der Task-Handle erzwungen gelöscht und `ESP_OK` zurückgegeben, damit der Aufrufer den Abbau fortsetzen kann.

---

## Initialisierungsablauf

```mermaid
sequenceDiagram
    participant App as ESP3DUsbSerialClient
    participant Mod as usb_serial.cpp
    participant PHY as USB OTG PHY
    participant Host as USB-Host-Bibliothek
    participant CDC as CDC-ACM-Treiber
    participant VCP as VCP-Dienst

    App->>Mod: usb_serial_init()
    Mod->>PHY: usb_new_phy() [Host-Modus]
    Mod->>Host: usb_host_install()
    Mod-->>App: ESP_OK

    App->>Mod: usb_serial_create_task()
    Mod->>Host: xTaskCreatePinnedToCore(usb_lib_task)
    Mod->>CDC: cdc_acm_host_install()
    Mod->>VCP: register_driver<FT23x, CP210x, CH34x>()
    Mod->>VCP: register_driver<PL2303, CH9102, STM32VCP>()
    Mod-->>App: ESP_OK

    loop USB-Host-Ereignisschleife (usb_lib_task)
        Host-->>Mod: event_flags
        alt KEINE CLIENTS
            Mod->>Host: usb_host_device_free_all()
        else ALLE FREI
            Mod->>Mod: protokollieren und fortfahren
        end
    end
```

---

## VCP-Treiberschnittstelle

Jeder VCP-Treiber bindet sich in das CDC-ACM-Framework ein, indem er nach dem erfolgreichen Aufruf von `cdc_acm_host_open()` drei Funktionszeiger im Handle `cdc_acm_dev_hdl_t` überschreibt:

```c
cdc_hdl->intf_func.line_coding_set        = <driver>_line_coding_set;
cdc_hdl->intf_func.set_control_line_state = <driver>_set_control_line_state;
cdc_hdl->intf_func.line_coding_get        = <driver>_line_coding_get; // STM32 only
```

Durch dieses Hook-Muster werden die Aufrufe der höheren Schicht an `cdc_acm_host_line_coding_set()` und `cdc_acm_host_set_control_line_state()` transparenzt an das richtige chipspezifische Protokoll weitergeleitet, ohne dass Änderungen an `ESP3DUsbSerialClient` erforderlich sind.

### VCP-Öffnungsablauf (gängiges Muster)

```mermaid
flowchart TD
    OPEN["xxx_vcp_open(pid, iface_idx, dev_config, &hdl)"]
    AUTO{"pid == PID_AUTO?"}
    LOOP["Iterate supported_pids[]\ncall cdc_acm_host_open() for each"]
    DIRECT["cdc_acm_host_open(VID, pid, ...)"]
    OK{"ESP_OK?"}
    HOOK["Write intf_func callbacks:\nline_coding_set\nset_control_line_state\n[line_coding_get - STM32 only]"]
    RET_OK["ESP_OK + Handle zurückgeben"]
    RET_FAIL["ESP_ERR_NOT_FOUND zurückgeben"]

    OPEN --> AUTO
    AUTO -->|ja| LOOP
    AUTO -->|nein| DIRECT
    LOOP --> OK
    DIRECT --> OK
    OK -->|ja| HOOK --> RET_OK
    OK -->|nein - alle PIDs erschöpft| RET_FAIL
```

## Benutzerdefinierte VCP-Treiber

### CH9102 (WCH CH9102F / CH9102X)

**Datei:** `ch9102/usb_host_ch9102_vcp.c`  
**VID:** `0x1A86` | **Auto-Probe-PIDs:** `CH9102F_PID`, `CH9102X_PID`

Verwendet herstellerspezifische Requests (`CMD_WRITE = 0x9A`) an eine Registerschnittstelle — keine Standard-CDC-Class-Requests.

#### Kodierung der Baudrate

Ein Takt-Vorteiler `b` wird je nach Baudrate-Band gewählt, danach wird ein 8-Bit-Faktor `a` mit Rundung auf die nächste ganze Zahl berechnet:

| Baudbereich | Taktquelle | Vorteiler `b` |
|---|---|---|
| > 23 529 bps | 6 000 000 Hz | 3 |
| > 2 941 bps | 750 000 Hz | 2 |
| > 367 bps | 93 750 Hz | 1 |
| ≤ 367 bps | 11 719 Hz | 0 |

Zwei fest einprogrammierte Sonderfälle: `921 600 bps → (0xF3, 7)`, `307 200 bps → (0xD9, 7)`.

Das Ergebnis wird über einen Vendor-Request `CH9102_CMD_WRITE` als `(factor << 8) | divisor | 0x80` in das Register `0x1312` geschrieben.

#### Line-Control-Register (`0x2518`)

| Bit(s) | Bedeutung |
|---|---|
| `0x80` | RX aktivieren |
| `0x40` | TX aktivieren |
| `0x20` | Auswahl der Mark/Space-Parität |
| `0x10` | Gerade Parität |
| `0x08` | Parität aktivieren |
| `0x04` | 2 Stopbits (1 Stopbit, wenn das Bit gelöscht ist) |
| `0x03/02/01/00` | 8/7/6/5 Datenbits |

#### Modem-Steuerung

`CMD_MODEM_OUT (0xA4)` — DTR → Bit 5 (`0x20`), RTS → Bit 6 (`0x40`). Beide werden in einem einzigen Vendor-Request geschrieben.

---

### PL2303 (Familie Prolific PL2303)

**Datei:** `pl2303/usb_host_pl2303_vcp.c`  
**VID:** `0x067B` | **Auto-Probe-PIDs:** `PL2303_PID`, `PL2303_PID_HXD`, `PL2303_PID_RSAQ2`, `PL2303_PID_DCU11`

Verwendet Vendor-Class-Requests (Request-Typ `0x40`) entsprechend dem Protokoll des Linux-PL2303-HX-Treibers.

#### Baudrate

Die 32-Bit-Baudrate wird auf zwei Felder eines Vendor-Requests `SET_LINE_CTL (0x20)` aufgeteilt:
- `wValue` = obere 16 Bit der Baudrate
- `wIndex` = untere 16 Bit der Baudrate

#### Line-Control-Wort

Datenbits, Parität und Stopbits werden zu einem 16-Bit-Wert verodert und über einen zweiten `SET_LINE_CTL`-Request geschrieben:

| Parameter | Wertkodierung |
|---|---|
| Datenbits | 5→`0x00`, 6→`0x01`, 7→`0x02`, 8→`0x03` |
| Parität | None/Odd/Even/Mark/Space → `0x00/0x08/0x18/0x28/0x38` |
| Stopbits | 1→`0x00`, 2→`0x04` |

#### Modem-Steuerung

DTR und RTS werden mit vier separaten Vendor-Write-Requests gesetzt und gelöscht:

| Signal | Setzen | Löschen |
|---|---|---|
| DTR | `0x12` | `0x11` |
| RTS | `0x14` | `0x13` |

---

### STM32 VCP (STMicroelectronics)

**Datei:** `stm32/usb_host_stm32_vcp.c`  
**VID:** `0x0483` | **Auto-Probe-PIDs:** F4 Discovery, F1 Bluepill, G0/H7/L4 Nucleo

Eine STM32-Firmware, die die USB-VCP-Peripherie aktiviert, tritt als Standard-CDC-Gerät auf. Die gesamte Steuerung erfolgt über `USB_BM_REQUEST_TYPE_TYPE_CLASS | USB_BM_REQUEST_TYPE_RECIP_INTERFACE` — keine Vendor-Kommandos.

| Funktion | CDC-Request | Richtung |
|---|---|---|
| `stm32_line_coding_set` | `USB_CDC_REQ_SET_LINE_CODING` | Klasse, Schnittstelle OUT |
| `stm32_line_coding_get` | `USB_CDC_REQ_GET_LINE_CODING` | Klasse, Schnittstelle IN |
| `stm32_set_control_line_state` | `USB_CDC_REQ_SET_CONTROL_LINE_STATE` | Bitmap: DTR = Bit 0, RTS = Bit 1 |

> STM32VCP ist der **einzige Treiber in diesem Modul, der `line_coding_get` implementiert**, und ermöglicht es dem Host, die aktuelle Konfiguration des Geräts auszulesen.

---

## Übersicht der unterstützten Chipsätze

| Chipsatz | Hersteller | VID | Treiberquelle | Auto-Probe-PIDs |
|---|---|---|---|---|
| FT23x | FTDI | `0x0403` | In ESP-IDF enthalten | Ja |
| CP210x | Silicon Labs | `0x10C4` | In ESP-IDF enthalten | Ja |
| CH34x | WCH | `0x1A86` | In ESP-IDF enthalten | Ja |
| PL2303 | Prolific | `0x067B` | Projektindividuell | PL2303, HXD, RSAQ2, DCU11 |
| CH9102F/X | WCH | `0x1A86` | Projektindividuell | CH9102F, CH9102X |
| STM32 VCP | STMicroelectronics | `0x0483` | Projektindividuell | Boards F1/F4/G0/H7/L4 |

---

## Datenfluss bei der Geräteverbindung

```mermaid
sequenceDiagram
    participant ConnTask as esp3d_usb_serial_connection_task
    participant Client as ESP3DUsbSerialClient
    participant VCP as VCP Service
    participant Driver as Zugeordneter VCP-Treiber
    participant CDC as CDC-ACM Host

    ConnTask->>Client: connectDevice()
    Client->>VCP: VCP::open(pid, iface, config, rx_callback, handle_event)
    VCP->>Driver: xxx_vcp_open(pid, iface, dev_config, &hdl)
    Driver->>CDC: cdc_acm_host_open(VID, PID, ...)
    CDC-->>Driver: cdc_hdl
    Driver->>Driver: hook intf_func.line_coding_set\nhook intf_func.set_control_line_state
    Driver-->>VCP: ESP_OK + cdc_hdl
    VCP-->>Client: CdcAcmDevice-Handle (_vcp_ptr)

    Client->>Driver: line_coding_set() - Baudrate / Datenbits / Parität / Stoppbits
    Client->>Driver: set_control_line_state() - DTR=true, RTS=true
    Client->>Client: sendInitCommand()

    loop RX-Datenempfang
        CDC-->>Client: rx_callback(data, data_len)
        Client->>Client: handle_rx() → an RX-Warteschlange anhängen → GCode-Host
    end

    alt Trennung bei laufendem Betrieb
        CDC-->>Client: handle_event(CDC_ACM_HOST_DEVICE_DISCONNECTED)
        Client->>Client: setConnected(false)\n_disconnect_pending = true
        Note over Client: Abbau in handle() / end() verzögert\num Race-Bedingungen mit tx_blocking() zu vermeiden
    end
```

---

## Übersicht der FreeRTOS-Tasks

| Taskname | Funktion | Stack-Konstante | Prioritätskonstante | Core-Konstante |
|---|---|---|---|---|
| `usb_lib` | `usb_lib_task` | `ESP3D_USB_LIB_TASK_SIZE` | `ESP3D_USB_LIB_TASK_PRIORITY` | `ESP3D_USB_LIB_TASK_CORE` |

Alle drei Konstanten sind in `usb_serial_def.h` definiert. Der Task läuft über die gesamte Lebensdauer des USB-Seriell-Dienstes. Er darf nicht verhungern — ein Blockieren verzögert die Geräteenumeration, die Erkennung von Trennungen und die Aufräumung der Ressourcen.

Eine vollständige Übersicht der nebenläufigen Task-Topologie finden Sie unter [Communication Transports](Communication_Transports.md).

---

## Abhängigkeitsgraph

```mermaid
graph TD
    subgraph This["usb_serial (Hardware-Treiber)"]
        core["usb_serial.cpp"]
        ch9102["ch9102/\nusb_host_ch9102_vcp.c"]
        pl2303["pl2303/\nusb_host_pl2303_vcp.c"]
        stm32["stm32/\nusb_host_stm32_vcp.c"]
    end

    subgraph IDF["ESP-IDF-Komponenten"]
        usb_host["usb/usb_host.h\n(installieren/deinstallieren/Ereignisse)"]
        cdc_acm["usb/cdc_acm_host.h\n(installieren/öffnen/senden)"]
        usb_phy["esp_private/usb_phy.h\n(PHY-Steuerung)"]
        cdc_common["esp_private/cdc_host_common.h\n(intf_func-Hook)"]
        usb_types["usb/usb_types_ch9.h\n(Anforderungstyp-Masken)"]
        vcp_builtin["usb/vcp.hpp + vcp_ftdi / vcp_cp210x / vcp_ch34x"]
        freertos["freertos/task.h"]
    end

    subgraph App["Anwendung"]
        client["ESP3DUsbSerialClient\n(serial_transports)"]
    end

    subgraph Log["Protokollierung"]
        esp3d_log["esp3d_log / esp3d_log_e\n(core_platform)"]
    end

    core --> usb_host
    core --> cdc_acm
    core --> usb_phy
    core --> vcp_builtin
    core --> freertos
    core --> esp3d_log
    core --> ch9102
    core --> pl2303
    core --> stm32

    ch9102 --> cdc_acm
    ch9102 --> cdc_common
    ch9102 --> usb_types

    pl2303 --> cdc_acm
    pl2303 --> cdc_common
    pl2303 --> usb_types

    stm32 --> cdc_acm
    stm32 --> cdc_common
    stm32 --> usb_types

    client --> core
```

### Wichtige externe Abhängigkeiten

| Header | ESP-IDF-Komponente | Zweck |
|---|---|---|
| `usb/usb_host.h` | `usb_host` | Installation der Host-Bibliothek, Event-Weiterleitung, Freigeben des Geräts |
| `usb/cdc_acm_host.h` | `usb_host` | CDC-ACM-Klassentreiber, API für benutzerdefinierte Anfragen |
| `esp_private/usb_phy.h` | `usb_host` | Lebenszyklus des internen OTG-PHY |
| `esp_private/cdc_host_common.h` | `usb_host` | Inneres von `cdc_acm_dev_hdl_t` für das Einhängen von `intf_func` |
| `usb/vcp.hpp` + Chip-Header | `usb_host` | VCP-Service-Registry + Treiber für FT23x / CP210x / CH34x |
| `freertos/task.h` | FreeRTOS | Task-Erstellung, Pinning, Löschung |
| `esp3d_log` | Komponente `esp3d_log` | Strukturiertes Logging — siehe [logging](esp3d_log.md) |

---

## Änderungen a14 (`main/modules/usb_serial/`)

- **Eigene Antworten werden sofort gesendet.** Empfangene Nachrichten laufen durch `processRxMsg()`, und `process()` ruft zuerst `sendOwnAnswer()` auf: eine lange Antwort auf einen Befehl, der über diesen Link empfangen wurde (`[ESP400]`, `[ESP0]`, `[ESP740]`…), wird sofort geschrieben, anstatt die TX-Warteschlange überlaufen zu lassen. Das Schreiben des Transports ist in `writeTxMsg()` ausgegliedert und wird mit dem TX-Drain von `handle()` geteilt.
- **Zulassung bei wenig Speicher und verlorene Zeilen.** Jede empfangene Zeile durchläuft zuerst `rxAdmit()` (eine abgelehnte Zeile wird absichtlich verworfen); Allokationsfehler rufen `esp3d_rx_line_lost()` auf, und eine Zeile, die nicht an die CNC gesendet wird, ruft `esp3d_tx_line_lost()` auf (ihr `ok` wird nie eintreffen, S21). Siehe [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Lost Lines, Input Overflow and Resets".
- Nachrichten, die größer als der Übertragungsbuffer sind (`ESP3D_USB_SERIAL_TX_BUFFER_SIZE`), werden in Chunks gesendet; das Schreiben läuft auf dem Task, der den TX-Pfad besitzt (`handle()` oder der direkte Antwortpfad).
- Host (dieser OTG-Client) und Gerät (der neue USB-CDC-Geräte-Client) teilen sich einen OTG-Controller und sind zur Build-Zeit gegenseitig ausgeschlossen; siehe [Communication_Transports.md](Communication_Transports.md).

---

## Design-Hinweise

### Exception-Handling in `usb_lib_task`

Der Aufruf von `usb_host_lib_handle_events()` ist bewusst in `try/catch(...)` eingebettet. Ein bekanntes Problem im ESP-IDF-USB-Stack kann beim Hot-Unplug eines Geräts unbegründete C++-Exceptions auslösen. Sie abzufangen, hält den Task für die Wiederverbindung am Leben, ohne einen Neustart der Firmware zu erfordern.

### Verzögerte Zerstörung bei der Trennung

Wenn `CDC_ACM_HOST_DEVICE_DISCONNECTED` ausgelöst wird, erreicht das Event den Kontext des USB-Host-Tasks — nicht den Anwendungs-Task, der das TX-Mutex besitzt. `handle_event()` setzt daher nur `_connected = false` und `_disconnect_pending = true`. Der Destruktor von `CdcAcmDevice` wird später aus `handle()` oder `end()` aufgerufen, die `_tx_mutex` halten, was eine Race mit einem noch laufenden `tx_blocking()`-Aufruf verhindert.

### PHY-Eigentümerschaft

`usb_serial_init()` übernimmt über `usb_new_phy()` die exklusive Eigentümerschaft am internen OTG-PHY. Der Handle wird in der modulinternen statischen Variable `phy_hdl` gespeichert und wird erst bei `usb_serial_deinit()` freigegeben. Wenn `skip_phy_setup = true` an `usb_host_install()` übergeben wird, wird sichergestellt, dass die Host-Bibliothek das bereits initialisierte PHY nicht erneut konfiguriert.

### Einschränkung auf eine Instanz

`usb_host_install()` ist in ESP-IDF ein globaler Singleton. Ein zweiter Aufruf von `usb_serial_init()`, ohne zuerst `usb_serial_deinit()` aufzurufen, gibt `ESP_ERR_INVALID_STATE` zurück. Das Modul enthält keine Absicherung dagegen; der Aufrufer ist für das korrekte Lebenszyklusmanagement verantwortlich.

---

## Aktivierung zur Build-Zeit

Der USB-serielle Treiber wird über das Feature-Flag-System bedingt kompiliert (siehe [`Build-Toolchain`](Build_and_Development_Tools.md)). Die steuernde Option ist typischerweise `USB_SERIAL_SERVICE` in der `CMakeLists.txt` des Boards.

**Plattform-Einschränkung:** Der USB-OTG-Host-Modus benötigt den eingebauten OTG-PHY des ESP32-S3. Er steht auf dem ursprünglichen ESP32 nicht zur Verfügung. Wird diese Funktion auf einem nicht unterstützten Board aktiviert, führt das beim Booten zu einem Fehler bei der PHY-Initialisierung.

**Gegenseitiger Ausschluss mit Bluetooth:** Auf Varianten ohne PSRAM können der USB-Host-Stack und der Bluetooth-Stack wegen des RAM-Drucks nicht koexistieren. `cmake/sanity_check.cmake` erzwingt diesen Ausschluss zur Build-Zeit (siehe [`Hardware-Abstraktionsschicht`](bsp.md) für die vollständige Einschränkungsmatrix).

---

## Verwandte Dokumentation

- [bsp_usb_serial.md](bsp_usb_serial.md) — Ansicht der Komponentengruppe dieses Moduls auf BSP-Ebene (benachbarte Treiber, Board-Init-Hooks)
- [serial_transports.md](Communication_Transports.md) — `ESP3DUsbSerialClient`: Anwendungsschicht, die diesen Treiber verwendet; behandelt den Verbindungs-Task, die RX/TX-Pufferung, die Init-Befehlssequenz und den Ping-Keep-Alive
- [bsp.md](bsp.md) — Vollständige Übersicht der Hardware-Abstraktionsschicht und der benachbarten Treibergruppen
- [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) — Board-Initialisierungssequenz und Transportauswahl
- [logging.md](esp3d_log.md) — Makro-Konventionen von `esp3d_log` / `esp3d_log_e`, die in diesem Modul durchgängig verwendet werden


## Design-Dokumente (Repository)

- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)
