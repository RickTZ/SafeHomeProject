import sqlite3
import json
import datetime
import paho.mqtt.client as mqtt

# === CONFIGURACIÓN MQTT (según tu configuration.yaml) ===
MQTT_HOST = "localhost"
MQTT_PORT = 1883
MQTT_USER = None
MQTT_PASSWORD = None
MQTT_TOPIC = "zigbee2mqtt/#"  # base_topic: zigbee2mqtt

DB_FILE = "zigbee_sensores.db"  # Se crea en la misma carpeta del script


# === BASE DE DATOS ===
def setup_db(conn):
    cur = conn.cursor()

    # Tabla de histórico (todos los mensajes)
    cur.execute("""
        CREATE TABLE IF NOT EXISTS historico (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            device TEXT NOT NULL,
            payload TEXT NOT NULL,
            created_at DATETIME NOT NULL
        )
    """)

    # Tabla de último estado por dispositivo
    cur.execute("""
        CREATE TABLE IF NOT EXISTS estados_actuales (
            device TEXT PRIMARY KEY,
            payload TEXT NOT NULL,
            updated_at DATETIME NOT NULL
        )
    """)

    conn.commit()


# Conexión global a la BD
conn = sqlite3.connect(DB_FILE, check_same_thread=False)
setup_db(conn)


def guardar_en_bd(device, payload_dict):
    cur = conn.cursor()
    now = datetime.datetime.utcnow().isoformat()

    # Insertar en histórico
    cur.execute(
        "INSERT INTO historico (device, payload, created_at) VALUES (?, ?, ?)",
        (device, json.dumps(payload_dict), now),
    )

    # Insertar/actualizar último estado
    cur.execute("""
        INSERT INTO estados_actuales (device, payload, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(device) DO UPDATE SET
            payload = excluded.payload,
            updated_at = excluded.updated_at
    """, (device, json.dumps(payload_dict), now))

    conn.commit()


# === CALLBACKS MQTT ===
def on_connect(client, userdata, flags, rc):
    if rc == 0:
        print("Conectado al broker MQTT")
        client.subscribe(MQTT_TOPIC)
        print(f"Suscrito a: {MQTT_TOPIC}")
    else:
        print(f"Error de conexión MQTT. Código: {rc}")


def on_message(client, userdata, msg):
    topic = msg.topic
    payload_raw = msg.payload.decode("utf-8", errors="ignore")

    # Extraer nombre del dispositivo desde el topic: zigbee2mqtt/<device>
    if topic.startswith("zigbee2mqtt/"):
        device = topic.split("/", 1)[1]
    else:
        device = topic

    try:
        payload = json.loads(payload_raw)
    except json.JSONDecodeError:
        payload = {"raw": payload_raw}

    print(f"Mensaje de {device}: {payload}")
    guardar_en_bd(device, payload)


# === CONFIGURAR Y ARRANCAR CLIENTE MQTT ===
def main():
    client = mqtt.Client()

    if MQTT_USER and MQTT_PASSWORD:
        client.username_pw_set(MQTT_USER, MQTT_PASSWORD)

    client.on_connect = on_connect
    client.on_message = on_message

    client.connect(MQTT_HOST, MQTT_PORT, keepalive=60)
    client.loop_forever()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("Cerrando...")
    finally:
        conn.close()
