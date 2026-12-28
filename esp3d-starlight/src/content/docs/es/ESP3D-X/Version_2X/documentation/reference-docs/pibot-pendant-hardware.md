---
title: "Documentación del PiBot CNC Pendant"
---

## Introducción

El PiBot CNC Pendant es un mando basado en ESP32 diseñado para ofrecer una interfaz de usuario completa y versátil. Integra una pantalla TFT a color, un controlador táctil, entradas analógicas, una interfaz de tarjeta microSD, botones, un codificador rotatorio y un interruptor de 4 posiciones. Esta combinación de interfaces permite crear diversos proyectos interactivos, desde controladores de domótica hasta sistemas de interfaz robótica y sistemas de monitorización y control.

## Configuración de los GPIO del ESP32

### Tabla de funciones de los GPIO (orden numérico)

A continuación se muestra una tabla con todos los pines GPIO del ESP32, del 0 al 39, y sus funciones en el PiBot:

| GPIO | Función | Componente | Descripción |
|------|----------|-----------|-------------|
| GPIO0 | BOOT | Sistema | Pin de selección del modo de arranque (pin de strapping) |
| GPIO1 | TX0 | UART0 del sistema | Línea de transmisión de la interfaz serie |
| GPIO2 | TFT_DC | Pantalla TFT | Selección de datos/comando para la pantalla |
| GPIO3 | RX0 | UART0 del sistema | Línea de recepción de la interfaz serie |
| GPIO4 | Botón 1| Matriz de botones | Botón con conexión directa a masa |
| GPIO5 | SD_CS | Tarjeta microSD | Selección de chip para microSD |
| GPIO6 | SPI Flash | Sistema | Conexión SPI flash interna, no disponible para uso externo |
| GPIO7 | SPI Flash | Sistema | Conexión SPI flash interna, no disponible para uso externo |
| GPIO8 | SPI Flash | Sistema | Conexión SPI flash interna, no disponible para uso externo |
| GPIO9 | SPI Flash | Sistema | Conexión SPI flash interna, no disponible para uso externo |
| GPIO10 | SPI Flash | Sistema | Conexión SPI flash interna, no disponible para uso externo |
| GPIO11 | SPI Flash | Sistema | Conexión SPI flash interna, no disponible para uso externo |
| GPIO12 | TFT_MISO | Pantalla TFT | Master In Slave Out para la pantalla |
| GPIO13 | TFT_MOSI | Pantalla TFT | Master Out Slave In para la pantalla |
| GPIO14 | TFT_CLK | Pantalla TFT | Reloj SPI para la pantalla |
| GPIO15 | TFT_CS | Pantalla TFT | Selección de chip para la pantalla |
| GPIO16 | Botón 2 | Matriz de botones | Botón con conexión directa a masa |
| GPIO17 | Botón 3 | Matriz de botones | Botón con conexión directa a masa |
| GPIO18 | SD_CLK | Tarjeta microSD | Señal de reloj para microSD |
| GPIO19 | SD_MISO | Tarjeta microSD | Master In Slave Out para microSD |
| GPIO20 | No disponible | - | GPIO no expuesto en el encapsulado del ESP32 |
| GPIO21 | TFT_LED | Pantalla TFT | Control de la retroiluminación |
| GPIO22 | Codificador A | Codificador rotatorio | Señal A (sin resistores de pull-up) |
| GPIO23 | SD_MOSI | Tarjeta microSD | Master Out Slave In para microSD |
| GPIO24 | No disponible | - | GPIO no expuesto en el encapsulado del ESP32 |
| GPIO25 | TOUCH_SCL | Controlador táctil | Reloj I2C para FT6336U |
| GPIO26 | Zumbador (con SC8002B, pasivo) |  | |
| GPIO27 | Codificador B | Codificador rotatorio | Señal B (sin resistores de pull-up) |
| GPIO28 | No disponible | - | GPIO no expuesto en el encapsulado del ESP32 |
| GPIO29 | No disponible | - | GPIO no expuesto en el encapsulado del ESP32 |
| GPIO30 | No disponible | - | GPIO no expuesto en el encapsulado del ESP32 |
| GPIO31 | No disponible | - | GPIO no expuesto en el encapsulado del ESP32 |
| GPIO32 | TOUCH_SDA | Controlador táctil | Datos I2C para FT6336U |
| GPIO33 | Entrada analógica | Potenciómetro | Contacto central del potenciómetro de 10K  |
| GPIO34 | Posición del interruptor 1 | Interruptor de 4 posiciones | Con resistor de pull-up de 10K |
| GPIO35 | Posición del interruptor 2 | Interruptor de 4 posiciones | Con resistor de pull-up de 10K |
| GPIO36 | TOUCH_IRQ | Controlador táctil | Señal de interrupción del FT6336U |
| GPIO37 | No disponible | - | GPIO no expuesto en el encapsulado del ESP32 |
| GPIO38 | No disponible | - | GPIO no expuesto en el encapsulado del ESP32 |
| GPIO39 | Posición del interruptor 3 | Interruptor de 4 posiciones | Con resistor de pull-up de 10K |

