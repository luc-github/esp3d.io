---
title: "Herramientas de compilación y desarrollo"
---

# Herramientas de compilación y desarrollo

## Propósito

El módulo `Build_&_Development_Tools` es la cadena de herramientas del lado del host que admite todo el ciclo de vida de desarrollo del firmware para el Pibot CNC Pendant. Cubre la orquestación de compilación ESP-IDF multiplaca/multivariante, la generación y personalización de recursos de la interfaz de usuario, clientes de depuración de transporte del lado del PC, simuladores de firmware para probar sin hardware CNC real, utilidades de conversión de recursos (fuentes, imágenes, paquetes de idiomas) y un componente de motor de scripting Lua integrado. Todos los scripts se ejecutan en el equipo del desarrollador — nada de este módulo se graba en el ESP32.

---

## Arquitectura

```mermaid
graph TD
    subgraph Build_Management["Gestión de compilación (tools/build_scripts/)"]
        BM["build_mgr.py\nOrquestador"]
        VBS["validate_build_scripts.py\nVerificación de CMake"]
        SR["size_report.py\nMétricas por variante"]
        ASS["aggregate_size_summary.py\nResumen entre variantes"]
    end

    subgraph UI_Resources["Canal de recursos de la UI (tools/build_scripts/)"]
        RC["resources_config.py\nRegistro de imágenes y fuentes"]
        GR["generate_resources.py\nGenerador para la compilación del firmware"]
        GUR["generate_user_resources.py\nGenerador de anulación de la SD"]
        GSR["generate_single_resource.py\nParche de un solo recurso"]
        BUM["build_ui_resources_from_manifest.py\nGenerador independiente"]
        PUK["package_user_resources_kit.py\nEnsamblador del kit"]
    end

    subgraph Utilities["Utilidades (tools/build_scripts/)"]
        GDS["gen_dlc32_split_sdkconfig.py"]
        GOI["gen_ota_initial.py"]
        PLV["png_to_lvgl_c.py"]
    end

    subgraph UI_Studio["UI Studio (tools/ui_studio/)"]
        APP["app.py\nAplicación Flask + API de Colors"]
        KIT["kit_api.py\nBlueprint de imágenes y fuentes"]
    end

    subgraph Simulators["Simulador de firmware (tools/fw_simulator/)"]
        FWS["fw_simulator.py\nDespachador"]
        FLU["fluidnc.py"]
        MAR["marlin.py"]
        REP["repetier.py"]
        SMO["smoothieware.py"]
    end

    subgraph Comm_Clients["Clientes de comunicación (tools/)"]
        SB["serial_bridge.py\nRelé bidireccional"]
        BT["bt_client/*\nBLE + BT SPP"]
        TEL["grblhal_telnet.py\nTCP/Telnet"]
        WST["ws_transfer_test.py\nWebSocket V1"]
    end

    subgraph Resource_Gen["Generación de recursos (tools/)"]
        TTF["ttf_to_fnt.py\nTTF → .fnt"]
        FC2F["font_c_to_fnt.py\n.c → .fnt"]
        IC2B["image_c_to_bin.py\n.c → .bin"]
        R2P["raw2png.py\nInstantánea → PNG"]
        LANG["build_template.py\naudit_translations.py"]
    end

    subgraph Lua["Motor Lua (components/EspLuaEngine/)"]
        LUA["Lua 5.4.7\nEntorno de ejecución integrado"]
        LUAH["EspLuaEngine.h\nWrapper de C++"]
    end

    BM -->|comprobación previa| VBS
    BM -->|compilación por placa| BoardScripts["boards/*/build_scripts/"]
    BM -->|tras la compilación| SR --> ASS
    BM -->|lanza| GR
    GR -->|lee| RC
    GR -->|genera| BIN["ui_resources_*.bin"]
    GR -->|genera| HDR["Cabeceras C (código fuente del firmware)"]
    GR -->|genera| MAN["Manifiesto JSON"]
    MAN --> BUM & GSR & PUK
    PUK -->|empaqueta| KIT_DIR["ui_resources_kit/ (distribuido)"]

    APP --> KIT
    KIT -->|subproceso| BUM & GSR
    KIT -->|subproceso| TTF

    FWS --> FLU & MAR & REP & SMO
    FWS <-->|UART| ESP32["ESP32 Pendant"]

    SB & BT & TEL & WST <-->|transportes| ESP32

    TTF & FC2F --> FNT[".fnt blobs → partición ui_resources"]
    IC2B --> IMGBIN[".bin blobs de imágenes"]
    R2P --> PNG_OUT["PNG (depuración)"]
    LANG --> LNG["paquetes template.lng / .lng"]

    LUAH --> LUA
```

