import json
import threading
from typing import Dict, Any, List

import cv2
import paho.mqtt.client as mqtt
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse, Response
from pydantic import BaseModel

# --- CONFIGURACIÓN MQTT / Zigbee2MQTT ---

MQTT_BROKER = "localhost"      # Cambia si tu broker no está en el mismo PC
MQTT_PORT = 1883
Z2M_PREFIX = "zigbee2mqtt"     # Prefijo por defecto de Zigbee2MQTT

# Almacenamiento en memoria
devices: Dict[str, Dict[str, Any]] = {}
states: Dict[str, Dict[str, Any]] = {}

# --- FASTAPI ---

app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],          # Puedes restringirlo luego
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# --- MODELOS Pydantic ---

class Device(BaseModel):
    device_id: str
    description: str | None = None
    model: str | None = None
    ieee_address: str | None = None

class SwitchPayload(BaseModel):
    state: str   # "ON" o "OFF" normalmente


# --- MQTT HANDLERS ---

def on_connect(client, userdata, flags, rc):
    print("Conectado a MQTT con código:", rc)
    # Lista de dispositivos
    client.subscribe(f"{Z2M_PREFIX}/bridge/devices")
    # Estados de todos los dispositivos
    client.subscribe(f"{Z2M_PREFIX}/#")


def on_message(client, userdata, msg):
    global devices, states

    topic = msg.topic
    payload_raw = msg.payload.decode("utf-8", errors="ignore")

    # 1) Lista de dispositivos
    if topic == f"{Z2M_PREFIX}/bridge/devices":
        try:
            devs = json.loads(payload_raw)
        except json.JSONDecodeError:
            print("Error parseando bridge/devices")
            return

        # devs suele ser una lista de dispositivos
        for d in devs:
            friendly = d.get("friendly_name")
            if not friendly:
                continue

            devices[friendly] = {
                "device_id": friendly,
                "description": (
                    d.get("definition", {}).get("description")
                    if isinstance(d.get("definition"), dict)
                    else None
                ),
                "model": d.get("model"),
                "ieee_address": d.get("ieee_address"),
            }
        print(f"Actualizados {len(devices)} dispositivos")

    # 2) Estado de un dispositivo
    else:
        # Tópicos tipo zigbee2mqtt/<friendly_name>
        parts = topic.split("/")
        if len(parts) == 2 and parts[0] == Z2M_PREFIX:
            friendly = parts[1]
            try:
                data = json.loads(payload_raw)
            except json.JSONDecodeError:
                # A veces hay mensajes no JSON, los ignoramos
                return

            # Guardamos último estado, ENVUELTO en "state" para que el front lo entienda
            states[friendly] = {"state": data}

            # Si aún no existe en devices, creamos algo mínimo
            if friendly not in devices:
                devices[friendly] = {
                    "device_id": friendly,
                    "description": None,
                    "model": None,
                    "ieee_address": None,
                }

# Crear cliente MQTT
mqtt_client = mqtt.Client()
mqtt_client.on_connect = on_connect
mqtt_client.on_message = on_message
mqtt_client.connect(MQTT_BROKER, MQTT_PORT, 60)

# Ejecutar loop MQTT en un hilo aparte
mqtt_thread = threading.Thread(target=mqtt_client.loop_forever, daemon=True)
mqtt_thread.start()

# --- ENDPOINTS API DISPOSITIVOS / ESTADO ---

@app.get("/api/devices", response_model=List[Device])
def get_devices():
    return list(devices.values())


@app.get("/api/state/{device_id}")
def get_state(device_id: str):
    # Si no tenemos nada aún para este device, devolvemos un estado vacío
    raw = states.get(device_id)

    if raw is None:
        # No hemos recibido aún mensajes MQTT de este dispositivo
        return {"state": {}}

    # Si lo que tenemos ya viene con clave "state", lo devolvemos tal cual
    if isinstance(raw, dict) and "state" in raw:
        return raw

    # Si teníamos el JSON "crudo" de Zigbee2MQTT, lo envolvemos
    wrapped = {"state": raw}
    states[device_id] = wrapped
    return wrapped


@app.post("/api/device/{device_id}/set")
def set_device(device_id: str, payload: SwitchPayload):
    # Publicar orden al dispositivo
    topic = f"{Z2M_PREFIX}/{device_id}/set"
    mqtt_payload = json.dumps(payload.dict())
    mqtt_client.publish(topic, mqtt_payload)
    return {"ok": True, "topic": topic, "payload": payload.dict()}


# --- CÁMARA: SNAPSHOT + STREAM EN VIVO (MJPEG) ---

CAMERA_RTSP = "rtsp://admin:ricktz2025@192.168.1.128:554/h264Preview_01_sub"

@app.get("/api/camera/snapshot")
def camera_snapshot():
    """Devuelve un solo frame JPEG de la cámara (sin guardar en disco)."""
    cap = cv2.VideoCapture(CAMERA_RTSP)
    if not cap.isOpened():
        raise HTTPException(status_code=500, detail="No se pudo abrir la cámara RTSP")

    ret, frame = cap.read()
    cap.release()

    if not ret or frame is None:
        raise HTTPException(status_code=500, detail="No se pudo leer frame de la cámara")

    ret, buffer = cv2.imencode(".jpg", frame)
    if not ret:
        raise HTTPException(status_code=500, detail="No se pudo codificar el frame como JPEG")

    return Response(content=buffer.tobytes(), media_type="image/jpeg")


def mjpeg_generator():
    """Genera un stream MJPEG (multipart/x-mixed-replace)."""
    cap = cv2.VideoCapture(CAMERA_RTSP)
    if not cap.isOpened():
        raise HTTPException(status_code=500, detail="No se pudo abrir la cámara RTSP")

    while True:
        ret, frame = cap.read()
        if not ret or frame is None:
            break

        ret, buffer = cv2.imencode(".jpg", frame)
        if not ret:
            continue

        frame_bytes = buffer.tobytes()

        # Cada frame va separado por un boundary
        yield (
            b"--frame\r\n"
            b"Content-Type: image/jpeg\r\n\r\n" +
            frame_bytes +
            b"\r\n"
        )

    cap.release()


@app.get("/api/camera/stream")
def camera_stream():
    """Stream MJPEG para usar en un <img src='...'>."""
    return StreamingResponse(
        mjpeg_generator(),
        media_type="multipart/x-mixed-replace; boundary=frame"
    )
