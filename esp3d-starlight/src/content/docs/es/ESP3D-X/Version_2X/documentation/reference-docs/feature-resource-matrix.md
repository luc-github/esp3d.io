---
title: "Matriz de compatibilidad de funciones y recursos"
---

**Audiencia:** desarrolladores de firmware  
**Última actualización:** 21 de marzo de 2026  

Este documento complementa a [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md), [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) y las opciones de funciones de CMake en `CMakeLists.txt` / `cmake/sanity_check.cmake`. Indica **qué funciones pueden coexistir**, cuáles son **mutuamente excluyentes en tiempo de compilación** y cuáles deberían **limitar o pausar** su actividad en tiempo de ejecución cuando comparten la radio, lwIP, el heap o el bus de flash.

---

## 1. Leyenda (semántica de las celdas)

| Símbolo | Significado |
|--------|---------|
| **OK** | Compatibles entre sí; sin coordinación especial más allá del diseño normal de tareas. |
| **BUILD⊥** | **Opciones de CMake** mutuamente excluyentes — configure una u otra (la verificación de integridad falla si ambas están activadas). |
| **RISK** | Permitido en principio, pero la **contención** (CPU, búferes de lwIP, fragmentación del heap) puede provocar latencia, `EAGAIN` u OOM; vea las notas. |
| **THROTTLE** | Un lado debería **ceder ancho de banda o CPU** mientras el otro mantiene la prioridad (política, no siempre impuesta aún en el código). |
| **PAUSE** | Un lado debería **aplazar su trabajo** hasta que el otro termine (espíritu similar a FS `accessFS` / `releaseFS`). |
| **NO (runtime)** | No viable en esta configuración de producto (p. ej. DRAM insuficiente) incluso si se pudieran forzar las opciones de compilación. |
| **POLICY** | **Configuración de producto objetivo**: se desaconseja la combinación o debería desactivarse en una futura verificación de compilación/tiempo de ejecución; hoy aún puede compilar. |

---

## 2. Transporte CNC frente al rol de WiFi (modelo de producto previsto)

El **enlace CNC** (exactamente una ruta lógica hacia el controlador de la máquina) es una de estas opciones:

- **Cliente de socket** — TCP sobre **WiFi** STA hacia la CNC (FluidNC, etc.).
- **Cliente WebSocket** — `ws://` sobre **WiFi** STA hacia la CNC cuando `WS_CLIENT_SERVICE` está ON (`SOCKET_CLIENT_SERVICE` debe estar OFF). Vea [websocket_client.md](../codewiki/websocket_client.md).
- **Serie** — UART hacia la CNC.
- **Serie por USB** — USB CDC hacia la CNC (cuando está habilitado).
- **Bluetooth** — SPP o BLE GATT hacia la CNC (cuando se usa `BT_SERVICE` en lugar de WiFi).

### 2.1 WiFi no debe «compartirse» cuando la CNC usa el cliente de socket

**Regla de producto:** si el **cliente de socket** es el transporte de la CNC, **WiFi STA debería reservarse para esa sesión TCP**, y no usarse a la vez como canal **remoto** general (servidor HTTP, WebUI, WebDAV, descubrimiento, subidas pesadas). De lo contrario, la contención de lwIP, CPU y heap competiría con el canal GCode en tiempo real (vea §4.2 en la matriz de abajo).

**SKU preferido:**

| Transporte CNC | Propósito de WiFi STA | Postura típica de CMake |
|---------------|------------------|----------------------|
| **Cliente de socket** | **Solo CNC** (TCP saliente) | `SOCKET_CLIENT_SERVICE=ON`, **`WEB_SERVICES=OFF`** (y opciones dependientes desactivadas): sin «remoto por WiFi» en paralelo sobre el mismo firmware. |
| **Serie o serie por USB** | **Remoto** (navegador, herramientas) | `WIFI_SERVICE=ON`, `WEB_SERVICES=ON`, **`SOCKET_CLIENT_SERVICE=OFF`** (opcionalmente **`WS_CLIENT_SERVICE=ON`** si la CNC habla WebSocket en lugar de TCP sin procesar — sigue siendo **BUILD⊥** con `SOCKET_CLIENT_SERVICE`). |
| **Bluetooth** | No aplicable en esta placa con WiFi | **BUILD⊥** con `WIFI_SERVICE` (sin PSRAM). La CNC por BT implica **no** tener una pila WiFi concurrente para remoto en la misma imagen. |

