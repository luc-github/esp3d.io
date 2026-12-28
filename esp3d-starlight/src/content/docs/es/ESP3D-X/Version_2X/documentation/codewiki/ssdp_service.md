---
title: "SSDP Service"
---

# SSDP Service

El módulo SSDP Service ofrece una implementación completa y autónoma del **Simple Service Discovery Protocol (SSDP)** para ESP-IDF. SSDP es la capa de descubrimiento de la pila de protocolos UPnP. Permite que el mando CNC se anuncie en la red local para que las herramientas anfitrionas, los navegadores y los paneles de control puedan descubrir automáticamente el endpoint HTTP del dispositivo sin necesidad de introducir manualmente la dirección IP.

El módulo está estructurado en dos capas:

- **`components/SSDP_IDF/`** — Un componente ESP-IDF portátil en C puro que implementa el protocolo SSDP sobre el cable utilizando sockets de lwIP, tareas de FreeRTOS y semáforos.
- **`main/modules/ssdp/esp3d_ssdp.h`** (`ESP3Dssdp`) — Un envoltorio ligero en C++ que integra el componente en el ciclo de vida de los servicios de la aplicación, leyendo la identidad del dispositivo desde ESP3DSettings y coordinando el inicio mediante `ESP3DNetworkServices`.

> **Restricción de compilación:** `SSDP_SERVICE` está activado de forma predeterminada para la configuración remota CNC serie/USB + WiFi. Es **mutuamente excluyente** con `SOCKET_CLIENT_SERVICE`; consulte `cmake/sanity_check.cmake`. No active ambos. Consulte [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) antes de cambiar la política de transporte.

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph Application["Capa de aplicación"]
        NS["ESP3DNetworkServices\n(esp3d_network_services.h)"]
        SSDP_CPP["ESP3Dssdp\n(esp3d_ssdp.h)"]
    end

    subgraph Component["Componente SSDP_IDF (C)"]
        API["Public API\nssdp_init / ssdp_start / ssdp_stop\nget_ssdp_schema_str"]
        TASK["ssdp_running_task\n(FreeRTOS Task)"]
        CFG["ssdp_task_config_t\n(Internal runtime state)"]
        SOCK["IPv4 UDP Multicast Socket\n239.255.255.250:1900"]
        SEM["Semaphores\nssdp_send / ssdp_on_packet"]
    end

    subgraph Network["Capa de red"]
        NETIF["esp_netif (lwIP)\nWIFI_STA / WIFI_AP / ETH"]
    end

    subgraph Callers["Llamadas externas"]
        HTTP["Servicio HTTP\n(esp3d_http_service)"]
        BROWSER["Cliente UPnP\n(Navegador / Herramienta de host)"]
    end

    NS -->|"deferred begin()"| SSDP_CPP
    SSDP_CPP -->|"ssdp_init() + ssdp_start()"| API
    API --> TASK
    API --> CFG
    TASK --> SOCK
    TASK --> SEM
    SOCK <-->|"UDP Multicast"| NETIF
    NETIF <-.->|"M-SEARCH / NOTIFY"| BROWSER
    HTTP -->|"GET /description.xml"| BROWSER
    SSDP_CPP -->|"get_schema()"| HTTP
```

---

## Estructura de componentes

```mermaid
graph LR
    subgraph Header["ssdp.h (Interfaz pública)"]
        CONFIG["ssdp_config_t"]
        DEFAULT["SDDP_DEFAULT_CONFIG()"]
        FN1["ssdp_init()"]
        FN2["ssdp_start()"]
        FN3["ssdp_stop()"]
        FN4["get_ssdp_schema_str()"]
    end

    subgraph Impl["ssdp.c (Implementación)"]
        RTCFG["ssdp_task_config_t\n(struct interna en tiempo de ejecución)"]
        RTASK["ssdp_running_task()"]
        ONPKT["onPacket()"]
        SEND["ssdp_send()"]
        UUID["ssdp_set_UUID()"]
        IP["ssdp_get_LocalIP()"]
    end

    FN1 --> SEM_INIT["Crear semáforos binarios"]
    FN2 --> RTCFG
    FN2 --> RTASK
    FN3 --> BYEBYE["Enviar BYEBYE\n+ liberar toda la memoria heap"]
    FN4 --> SCHEMA_BUILD["Construir XML bajo demanda\nmediante sprintf en un búfer de calloc"]

    RTASK --> ONPKT
    RTASK --> SEND
    ONPKT --> SEND
    FN2 --> UUID
    UUID --> IP
