---
title: "Módulo mDNS — ESP3D-X"
---

# Módulo mDNS — ESP3D-X

El módulo mDNS (`ESP3DmDNS`) hace que el mando sea visible para otros dispositivos de la red local sin ninguna configuración manual de la dirección IP. Después de que WiFi se conecta, registra el dispositivo con su nombre de host (por ejemplo, `pendant.local`) y anuncia todos los servicios activos — HTTP, WebSocket, WebDAV, servidor de socket — como registros de servicio mDNS estándar. También expone un registro `_device-info._tcp` completo que codifica metadatos del dispositivo obtenidos en tiempo de compilación y de NVS, útiles para herramientas de descubrimiento e integraciones. Además, el módulo proporciona una API de exploración para que el propio firmware pueda descubrir otros dispositivos ESP3D de la red.

**Guardia de compilación:** `ESP3D_MDNS_FEATURE`

---

## Descripción general de la arquitectura

```mermaid
graph TD
    NW[ESP3DNetwork<br/>network.h] -->|"begin()"| NS[ESP3DNetworkServices<br/>network_services.cpp]
    NS -->|"begin() diferido"| MDNS[ESP3DmDNS<br/>esp3d_mdns.cpp]
    NS -->|"begin() diferido - después de mDNS"| SSDP[ESP3Dssdp<br/>ssdp.h]

    MDNS -->|"mdns_init() / mdns_hostname_set()"| IDF_MDNS[componente mdns de ESP-IDF]
    MDNS -->|"registerAnnouncedServices()"| SVC_ESP3D["_esp3d._tcp"]
    MDNS -->|"registerDeviceInfoService()"| SVC_DEV["_device-info._tcp"]
    MDNS -->|"condicional"| SVC_HTTP["_http._tcp / _https._tcp"]
    MDNS -->|"condicional"| SVC_WS["_ws._tcp"]
    MDNS -->|"condicional"| SVC_WD["_webdav._tcp"]
    MDNS -->|"condicional"| SVC_TEL["_telnet._tcp"]

    CMD[Comandos ESP<br/>ESP120/121/130/131/160/190/401] -->|"refreshAnnouncements()"| MDNS

    SCAN["servicesScan() / getRecord()"] -->|"mdns_query_ptr()"| IDF_MDNS

    style MDNS fill:#1e6ba8,color:#fff
    style IDF_MDNS fill:#444,color:#fff
```

---

## Dependencias de módulos

```mermaid
graph LR
    subgraph mdns_module [módulo mdns]
        H("esp3d_mdns.h")
        CPP("esp3d_mdns.cpp")
    end

    CPP --> SETTINGS("esp3d_settings.h<br/>Lecturas NVS al inicio")
    CPP --> NETWORK("network/esp3d_network.h<br/>getBTMac")
    CPP --> FLASH("filesystem/esp3d_flash.h<br/>flashFs - nombre y tamaño del FS")
    CPP --> TARGET("esp3d_target.h<br/>ESP3D_TARGET_NAME")
    CPP --> VERSION("esp3d_version.h<br/>ESP3D_X_VERSION")
    CPP --> CUSTOM("customizations/mdns/customizations.h<br/>macros TXT personalizadas")
    CPP --> IDF_MDNS("ESP-IDF mdns.h")
    CPP --> IDF_FLASH("esp_flash.h<br/>tamaño de flash")
    CPP --> IDF_PSRAM("esp_psram.h<br/>CONFIG_SPIRAM")

    CPP -.->|opcional| WS_SVC("websocket_server/esp3d_ws_service.h<br/>URI WS y subprotocolo")
    CPP -.->|opcional| WD_SVC("webdav/esp3d_webdav_service.h<br/>ruta raíz de WebDAV")
    CPP -.->|opcional| NOTIF("notifications/esp3d_notifications_service.h<br/>tipo de notificación")
    CPP -.->|opcional| CAMERA("camera/camera.h")
    CPP -.->|opcional| SENSOR("sensors/esp3d_sensor.h")
    CPP -.->|opcional| SD_CFG("filesystem/esp3d_sd_config.h<br/>tipo de interfaz SD")

    style mdns_module fill:#1e6ba8,color:#fff
```

---

## Ciclo de vida y secuencia de inicio

mDNS **no se inicia de inmediato** durante `ESP3DNetworkServices::begin()`. Su inicio se aplaza `ESP3D_NETSERVICE_ANNOUNCE_DEFER_MS` milisegundos para permitir que lwIP y la pila de red se estabilicen tras la asociación con WiFi. El bucle `handle()` ejecuta el `begin()` real una vez que transcurre el plazo.