### Mapeo completo de pines

A continuación se muestra una tabla completa de todos los pines físicos del ESP32 y sus funciones en el PiBot:

| Pin | GPIO | Función | Componente | Descripción |
|-----|------|----------|-----------|-------------|
| 1 | 3V3 | Alimentación | Alimentación | Salida de alimentación de 3.3V |
| 2 | EN | Reinicio | Sistema | Pin de reinicio/habilitación (conectado a TFT_RST) |
| 3 | GPIO36/VP | TOUCH_IRQ | Controlador táctil | Señal de interrupción del FT6336U |
| 4 | GPIO39/VN | Posición del interruptor 3 | Interruptor de 4 posiciones | Con resistor de pull-up de 10K |
| 5 | GPIO34 | Posición del interruptor 1 | Interruptor de 4 posiciones | Con resistor de pull-up de 10K |
| 6 | GPIO35 | Posición del interruptor 2 | Interruptor de 4 posiciones | Con resistor de pull-up de 10K |
| 7 | GPIO32 | TOUCH_SDA | Controlador táctil | Datos I2C para FT6336U |
| 8 | GPIO33 | Entrada analógica | Potenciómetro | Contacto central del potenciómetro de 10K |
| 9 | GPIO25 | TOUCH_SCL | Controlador táctil | Reloj I2C para FT6336U |
| 10 | GPIO26 |Zumbador (con SC8002B, pasivo) |||
| 11 | GPIO27 | Codificador B | Codificador rotatorio | Señal B (sin resistores de pull-up) |
| 12 | GPIO14 | TFT_CLK | Pantalla TFT | Reloj SPI para la pantalla |
| 13 | GPIO12 | TFT_MISO | Pantalla TFT | Master In Slave Out para la pantalla |
| 14 | GND | Masa | Alimentación | Conexión a masa |
| 15 | GPIO13 | TFT_MOSI | Pantalla TFT | Master Out Slave In para la pantalla |
| 16 | GPIO9 | SPI Flash | Sistema | Conexión SPI flash interna, no disponible para uso externo |
| 17 | GPIO10 | SPI Flash | Sistema | Conexión SPI flash interna, no disponible para uso externo |
| 18 | GPIO11 | SPI Flash | Sistema | Conexión SPI flash interna, no disponible para uso externo |
| 19 | GPIO6 | SPI Flash | Sistema | Conexión SPI flash interna, no disponible para uso externo |
| 20 | GPIO7 | SPI Flash | Sistema | Conexión SPI flash interna, no disponible para uso externo |
| 21 | GPIO8 | SPI Flash | Sistema | Conexión SPI flash interna, no disponible para uso externo |
| 22 | GPIO5 | SD_CS | Tarjeta microSD | Selección de chip para microSD |
| 23 | GPIO3/RX0 | RX0 | UART0 del sistema | Línea de recepción de la interfaz serie |
| 24 | GPIO1/TX0 | TX0 | UART0 del sistema | Línea de transmisión de la interfaz serie |
| 25 | GPIO0 | BOOT | Sistema | Pin de selección del modo de arranque (pin de strapping) |
| 26 | GPIO2 | TFT_DC | Pantalla TFT | Selección de datos/comando para la pantalla |
| 27 | GPIO4 | Botón 1| Matriz de botones | Botón con conexión directa a masa |
| 28 | GPIO15 | TFT_CS | Pantalla TFT | Selección de chip para la pantalla |
| 29 | GPIO16 | Botón 2| Matriz de botones | Botón con conexión directa a masa |
| 30 | GPIO17 | Botón 3| Matriz de botones | Botón con conexión directa a masa |
| 31 | GPIO18 | SD_CLK | Tarjeta microSD | Señal de reloj para microSD |
| 32 | GPIO19 | SD_MISO | Tarjeta microSD | Master In Slave Out para microSD |
| 33 | GPIO21 | TFT_LED | Pantalla TFT | Control de la retroiluminación |
| 34 | GPIO22 | Codificador A | Codificador rotatorio | Señal A (sin resistores de pull-up) |
| 35 | GPIO23 | SD_MOSI | Tarjeta microSD | Master Out Slave In para microSD |
| 36 | GND | Masa | Alimentación | Conexión a masa |
| 37 | VIN | Entrada de alimentación | Alimentación | Entrada de alimentación de 5V |
| 38 | GPIO37 | No disponible | - | GPIO no expuesto en el encapsulado del ESP32 |
| 39 | GPIO38 | No disponible | - | GPIO no expuesto en el encapsulado del ESP32 |
| 40 | GPIO24 | No disponible | - | GPIO no expuesto en el encapsulado del ESP32 |
| 41 | GPIO28 | No disponible | - | GPIO no expuesto en el encapsulado del ESP32 |
| 42 | GPIO29 | No disponible | - | GPIO no expuesto en el encapsulado del ESP32 |
| 43 | GPIO30 | No disponible | - | GPIO no expuesto en el encapsulado del ESP32 |
| 44 | GPIO31 | No disponible | - | GPIO no expuesto en el encapsulado del ESP32 |

