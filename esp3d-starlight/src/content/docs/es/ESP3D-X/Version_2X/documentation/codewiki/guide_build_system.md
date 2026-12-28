---
title: "Sistema de compilación y banderas de funciones"
---

# Sistema de compilación y banderas de funciones
Archivos fuente relevantes

- [CMakeLists.txt](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt)
- [boards/ESP32_C3_BARE/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/ESP32_C3_BARE/build_scripts/common.py)
- [boards/ESP32_S3_WROOM_CAM/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/ESP32_S3_WROOM_CAM/build_scripts/common.py)
- [boards/fysetc_wifi_pro/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/fysetc_wifi_pro/build_scripts/common.py)
- [boards/pibot_pendant_v1_0/board_config.cmake](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake)
- [boards/pibot_pendant_v1_0/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/build_scripts/common.py)
- [boards/pibot_pendant_v1_0/sdkconfig.4mb.bt](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.4mb.bt)
- [boards/pibot_pendant_v1_0/sdkconfig.4mb.bt_ble](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.4mb.bt_ble)
- [boards/pibot_pendant_v1_0/sdkconfig.4mb.bt_serial](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.4mb.bt_serial)
- [boards/pibot_pendant_v1_0/sdkconfig.4mb.wifi](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.4mb.wifi)
- [boards/pibot_pendant_v1_0/sdkconfig.8mb.bt](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.8mb.bt)
- [boards/pibot_pendant_v1_0/sdkconfig.8mb.bt_ble](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.8mb.bt_ble)
- [boards/pibot_pendant_v1_0/sdkconfig.8mb.bt_serial](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.8mb.bt_serial)
- [boards/pibot_pendant_v1_0/sdkconfig.8mb.wifi](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.8mb.wifi)
- [cmake/features.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake)
- [cmake/postbuild.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake)
- [cmake/sanity_check.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake)
- [dependencies.lock](https://github.com/luc-github/ESP3D-X/blob/main/dependencies.lock)
- [main/CMakeLists.txt](https://github.com/luc-github/ESP3D-X/blob/main/main/CMakeLists.txt)
- [tools/build_scripts/build_mgr.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/build_mgr.py)
- [tools/build_scripts/gen_ota_initial.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/gen_ota_initial.py)
- [tools/flash_scripts/flash_mgr.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/flash_scripts/flash_mgr.py)

## Propósito y alcance

Este documento describe el sistema de compilación basado en CMake y las banderas de funciones en tiempo de compilación que se utilizan en el firmware del PiBot CNC Pendant. Cubre la estrategia de configuración multinivel (placa, memoria, radio y firmware de destino), el modelo de dependencias entre componentes y el modo en que se emplean las banderas del preprocesador para optimizar el binario en función de las capacidades concretas del hardware y de las restricciones de memoria.

---

## Arquitectura del sistema de compilación

El firmware utiliza una estructura de CMake sofisticada construida sobre el sistema de compilación de ESP-IDF. Automatiza la selección de las configuraciones de placa, los tamaños de memoria y los firmwares CNC de destino.

### Jerarquía de configuración

El proceso de compilación sigue un orden de resolución específico definido en el `CMakeLists.txt` raíz:

1. Selección de hardware: define la placa física (por ejemplo, `ESP32_PIBOT_CNC_PENDANT_V1`). [CMakeLists.txt#6](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L6-L6)
2. Tamaño de flash y PSRAM: configura las tablas de partición y el dimensionamiento de los búferes a nivel de aplicación. [CMakeLists.txt#30-44](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L30-L44)
3. Firmware de destino: establece el dialecto de G-code y el diseño de la interfaz (FluidNC, grblHAL, Marlin, etc.). [CMakeLists.txt#49-55](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L49-L55)
4. Servicios de comunicación: activa o desactiva serie, USB, WiFi o Bluetooth. [CMakeLists.txt#62-68](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L62-L68)

### Configuración específica de cada placa

Cada placa dispone de un directorio dedicado (por ejemplo, `boards/pibot_pendant_v1_0/`) que contiene un archivo `board_config.cmake`. Este archivo impone los valores predeterminados específicos del hardware:

- Selección de la configuración del SDK: selecciona dinámicamente la variante de `sdkconfig` en función del tamaño de memoria y de la pila de radio. En la placa PiBot, WiFi y BT son mutuamente excluyentes debido a la falta de PSRAM. [boards/pibot_pendant_v1_0/board_config.cmake#11-32](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L11-L32)
- Valores predeterminados de hardware: impone `TFT_UI_SERVICE`, `SD_CARD_SERVICE` y las banderas de entrada de hardware (`HARDWARE_ENCODER`, `HARDWARE_BUTTONS`, `HARDWARE_SWITCH`, `HARDWARE_POTENTIOMETER`) a `ON`. [boards/pibot_pendant_v1_0/board_config.cmake#49-101](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L49-L101)
- Resolución y diseño: establece `RESOLUTION_SCREEN` (por ejemplo, `res_320_240`) y desactiva la rotación dinámica para optimizar el rendimiento de LVGL. [boards/pibot_pendant_v1_0/board_config.cmake#63-72](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L63-L72)

Sources:[CMakeLists.txt#1-135](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L1-L135)[boards/pibot_pendant_v1_0/board_config.cmake#1-112](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L1-L112)

---

## Banderas de funciones y macros del preprocesador

Las banderas de funciones se asignan desde las variables `OPTION` de CMake a macros del preprocesador de C++ en `cmake/features.cmake`. Estas banderas permiten que el compilador elimine el código no utilizado, reduciendo el uso de flash y de RAM.

### Lógica de mapeo (espacio de entidades de código)

| Opción de CMake | Macro de preprocesador | Funcionalidad afectada |
| --- | --- | --- |
| `TFT_UI_SERVICE` | `ESP3D_DISPLAY_FEATURE` | Habilita la pila LVGL, UIManager y Screen. [cmake/features.cmake#189](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L189-L189) |
| `TFT_TOUCH_SERVICE` | `ESP3D_TOUCH_FEATURE` | Habilita los controladores de controlador táctil. [cmake/features.cmake#191](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L191-L191) |
| `HARDWARE_ENCODER` | `ESP3D_HARDWARE_ENCODER_FEATURE` | Habilita la compatibilidad con codificadores rotatorios basados en PCNT. [cmake/features.cmake#208](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L208-L208) |
| `WIFI_SERVICE` | `ESP3D_WIFI_FEATURE` | Habilita la pila de red y los clientes basados en WiFi. [cmake/features.cmake#141](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L141-L141) |
| `BT_SERVICE` | `ESP3D_BT_FEATURE` | Habilita Bluetooth Classic (SPP) y BLE. [cmake/features.cmake#132](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L132-L132) |
| `SOCKET_CLIENT_SERVICE` | `ESP3D_SOCKET_CLIENT_FEATURE` | Habilita el cliente TCP para CNC-over-IP. [cmake/features.cmake#177](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L177-L177) |
| `PROD_BUILD` | `ESP3D_LOG=0` | Silencia todos los registros de desarrollo y las instantáneas. [cmake/dev_tools.cmake#17-27](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L17-L27) |

### Especialización del firmware de destino

El archivo `cmake/features.cmake` se encarga de inyectar rutas de inclusión en función de las marcas `TARGET_FW_*`. Esto garantiza que solo los analizadores de G-code y los componentes de la interfaz relevantes para el controlador CNC elegido (por ejemplo, FluidNC) sean visibles para el compilador. [cmake/features.cmake#6-64](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L6-L64)

Sources:[cmake/features.cmake#1-213](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L1-L213)[cmake/dev_tools.cmake#1-90](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L1-L90)

---

## Dependencia de componentes y gestión del código fuente

El archivo `main/CMakeLists.txt` actúa como un manifiesto dinámico, ya que añade directorios de código fuente a la lista `SOURCES` solo si sus marcas de funcionalidad correspondientes están habilitadas.

### Diagrama de inclusión dinámica del código fuente

```mermaid
flowchart LR
    ROOT["main/CMakeLists.txt"]
    CORE["Fuentes del núcleo (core, core/commands, modules/gcode_host, modules/values)"]
    subgraph subGraph0 ["Módulos condicionales"]
        SERIAL["modules/serial"]
        WIFI["modules/wifi"]
        BT["modules/bt_serial / modules/bt_ble"]
        TFT["display/cnc/fluidnc"]
        LOG_BACKEND["modules/log/sd o telnet"]
    end
    ROOT --> CORE
    ROOT --> SERIAL
    ROOT --> WIFI
    ROOT --> BT
    ROOT --> TFT
    ROOT --> LOG_BACKEND
```

Sources:[main/CMakeLists.txt#1-200](https://github.com/luc-github/ESP3D-X/blob/main/main/CMakeLists.txt#L1-L200)

---

## Comprobaciones de integridad de la compilación

Para evitar combinaciones hardware/software no válidas, `cmake/sanity_check.cmake` realiza una validación durante la fase de generación.

### Reglas de incompatibilidad

- WiFi frente a Bluetooth: mutuamente excluyentes en placas sin PSRAM (como el PiBot Pendant) porque el ESP32 no puede mantener ambas pilas en la RAM de forma simultánea. [cmake/sanity_check.cmake#71-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L71-L77)
- Servidor frente a cliente de sockets: un único dispositivo no puede actuar a la vez como servidor TCP (entrante) y cliente TCP (saliente hacia la CNC) en el mismo rango de puertos. [cmake/sanity_check.cmake#87-93](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L87-L93)
- Bloqueo de recursos de CNC sobre IP: si `SOCKET_CLIENT_SERVICE` está activado, funciones como `SSDP_SERVICE` y `WEBUI_SERVER` están prohibidas para garantizar que la estación WiFi quede dedicada al enlace de la CNC. [cmake/sanity_check.cmake#98-125](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L98-L125)
- Backends de registro: el backend 1 (SD) requiere `SD_CARD_SERVICE=ON`, y el backend 3 (Telnet) requiere `SOCKET_SERVER_SERVICE=ON`. [cmake/sanity_check.cmake#144-156](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L144-L156)

Sources:[cmake/sanity_check.cmake#1-160](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L1-L160)

---

## Post-compilación y generación del instalador

El sistema de compilación incluye un paso de post-compilación en `cmake/postbuild.cmake` que empaqueta los binarios resultantes en una estructura de directorios estandarizada.

### Flujo de trabajo de los artefactos de compilación

1. Detección: detecta el nombre de la configuración en función de la memoria, la radio y el firmware (por ejemplo, `ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc`). [cmake/postbuild.cmake#11-68](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L11-L68)
2. Empaquetado: crea un directorio `installer/`. [cmake/postbuild.cmake#73-86](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L73-L86)
3. Nombre del binario: copia y renombra el binario del firmware para incluir los detalles de la configuración. [cmake/postbuild.cmake#89-96](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L89-L96)
4. OTA y particiones: genera `ota_data_initial.bin` y copia `partition-table.bin` para la grabación. [cmake/postbuild.cmake#98-115](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L98-L115)
5. Flash Manager: genera un mapa de flash en JSON para la variante e incluye `flash_mgr.py` para facilitar la distribución. [cmake/postbuild.cmake#122-132](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L122-L132)

Sources:[cmake/postbuild.cmake#1-148](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L1-L148)

---

## Automatización de las variantes de compilación

El firmware admite la compilación automatizada de múltiples variantes mediante scripts de Python que pasan argumentos concretos a CMake. Las variantes se detectan a partir del archivo `build_scripts/variants.py` de cada placa. [tools/build_scripts/build_mgr.py#125-164](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/build_mgr.py#L125-L164)

### Diagrama de mapeo de variantes

```mermaid
flowchart LR
    CM["cmake .. && idf.py build"]
    subgraph subGraph1 ["Argumentos de CMake"]
        ARG1["-DMEMORY_4_MB=ON -DWIFI_SERVICE=ON"]
        ARG2["-DMEMORY_8_MB=ON -DBT_SERVICE=ON"]
    end
    subgraph variants_py ["variants.py"]
        V1["4mb_wifi_fluidnc"]
        V2["8mb_bt_serial_fluidnc"]
    end
    V1 --> ARG1
    V2 --> ARG2
    ARG1 --> CM
    ARG2 --> CM
```

### Generación de recursos

El script `common.py` de cada placa gestiona la generación del binario de la partición `ui_resources`. Esto garantiza que el logotipo de arranque, los iconos y las fuentes coincidan con la resolución y el firmware de destino de la variante concreta. [boards/pibot_pendant_v1_0/build_scripts/common.py#142-168](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/build_scripts/common.py#L142-L168)

Sources:[tools/build_scripts/build_mgr.py#1-164](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/build_mgr.py#L1-L164)[boards/pibot_pendant_v1_0/build_scripts/common.py#1-168](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/build_scripts/common.py#L1-L168)