SSDP (consulte [ssdp.md](ssdp.md)) se inicia otros `ESP3D_NETSERVICE_SSDP_AFTER_MDNS_MS` milisegundos después de que mDNS termine, secuenciando los dos protocolos de anuncio para evitar una presión simultánea sobre la memoria heap.

```mermaid
sequenceDiagram
    participant NT as networkTask
    participant NS as ESP3DNetworkServices
    participant MDNS as ESP3DmDNS
    participant IDF as ESP-IDF mdns

    NT->>NS: begin()
    NS->>NS: iniciar autenticación / hora / HTTP / notificaciones
    NS->>NS: set _mdns_defer_pending = true<br/>deadline = now + ANNOUNCE_DEFER_MS
    NS-->>NT: return (servicios iniciados)

    loop handle() con sondeo cada ~10 ms
        NT->>NS: handle()
        alt plazo alcanzado
            NS->>MDNS: begin()
            MDNS->>IDF: mdns_init()
            MDNS->>IDF: mdns_hostname_set(hostname)
            MDNS->>IDF: mdns_instance_name_set(hostname)
            MDNS->>MDNS: registerAnnouncedServices()
            MDNS-->>NS: true
            NS->>NS: programar el aplazamiento de SSDP
        end
    end

    Note over NS,MDNS: Al cambiar los ajustes de red (comandos ESP)
    NT->>MDNS: refreshAnnouncements()
    MDNS->>IDF: mdns_service_remove_all()
    MDNS->>MDNS: registerAnnouncedServices()

    Note over NS,MDNS: Al detenerse la red
    NT->>NS: end()
    NS->>MDNS: end()
    MDNS->>IDF: mdns_service_remove_all()
    MDNS->>IDF: mdns_free()
```

---

## API de clases

```mermaid
classDiagram
    class ESP3DmDNS {
        -bool _started
        -mdns_result_t* _scanResults
        -mdns_result_t* _currentresult
        -uint16_t _count

        +begin() bool
        +handle() void
        +end() void
        +refreshAnnouncements() void
        +started() bool
        +getCount() uint16_t
        +servicesScan(service_name, proto) uint16_t
        +getRecord(pos) mdns_result_t*
        +freeServiceScan() void

        -registerAnnouncedServices() bool
        -registerDeviceInfoService() bool
    }
```

### Referencia de métodos

| Método | Descripción |
|---|---|
| `begin()` | Inicializa la pila mDNS de ESP-IDF, establece el nombre de host y el nombre de instancia, y después registra todos los servicios. Llama primero a `end()` si ya se ha iniciado. |
| `end()` | Elimina todos los servicios registrados, libera la pila mDNS y libera cualquier resultado de escaneo pendiente. Es seguro llamarlo cuando no se ha iniciado. |
| `handle()` | Marcador de posición sin operación (no-op), reservado para trabajo periódico futuro. Lo llama `ESP3DNetworkServices::handle()`. |
| `refreshAnnouncements()` | Llama a `mdns_service_remove_all()` y después vuelve a ejecutar `registerAnnouncedServices()`, readnvando NVS. Recurre a un ciclo completo `end()`/`begin()` si `remove_all` falla. |
| `servicesScan(service, proto)` | Consulta la red para un tipo de servicio dado (de forma predeterminada `_esp3d._tcp`), bloquea hasta 3 000 ms y rellena la lista interna de resultados. Devuelve el número de registros. |
| `getRecord(pos)` | Devuelve el registro del índice `pos`, o el siguiente registro de la secuencia cuando `pos == -1` (modo iterador). Devuelve `nullptr` si está fuera de rango o si no se ha iniciado. |
| `freeServiceScan()` | Libera todos los resultados del escaneo mediante `mdns_query_results_free()` y restablece el iterador. |

---

## Servicios mDNS registrados