```

---

## Diseño de dos capas

| Capa | Archivo | Lenguaje | Rol |
|---|---|---|---|
| **Envoltura de aplicación** | `main/modules/ssdp/esp3d_ssdp.h` | C++ | Lee los ajustes, se integra con `ESP3DNetworkServices`, gestiona el inicio diferido |
| **Componente de protocolo** | `components/SSDP_IDF/ssdp.c/.h` | C | Implementa el protocolo de cableado SSDP, posee la tarea y el socket de FreeRTOS |

La envoltura llama a `ssdp_init()` una sola vez durante el arranque del firmware y a `ssdp_start()` cuando la red está lista, pasando un `ssdp_config_t` relleno. El componente es sin estado desde la perspectiva de la envoltura: todo el estado en tiempo de ejecución reside dentro de la asignación interna en el montículo de `ssdp_task_config_t`, que se libera por completo al llamar a `ssdp_stop()`.

---

## Referencia de configuración — `ssdp_config_t`

Definido en `components/SSDP_IDF/include/ssdp.h`. Todos los campos de cadena se **copian** en búferes internos del montículo durante `ssdp_start()`, de modo que las cadenas propiedad del llamante puedan liberarse inmediatamente después de que finalice la llamada.

### Parámetros de la tarea

| Campo | Tipo | Predeterminado | Descripción |
|---|---|---|---|
| `task_priority` | `unsigned` | `tskIDLE_PRIORITY + 5` | Prioridad de la tarea de FreeRTOS |
| `stack_size` | `size_t` | `4096` | Tamaño de la pila en bytes para la tarea SSDP |
| `core_id` | `BaseType_t` | `tskNO_AFFINITY` | Afinidad de núcleo de CPU (`0`, `1` o `tskNO_AFFINITY`) |

### Parámetros del protocolo

| Campo | Tipo | Predeterminado | Descripción |
|---|---|---|---|
| `ttl` | `uint8_t` | `2` | TTL de multidifusión UDP (saltos) |
| `port` | `uint16_t` | `80` | Puerto HTTP anunciado en la cabecera SSDP LOCATION |
| `interval` | `uint32_t` | `1200` | Intervalo periódico de NOTIFY en segundos |
| `mx_max_delay` | `uint16_t` | `10000` | Retardo máximo de respuesta MX en milisegundos |

### Identidad del dispositivo

| Campo | Tipo | Longitud máx. | Descripción |
|---|---|---|---|
| `uuid_root` | `const char*` | 27 caracteres | Prefijo raíz para el UUID derivado de la MAC (debe coincidir exactamente con la longitud de `SSDP_UUID_ROOT`) |
| `uuid` | `const char*` | 36 caracteres | Anulación completa del UUID; si se define, se ignora `uuid_root` |
| `device_type` | `const char*` | 64 caracteres | Tipo de dispositivo UPnP (p. ej., `"Basic"`) |
| `friendly_name` | `const char*` | 64 caracteres | Nombre legible del dispositivo que se muestra en los resultados de descubrimiento |
| `serial_number` | `const char*` | 32 caracteres | Número de serie del dispositivo |

### URLs

| Campo | Tipo | Longitud máx. | Descripción |
|---|---|---|---|
| `schema_url` | `const char*` | 64 caracteres | Ruta al esquema XML de UPnP (p. ej., `"description.xml"`) |
| `presentation_url` | `const char*` | 128 caracteres | URL de la página de destino en el navegador |
| `manufacturer_url` | `const char*` | 128 caracteres | Sitio web del fabricante |
| `model_url` | `const char*` | 128 caracteres | URL con la información del modelo |

### Detalles del dispositivo

| Campo | Tipo | Longitud máx. | Descripción |
|---|---|---|---|
| `manufacturer_name` | `const char*` | 64 caracteres | Nombre para mostrar del fabricante |
| `model_name` | `const char*` | 64 caracteres | Nombre del modelo |
| `model_number` | `const char*` | 32 caracteres | Número de modelo / versión de firmware |
| `model_description` | `const char*` | 64 caracteres | Descripción breve del dispositivo |
| `server_name` | `const char*` | 64 caracteres | Cadena de la cabecera SERVER (p. ej., `"SSDPServer/1.0"`) |
| `services_description` | `const char*` | 256 caracteres | Contenido XML sin procesar de `<serviceList>` |
| `icons_description` | `const char*` | 256 caracteres | Contenido XML sin procesar de `<iconList>` |

**Macro de configuración predeterminada:**

```c
ssdp_config_t cfg = SDDP_DEFAULT_CONFIG();
// Override as needed:
cfg.port          = 80;
cfg.friendly_name = "Pibot Pendant";
cfg.model_name    = "PibotCNC";
ssdp_start(&cfg);
```

---

## Ciclo de vida y flujo del proceso

```mermaid
sequenceDiagram
    participant NET as ESP3DNetworkServices
    participant CPP as ESP3Dssdp
    participant API as ssdp_init / ssdp_start / ssdp_stop
    participant TASK as ssdp_running_task
    participant SOCK as Socket multicast

    NET->>CPP: begin() [aplazado hasta que la red esté lista]
    CPP->>API: ssdp_init()
    note over API: Crea dos semáforos binarios:\nssdp_send + ssdp_on_packet
    API-->>CPP: ESP_OK
    CPP->>API: ssdp_start(&config)
    note over API: Asigna ssdp_task_config_t\nCopia todos los campos de cadena\nGenera el UUID a partir de la MAC
    API->>TASK: xTaskCreatePinnedToCore()
    TASK->>SOCK: create_multicast_ipv4_socket()\nbind(:1900), IP_ADD_MEMBERSHIP
    note over TASK: Bucle de select(), espera de 2 s

    loop Cada intervalos de segundos
        TASK->>SOCK: ssdp_send(NOTIFY)
        SOCK-->>TASK: SSDP NOTIFY enviado a 239.255.255.250:1900
    end

    note over NET: Al apagar la red
    NET->>CPP: end()
    CPP->>API: ssdp_stop()
    API->>SOCK: ssdp_send(BYEBYE)
    API->>TASK: ssdp_running = false
    note over TASK: El bucle sale -> vTaskDelete(NULL)
    API->>SOCK: shutdown + cierre del socket
    note over API: Libera ssdp_task_config_t\ny todos los búferes de cadenas
