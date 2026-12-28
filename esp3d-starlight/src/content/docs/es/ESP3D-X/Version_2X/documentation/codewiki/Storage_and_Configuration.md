---
title: "Módulo de almacenamiento y configuración"
---

# Módulo de almacenamiento y configuración

## Propósito

El módulo `Storage_&_Configuration` (`main/modules/`) ofrece un acceso unificado y seguro en el uso de la memoria a todos los datos de almacenamiento persistente y de configuración del mando CNC con ESP32. Abstrae los sistemas de archivos de la flash interna y de la tarjeta SD tras una única API similar a POSIX, gestiona durante el arranque todas las operaciones de actualización de firmware y de recursos procedentes de la tarjeta SD, analiza archivos de configuración de estilo INI y administra el sondeo opcional del hardware de sensores. Todos los demás módulos que leen o escriben archivos —manejadores HTTP, GCode host, pantalla de actualización, servicio de traducción— pasan por esta capa.

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph Consumers
        HTTP[Manejadores HTTP]
        CMD[Comandos ESP\n720 / 740 / 780]
        GH[Host GCode]
        UI[Pantallas de archivos CNC]
        TRANS[Servicio de traducción]
        MACRO[Gestor de macros]
    end

    subgraph Storage_Configuration["Almacenamiento y configuración"]
        direction TB

        GFS["globalFs\nESP3DGlobalFileSystem\n(router de rutas)\nmain/modules/filesystem/esp3d_globalfs.h"]

        subgraph Flash["Backend de memoria flash"]
            FLH["flashFs · ESP3DFlash\nmontaje: /fs\nmain/modules/filesystem/esp3d_flash.h"]
            FATFS["esp_flash_fatFs.cpp\nESP3D_FATFS_FEATURE"]
            LFSF["esp_flash_littleFs.cpp\nESP3D_LITTLEFS_FEATURE"]
        end

        subgraph SD["Backend SD (ESP3D_SD_CARD_FEATURE)"]
            SDDRV["sd · ESP3DSd\nmontaje: /sd\nmain/modules/filesystem/esp3d_sd.h"]
            SPI["esp_sd_spi.cpp\nSD_INTERFACE_TYPE=0"]
            SDIO["esp_sd_sdio.cpp\nSD_INTERFACE_TYPE=1"]
        end

        UPD["ESP3DUpdateService\nmain/modules/update/"]
        CFG["ESP3DConfigFile\nmain/modules/config_file/"]
        SEN["ESP3DSensor\nmain/modules/sensors/\n(dormante - sin SKU activo)"]
    end

    Consumers --> GFS
    GFS -->|"/fs/..."| FLH
    GFS -->|"/sd/..."| SDDRV
    FLH --> FATFS
    FLH --> LFSF
    SDDRV --> SPI
    SDDRV --> SDIO
    UPD --> GFS
    UPD --> CFG
    CFG --> GFS
```

---

## Detalle del submódulo

### 1. Sistema de archivos — Enrutador de rutas de tres niveles

```mermaid
graph LR
    path([argumento de ruta]) --> pfx{¿Prefijo?}
    pfx -->|"/fs/..."| FLASH["flashFs\n(flash interno)"]
    pfx -->|"/sd/..."| SDCARD["sd\n(tarjeta SD)"]
    pfx -->|"/"| ROOT["raíz virtual\nenumera fs/ y sd/"]
    pfx -->|otro| ERR["NULL / false"]
```

**Nivel 1 — Enrutador** (`esp3d_globalfs.h`): Inspecciona el prefijo de la ruta y lo envía al backend correcto. Expone una API unificada de tipo POSIX (`open`, `close`, `exists`, `remove`, `rename`, `opendir`, `readdir`, `stat`, `getSpaceInfo`).

**Nivel 2 — Backends**:
- `ESP3DFlash` (`esp3d_flash.h`): Flash interna, punto de montaje `/fs`, etiqueta de partición `flashfs`. Usa un contador de anidamiento `uint16_t` para el control de acceso.
- `ESP3DSd` (`esp3d_sd.h`): Tarjeta SD, punto de montaje `/sd`. Usa un `pthread_mutex_t` + contador de watchdog para un acceso concurrente y de larga duración seguro.

**Nivel 3 — Implementaciones** (seleccionadas en tiempo de compilación, una por medio):
- Flash: `esp_flash_fatFs.cpp` (`ESP3D_FATFS_FEATURE`) o `esp_flash_littleFs.cpp` (`ESP3D_LITTLEFS_FEATURE`)
- SD: `esp_sd_spi.cpp` (`SD_INTERFACE_TYPE=0`) o `esp_sd_sdio.cpp` (`SD_INTERFACE_TYPE=1`)

---

### 2. Servicio de actualización

Se ejecuta **una sola vez al arrancar**, antes de que LVGL se inicie. Detecta y ejecuta una actualización procedente de la tarjeta SD por ciclo de arranque, en orden de prioridad:

```mermaid
flowchart LR
    P1["① firmware\nesp3dfw.bin\n→ partición OTA"]
    P2["② configuración\nesp3dcnf.ini\n→ NVS"]
    P3["③ recursos\nui_resources.bin\n→ partición ui_resources"]
    P4["④ colores del tema\nesp3dtheme.ini\n→ partición ui_resources"]
    P5["⑤ paquetes de idioma\n/ui_*.lng\n→ partición ui_resources"]
    P6["⑥ parches de recursos\n/esp3dres/*.bin|*.fnt\n→ partición ui_resources"]
    P1 --> P2 --> P3 --> P4 --> P5 --> P6
