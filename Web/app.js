// Solo definimos API_BASE si no existe
if (typeof API_BASE === "undefined") {
  window.API_BASE = "http://127.0.0.1:8000/api";
}

const MAIN_SWITCH_ID = "switch_1";
const API_AUTOMATIONS = `${API_BASE}/automations`;
const baseUrl = "http://127.0.0.1:8000";
const snapshotImg = document.getElementById("camera-snapshot");
const liveImg   = document.getElementById("camera-live");
const card      = document.getElementById("camera-card");
const modal     = document.getElementById("camera-modal");
const modalClose= document.getElementById("camera-modal-close");

// Elementos UI
const mainSwitchToggle = document.getElementById("mainSwitchToggle");
const switchStatusLabel = document.getElementById("switchStatusLabel");
const sensorsList = document.getElementById("sensorsList");

let allDevices = [];
let sensors = [];

// estado para edición de automatizaciones
let currentAutomationId = null;
let currentAutomationName = "";

// --- INICIALIZACIÓN ---
(async function init() {
  await loadDevices();
  await updateSwitchState();
  startSensorsPolling();
  await loadAutomations();
  
  if (mainSwitchToggle) {
    mainSwitchToggle.addEventListener('change', (e) => {
      const cmd = e.target.checked ? "ON" : "OFF";
      sendSwitchCommand(cmd);
    });
  }

  const form = document.getElementById("automationForm");
  if (form) form.addEventListener("submit", createAutomationFromForm);
})();

// --- CÁMARA ---
if (card && modal && modalClose) {
  card.addEventListener("click", () => {
    modal.classList.remove("hidden");
    modal.style.display = "flex";
    if (liveImg) {
      liveImg.src = `${baseUrl}/api/camera/stream`;
    }
  });

  modalClose.addEventListener("click", () => {
    modal.style.display = "none";
    modal.classList.add("hidden");
    if (liveImg) {
      liveImg.src = "";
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
      d.device_id !== "Coordinator"
    );

    renderSensorsList();
    populateAutomationSelects();
  } catch (err) {
    console.error("Error cargando dispositivos", err);
  }
}

// --- SWITCH LOGIC ---
async function updateSwitchState() {
  try {
    const res = await fetch(`${API_BASE}/state/${MAIN_SWITCH_ID}`);
    if (res.ok) {
      const data = await res.json();
      const stateVal = data.state?.state || "OFF";
      
      if (switchStatusLabel) {
        switchStatusLabel.textContent = stateVal;
        switchStatusLabel.style.color = stateVal === "ON" ? "var(--primary-color)" : "var(--text-muted)";
      }
      
      if (mainSwitchToggle && mainSwitchToggle.checked !== (stateVal === "ON")) {
        mainSwitchToggle.checked = (stateVal === "ON");
      }
    }
  } catch (err) {
    console.error(err);
  }
}

async function sendSwitchCommand(cmdState) {
  try {
    await fetch(`${API_BASE}/device/${MAIN_SWITCH_ID}/set`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ state: cmdState }),
    });
    if (switchStatusLabel) {
      switchStatusLabel.textContent = cmdState;
    }
  } catch (err) {
    console.error("Error enviando comando", err);
    if (mainSwitchToggle) {
      mainSwitchToggle.checked = !mainSwitchToggle.checked;
    }
  }
}

// --- SENSORES ---
function renderSensorsList() {
  if (!sensorsList) return;
  sensorsList.innerHTML = "";
  if (sensors.length === 0) return;

  sensors.forEach(sensor => {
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
    updateSwitchState();
  }, 2000);
}

// --- AUTOMATIZACIONES ---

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
  
  const optSw = document.createElement("option");
  optSw.value = MAIN_SWITCH_ID;
  optSw.textContent = "Luz Principal";
  tSelect.appendChild(optSw);
}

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

      const name = auto.name || `Regla #${auto.id || "?"}`;

      let triggerText = "-";
      if (auto.trigger) {
        triggerText = `<small>${auto.trigger.device_id}</small><br><b>${auto.trigger.field} == ${String(auto.trigger.value)}</b>`;
      } else if (Array.isArray(auto.triggers) && auto.triggers.length > 0) {
        const t0 = auto.triggers[0];
        const dev = t0.device_id || t0.alias || "trigger";
        const val = t0.value !== undefined ? t0.value : "";
        const field = t0.field || "";
        triggerText = `<small>${dev}</small><br><b>${field} ${t0.operator || "=="} ${String(val)}</b>`;
      }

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
      <td style="text-align:center;">
        <input type="checkbox"
              ${enabled ? "checked" : ""}
              onchange="toggleAutomation(${auto.id}, this.checked)">
      </td>
      <td>
        <button class="btn" style="padding:5px;" onclick="viewAutomationLog(${auto.id}, '${name.replace(/'/g, "\\'")}')">
          <span class="material-icons">history</span>
        </button>
        <button class="btn" style="padding:5px;" onclick="editAutomation(${auto.id})">
          <span class="material-icons">edit</span>
        </button>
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

