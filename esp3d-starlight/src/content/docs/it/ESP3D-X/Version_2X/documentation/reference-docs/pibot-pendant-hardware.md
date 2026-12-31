---
title: "Documentazione del PiBot CNC Pendant"
---

## Introduzione

Il PiBot CNC Pendant è una pulsantiera basata su ESP32 progettata per fornire un'interfaccia utente completa e versatile. Integra un display TFT a colori, un controller touch, ingressi analogici, un'interfaccia per scheda microSD, pulsanti, un encoder rotativo e un interruttore a 4 posizioni. Questa combinazione di interfacce consente la creazione di vari progetti interattivi, dai controller per la domotica ai sistemi di interfaccia robotica, ai sistemi di monitoraggio e controllo.

## Configurazione GPIO dell'ESP32

### Tabella delle funzioni GPIO (ordine numerico)

Di seguito una tabella che elenca tutti i pin GPIO dell'ESP32 da 0 a 39 e le loro funzioni nel PiBot:

| GPIO | Funzione | Componente | Descrizione |
|------|----------|-----------|-------------|
| GPIO0 | BOOT | Sistema | Pin di selezione della modalità di boot (pin di strapping) |
| GPIO1 | TX0 | UART0 di sistema | Linea di trasmissione dell'interfaccia seriale |
| GPIO2 | TFT_DC | Schermo TFT | Selezione Dati/Comando per il display |
| GPIO3 | RX0 | UART0 di sistema | Linea di ricezione dell'interfaccia seriale |
| GPIO4 | Pulsante 1| Matrice dei pulsanti | Pulsante con connessione diretta a massa |
| GPIO5 | SD_CS | Scheda microSD | Chip Select per microSD |
| GPIO6 | SPI Flash | Sistema | Connessione SPI flash interna, non disponibile per uso esterno |
| GPIO7 | SPI Flash | Sistema | Connessione SPI flash interna, non disponibile per uso esterno |
| GPIO8 | SPI Flash | Sistema | Connessione SPI flash interna, non disponibile per uso esterno |
| GPIO9 | SPI Flash | Sistema | Connessione SPI flash interna, non disponibile per uso esterno |
| GPIO10 | SPI Flash | Sistema | Connessione SPI flash interna, non disponibile per uso esterno |
| GPIO11 | SPI Flash | Sistema | Connessione SPI flash interna, non disponibile per uso esterno |
| GPIO12 | TFT_MISO | Schermo TFT | Master In Slave Out per il display |
| GPIO13 | TFT_MOSI | Schermo TFT | Master Out Slave In per il display |
| GPIO14 | TFT_CLK | Schermo TFT | Clock SPI per il display |
| GPIO15 | TFT_CS | Schermo TFT | Chip Select per il display |
| GPIO16 | Pulsante 2 | Matrice dei pulsanti | Pulsante con connessione diretta a massa |
| GPIO17 | Pulsante 3 | Matrice dei pulsanti | Pulsante con connessione diretta a massa |
| GPIO18 | SD_CLK | Scheda microSD | Segnale di clock per microSD |
| GPIO19 | SD_MISO | Scheda microSD | Master In Slave Out per microSD |
| GPIO20 | Non disponibile | - | GPIO non esposto nel package dell'ESP32 |
| GPIO21 | TFT_LED | Schermo TFT | Controllo retroilluminazione |
| GPIO22 | Encoder A | Encoder rotativo | Segnale A (nessuna resistenza di pull-up) |
| GPIO23 | SD_MOSI | Scheda microSD | Master Out Slave In per microSD |
| GPIO24 | Non disponibile | - | GPIO non esposto nel package dell'ESP32 |
| GPIO25 | TOUCH_SCL | Controller touch | Clock I2C per FT6336U |
| GPIO26 | Buzzer (con SC8002B, passivo) |  | |
| GPIO27 | Encoder B | Encoder rotativo | Segnale B (nessuna resistenza di pull-up) |
| GPIO28 | Non disponibile | - | GPIO non esposto nel package dell'ESP32 |
| GPIO29 | Non disponibile | - | GPIO non esposto nel package dell'ESP32 |
| GPIO30 | Non disponibile | - | GPIO non esposto nel package dell'ESP32 |
| GPIO31 | Non disponibile | - | GPIO non esposto nel package dell'ESP32 |
| GPIO32 | TOUCH_SDA | Controller touch | Dati I2C per FT6336U |
| GPIO33 | Ingresso analogico | Potenziometro | Punto centrale del potenziometro da 10K  |
| GPIO34 | Posizione interruttore 1 | Interruttore a 4 posizioni | Con resistenza di pull-up da 10K |
| GPIO35 | Posizione interruttore 2 | Interruttore a 4 posizioni | Con resistenza di pull-up da 10K |
| GPIO36 | TOUCH_IRQ | Controller touch | Segnale di interrupt dal FT6336U |
| GPIO37 | Non disponibile | - | GPIO non esposto nel package dell'ESP32 |
| GPIO38 | Non disponibile | - | GPIO non esposto nel package dell'ESP32 |
| GPIO39 | Posizione interruttore 3 | Interruttore a 4 posizioni | Con resistenza di pull-up da 10K |