Así pues: **o** bien WiFi transporta el enlace CNC **o** bien WiFi transporta los servicios remotos — **no ambos** a nivel de producto, aunque el código aún pueda permitir ambas opciones para la puesta en marcha y las pruebas.

### 2.2 Compilación frente a tiempo de ejecución

- **`sanity_check.cmake` (impuesto):** con `SOCKET_CLIENT_SERVICE` **ON**, **`SSDP_SERVICE`**, **`WEBUI_SERVER`**, **`WS_SERVER_SERVICE`** y **`WS_CLIENT_SERVICE`** (WebSocket saliente hacia la CNC) deben estar **OFF** (`FATAL_ERROR` de CMake si alguna está activada).
- **Aún permitidos juntos:** `SOCKET_CLIENT_SERVICE` + `WEB_SERVICES` con solo rutas HTTP ligeras (sin paquete WebUI, sin SSDP, sin servidor de datos WS) — sujeto al **RISK** de §4.2; prefiera `WEB_SERVICES OFF` para el SKU estricto de solo CNC.
- **Tiempo de ejecución:** respuestas «busy» opcionales futuras en HTTP cuando el modo CNC por socket está activo — no implementado aquí.
- **Documentación / revisiones:** las nuevas funciones que añadan tráfico WiFi deberían asumir **CNC serie/USB + WiFi remoto** *o* **WiFi solo CNC**, salvo que la PSRAM u otro producto reparta las radios.

---

## 3. Exclusiones mutuas en tiempo de compilación (sanity_check / reglas de producto)

Estas se imponen o se asumen en la compilación; la matriz de abajo no repite todos los pares.

| Par | Motivo |
|------|--------|
| **WiFi** frente a **BT** (`WIFI_SERVICE` frente a `BT_SERVICE`) | Sin PSRAM en el destino: las pilas WiFi + BT no pueden coexistir en la DRAM interna. Además, complejidad de radio/coexistencia. Vea [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) §1. |
| **Servidor de socket** frente a **cliente de socket** | Conflicto de rol de producto: servidor TCP entrante frente a TCP saliente hacia la CNC. |
| **Subida de archivos bajo BT** | **NO** en tiempo de ejecución: un presupuesto de ~10 KB de DRAM hace inseguros los búferes grandes de POST/multipart; las subidas están desactivadas / se evitan en las rutas BT. |
| **Cliente de socket** + **SSDP / WEBUI_SERVER / WS_SERVER_SERVICE / WS_CLIENT_SERVICE** | **BUILD⊥** (`sanity_check.cmake`): no se pueden activar con `SOCKET_CLIENT_SERVICE`. |
| **Cliente de socket** + **WEB_SERVICES** (solo HTTP, sin servidor WebUI/SSDP/WS) | **POLICY** / **RISK** (§2.1, §4.2): permitido en el momento de la configuración; aún compite por lwIP/heap. |

---

## 4. Matriz entre funciones (alto nivel)

Las filas y las columnas son **subsistemas principales**. Lea la intersección; la diagonal vacía es **OK** consigo misma.

### 4.1 Radio / transporte (quién puede estar «activado»)

|  | **WiFi STA** | **BT (SPP/BLE)** | **Serie / serie por USB** |
|--|:------------:|:----------------:|:-----------------------:|
| **WiFi STA** | — | **BUILD⊥** | **OK** (hardware independiente) |
| **BT (SPP/BLE)** | **BUILD⊥** | — | **OK** |
| **Serie / serie por USB** | **OK** | **OK** | — |

### 4.2 Pila WiFi: consumidores de red concurrentes (tiempo de ejecución)

Todos estos comparten **lwIP**, la **CPU** y a menudo el **heap** para los búferes. Técnicamente pueden activarse a la vez; **§2.1** marca **cliente de socket + HTTP/WS/WebDAV** como **POLICY** (no debería distribuirse como el SKU de mando CNC predeterminado). La matriz usa **RISK** para la contención técnica si ambas permanecen activadas.

