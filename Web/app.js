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
  // loadAutomations();
  
  // Evento del Toggle Switch
  if(mainSwitchToggle){
    mainSwitchToggle.addEventListener('change', (e) => {
      const cmd = e.target.checked ? "ON" : "OFF";
      sendSwitchCommand(cmd);
    });
  }

  // Evento Formulario
  const form = document.getElementById("automationForm");
  // if (form) form.addEventListener("submit", createAutomationFromForm);
})();

// --- DISPOSITIVOS ---
// Abrir modal = asignar el stream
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
setInterval(() => {
  if (snapshotImg) {
    snapshotImg.src = `${baseUrl}/api/camera/snapshot?ts=${Date.now()}`;
  }
}, 5000);

async function loadDevices() {
  try {
    const res = await fetch(`${API_BASE}/devices`);
    allDevices = await res.json();
sensors = allDevices.filter(d =>
  d.device_id !== MAIN_SWITCH_ID &&
  d.device_id !== "Coordinator"   // 👈 EXCLUIMOS EL COORDINATOR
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
      switchStatusLabel.textContent = stateVal;
      switchStatusLabel.style.color = stateVal === "ON" ? "var(--primary-color)" : "var(--text-muted)";
      
      // Actualizar posición del toggle (evitando disparar el evento 'change' recursivamente)
      // Solo actualizamos si es diferente para no "trabar" la animación
      if(mainSwitchToggle.checked !== (stateVal === "ON")){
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
    switchStatusLabel.textContent = cmdState;
  } catch (err) {
    console.error("Error enviando comando", err);
    // Si falla, revertir el toggle
    mainSwitchToggle.checked = !mainSwitchToggle.checked;
  }
}

// --- SENSORES LOGIC ---
function renderSensorsList() {
  sensorsList.innerHTML = "";
  if (sensors.length === 0) return;

  sensors.forEach(sensor => {
    // Icono según tipo (simple heurística)
    let icon = "sensors";
    if(sensor.device_id.includes("presencia")) icon = "directions_walk";
    if(sensor.device_id.includes("puerta") || sensor.device_id.includes("contact")) icon = "door_front";

    const item = document.createElement("div");
    item.className = "sensor-item";
    item.dataset.deviceId = sensor.device_id;
    
    // HTML interno más simple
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
  const item = sensorsList.querySelector(`[data-device-id="${sensor.device_id}"]`);
  if (!item) return;
  const stateSpan = item.querySelector('[data-role="stateText"]');

  try {
    const res = await fetch(`${API_BASE}/state/${sensor.device_id}`);
    if (res.ok) {
      const data = await res.json();
      const s = data.state || {};

      // Lógica de visualización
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
  } catch (e) { stateSpan.textContent = "Error"; }
}

function startSensorsPolling() {
  setInterval(() => {
    sensors.forEach(s => updateSensorState(s));
    updateSwitchState(); // También refrescamos el switch periódicamente
  }, 2000);
}

// --- AUTOMATIZACIONES (Lógica original adaptada ligeramente) ---
function populateAutomationSelects() {
  const sSelect = document.getElementById("autoSensor");
  const tSelect = document.getElementById("autoTarget");
  if(!sSelect || !tSelect) return;
  
  sSelect.innerHTML = ""; tSelect.innerHTML = "";
  
  sensors.forEach(s => {
    const opt = document.createElement("option");
    opt.value = s.device_id; opt.textContent = s.name || s.device_id;
    sSelect.appendChild(opt);
  });
  
  // Agregar el switch como target
  const optSw = document.createElement("option");
  optSw.value = MAIN_SWITCH_ID; optSw.textContent = "Luz Principal";
  tSelect.appendChild(optSw);
}

async function loadAutomations() {
  try {
    const res = await fetch(API_AUTOMATIONS);
    const autos = await res.json();
    const tbody = document.getElementById("automationsTableBody");
    tbody.innerHTML = "";
    
    autos.forEach(auto => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${auto.name}</td>
        <td><small>${auto.trigger.device_id}</small><br><b>${auto.trigger.field} == ${auto.trigger.value}</b></td>
        <td>${auto.action.target} -> ${auto.action.type.replace('switch_','').toUpperCase()}</td>
        <td><span class="dot ${auto.enabled ? 'online' : ''}" style="background:${auto.enabled?'var(--success)':'gray'}"></span></td>
        <td>
           <button class="btn" style="padding:5px; color:red" onclick="deleteAutomation(${auto.id})"><span class="material-icons">delete</span></button>
        </td>
      `;
      tbody.appendChild(tr);
    });
  } catch (e) { console.error(e); }
}

// Funciones globales para que el HTML pueda llamarlas (onclick)
window.deleteAutomation = async (id) => {
    if(!confirm("¿Eliminar regla?")) return;
    await fetch(`${API_AUTOMATIONS}/${id}`, { method: "DELETE" });
    loadAutomations();
};

async function createAutomationFromForm(e) {
  e.preventDefault();
  // ... (Lógica idéntica a tu original, solo capturando los nuevos IDs si cambiaron)
  // Nota: He mantenido los IDs del HTML iguales para que tu lógica funcione.
  const payload = {
    name: "Regla Auto " + Date.now(), // Nombre autogenerado o agrega un input nombre si quieres
    trigger: {
      type: "sensor_event",
      device_id: document.getElementById("autoSensor").value,
      field: document.getElementById("autoField").value,
      value: parseVal(document.getElementById("autoValue").value)
    },
    action: {
      type: document.getElementById("autoActionType").value,
      target: document.getElementById("autoTarget").value
    },
    enabled: true
  };
  
  await fetch(API_AUTOMATIONS, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
  });
  document.getElementById("automationForm").reset();
  loadAutomations();
}

function parseVal(v){
    if(v.toLowerCase() === 'true') return true;
    if(v.toLowerCase() === 'false') return false;
    return v;
}

