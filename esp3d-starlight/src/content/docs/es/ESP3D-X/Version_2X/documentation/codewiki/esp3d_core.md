---
title: "esp3d_core"
---

# esp3d_core

El módulo `esp3d_core` es la capa fundamental del firmware ESP3D-X. Es el responsable del ciclo de vida de arranque del firmware, de todos los ajustes persistentes, del bus de mensajes entre módulos, del despachador de comandos `[ESP...]`, de la capa de abstracción de hardware, de las utilidades de pantalla LVGL (incluida la instantánea de pantalla), de un historial de mensajes de diagnóstico de todo el sistema y de un conjunto de utilidades de cadenas seguras en cuanto a la memoria. Todos los demás módulos dependen de los servicios definidos aquí.

---

## Tabla de contenidos

1. [Descripción general de la arquitectura](#descripción-general-de-la-arquitectura)
2. [Componentes](#componentes)
   - [ESP3DX — Bootstrap](#esp3dx--arranque)
   - [ESP3DSettings — Ajustes persistentes NVS](#esp3dsettings--ajustes-persistentes-nvs)
   - [ESP3DJsonSettings — Analizador de configuración INI / JSON](#esp3djsonsettings--analizador-de-configuración-ini--json)
   - [ESP3DClient y ESP3DMessage — Bus de mensajes](#esp3dclient-y-esp3dmessage--bus-de-mensajes)
   - [ESP3DCommands — Despachador de comandos](#esp3dcommands--dispatcher-de-comandos)
   - [esp3d_hal / Esp3dTimout — Abstracción de hardware](#esp3d_hal--esp3dtimout--abstracción-de-hardware)
   - [Utilidades LVGL — Instantánea y control del temporizador](#utilidades-de-lvgl--instantánea-y-control-de-temporizadores)
   - [Historial de mensajes del sistema](#historial-de-mensajes-del-sistema)
   - [esp3d_string — Utilidades de cadenas](#esp3d_string--utilidades-de-cadenas)
3. [Gráfico de dependencias entre componentes](#gráfico-de-dependencias-de-los-componentes)
4. [Secuencia de inicialización](#secuencia-de-inicialización)
5. [Flujo de datos del bus de mensajes](#flujo-de-datos-del-bus-de-mensajes)
6. [Flujo del sistema de ajustes](#flujo-del-sistema-de-ajustes)
7. [Flujo de captura de instantáneas](#flujo-de-captura-de-instantáneas)
8. [Restricciones de memoria y seguridad entre hilos](#restricciones-de-memoria-y-seguridad-entre-hilos)
9. [Referencia de tipos clave](#referencia-de-tipos-clave)
10. [Documentación relacionada](#documentación-relacionada)

---

## Descripción general de la arquitectura

```mermaid
graph TB
    subgraph esp3d_core["esp3d_core - Plataforma principal e infraestructura"]
        direction TB
        ESP3DX["ESP3DX\nCiclo de vida de arranque"]
        Settings["ESP3DSettings\nAjustes respaldados por NVS"]
        JsonSettings["ESP3DJsonSettings\nAnalizador de configuración INI / JSON"]
        Client["ESP3DClient\nColas de mensajes (RX/TX)"]
        Message["ESP3DMessage\nEstructura portadora de mensajes"]
        Commands["ESP3DCommands\nDespachador de comandos [ESP...]"]
        HAL["esp3d_hal\nHAL · temporización · Esp3dTimout"]
        LvglUtils["esp3d_lvgl\nInstantánea · pausa/reanudación del temporizador"]
        SysMsg["Historial de mensajes del sistema\nBúfer circular + hook de log"]
        StringUtils["esp3d_string\nUtilidades de cadenas (thread-local)"]
    end

    entry_point["entry_point\nmain/main.cpp"] -->|"ESP3DX::begin()"| ESP3DX
    ESP3DX --> Settings
    ESP3DX --> Client
    ESP3DX --> Commands

    Commands --> Settings
    Commands --> Client
    Client --> Message

    LvglUtils -->|"instantánea → sd"| Storage["Almacenamiento y configuración\n(esp3d_sd)"]
    SysMsg -->|"set_value()"| Values["valores\nESP3DValues"]
    SysMsg -->|"hook de log"| Log["esp3d_log"]

    Commands -->|"ESP900/ESP901/..."| CNCModules["Módulos CNC / Transporte"]
    Settings -->|"lectura/escritura NVS"| NVS[("NVS en flash")]
    JsonSettings -->|"archivo INI"| FlashFS[("Grabar FS / SD")]
```

---

## Componentes

### ESP3DX — Arranque

**Archivo:** `main/core/includes/esp3d_x.h`

`ESP3DX` es el único propietario del ciclo de vida de nivel superior de todo el firmware. Se instancia una sola vez (`main/main.cpp → app_main`) y expone solo dos métodos:

| Método | Descripción |
|--------|-------------|
| `begin()` | Inicializa todos los subsistemas en orden de dependencias (ver más abajo) |
| `end()` | Stub, devuelve `true` (no se apaga nada) |

La clase está marcada como `final` — no está pensada para ser derivada. Actúa como raíz de composición: nada del orden interno de arranque se filtra a otros módulos.

```mermaid
sequenceDiagram
    participant main as app_main
    participant X as ESP3DX
    participant S as ESP3DSettings
    participant V as ESP3DValues
    participant UI as interfaz (esp3dXui / esp3dSmallUi)
    participant ST as esp3dXstream
    participant N as esp3dXnetwork

    main->>X: begin()
    X->>X: registrar el motivo del reinicio, nvs_flash_init(), board_init()
    X->>S: validar el esquema de NVS (restablecer a los valores predeterminados si no es válido)
    X->>X: servicios opcionales: sonido, Lua, sensor, serie USB, cámara
    X->>X: grabar FS + SD, detectar actualización pendiente (aún sin ejecutarla)
    X->>V: initialize()
    X->>UI: traducciones + tarea de la interfaz (o panel de Small UI)
    X->>X: ejecución de la actualización sin interfaz o controlada desde la interfaz, y luego reinicio
    X->>ST: begin() - cliente de salida CNC y host gcode
    X->>X: cliente de dispositivo USB CDC (comandos de PC, cuando está habilitado)
    X->>N: begin() - WiFi / BT
    X-->>main: éxito
```

Notas sobre el orden actual:

- El **motivo de reinicio** se registra a propósito a nivel de error (visible en cualquier nivel de registro).
- Con pantalla, un motivo de reinicio **inesperado** también se añade al historial de mensajes del sistema de la pantalla como error, `Unexpected reboot: <reason>` (`UIManager::initialize()`), para que pueda leerse en compilaciones de producción donde `esp3d_log` se compila fuera. Los arranques normales no se reportan: encendido, pin de reinicio, `esp_restart()`, despertar por sueño profundo, reinicio USB / JTAG (grabación o herramientas de depuración). Caso típico: `BROWNOUT` = caída de la tensión de alimentación (hub/cable USB débil, batería baja), no un fallo del firmware.
- Una actualización pendiente (firmware, configuración, recursos, parches de recursos) solo se **detecta** antes de que se inicie la interfaz; con pantalla, la pantalla de actualización la ejecuta después de que se renderice el primer fotograma (`waitFirstFrameRendered()`); sin pantalla, se ejecuta solo con registro. El nivel Small UI no tiene pantalla de actualización: muestra el progreso mediante los valores `update_progress` / `update_status`.
- **Dispositivo USB CDC** (`ESP3D_USB_CDC_DEVICE_FEATURE`): cuando no es la salida CNC, el cliente de comandos del PC en CDC #0 se inicia después del stream; un fallo no hace fallar el arranque. `[ESP935]DISABLE` mantiene el cliente detenido, pero el controlador permanece instalado (el puerto de registro en CDC #1 sigue funcionando). Cuando es la salida CNC (`[ESP950]USB-CDC`), el stream ya lo ha iniciado.
- `esp3d_heap_milestone()` registra el heap después de cada etapa (`after_nvs_board`, `after_fs`, `after_lvgl_ui`, `after_gcode_stream`, `before_network_task`, `boot_complete`).

> Ver [entry_point.md](entry_point.md) para el contexto de `app_main`.

---

### ESP3DSettings — Ajustes persistentes NVS

**Archivos:** `main/core/includes/esp3d_settings.h`

`ESP3DSettings` almacena toda la configuración del firmware en el almacenamiento no volátil (NVS) de ESP-IDF. Es la **única fuente de verdad** de todo el estado persistente: ningún otro módulo escribe directamente en NVS.

#### Principios de diseño

- **Acceso seguro por tipo** — métodos de lectura/escritura separados por tipo (`byte`, `uint32`, `string`, `IP`).
- **Escrituras seguras para hilos** — un `pthread_mutex_t` serializa las secuencias de escritura+commit de NVS y `reset()`. Las lecturas no requieren bloqueo porque NVS es internamente seguro para hilos y devuelve siempre el valor antiguo o nuevo confirmado, nunca una lectura parcial.
- **Versionado del esquema** — `checkSchemaVersion()` detecta diseños de NVS obsoletos tras una actualización de firmware y provoca un restablecimiento a los valores predeterminados. El propio `reset()` escribe la versión del esquema una vez almacenados los valores predeterminados: sin ello, el siguiente arranque veía la versión 0 (desajuste mayor) y restablecía de nuevo, perdiendo todos los ajustes modificados desde el primer restablecimiento (p. ej., el cliente de salida elegido en el primer arranque tras un borrado de flash).
- **Validación** — toda escritura pública está condicionada por un método de validación antes de tocar NVS. Ejemplos de reglas según la compilación:
  - `esp3d_radio_mode` solo acepta los modos de radio compilados en la compilación (off, WiFi STA / AP / setup AP, serie BT, BLE); `esp3d_fallback_mode` (compilaciones WiFi) solo acepta off, STA, setup AP, AP limitado y serie BT;
  - las listas de paso de jog / feedrate (`esp3d_<axis>_jog_steps` / `_jog_feedrates`) aceptan las etiquetas de sección `mm` / `in` (sin distinguir mayúsculas) además de los números; ver [jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md);
  - `esp3d_jog_wheel_sensitivity` (compilaciones con codificador, objetivos CNC) acepta 0–100 (0 = jog por pasos clásico).
- **Ajustes de IP** — `readUint32()` también lee ajustes `ip_t` en compilaciones WiFi (y devuelve la IP predeterminada si falla); la API de ajustes devolvía antes un valor incorrecto para ellos.

#### Índice de ajustes

Los ajustes se enumeran en `ESP3DSettingIndex` (generado a partir de archivos X-macro `.inc`). Esto mantiene la cabecera corta a la vez que permite que los ajustes de objetivos específicos de placa extiendan el enum sin modificar el código compartido.

```mermaid
classDiagram
    class ESP3DSettingDescription {
        +ESP3DSettingIndex index
        +const char* nvs_key
        +ESP3DSettingType type
        +uint16_t size
        +const char* default_val
        +const char* ini_section
        +const char* ini_key
    }

    class ESP3DSettings {
        +bool begin()
        +uint8_t readByte(index)
        +uint32_t readUint32(index)
        +const char* readString(index, buf, len)
        +bool writeByte(index, value)
        +bool writeUint32(index, value)
        +bool writeString(index, value)
        +bool isValidStringSetting(value, index)
        +bool reset()
        -pthread_mutex_t _mutex
        -bool writeByte_nolock(index, value)
        -bool writeUint32_nolock(index, value)
    }

    ESP3DSettings --> ESP3DSettingDescription : usa la tabla
    ESP3DSettings --> NVS : lectura/escritura
```

#### Tipos de ajustes

| `ESP3DSettingType` | Almacenamiento | Notas |
|--------------------|---------|-------|
| `byte_t`           | 1 byte  | Enums, indicadores |
| `integer_t`        | 4 bytes | Números de puerto, velocidades de baudios |
| `string_t`         | variable| SSIDs, nombres de host, contraseñas |
| `ip_t`             | 4 bytes | IP almacenada como `uint32_t` |
| `float_t`          | ≤15 caracteres | Almacenado como cadena ASCII |
| `mask` / `bitsfield` | variable | Indicadores de funciones |

#### Instancia global

```cpp
extern ESP3DSettings esp3dXsettings;
```

---

### ESP3DJsonSettings — analizador de configuración INI / JSON

**Archivo:** `main/core/includes/esp3d_json_settings.h`

`ESP3DJsonSettings` lee y escribe valores de sección/clave en archivos de configuración de estilo INI (almacenados en la memoria flash o en la SD). Lo utiliza el **servicio de actualización** para aplicar ajustes desde un archivo de configuración facilitado por el usuario sin necesidad de una grabación completa.

| Método | Descripción |
|--------|-------------|
| `readString(section, key)` | Devuelve el valor de cadena para `[section] key =` |
| `writeString(section, key, value)` | Guarda de forma persistente un valor en el archivo |

Un `pthread_mutex_t` protege el estado interno de análisis (`_value`, `_valueIndex`) durante toda la duración tanto de `readString` como de `writeString` — el mutex debe mantenerse retenido mientras se recorre el archivo, ya que de lo contrario dos tareas podrían corromper el estado compartido del analizador.

`ESP3DParseError` comunica a quienes lo llaman motivos de error estructurados en lugar de un simple booleano.

```cpp
extern ESP3DJsonSettings esp3dXJsonSettings;
```

> Relacionado: [Módulo de almacenamiento y configuración](Storage_and_Configuration.md) (el servicio de actualización lo utiliza para aplicar parches INI desde SD).

---

### ESP3DClient y ESP3DMessage — Bus de mensajes

**Archivo:** `main/core/includes/esp3d_client.h`

Estos dos tipos son la base de toda la comunicación entre módulos del firmware. Cada transporte (Serie, BT, USB, Socket, WebSocket) y cada servicio que produce o consume datos hereda de `ESP3DClient`.

#### ESP3DMessage

Un único paquete portador de datos que se transmite entre componentes:

```cpp
struct ESP3DMessage {
    uint8_t*                 data;
    size_t                   size;
    ESP3DClientType          origin;       // Sender identity
    ESP3DClientType          target;       // Intended receiver
    ESP3DAuthenticationLevel authentication_level;
    ESP3DRequest             request_id;   // HTTP request handle or numeric ID
    ESP3DMessageType         type;         // head | core | tail | unique
    ESP3DMessagePriority     priority;     // normal → back of queue; high → front
};
```

- `origin` / `target` utilizan `ESP3DClientType` (un enum con todos los tipos de transporte/servicio).
- `type` admite la transmisión en varias partes: `head` abre una respuesta, `core` transporta fragmentos de la carga útil, `tail` la cierra y `unique` es un mensaje autocontenido.
- **Prioridad**: los mensajes `high` se insertan al **principio** de la cola de TX mediante `addFrontTxData()`, lo que les permite enviarse de inmediato por delante de los mensajes normales que están en cola.

#### ESP3DClient

Un gestor de cola bidireccional. Cada transporte concreto hereda de él:

```mermaid
classDiagram
    class ESP3DClient {
        +bool addRxData(msg)
        +bool addTxData(msg)
        +bool addFrontTxData(msg)
        +bool enqueueTxByPriority(msg)
        +ESP3DMessage* popRx()
        +ESP3DMessage* popTx()
        +bool clearRxQueue()
        +bool clearTxQueue()
        +size_t getRxMsgsCount()
        +size_t getTxMsgsCount()
        +static ESP3DMessage* newMsg(...)
        +static void deleteMsg(msg)
        +static ESP3DMessage* copyMsg(msg)
        -deque~ESP3DMessage*~ _rx_queue
        -deque~ESP3DMessage*~ _tx_queue
        -pthread_mutex_t* _rx_mutex
        -pthread_mutex_t* _tx_mutex
        -size_t _rx_max_size
        -size_t _tx_max_size
    }

    class ESP3DSerialClient { }
    class ESP3DBTSerialClient { }
    class ESP3DSocketClient { }
    class ESP3DWebsocketClient { }

    ESP3DClient <|-- ESP3DSerialClient
    ESP3DClient <|-- ESP3DBTSerialClient
    ESP3DClient <|-- ESP3DSocketClient
    ESP3DClient <|-- ESP3DWebsocketClient
```

> Consulte [Communication_Transports.md](Communication_Transports.md) para ver las implementaciones de transporte.

#### Disciplina de cola

```mermaid
flowchart LR
    Producer -->|"prioridad normal"| BackOfQueue["Cola TX\n(atrás)"]
    Producer -->|"prioridad alta"| FrontOfQueue["Cola TX\n(delante)"]
    FrontOfQueue --> Dispatcher
    BackOfQueue --> Dispatcher
    Dispatcher -->|"popTx()"| Transport
```

- Los tamaños máximos de cola se establecen por cliente mediante `setRxMaxSize()` / `setTxMaxSize()` (1024 bytes de forma predeterminada).
- `purgeRxByOrigin()` / `purgeTxByOrigin()` permiten un vaciado selectivo cuando un transporte se desconecta.
- `addRxData()` / `addTxData()` capturan `std::bad_alloc` de la deque y registran el total libre + el bloque más grande.

#### Control de admisión con poca memoria

Cada transporte llama a `ESP3DClient::rxAdmit(origin, data, size)` en su `pushMsgToRxQueue()`, **antes de cualquier asignación**. Umbrales (`main/core/esp3d_client.cpp`): reserva de 6144 B libres / 2048 B de bloque más grande; suelo mínimo para el enlace CNC 3072 / 1024 B.

| Origen | Montón por encima de la reserva | Por debajo de la reserva | Por debajo del suelo mínimo del CNC |
|---|---|---|---|
| Enlace CNC (cliente de salida) | admitido | solo se admiten las líneas vitales (`ok`, `error`, `ALARM:`, banner `Grbl…`, informes de estado `<…>`); se omiten los ecos, `[MSG:…]`, `[GC:…]` | también se rechazan las líneas vitales: saturación de memoria (desbordamiento) |
| Cualquier otra entrada | admitido | rechazado; dentro de una ráfaga (otra línea < 500 ms antes) o el 3.er rechazo en 1 s → desbordamiento, de lo contrario solo se descarta esta línea (descarte aislado) | — |

Un desbordamiento (`esp3d_rx_overflow_raise()`) **cierra la entrada**: se rechaza toda entrada excepto el enlace CNC hasta Restart / Recover (`esp3d_rx_input_reopen()`), excepto los comandos de tiempo real de seguridad individuales (`! ~ ? 0x18 0x85`, `esp3d_rx_is_safety_realtime()`). El mismo archivo contiene las otras banderas de línea perdida sin asignación de memoria que lee la tarea host de gcode: `esp3d_rx_line_lost()` / `esp3d_rx_buffer_lost()` (línea perdida tras la admisión, por origen), `esp3d_tx_line_lost()` (línea para el controlador no enviada). Reacciones del host: [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) "Lost Lines, Input Overflow and Resets"; diseño: [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) §3.

---

### ESP3DCommands — Dispatcher de comandos

**Archivo:** `main/core/includes/esp3d_commands.h`

`ESP3DCommands` analiza y enruta los comandos `[ESPNNN]` recibidos de cualquier transporte. Es el punto de entrada unificado para toda la configuración y el control del firmware mediante el conjunto de comandos de ESP3D.

#### Flujo de despacho

```mermaid
flowchart TD
    RX["ESP3DMessage entrante\nde cualquier transporte"] --> Check{"is_esp_command()"}
    Check -->|"No"| GCode["Reenviar al host GCode"]
    Check -->|"Sí"| Auth{"Comprobación del\nnivel de autenticación"}
    Auth -->|"Fallo"| AuthErr["dispatchAuthenticationError()"]
    Auth -->|"Éxito"| Exec["execute_internal_command(cmd, pos, msg)"]
    Exec --> Handler["Manejador específico\nde ESP0 … ESP950"]
    Handler --> Dispatch["dispatch() → cola TX del cliente de destino"]
```

- `is_esp_command()` busca el prefijo `[ESP` en el búfer de mensajes.
- `get_param()` / `hasTag()` extraen los parámetros con nombre de la cadena del comando.
- `dispatch()` está sobrecargado para aceptar búferes sin procesar, cadenas C o un `ESP3DMessage*` completo.
- `dispatchAnswer()` formatea los mensajes de respuesta JSON o de texto sin formato.
- `_lastESP3DCmdOrigin` descarta el `\n`/`\r` final **solo en el mismo transporte** que envió el comando, lo que evita que un salto de línea suelto en la serie se descarte de forma silenciosa por culpa de un comando BT.
- `checkCommandChannelLine(level, msg, size)` (compilaciones de autenticación) controla los canales de comandos que no tienen registro de sesión: la consola UART0 y el cliente de dispositivo USB CDC conservan su propio `level`. Un `pwd=` en un comando ESP establece el nivel (una contraseña incorrecta da acceso como guest); en otra línea solo puede iniciar sesión como guest. La línea se rechaza cuando el nivel es guest y no es un comando ESP. Consulte [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md) §2.2.
- **Eco de depuración serie** de las líneas CNC (cuando la serie no es el cliente de salida): los informes de estado `<…>` del cliente de socket / WebSocket no se repiten (llegan cada ~200 ms), salvo la respuesta a un `?` escrito en la consola serie dentro del último segundo; un final de línea aislado se omite solo cuando sigue a otra línea omitida (FluidNC envía `\r\n`, dividido en dos por el transporte).
- `ESP3DClientType::usb_cdc_device` (18) es el cliente nativo de dispositivo USB CDC (`ESP3D_USB_CDC_DEVICE_FEATURE`): `dispatch()` lo envía a `usbCdcDeviceClient.process()` y rechaza el mensaje cuando el cliente no se ha iniciado.

#### Descripción general del rango de comandos

| Rango | Área |
|-------|------|
| ESP0 | Ayuda / lista de comandos |
| ESP100–ESP115 | Configuración de radio y red (STA / AP, IP, nombre de host, modo de radio, `[ESP109]` STAs rejoin desde el modo de configuración alternativo) |
| ESP120–ESP135 | HTTP, servidor de sockets, cliente CNC-over-IP (socket TCP / WebSocket) |
| ESP140 | Hora / NTP |
| ESP160–ESP190 | Servidor WebSocket, cámara, WebDAV |
| ESP200–ESP216 | Tarjeta SD, sensor, salida de estado de la pantalla, instantánea de la pantalla |
| ESP250–ESP290 | Sonido, brillo, orientación, tema, retardo |
| ESP300–ESP301 | Scripts de Lua (ejecución, estado / control) |
| ESP400–ESP460 | Ajustes, escaneo de AP, estado (`[ESP420]`, incl. variante de compilación), pool de memoria LVGL, `[ESP444]` RESET / RESTART / FACTORY (arranque en la aplicación de fábrica), descubrimiento de ESP3D y CNC-over-IP (mDNS), idioma de la interfaz |
| ESP500–ESP555 | Autenticación / contraseñas |
| ESP600–ESP610 | Notificaciones push |
| ESP700–ESP800 | Sistemas de archivos Flash / SD / globales, streaming de archivos y sus scripts, versión del firmware |
| ESP900–ESP950 | Serie y USB serie, zumbador, cliente nativo de dispositivo USB CDC (`[ESP935]`), cliente de salida predeterminado (`[ESP950]`, incl. `USB-OTG` / `USB-CDC`) |

> Las implementaciones individuales de los comandos están en [esp3d_commands.md](esp3d_commands.md).

#### Instancia global

```cpp
extern ESP3DCommands esp3dCommands;
```

---

### esp3d_hal / Esp3dTimout — Abstracción de hardware

**Archivo:** `main/core/includes/esp3d_hal.h`

El espacio de nombres `esp3d_hal` envuelve las primitivas de temporización de FreeRTOS para que el resto del firmware no llame directamente a las API de ticks de ESP-IDF.

| Función / Clase | Descripción |
|-----------------|-------------|
| `esp3d_hal::millis()` | Milisegundos desde el arranque (`int64_t`) |
| `esp3d_hal::micros()` | Microsegundos desde el arranque (`int64_t`) |
| `esp3d_hal::seconds()` | Segundos desde el arranque (`int64_t`) |
| `esp3d_hal::getEfuseMac()` | Dirección MAC única de 64 bits del chip |
| `esp3d_hal::wait(ms)` | Retardo bloqueante — mínimo `ESP3D_MINIMAL_WAIT` (10 ms = 1 tick de FreeRTOS a 100 Hz). `wait(0)` = `taskYIELD()` puro. Un valor inferior a un tick solo produce una cesión y registra un error (tripwire) |
| `esp3d_hal::resetReason()` | Motivo legible del último reinicio (encendido, pin externo, reinicio por software, PANIC, watchdog de interrupción / de tarea / otro, suspensión profunda, BROWNOUT, SDIO). Se registra durante el arranque y se informa mediante la depuración de `[ESP420]`, para distinguir un problema de cable / alimentación de un fallo o de un watchdog |
| `Esp3dTimout` | Objeto de tiempo de espera RAII |

#### `Esp3dTimout`

```cpp
class Esp3dTimout final {
public:
    Esp3dTimout(int64_t timeout);   // timeout in milliseconds
    bool isTimeout();               // true if elapsed > timeout
    void reset();                   // restart the timer
};
```

**Uso típico:**

```cpp
Esp3dTimout t(5000); // 5-second timeout
while (!t.isTimeout()) {
    if (done()) { break; }
    esp3d_hal::wait(ESP3D_MINIMAL_WAIT);
}
```

#### Constantes de espera

| Constante | Valor | Significado |
|----------|-------|---------|
| `ESP3D_MINIMAL_WAIT` | 10 ms | Sueño real más corto (1 tick de FreeRTOS) |
| `ESP3D_ONLY_YIELD` | 0 ms | Cesión pura — sin retardo, sin alimentación de IDLE |

---

### Utilidades de LVGL — Instantánea y control de temporizadores

**Archivos:** `main/core/esp3d_lvgl.cpp`, `main/core/includes/esp3d_lvgl.h`

Estas utilidades conectan el motor de visualización LVGL con el resto del firmware para dos necesidades concretas: **pausar todos los temporizadores de LVGL** antes de una captura de pantalla y **capturar una instantánea de pantalla completa** en un archivo de la SD.

> ⚠️ Todas las operaciones de LVGL se ejecutan en el **núcleo 1** bajo la tarea de LVGL. Estas utilidades no deben llamarse nunca desde una ISR de alta frecuencia ni desde una tarea que no sea LVGL sin una sincronización adecuada.

#### Gestión de temporizadores

| Función | Descripción |
|----------|-------------|
| `lv_timer_pause_all()` | Itera todos los temporizadores activos de LVGL y pausa cada uno; guarda sus identificadores (hasta `MAX_TRACKED_TIMERS = 32`). Idempotente — es seguro llamarlo cuando ya están pausados. |
| `lv_timer_resume_all()` | Reanuda solo los temporizadores pausados por la llamada anterior; valida cada identificador con `lv_timer_is_valid()` antes de reanudar. |
| `lv_timer_is_valid(timer)` | Recorre la lista de temporizadores de LVGL para verificar que un identificador sigue activo. |

#### Función de instantánea (`ESP3D_SNAPSHOT_FEATURE`)

Una máquina de estados protegida por un mutex captura cada píxel del callback de volcado de LVGL en un archivo binario en la SD:

```mermaid
stateDiagram-v2
    [*] --> Uninitialised
    Uninitialised --> Ready: esp3d_snapshot_init()
    Ready --> Capturing: esp3d_snapshot(filename)
    Capturing --> Ready: captura completa / error / abortada
    Ready --> [*]: esp3d_snapshot_deinit()

    state Capturing {
        [*] --> Phase1_Prepare: abrir archivo SD, escribir cabecera
        Phase1_Prepare --> Phase2_Config: establecer expected_pixels, ongoing=true
        Phase2_Config --> Phase3_Capture: lv_obj_invalidate + lv_refr_now
        Phase3_Capture --> Phase4_Finalise: todos los píxeles capturados o tiempo de espera agotado (5 s)
        Phase4_Finalise --> [*]: cerrar archivo, borrar el estado
    }
```

**Formato de archivo (`raw_header_t`):**

```c
typedef struct {
    char     signature[4];  // "E3D\0"
    uint32_t width;         // horizontal resolution
    uint32_t height;        // vertical resolution
    uint32_t format;        // 0 = RGB565, 1 = RGB888
    uint32_t reserved;
} __attribute__((packed)) raw_header_t;
```

Los datos de píxeles siguen a la cabecera como píxeles empaquetados sin procesar (2 bytes/píxel para RGB565, 4 bytes/píxel para RGB888). Las herramientas de conversión de `tools/images_converter/` pueden convertirlos a PNG.

> **Particularidad conocida de LVGL:** con el controlador ILI9341 con `LV_COLOR_DEPTH == 16`, `sizeof(lv_color_t)` informa de 3 bytes (incorrecto). El código de instantáneas fuerza `bytes_per_pixel = 2` para RGB565. Volver a comprobarlo en cualquier actualización de LVGL.

| API | Descripción |
|-----|-------------|
| `esp3d_snapshot_init()` | Creación única del mutex |
| `esp3d_snapshot(filename)` | Dispara la captura; bloquea hasta que termine o se agote el tiempo de espera |
| `esp3d_snapshot_is_active()` | Consultar desde otras tareas |
| `esp3d_snapshot_abort()` | Cancelar una captura en curso |
| `esp3d_snapshot_deinit()` | Liberar el mutex |
| `esp3d_snapshot_estimate_size()` | Calcular el tamaño de archivo esperado antes de la captura |

---

### Historial de mensajes del sistema

**Archivos:** `main/core/esp3d_system_message_history.cpp`, `main/core/includes/esp3d_system_message_history.h`

Un búfer circular (máximo 20 entradas) seguro para hilos con mensajes de diagnóstico locales del mando CNC, distinto de los mensajes del firmware de CNC. La interfaz lo utiliza para mostrar advertencias de arranque, fallos en la carga de recursos y errores de personalización de temas.

#### Tipos de mensajes

```cpp
enum class ESP3DSystemMessageType : uint8_t {
    info    = 0,
    warning = 1,
    error   = 2
};

struct ESP3DSystemMessage {
    ESP3DSystemMessageType type;
    std::string content;
};
```

#### API

| Función | Descripción |
|----------|-------------|
| `esp3d_system_message_add(type, content)` | Añade al búfer circular; notifica a la interfaz mediante `ESP3DValues` |
| `esp3d_system_message_clear()` | Vacía el búfer; borra el valor de la interfaz |
| `esp3d_system_message_get_history()` | Devuelve una **copia instantánea** bajo bloqueo — nunca iterar directamente la deque activa |
| `esp3d_system_message_hook_log_errors()` | Registra un hook de `esp3d_log`: cada llamada a `esp3d_log_e()` en cualquier punto del firmware se reenvía automáticamente aquí como un mensaje `error` |

Los fallos de asignación se absorben: `std::bad_alloc` en `push_back` o en la copia instantánea se captura y solo se cuenta (`s_drop_count`). La ruta de añadido no registra nada por sí misma: se ejecuta desde el hook de errores de log mientras se mantiene el mutex de log, por lo que llamar a `esp3d_log` allí provocaría un autobloqueo.

#### Integración con ESP3DValues

Cada operación `add` / `clear` llama a:

```cpp
esp3dXValues.set_value(ESP3DValuesIndex::local_message_history, content);
```

Esto activa a cualquier suscriptor de la interfaz (p. ej., la pantalla de estado del firmware) sin sondeo. El mutex que protege el búfer circular **nunca está retenido** durante la llamada a `set_value()`: el sistema Values tiene su propio bloqueo, y un bloqueo anidado provocaría un interbloqueo.

```mermaid
flowchart LR
    AnyModule -->|"esp3d_log_e(...)"| LogEngine["esp3d_log"]
    LogEngine -->|"onLogHook(ERROR, msg)"| SysHistory["Historial de mensajes del sistema\n(búfer circular, máx. 20)"]
    SysHistory -->|"set_value(local_message_history)"| Values["ESP3DValues\n(observable)"]
    Values -->|"callback de suscriptor"| UIScreen["Pantalla de estado del firmware\n/ cualquier suscriptor"]
```

> Consulte [esp3d_log.md](esp3d_log.md) para conocer la API de registro de hooks. Consulte [values.md](values.md) para el sistema observable.

---

### esp3d_string — utilidades de cadenas

**Archivo:** `main/core/esp3d_string.cpp`

Un conjunto de funciones auxiliares que se utilizan en todo el firmware para formatear y manipular cadenas. Todas las funciones que devuelven punteros usan **búferes estáticos `thread_local`**: los punteros devueltos siguen siendo válidos hasta que se vuelva a llamar a la misma función **desde el mismo hilo**. No almacene estos punteros entre tareas ni más allá de una segunda llamada.

#### Funciones

| Función | Descripción |
|----------|-------------|
| `set_precision(str, precision)` | Formatea una cadena de coma flotante con `N` decimales |
| `str_replace(str, old, new)` | Sustituye todas las apariciones de una subcadena |
| `str_trim(str)` | Elimina los espacios en blanco iniciales y finales |
| `str_toUpperCase(str*)` | Mayúsculas en el propio lugar (`std::string`) |
| `str_toLowerCase(str*)` | Minúsculas en el propio lugar (`std::string`) |
| `formatBytes(bytes)` | Cadena de tamaño legible para personas (`B`, `KB`, `MB`, `GB`) |
| `urlDecode(text)` | Decodifica con porcentaje una cadena de URL |
| `urlEncode(text)` | Codifica con porcentaje una cadena de URL |
| `endsWith(str, endpart)` | Comprobación del sufijo |
| `startsWith(str, startPart)` | Comprobación del prefijo |
| `getContentType(filename)` | Asocia la extensión del archivo con el tipo MIME |
| `find(str, sub, start)` | Búsqueda de subcadenas hacia adelante |
| `rfind(str, sub, start)` | Búsqueda de subcadenas hacia atrás |
| `getPathFromString(str)` | Extrae la ruta del directorio (elimina el nombre del archivo) |
| `getFilenameFromString(str)` | Extrae el nombre del archivo (gestiona la `/` final) |
| `getTimeString(time, isGMT)` | Formatea `time_t` como RFC 1123 (GMT) o ISO 8601 (local) |
| `generateUUID(seed)` | Genera un UUID pseudoaleatorio de 36 caracteres |
| `expandString(s, formatspace)` | Expande las macros `%ESP_IP%`, `%ESP_NAME%`, `%ESP_DATETIME%` |
| `char_toUpperCase(char*)` | Mayúsculas en el propio lugar (cadena C) |

#### Modelo de seguridad entre hilos

```mermaid
flowchart TD
    TaskA["Tarea A\nLlama a str_trim()"] --> TLSA["búfer thread_local A"]
    TaskB["Tarea B\nLlama a str_trim()"] --> TLSB["búfer thread_local B"]
    TLSA -.->|"Independiente"| TLSB
```

Cada tarea de FreeRTOS tiene su propia copia de cada búfer `thread_local`. Dos tareas pueden llamar a la misma función auxiliar de forma concurrente sin condiciones de carrera. Dentro de una tarea, una segunda llamada **sobrescribe** el resultado anterior.

> ⚠️ Las operaciones de `std::string` en estas utilidades pueden lanzar `std::bad_alloc` cuando se agota la memoria del heap. Todas las funciones capturan esto y devuelven un valor alternativo seguro (normalmente, la entrada original), en cumplimiento de las [Restricciones de memoria](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) del proyecto.

---

## Gráfico de dependencias de los componentes

```mermaid
graph TD
    ESP3DX --> ESP3DSettings
    ESP3DX --> ESP3DClient
    ESP3DX --> ESP3DCommands
    ESP3DX --> LvglUtils["utilidades esp3d_lvgl"]
    ESP3DX --> SysMsg["Historial de mensajes del sistema"]

    ESP3DCommands --> ESP3DSettings
    ESP3DCommands --> ESP3DClient
    ESP3DCommands --> StringUtils["esp3d_string"]

    ESP3DClient --> ESP3DMessage

    SysMsg --> Values["ESP3DValues\n(módulo values)"]
    SysMsg --> LogEngine["esp3d_log"]

    LvglUtils --> HAL["esp3d_hal"]
    LvglUtils --> SDCard["esp3d_sd\n(escritura de snapshot)"]

    ESP3DJsonSettings --> FlashFS["Flash FS"]
    ESP3DSettings --> NVS[("NVS Flash")]

    StringUtils --> HAL
    StringUtils -.->|"opcional"| WiFi["ESP3DWifiClient\n(expansión de IP/hostname)"]
    StringUtils -.->|"opcional"| Time["TimeService\n(expansión de datetime)"]

    subgraph External
        NVS
        FlashFS
        SDCard
        Values
        LogEngine
        WiFi
        Time
    end
```

---

## Secuencia de inicialización

```mermaid
sequenceDiagram
    participant main as app_main
    participant X as ESP3DX::begin()
    participant S as ESP3DSettings
    participant J as ESP3DJsonSettings
    participant V as ESP3DValues
    participant C as ESP3DCommands
    participant T as Transports
    participant UI as LVGL / UIManager
    participant H as Historial de mensajes del sistema

    main->>X: begin()
    X->>S: isValidSettingsNvs() / checkSchemaVersion()
    alt Esquema no válido o primer arranque
        S->>S: reset() → escribir todos los valores predeterminados + versión del esquema
    end
    X->>J: (listo - inicialización diferida en el primer uso)
    X->>V: inicializar las ranuras de valores
    X->>UI: iniciar la tarea LVGL (Núcleo 1)
    UI->>H: esp3d_system_message_hook_log_errors() (en UIManager::initialize)
    X->>T: esp3dXstream.begin() - cliente de salida + host gcode
    X->>T: esp3dXnetwork.begin() - transportes WiFi / BT
    X-->>main: éxito
```

`ESP3DCommands` es una instancia global sin un paso de inicio explícito. El orden completo, con los servicios opcionales, se muestra en [ESP3DX — Bootstrap](#esp3dx--arranque).

---

## Flujo de datos del bus de mensajes

```mermaid
flowchart TD
    Serial["Tarea RX serie\n(Core 0)"] -->|"ESP3DMessage*"| SerialClient["ESP3DSerialClient\ncola RX"]
    BT["Tarea RX serie BT\n(Core 0)"] -->|"ESP3DMessage*"| BTClient["ESP3DBTSerialClient\ncola RX"]
    HTTP["Manejador HTTP\n(tarea httpd)"] -->|"ESP3DMessage*"| Commands

    SerialClient -->|"popRx()"| Commands["ESP3DCommands::process()"]
    BTClient -->|"popRx()"| Commands

    Commands -->|"is_esp_command → ejecutar"| Handler["Manejador ESPxxx"]
    Commands -->|"no es un comando ESP → reenviar"| GCodeHost["GCode Host Service"]

    Handler -->|"dispatch() → prioridad normal"| TargetTX["Cliente de destino\nCola TX (final)"]
    Handler -->|"dispatch() → prioridad alta"| TargetTXFront["Cliente de destino\nCola TX (inicio)"]

    TargetTX --> TX["Tarea TX de transporte\n→ salida física"]
    TargetTXFront --> TX
```

---

## Flujo del sistema de ajustes

```mermaid
flowchart TD
    Boot["Arranque / ESP3DX::begin()"] -->|"isValidSettingsNvs()"| NVS[("Memoria flash NVS")]
    NVS -->|"esquema OK"| Ready["Ajustes listos"]
    NVS -->|"esquema incorrecto\no faltante"| Reset["reset()\nescribir todos los valores predeterminados"]
    Reset --> NVS

    UIScreen["Pantalla de ajustes LVGL"] -->|"[ESP401] key=... val=..."| Commands["ESP3DCommands\nmanejador de ESP401"]
    Commands -->|"isValidXxxSetting()"| Validate{"¿Válido?"}
    Validate -->|"No"| ErrResp["Respuesta de error"]
    Validate -->|"Sí"| Write["writeXxx(index, value)"]
    Write -->|"bloqueo de mutex → nvs_set + nvs_commit → desbloqueo de mutex"| NVS

    SD["Archivo de actualización SD\n(esp3d.ini)"] -->|"analizar INI"| JsonSettings["ESP3DJsonSettings"]
    JsonSettings -->|"findSettingByIni(section, key)"| Settings["ESP3DSettings"]
    Settings -->|"writeXxx()"| NVS
```

---

## Flujo de captura de instantáneas

```mermaid
sequenceDiagram
    participant CMD as Manejador de ESP216
    participant Snap as esp3d_snapshot()
    participant LVGL as callback de volcado de LVGL
    participant SD as Tarjeta SD

    CMD->>Snap: esp3d_snapshot("/sd/snap.raw")
    Snap->>Snap: adquirir el mutex
    Snap->>SD: abrir el archivo, escribir raw_header_t
    Snap->>Snap: establecer ongoing=true, liberar el mutex
    Snap->>LVGL: lv_obj_invalidate + lv_refr_now
    loop Cada llamada de volcado (filas de píxeles)
        LVGL->>SD: fwrite de datos de píxeles
        LVGL->>Snap: incrementar captured_pixels
    end
    Snap->>Snap: sondear hasta que captured_pixels == expected (tiempo de espera de 5 s)
    Snap->>Snap: adquirir el mutex, ongoing=false
    Snap->>SD: fclose
    Snap->>Snap: liberar mutex
    Snap-->>CMD: true (éxito) / false (error/tiempo de espera)
```

---

## Restricciones de memoria y seguridad entre hilos

| Aspecto | Implementación |
|---------|----------------|
| Atomicidad de la escritura en NVS | `pthread_mutex_t` en `ESP3DSettings` — no recursivo, se mantiene solo durante `set + commit` o `reset()` |
| Acceso a la cola de mensajes | `pthread_mutex_t*` por cliente para ambas colas, RX y TX |
| Historial de mensajes del sistema | `pthread_mutex_t` — nunca se mantiene durante la llamada a `esp3dXValues.set_value()` |
| Estado del análisis de los ajustes JSON | `pthread_mutex_t` durante toda la duración de `readString` / `writeString` |
| Estado de la instantánea | mutex de FreeRTOS `SemaphoreHandle_t` — tiempo de espera de 1 segundo al adquirirlo |
| Utilidades de cadenas | búferes estáticos `thread_local` — una copia por tarea de FreeRTOS, sin compartir |
| `std::string` en rutas críticas | Se evitan o se envuelven en `try/catch(std::bad_alloc)` con una alternativa segura |
| Operaciones de LVGL | Deben ejecutarse solo en la tarea LVGL del **núcleo 1**; nunca llamar desde el núcleo 0 ni desde una ISR |
| Asignación dinámica | Se requieren comprobaciones del montón — en el peor caso hay ~10 KB disponibles en modo BT |

> Consulte [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) para obtener la guía completa sobre la fragmentación del montón.

---

## Referencia de tipos clave

| Tipo | Cabecera | Propósito |
|------|--------|---------|
| `ESP3DX` | `esp3d_x.h` | Raíz del ciclo de vida del firmware |
| `ESP3DSettings` | `esp3d_settings.h` | Acceso a los ajustes de NVS |
| `ESP3DSettingIndex` | `esp3d_settings.h` | Identificadores de ajustes tipados |
| `ESP3DSettingDescription` | `esp3d_settings.h` | Metadatos por ajuste |
| `ESP3DJsonSettings` | `esp3d_json_settings.h` | Analizador de configuración INI/JSON |
| `ESP3DClient` | `esp3d_client.h` | Clase base de la cola de mensajes |
| `ESP3DMessage` | `esp3d_client.h` | Portador de mensajes |
| `ESP3DMessageType` | `esp3d_client.h` | `head/core/tail/unique` |
| `ESP3DMessagePriority` | (tipos de cliente) | `normal/high` |
| `ESP3DCommands` | `esp3d_commands.h` | Enrutador de comandos `[ESP...]` |
| `Esp3dTimout` | `esp3d_hal.h` | Utilidad de tiempo de espera RAII |
| `raw_header_t` | `esp3d_lvgl.h` | Cabecera del archivo de instantáneas |
| `ESP3DSystemMessage` | `esp3d_system_message_history.h` | Registro de mensaje de diagnóstico |
| `ESP3DSystemMessageType` | `esp3d_system_message_history.h` | `info/warning/error` |
| `ESP3DParseError` | `esp3d_json_settings.h` | Códigos de error de análisis JSON |

---

## Documentación relacionada

| Documento | Relación |
|----------|-------------|
| [entry_point.md](entry_point.md) | Llama a `ESP3DX::begin()` — inicio del firmware |
| [esp3d_commands.md](esp3d_commands.md) | Implementa los controladores de comandos `ESP0`–`ESP950` |
| [esp3d_log.md](esp3d_log.md) | Infraestructura de registro; `esp3d_core` registra un hook de error |
| [values.md](values.md) | Sistema observable `ESP3DValues` — recibe notificaciones de mensajes del sistema |
| [esp3d_activity_manager.md](esp3d_activity_manager.md) | Seguimiento de la actividad, utiliza el flujo de mensajes de `ESP3DClient` |
| [translations.md](translations.md) | Servicio de traducción, llamado por la interfaz mediante las utilidades `esp3d_string` |
| [Communication_Transports.md](Communication_Transports.md) | Todos los transportes derivan de `ESP3DClient` |
| [ui_core.md](ui_core.md) | La interfaz LVGL utiliza las utilidades de instantáneas y de temporizadores de este módulo |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Restricciones de montón / fragmentación que rigen las reglas de asignación aquí |
| [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) | Niveles de la macro `esp3d_log`, backends, registro de hooks |