```

---

## Arquitectura interna de tareas

> a14: el retardo de reintento del socket es `vTaskDelay(pdMS_TO_TICKS(10))` (un tick). El anterior `vTaskDelay(5 / portTICK_PERIOD_MS)` era de 0 ticks con `FREERTOS_HZ=100`, una simple cesión del procesador, por lo que el bucle de reintento estaba saturado.

`ssdp_running_task` es el núcleo del componente. Ejecuta un **bucle de socket basado en select** con un tiempo de espera de 2 segundos, gestionando tanto los paquetes de descubrimiento entrantes como las notificaciones periódicas salientes. Si el socket falla (por ejemplo, si la red está caída), el bucle lo cierra y vuelve a intentarlo creando el socket desde cero.

```mermaid
flowchart TD
    START([ssdp_running_task se inicia])
    CREATE["create_multicast_ipv4_socket()\nPF_INET / SOCK_DGRAM\nbind :1900\nIP_MULTICAST_TTL\nIP_ADD_MEMBERSHIP"]
    FAIL_CHECK{¿socket < 0?}
    DELAY5[vTaskDelay 10 ms]
    SELECT["select()\n2 s de tiempo de espera"]
    RECV_CHECK{¿datos listos?}
    RECV["recvfrom()\nbúfer de hasta 1401 bytes"]
    ONPKT["onPacket()\nanálisis con máquina de estados + respuesta"]
    NOTIFY_CHECK{"notify_time\n¿ha expirado?"}
    SEND_NOTIFY["ssdp_send(NOTIFY)\nal grupo multicast"]
    ERR_CHECK{¿error de select?}
    RESTART["shutdown + cierre del socket\nreinicio del bucle exterior"]
    STOP_CHECK{ssdp_running\n== false?}
    DELETE([vTaskDelete NULL])

    START --> CREATE
    CREATE --> FAIL_CHECK
    FAIL_CHECK -->|sí| DELAY5 --> CREATE
    FAIL_CHECK -->|no| SELECT
    SELECT --> RECV_CHECK
    RECV_CHECK -->|sí| RECV --> ONPKT --> NOTIFY_CHECK
    RECV_CHECK -->|no| NOTIFY_CHECK
    NOTIFY_CHECK -->|sí| SEND_NOTIFY --> ERR_CHECK
    NOTIFY_CHECK -->|no| ERR_CHECK
    ERR_CHECK -->|error| RESTART --> STOP_CHECK
    ERR_CHECK -->|ok| SELECT
    STOP_CHECK -->|true| DELETE
    STOP_CHECK -->|false| CREATE