## Especificaciones detalladas

### Pantalla TFT
- Pantalla TFT de 3,2 pulgadas con resolución 320×240
- Controlador LCD ILI9341
- Interfaz SPI
- Configuración de pines:
  - TFT_CS (GPIO15): selección de chip
  - TFT_DC (GPIO2): selección de datos/comando
  - TFT_MOSI (GPIO13): MOSI (SDI)
  - TFT_CLK (GPIO14): reloj SCK
  - TFT_MISO (GPIO12): MISO (SDO)
  - TFT_RST: conectado al pin EN del ESP32 (no se necesita control por software)
  - TFT_LED (GPIO21): control de la retroiluminación

### Controlador táctil
- Controlador táctil FT6336U
- Interfaz I2C
- Configuración de pines:
  - TOUCH_SDA (GPIO32): datos I2C
  - TOUCH_SCL (GPIO25): reloj I2C
  - TOUCH_IRQ (GPIO36): interrupción

### Interfaz de tarjeta microSD
- Interfaz SPI
- Configuración de pines:
  - MISO (GPIO19): Master In Slave Out
  - CS (GPIO5): selección de chip
  - MOSI (GPIO23): Master Out Slave In
  - CLK (GPIO18): señal de reloj

### Matriz de botones
- Tres botones con conexión directa a masa (sin resistores de pull-up)
- Configuración de pines:
  - Botón 1 (GPIO4)
  - Botón 2 (GPIO16)
  - Botón 3 (GPIO17)

### Codificador rotatorio
- Sin resistores de pull-up instalados
- Configuración de pines:
  - Codificador A (GPIO22)
  - Codificador B (GPIO27)

### Interruptor de 4 posiciones
- Configurado con resistores de pull-up de 10K
- Configuración de pines:
  - Posición 1 (GPIO34)
  - Posición 2 (GPIO35)
  - Posición 3 (GPIO39)
  - Posición 0 (ninguna activa: todos los pines a nivel alto debido a los resistores de pull-up)

### Entrada analógica
- GPIO33 conectado al contacto central del potenciómetro de 10K (3.3V arriba, GND abajo)

### Zumbador
- Zumbador pasivo conectado a GPIO26 con un amplificador de audio SC8002B

## Notas de uso
- El codificador rotatorio está configurado sin resistores de pull-up internos
- Los botones de la matriz de botones están conectados directamente a masa (sin resistores de pull-up)
- El reinicio de la pantalla TFT está unido al pin EN del ESP32 y no requiere control por software
- Los pines SPI Flash internos (GPIO6-11) no están disponibles para uso externo
- Los pines UART0 (GPIO1/TX0, GPIO3/RX0) se utilizan para programar y depurar
- Los GPIO 20, 24, 28-31 y 37-38 no están expuestos físicamente en el encapsulado del ESP32
- GPIO0 es un pin de strapping que afecta al modo de arranque y debe gestionarse con cuidado
- Los GPIO 34-39 son pines solo de entrada y no se pueden utilizar como salidas
