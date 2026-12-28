---
title: "Guía de scripting en Lua"
---

> Función disponible cuando el firmware se compila con `LUA_INTERPRETER_SERVICE=ON`

---

## ¿Qué es el scripting en Lua?

El mando puede ejecutar scripts de Lua 5.4 almacenados en su sistema de archivos flash o en la tarjeta SD. Los scripts pueden:

- Enviar comandos GCode o ESP3D a la máquina CNC (`print`)
- Leer las respuestas de la máquina (`available`, `readData`)
- Controlar pines GPIO (detección de botones, LED, relé)
- Esperar, iterar y reaccionar a eventos de hardware

Los scripts se ejecutan en una tarea en segundo plano: **no bloquean** la interfaz del mando ni la comunicación.

---

## Habilitar la función

En `CMakeLists.txt`:

```cmake
OPTION(LUA_INTERPRETER_SERVICE "Lua 5.4 interpreter service" ON)
```

O mediante el gestor de compilación para la variante `8mb_wifi_fluidnc` (ya habilitada de forma predeterminada).

Compruebe la salida de `[ESP420]`: busque la línea `lua:`.

---

## Ubicación y nomenclatura de los scripts

| Ruta | Sistema de archivos |
|------|------------|
| `/fs/script.lua` | Flash (LittleFS) |
| `/sd/script.lua` | Tarjeta SD |

Suba los scripts a la flash mediante el gestor de archivos de WebUI o WebDAV. Los scripts de la SD se pueden escribir directamente en la tarjeta.

**Límite de tamaño:** 2 048 bytes por archivo de script.

---

## Ejecutar un script

Envíelo desde cualquier cliente conectado (terminal serie, consola de WebUI, macro):

```
[ESP300]/fs/myscript.lua
```

Solo **se puede ejecutar un script a la vez**. Iniciar un segundo mientras hay uno activo devuelve un error.

---

## Controlar un script en ejecución

```
[ESP301]                  → query current status
[ESP301]action=PAUSE      → pause at the next safe point
[ESP301]action=RESUME     → resume from pause
[ESP301]action=ABORT      → stop immediately
```

**Respuesta de estado (texto sin formato):**
```
Status: running Script: /fs/myscript.lua Duration: 00:01:23
Status: paused  Script: /fs/myscript.lua Duration: 00:00:45
Status: idle
Status: error   Error: attempt to call nil value
```

**Respuesta de estado (JSON):**
```
[ESP301]json
{"status":"running","script":"/fs/myscript.lua","duration":"00:01:23"}
{"status":"idle"}
{"status":"error","error":"attempt to call nil value"}
```

---

## Inicio automático

Para ejecutar un script automáticamente en cada arranque, defínalo en `customizations/lua/customizations.h`:

```c
#define ESP3D_LUA_AUTOSTART_SCRIPT "/fs/init.lua"
```

El script se inicia después de que el intérprete se inicializa. No bloquea la secuencia de arranque.

---

## Referencia de la API de Lua

### `print(str)`

Envía una cadena como comando a la máquina CNC (igual que si se escribiera en el puerto serie).

```lua
print("G0 X0 Y0\n")       -- move to origin
print("[ESP444]\n")        -- restart ESP3D
```

Finalice siempre la cadena con `\n`: la CNC espera un salto de línea para procesar el comando.

---

### `available() → int`

Devuelve el número de mensajes de respuesta de la CNC que esperan ser leídos.

```lua
if available() > 0 then
    local msg = readData()
end
```

---

### `readData() → string | nil`

Lee el siguiente mensaje de respuesta de la CNC. Devuelve `nil` si la cola está vacía.

```lua
local response = readData()
if response then
    print("echo:" .. response .. "\n")
end
```

**Nota:** los mensajes entrantes se truncan a 128 bytes.

---

### `delay(ms)`

Pausa el script durante `ms` milisegundos. Comprueba el estado de pausa/abortado durante la espera; es seguro usarlo en bucles.

```lua
delay(500)   -- wait 500 ms
```

---

### `yield()`

Cede el control al planificador de FreeRTOS. Llámeselo en los bucles cerrados que no duerman, para evitar que se active el watchdog.