```mermaid
graph LR
    subgraph always [Siempre registrado]
        S1["_esp3d._tcp<br/>puerto: ESP3D_MDNS_ESP3D_TCP_PORT, predeterminado 8080<br/>TXT: firmware, versión"]
        S2["_device-info._tcp<br/>puerto: ESP3D_MDNS_ESP3D_TCP_PORT<br/>TXT: de 10 a 21 registros"]
    end
    subgraph conditional [Condicional - función + NVS en tiempo de ejecución]
        S3["_http._tcp o _https._tcp<br/>puerto: http_port de NVS<br/>guard: ESP3D_HTTP_FEATURE + http_on"]
        S4["_ws._tcp<br/>puerto: http_port<br/>TXT: uri, subprotocolo<br/>guard: ESP3D_WS_SERVER_SERVICE_FEATURE + ws_on"]
        S5["_webdav._tcp<br/>puerto: http_port<br/>TXT: ruta<br/>guard: ESP3D_WEBDAV_SERVICES_FEATURE + webdav_on"]
        S6["_telnet._tcp<br/>puerto: socket_port de NVS<br/>guard: ESP3D_SOCKET_SERVER_FEATURE + socket_on"]
    end
```

### Secuencia de llamadas de registro

```mermaid
flowchart TD
    A[registerAnnouncedServices] --> B["mdns_service_add _esp3d._tcp<br/>TXT: firmware + versión + personalizado"]
    B --> C[registerDeviceInfoService]
    C --> D["mdns_service_add _device-info._tcp<br/>TXT: registros fijos + condicionales"]
    D --> E{ESP3D_HTTP_FEATURE AND http_on?}
    E -->|Sí| F["mdns_service_add _http._tcp o _https._tcp"]
    F --> G{ESP3D_WS_SERVER_SERVICE_FEATURE AND ws_on?}
    G -->|Sí| H["mdns_service_add _ws._tcp"]
    G -->|No| I{ESP3D_WEBDAV_SERVICES_FEATURE AND webdav_on?}
    H --> I
    I -->|Sí| J["mdns_service_add _webdav._tcp"]
    I -->|No| K{ESP3D_SOCKET_SERVER_FEATURE AND socket_on?}
    J --> K
    E -->|No| K
    K -->|Sí| L["mdns_service_add _telnet._tcp"]
    K -->|No| M[return true]
    L --> M
```

---

## Registros TXT de `_device-info._tcp`

### Registros fijos (siempre presentes)

| Clave | Valor | Fuente |
|---|---|---|
| `name` | Nombre de host del dispositivo | `esp3dWifiClient.getHostName()` |
| `board` | Arquitectura del chip | `CONFIG_IDF_TARGET` (p. ej. `"esp32"`, `"esp32s3"`) |
| `fw` | Base del firmware | `ESP3D_CODE_BASE` (`"ESP3D-X"`) |
| `ver` | Versión del firmware | `ESP3D_X_VERSION` (p. ej. `"2.0.0.a14"`) |
| `target` | Destino del firmware CNC | `ESP3D_TARGET_NAME` (p. ej. `"FluidNC"`, `"grblHAL"`) |
| `sdk` | Versión de ESP-IDF | `IDF_VER` (p. ej. `"v5.4.3"`) |
| `flash` | Tamaño del chip flash | `esp_flash_get_size()` (p. ej. `"16.00 MB"`) |
| `auth` | Estado de autenticación | `"enabled"` / `"disabled"` — `ESP3D_AUTHENTICATION_FEATURE` en tiempo de compilación |
| `log` | Backend/nivel de registro | `ESP3D_LOG_BACKEND` + `ESP3D_LOG` en tiempo de compilación (p. ej. `"serial/debug"`, `"none"`) |
| `fs` | Nombre del sistema de archivos flash + tamaño total | `flashFs.getFileSystemName()` + `getSpaceInfo()` (p. ej. `"LittleFS/1.44 MB"`) |

#### Formato del valor de `log`

Formato: `"<backend>/<level>"` o `"none"` cuando el registro está completamente deshabilitado (`ESP3D_LOG == 0`).

| Token de backend | Condición de compilación |
|---|---|
| `serial` | `ESP3D_LOG_BACKEND_SERIAL` (predeterminado) |
| `sd` | `ESP3D_LOG_BACKEND_SD` |
| `uart2` | `ESP3D_LOG_BACKEND_UART2` |
| `telnet` | `ESP3D_LOG_BACKEND_TELNET` |
| `websocket` | `ESP3D_LOG_BACKEND_WEBSOCKET` |

| Token de nivel | Condición de compilación |
|---|---|
| `all` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_ALL` (4) |
| `debug` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_DEBUG` (3) |
| `warning` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_WARNING` (2) |
| `error` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_ERROR` (1) |

Consulte [esp3d_log.md](esp3d_log.md) para obtener la referencia completa del registro.

### Registros condicionales

