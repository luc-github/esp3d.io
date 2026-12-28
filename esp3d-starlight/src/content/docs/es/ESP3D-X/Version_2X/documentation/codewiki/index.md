---
title: "Descripción general del repositorio ESP3D-X"
---

# Descripción general del repositorio ESP3D-X

## Propósito

`ESP3D-X` es un proyecto de firmware ESP-IDF 5.x para un mando CNC con pantalla táctil que se ejecuta en hardware ESP32/ESP32-S3. Ofrece una interfaz de mando multi-transporte y multi-destino de firmware para máquinas CNC controladas por FluidNC, grbl o grblHAL. El firmware gestiona la transmisión de GCode en tiempo real, la visualización del estado de la máquina, el control jog, el sondeo, la gestión de archivos y el acceso remoto — todo en una única MCU con recursos limitados y sin PSRAM externa en la placa de destino principal.

---

## Arquitectura de extremo a extremo

### Mapa de módulos de alto nivel

```mermaid
graph TD
    subgraph Host["Equipo anfitrión / equipo de desarrollo"]
        TOOLS["Herramientas de compilación y desarrollo\ntools/ · build_scripts/\nui_studio · fw_simulator · clientes de comunicación"]
    end

    subgraph ESP32["Destino ESP32 / ESP32-S3"]
        subgraph BSP["Paquete de soporte de placa\nboards/*/components/bsp/"]
            BOARD["board_init.c\nPantalla · Táctil · tick de LVGL\nBotones · Codificador · Potenciómetro"]
        end

        subgraph HAL["Controladores de periféricos de hardware\nhardware/"]
            DISP["Controladores de pantalla\nSPI · I80 · RGB"]
            TOUCH["Controladores táctiles\nFT5x06 · FT6336U · GT911 · XPT2046"]
            INPUT["Entradas físicas\nBotones · Codificador · Interruptor · Potenciómetro"]
            BUZZ["Zumbador\nLEDC PWM"]
        end

        subgraph CORE["Plataforma principal e infraestructura\nmain/core/ · components/esp3d_log/"]
            ENTRY["app_main → ESP3DX::begin()"]
            SETTINGS["ESP3DSettings (NVS)"]
            VALUES["ESP3DValues\nBus pub/sub observable"]
            CMD["ESP3DCommands\nManejadores [ESPxxx]"]
            LOG["esp3d_log\nMacros · Backends · Hooks"]
            TRANS["ESP3DTranslationService\nBloques binarios LNG1"]
        end

        subgraph UI["Framework de la interfaz de usuario y pantallas\nmain/display/"]
            UICORE["UIManager · ESP3DXUi\ntft_ui_task (Core 1)"]
            THEME["Sistema de temas\n26 tokens semánticos · 4 temas"]
            RES["esp3d_resources\nPartición flash XIP"]
            COMP["Componentes reutilizables\nCircularMenu · ListMenu\nPanel · VirtualButtons · Keyboard"]
            SCREENS["Pantallas\nSplash · Main · Jog · Status\nFiles · Probe · Settings · …"]
            CNC_UI["Interfaz de usuario específica de CNC\ncnc/fluidnc · cnc/grbl · cnc/grblhal"]
        end

        subgraph CNC["Integración del firmware CNC\nmain/modules/gcode_host/ · main/target/"]
            GHOST["ESP3DGCodeHostService\nDoble cola · Máquina de estados\nPuertas de control de flujo"]
            HANDLER["ESP3DGCodeHandlerService\nFluidNC / grbl / grblHAL\nAnalizador de protocolo"]
            FLOW["gcodeHostFlow*\nCrédito Ok · Planificador · Ventana RX"]
        end

        subgraph TRANSPORT["Transportes de comunicación\nmain/modules/"]
            SER["UART serie"]
            BTS["BT SPP"]
            BLE["BT BLE GATT"]
            USB["USB serie OTG"]
            SOCK["Socket TCP"]
            WSC["Cliente WebSocket"]
        end

        subgraph NETWORK["Red y servicios web\nmain/modules/network/"]
            WIFI["ESP3DWifiClient\nSTA · AP"]
            HTTP["Servidor HTTP\nWebUI · Archivos · WebDAV"]
            WSRV["Servidor WebSocket\nWebUI · Flujo de datos"]
            MDNS["mDNS"]
            SSDP["SSDP / UPnP"]
        end

        subgraph STORAGE["Almacenamiento y configuración\nmain/modules/filesystem/"]
            FLASH["Flash FS\n/fs (FAT o LittleFS)"]
            SD["Tarjeta SD\n/sd (SPI o SDIO)"]
            UPD["Servicio de actualización\nActualización SD en el arranque"]
            CFG["Archivo de configuración\nAnalizador INI"]
        end
    end

    TOOLS -->|idf.py build / flash| ESP32
    BOARD --> HAL
    ENTRY --> CORE
    CORE --> VALUES
    VALUES --> UI
    VALUES --> CNC
    UICORE --> COMP
    COMP --> SCREENS
    SCREENS --> CNC_UI
    CNC_UI --> GHOST
    GHOST <--> HANDLER
    HANDLER --> VALUES
    GHOST --> TRANSPORT
    TRANSPORT <-->|bytes de UART| CNC_HW["Controlador CNC\nFluidNC · grbl · grblHAL"]
    WIFI --> NETWORK
    NETWORK --> VALUES
    CORE --> STORAGE
    UPD --> VALUES
    LOG --> LOGBE["Backends de registro\nSD · UART2 · Telnet · WebSocket"]
```