```

### Protección mediante semáforos

Dos semáforos binarios evitan operaciones de envío concurrentes o el procesamiento concurrente de paquetes:

| Semáforo | Protege | Se mantiene durante |
|---|---|---|
| `ssdp_send_xSemaphore` | `ssdp_send()` | La construcción completa del datagrama + `sendto()` |
| `ssdp_on_packet_xSemaphore` | `onPacket()` | El análisis completo de M-SEARCH + el envío de la respuesta |

Ambos se adquieren con un tiempo de espera de 10 ticks. Si no se consigue adquirirlos, se registra un error y la operación se omite silenciosamente en ese ciclo.

---

## Flujo de mensajes SSDP

### Descubrimiento M-SEARCH (entrante)

Cuando un cliente UPnP envía un datagrama M-SEARCH a `239.255.255.250:1900`, `onPacket()` lo analiza mediante una máquina de estados carácter a carácter (`METHOD -> URI -> PROTO -> KEY -> VALUE`) y envía una respuesta HTTP/1.1 unicast al host que realiza la consulta.

```mermaid
sequenceDiagram
    participant CLIENT as Cliente UPnP
    participant SOCK as Socket multicast:1900
    participant PARSER as Máquina de estados de onPacket()
    participant SEND as ssdp_send()

    CLIENT->>SOCK: M-SEARCH * HTTP/1.1\nHOST: 239.255.255.250:1900\nMAN: "ssdp:discover"\nST: ssdp:all\nMX: 3

    SOCK->>PARSER: datagrama sin procesar + addr/puerto remoto

    alt ST = "ssdp:all" o "upnp:rootdevice"
        PARSER->>PARSER: stmatch=true, usn_suffix="::upnp:rootdevice"
    else ST coincide con device_type configurado
        PARSER->>PARSER: stmatch=true, usn_suffix="::<device_type>"
    else sin coincidencia
        PARSER->>PARSER: state=ABORT, se descarta el paquete
    end

    PARSER->>SEND: ssdp_send(sock, NONE, remote_addr, remote_port)
    SEND->>CLIENT: HTTP/1.1 200 OK\nEXT:\nCACHE-CONTROL: max-age=1200\nSERVER: <server_name> UPNP/1.1 <model>/<version>\nUSN: uuid:<uuid>::upnp:rootdevice\nST: upnp:rootdevice\nLOCATION: http://<ip>:<port>/description.xml
```

### NOTIFY periódico (saliente)

Cada `interval` segundos, la tarea envía un anuncio `ssdp:alive` no solicitado al grupo de multidifusión de SSDP, lo que permite que todos los clientes UPnP de la subred actualicen su tabla de dispositivos sin necesidad de sondeo.

```mermaid
sequenceDiagram
    participant TASK as ssdp_running_task
    participant SEND as ssdp_send(NOTIFY)
    participant MCAST as 239.255.255.250:1900

    note over TASK: notify_time ha expirado (han transcurrido los segundos de intervalo)
    TASK->>SEND: ssdp_send(sock, NOTIFY, 0, 0)
    note over SEND: Establece respond_type = 'upnp:rootdevice'\nusn_suffix = '::upnp:rootdevice'
    SEND->>MCAST: NOTIFY * HTTP/1.1\nHOST: 239.255.255.250:1900\nNTS: ssdp:alive\nCACHE-CONTROL: max-age=1200\nSERVER: ...\nUSN: uuid:<uuid>::upnp:rootdevice\nNT: upnp:rootdevice\nLOCATION: http://<ip>:<port>/description.xml
```

### BYEBYE (Apagado)

Se envía una sola vez durante `ssdp_stop()` para indicar la eliminación de la red antes de que se cierre el socket. Esto permite que los clientes UPnP eliminen el dispositivo de sus listas de inmediato, en lugar de esperar a que caduque la caché.

```mermaid
sequenceDiagram
    participant APP as ssdp_stop()
    participant SEND as ssdp_send(BYEBYE)
    participant MCAST as 239.255.255.250:1900

    APP->>SEND: ssdp_send(sock, BYEBYE, 0, 0)
    SEND->>MCAST: NOTIFY * HTTP/1.1\nHOST: 239.255.255.250:1900\nNTS: ssdp:byebye\nUSN: uuid:<uuid>::upnp:rootdevice\nNT: upnp:rootdevice
    APP->>APP: ssdp_running = false\nvTaskDelay(100 ms)\nliberar todos los búferes