|  | **mDNS** | **SSDP** | **Servidor HTTP** | **Servidor WebSocket** | **WebDAV** | **Cliente de socket (CNC)** | **NTP / notificaciones** |
|--|:--------:|:--------:|:---------------:|:--------------------:|:----------:|:----------------------:|:------------------------:|
| **mDNS** | — | **OK** | **OK** | **OK** | **OK** | **OK** | **OK** |
| **SSDP** | **OK** | — | **OK** | **OK** | **OK** | **OK** | **OK** |
| **Servidor HTTP** | **OK** | **OK** | — | **RISK** | **RISK** | **RISK** | **OK** |
| **Servidor WebSocket** | **OK** | **OK** | **RISK** | — | **RISK** | **RISK** | **OK** |
| **WebDAV** | **OK** | **OK** | **RISK** | **RISK** | — | **RISK** | **OK** |
| **Cliente de socket (CNC)** | **OK** | **OK** | **RISK** | **RISK** | **RISK** | — | **OK** |
| **NTP / notificaciones** | **OK** | **OK** | **OK** | **OK** | **OK** | **OK** | — |

**RISK** aquí significa: **subidas** pesadas (HTTP POST multipart, WebDAV PUT) más tráfico **WebSocket binario** más **TX del cliente de socket** pueden producir tramos largos de **`EAGAIN`**, ritmo de envío interrumpido o fragmentación bajo carga — no es un error de compilación, sino un problema de **planificación y búferes**.

### 4.3 Almacenamiento y bus

|  | **FS en flash (LittleFS)** | **Tarjeta SD** | **Servicio de archivos HTTP** | **Subida de firmware / OTA** |
|--|:----------------------:|:-------------:|:---------------------:|:--------------------------:|
| **FS en flash** | — | **OK** (buses distintos en las placas típicas) | **RISK** (bus de flash + caché) | **PAUSE** otros escritores de flash |
| **Tarjeta SD** | **OK** | — | **OK** / **RISK** | **OK** |
| **Servicio de archivos HTTP** | **RISK** | **OK** / **RISK** | — | **THROTTLE** |
| **Subida de firmware** | **PAUSE** | varía | **THROTTLE** | — |

Detalle de la contención de flash: [ESP32_Flash_Conflict_Management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ESP32_Flash_Conflict_Management.md).  
Estilo de **escritor único** a nivel de aplicación para flash: `ESP3DFlash::accessFS` / `releaseFS` en `main/modules/filesystem/esp3d_flash.cpp` (contador de anidamiento + gancho BSP opcional).

---

## 5. «Tickets» — política de arbitraje (objetivo de diseño)

Esta sección describe el comportamiento **previsto** para que los futuros cambios de código se mantengan coherentes. Refleja la idea de **acceso a FS**: un **arriendo** lógico sobre un recurso compartido, no necesariamente un único mutex global para todo.

### 5.1 Clases de recursos

1. **NET_BULK_IN** — transferencias entrantes grandes (subida HTTP POST, WebDAV PUT, datos binarios WebSocket en bloque desde el cliente).  
2. **NET_BULK_OUT** — salientes grandes (descarga de archivos, flujo de fragmentos de WebUI).  
3. **NET_REALTIME** — flujo del cliente de socket CNC, GCode / estado sensible al tiempo (cuando el producto está en modo «streaming» o «trabajo activo»).  
4. **FS_FLASH** — ya cubierto por `accessFS` / `releaseFS` para el FS respaldado en flash.

### 5.2 Prioridad cuando *no* se transmiten datos CNC

Cuando **no hay un flujo en tiempo real activo de alta prioridad** desde/hacia la CNC por el cliente de socket:

| Titular | Otros |
|--------|--------|
| **NET_BULK_IN** (subida) | El cliente de socket puede **THROTTLE** (trozos más pequeños, retroceso más largo ante `EAGAIN`); los **broadcasts** de WebSocket pueden **THROTTLE** o combinarse. |
| **NET_BULK_OUT** (descarga) | Misma clase de **RISK** con las subidas; prefiera **un solo bloque grande** a la vez cuando sea posible. |