```lua
while true do
    -- do something fast
    yield()
end
```

---

### `millis() → int`

Devuelve los milisegundos transcurridos desde el arranque.

```lua
local start = millis()
while millis() - start < 5000 do
    yield()
end
```

---

### `pinMode(pin, mode)`

Configura un pin GPIO.

| Constante de modo | Efecto |
|---------------|--------|
| `INPUT` | Entrada flotante |
| `INPUT_PULLUP` | Entrada con pull-up interno |
| `INPUT_PULLDOWN` | Entrada con pull-down interno |
| `OUTPUT` | Salida |

```lua
pinMode(0, INPUT_PULLUP)   -- boot button on most ESP32 boards
pinMode(2, OUTPUT)         -- built-in LED
```

---

### `digitalWrite(pin, val)`

Establece un nivel de salida GPIO. Use `HIGH` (1) o `LOW` (0).

```lua
digitalWrite(2, HIGH)     -- LED on
delay(500)
digitalWrite(2, LOW)      -- LED off
```

---

### `digitalRead(pin) → int`

Lee un nivel de entrada GPIO. Devuelve `HIGH` (1) o `LOW` (0).

```lua
local state = digitalRead(0)
if state == LOW then
    print("Button pressed\n")
end
```

---

### Módulos estándar de Lua disponibles

`string`, `table`, `math`, `utf8`: todas las funciones estándar de estos módulos funcionan con normalidad.

`io`, `os`, `package`, `debug`, `coroutine`: **no disponibles** (excluidos por seguridad y memoria).

---

## Restricciones de los scripts

| Límite | Valor |
|-------|-------|
| Tamaño máximo de archivo | 2 048 bytes |
| Scripts simultáneos | 1 |
| Pila de la tarea | 8 192 bytes |
| Cola de entrada (CNC → script) | 10 mensajes, máx. 128 B cada uno |
| `analogRead` / `analogWrite` | No implementado en esta versión |

---

## Ejemplos

### Eco de las respuestas de la CNC

Lee todas las respuestas de la CNC y las devuelve con el prefijo `echo:`.

```lua
while true do
    if available() > 0 then
        local msg = readData()
        if msg then
            print("echo:" .. msg .. "\n")
        end
    end
    yield()
end
```

---

### Botón → comando GCode

Supervisa el GPIO 0 (botón BOOT) y envía un comando GCode al pulsarlo. Con antirrebote de 1 segundo.

```lua
local pin = 0
local last = millis()

pinMode(pin, INPUT_PULLUP)

while true do
    if digitalRead(pin) == LOW then
        if millis() - last > 1000 then
            last = millis()
            print("G0 X0 Y0 Z0\n")   -- go to home position
        end
    end
    delay(50)
end
```

---

### Parpadeo del LED

```lua
pinMode(2, OUTPUT)

while true do
    digitalWrite(2, HIGH)
    delay(500)
    digitalWrite(2, LOW)
    delay(500)
end
```

---

### Enviar un comando y esperar el acuse de recibo

```lua
print("G28\n")   -- home all axes

local timeout = millis() + 30000   -- 30 second timeout

while millis() < timeout do
    if available() > 0 then
        local msg = readData()
        if msg and string.find(msg, "ok") then
            print("Homing complete\n")
            break
        end
    end
    delay(100)
end
```

---

## Solución de problemas

| Síntoma | Causa | Solución |
|---------|-------|-----|
| `[ESP300]` devuelve "A script is already running" | El script anterior sigue activo | Envíe primero `[ESP301]action=ABORT` |
| `[ESP300]` devuelve "Script too large" | El archivo supera los 2 048 B | Divídalo en scripts más pequeños o reduzca el tamaño |
| `[ESP300]` devuelve "File not found" | Ruta o sistema de archivos incorrecto | Compruebe el prefijo de la ruta (`/fs/` o `/sd/`) |
| El script deja de responder | Bucle infinito sin `yield()` o `delay()` | Añada `yield()` en los bucles cerrados |
| `readData()` siempre devuelve nil | `dispatch()` no está conectado, o la CNC no envía respuestas | Compruebe la conexión de la CNC y el temporizado del script |