---

## Sub-modules

### 1. Gestión de compilación (`tools/build_scripts/`)

La capa central de orquestación de la compilación. `build_mgr.py` descubre todos los pares placa/variante a partir de `boards/*/build_scripts/variants.py`, delega en los scripts `build_one.py` de cada placa, recopila métricas de tamaño del binario y genera resúmenes entre variantes. `validate_build_scripts.py` garantiza la coherencia entre los scripts de compilación de las placas y el `CMakeLists.txt` raíz antes de cada compilación.

| Script | Rol |
|---|---|
| `build_mgr.py` | Orquestador de nivel superior; modos interactivo y CLI |
| `validate_build_scripts.py` | Verificación cruzada de las declaraciones de opciones de CMake |
| `size_report.py` | Analiza `idf.py size --format json` por variante |
| `aggregate_size_summary.py` | Genera una tabla alineada de DRAM/IRAM/Flash |

### 2. Canal de recursos de la UI (`tools/build_scripts/`)

Genera la partición flash `ui_resources` que contiene imágenes en formato LVGL, blobs de fuentes serializados, datos de paletas de temas y paquetes de idiomas. `resources_config.py` es la única fuente de verdad para todos los recursos; `generate_resources.py` se ejecuta en el momento de la compilación del firmware y emite las cabeceras C que consume el firmware (`esp3d_ui_offsets.h`, `esp3d_theme_palettes.h`, `esp3d_lang_packs.h` y, desde a14, `esp3d_sound_defaults.h` para el módulo de sonido). Desde a14, el binario de la partición también termina con un trailer de compilación de 96 bytes (variante + versión del firmware) que comprueba la actualización desde tarjeta SD; consulte [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md).

| Script | Rol |
|---|---|
| `resources_config.py` | Declara cada entrada `ImageConfig` y `FontConfig` |
| `generate_resources.py` | Convierte los PNG y los archivos `.c` de fuentes; ensambla el binario de la partición y las cabeceras C |
| `generate_user_resources.py` | Vuelve a compilar `ui_resources.bin` con las sustituciones del usuario para la grabación en tarjeta SD |
| `generate_single_resource.py` | Genera blobs de parche de un solo recurso para tarjeta SD (`.bin` / `.fnt`) |
| `build_ui_resources_from_manifest.py` | Generador independiente del repositorio que solo utiliza un JSON de manifiesto |
| `package_user_resources_kit.py` | Ensambla un `ui_resources_kit/` distribuible y autónomo |

### 3. Scripts de utilidad (`tools/build_scripts/`)

| Script | Función |
|---|---|
| `gen_dlc32_split_sdkconfig.py` | Transforma el sdkconfig compartido de DLC32 en variantes específicas de cada transporte |
| `gen_ota_initial.py` | Genera el `ota_data_initial.bin` de 8 KB para la selección de partición en el primer arranque |
| `png_to_lvgl_c.py` | Convierte PNG en archivos de imagen `.c` de LVGL v9 para el conjunto de iconos compilado estáticamente |

### 3b. Gestor de grabación (`tools/flash_scripts/`)

`flash_mgr.py` genera el JSON del mapa de grabación de una variante (`--generate`, llamado al final de cada compilación de placa) y graba una variante desde `installer/` con esptool.

| Modo | Comando |
|---|---|
| Interactive | `python flash_mgr.py` |
| Listar variantes | `python flash_mgr.py --list` |
| Flash | `python flash_mgr.py --variant NAME --port COM17 [--baud 921600] [--erase-flash]` |
| Generar el mapa de grabación | `python flash_mgr.py --variant NAME --generate [--flash-params PATH]` u `--variant-dir DIR --generate` |

- Los desplazamientos de grabación provienen de la tabla de particiones real de la variante (`partitions_<N>mb.bin` analizada junto a los otros archivos); los valores de respaldo fijos en el código con el diseño PiBot solo se usan cuando no se encuentra ninguna tabla.
- El desplazamiento del bootloader depende del chip (`0x1000` en ESP32 / S2, `0x0` en S3 / C3 / C6 / H2, `0x2000` en C5 / H4 / P4).
- **Asistente interactivo (a14):** se pregunta por la variante, el puerto, la velocidad en baudios y el borrado, uno tras otro, con las últimas opciones guardadas como valores predeterminados (`.flash_mgr_prefs.json`). Cada paso después del primero tiene una entrada `B) Back`. Al final siempre se muestra un resumen: Enter inicia, un número cambia solo ese paso, `B` vuelve al paso anterior y `Q` sale.
- Los auxiliares `.bat` (`eraseflash.bat`, `flash4mb.bat`, `flash8mb.bat`, `dump.bat`, …) son atajos locales; `eraseflash.bat` ahora usa `--chip auto`.