---

### Secuencia de arranque e inicialización

```mermaid
sequenceDiagram
    participant IDF as ESP-IDF Runtime
    participant Main as app_main (Core 0)
    participant X as ESP3DX::begin()
    participant BSP as board_init()
    participant UI as tft_ui_task (Core 1)
    participant NET as networkTask (Core 0)
    participant STR as streamTask (Core 0)

    IDF->>Main: app_main()
    Main->>X: ESP3DX::begin()
    X->>X: esp3d_log_init()
    X->>X: nvs_flash_init()
    X->>BSP: board_init() - pantalla · táctil · tick de LVGL
    X->>X: ESP3DSettings::validate / reset NVS
    X->>X: ESP3DValues::initialize()
    X->>X: ESP3DTranslationService::begin()
    X->>UI: lanzar tft_ui_task fijada al Core 1
    UI->>UI: UIManager::initialize() - carga de recursos / tema
    UI->>UI: splash_screen::create()
    X->>X: ESP3DUpdateService::begin() - comprobación de actualización por SD
    X->>STR: ESP3DXStream::begin() - procesamiento de GCode
    X->>NET: ESP3DXNetwork::begin() - WiFi o BT
    loop En cada tick de LVGL (núcleo 1)
        UI->>UI: ESP3DValues::handle() - vaciar la cola de actualizaciones
        UI->>UI: lv_timer_handler()
    end
```

---

### Flujo de datos principal

```mermaid
flowchart LR
    subgraph Inputs["Entradas de usuario (Core 1)"]
        TOUCH2["Táctil / Botones\nCodificador / Interruptor"]
    end

    subgraph UILayer["Capa de interfaz (Core 1)"]
        SCR["Pantalla activa\n(jog / estado / archivos / …)"]
    end

    subgraph Bus["ESP3DValues\n(bus observable)"]
        PUB(("publish\nset_value()"))
        SUB(("subscribe\ncallback"))
    end

    subgraph CNCLayer["Integración CNC (Core 0)"]
        GH["GCodeHostService\nPlanificador + control de flujo"]
        PARSE["GCodeHandlerService\nAnalizador de protocolo"]
    end

    subgraph Wire["Transporte"]
        UART["UART / BT / USB\n/ TCP / WS"]
    end

    subgraph HW["Controlador CNC"]
        FW["FluidNC / grbl / grblHAL"]
    end

    TOUCH2 --> SCR
    SCR -->|"send_gcode(jog cmd)"| GH
    GH -->|TX con control de flujo| UART
    UART <-->|bytes| FW
    FW -->|informes de estado / ok| UART
    UART -->|línea RX| PARSE
    PARSE -->|"set_value(positions / status / …)"| PUB
    PUB --> Bus
    Bus --> SUB
    SUB -->|callback en el núcleo 1| SCR
    SCR -->|"lv_obj_set_text(…)"| SCR
```