```

---

## Generación de UUID

El UUID del dispositivo se deriva de forma determinista de la dirección MAC grabada en los fusibles del ESP32. `ssdp_set_UUID()` lee la MAC mediante `esp_efuse_mac_get_default()` y añade los tres bytes inferiores (índices 2, 1, 0) como dígitos hexadecimales a un prefijo raíz configurable.

```
Default root:  "38323636-4558-4dda-9188-cda0e6"
MAC bytes 2-0:  XX  YY  ZZ
Result UUID:   "38323636-4558-4dda-9188-cda0e6XXYYZZ"
```

Esto garantiza que cada dispositivo físico tenga un UUID único y estable sin necesidad de almacenamiento en NVS. Prioridad de selección del UUID:

1. `configuration->uuid` definido (exactamente 36 caracteres) — se usa tal cual.
2. `configuration->uuid_root` definido (exactamente 27 caracteres) — se combina con el sufijo de la MAC.
3. Ninguno definido — prefijo predeterminado `SSDP_UUID_ROOT` + sufijo de la MAC.

---

## Esquema XML de UPnP

`get_ssdp_schema_str()` construye dinámicamente el XML de descripción del dispositivo UPnP que los clientes HTTP recuperan desde la URL LOCATION (normalmente `GET /description.xml`). El XML sigue el esquema de dispositivo de UPnP 1.1:

```xml
<?xml version="1.0"?>
<root xmlns="urn:schemas-upnp-org:device-1-0">
  <specVersion><major>1</major><minor>0</minor></specVersion>
  <URLBase>http://<ip>:<port>/</URLBase>
  <device>
    <deviceType>urn:schemas-upnp-org:device:<device_type>:1</deviceType>
    <friendlyName>...</friendlyName>
    <presentationURL>...</presentationURL>
    <serialNumber>...</serialNumber>
    <modelName>...</modelName>
    <modelDescription>...</modelDescription>
    <modelNumber>...</modelNumber>
    <modelURL>...</modelURL>
    <manufacturer>...</manufacturer>
    <manufacturerURL>...</manufacturerURL>
    <UDN>uuid:...</UDN>
    <serviceList>...</serviceList>
    <iconList>...</iconList>
  </device>
</root>
```

> **Nota sobre la memoria:** El búfer del esquema se asigna de nuevo en cada llamada y la asignación anterior se libera primero. Quien llama **no** debe liberar el puntero devuelto ni almacenarlo en caché entre llamadas. Verifique la memoria heap disponible antes de llamar en condiciones de poca memoria.

---

## Integración con los servicios de red

`ESP3DNetworkServices` es propietario de todos los servicios de descubrimiento (mDNS y SSDP) y gestiona su inicio diferido. Ambos quedan marcados como pendientes en `begin()` y realmente se inician solo cuando se confirma que la interfaz de red está lista.

```mermaid
flowchart LR
    subgraph begin["ESP3DNetworkServices::begin()"]
        MDNS_D["_mdns_defer_pending = true"]
        SSDP_D["_ssdp_defer_pending = true"]
    end

    subgraph handle["ESP3DNetworkServices::handle()\nLlamado desde networkTask"]
        MDNS_CHECK{"¿Se alcanzó el plazo\nde mDNS?"}
        SSDP_CHECK{"¿Se alcanzó el plazo\nde SSDP?"}
        MDNS_START["ESP3DmDNS::begin()"]
        SSDP_START["ESP3Dssdp::begin()\nssdp_init() + ssdp_start()"]
    end

    MDNS_D --> MDNS_CHECK
    SSDP_D --> SSDP_CHECK
    MDNS_CHECK -->|sí| MDNS_START
    SSDP_CHECK -->|sí| SSDP_START