window.deleteAutomation = async (id) => {
  if (!confirm("¿Eliminar regla?")) return;
  try {
    await fetch(`${API_AUTOMATIONS}/${id}`, { method: "DELETE" });
    await loadAutomations();
  } catch (e) {
    console.error("Error eliminando automatización", e);
  }
};

window.toggleAutomation = async (id, enabled) => {
  try {
    const url = `${API_AUTOMATIONS}/${id}/${enabled ? "enable" : "disable"}`;
    await fetch(url, { method: "POST" });
    await loadAutomations();
  } catch (e) {
    console.error("Error toggling automatización", e);
  }
};

window.editAutomation = async (id) => {
  try {
    const res = await fetch(`${API_AUTOMATIONS}/${id}`);
    if (!res.ok) throw new Error("Error cargando regla");
    const rule = await res.json();

    currentAutomationId = rule.id;
    currentAutomationName = rule.name || "";

    const sensorSelect = document.getElementById("autoSensor");
    const fieldInput   = document.getElementById("autoField");
    const valueInput   = document.getElementById("autoValue");
    const actionType   = document.getElementById("autoActionType");
    const targetSelect = document.getElementById("autoTarget");
    const msgEl        = document.getElementById("automationMessage");
    const form         = document.getElementById("automationForm");
    const nameInput    = document.getElementById("autoName");
    const descInput    = document.getElementById("autoDescription");
    const timeFromInput    = document.getElementById("autoTimeFrom");
    const timeToInput      = document.getElementById("autoTimeTo");

    if (msgEl) {
      msgEl.textContent = `Editando: ${currentAutomationName}`;
      msgEl.style.color = "var(--primary-color)";
    }

    if (nameInput) nameInput.value = rule.name || "";
    if (descInput) descInput.value = rule.description || "";

    const t0 = Array.isArray(rule.triggers) && rule.triggers.length > 0 ? rule.triggers[0] : null;
    const a0 = Array.isArray(rule.actions) && rule.actions.length > 0 ? rule.actions[0] : null;

    if (t0) {
      if (sensorSelect) sensorSelect.value = t0.device_id || sensorSelect.value;
      if (fieldInput) fieldInput.value = t0.field || "";
      if (valueInput) valueInput.value = t0.value ?? "";
    }

    if (a0 && a0.type === "MQTT_PUBLISH") {
      const topic = a0.mqtt_topic || "";
      const targetDeviceId = extractDeviceIdFromTopic(topic) || MAIN_SWITCH_ID;
      if (targetSelect) targetSelect.value = targetDeviceId;

      const payload = a0.mqtt_payload_template || "";
      let typeVal = "switch_on";
      if (payload.includes('"OFF"') || payload.includes("OFF")) {
        typeVal = "switch_off";
      }
      if (actionType) actionType.value = typeVal;
    }

    const flags = rule.conditions || {};

    // intervalo personalizado
    if (timeFromInput) timeFromInput.value = flags.time_from || "";
    if (timeToInput)   timeToInput.value   = flags.time_to   || "";

    // compatibilidad: si no hay time_from/time_to pero venía night_only = true,
    // podemos prellenar 20:00–06:00
    if (!flags.time_from && !flags.time_to && flags.night_only) {
      if (timeFromInput) timeFromInput.value = "20:00";
      if (timeToInput)   timeToInput.value   = "06:00";
    }

    if (form) {
      const submitBtn = form.querySelector('button[type="submit"]');
      if (submitBtn) submitBtn.innerHTML = `<span class="material-icons">save</span> Actualizar`;
    }
  } catch (e) {
    console.error("Error editando automatización", e);
  }
};

window.viewAutomationLog = async (id, name) => {
  try {
    const res = await fetch(`${API_AUTOMATIONS}/${id}/log?limit=20`);
    if (!res.ok) throw new Error("Error cargando historial");
    const logs = await res.json();
    showLogModal(name, logs);
  } catch (e) {
    console.error("Error viendo historial", e);
    alert("No se pudo cargar el historial de la regla.");
  }
};