### Mappatura completa dei pin

Di seguito una tabella completa di tutti i pin fisici dell'ESP32 e delle loro funzioni nel PiBot:

| Pin | GPIO | Funzione | Componente | Descrizione |
|-----|------|----------|-----------|-------------|
| 1 | 3V3 | Alimentazione | Alimentatore | Uscita di alimentazione a 3.3V |
| 2 | EN | Reset | Sistema | Pin Reset/Enable (collegato a TFT_RST) |
| 3 | GPIO36/VP | TOUCH_IRQ | Controller touch | Segnale di interrupt dal FT6336U |
| 4 | GPIO39/VN | Posizione interruttore 3 | Interruttore a 4 posizioni | Con resistenza di pull-up da 10K |
| 5 | GPIO34 | Posizione interruttore 1 | Interruttore a 4 posizioni | Con resistenza di pull-up da 10K |
| 6 | GPIO35 | Posizione interruttore 2 | Interruttore a 4 posizioni | Con resistenza di pull-up da 10K |
| 7 | GPIO32 | TOUCH_SDA | Controller touch | Dati I2C per FT6336U |
| 8 | GPIO33 | Ingresso analogico | Potenziometro | Punto centrale del potenziometro da 10K |
| 9 | GPIO25 | TOUCH_SCL | Controller touch | Clock I2C per FT6336U |
| 10 | GPIO26 |Buzzer (con SC8002B, passivo) |||
| 11 | GPIO27 | Encoder B | Encoder rotativo | Segnale B (nessuna resistenza di pull-up) |
| 12 | GPIO14 | TFT_CLK | Schermo TFT | Clock SPI per il display |
| 13 | GPIO12 | TFT_MISO | Schermo TFT | Master In Slave Out per il display |
| 14 | GND | Massa | Alimentazione | Connessione a massa |
| 15 | GPIO13 | TFT_MOSI | Schermo TFT | Master Out Slave In per il display |
| 16 | GPIO9 | SPI Flash | Sistema | Connessione SPI flash interna, non disponibile per uso esterno |
| 17 | GPIO10 | SPI Flash | Sistema | Connessione SPI flash interna, non disponibile per uso esterno |
| 18 | GPIO11 | SPI Flash | Sistema | Connessione SPI flash interna, non disponibile per uso esterno |
| 19 | GPIO6 | SPI Flash | Sistema | Connessione SPI flash interna, non disponibile per uso esterno |
| 20 | GPIO7 | SPI Flash | Sistema | Connessione SPI flash interna, non disponibile per uso esterno |
| 21 | GPIO8 | SPI Flash | Sistema | Connessione SPI flash interna, non disponibile per uso esterno |
| 22 | GPIO5 | SD_CS | Scheda microSD | Chip Select per microSD |
| 23 | GPIO3/RX0 | RX0 | UART0 di sistema | Linea di ricezione dell'interfaccia seriale |
| 24 | GPIO1/TX0 | TX0 | UART0 di sistema | Linea di trasmissione dell'interfaccia seriale |
| 25 | GPIO0 | BOOT | Sistema | Pin di selezione della modalità di boot (pin di strapping) |
| 26 | GPIO2 | TFT_DC | Schermo TFT | Selezione Dati/Comando per il display |
| 27 | GPIO4 | Pulsante 1| Matrice dei pulsanti | Pulsante con connessione diretta a massa |
| 28 | GPIO15 | TFT_CS | Schermo TFT | Chip Select per il display |
| 29 | GPIO16 | Pulsante 2| Matrice dei pulsanti | Pulsante con connessione diretta a massa |
| 30 | GPIO17 | Pulsante 3| Matrice dei pulsanti | Pulsante con connessione diretta a massa |
| 31 | GPIO18 | SD_CLK | Scheda microSD | Segnale di clock per microSD |
| 32 | GPIO19 | SD_MISO | Scheda microSD | Master In Slave Out per microSD |
| 33 | GPIO21 | TFT_LED | Schermo TFT | Controllo retroilluminazione |
| 34 | GPIO22 | Encoder A | Encoder rotativo | Segnale A (nessuna resistenza di pull-up) |
| 35 | GPIO23 | SD_MOSI | Scheda microSD | Master Out Slave In per microSD |
| 36 | GND | Massa | Alimentazione | Connessione a massa |
| 37 | VIN | Ingresso di alimentazione | Alimentazione | Ingresso di alimentazione a 5V |
| 38 | GPIO37 | Non disponibile | - | GPIO non esposto nel package dell'ESP32 |
| 39 | GPIO38 | Non disponibile | - | GPIO non esposto nel package dell'ESP32 |
| 40 | GPIO24 | Non disponibile | - | GPIO non esposto nel package dell'ESP32 |
| 41 | GPIO28 | Non disponibile | - | GPIO non esposto nel package dell'ESP32 |
| 42 | GPIO29 | Non disponibile | - | GPIO non esposto nel package dell'ESP32 |
| 43 | GPIO30 | Non disponibile | - | GPIO non esposto nel package dell'ESP32 |
| 44 | GPIO31 | Non disponibile | - | GPIO non esposto nel package dell'ESP32 |

