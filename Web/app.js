// Solo definimos API_BASE si no existe (para evitar el error "Identifier 'API_BASE' has already been declared")
if (typeof API_BASE === "undefined") {
  window.API_BASE = "http://127.0.0.1:8000/api";
}

const MAIN_SWITCH_ID = "switch_1"; // ID exacto en Zigbee2MQTT
const API_AUTOMATIONS = `${API_BASE}/automations`;
const baseUrl = "http://127.0.0.1:8000";
const snapshotImg = document.getElementById("camera-snapshot");
const liveImg   = document.getElementById("camera-live");
const card      = document.getElementById("camera-card");
const modal     = document.getElementById("camera-modal");
const modalClose= document.getElementById("camera-modal-close");

// Elementos UI
const mainSwitchToggle = document.getElementById("mainSwitchToggle"); // El nuevo checkbox
const switchStatusLabel = document.getElementById("switchStatusLabel");
const sensorsList = document.getElementById("sensorsList");

let allDevices = [];
let sensors = [];

// --- INICIALIZACIÓN ---
(async function init() {
  await loadDevices();
  await updateSwitchState();
  startSensorsPolling();
  await loadAutomations(); // 🔹 ahora sí cargamos las automatizaciones al inicio
  
  // Evento del Toggle Switch
  if (mainSwitchToggle) {
    mainSwitchToggle.addEventListener('change', (e) => {
      const cmd = e.target.checked ? "ON" : "OFF";
      sendSwitchCommand(cmd);
    });
  }

  // Evento Formulario de automatizaciones
  const form = document.getElementById("automationForm");
  if (form) form.addEventListener("submit", createAutomationFromForm);
})();

// --- CÁMARA ---
// Abrir modal = asignar el stream
if (card && modal && modalClose) {
  card.addEventListener("click", () => {
    modal.classList.remove("hidden");
    modal.style.display = "flex";
    if (liveImg) {
      liveImg.src = `${baseUrl}/api/camera/stream`;
    }
  });

  // Cerrar modal = cortar el stream
  modalClose.addEventListener("click", () => {
    modal.style.display = "none";
    modal.classList.add("hidden");
    if (liveImg) {
      liveImg.src = "";  // esto cierra la conexión y libera la cámara
    }
  });
}

setInterval(() => {
  if (snapshotImg) {
    snapshotImg.src = `${baseUrl}/api/camera/snapshot?ts=${Date.now()}`;
  }
}, 5000);

// --- DISPOSITIVOS ---
async function loadDevices() {
  try {
    const res = await fetch(`${API_BASE}/devices`);
    allDevices = await res.json();
    sensors = allDevices.filter(d =>
      d.device_id !== MAIN_SWITCH_ID &&
      d.device_id !== "Coordinator" // excluimos el coordinador
    );

    renderSensorsList();
    populateAutomationSelects();
  } catch (err) { console.error("Error cargando dispositivos", err); }
}

// --- SWITCH LOGIC ---
async function updateSwitchState() {
  try {
    const res = await fetch(`${API_BASE}/state/${MAIN_SWITCH_ID}`);
    if (res.ok) {
      const data = await res.json();
      const stateVal = data.state?.state || "OFF";
      
      // Actualizar texto
      if (switchStatusLabel) {
        switchStatusLabel.textContent = stateVal;
        switchStatusLabel.style.color = stateVal === "ON" ? "var(--primary-color)" : "var(--text-muted)";
      }
      
      // Actualizar posición del toggle (evitando disparar el evento 'change' recursivamente)
      if (mainSwitchToggle && mainSwitchToggle.checked !== (stateVal === "ON")) {
        mainSwitchToggle.checked = (stateVal === "ON");
      }
    }
  } catch (err) { console.error(err); }
}

async function sendSwitchCommand(cmdState) {
  try {
    await fetch(`${API_BASE}/device/${MAIN_SWITCH_ID}/set`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ state: cmdState }),
    });
    // Forzamos actualización visual rápida
    if (switchStatusLabel) {
      switchStatusLabel.textContent = cmdState;
    }
  } catch (err) {
    console.error("Error enviando comando", err);
    // Si falla, revertir el toggle
    if (mainSwitchToggle) {
      mainSwitchToggle.checked = !mainSwitchToggle.checked;
    }
  }
}