Un registro está ausente cuando la función no está compilada, o cuando el ajuste de NVS indica que está inactivo.

| Clave | Valor de ejemplo | Condición | Fuente |
|---|---|---|---|
| `psram` | `"8.00 MB"` | `CONFIG_SPIRAM` | `esp_psram_get_size()` |
| `notification` | `"telegram"` / `"email"` / `"pushover"` / `"ifttt"` / `"whatsapp"` / `"homeassistant"` | `ESP3D_NOTIFICATIONS_FEATURE` **y** tipo ≠ none (NVS) | ajuste `esp3d_notification_type` |
| `camera` | `"ESP32 Cam"` | `ESP3D_CAMERA_FEATURE` | `esp3d_camera.GetModelString()` |
| `bt` | `"pendant/AA:BB:CC:DD:EE:FF"` | `ESP3D_BT_SERIAL_FEATURE` o `ESP3D_BT_BLE_FEATURE` | nombre de host + `esp3dNetwork.getBTMac()` |
| `sensor` | `"DHT22"` / `"BMP280"` / `"BME280"` / `"ANALOG"` | `ESP3D_SENSOR_FEATURE` | `ESP3DSensor::getModelString()` |
| `sd-update` | `"ON"` / `"OFF"` | `ESP3D_UPDATE_FEATURE` + `ESP3D_SD_CARD_FEATURE` (NVS) | `esp3d_check_update_on_sd` |
| `web-update` | `"enabled"` | `ESP3D_UPDATE_FEATURE` + `ESP3D_HTTP_FEATURE` (en tiempo de compilación) | — |
| `time` | `"ntp"` / `"manual"` | `ESP3D_TIMESTAMP_FEATURE` (NVS) | `esp3d_use_internet_time` |
| `sd` | `"SPI"` / `"SDIO"` | `ESP3D_SD_CARD_FEATURE` (en tiempo de compilación mediante la configuración de la placa) | `esp3dSdConfig.interface_type` |
| `usb` | `"enabled"` | `ESP3D_USB_SERIAL_FEATURE` (en tiempo de compilación) | — |
| `usb-cdc` (a14) | `"enabled"` | `ESP3D_USB_CDC_DEVICE_FEATURE` (en tiempo de compilación) | — |

> `usb-cdc` utiliza la misma ranura que `usb`: `USB_CDC_DEVICE_SERVICE` y `USB_SERIAL_SERVICE` son mutuamente excluyentes (`cmake/sanity_check.cmake`), por lo que las 21 ranuras integradas siguen siendo válidas.
| `ssdp` | `"enabled"` | `ESP3D_SSDP_FEATURE` (en tiempo de compilación) | — |

> **`notification`**: ausente cuando el tipo es `none`. Un registro ausente significa que no hay ningún canal de notificación activo, no que la función esté ausente.

> **`bt`**: Bluetooth y WiFi son mutuamente excluyentes en placas sin PSRAM. Cuando BT está activo, WiFi se desactiva y mDNS no se ejecuta; este registro está reservado para futuras placas con capacidad de doble radio. Consulte [Network_&_Web_Services.md](Network_and_Web_Services.md) para conocer el modelo de recursos de funciones.

---

## Flujo de construcción del registro TXT

```mermaid
flowchart TD
    A[registerDeviceInfoService invocado] --> B[Asignar búferes de valores en la pila<br/>flash_val fs_val log_val ...]
    B --> C[Calcular el tamaño de flash mediante esp_flash_get_size]
    C --> D[Calcular fs_val a partir de flashFs]
    D --> E[Calcular log_val a partir de constantes de compilación]
    E --> F[Declarar la matriz txt - mdns_txt_item_t txt 21 + CUSTOM_MAX]
    F --> G[Rellenar los registros fijos<br/>name board fw ver target sdk flash auth log fs]
    G --> H{Guardas de características}
    H -->|CONFIG_SPIRAM| I[añadir psram]
    H -->|ESP3D_NOTIFICATIONS_FEATURE| J[leer NVS - añadir notificación]
    H -->|ESP3D_CAMERA_FEATURE| K[añadir cámara]
    H -->|ESP3D_BT_FEATURE| L[añadir bt]
    H -->|ESP3D_SENSOR_FEATURE| M[añadir sensor]
    H -->|UPDATE_FEATURE + SD| N[leer NVS - añadir sd-update]
    H -->|UPDATE_FEATURE + HTTP| O[añadir web-update]
    H -->|ESP3D_TIMESTAMP_FEATURE| P[leer NVS - añadir hora]
    H -->|ESP3D_SD_CARD_FEATURE| Q[añadir sd]
    H -->|ESP3D_USB_SERIAL_FEATURE| R[añadir usb]
    H -->|ESP3D_SSDP_FEATURE| S[añadir ssdp]
    I & J & K & L & M & N & O & P & Q & R & S --> T{¿ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT está definido?}
    T -->|Sí| U[Combinar registros personalizados<br/>sobrescribir claves existentes o añadir nuevas]
    T -->|No| V[mdns_service_add _device-info._tcp con n registros]
    U --> V
```