```

Después de cada actualización, el archivo de origen se renombra a `.ok` (éxito, con los secretos ofuscados en la configuración) o `.bad` (fallo), y el dispositivo se reinicia. El progreso se envía a la pantalla de actualización de LVGL mediante `ESP3DValues`.

---

### 3. Archivo de configuración — Analizador INI

`ESP3DConfigFile` (`esp3d_config_file.h`) es un analizador INI ligero que funciona íntegramente con búferes de tamaño fijo en la pila (sin asignación en el montón). Lo utilizan:

| Llamante | Archivo | Acción |
|---|---|---|
| Servicio de actualización | `/sd/esp3dcnf.ini` | Analizar todos los ajustes → NVS; revocar con los secretos ocultos |
| Servicio de traducción | `/fs/*.lng` | Analizar los pares clave/valor de idioma |
| UIManager | `/sd/esp3dtheme.ini` | Analizar las anulaciones de tokens del tema |
| Gestor de macros | `/fs/macros.ini` | Analizar la lista de macros GCode almacenadas |

Dos modos: **barrido completo con callback** (`processingFunction_t`) o **búsqueda de una sola clave** (`processFile(section, key, buf, size)`). `revokeFile()` sustituye el original de forma atómica por una copia saneada que oculta las claves protegidas (contraseñas, tokens, PIN).

---

### 4. Sensores (dormido)

`ESP3DSensor` (`esp3d_sensor.h`) gestiona la consulta periódica de un sensor de hardware seleccionado en tiempo de compilación: DHT11/22, BMP280/BME280 o ADC analógico. Los resultados se normalizan en `ESP3DSensorData` y se exponen mediante el comando `[ESP210]` y mDNS. **Ninguna placa habilita actualmente `SENSOR_SERVICE`**; es una base reservada para futuras referencias de producto.

---

## Mapa de dependencias

```mermaid
graph TD
    GFS["globalFs\nESP3DGlobalFileSystem"]
    FLH["flashFs\nESP3DFlash"]
    SDDRV["sd\nESP3DSd"]
    UPD["ESP3DUpdateService"]
    CFG["ESP3DConfigFile"]
    SET["ESP3DSettings\n(NVS)"]
    RES["esp3d_resources\n(partición ui_resources)"]
    VAL["ESP3DValues\n(observables)"]
    TRANS["ESP3DTranslationService"]
    UI_SCR["Pantalla de actualización\n(LVGL)"]

    UPD --> GFS
    UPD --> CFG
    UPD --> SET
    UPD --> RES
    UPD --> VAL
    CFG --> GFS
    TRANS --> CFG
    GFS --> FLH
    GFS --> SDDRV
    VAL --> UI_SCR
```

---

## Referencia de los componentes principales

| Componente | Archivo | Descripción |
|---|---|---|
| `ESP3DGlobalFileSystem` | `main/modules/filesystem/esp3d_globalfs.h` | Fachada de enrutado de rutas — punto de entrada preferido para todas las llamadas |
| `ESP3DFlash` | `main/modules/filesystem/esp3d_flash.h` | Controlador del sistema de archivos flash interno |
| `ESP3DSd` | `main/modules/filesystem/esp3d_sd.h` | Controlador del sistema de archivos de la tarjeta SD con watchdog y mutex |
| `esp3d_sd_config_t` | `main/modules/filesystem/esp3d_sd_config.h` | Estructura de configuración de pines/interfaz SD a nivel de placa |
| `ESP3DUpdateService` | `main/modules/update/esp3d_update_service.h` | Orquestador de la actualización por SD en el arranque |
| `ESP3DConfigFile` | `main/modules/config_file/esp3d_config_file.h` | Analizador de archivos estilo INI y revocador |
| `ESP3DSensor` / `ESP3DSensorData` | `main/modules/sensors/esp3d_sensor.h` | Fachada de sondeo de sensores (dormante) |

## Documentación relacionada

- `esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md` — Protocolo del bus SD compartido (cesión de propiedad ESP32 ↔ MCU)
- `docs/guides/esp32_memory_constraints.md` — Presupuesto de heap; reglas de asignación de SD/flash
- `docs/guides/ui_resources_guide.md` — Formato de la partición de recursos de la UI validado por el servicio de actualización
- `docs/ui_resources/development.md` — Formato binario, estructura de partición y mecanismo de parcheo
- `main/core/includes/esp3d_settings.h` — Ajustes NVS leídos por el servicio de actualización y el módulo de sensores
- `main/modules/values/esp3d_values.h` — Sistema observable utilizado para informar del progreso de la actualización a LVGL

## Módulos relacionados

- [sensors](sensors.md)


## Documentos de diseño (repositorio)

- [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md)
- [update_ota.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/update_ota.md)