// --- SENSORES LOGIC ---
function renderSensorsList() {
  if (!sensorsList) return;

  sensorsList.innerHTML = "";
  if (sensors.length === 0) return;

  sensors.forEach(sensor => {
    // Icono según tipo (simple heurística)
    let icon = "sensors";
    if (sensor.device_id.includes("presencia")) icon = "directions_walk";
    if (sensor.device_id.includes("puerta") || sensor.device_id.includes("contact")) icon = "door_front";

    const item = document.createElement("div");
    item.className = "sensor-item";
    item.dataset.deviceId = sensor.device_id;
    
    item.innerHTML = `
      <div class="sensor-info">
        <span class="material-icons" style="color:var(--text-muted)">${icon}</span>
        <div>
          <div class="sensor-name">${sensor.name || sensor.device_id}</div>
          <div class="sensor-type" style="font-size:0.75rem; color:#6b7280">${sensor.type || "sensor"}</div>
        </div>
      </div>
      <div class="sensor-state" data-role="stateText">-</div>
    `;
    sensorsList.appendChild(item);
  });
}

async function updateSensorState(sensor) {
  if (!sensorsList) return;

  const item = sensorsList.querySelector(`[data-device-id="${sensor.device_id}"]`);
  if (!item) return;
  const stateSpan = item.querySelector('[data-role="stateText"]');

  try {
    const res = await fetch(`${API_BASE}/state/${sensor.device_id}`);
    if (res.ok) {
      const data = await res.json();
      const s = data.state || {};

      if (typeof s.occupancy === "boolean") {
        stateSpan.textContent = s.occupancy ? "DETECTADO" : "Despejado";
        stateSpan.className = s.occupancy ? "sensor-state state-active" : "sensor-state state-inactive";
      } else if (typeof s.contact === "boolean") {
        stateSpan.textContent = s.contact ? "Cerrado" : "ABIERTO";
        stateSpan.className = s.contact ? "sensor-state state-inactive" : "sensor-state state-active";
      } else {
        stateSpan.textContent = "OK";
        stateSpan.className = "sensor-state";
      }
    }
  } catch (e) { 
    console.error(e);
    stateSpan.textContent = "Error"; 
  }
}

function startSensorsPolling() {
  setInterval(() => {
    sensors.forEach(s => updateSensorState(s));
    updateSwitchState(); // También refrescamos el switch periódicamente
  }, 2000);
}

// --- AUTOMATIZACIONES ---
// Rellenar selects del formulario
function populateAutomationSelects() {
  const sSelect = document.getElementById("autoSensor");
  const tSelect = document.getElementById("autoTarget");
  if (!sSelect || !tSelect) return;
  
  sSelect.innerHTML = "";
  tSelect.innerHTML = "";
  
  sensors.forEach(s => {
    const opt = document.createElement("option");
    opt.value = s.device_id;
    opt.textContent = s.name || s.device_id;
    sSelect.appendChild(opt);
  });
  
  // Agregar el switch como target
  const optSw = document.createElement("option");
  optSw.value = MAIN_SWITCH_ID;
  optSw.textContent = "Luz Principal";
  tSelect.appendChild(optSw);
}

// Cargar listado de automatizaciones desde el backend
async function loadAutomations() {
  try {
    const res = await fetch(API_AUTOMATIONS);
    if (!res.ok) throw new Error("Error cargando automatizaciones");
    const autos = await res.json();
    const tbody = document.getElementById("automationsTableBody");
    if (!tbody) return;

    tbody.innerHTML = "";
    
    autos.forEach(auto => {
      const tr = document.createElement("tr");

      // Nombre
      const name = auto.name || `Regla #${auto.id || "?"}`;

      // Trigger (soporta formato antiguo y nuevo)
      let triggerText = "-";
      if (auto.trigger) {
        // Formato antiguo: { trigger: { device_id, field, value } }
        triggerText = `<small>${auto.trigger.device_id}</small><br><b>${auto.trigger.field} == ${String(auto.trigger.value)}</b>`;
      } else if (Array.isArray(auto.triggers) && auto.triggers.length > 0) {
        const t0 = auto.triggers[0];
        const dev = t0.device_id || t0.alias || "trigger";
        const val = t0.value !== undefined ? t0.value : "";
        const field = t0.field || "";
        triggerText = `<small>${dev}</small><br><b>${field} ${t0.operator || "=="} ${String(val)}</b>`;
      }

      // Acción (soporta formato antiguo y nuevo)
      let actionText = "-";
      if (auto.action) {
        const type = auto.action.type || "";
        actionText = `${auto.action.target} -> ${type.replace("switch_","").toUpperCase()}`;
      } else if (Array.isArray(auto.actions) && auto.actions.length > 0) {
        const a0 = auto.actions[0];
        if (a0.type === "MQTT_PUBLISH") {
          actionText = `MQTT → ${a0.mqtt_topic || ""}`;
        } else if (a0.type === "DELAY") {
          actionText = `Delay ${a0.delay_ms} ms`;
        } else {
          actionText = a0.type || "Acción";
        }
      }

      const enabled = auto.enabled !== undefined ? auto.enabled : true;

      tr.innerHTML = `
        <td>${name}</td>
        <td>${triggerText}</td>
        <td>${actionText}</td>
        <td>
          <span class="dot ${enabled ? 'online' : ''}" style="background:${enabled?'var(--success)':'gray'}"></span>
        </td>
        <td>
          <button class="btn" style="padding:5px; color:red" onclick="deleteAutomation(${auto.id})">
            <span class="material-icons">delete</span>
          </button>
        </td>
      `;
      tbody.appendChild(tr);
    });
  } catch (e) { 
    console.error("Error en loadAutomations", e); 
  }
}