## Personalización

Los registros TXT personalizados a nivel de placa y de proyecto se inyectan en tiempo de compilación a través de `customizations/mdns/customizations.h`. La misma cabecera está presente en el directorio `customizations/` de cada placa, por lo que las sustituciones específicas de la placa tienen prioridad sobre los valores predeterminados a nivel de proyecto.

### Macros

| Macro | Se aplica a | Efecto |
|---|---|---|
| `ESP3D_MDNS_CUSTOM_ESP3D_TXT` | `_esp3d._tcp` | Lista de entradas `{ "key", "value" }`. Las claves que ya están en la lista integrada sustituyen su valor; las claves nuevas se añaden al final. |
| `ESP3D_MDNS_CUSTOM_ESP3D_TXT_MAX` | `_esp3d._tcp` | Tamaño de asignación en la pila para las entradas personalizadas. Debe coincidir con el número de entradas de `ESP3D_MDNS_CUSTOM_ESP3D_TXT`. Predeterminado: `0`. |
| `ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT` | `_device-info._tcp` | Mismo comportamiento de combinación: sobrescribir o añadir. Claves integradas que se pueden sobrescribir: `name`, `board`, `fw`, `ver`, `target`, `sdk`, `flash`, `auth`, `log`, `fs`, `psram`, `notification`, `camera`, `bt`, `sensor`, `sd-update`, `web-update`, `time`, `sd`, `usb`, `ssdp`. |
| `ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT_MAX` | `_device-info._tcp` | Límite de asignación en la pila. Cada entrada ocupa 8 bytes en ESP32 (dos punteros). Predeterminado: `0`. |
| `ESP3D_MDNS_ESP3D_TCP_PORT` | Ambos servicios | Puerto de descubrimiento para `_esp3d._tcp` y `_device-info._tcp`. Predeterminado: `8080`. Sobrescriba en tiempo de compilación si es necesario; no está vinculado al puerto de escucha HTTP. |

### Ejemplo: añadir un registro `vendor`

```c
// customizations/mdns/customizations.h
#define ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT_MAX 2
#define ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT \
    { "vendor", "MyCompany" },            \
    { "model",  "My Custom Board" },
```

> Todos los valores de cadena **deben ser literales de cadena del tiempo de compilación**. No se asigna memoria del heap durante el registro TXT; todos los búferes son locales de la pila dentro de `registerDeviceInfoService()` y los consume `mdns_service_add()` antes de que la función finalice.

---

## API de escaneo: detección de otros dispositivos ESP3D

`ESP3DmDNS` también funciona como escáner de cliente. Cualquier código puede consultar la red local en busca de otros dispositivos ESP3D e iterar sobre los resultados.

```mermaid
sequenceDiagram
    participant Caller
    participant MDNS as ESP3DmDNS
    participant IDF as ESP-IDF mdns

    Caller->>MDNS: servicesScan("_esp3d", "_tcp")
    MDNS->>MDNS: freeServiceScan() - libera los resultados anteriores
    MDNS->>IDF: mdns_query_ptr(service, proto, 3000 ms, MAX_RESULTS)
    IDF-->>MDNS: mdns_result_t* lista o NULL
    MDNS->>MDNS: contar resultados - restablece _currentresult
    MDNS-->>Caller: count

    loop mientras count > 0
        Caller->>MDNS: getRecord(-1) - modo iterador
        MDNS-->>Caller: mdns_result_t* - avanza el puntero interno
    end

    Caller->>MDNS: freeServiceScan()
    MDNS->>IDF: mdns_query_results_free()
```

`getRecord(pos)` también admite el acceso indexado directo: pase un `pos` no negativo para recorrer la lista enlazada por índice.

El escaneo se bloquea hasta 3000 ms mientras espera las respuestas PTR. Quien llama no debe ejecutarlo desde la tarea de LVGL; utilice en su lugar una tarea de FreeRTOS en segundo plano.