Racional: las subidas de mantenimiento (WebUI, macros) deberían **completarse**; el cliente de socket puede tolerar un rendimiento ligeramente menor cuando no hay transmisión.

### 5.3 Prioridad cuando *se transmite* (tiempo real tipo trabajo)

Cuando **NET_REALTIME** está activo (tráfico CNC continuo o de alta tasa):

| Regla | Detalle |
|------|--------|
| **PAUSE** | **NET_BULK_IN** (subidas HTTP/WS/WebDAV) no debería **ejecutarse** en paralelo — rechazar con 503 / busy, o encolar hasta que termine el flujo. |
| **THROTTLE** | **NET_BULK_OUT** (descargas grandes) debería **ralentizarse** (ventanas TCP más pequeñas, lecturas retrasadas, menos fragmentos en paralelo) para que lwIP y la CPU dejen margen al cliente de socket y a la UI. |
| **OK** | El plano de control pequeño (comandos REST, JSON de estado) puede permanecer activado si se demuestra que es ligero. |

Esto coincide con la expectativa del usuario: **la transmisión bloquea las subidas**; **las descargas se degradan**, no necesariamente se prohíben.

### 5.4 Boceto de API (implementación opcional)

Hasta que exista un módulo central, trate esto como una **lista de comprobación** para los manejadores:

- `acquireNetTicket(NetTicketClass c)` / `releaseNetTicket(NetTicketClass c)` — recuento de referencias o enum de prioridad; **sin** espera activa en el contexto de LVGL.  
- Manejador multipart de HTTP: al iniciar el POST → `acquire(NET_BULK_IN)`; al completar/error → `release`.  
- Ruta de datos en bloque de WebSocket: igual.  
- Cliente de socket: antes del bucle sostenido de TX, `acquire(NET_REALTIME)` o consulte el estado del ticket para ajustar el tamaño de fragmento y el retroceso ante `EAGAIN`.  
- **Interacción con FS:** subir **a flash** aún requiere `accessFS` sobre el objeto del sistema de archivos; el **ticket de red** y el **ticket de FS** son ortogonales, pero ambos pueden ser necesarios para «subir a LittleFS».

### 5.5 Relación con `accessFS` / `releaseFS`

| Mecanismo | Alcance |
|-----------|--------|
| `ESP3DFlash::accessFS` / `releaseFS` | **Serializa las operaciones del FS en flash** y señala el estado «FS ocupado». |
| **Tickets de red** (propuestos) | **Serializan o priorizan el trabajo que pesa sobre lwIP** para que el tiempo real de la CNC y las subidas no se priven entre sí. |

Use **ambos** cuando una subida escriba en flash: el arriendo de red evita streams TCP en competencia; el arriendo de FS evita que escritores/lectores de LittleFS concurrentes entren en conflicto con la UI u otras operaciones de archivos.

---

## 6. Mantenimiento

Al añadir una nueva `OPTION()` de CMake o un nuevo servicio de red:

1. Actualice **§3** si es mutuamente excluyente con una función existente.  
2. Revise **§2** si cambia el modelo de responsabilidad entre el transporte CNC y WiFi.  
3. Añada una **fila/columna** en **§4** si comparte radio, lwIP, heap o flash de una nueva manera.  
4. Si el comportamiento es **política** (transmisión frente a inactividad), documéntelo en **§5** antes de cambiar el código del manejador.

## Ver también

- [features.md](features-matrix.md) — matriz de SKU de hardware / servicios frente al `CMakeLists.txt` raíz; **§9** = lista de pendientes de implementación (TLS, hora, Lua, …).  
- [features_ui.md](ui-features-matrix.md) — UI TFT / LVGL × SKU; parte de la UI de los pendientes de §9.  
- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — montículo, BT frente a WiFi, fragmentación.  
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — transportes y modelo de estado.  
- http_service_refactoring.md — arquitectura HTTP.  
- `cmake/sanity_check.cmake` — exclusiones impuestas.