---

### Distribución de tareas de FreeRTOS

```mermaid
graph LR
    subgraph Core0["Núcleo 0"]
        NET2["networkTask\nWiFi lifecycle + service startup"]
        STREAM["streamTask\nGCode host + transport dispatch"]
        RXSER["esp3d_serial_rx_task\nor BT / USB / Socket RX task"]
    end

    subgraph Core1["Núcleo 1"]
        LVGL2["tft_ui_task\nLVGL handler · screen updates"]
    end

    subgraph Shared["Compartido (protegido con mutex)"]
        VAL2["ESP3DValues"]
        SET2["ESP3DSettings (NVS)"]
        GFS2["GlobalFileSystem"]
        LOG2["esp3d_log"]
    end

    NET2 <--> VAL2
    STREAM <--> VAL2
    LVGL2 <--> VAL2
    NET2 <--> SET2
    STREAM <--> GFS2
    LVGL2 <--> SET2
```

---

### Máquina de estados de control de flujo de GCode de CNC

```mermaid
stateDiagram-v2
    direction LR
    [*] --> start
    start --> ready_to_read_cursor
    ready_to_read_cursor --> read_cursor : ninguna solicitud pendiente
    read_cursor --> send_gcode_command : línea leída
    read_cursor --> end : EOF
    send_gcode_command --> wait_for_ack : en el límite de solicitudes en curso
    send_gcode_command --> ready_to_read_cursor : créditos ok
    wait_for_ack --> ready_to_read_cursor : ok recibido
    wait_for_ack --> error : tiempo de espera de 10 s
    ready_to_read_cursor --> paused : pausa solicitada
    paused --> ready_to_read_cursor : reanudar
    error --> end
    end --> [*]
```

---

### Selección de transporte (en tiempo de compilación)

```mermaid
graph TD
    BUILD["CMakeLists.txt\nfeature flags"]

    BUILD --> SER2["Serial UART\n(default)"]
    BUILD --> BTS2["BT SPP\nESP3D_BT_SERIAL_FEATURE"]
    BUILD --> BLE2["BT BLE GATT\nESP3D_BT_BLE_FEATURE"]
    BUILD --> USB2["USB Serial OTG\nESP3D_USB_SERIAL_FEATURE"]
    BUILD --> SOC2["Socket Client TCP\nSOCKET_CLIENT_SERVICE"]
    BUILD --> WSC2["WebSocket Client\nESP3D_WS_CLIENT_SERVICE_FEATURE"]

    BTS2 -- "sin PSRAM: mutuamente excluyentes" --> WIFI2["WiFi transports\n(SOC / WSC)"]
    BLE2 -- "sin PSRAM: mutuamente excluyentes" --> WIFI2
    BTS2 -- "one radio" --- BLE2
    SOC2 -- "same CNC-over-WiFi role" --- WSC2

    SANITY["cmake/sanity_check.cmake\nenforces all exclusions"]
    BUILD --> SANITY
```

---

### Modelo de producto WiFi / CNC

```mermaid
graph LR
    subgraph SKU_A["SKU A - CNC serie + control remoto WiFi"]
        SA_CNC["Serie / USB UART → controlador CNC"]
        SA_WIFI["WiFi → HTTP WebUI · WS Data · mDNS · SSDP"]
    end

    subgraph SKU_B["SKU B - solo CNC WiFi"]
        SB_CNC["Socket Client TCP → controlador CNC"]
        note["WebUI · SSDP · WS Server DESACTIVADO\n(cmake/sanity_check.cmake)"]
    end

    subgraph SKU_C["SKU C - CNC Bluetooth"]
        SC_CNC["BT SPP o BLE → controlador CNC"]
        SC_note["WiFi DESACTIVADO (sin PSRAM)\nsolo ~10 KB de heap disponible"]
    end
```