### 4. UI Studio (`tools/ui_studio/`)

Aplicación web Flask local que ofrece una GUI basada en navegador para personalizar los tres tipos de recursos de la interfaz: colores del tema (26 tokens semánticos), imágenes (anulación de PNG por icono) y fuentes (conversión TTF o reemplazo de `.c`). Genera `esp3dtheme.ini`, parches individuales `.bin`/`.fnt` para SD o una reconstrucción completa de `ui_resources.bin` ejecutando los scripts del kit incluido.

### 5. Simulador de firmware (`tools/fw_simulator/`)

Simulador serie para PC que hace las veces de firmware de CNC e impresoras 3D a través de una UART física o virtual, lo que permite probar de extremo a extremo el envío de GCode y los flujos de la interfaz del mando CNC sin hardware CNC real. Es compatible con FluidNC (6 ejes, estado en tiempo real de Grbl), Marlin, Repetier y Smoothieware, con simulación de la física de las temperaturas.

### 6. Clientes de comunicación (`tools/`)

Terminales de depuración independientes que reflejan todos los canales de transporte del mando CNC:

| Herramienta | Transporte | Módulo de firmware de destino |
|---|---|---|
| `serial_bridge.py` | UART (relé de dos puertos) | `ESP3DSerialClient` |
| `fluidnc_serial.py` | UART (puerto único) | `ESP3DSerialClient` |
| `fluidnc_ble.py` | BLE GATT `0xFFF0` | `ESP3DBTBleClient` |
| `fluidnc_bt.py` / `grblhal_bt.py` | BT Classic SPP | `ESP3DBTSerialClient` |
| `grblhal_telnet.py` | TCP/Telnet | `ESP3DSocketClient` |
| `ws_transfer_test.py` | WebSocket V1 `/wsdata` | `ESP3DWebsocketClient` |

### 7. Generación de recursos (`tools/`)

Herramientas sin conexión para la conversión y el análisis de fuentes, imágenes y paquetes de idiomas:

- **`tools/fonts/`** — `ttf_to_fnt.py` (TTF→`.fnt` en Python puro mediante FreeType + fontTools) y `font_c_to_fnt.py` (verificación cruzada de `.c` → `.fnt` con `lv_font_conv`)
- **`tools/images/`** — `image_c_to_bin.py` (conversor de referencia de imagen LVGL `.c` → `.bin`)
- **`tools/images_converter/`** — `raw2png.py` / `raws2pngs.py` (ESP32 screen snapshot → PNG)
- **`tools/language_packs/`** — `build_template.py` (genera `template.lng` a partir de las macros `*_defs.inc`) y `audit_translations.py` (detecta referencias `ESP3DLabel::` sin usar o no definidas en todo el código)

### 8. Motor Lua (`components/EspLuaEngine/`)

Un componente integrado de tiempo de ejecución Lua 5.4.7 con un wrapper C++ (`EspLuaEngine`) para admitir scripts en el ESP32. Incluye un script de mantenimiento `cleanLua.py` en el lado del host. Se trata de un componente de firmware; el aspecto de herramientas para el host se limita al script de mantenimiento y a la integración con la compilación.

---

### 9. Configuración de CMake (`CMakeLists.txt`, `cmake/`) — cambios en a14