---

## Integración con comandos ESP

Varios comandos ESP llaman a `refreshAnnouncements()` inmediatamente después de guardar un cambio de ajuste de red, de modo que el anuncio mDNS sigue siendo coherente sin un reinicio completo.

| Comando | Disparador |
|---|---|
| `[ESP120]` | Cambio de modo WiFi |
| `[ESP121]` | Puerto HTTP o HTTP activado/desactivado |
| `[ESP130]` | Cambio de SSID / credencial WiFi |
| `[ESP131]` | Cambio de contraseña WiFi |
| `[ESP160]` | Cambio de tipo de notificación |
| `[ESP190]` | Restablecimiento de fábrica / cambio de nombre de host |
| `[ESP401]` | Escritura de un ajuste genérico (nombre de host, WS, HTTP, etc.) |

`refreshAnnouncements()` está protegido por `if (esp3dmDNS.started())` en todos los puntos de llamada: no realiza ninguna acción cuando mDNS no se está ejecutando (por ejemplo, durante el arranque inicial, antes de que se ejecute el inicio diferido).

---

## Diseño de memoria

Todos los búferes de valores TXT se **asignan en la pila** dentro de `registerDeviceInfoService()`:

| Búfer | Tamaño | Propósito |
|---|---|---|
| `flash_val[16]` | 16 B | Cadena con el tamaño del chip flash |
| `fs_val[32]` | 32 B | Cadena con el nombre y el tamaño del FS |
| `log_val[20]` | 20 B | Cadena con el backend/nivel de registro |
| `psram_val[16]` | 16 B | Tamaño de PSRAM (condicional) |
| `bt_val[52]` | 52 B | Nombre de host BT + MAC (condicional) |
| `txt[21 + CUSTOM_MAX]` | varía | Pares de punteros `mdns_txt_item_t` |

`mdns_service_add()` consume todos los búferes dentro del mismo marco de pila. La pila mDNS de ESP-IDF copia las cadenas internamente antes de que devuelva la llamada, por lo que no es necesaria ninguna asignación en el heap y no existe riesgo de puntero colgante.

El número máximo de ranuras TXT integradas es **21**. Debe incrementarse en la declaración de la matriz al añadir nuevos registros integrados.

---

## Relación con SSDP

mDNS y SSDP cumplen la misma función de detección de dispositivos para protocolos distintos (mDNS/DNS-SD para clientes Bonjour/Avahi; SSDP/UPnP para Windows y otros clientes UPnP). Siempre se inician en secuencia — primero mDNS y después SSDP — para evitar una presión simultánea sobre el heap debida a dos grandes inicializaciones de red. Consulte [Network_&_Web_Services.md](Network_and_Web_Services.md) para ver la descripción general del módulo de servicios de red.

```mermaid
timeline
    title Service startup sequence (approximate)
    section Network ready
        WiFi STA connected : netif up
    section ESP3DNetworkServices begin()
        Authentication : started
        HTTP server : started
        Notifications : started
    section Deferred via handle() loop
        mDNS : ANNOUNCE_DEFER_MS after begin()
        SSDP : SSDP_AFTER_MDNS_MS after mDNS
        Socket client : SOCKET_CLIENT_DEFER_MS after begin()
```

## Archivos

| Archivo | Rol |
|---|---|
| `main/modules/mdns/esp3d_mdns.h` | Declaración de la clase `ESP3DmDNS`; valor predeterminado de `ESP3D_MDNS_ESP3D_TCP_PORT` |
| `main/modules/mdns/esp3d_mdns.cpp` | `begin()`, `end()`, `refreshAnnouncements()`, `registerAnnouncedServices()`, `registerDeviceInfoService()`, API de escaneo |
| `customizations/mdns/customizations.h` | Macros de registros TXT personalizadas a nivel de proyecto (de forma predeterminada: todas desactivadas) |
| `boards/<board>/customizations/mdns/customizations.h` | Anulaciones específicas de la placa — tienen prioridad sobre las de nivel de proyecto |
| `main/modules/network/esp3d_network_services.cpp` | Orquestación del inicio diferido; llama a `esp3dmDNS.begin()` / `end()` |
| `main/core/commands/esp120.cpp` … `esp401.cpp` | Puntos de llamada de `refreshAnnouncements()` tras los cambios de ajustes |


## Documentos de diseño (repositorio)

- [mdns](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/mdns.md)