// Función global para que el HTML pueda llamarla (onclick)
window.deleteAutomation = async (id) => {
  if (!confirm("¿Eliminar regla?")) return;
  try {
    await fetch(`${API_AUTOMATIONS}/${id}`, { method: "DELETE" });
    await loadAutomations();
  } catch (e) {
    console.error("Error eliminando automatización", e);
  }
};

// Crear automatización desde el formulario
async function createAutomationFromForm(e) {
  e.preventDefault();

  const sensorSelect = document.getElementById("autoSensor");
  const fieldInput   = document.getElementById("autoField");
  const valueInput   = document.getElementById("autoValue");
  const actionType   = document.getElementById("autoActionType");
  const targetSelect = document.getElementById("autoTarget");
  const msgEl        = document.getElementById("automationMessage");

  if (!sensorSelect || !fieldInput || !valueInput || !actionType || !targetSelect) {
    console.error("Faltan elementos del formulario de automatización");
    return;
  }

  const deviceId  = sensorSelect.value;
  const fieldName = fieldInput.value;
  const rawValue  = valueInput.value;
  const parsedVal = parseVal(rawValue);
  const valueType = inferType(rawValue);
  const actionTarget = targetSelect.value;
  const actionTypeVal = actionType.value;

  // Nombre simple automático
  const ruleName = `Regla ${deviceId}.${fieldName} == ${rawValue}`;

  // Payload avanzado tipo ECA (con 'legacy' para compatibilidad hacia atrás)
  const payload = {
    name: ruleName,
    description: "",
    enabled: true,
    priority: 10,
    trigger_mode: "ANY",
    cooldown_seconds: 5,

    // Un solo trigger basado en sensor/field/value
    triggers: [
      {
        alias: "sensor_trigger",
        source_type: "MQTT",
        mqtt_topic: "zigbee2mqtt/" + deviceId,
        device_id: deviceId,
        event_type: "state_change",
        field: fieldName,
        operator: "==",
        value: parsedVal,
        value_type: valueType,
        window_seconds: 0
      }
    ],

    // Sin condiciones extra por ahora (siempre true)
    conditions: {
      type: "group",
      operator: "AND",
      children: []
    },

    // Acciones: se construyen desde el tipo seleccionado
    actions: buildActionsFromForm(actionTypeVal, actionTarget),

    // Campo legacy para que el backend pueda seguir soportando el formato antiguo si quiere
    legacy: {
      trigger: {
        type: "sensor_event",
        device_id: deviceId,
        field: fieldName,
        value: parsedVal
      },
      action: {
        type: actionTypeVal,
        target: actionTarget
      }
    }
  };

  try {
    const res = await fetch(API_AUTOMATIONS, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });

    if (!res.ok) throw new Error("Error al crear automatización");

    if (msgEl) {
      msgEl.textContent = "Automatización guardada correctamente";
      msgEl.style.color = "green";
    }

    e.target.reset();
    await loadAutomations();
  } catch (err) {
    console.error("Error creando automatización", err);
    if (msgEl) {
      msgEl.textContent = "Error al guardar la automatización";
      msgEl.style.color = "red";
    }
  }
}

// Helpers para valores/acciones de automatizaciones
function parseVal(v) {
  if (typeof v !== "string") return v;
  const lower = v.toLowerCase();
  if (lower === "true") return true;
  if (lower === "false") return false;
  const num = Number(v);
  if (!isNaN(num)) return num;
  return v;
}

function inferType(raw) {
  if (typeof raw !== "string") return "string";
  const lower = raw.toLowerCase();
  if (lower === "true" || lower === "false") return "boolean";
  const num = Number(raw);
  if (!isNaN(num)) return "number";
  return "string";
}

function buildActionsFromForm(actionType, targetDeviceId) {
  const actions = [];
  const topic = "zigbee2mqtt/" + targetDeviceId + "/set";

  if (actionType === "switch_on") {
    actions.push({
      type: "MQTT_PUBLISH",
      mqtt_topic: topic,
      mqtt_payload_template: JSON.stringify({ state: "ON" })
    });
  } else if (actionType === "switch_off") {
    actions.push({
      type: "MQTT_PUBLISH",
      mqtt_topic: topic,
      mqtt_payload_template: JSON.stringify({ state: "OFF" })
    });
  }

  return actions;
}