| Archivo | Cambio |
|---|---|
| `CMakeLists.txt` | Nuevas opciones de placa `ESP32_S3_TOUCH_LCD_1_47`, `ESP32_S3_LCD_1_47B` (16 MB + 8 MB de PSRAM, pantallas de estado pequeñas), `BOARD_DISPLAY_TEST` (puesta en marcha de LCD / táctil sin LVGL), opción de servicio `USB_CDC_DEVICE_SERVICE` (cliente de comandos de dispositivo USB CDC nativo) |
| `cmake/build_config_name.cmake` (nuevo) | Calcula `BUILD_CONFIG_NAME` (por ejemplo `ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc`, más `_LOG_<LEVEL>` cuando los registros están activados), que se usa para `installer/<name>/` y se compila como `ESP3D_BUILD_CONFIG_NAME` (notificado por `[ESP420]`). Se incluye desde `features.cmake` antes de `project()`. Escribe `<build_dir>/build_config_name.txt`, leído por los scripts de compilación de la placa (`installer_config_name()`) |
| `cmake/features.cmake` | `UI_TIER` de la configuración de la placa: `SMALL` → `ESP3D_UI_SMALL` (panel de control autónomo `display/small_ui`, fuentes LVGL integradas, sin partición `ui_resources` y **sin** `ESP3D_DISPLAY_FEATURE`: el núcleo considera la placa sin pantalla); sin definir → la interfaz del mando. Define `USB_CDC_DEVICE_SERVICE` y el valor del backend de registros |
| `cmake/dev_tools.cmake` | Backends de registros documentados del 0 al 5 (5 = USB CDC #1). `ESP3D_LOG_BACKEND` se puede anular con `-DESP3D_LOG_BACKEND=N`. El backend 3 (telnet) es una **compilación de observación**: fuerza el servidor telnet a ON y el cliente de socket WiFi CNC y los servicios de descubrimiento (mDNS, SSDP) a OFF antes de que las opciones se conviertan en defines, por lo que la salida WiFi CNC desaparece; para depurar un WiFi CNC use 1 (SD) o 0 (serie) |
| `cmake/postbuild.cmake` | Escribe un `installer/<variant>/features/<OPTION>.tag` vacío por cada `OPTION()` de nivel superior que esté en ON en esta compilación (lista leída de `CMakeLists.txt`, carpeta recreada en cada compilación), leído por `package_user_resources_kit.py`. El objetivo de la aplicación depende de la subcompilación del bootloader, por lo que la copia de `bootloader.bin` ya no puede ejecutarse primero en una compilación limpia |
| `cmake/sanity_check.cmake` | `USB_CDC_DEVICE_SERVICE`: solo ESP32-S2 / S3, activación explícita en la placa (`BOARD_USB_CDC_DEVICE_SUPPORTED`), exclusivo de `USB_SERIAL_SERVICE`; `ESP3D_LOG_BACKEND=5` requiere `USB_CDC_DEVICE_SERVICE` |

---

## Principales flujos de datos

```mermaid
flowchart LR
    VPY["variants.py (por placa)"] -->|detectado por| BM["build_mgr.py"]
    BM -->|variante de build_one.py| IDF["idf.py (ESP-IDF)"]
    IDF -->|ELF + mapa| SR["size_report.py"]
    SR -->|size_report.txt| INST["installer/variant/"]
    INST -->|agregado por| SUM["installer/size_summary.txt"]

    RC["resources_config.py"] --> GR["generate_resources.py"]
    PNG["resources/*.png"] --> GR
    FC["resources/fonts/**/*.c"] --> GR
    GR --> BIN_PART["ui_resources_*.bin (flash)"]
    GR --> MAN["manifiesto JSON"]
    GR --> HDR["cabeceras C (fuente del firmware)"]
    MAN --> PUK["package_user_resources_kit.py"]
    PUK --> KIT["ui_resources_kit/ (zip del usuario final)"]
```

## Referencias

### Documentación de los componentes principales

- **Descripción general del sistema de compilación:** `CLAUDE.md` § Build System, `cmake/features.cmake`, `cmake/sanity_check.cmake`
- **Formato binario de los recursos de UI y diseño de particiones:** `docs/ui_resources/development.md`
- **Referencia de tokens de la paleta de temas:** `docs/ui_resources/theme_palette.md`
- **Guía de estilo de UI (LVGL):** `docs/ui_resources/ui_style_guide.md`
- **Personalización de los recursos de UI (usuario final):** `docs/user documentation/ui_resources_customization.md`
- **Guía del directorio de herramientas:** `docs/guides/tools.md`
- **Directrices de compilación de placas:** `docs/guides/board_build_guidelines.md`
- **Matriz de recursos por función (restricciones de transporte):** `docs/features/feature_resource_matrix.md`
- **Protocolo binario WebSocket V1:** `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md`
- **Guía de registro:** `docs/guides/esp3d_log_guide.md`

### Consumidores en tiempo de ejecución de los artefactos generados

- `main/display/esp3d_resources.cpp` — carga la partición `ui_resources` en tiempo de ejecución (`IdToFont`, `IdToImg`, `load_font`)
- `main/display/esp3d_ui.cpp` — aplica los tokens de la paleta de temas (`ThemeColors`, `s_parseThemeIniEntry`)
- `main/modules/update/esp3d_update_service.cpp` — aplica los parches de `ui_resources.bin` de la tarjeta SD
- `main/modules/translations/esp3d_translation_service.cpp` — carga los paquetes de idioma `.lng`

## Documentos de diseño (repositorio)

- [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md)


## Módulos relacionados

- [lua_engine](lua_engine.md)
