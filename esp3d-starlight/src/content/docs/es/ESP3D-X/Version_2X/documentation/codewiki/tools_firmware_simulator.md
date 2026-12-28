---
title: "Simulador de firmware (`tools/fw_simulator`)"
---

# Simulador de firmware (`tools/fw_simulator`)

El simulador de firmware es una **herramienta de desarrollo en el lado del PC** que simula el firmware de mandos CNC e impresoras 3D a través de un puerto serie físico o virtual. Permite a los desarrolladores probar el firmware del mando de extremo a extremo—including el envío de GCode, las actualizaciones de posición, la realimentación de temperatura y la consulta de estado—sin necesidad de tener hardware CNC real conectado.

Forma parte de la familia más amplia de [herramientas de compilación y desarrollo](tools_build_scripts.md) y encaja de forma natural con los [clientes de comunicación](tools_communication_clients.md) (BT, serie, telnet, WebSocket) que pueden usarse en la misma estación de trabajo.

---

## Tabla de contenidos

1. [Propósito y alcance](#1-propósito-y-alcance)
2. [Arquitectura de módulos](#2-arquitectura-de-módulos)
3. [Descripción general de archivos](#3-descripción-general-de-los-archivos)
4. [Punto de entrada – `fw_simulator.py`](#4-punto-de-entrada--fw_simulatorpy)
5. [Utilidades comunes – `esp3d_common.py`](#5-utilidades-comunes--esp3d_commonpy)
6. [Módulos de firmware](#6-módulos-de-firmware)
   - 6.1 [FluidNC (`fluidnc.py`)](#61-fluidnc-fluidncpy)
   - 6.2 [Marlin (`marlin.py`)](#62-marlin-marlinpy)
   - 6.3 [Repetier (`repetier.py`)](#63-repetier-repetierpy)
   - 6.4 [Smoothieware (`smoothieware.py`)](#64-smoothieware-smoothiewarepy)
7. [Cobertura de comandos GCode](#7-cobertura-de-comandos-gcode)
8. [Flujo de datos](#8-flujo-de-datos)
9. [Gestión de estado](#9-gestión-del-estado)
10. [Modelo de simulación de temperatura](#10-modelo-de-simulación-de-temperatura)
11. [Rotación de los informes de estado de FluidNC](#11-rotación-del-informe-de-estado-de-fluidnc)
12. [Añadir un nuevo módulo de firmware](#12-añadir-un-nuevo-módulo-de-firmware)
13. [Uso](#13-uso)
14. [Relación con otros módulos](#14-relación-con-otros-módulos)

---

## 1. Propósito y alcance

El firmware del mando que se ejecuta en el ESP32 se comunica con el controlador CNC/impresora 3D mediante uno de varios transportes (serie, USB-serie, Bluetooth, socket). Durante el desarrollo no es práctico tener hardware CNC real conectado en cada estación de trabajo. El simulador de firmware cubre esta carencia:

- Acepta el mismo conjunto de comandos GCode y propietarios que aceptaría el firmware real.
- Da seguimiento al estado de la máquina (posiciones, modo de movimiento, temperaturas) y genera respuestas realistas y conformes con el protocolo.
- Refleja en la consola las líneas de registro del mando para que el desarrollador pueda supervisar ambos lados de la conversación.
- Admite el protocolo serie basado en líneas del mando, así como el modelo de comandos de un solo byte en tiempo real que utilizan los firmwares de la familia Grbl.

**Alcance:** solo desarrollo/pruebas. El simulador se ejecuta en una estación de trabajo (Python 3) y se comunica con el mando ESP32 a través de un par de puertos serie reales o virtuales (p. ej. `socat` en Linux).

---

## 2. Arquitectura de módulos

```mermaid
graph TD
    subgraph "tools/fw_simulator/"
        FWS["fw_simulator.py\n(Punto de entrada / despachador)"]
        CMN["esp3d_common.py\n(Utilidades compartidas)"]
        FLU["fluidnc.py\n(FluidNC CNC)"]
        MAR["marlin.py\n(Marlin 3D)"]
        REP["repetier.py\n(Repetier 3D)"]
        SMO["smoothieware.py\n(Smoothieware 3D)"]
    end

    FWS -->|importaciones| CMN
    FWS -->|selecciona y llama a processLine| FLU
    FWS -->|selecciona y llama a processLine| MAR
    FWS -->|selecciona y llama a processLine| REP
    FWS -->|selecciona y llama a processLine| SMO

    FLU -->|importaciones| CMN
    MAR -->|importaciones| CMN
    REP -->|importaciones| CMN
    SMO -->|importaciones| CMN

    SERIAL["Puerto serie\n(115200 baudios)"] <-->|lectura/escritura| FWS
    ESP32["Colgante ESP32\n(serial_client / usb_serial_client)"] <-->|UART| SERIAL
```

Cada **módulo de firmware** es un plugin autónomo. El despachador (`fw_simulator.py`) gestiona el puerto serie y el bucle de lectura; los módulos de firmware solo implementan el procesamiento de comandos y la lógica de estado.

---

## 3. Descripción general de los archivos

| Archivo | Función |
|---|---|
| `fw_simulator.py` | Punto de entrada de la CLI. Escanea los puertos serie, abre la conexión, selecciona el plugin de firmware y ejecuta el bucle de lectura principal. |
| `esp3d_common.py` | Utilidades compartidas de color ANSI, temporizador de milisegundos y las funciones `send_echo()` / `wait()` que utilizan todos los módulos de firmware. |
| `fluidnc.py` | Simula **FluidNC** (CNC, 6 ejes). Implementa `processLine()` y el formato completo de informe de estado compatible con Grbl. |
| `marlin.py` | Simula **Marlin** (impresión 3D). Implementa `processLine()` además de la física de temperatura del extrusor y de la cama calentada. |
| `repetier.py` | Simula **Repetier** (impresión 3D). Estructuralmente idéntico a `marlin.py`; misma superficie de GCode. |
| `smoothieware.py` | Simula **Smoothieware** (impresión 3D). Estructuralmente idéntico a `marlin.py`; misma superficie de GCode. |

---

## 4. Punto de entrada – `fw_simulator.py`

### `main()`

```
python fw_simulator.py <firmware>
```

donde `<firmware>` es uno de: `marlin`, `repetier`, `smoothieware`, `grbl`, `fluidnc`.

**Secuencia de inicio:**

```mermaid
flowchart TD
    A([Inicio]) --> B{argc >= 2?}
    B -- No --> USAGE[Mostrar uso y salir]
    B -- Sí --> C[Normalizar fw_name a minúsculas]
    C --> D{¿Firmware conocido?}
    D -- No --> ERR[Mostrar error y salir]
    D -- Sí --> E[Cargar módulo de firmware]
    E --> F[Enumerar puertos serie]
    F --> G{¿Puerto con SERIAL\nen la descripción?}
    G -- No --> NOPORT[Mostrar error y salir]
    G -- Sí --> H[Abrir el puerto a 115200 baudios]
    H --> I{¿fw tiene el método run?}
    I -- Sí --> J[Llamar a fw.run - bucle a nivel de byte]
    I -- No --> K[Bucle principal basado en readline]
    K --> L{¿ser.in_waiting?}
    L -- No --> L
    L -- Sí --> M[readline + decodificar UTF-8]
    M --> N{¿Empieza con corchete?}
    N -- Sí --> L
    N -- No --> O[fw.processLine line ser]
    O --> P{¿La respuesta no está vacía?}
    P -- Sí --> Q[common.send_echo ser response]
    Q --> L
    P -- No --> L
    J --> END([KeyboardInterrupt - salir])
    K --> END
```

### Detección de puertos

El dispatcher recorre `serial.tools.list_ports.comports()` y selecciona el primer puerto cuya **descripción** contiene la cadena `"SERIAL"` (distinguiendo mayúsculas y minúsculas). En Linux suele ser un adaptador USB-serie; en Windows coincide con los puertos COM expuestos por el puente USB del mando CNC. El puerto se abre a una velocidad fija de **115 200** baudios.

### Filtrado de líneas de registro

Las líneas que comienzan con `[` se ignoran silenciosamente. Esto cubre:
- Líneas de registro de ESP3D: `[esp...]`
- Secuencias de escape ANSI: `[0;...`, `[1;...`

Esto evita que la salida de depuración del propio mando CNC se reintroduzca en el procesador de GCode.

### Protocolo `run()` opcional

Si el módulo de firmware seleccionado exporta una función `run(ser)`, el dispatcher le delega todo el bucle de eventos. Esto permite admitir firmwares (por ejemplo, los comandos en tiempo real de Grbl) que requieren una lectura a nivel de bytes en lugar de a nivel de línea.

---

## 5. Utilidades comunes – `esp3d_common.py`

### `bcolors`

Constantes de color ANSI de terminal utilizadas en todos los módulos para la salida por consola:

| Constante | Color | Se usa para |
|---|---|---|
| `COL_BLUE` | Azul | Líneas recibidas del mando CNC |
| `COL_GREEN` | Verde | Mensajes de estado / información del simulador |
| `COL_RED` | Rojo | Mensajes de error |
| `COL_PURPLE` | Púrpura | Líneas recibidas durante las esperas de `wait()` |
| `COL_ORANGE` | Naranja | (disponible, no asignado actualmente) |
| `COL_CYAN` | Cian | (disponible, no asignado actualmente) |
| `BOLD` / `UNDERLINE` | — | Decoraciones de texto |
| `END_COL` | Restablecer | Termina las secuencias de color |

### `current_milli_time()`

Devuelve `round(time.time() * 1000)`: una marca de tiempo con precisión de milisegundos utilizada por los bucles de espera activa de `wait()` y por la simulación de temperatura de la familia Marlin.

### `wait(durationms, ser)`

Mantiene un bucle activo durante `durationms` milisegundos mientras drena los datos serie entrantes e imprime en púrpura cada línea recibida. Los módulos de firmware lo utilizan para simular el retardo de ejecución de los comandos sin bloquear la ruta de RX serie.

### `send_echo(ser, msg)`

Escribe `msg + "\n"` en el puerto serie (codificado en UTF-8), lo vacía e imprime el mensaje en stdout sin marcadores de color.

---

## 6. Módulos de firmware

### 6.1 FluidNC (`fluidnc.py`)

Simula **FluidNC v3.x**, el firmware CNC basado en Grbl que se utiliza con el mando CNC. A diferencia de los módulos de impresora 3D, FluidNC:
- Rastrea **seis ejes**: X, Y, Z, A, B, C.
- Informa del estado en el formato en tiempo real de Grbl (`<Status|MPos:...|FS:...|Bf:...|WCO:...|...>`).
- Responde a los comandos con el prefijo `$` (`$H`, `$J=`, `$I`).
- Utiliza un **contador de informes** rotativo para alternar los campos de estado opcionales en las consultas `?` sucesivas.

#### Comandos admitidos

| Prefijo de comando | Manejador | Descripción |
|---|---|---|
| `G0` | `G0_G1_response()` | Movimiento rápido (6 ejes) |
| `G1` | `G0_G1_response()` | Movimiento lineal (6 ejes) |
| `G90` | `G90_response()` | Modo de posicionamiento absoluto |
| `G91` | `G91_response()` | Modo de posicionamiento relativo |
| `$H` | `Home_response()` | Ir a origen en todos los ejes o en ejes seleccionados |
| `$J=` | `Jog_response()` | Movimiento jog (elimina los prefijos G90/G91/G21) |
| `$I` | `info_response()` | Devuelve la cadena de versión del firmware |
| `?` | `status_response()` | Informe de estado en tiempo real |
| Cualquier `M`, `G`, `N`, `$` | — | Acuse de recibo genérico `ok (cmd)` |

#### Formato del informe de estado

```
<Idle|MPos:X,Y,Z,A,B,C|FS:0,0|Bf:15,128|[WCO|Ov|A:S|Pn]>
```

Los campos opcionales rotan en un ciclo de 10 informes (consulte [§11](#11-rotación-del-informe-de-estado-de-fluidnc)).

#### Ayudante `ok()`

Elimina el prefijo de numeración de línea `N<num>` y el sufijo `*<checksum>` cuando están presentes y, a continuación, devuelve `ok <N>` o `ok (cmd)`.

---

### 6.2 Marlin (`marlin.py`)

Simula **Marlin** — el firmware de impresora 3D dominante. Rastrea la posición de 3 ejes (X, Y, Z) y dos canales de temperatura (extrusor E0, cama calentada B) con una simulación de calentamiento/enfriado basada en la física.

#### Comandos admitidos

| Prefijo de comando | Manejador | Descripción |
|---|---|---|
| `G0` / `G1` | `G0_G1_response()` | Movimiento (3 ejes, absoluto o relativo) |
| `G28` | `G28_response()` | Ir al origen (con simulación de ocupación de 3 segundos) |
| `G29 V4` | `G29_V4_response()` | Nivelación automática de la cama (cuadrícula de 4×4, ~48 s en total) |
| `G90` | `G90_response()` | Modo absoluto |
| `G91` | `G91_response()` | Modo relativo |
| `M104` | `M104_response()` | Fijar la temperatura del extrusor (no bloqueante) |
| `M105` | `M105_response()` | Consultar temperaturas |
| `M106` | `M106_response()` | Encender el ventilador |
| `M107` | `M107_response()` | Apagar el ventilador |
| `M109` | `M109_response()` | Fijar la temperatura del extrusor y **esperar** |
| `M114` | `M114_response()` | Consultar la posición actual |
| `M140` | `M140_response()` | Fijar la temperatura de la cama (no bloqueante) |
| `M190` | `M190_response()` | Fijar la temperatura de la cama y **esperar** |
| `M220` | `M220_response()` | Fijar el porcentaje de velocidad de avance |
| `M108` | (detección en el bucle) | Cancelar la espera de calentamiento (durante M109/M190) |

#### Formato de la respuesta de temperatura

```
ok T:210.25 /215.00 B:59.80 /60.00 @:127 B@:0
```

### 6.3 Repetier (`repetier.py`)

Simula el firmware **Repetier**. La implementación es **estructuralmente idéntica** a `marlin.py` — la misma cobertura de GCode, la misma simulación de temperatura, la misma tabla de despacho de comandos. La distinción importa porque el firmware del mando puede aplicar un análisis de respuestas específico de Repetier. Disponer de un módulo dedicado deja la puerta abierta a divergencias propias de Repetier sin tocar el módulo de Marlin.

---

### 6.4 Smoothieware (`smoothieware.py`)

Simula **Smoothieware**. Nuevamente estructuralmente idéntico a `marlin.py`. Smoothieware fue un firmware híbrido popular para impresoras 3D / CNC; la simulación ofrece la misma superficie de GCode compatible con Marlin, de modo que puedan probarse los mismos flujos de la interfaz del mando.

---

## 7. Cobertura de comandos GCode

| Comando | FluidNC | Marlin | Repetier | Smoothieware |
|---|:---:|:---:|:---:|:---:|
| G0 / G1 (movimiento) | ✓ (6 ejes) | ✓ (3 ejes) | ✓ (3 ejes) | ✓ (3 ejes) |
| G28 (origen) | variante `$H` | ✓ | ✓ | ✓ |
| G29 V4 (nivelación de la cama) | — | ✓ | ✓ | ✓ |
| G90 (modo absoluto) | ✓ | ✓ | ✓ | ✓ |
| G91 (modo relativo) | ✓ | ✓ | ✓ | ✓ |
| M104 (fijar temperatura del extrusor) | — | ✓ | ✓ | ✓ |
| M105 (consultar temperaturas) | — | ✓ | ✓ | ✓ |
| M106 / M107 (ventilador) | — | ✓ | ✓ | ✓ |
| M108 (cancelar espera) | — | ✓ | ✓ | ✓ |
| M109 (esperar temperatura del extrusor) | — | ✓ | ✓ | ✓ |
| M114 (consultar posición) | — | ✓ | ✓ | ✓ |
| M140 (fijar temperatura de la cama) | — | ✓ | ✓ | ✓ |
| M190 (esperar temperatura de la cama) | — | ✓ | ✓ | ✓ |
| M220 (% de avance) | — | ✓ | ✓ | ✓ |
| ? (informe de estado) | ✓ | — | — | — |
| $H (origen) | ✓ | — | — | — |
| $J= (desplazamiento manual) | ✓ | — | — | — |
| $I (información del firmware) | ✓ | — | — | — |
| Cualquier otro M / G / N / $ | Ok genérico | Ok genérico | Ok genérico | Ok genérico |

---

## 8. Flujo de datos

```mermaid
sequenceDiagram
    participant P as ESP32 Pendant
    participant S as Puerto serie
    participant FWS as fw_simulator.py
    participant FW as Módulo de firmware
    participant CMN as esp3d_common

    P->>S: Línea GCode, p. ej. G0 X10 Y20
    S->>FWS: ser.readline()
    FWS->>FWS: decodificar UTF-8 y eliminar los espacios en blanco
    alt la línea empieza con un corchete
        FWS->>FWS: ignorar - línea de registro del mando
        else GCode normal
        FWS->>FW: processLine(line, ser)
        FW->>FW: eliminar el prefijo N y el sufijo de suma de comprobación
        FW->>FW: comparar con la lista de métodos
        alt comando coincidente
            FW->>FW: actualizar el estado interno
            FW-->>FWS: devolver la cadena de respuesta
        else comando desconocido
            FW-->>FWS: echo:Comando desconocido ... ok
        end
        FWS->>CMN: send_echo(ser, response)
        CMN->>S: escribir la respuesta + salto de línea
        S->>P: respuesta del firmware
    end
```

### Comandos ocupados / bloqueantes

Algunos comandos (homing, nivelación de la cama, espera de temperatura) bloquean hasta que se cumple una condición. Durante el bucle de espera, el módulo:
1. Llama a `send_busy(ser, n)`, que envía mensajes `echo:busy: processing` periódicos.
2. Vacía los bytes serie entrantes para no perder el latido del mando.
3. Para M109/M190: comprueba si se han recibido comandos de cancelación `M108` durante la espera.

```mermaid
sequenceDiagram
    participant P as ESP32 Colgante
    participant FW as Módulo de firmware

    P->>FW: M109 S215
    loop Hasta que T esté dentro de 2 grados del objetivo
        FW->>P: echo:busy: processing
        FW->>FW: updateTemperatures()
        FW->>P: T:195.20 /215.00 B:59.10 /0.00 @:127 B@:0
        alt M108 recibido durante la espera
            P->>FW: M108
            FW->>FW: stop_heating = True - break loop
        end
    end
    FW->>P: ok (M109 S215)
```

---

## 9. Gestión del estado

Cada módulo de firmware mantiene un estado global a nivel de módulo que persiste entre las llamadas a comandos dentro de una sesión:

```mermaid
classDiagram
    class FluidNCState {
        +dict positions: X Y Z A B C
        +dict modes: absolute
        +int report_counter
        +G0_G1_response() actualiza las posiciones
        +Home_response() pone a cero los ejes seleccionados
        +Jog_response() delega en G0_G1
        +status_response() lee las posiciones y report_counter
    }

    class Marlin3DState {
        +dict positions: X Y Z
        +dict modes: absolute
        +bool stop_heating
        +G0_G1_response() actualiza las posiciones
        +G28_response() pone a cero los ejes seleccionados
        +M104_response() actualiza el objetivo de E0
        +M109_response() bloquea hasta que E0 esté cerca del objetivo
        +M140_response() actualiza el objetivo de B
        +M190_response() bloquea hasta que B esté cerca del objetivo
    }

    class TemperatureChannel {
        +float value
        +float target
        +int lastTime
        +float heatspeed
        +float coolspeed
        +float variation
    }

    Marlin3DState "1" *-- "2" TemperatureChannel : E0 extrusor + B cama
```

> **Nota:** El estado es global por proceso de Python. Reiniciar el simulador restablece todas las posiciones a 0 y las temperaturas a la temperatura ambiente.

---

## 10. Modelo de simulación de temperatura

Los tres módulos de impresora 3D (Marlin, Repetier, Smoothieware) comparten una física de temperatura idéntica implementada en `updateTemperatures(entry, timestp)`:

```mermaid
flowchart LR
    subgraph Physics["updateTemperatures()"]
        direction TB
        T["valor actual"] --> D1{¿valor + 5 < objetivo?}
        D1 -- Sí, calentando rápido --> INC["value += heatspeed x delta_t / 1000"]
        D1 -- No --> D2{¿valor - 5 > objetivo?}
        D2 -- Sí, enfriando rápido --> DEC["value -= coolspeed x delta_t / 1000"]
        D2 -- No --> D3{¿valor dentro de 2 del objetivo?}
        D3 -- Sí, en el punto de consigna --> RAND["value = target + variation x random -0.5 a 0.5"]
        D3 -- No --> D4{¿valor < objetivo?}
        D4 -- Sí, calentamiento lento --> INC2["value += heatspeed/3 x delta_t / 1000"]
        D4 -- No, enfriamiento lento --> DEC2["value -= coolspeed/3 x delta_t / 1000"]
    end
```

### Parámetros de canal predeterminados

| Canal | heatspeed | coolspeed | variation |
|---|---|---|---|
| E0 (extrusor) | 0.6 °C/s | 0.8 °C/s | ± 0.25 °C |
| B (cama calentada) | 0.2 °C/s | 0.8 °C/s | ± 0.25 °C |

- La cama se calienta más despacio que el extrusor (mayor masa térmica).
- Se aplica un término de variación aleatoria cuando está a ± 2 °C del objetivo, para simular un ruido de sensor realista.
- Cuando el objetivo = 0, el canal se enfría hacia la temperatura ambiente (20 °C).

---

## 11. Rotación del informe de estado de FluidNC

La respuesta al comando `?` de FluidNC varía entre consultas sucesivas para poner a prueba distintas rutas de la interfaz del mando CNC. La variable `report_counter` cicla de 1 → 10 y selecciona qué campos de estado opcionales se añaden a cada respuesta:

```mermaid
stateDiagram-v2
    [*] --> Count1 : primera consulta con signo de interrogación
    Count1 --> Count2 : siguiente consulta
    Count2 --> Count3 : siguiente consulta
    Count3 --> Count4to10 : siguiente consulta
    Count4to10 --> Count4to10 : se repite hasta 10
    Count4to10 --> Count1 : el contador llega a 11 y vuelve a 1

    Count1 : report_counter = 1\nCampo WCO añadido\nWCO 0.000 0.000 0.000 1.000 1.000 1.000
    Count2 : report_counter = 2\nCampos Ov y Pn añadidos\nOv 100 100 100 y Pn XYZ
    Count3 : report_counter = 3\nCampos A y Pn añadidos\nA S y Pn P
    Count4to10 : report_counter = 4 a 10\nCampos A y Pn añadidos\nA S y Pn P
```

**Anatomía de la respuesta de estado completa:**

```
<Idle|MPos:0.000,0.000,0.000,0.000,0.000,0.000|FS:0,0|Bf:15,128|WCO:...|Ov:...|A:S|Pn:P>
  ^    ^                                          ^      ^          ^       ^      ^    ^
  |    6-axis machine position (X Y Z A B C)      |      |          |       |      |    Pin state
  |                                          Feed+Speed  |          |       |      Accessory state
  Machine status                           Planner buffer     WCO offset  Overrides
```

---

## 12. Añadir un nuevo módulo de firmware

Para añadir compatibilidad con un nuevo firmware (p. ej. `grblhal`):

**1.** Cree `tools/fw_simulator/grblhal.py` e importe el módulo común:

```python
import esp3d_common as common
```

**2.** Defina el estado a nivel de módulo:

```python
positions = {"X": 0.0, "Y": 0.0, "Z": 0.0}
modes = {"absolute": True}
```

**3.** Implemente las funciones de tratamiento con la firma estándar:

```python
def my_cmd_response(cmd, line, ser):
    # cmd  = stripped command string (no N-prefix, no checksum)
    # line = raw original line (used for N-number extraction in ok())
    # ser  = serial.Serial instance (for blocking commands that need to read/write)
    return "response string\n"
```

**4.** Defina la lista de despacho `methods`:

```python
methods = [
    {"str": "G0", "fn": G0_G1_response},
    {"str": "G1", "fn": G0_G1_response},
    # ...
]
```

**5.** Implemente `processLine(line, ser)` siguiendo el patrón estándar:

```python
def processLine(line, ser):
    time.sleep(0.01)
    cmd = line
    if line.startswith("N"):
        p = line.find(' ')
        cmd = line[p+1:]
        p = cmd.rfind('*')
        cmd = cmd[:p]
    for method in methods:
        if cmd.startswith(method["str"]):
            return method["fn"](cmd, line, ser)
    if line.startswith(("M", "G", "N", "$")):
        return ok(line)
    if "[esp" in line or "[0;" in line or "[1;" in line:
        return ""
    return 'echo:Unknown command: "' + line + '"\nok'
```

**6.** Registre el nombre en `fw_simulator.py`:

```python
elif fw_name == "grblhal":
    fw = grblhal
```

> Si el firmware requiere lectura a nivel de byte (no por línea) (p. ej. para comandos de un solo byte en tiempo real), implemente `run(ser)` en lugar de `processLine()`. El despachador llamará a `run()` con preferencia si existe.

---

## 13. Uso

### Requisitos previos

```bash
pip install pyserial
```

### Ejecución

```bash
cd tools/fw_simulator
python fw_simulator.py <firmware>
```

| Argumento | Simula |
|---|---|
| `fluidnc` | FluidNC CNC (6 ejes, compatible con Grbl) |
| `marlin` | Impresora 3D Marlin |
| `repetier` | Impresora 3D Repetier |
| `smoothieware` | Smoothieware |
| `grbl` | Grbl (referenciado en el dispatcher, módulo no incluido en este árbol) |

### Sesión de ejemplo (FluidNC)

```
Serial ports detected:
 - /dev/ttyUSB0: USB SERIAL converter
Found /dev/ttyUSB0 for TFT
Open port /dev/ttyUSB0
Now Simulating: fluidnc
```

### Clave de colores de la consola

| Color | Significado |
|---|---|
| Azul | Líneas recibidas del mando ESP32 |
| Púrpura | Líneas recibidas durante bucles de espera bloqueantes |
| (predeterminado) | Respuestas enviadas de vuelta al mando |
| Verde | Mensajes de estado del simulador |
| Rojo | Condiciones de error |

### Par de puertos serie virtuales (sin hardware)

En Linux se puede crear un par null-modem con `socat` para ejecutar el simulador sin hardware físico:

```bash
# Create the pair
socat -d -d pty,raw,echo=0,link=/tmp/ttyFW pty,raw,echo=0,link=/tmp/ttyPendant

# Terminal 1: start the simulator (auto-detects /tmp/ttyFW if description matches)
python fw_simulator.py fluidnc

# Terminal 2: connect the pendant or a test client to /tmp/ttyPendant
```

---

## 14. Relación con otros módulos

```mermaid
graph LR
    SIM["tools_firmware_simulator\neste módulo"]

    subgraph Firmware del mando ESP32
        SC["serial_client\nmain/modules/serial/"]
        USC["usb_serial_client\nmain/modules/usb_serial/"]
        GCH["CNC_Firmware_Integration\nhost GCode + manejadores"]
    end

    subgraph Otras herramientas de desarrollo
        CC["tools_communication_clients\nbt_client serial_client telnet"]
        BS["tools_build_scripts\nbuild_mgr size_report"]
    end

    SIM <-->|UART 115200 baudios| SC
    SIM <-->|Puente USB-serie| USC
    SC --> GCH
    USC --> GCH
    CC -.->|ruta de prueba alternativa| SIM
    BS -.->|contexto de compilación| SIM
```

| Módulo relacionado | Relación |
|---|---|
| [serial_client](serial_client.md) | El transporte principal en el lado del mando CNC que se conecta al puerto serie del simulador. El simulador sustituye al controlador CNC físico desde la perspectiva de este módulo. |
| [Integración con el firmware CNC](CNC_Firmware_Integration.md) | El servicio host de GCode y los analizadores de respuestas por firmware (`cnc_fluidnc`, `cnc_grbl`, `cnc_grblhal`) que se ejecutan en el ESP32 y que el simulador pone a prueba de extremo a extremo. |
| [usb_serial](usb_serial.md) | Transporte alternativo; el simulador también se puede alcanzar mediante un adaptador VCP USB-serie conectado al puerto USB OTG del mando CNC. |
| [tools_communication_clients](tools_build_scripts.md) | Clientes de prueba alternativos (BT, telnet, WebSocket) que pueden inyectar GCode en el mismo canal del mando CNC con independencia del simulador serie. |
| [tools_build_scripts](tools_build_scripts.md) | Contexto de gestión de la compilación; el simulador es una herramienta auxiliar de tiempo de desarrollo, no un artefacto de compilación ni un componente grabado. |

> **Límite del alcance:** El simulador prueba únicamente la ruta de **comunicación y análisis de GCode**. El renderizado de la interfaz de usuario con LVGL, la inicialización del BSP específica de cada hardware y la planificación de FreeRTOS no son evaluados por esta herramienta. Para pruebas a nivel de interfaz, consulte la documentación de [Interfaz de usuario y pantallas](UI_Framework_and_Screens.md) y las aplicaciones de prueba de fábrica en [Paquetes de soporte de placa](bsp.md).


## Documentos de diseño (repositorio)

- [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md)