---

## Referencia de los módulos principales

| Módulo | Ruta | Documentación principal |
|---|---|---|
| **Paquetes de soporte de placa** | `boards/*/components/bsp/` | `docs/guides/board_build_guidelines.md` |
| **Controladores de periféricos de hardware** | `hardware/` | `docs/architecture/display_drivers.md`, `docs/architecture/Input_system.md` |
| **Plataforma principal e infraestructura** | `main/core/`, `components/esp3d_log/` | `docs/guides/esp32_memory_constraints.md`, `docs/guides/esp3d_log_guide.md` |
| **Framework de UI y pantallas** | `main/display/` | `docs/architecture/screens_architecture.md`, `docs/architecture/screen_transitions_flow.md`, `docs/ui_resources/theme_palette.md`, `docs/ui_resources/ui_style_guide.md` |
| **Integración del firmware CNC** | `main/modules/gcode_host/`, `main/target/` | `docs/architecture/gcode_host_architecture.md`, `docs/architecture/gcode_host_streaming_flow.md` |
| **Transportes de comunicación** | `main/modules/serial/`, `bt_serial/`, `bt_ble/`, `usb_serial/`, `usb_cdc_device/`, `socket_client/`, `websocket_client/` | `docs/architecture/connection_management.md`, `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` |
| **Red y servicios web** | `main/modules/network/`, `wifi/`, `http/`, `websocket_server/`, `mdns/`, `ssdp/` | `docs/features/feature_resource_matrix.md`, `docs/features/mdns.md` |
| **Almacenamiento y configuración** | `main/modules/filesystem/`, `update/`, `config_file/` | `esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md`, `docs/ui_resources/development.md` |
| **Herramientas de compilación y desarrollo** | `tools/` | `docs/guides/tools.md`, `docs/guides/board_build_guidelines.md` |
| **Backends de registro** | `main/modules/log/` | `docs/guides/esp3d_log_guide.md` |

### Documentos clave de la arquitectura

| Documento | Tema |
|---|---|
| `docs/architecture/connection_management.md` | Ciclo de vida del transporte, estados de conexión (`U/T/C/?/A`) |
| `docs/architecture/gcode_host_architecture.md` | División de dominios núcleo + CNC, interconexión de CMake |
| `docs/architecture/gcode_host_streaming_flow.md` | Máquina de estados, pausa/reanudación/aborto, puertas de flujo |
| `docs/architecture/esp3d_message_priority_system.md` | Encaminamiento de mensajes normales frente a mensajes de alta prioridad |
| `docs/architecture/screens_architecture.md` | Registro de pantallas, base `GenericScreen` |
| `docs/architecture/screen_transitions_flow.md` | Patrón seguro de transición basado en temporizador |
| `docs/architecture/Input_system.md` | Canalización de codificador, botones, interruptor y potenciómetro |
| `docs/architecture/display_drivers.md` | Stack de controladores SPI/I80/RGB, cálculo de la orientación |
| `esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md` | Arbitraje del bus SD entre ESP32 y MCU |
| `docs/features/feature_resource_matrix.md` | Compatibilidad de funciones, modelo SKU WiFi/CNC |
| `docs/guides/esp32_memory_constraints.md` | Fragmentación del heap, presupuestos de RAM en el peor de los casos |
| `docs/guides/esp3d_log_guide.md` | Macros de registro, backends, hooks en tiempo de ejecución |
| `docs/ui_resources/development.md` | Formato binario de la partición `ui_resources`, canalización de actualización por SD |
| `docs/ui_resources/theme_palette.md` | 26 tokens de color semánticos, valores RGBA por tema |
| `docs/ui_resources/ui_style_guide.md` | Arquitectura de `ThemeStyles`, catálogo de funciones `apply*` |
| `docs/guides/ui_resources_guide.md` | Añadir iconos y fuentes, flujo de trabajo de actualización por tarjeta SD |
| `docs/hardware/pibot-cnc-pendant-hardware-documentation.md` | Referencia de hardware del mando físico |