```

Consulte [mdns.md](mdns.md) para ver el servicio mDNS complementario que se ejecuta junto a SSDP. Para el ciclo de vida completo de la red, consulte [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md).

---

## Restricciones de compilación

| Condición | Estado de SSDP | Notas |
|---|---|---|
| `SOCKET_CLIENT_SERVICE=OFF` (predeterminado) | **Habilitado** | Configuración remota CNC serie/USB + WiFi |
| `SOCKET_CLIENT_SERVICE=ON` | **Prohibido** | `sanity_check.cmake` bloquea de forma estricta esta combinación |
| Modo Bluetooth activo | **N/A** | La pila WiFi está ausente; SSDP no se compila ni se inicia |

Cuando `SOCKET_CLIENT_SERVICE` está en ON, la pila WiFi se dedica por completo al enlace CNC TCP. Ejecutar multicast de SSDP en la misma interfaz aumenta el riesgo de fragmentación y puede provocar errores `EAGAIN` en la pila lwIP. Consulte [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) para la guía de fragmentación y [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) para la matriz completa de compatibilidad de funciones.

---

## Consideraciones de memoria

El componente SSDP realiza múltiples asignaciones con `calloc()` durante `ssdp_start()` — una por cada campo de cadena en `ssdp_config_t`, más un búfer de recepción UDP de 1401 bytes. Todas se liberan en `ssdp_stop()`.

| Asignación | Tamaño aproximado |
|---|---|
| Estructura `ssdp_task_config_t` | ~200 bytes |
| Búfer de recepción de datagramas UDP | 1401 bytes |
| Búfer del UUID | 37 bytes |
| Todos los campos de cadena sumados (típico) | ~600 bytes |
| Pila de la tarea FreeRTOS | 4096 bytes (configurable mediante `stack_size`) |
| Búfer del esquema (bajo demanda, por llamada) | ~500–800 bytes |
| Búfer del datagrama por envío | Dinámico; se libera inmediatamente después de `sendto()` |

**Reglas clave:**

- Si alguna asignación falla dentro de `ssdp_start()`, `err_start` pasa a ser `ESP_ERR_NO_MEM` y la función retorna, pero **las asignaciones parciales no se liberan** desde la propia `ssdp_start()`. Llame siempre a `ssdp_stop()` tras un `ssdp_start()` fallido para liberar el estado parcial.
- El búfer del esquema se libera y se vuelve a asignar en cada llamada a `get_ssdp_schema_str()`. No almacene en caché el puntero devuelto entre llamadas.

---

## Resumen de la API

### API C de bajo nivel (`components/SSDP_IDF/`)

| Función | Devuelve | Descripción |
|---|---|---|
| `ssdp_init()` | `esp_err_t` | Crea los dos semáforos binarios. Se llama una vez antes de `ssdp_start()`. Devuelve `ESP_ERR_NO_MEM` si falla la asignación. |
| `ssdp_start(config)` | `esp_err_t` | Valida y copia todos los campos de configuración, asigna el estado en tiempo de ejecución y crea la tarea de FreeRTOS. Devuelve `ESP_ERR_INVALID_STATE` si ya se está ejecutando o no está inicializado. |
| `ssdp_stop()` | `esp_err_t` | Envía BYEBYE, indica al bucle de la tarea que salga, cierra el socket y libera toda la memoria asignada. Es seguro llamarlo tras un `ssdp_start()` fallido parcialmente. |
| `get_ssdp_schema_str()` | `const char*` | Devuelve la descripción XML de UPnP construida dinámicamente. Devuelve `NULL` si SSDP no se ha iniciado o si falla la asignación. Quien llama no debe liberar el puntero. |

### Wrapper C++ de la capa de aplicación (`ESP3Dssdp`)

| Método | Descripción |
|---|---|
| `begin()` | Llama a `ssdp_init()` + `ssdp_start()` con los ajustes obtenidos de ESP3DSettings |
| `handle()` | No hace nada — el protocolo lo gestiona por completo la tarea interna de FreeRTOS |
| `end()` | Llama a `ssdp_stop()` |
| `get_schema()` | Delega en `get_ssdp_schema_str()` |
| `started()` | Devuelve el indicador `_started` |

---

## Documentación relacionada

| Documento | Relación |
|---|---|
| [mdns.md](mdns.md) | Servicio de descubrimiento homólogo gestionado junto a SSDP por `ESP3DNetworkServices` |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Ciclo de vida de la red que condiciona el inicio de SSDP |
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Matriz de compatibilidad de funciones; modelo de uso WiFi/CNC y diseño de "tickets" de red |
| [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md) | Matriz hardware / conectividad / servicios × SKU |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Guía de fragmentación del heap; sección de fragmentación de CNC serie + WiFi remoto |