function showLogModal(ruleName, logs) {
  const prev = document.getElementById("log-modal-overlay");
  if (prev) prev.remove();

  const overlay = document.createElement("div");
  overlay.id = "log-modal-overlay";
  overlay.style.position = "fixed";
  overlay.style.inset = "0";
  overlay.style.background = "rgba(0,0,0,0.5)";
  overlay.style.display = "flex";
  overlay.style.alignItems = "center";
  overlay.style.justifyContent = "center";
  overlay.style.zIndex = "9999";

  const card = document.createElement("div");
  card.style.background = "var(--card-bg, #fff)";
  card.style.borderRadius = "0.75rem";
  card.style.padding = "1rem";
  card.style.maxWidth = "600px";
  card.style.maxHeight = "80vh";
  card.style.overflowY = "auto";
  card.style.boxShadow = "0 10px 30px rgba(0,0,0,0.25)";
  card.style.width = "90%";

  const title = document.createElement("div");
  title.style.display = "flex";
  title.style.justifyContent = "space-between";
  title.style.alignItems = "center";
  title.style.marginBottom = "0.75rem";
  title.innerHTML = `
    <div>
      <h3 style="margin:0; font-size:1rem;">Historial — ${ruleName}</h3>
      <small style="color:#6b7280">Últimas ejecuciones</small>
    </div>
    <button id="log-modal-close" class="btn" style="padding:4px 8px;">
      <span class="material-icons">close</span>
    </button>
  `;

  const body = document.createElement("div");

  if (!logs || logs.length === 0) {
    body.innerHTML = `<p style="color:#6b7280; margin:0.5rem 0;">Sin ejecuciones registradas aún.</p>`;
  } else {
    const list = document.createElement("div");
    logs.forEach(entry => {
      const item = document.createElement("div");
      item.style.borderBottom = "1px solid #e5e7eb";
      item.style.padding = "0.5rem 0";

      const date = entry.executed_at || "";
      const result = entry.result || "";
      const message = entry.message || "";
      const eventDevice = entry.event?.device_id || "";
      const payloadPreview = entry.event?.payload
        ? JSON.stringify(entry.event.payload).slice(0, 80) + "..."
        : "";

      item.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <div>
            <div style="font-size:0.85rem; color:#4b5563;">${date}</div>
            <div style="font-size:0.9rem; font-weight:500;">${result}</div>
            <div style="font-size:0.8rem; color:#6b7280;">${message}</div>
          </div>
          <div style="text-align:right; max-width:50%; font-size:0.75rem; color:#6b7280;">
            ${eventDevice ? `<div>Dispositivo: <b>${eventDevice}</b></div>` : ""}
            ${payloadPreview ? `<div>Payload: <code>${payloadPreview}</code></div>` : ""}
          </div>
        </div>
      `;
      list.appendChild(item);
    });
    body.appendChild(list);
  }

  card.appendChild(title);
  card.appendChild(body);
  overlay.appendChild(card);
  document.body.appendChild(overlay);

  const closeBtn = document.getElementById("log-modal-close");
  if (closeBtn) {
    closeBtn.onclick = () => overlay.remove();
  }
  overlay.onclick = (e) => {
    if (e.target === overlay) overlay.remove();
  };
}

async function createAutomationFromForm(e) {
  e.preventDefault();

  const sensorSelect = document.getElementById("autoSensor");
  const fieldInput   = document.getElementById("autoField");
  const valueInput   = document.getElementById("autoValue");
  const actionType   = document.getElementById("autoActionType");
  const targetSelect = document.getElementById("autoTarget");
  const msgEl        = document.getElementById("automationMessage");
  const form         = document.getElementById("automationForm");
  const nameInput    = document.getElementById("autoName");
  const descInput    = document.getElementById("autoDescription");

  // ⏰ nuevos campos de tiempo
  const timeFromInput    = document.getElementById("autoTimeFrom");
  const timeToInput      = document.getElementById("autoTimeTo");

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

  const customName = nameInput ? nameInput.value.trim() : "";
  const customDesc = descInput ? descInput.value.trim() : "";

  const fallbackName = `Regla ${deviceId}.${fieldName} == ${rawValue}`;
  const ruleName = customName || fallbackName;

  // 🔥 aquí definimos timeFrom y timeTo ANTES de usarlos
  const timeFrom = timeFromInput ? timeFromInput.value : "";
  const timeTo   = timeToInput   ? timeToInput.value   : "";

  const payload = {
    name: ruleName,
    description: customDesc,
    enabled: true,
    priority: 10,
    trigger_mode: "ANY",
    cooldown_seconds: 5,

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

    // 👇 condiciones: intervalo de tiempo + luz apagada
    conditions: {
      time_enabled: !!(timeFrom && timeTo),          // solo si ambos están llenos
      time_from: timeFrom || null,                   // "HH:MM"
      time_to:   timeTo   || null,                   // "HH:MM"
    },

    actions: buildActionsFromForm(actionTypeVal, actionTarget),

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
    let res;
    if (currentAutomationId) {
      // modo edición
      res = await fetch(`${API_AUTOMATIONS}/${currentAutomationId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
    } else {
      // modo creación
      res = await fetch(API_AUTOMATIONS, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
    }

    if (!res.ok) throw new Error("Error al guardar la automatización");

    if (msgEl) {
      msgEl.textContent = currentAutomationId
        ? "Automatización actualizada correctamente"
        : "Automatización guardada correctamente";
      msgEl.style.color = "green";
    }

    currentAutomationId = null;
    currentAutomationName = "";

    if (form) {
      form.reset();
      const submitBtn = form.querySelector('button[type="submit"]');
      if (submitBtn) submitBtn.innerHTML = `<span class="material-icons">save</span> Guardar`;
    }

    await loadAutomations();
  } catch (err) {
    console.error("Error guardando automatización", err);
    if (msgEl) {
      msgEl.textContent = "Error al guardar la automatización";
      msgEl.style.color = "red";
    }
  }
}


// Helpers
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

function extractDeviceIdFromTopic(topic) {
  if (!topic) return null;
  const parts = topic.split("/");
  if (parts.length >= 2) return parts[1];
  return null;
}