### Comandos de compilación

```bash
# Build for a specific board/variant
idf.py build

# Flash and monitor
idf.py flash monitor

# Multi-board build (via build manager)
python tools/build_scripts/build_mgr.py

# Generate UI resources partition
python tools/build_scripts/generate_resources.py

# Launch UI Studio (theme/image/font editor)
cd tools/ui_studio && python app.py
```

---

## Documentación de los módulos

| Módulo | Contenido |
|---|---|
| [Board_Support_Packages](Board_Support_Packages.md) | Las 18 placas admitidas: BSP, aplicaciones de fábrica, bootloaders, scripts de compilación |
| [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) | Controladores de pantalla (SPI/I80/RGB), táctil, entradas físicas, buses, zumbador |
| [Core_Platform_&_Infrastructure](Core_Platform_and_Infrastructure.md) | Punto de entrada, esp3d_core, comandos [ESPxxx], valores observables, registros, traducciones |
| [UI_Framework_&_Screens](UI_Framework_and_Screens.md) | Framework LVGL, componentes reutilizables, pantallas genéricas y CNC (FluidNC/grbl/grblHAL) |
| [CNC_Firmware_Integration](CNC_Firmware_Integration.md) | Host G-code, streaming, analizadores de protocolos FluidNC / grbl / grblHAL |
| [Communication_Transports](Communication_Transports.md) | UART, Bluetooth SPP/BLE, USB OTG, sockets TCP, cliente WebSocket |
| [Network_&_Web_Services](Network_and_Web_Services.md) | WiFi, servidor HTTP/WebUI, servidor WebSocket, mDNS, SSDP, autenticación |
| [Storage_&_Configuration](Storage_and_Configuration.md) | Sistemas de archivos (flash/SD), servicio de actualización, archivo de configuración INI |
| [Build_&_Development_Tools](Build_and_Development_Tools.md) | Scripts de compilación, simulador de firmware, UI Studio, clientes de comunicación |
| [embedded_webui](embedded_webui.md) | Página web incrustada mínima (terminal, archivos, actualización) servida desde la memoria flash |
| [logging_backends](logging_backends.md) | Backends de registro (monitor serie, SD, red) |

---

## Módulos relacionados

- [logging_backends](logging_backends.md)


## Guías para desarrolladores (tutoriales)

Guías prácticas para **ampliar** el firmware (extraídas del análisis de DeepWiki):

- [guide_development](guide_development.md) — descripción general de las guías
- [guide_build_system](guide_build_system.md) — sistema de compilación e indicadores de funciones
- [guide_adding_screens](guide_adding_screens.md) — añadir una pantalla
- [guide_adding_settings](guide_adding_settings.md) — añadir un ajuste persistente
- [guide_adding_realtime_values](guide_adding_realtime_values.md) — añadir un valor en tiempo real
- [guide_extending_gcode](guide_extending_gcode.md) — ampliar la compatibilidad con G-code
- [guide_translations](guide_translations.md) — trabajar con las traducciones
- [guide_custom_ui_components](guide_custom_ui_components.md) — crear un componente de interfaz de usuario
- [guide_debugging](guide_debugging.md) — depuración y pruebas

Referencias adicionales:

- [settings_reference](settings_reference.md) — catálogo completo de ajustes (claves NVS, tipos, valores predeterminados)
- [glossary](glossary.md) — glosario del proyecto


## Documentos de diseño (repositorio)

- [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md)
- [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)
- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
- [Guía del usuario](../../user-guide/index.mdx)