## Specifiche dettagliate

### Schermo TFT
- Schermo TFT da 3,2 pollici con risoluzione 320×240
- Controller LCD ILI9341
- Interfaccia SPI
- Configurazione dei pin:
  - TFT_CS (GPIO15): Chip Select
  - TFT_DC (GPIO2): Selezione Dati/Comando
  - TFT_MOSI (GPIO13): MOSI (SDI)
  - TFT_CLK (GPIO14): SCK Clock
  - TFT_MISO (GPIO12): MISO (SDO)
  - TFT_RST: collegato al pin EN dell'ESP32 (nessun controllo software necessario)
  - TFT_LED (GPIO21): controllo retroilluminazione

### Controller touch
- Controller touch FT6336U
- Interfaccia I2C
- Configurazione dei pin:
  - TOUCH_SDA (GPIO32): dati I2C
  - TOUCH_SCL (GPIO25): clock I2C
  - TOUCH_IRQ (GPIO36): interrupt

### Interfaccia scheda microSD
- Interfaccia SPI
- Configurazione dei pin:
  - MISO (GPIO19): Master In Slave Out
  - CS (GPIO5): Chip Select
  - MOSI (GPIO23): Master Out Slave In
  - CLK (GPIO18): segnale di clock

### Matrice dei pulsanti
- Tre pulsanti con connessione diretta a massa (nessuna resistenza di pull-up)
- Configurazione dei pin:
  - Pulsante 1 (GPIO4)
  - Pulsante 2 (GPIO16)
  - Pulsante 3 (GPIO17)

### Encoder rotativo
- Nessuna resistenza di pull-up installata
- Configurazione dei pin:
  - Encoder A (GPIO22)
  - Encoder B (GPIO27)

### Interruttore a 4 posizioni
- Configurato con resistenze di pull-up da 10K
- Configurazione dei pin:
  - Posizione 1 (GPIO34)
  - Posizione 2 (GPIO35)
  - Posizione 3 (GPIO39)
  - Posizione 0 (nessuna attiva - tutti i pin alti per le resistenze di pull-up)

### Ingresso analogico
- GPIO33 collegato al punto centrale del potenziometro da 10K (3.3V in alto, GND in basso)

### Buzzer
- Buzzer passivo collegato a GPIO26 con amplificatore audio SC8002B

## Note sull'utilizzo
- L'encoder rotativo è configurato senza resistenze di pull-up integrate
- I pulsanti della matrice dei pulsanti sono collegati direttamente a massa (nessuna resistenza di pull-up)
- Il reset dello schermo TFT è collegato al pin EN dell'ESP32 e non richiede un controllo software
- I pin della SPI flash interna (GPIO6-11) non sono disponibili per uso esterno
- I pin UART0 (GPIO1/TX0, GPIO3/RX0) sono usati per la programmazione e il debug
- I GPIO 20, 24, 28-31, 37-38 non sono fisicamente esposti nel package dell'ESP32
- GPIO0 è un pin di strapping che influisce sulla modalità di boot e dovrebbe essere gestito con attenzione
- GPUs 34-39 sono pin solo di input e non possono essere usati come uscite
