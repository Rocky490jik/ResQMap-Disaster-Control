// ========== STORAGE ==========
const storage = {
  get(k, f) {
    try { const r = localStorage.getItem(k); return r ? JSON.parse(r) : f; } catch (e) { return f; }
  },
  set(k, v) { localStorage.setItem(k, JSON.stringify(v)); },
  removeItem(k) { localStorage.removeItem(k); }
};

// ========== CONFIG ==========
const appConfig = window.NER_APP_CONFIG || {
  apiBaseUrl: "http://127.0.0.1:8000",
  defaultLocation: { name: "Aizawl", lat: 23.7271, lon: 92.7176 }
};

const DEFAULT_LOCATION = { name: "Aizawl", lat: 23.7271, lon: 92.7176 };

// ========== DISTRICT COORDINATES ==========
const districtCoordinates = {
  Mizoram: { lat: 23.7271, lon: 92.7176 },
  "Aizawl": { lat: 23.7271, lon: 92.7176 },
  Manipur: { lat: 24.8170, lon: 93.9368 },
  "Imphal East": { lat: 24.8170, lon: 93.9368 },
  Meghalaya: { lat: 25.5788, lon: 91.8933 },
  "East Khasi Hills": { lat: 25.5788, lon: 91.8933 },
  Assam: { lat: 26.1445, lon: 91.7362 },
  "Kamrup Metropolitan": { lat: 26.1445, lon: 91.7362 },
  Nagaland: { lat: 25.6751, lon: 94.1086 },
  Kohima: { lat: 25.6751, lon: 94.1086 },
  Tripura: { lat: 23.8315, lon: 91.2868 },
  "West Tripura": { lat: 23.8315, lon: 91.2868 },
  Arunachal: { lat: 27.5330, lon: 93.8330 },
  "Lower Subansiri": { lat: 27.5330, lon: 93.8330 },
  Sikkim: { lat: 27.5330, lon: 88.5122 },
  "Gangtok": { lat: 27.3389, lon: 88.6065 }
};

// ========== STATE ==========
const state = {
  view: (location.hash || "#dashboard").replace("#", "") || "dashboard",
  district: "Aizawl",
  emergency: storage.get("ner:emergency", false),
  offline: false,
  incidents: [],
  globalEvents: [],
  notifications: storage.get("ner:notifications", []),
  queuedReports: storage.get("ner:queuedReports", []),
  thresholds: storage.get("ner:thresholds", { moderate: 21, elevated: 41, high: 61, critical: 81, rainfall: 45, flood: 70 }),
  layers: Object.assign({ incidents: true, flood: true, risk: true, weather: true, shelters: true }, storage.get("ner:layers", {})),
  weather: storage.get("ner:weather", {
    location: "Aizawl",
    temperature: 24,
    humidity: 86,
    rainfall: 58,
    wind: 18,
    rainProbability: 82,
    floodIndex: 71,
    floodSource: "demo",
    warning: "Heavy rainfall likely",
    source: "demo",
    updatedAt: null,
    hourly: [],
    affectedRoads: ["Silchar to Aizawl", "Guwahati to Shillong", "Imphal to Moreh"]
  }),
  lastAIAnalysis: null,
  previousRiskScore: 0,
  autoRefreshTimer: null,
  userLocation: null,
  locationStatus: navigator.geolocation ? "idle" : "unsupported",
  locationError: "",
  shelters: [],
  sheltersLoading: false,
  sheltersError: null,
  sheltersSource: "pending",
  sheltersHasDemo: false,
  sheltersDisclaimer: "Shelter status can change rapidly during emergencies. Verify conditions locally and follow official emergency instructions.",
  shelterRadiusKm: "",
  shelterStatusFilter: "",
  selectedShelterId: null,
  shelterRoute: null,
  shelterOriginMode: "auto",
  shelterCustomOrigin: null,
  lastShelterFetchLoc: null,
  shelterAdminOpen: false,
  shelterAdminEditingId: "",
  shelterAdminKey: "",
  shelterAdminMsg: null,
  shelterAdminSubmitting: false,
  backendOnline: false,
  user: null
};

let ws = null;
let wsReconnectTimer = null;
let leafletMap = null;
let incidentMarkers = {};
let shelterMarkers = {};
let shelterRouteLayer = null;
let userMarker = null;
let floodCircles = [];
let riskCircles = [];

// ========== DOM HELPERS ==========
function qs(selector, root) { return (root || document).querySelector(selector); }
function qsa(selector, root) { return [...(root || document).querySelectorAll(selector)]; }

// ========== API HELPERS ==========
async function apiGet(path) {
  const r = await fetch(`${appConfig.apiBaseUrl}${path}`);
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
  return r.json();
}

async function _extractErrorMessage(r) {
  var text = await r.text();
  if (!text) return `${r.status} ${r.statusText}`;
  try {
    var parsed = JSON.parse(text);
    if (parsed && parsed.detail) {
      return typeof parsed.detail === "string" ? parsed.detail : JSON.stringify(parsed.detail);
    }
  } catch (e) {}
  return text;
}

async function apiPost(path, body, extraHeaders) {
  const r = await fetch(`${appConfig.apiBaseUrl}${path}`, {
    method: "POST",
    headers: Object.assign({ "Content-Type": "application/json" }, extraHeaders || {}),
    body: JSON.stringify(body)
  });
  if (!r.ok) throw new Error(await _extractErrorMessage(r));
  return r.json();
}

async function apiPatch(path, body, extraHeaders) {
  const r = await fetch(`${appConfig.apiBaseUrl}${path}`, {
    method: "PATCH",
    headers: Object.assign({ "Content-Type": "application/json" }, extraHeaders || {}),
    body: JSON.stringify(body)
  });
  if (!r.ok) throw new Error(await _extractErrorMessage(r));
  return r.json();
}

// ========== UTILITY FUNCTIONS ==========
function clamp(v, mn, mx) { return Math.min(mx, Math.max(mn, v)); }

function escapeHtml(v) {
  if (v === null || v === undefined) return "";
  return String(v)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function isValidCoord(lat, lon) {
  return typeof lat === "number" && typeof lon === "number" &&
    Number.isFinite(lat) && Number.isFinite(lon) &&
    lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
}

function haversineKm(lat1, lon1, lat2, lon2) {
  var R = 6371.0;
  var toRad = Math.PI / 180;
  var dLat = (lat2 - lat1) * toRad;
  var dLon = (lon2 - lon1) * toRad;
  var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  var c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return R * c;
}

function sanitizePhoneHref(phone) {
  if (!phone) return "";
  return String(phone).replace(/[^0-9+\-() ]/g, "").trim();
}

function classifyRisk(score) {
  if (score >= state.thresholds.critical) return "critical";
  if (score >= state.thresholds.high) return "high";
  if (score >= state.thresholds.elevated) return "elevated";
  if (score >= state.thresholds.moderate) return "moderate";
  return "low";
}

function riskLabel(score) {
  return { low: "Low", moderate: "Moderate", elevated: "Elevated", high: "High", critical: "Critical" }[classifyRisk(score)] || "Unknown";
}

function riskBadge(score) {
  return '<span class="risk-badge risk-' + classifyRisk(score) + '">' + riskLabel(score) + '</span>';
}

function computeRisk() {
  const w = state.weather;
  const active = state.incidents.filter(function (i) { return i.status !== "RESOLVED"; });
  const incidentRisk = clamp(active.length * 12, 0, 40);
  return clamp(Math.round(
    w.rainfall * 0.25 +
    w.floodIndex * 0.25 +
    (state.lastAIAnalysis?.score || 50) * 0.2 +
    incidentRisk * 0.15 +
    (state.emergency ? 8 : 0)
  ), 0, 100);
}

function riskFactors() {
  var w = state.weather;
  var active = state.incidents.filter(function (i) { return i.status !== "RESOLVED"; });
  return [
    { label: "Rainfall", value: clamp(w.rainfall, 0, 100), note: w.rainfall + "mm" },
    { label: "River Flow Index", value: clamp(w.floodIndex, 0, 100), note: "Relative to 7-day forecast peak" },
    { label: "Wind Speed", value: clamp(w.wind * 1.5, 0, 100), note: w.wind + " km/h" },
    { label: "Active Incidents", value: clamp(active.length * 16, 0, 100), note: active.length + " active" },
    { label: "Humidity", value: clamp(w.humidity, 0, 100), note: w.humidity + "%" },
    { label: "Rain Probability", value: clamp(w.rainProbability, 0, 100), note: w.rainProbability + "%" }
  ];
}

function addNotification(title, message, severity, source) {
  var n = {
    id: Date.now(),
    title: title,
    message: message,
    severity: severity || "moderate",
    source: source || "System",
    time: new Date().toISOString(),
    read: false
  };
  state.notifications.unshift(n);
  if (state.notifications.length > 50) state.notifications = state.notifications.slice(0, 50);
  storage.set("ner:notifications", state.notifications);
  return n;
}

function saveState() {
  storage.set("ner:view", state.view);
  storage.set("ner:emergency", state.emergency);
  storage.set("ner:queuedReports", state.queuedReports);
  storage.set("ner:thresholds", state.thresholds);
  storage.set("ner:layers", state.layers);
  storage.set("ner:notifications", state.notifications);
  storage.set("ner:weather", {
    location: state.weather.location,
    temperature: state.weather.temperature,
    humidity: state.weather.humidity,
    rainfall: state.weather.rainfall,
    wind: state.weather.wind,
    rainProbability: state.weather.rainProbability,
    floodIndex: state.weather.floodIndex,
    floodSource: state.weather.floodSource,
    warning: state.weather.warning,
    source: state.weather.source,
    updatedAt: state.weather.updatedAt,
    hourly: state.weather.hourly,
    affectedRoads: state.weather.affectedRoads
  });
}

function toast(msg, type) {
  var host = qs("#toastHost");
  if (!host) return;
  var n = document.createElement("div");
  n.className = "toast toast-" + (type || "success");
  n.innerHTML = '<div class="toast-title">' + escapeHtml(msg) + '</div>';
  host.appendChild(n);
  setTimeout(function () { n.remove(); }, 4000);
}

function districtLocation() {
  return districtCoordinates[state.district] || appConfig.defaultLocation || DEFAULT_LOCATION;
}

// ========== VIEW TITLES ==========
var viewTitles = {
  dashboard: "Dashboard",
  map: "Map",
  weather: "Weather",
  alerts: "Alerts",
  report: "Report",
  emergency: "Emergency",
  settings: "Settings",
  global: "Global Disasters"
};

// ========== NAVIGATION ==========
function setView(view) {
  if (!viewTitles[view]) view = "dashboard";
  state.view = view;
  saveState();
  if (location.hash !== "#" + view) {
    history.replaceState(null, "", "#" + view);
  }
  render();
  if (view === "map") {
    requestLocation(false);
    setTimeout(function () { initLeafletMap("dashboardMap"); }, 150);
  } else if (view === "emergency") {
    requestLocation(false);
  } else if (view === "weather") {
    var wOrg = getShelterOrigin();
    refreshEnvironmentTelemetry(wOrg.lat, wOrg.lon, wOrg.label);
  }
}

function attachNavHandlers() {
  qsa(".sidebar-nav-item").forEach(function (item) {
    item.addEventListener("click", function (e) {
      e.preventDefault();
      var view = this.getAttribute("data-view");
      if (view) setView(view);
    });
  });
}

// ========== AUTH ==========
function initApp() {
  var savedUser = storage.get("ner:user", null);
  if (savedUser) {
    state.user = savedUser;
    state.userLocation = null;
    showApp();
    return true;
  }
  showLanding();
  return false;
}

function showSignIn() {
  var landing = qs("#landingPage");
  var signIn = qs("#signInPage");
  var appShell = qs("#appShell");
  if (landing) landing.classList.add("hidden");
  if (appShell) { appShell.classList.add("hidden"); appShell.classList.remove("visible"); }
  if (signIn) signIn.classList.add("visible");
}

function showApp() {
  var landing = qs("#landingPage");
  var signIn = qs("#signInPage");
  var appShell = qs("#appShell");
  if (landing) landing.classList.add("hidden");
  if (signIn) signIn.classList.remove("visible");
  if (appShell) { appShell.classList.remove("hidden"); appShell.classList.add("visible"); }
}

function showLanding() {
  var landing = qs("#landingPage");
  var signIn = qs("#signInPage");
  var appShell = qs("#appShell");
  if (appShell) { appShell.classList.remove("visible"); appShell.classList.add("hidden"); }
  if (signIn) signIn.classList.remove("visible");
  if (landing) landing.classList.remove("hidden");
}

function handleGoogleSignIn() {
  if (window.nerFirebase && window.nerFirebase.signIn) {
    var loginBtn = qs("#googleLoginBtn");
    if (loginBtn) {
      loginBtn.disabled = true;
      loginBtn.textContent = "Connecting...";
    }
    window.nerFirebase.signIn().then(function (result) {
      var fbUser = result && result.user;
      if (fbUser) {
        onSignInSuccess({
          uid: fbUser.uid,
          email: fbUser.email,
          name: fbUser.displayName || fbUser.email,
          role: "district_officer",
          district: "Aizawl",
          photoURL: fbUser.photoURL || ""
        });
      }
    }).catch(function (err) {
      var msg = err.message || String(err);
      var errEl = qs("#googleLoginBtn");
      if (msg.indexOf("unauthorized-domain") !== -1) {
        toast("Firebase: add domain to authorized domains.", "warning");
      } else {
        toast("Sign-in error: " + msg, "warning");
      }
    }).finally(function () {
      var loginBtn = qs("#googleLoginBtn");
      if (loginBtn) {
        loginBtn.disabled = false;
        loginBtn.textContent = "Sign in with Google";
      }
    });
  } else {
    var fakeUser = {
      email: "admin@ner-gov.in",
      name: "NER Admin",
      role: "district_officer",
      district: "Aizawl",
      photoURL: ""
    };
    state.user = fakeUser;
    storage.set("ner:user", fakeUser);
    onSignInSuccess(fakeUser);
  }
}

function onSignInSuccess(user) {
  state.user = user;
  storage.set("ner:user", user);
  showApp();
  render();
  refreshAllData();
  connectWebSocket();
  if (state.view === "map" || state.view === "emergency") requestLocation(false);
  startAutoRefresh();
  toast("Welcome, " + (user.name || user.email) + "!");
}

function handleLogout() {
  state.user = null;
  storage.removeItem("ner:user");
  if (ws) { ws.close(); ws = null; }
  if (wsReconnectTimer) { clearTimeout(wsReconnectTimer); wsReconnectTimer = null; }
  if (state.autoRefreshTimer) { clearInterval(state.autoRefreshTimer); state.autoRefreshTimer = null; }
  if (leafletMap) { try { leafletMap.remove(); } catch (e) {} leafletMap = null; }
  incidentMarkers = {};
  shelterMarkers = {};
  shelterRouteLayer = null;
  userMarker = null;
  showLanding();
  toast("Logged out.");
}

// ========== LOCATION ==========
function getShelterOrigin() {
  if (state.shelterOriginMode === "search" && state.shelterCustomOrigin && isValidCoord(state.shelterCustomOrigin.lat, state.shelterCustomOrigin.lon)) {
    return {
      lat: state.shelterCustomOrigin.lat,
      lon: state.shelterCustomOrigin.lon,
      label: state.shelterCustomOrigin.label || "Selected place",
      isFallback: true,
      mode: "search"
    };
  }
  if (state.shelterOriginMode === "district") {
    var distLoc = districtLocation();
    return {
      lat: distLoc.lat,
      lon: distLoc.lon,
      label: state.district,
      isFallback: true,
      mode: "district"
    };
  }
  if (
    state.locationStatus === "live" &&
    state.userLocation &&
    isValidCoord(state.userLocation.lat, state.userLocation.lon)
  ) {
    return {
      lat: state.userLocation.lat,
      lon: state.userLocation.lon,
      label: "Your current GPS location",
      isFallback: false,
      mode: "gps"
    };
  }
  var fallbackLoc = districtLocation();
  return {
    lat: fallbackLoc.lat,
    lon: fallbackLoc.lon,
    label: state.district,
    isFallback: true,
    mode: "district"
  };
}

function shouldAutoRefreshShelters(loc) {
  if (!loc || !isValidCoord(loc.lat, loc.lon)) return false;
  if (state.sheltersLoading) return false;
  if (!state.lastShelterFetchLoc) return true;
  var distKm = haversineKm(state.lastShelterFetchLoc.lat, state.lastShelterFetchLoc.lon, loc.lat, loc.lon);
  var elapsedMs = Date.now() - state.lastShelterFetchLoc.time;
  if (distKm >= 0.25) return true;
  if (distKm >= 0.05 && elapsedMs >= 30000) return true;
  return false;
}

function requestLocation(userInitiated) {
  return new Promise(function (resolve) {
    if (!navigator.geolocation) {
      state.locationStatus = "unsupported";
      state.locationError = "Geolocation is not supported by this browser.";
      updateSheltersUI();
      resolve(null);
      return;
    }
    state.locationStatus = "acquiring";
    state.locationError = "";
    if (userInitiated) updateSheltersUI();

    navigator.geolocation.getCurrentPosition(
      function (pos) {
        var lat = Number(pos.coords.latitude);
        var lon = Number(pos.coords.longitude);
        if (!isValidCoord(lat, lon)) {
          state.locationStatus = "unavailable";
          state.locationError = "Received invalid coordinates from device.";
          updateSheltersUI();
          resolve(null);
          return;
        }
        var loc = { lat: lat, lon: lon, accuracy: pos.coords.accuracy };
        state.userLocation = loc;
        state.locationStatus = "live";
        state.locationError = "";
        if (userInitiated || state.shelterOriginMode === "auto") {
          state.shelterOriginMode = "gps";
        }
        if (leafletMap) updateUserLocationMarker();
        if (userInitiated) {
          refreshShelters(false);
          refreshEnvironmentTelemetry(loc.lat, loc.lon, "Live GPS (" + loc.lat.toFixed(2) + ", " + loc.lon.toFixed(2) + ")");
          if (leafletMap) leafletMap.setView([loc.lat, loc.lon], 13);
        } else if (shouldAutoRefreshShelters(loc)) {
          refreshShelters(false);
          refreshEnvironmentTelemetry(loc.lat, loc.lon, "Live GPS (" + loc.lat.toFixed(2) + ", " + loc.lon.toFixed(2) + ")");
        } else {
          updateSheltersUI();
        }
        resolve(loc);
      },
      function (err) {
        if (err && err.code === 1) {
          state.locationStatus = "denied";
          state.locationError = "Location permission was denied. Allow access in your browser or use a fallback location.";
        } else if (err && err.code === 3) {
          state.locationStatus = "timeout";
          state.locationError = "Location request timed out. Try again or use a fallback location.";
        } else {
          state.locationStatus = "unavailable";
          state.locationError = "Current location is unavailable. Using fallback location.";
        }
        if (userInitiated) toast(state.locationError, "warning");
        updateSheltersUI();
        resolve(null);
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
    );
  });
}

// ========== RENDER ==========
function render() {
  document.title = (viewTitles[state.view] || "Dashboard") + " — ResQMap";

  qsa(".sidebar-nav-item").forEach(function (item) {
    var v = item.getAttribute("data-view");
    if (v === state.view) item.classList.add("active");
    else item.classList.remove("active");
  });

  var topTitle = qs("#topbarTitle");
  if (topTitle) topTitle.textContent = viewTitles[state.view] || "Dashboard";

  updateUserUI();
  renderKpis();
  renderView();
  updateAlertBadge();
}

function updateUserUI() {
  var u = state.user;
  var nameEl = qs("#topbarUserName");
  var avatarEl = qs("#topbarUserAvatar");
  if (nameEl) nameEl.textContent = (u && (u.name || u.email)) || "User";
  if (avatarEl && u && u.photoURL) {
    avatarEl.src = u.photoURL;
    avatarEl.style.display = "inline-block";
  }
}

function updateAlertBadge() {
  var badge = qs("#alertBadge");
  if (badge) {
    var unread = state.notifications.filter(function (n) { return !n.read; }).length;
    badge.textContent = unread;
    badge.style.display = unread > 0 ? "inline-block" : "none";
  }
}

function renderKpis() {
  var score = computeRisk();
  var classification = classifyRisk(score);
  var active = state.incidents.filter(function (i) { return i.status !== "RESOLVED"; });
  var w = state.weather;
  var highRiskAreas = active.filter(function (i) {
    return i.severity === "Critical" || i.severity === "High";
  }).length;
  var blockedCorridors = active.filter(function (i) {
    return i.type && (i.type.indexOf("Road") !== -1 || i.type.indexOf("Bridge") !== -1 || i.type.indexOf("Block") !== -1);
  }).length;
  var reportsCount = state.incidents.length;

  var riskEl = qs("#kpiRiskLevel");
  var riskSub = qs("#kpiRiskSub");
  if (riskEl) { riskEl.textContent = score; riskEl.className = "kpi-card-value risk-" + classification; }
  if (riskSub) riskSub.textContent = riskLabel(score);

  var tempEl = qs("#kpiTemp");
  var tempSub = qs("#kpiTempSub");
  var locTag = typeof w.location === "string" && w.location ? w.location : state.district;
  if (tempEl) tempEl.textContent = w.temperature + "\u00B0C";
  if (tempSub) tempSub.textContent = (w.source === "open-meteo" ? "Live" : "Demo") + " \u00B7 " + locTag;

  var rainEl = qs("#kpiRain");
  var rainSub = qs("#kpiRainSub");
  if (rainEl) rainEl.textContent = w.rainfall + "mm";
  if (rainSub) rainSub.textContent = w.rainProbability + "% chance";

  var incEl = qs("#kpiIncidents");
  var incSub = qs("#kpiIncidentsSub");
  if (incEl) incEl.textContent = active.length;
  if (incSub) incSub.textContent = highRiskAreas + " high-risk";

  var floodEl = qs("#kpiFlood");
  var floodSub = qs("#kpiFloodSub");
  if (floodEl) floodEl.textContent = w.floodIndex + "/100";
  if (floodSub) floodSub.textContent = w.floodSource === "open-meteo-flood" ? "Relative to 7-day peak" : "Demo flow indicator";

  var accEl = qs("#kpiAccess");
  var accSub = qs("#kpiAccessSub");
  if (accEl) accEl.textContent = blockedCorridors;
  if (accSub) accSub.textContent = blockedCorridors > 0 ? "reported blocked" : "No blocked-road reports";
}

function renderView() {
  var root = qs("#appViewRoot");
  if (!root) return;
  var views = {
    dashboard: renderDashboard,
    map: renderMapView,
    weather: renderWeather,
    alerts: renderAlerts,
    report: renderReport,
    emergency: renderEmergency,
    settings: renderSettings,
    global: renderGlobalView
  };
  var fn = views[state.view] || views.dashboard;
  root.innerHTML = fn();
  attachViewHandlers(root);
  if (state.view === "dashboard" || state.view === "map") {
    setTimeout(function () { initLeafletMap("dashboardMap"); }, 150);
  }
}

// ========== VIEW: DASHBOARD ==========
function renderDashboard() {
  var score = computeRisk();
  var w = state.weather;
  var analysis = state.lastAIAnalysis;
  var recentAlerts = state.notifications.slice(0, 5);
  var active = state.incidents.filter(function (i) { return i.status !== "RESOLVED"; });

  var alertsHtml = recentAlerts.length ? recentAlerts.map(function (a) {
    var severityClass = a.severity === "critical" ? "alert-critical" : a.severity === "high" ? "alert-warning" : "alert-success";
    var dotClass = a.severity === "critical" ? "dot-critical" : a.severity === "high" ? "dot-warning" : "dot-success";
    return '<li class="alert-item ' + severityClass + '">' +
      '<span class="alert-dot ' + dotClass + '"></span>' +
      '<div class="alert-text"><strong>' + escapeHtml(a.title) + '</strong><br><small>' + escapeHtml(a.message) + '</small></div>' +
      '<span class="alert-time">' + new Date(a.time).toLocaleTimeString() + '</span>' +
      '</li>';
  }).join("") : '<li class="alert-item"><div class="alert-text"><strong>No alerts yet</strong><br><small>Alerts will appear here when available.</small></div></li>';

  var factorsHtml = riskFactors().map(function (f) {
    return '<div style="margin-bottom:10px">' +
      '<div style="display:flex;justify-content:space-between;margin-bottom:4px"><span style="font-size:0.82rem;font-weight:600">' + f.label + '</span><span style="font-size:0.78rem;color:var(--muted)">' + f.value + '/100</span></div>' +
      '<div class="bar-track"><div class="bar-fill" style="width:' + f.value + '%"></div></div>' +
      '<small style="color:var(--muted);font-size:0.72rem">' + f.note + '</small></div>';
  }).join("");

  var roadsHtml = w.affectedRoads.map(function (r, i) {
    return '<li class="road-item"><div class="road-item-header"><h4>' + escapeHtml(r) + '</h4>' +
      '<span class="road-badge ' + (i === 0 ? "badge-closed" : i === 1 ? "badge-delayed" : "badge-open") + '">' +
      (i === 0 ? "Blocked" : i === 1 ? "Delayed" : "Open") + '</span></div>' +
      '<p>Weather impact: ' + (i === 0 ? "Heavy" : i === 1 ? "Moderate" : "Low") + '</p></li>';
  }).join("");

  var hourlyHtml = "";
  if (w.hourly && w.hourly.length) {
    hourlyHtml = '<div class="forecast-bars">' +
      w.hourly.slice(0, 8).map(function (h) {
        var barHeight = Math.max(10, Math.min(100, (h.rain || 0) * 2));
        return '<div style="text-align:center"><div class="forecast-bar" style="height:' + barHeight + 'px"></div><div style="font-size:0.68rem;margin-top:4px"><strong>' + (h.rain || 0) + '</strong><br>' + h.hour + ':00</div></div>';
      }).join("") +
      '</div>';
  } else {
    hourlyHtml = '<p style="color:var(--muted);text-align:center;padding:20px">No hourly data</p>';
  }

  var classification = classifyRisk(score);
  var dialAngle = score * 3.6;
  var dialColor = classification === "critical" ? "var(--danger)" : classification === "high" ? "var(--primary-dark)" : classification === "elevated" ? "var(--primary)" : classification === "moderate" ? "var(--warning)" : "var(--success)";

  return '<div class="dashboard-grid">' +
    '<div class="map-shell"><div id="dashboardMap" class="dashboard-map-canvas"></div></div>' +
    '<div class="side-stack">' +
      '<div class="panel">' +
        '<div class="panel-header"><div><p class="eyebrow">Prototype Indicator</p><h3>Risk Assessment</h3></div>' + riskBadge(score) + '</div>' +
        '<div class="panel-body">' +
          '<div class="risk-dial">' +
            '<div class="dial-ring"><svg width="80" height="80"><circle cx="40" cy="40" r="34" fill="none" stroke="var(--border)" stroke-width="6"/>' +
            '<circle cx="40" cy="40" r="34" fill="none" stroke="' + dialColor + '" stroke-width="6" stroke-dasharray="' + (dialAngle / 100 * 213.6) + ' 213.6" stroke-linecap="round" transform="rotate(-90 40 40)"/></svg>' +
            '<div class="dial-core" style="flex-direction:column"><span style="font-size:0.68rem;color:var(--muted)">Score</span><strong style="font-size:1.1rem">' + score + '</strong></div></div>' +
            '<div><p style="font-size:0.82rem;color:var(--muted);line-height:1.5">' + (analysis ? analysis.recommendation : "Analyzing conditions...") + '</p>' +
            (analysis && analysis.rising ? '<p style="color:var(--danger);font-weight:700;font-size:0.78rem;margin-top:6px">\u2191 Risk increasing</p>' : '') +
            (analysis && analysis.falling ? '<p style="color:var(--success);font-weight:700;font-size:0.78rem;margin-top:6px">\u2193 Risk decreasing</p>' : '') +
            '</div></div>' +
          '<div style="margin-top:16px">' + factorsHtml + '</div>' +
        '</div></div>' +
      '<div class="panel">' +
        '<div class="panel-header"><div><p class="eyebrow">Notifications</p><h3>Recent Alerts</h3></div>' +
        '<button class="ghost-button" data-action="view-alerts" style="min-height:28px;padding:2px 8px;font-size:0.75rem">View All</button></div>' +
        '<div class="panel-body"><ul class="alert-list">' + alertsHtml + '</ul></div></div>' +
      '<div class="panel">' +
        '<div class="panel-header"><div><p class="eyebrow">Weather</p><h3>' + escapeHtml(w.location) + '</h3></div></div>' +
        '<div class="panel-body">' +
          '<div style="display:flex;align-items:baseline;gap:8px;margin-bottom:8px"><span style="font-size:2rem;font-weight:800">' + w.temperature + '\u00B0C</span><span style="font-size:0.82rem;color:var(--muted)">' + w.source + '</span></div>' +
          '<p style="font-size:0.82rem;color:var(--muted);margin-bottom:8px">' + escapeHtml(w.warning) + '</p>' +
          '<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px">' +
          '<small>Rain: ' + w.rainfall + 'mm</small>' +
          '<small>Wind: ' + w.wind + ' km/h</small>' +
          '<small>Humidity: ' + w.humidity + '%</small>' +
          '<small>Flood: ' + w.floodIndex + '/100</small>' +
          '</div></div></div>' +
    '</div></div>' +
    '<div class="grid-3" style="margin-top:20px">' +
      '<div class="panel">' +
        '<div class="panel-header"><div><p class="eyebrow">Weather</p><h3>Forecast</h3></div></div>' +
        '<div class="panel-body">' + hourlyHtml + '</div></div>' +
      '<div class="panel">' +
        '<div class="panel-header"><div><p class="eyebrow">Risk Analysis</p><h3>Factors</h3></div></div>' +
        '<div class="panel-body">' + factorsHtml + '</div></div>' +
      '<div class="panel">' +
        '<div class="panel-header"><div><p class="eyebrow">Roads</p><h3>Affected Corridors</h3></div></div>' +
        '<div class="panel-body"><div class="road-list">' + roadsHtml + '</div></div></div>' +
    '</div>';
}

// ========== VIEW: MAP ==========
function renderMapView() {
  var layerChips = Object.keys(state.layers).map(function (k) {
    var active = Boolean(state.layers[k]);
    return '<button class="chip ' + (active ? "active" : "") + '" type="button" data-layer="' + escapeHtml(k) + '" aria-pressed="' + (active ? "true" : "false") + '">' +
      escapeHtml(k.charAt(0).toUpperCase() + k.slice(1)) + '</button>';
  }).join("");

  return '<div class="section-header">' +
  '<div><h2>Disaster Map &amp; Safe-Zone Shelters</h2><p style="color:var(--muted);font-size:0.85rem">Interactive map with available incident, risk, and shelter information. Some layers may use demo data.</p></div>' +
    '<div class="action-row">' +
      '<button class="ghost-button" type="button" data-action="center-me">My Location</button>' +
      '<button class="ghost-button" type="button" data-action="center-ner">Center NER</button>' +
      '<button class="button" type="button" data-action="find-nearest-shelter">Find Nearest Shelter</button>' +
      '<button class="ghost-button" type="button" data-action="refresh-map">Refresh</button>' +
    '</div></div>' +
    '<div class="map-shelters-layout">' +
      '<div class="map-panel-card">' +
        '<div style="padding:10px 16px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:10px;flex-wrap:wrap">' +
          '<input id="mapSearchInput" type="text" placeholder="Search locations, incidents..." aria-label="Search locations on map" autocomplete="off" style="flex:1;min-width:200px;padding:8px 14px;border:1.5px solid var(--border);border-radius:8px;font-size:0.84rem" />' +
          '<div class="layer-list" role="group" aria-label="Map layers" style="display:flex;gap:6px;flex-wrap:wrap">' + layerChips + '</div>' +
        '</div>' +
        '<div id="dashboardMap" style="height:600px"></div>' +
      '</div>' +
      '<div id="sheltersSectionMount">' + renderSheltersSection("map") + '</div>' +
    '</div>';
}

// ========== VIEW: WEATHER ==========
function renderWeather() {
  var w = state.weather;
  var locationName = typeof w.location === "string" ? w.location : state.district;
  var score = computeRisk();

  var stripCards = [
    { label: "Temperature", value: w.temperature + "\u00B0C", icon: "\uD83C\uDF21\uFE0F" },
    { label: "Humidity", value: w.humidity + "%", icon: "\uD83D\uDCA7" },
    { label: "Rainfall", value: w.rainfall + "mm", icon: "\uD83C\uDF27\uFE0F" },
    { label: "Wind", value: w.wind + " km/h", icon: "\uD83C\uDF2C\uFE0F" },
    { label: "Rain %", value: w.rainProbability + "%", icon: "\u2614" },
    { label: "River Flow Index", value: w.floodIndex + "/100", icon: "\uD83C\uDF0A" }
  ];

  var stripHtml = stripCards.map(function (c) {
    return '<div class="weather-card" style="text-align:center;padding:16px">' +
      '<div style="font-size:1.4rem;margin-bottom:6px">' + c.icon + '</div>' +
      '<div style="font-size:0.78rem;color:var(--muted);margin-bottom:4px">' + c.label + '</div>' +
      '<div style="font-size:1.15rem;font-weight:700">' + c.value + '</div></div>';
  }).join("");

  var hourlyHtml = "";
  if (w.hourly && w.hourly.length) {
    hourlyHtml = '<div class="forecast-bars">' +
      w.hourly.slice(0, 8).map(function (h) {
        var barH = Math.max(10, Math.min(100, (h.rain || 0) * 2));
        return '<div style="text-align:center"><div class="forecast-bar" style="height:' + barH + 'px"></div><div style="font-size:0.68rem;margin-top:4px"><strong>' + (h.rain || 0) + '</strong><br>' + h.hour + ':00</div></div>';
      }).join("") + '</div>';
  } else {
    hourlyHtml = '<p style="color:var(--muted);text-align:center;padding:30px">No hourly forecast data</p>';
  }

  var roadReports = state.incidents.filter(function (incident) {
    if (incident.status === "RESOLVED") return false;
    var roadStatus = String(incident.road_status || "").toLowerCase();
    return Boolean(incident.corridor) || (roadStatus && roadStatus !== "unknown") || /road|bridge|block/i.test(String(incident.type || ""));
  });
  var roadsHtml = roadReports.length ? roadReports.map(function (incident) {
    var roadStatus = String(incident.road_status || "Unknown");
    var statusKey = roadStatus.toLowerCase();
    var badgeClass = statusKey === "blocked" ? "badge-closed" : statusKey === "restricted" ? "badge-delayed" : statusKey === "open" ? "badge-open" : "";
    var title = incident.corridor || incident.type || "Road condition report";
    var description = incident.description || "No additional details were provided.";
    return '<div class="road-item"><div class="road-item-header"><h4>' + escapeHtml(title) + '</h4>' +
      '<span class="road-badge ' + badgeClass + '">' + escapeHtml(roadStatus) + '</span></div>' +
      '<p>' + escapeHtml(description) + '</p></div>';
  }).join("") : '<p style="color:var(--muted)">No active road-condition reports are available. This does not confirm that all roads are open.</p>';

  var updatedText = w.updatedAt ? (" \u2022 Updated " + new Date(w.updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })) : "";
  return '<div class="section-header">' +
    '<div><h2>' + escapeHtml(locationName) + ' Weather</h2><p style="color:var(--muted);font-size:0.85rem">' + escapeHtml(w.warning) + ' \u2014 Source: ' + escapeHtml(w.source) + escapeHtml(updatedText) + '</p></div>' +
    '<div class="action-row"><span style="font-size:0.75rem;color:var(--muted);margin-right:6px">Overall risk</span>' + riskBadge(score) + '<button class="ghost-button" type="button" data-action="refresh-weather">Refresh Weather</button></div></div>' +
    '<div class="weather-strip" style="margin-top:16px">' + stripHtml + '</div>' +
    '<p style="color:var(--muted);font-size:0.78rem;margin-top:8px">River Flow Index is relative to the forecast peak discharge; it is not a flood probability.</p>' +
    '<div class="grid-2" style="margin-top:20px">' +
      '<div class="panel"><div class="panel-header"><div><p class="eyebrow">Hourly</p><h3>Rainfall Forecast</h3></div></div>' +
        '<div class="panel-body">' + hourlyHtml + '</div></div>' +
      '<div class="panel"><div class="panel-header"><div><p class="eyebrow">Reports</p><h3>Reported Road Conditions</h3></div></div>' +
        '<div class="panel-body"><div class="road-list">' + roadsHtml + '</div></div></div>' +
    '</div>';
}

// ========== VIEW: ALERTS ==========
function renderAlerts() {
  var notifs = state.notifications;
  var listHtml = notifs.length ? notifs.map(function (n) {
    var sevColor = n.severity === "critical" ? "var(--danger)" : n.severity === "high" ? "var(--primary)" : n.severity === "moderate" ? "var(--warning)" : "var(--success)";
    var dotClass = n.severity === "critical" ? "dot-critical" : n.severity === "high" ? "dot-warning" : "dot-success";
    return '<div class="alert-item" style="border-left:4px solid ' + sevColor + ';margin-bottom:8px">' +
      '<span class="alert-dot ' + dotClass + '"></span>' +
      '<div style="flex:1"><div style="display:flex;justify-content:space-between;align-items:start;gap:8px">' +
        '<div><strong>' + escapeHtml(n.title) + '</strong><p style="margin:4px 0 0;font-size:0.82rem;color:var(--muted)">' + escapeHtml(n.message) + '</p>' +
        '<small style="color:#999">' + new Date(n.time).toLocaleString() + ' \u2014 ' + escapeHtml(n.source) + '</small></div>' +
        (n.read ? '' : '<span style="width:8px;height:8px;border-radius:50%;background:var(--primary);flex-shrink:0"></span>') +
      '</div></div></div>';
    }).join("") : '<div class="panel" style="padding:40px;text-align:center"><p style="color:var(--muted)">No notifications yet. Alerts will appear here when available.</p></div>';

  return '<div class="section-header">' +
    '<div><h2>Alerts & Notifications</h2><p style="color:var(--muted);font-size:0.85rem">' + notifs.length + ' notification' + (notifs.length !== 1 ? 's' : '') + '</p></div>' +
    '<div class="action-row">' +
      '<button class="ghost-button" type="button" data-action="mark-all-read">Mark All Read</button>' +
      '<button class="ghost-button" type="button" data-action="clear-alerts">Clear All</button>' +
    '</div></div>' +
    '<div style="margin-top:16px">' + listHtml + '</div>';
}

// ========== VIEW: REPORT ==========
function renderReport() {
  var pendingHtml = state.queuedReports.length ? state.queuedReports.map(function (r) {
    return '<div class="road-item"><div class="road-item-header"><h4>' + escapeHtml(r.type) + '</h4>' +
      '<span class="road-badge badge-delayed">Pending</span></div>' +
      '<p>' + escapeHtml(r.severity) + ' \u2014 ' + (r.createdAt || "queued") + '</p></div>';
  }).join("") : '<p style="color:var(--muted);padding:16px">No pending reports</p>';

  var recentHtml = state.incidents.slice(0, 8).map(function (i) {
    return '<div class="road-item"><div class="road-item-header"><h4>' + escapeHtml(i.type) + '</h4>' +
      '<span class="road-badge ' + (i.status === "RESOLVED" ? "badge-open" : i.severity === "Critical" ? "badge-closed" : "badge-delayed") + '">' + escapeHtml(i.status) + '</span></div>' +
      '<p>' + escapeHtml(i.severity) + (i.created_at ? ' \u2014 ' + new Date(i.created_at).toLocaleDateString() : '') + '</p></div>';
  }).join("");

  var locValue = state.userLocation
    ? state.userLocation.lat.toFixed(5) + ", " + state.userLocation.lon.toFixed(5)
    : "23.72710, 92.71760";

  return '<div class="section-header"><div><h2>Submit Field Report</h2><p style="color:var(--muted);font-size:0.85rem">Report floods, landslides, road damage. Reports feed the AI risk engine.</p></div></div>' +
    '<div class="grid-2" style="margin-top:16px">' +
      '<div class="form-card">' +
        '<form id="reportForm">' +
          '<div class="form-grid">' +
            '<div class="form-group"><label>Incident Type</label>' +
              '<select name="type" required><option value="Flood">Flood</option><option value="Landslide">Landslide</option><option value="Road Damage">Road Damage</option><option value="Bridge Damage">Bridge Damage</option><option value="Heavy Rainfall">Heavy Rainfall</option><option value="Road Blockage">Road Blockage</option><option value="Accident">Accident</option><option value="Other">Other</option></select></div>' +
            '<div class="form-group"><label>Severity</label>' +
              '<select name="severity" required><option value="Low">Low</option><option value="Medium" selected>Medium</option><option value="High">High</option><option value="Critical">Critical</option></select></div>' +
            '<div class="form-group form-full"><label>Location (Lat, Lon)</label>' +
              '<input name="location" type="text" value="' + locValue + '" required /></div>' +
            '<div class="form-group form-full"><label>Description</label>' +
              '<textarea name="description" placeholder="Describe what you see..." required></textarea></div>' +
          '</div>' +
          '<div class="action-row" style="margin-top:16px">' +
            '<button class="button" type="submit">Submit Report</button>' +
            '<button class="ghost-button" type="button" data-action="use-gps">Use My GPS</button>' +
            '<button class="ghost-button" type="button" data-action="toggle-offline">' + (state.offline ? "Go Online" : "Offline Mode") + '</button>' +
          '</div>' +
        '</form></div>' +
      '<div class="side-stack">' +
        '<div class="panel"><div class="panel-header"><div><p class="eyebrow">Queue</p><h3>' + state.queuedReports.length + ' Pending</h3></div>' +
          '<button class="ghost-button" type="button" data-action="sync-reports">Sync</button></div>' +
          '<div class="panel-body">' + pendingHtml + '</div></div>' +
        '<div class="panel"><div class="panel-header"><div><p class="eyebrow">Recent</p><h3>Incidents</h3></div></div>' +
          '<div class="panel-body"><div class="road-list">' + (recentHtml || '<p style="color:var(--muted)">No incidents yet</p>') + '</div></div></div>' +
      '</div></div>';
}

// ========== VIEW: EMERGENCY ==========
function renderEmergency() {
  var score = computeRisk();
  var active = state.incidents.filter(function (i) { return i.status !== "RESOLVED"; });
  var w = state.weather;

  var activeIncidentsHtml = active.slice(0, 5).map(function (i) {
    return '<div class="road-item"><div class="road-item-header"><h4>' + escapeHtml(i.type) + '</h4>' + riskBadge(i.risk_score || 0) + '</div>' +
      '<p>' + escapeHtml(i.severity) + ' \u2014 ' + escapeHtml(i.status) + '</p></div>';
  }).join("");

  return '<div class="emergency-hero ' + (state.emergency ? "active" : "") + '">' +
    '<div style="display:flex;justify-content:space-between;align-items:start;flex-wrap:wrap;gap:16px">' +
      '<div><h3 style="color:var(--danger);font-size:1.1rem;font-weight:700">' + (state.emergency ? "\u26A0 EMERGENCY MODE ACTIVE" : "Emergency Response Center") + '</h3>' +
      '<p style="color:var(--muted);font-size:0.85rem;margin-top:6px">' + (state.emergency ? "Emergency protocols are active. All systems in alert mode." : "Activate emergency mode to enable enhanced monitoring and alert broadcasting.") + '</p></div>' +
      '<div class="action-row">' +
        '<button class="' + (state.emergency ? "danger-button" : "button") + '" type="button" data-action="toggle-emergency">' + (state.emergency ? "Deactivate Emergency" : "Activate Emergency") + '</button>' +
        '<button class="ghost-button" type="button" data-action="broadcast-alert">Broadcast Alert</button>' +
      '</div></div></div>' +
    '<div class="grid-3" style="margin-top:20px">' +
      '<div class="panel"><div class="panel-header"><div><p class="eyebrow">Risk</p><h3>Current Level</h3></div></div>' +
        '<div class="panel-body" style="text-align:center;padding:24px">' +
          '<div style="font-size:3rem;font-weight:800">' + score + '</div>' +
          riskBadge(score) +
          '<p style="color:var(--muted);margin-top:8px;font-size:0.82rem">' + (state.lastAIAnalysis ? state.lastAIAnalysis.recommendation : "Analyzing...") + '</p>' +
        '</div></div>' +
      '<div class="panel"><div class="panel-header"><div><p class="eyebrow">Incidents</p><h3>Active (' + active.length + ')</h3></div></div>' +
        '<div class="panel-body"><div class="road-list">' +
        (activeIncidentsHtml || '<p style="color:var(--muted)">No active incidents</p>') +
        '</div></div></div>' +
      '<div class="panel"><div class="panel-header"><div><p class="eyebrow">Weather</p><h3>Conditions</h3></div></div>' +
        '<div class="panel-body" style="padding:20px">' +
          '<div style="font-size:1.8rem;font-weight:800">' + w.temperature + '\u00B0C</div>' +
          '<p style="color:var(--muted);font-size:0.85rem;margin:6px 0">' + w.rainfall + 'mm rain, ' + w.wind + ' km/h wind</p>' +
          '<p style="color:var(--muted);font-size:0.82rem">' + escapeHtml(w.warning) + '</p>' +
          '<div style="margin-top:12px;color:var(--muted);font-size:0.78rem">River flow index: ' + w.floodIndex + '/100 relative to the forecast peak; not a flood probability.</div>' +
        '</div></div>' +
    '</div>' +
    '<div id="sheltersSectionMount" style="margin-top:20px">' + renderSheltersSection("emergency") + '</div>';
}

// ========== VIEW: SETTINGS ==========
function renderSettings() {
  var u = state.user || {};
  var notifPrefs = state.thresholds;

  return '<div class="section-header"><div><h2>Settings</h2><p style="color:var(--muted);font-size:0.85rem">Manage your profile and preferences</p></div></div>' +
    '<div class="grid-2" style="margin-top:16px">' +
      '<div>' +
        '<div class="panel" style="margin-bottom:20px"><div class="panel-header"><div><p class="eyebrow">Profile</p><h3>Account</h3></div></div>' +
          '<div class="panel-body">' +
            '<div style="display:flex;align-items:center;gap:14px;margin-bottom:16px">' +
              '<div style="width:48px;height:48px;border-radius:50%;background:var(--primary);color:#fff;display:grid;place-items:center;font-size:1.2rem;font-weight:700">' +
                (u.name ? u.name.charAt(0).toUpperCase() : "U") + '</div>' +
              '<div><strong style="font-size:0.95rem">' + escapeHtml(u.name || "User") + '</strong><br><small style="color:var(--muted)">' + escapeHtml(u.email || "") + '</small><br><small style="color:var(--primary);font-weight:600">' + escapeHtml(u.role || "citizen") + '</small></div>' +
            '</div>' +
            '<div style="padding-top:12px;border-top:1px solid var(--border)">' +
              '<div style="display:flex;justify-content:space-between;padding:8px 0"><span style="font-size:0.82rem">District</span><span style="font-size:0.82rem;font-weight:600">' + escapeHtml(u.district || "Aizawl") + '</span></div>' +
              '<div style="display:flex;justify-content:space-between;padding:8px 0"><span style="font-size:0.82rem">Status</span><span style="font-size:0.82rem;color:var(--success);font-weight:600">Active</span></div>' +
            '</div></div></div>' +

        '<div class="panel" style="margin-bottom:20px"><div class="panel-header"><div><p class="eyebrow">Alerts</p><h3>Notification Preferences</h3></div></div>' +
          '<div class="panel-body">' +
            '<div class="form-group" style="margin-bottom:12px"><label>Moderate Risk Threshold</label>' +
              '<input type="range" min="10" max="50" value="' + notifPrefs.moderate + '" data-setting="moderate" class="setting-range" />' +
              '<small style="color:var(--muted)">' + notifPrefs.moderate + '/100</small></div>' +
            '<div class="form-group" style="margin-bottom:12px"><label>High Risk Threshold</label>' +
              '<input type="range" min="40" max="80" value="' + notifPrefs.high + '" data-setting="high" class="setting-range" />' +
              '<small style="color:var(--muted)">' + notifPrefs.high + '/100</small></div>' +
            '<div class="form-group" style="margin-bottom:12px"><label>Critical Risk Threshold</label>' +
              '<input type="range" min="60" max="100" value="' + notifPrefs.critical + '" data-setting="critical" class="setting-range" />' +
              '<small style="color:var(--muted)">' + notifPrefs.critical + '/100</small></div>' +
            '<div class="form-group" style="margin-bottom:12px"><label>Rainfall Alert (mm)</label>' +
              '<input type="range" min="20" max="100" value="' + notifPrefs.rainfall + '" data-setting="rainfall" class="setting-range" />' +
              '<small style="color:var(--muted)">' + notifPrefs.rainfall + 'mm</small></div>' +
            '<div class="form-group"><label>Flood Index Alert</label>' +
              '<input type="range" min="30" max="100" value="' + notifPrefs.flood + '" data-setting="flood" class="setting-range" />' +
              '<small style="color:var(--muted)">' + notifPrefs.flood + '/100</small></div>' +
          '</div></div>' +

        '<div class="panel"><div class="panel-header"><div><p class="eyebrow">Display</p><h3>Map Preferences</h3></div></div>' +
          '<div class="panel-body">' +
            Object.keys(state.layers).map(function (k) {
              return '<div style="display:flex;align-items:center;justify-content:space-between;padding:8px 0;border-bottom:1px solid var(--border)">' +
                '<span style="font-size:0.84rem;font-weight:500">' + k.charAt(0).toUpperCase() + k.slice(1) + ' Layer</span>' +
                '<button class="chip ' + (state.layers[k] ? "active" : "") + '" type="button" data-layer="' + k + '" data-action="toggle-layer">' + (state.layers[k] ? "On" : "Off") + '</button></div>';
            }).join("") +
          '</div></div>' +
      '</div>' +

      '<div>' +
        '<div class="panel" style="margin-bottom:20px"><div class="panel-header"><div><p class="eyebrow">System</p><h3>Backend Status</h3></div></div>' +
          '<div class="panel-body">' +
            '<div style="display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid var(--border)"><span style="font-size:0.82rem">API Server</span><span style="font-size:0.82rem;color:' + (state.backendOnline ? "var(--success)" : "var(--danger)") + ';font-weight:600">' + (state.backendOnline ? "Online" : "Offline") + '</span></div>' +
            '<div style="display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid var(--border)"><span style="font-size:0.82rem">WebSocket</span><span style="font-size:0.82rem;color:' + (ws && ws.readyState === WebSocket.OPEN ? "var(--success)" : "var(--danger)") + ';font-weight:600">' + (ws && ws.readyState === WebSocket.OPEN ? "Connected" : "Disconnected") + '</span></div>' +
            '<div style="display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid var(--border)"><span style="font-size:0.82rem">Weather Feed</span><span style="font-size:0.82rem;color:' + (state.weather.source === "open-meteo" ? "var(--success)" : "var(--warning)") + ';font-weight:600">' + (state.weather.source === "open-meteo" ? "Live" : "Demo") + '</span></div>' +
            '<div style="display:flex;justify-content:space-between;padding:8px 0"><span style="font-size:0.82rem">Location</span><span style="font-size:0.82rem;font-weight:600">' + (state.userLocation ? "Acquired" : "Default") + '</span></div>' +
          '</div></div>' +

        '<div class="panel"><div class="panel-header"><div><p class="eyebrow">Account</p><h3>Actions</h3></div></div>' +
          '<div class="panel-body">' +
            '<p style="font-size:0.82rem;color:var(--muted);margin-bottom:16px">Sign out of your account. Your local data will be preserved.</p>' +
            '<button class="danger-button" type="button" data-action="logout" style="width:100%">Sign Out</button>' +
          '</div></div>' +
      '</div></div>';
}

// ========== ATTACH VIEW HANDLERS ==========
function attachViewHandlers(root) {
  qsa("[data-layer]", root).forEach(function (btn) {
    btn.addEventListener("click", function () {
      var layer = this.getAttribute("data-layer");
      if (layer && state.layers.hasOwnProperty(layer)) {
        state.layers[layer] = !state.layers[layer];
        saveState();
        this.classList.toggle("active", state.layers[layer]);
        this.setAttribute("aria-pressed", state.layers[layer] ? "true" : "false");
        if (this.getAttribute("data-action") === "toggle-layer") {
          this.textContent = state.layers[layer] ? "On" : "Off";
        }
        if (leafletMap) updateMapMarkers();
      }
    });
  });

  qsa("[data-action]", root).forEach(function (btn) {
    btn.addEventListener("click", function () {
      var action = this.getAttribute("data-action");
      handleViewAction(action);
    });
  });

  var reportForm = qs("#reportForm", root);
  if (reportForm) {
    reportForm.addEventListener("submit", handleReportSubmit);
  }

  qsa(".setting-range", root).forEach(function (input) {
    input.addEventListener("input", function () {
      var key = this.getAttribute("data-setting");
      var val = parseInt(this.value, 10);
      if (key && state.thresholds.hasOwnProperty(key)) {
        state.thresholds[key] = val;
        saveState();
        var label = this.nextElementSibling;
        if (label) {
          if (key === "rainfall") label.textContent = val + "mm";
          else label.textContent = val + "/100";
        }
      }
    });
  });

  attachShelterHandlers(root);
}

function handleViewAction(action) {
  switch (action) {
    case "view-alerts":
      setView("alerts");
      break;
    case "center-me":
      if (state.userLocation && isValidCoord(state.userLocation.lat, state.userLocation.lon) && leafletMap) {
        leafletMap.setView([state.userLocation.lat, state.userLocation.lon], 12);
      } else {
        requestLocation(true);
      }
      break;
    case "center-ner":
      if (leafletMap) {
        var loc = districtLocation();
        leafletMap.setView([loc.lat, loc.lon], 7);
      }
      break;
    case "find-nearest-shelter":
      findNearestShelter();
      break;
    case "refresh-map":
      if (leafletMap) updateMapMarkers();
      refreshShelters(true);
      toast("Map refreshed");
      break;
    case "mark-all-read":
      state.notifications.forEach(function (n) { n.read = true; });
      storage.set("ner:notifications", state.notifications);
      updateAlertBadge();
      render();
      toast("All marked as read");
      break;
    case "clear-alerts":
      state.notifications = [];
      storage.set("ner:notifications", []);
      updateAlertBadge();
      render();
      toast("Alerts cleared");
      break;
    case "use-gps":
      fillLocationFromGPS();
      break;
    case "toggle-offline":
      state.offline = !state.offline;
      toast(state.offline ? "Offline mode enabled" : "Online mode restored");
      render();
      break;
    case "sync-reports":
      syncReports();
      break;
    case "toggle-emergency":
      state.emergency = !state.emergency;
      saveState();
      toast(state.emergency ? "Emergency mode ACTIVATED" : "Emergency mode deactivated", state.emergency ? "danger" : "success");
      render();
      break;
    case "broadcast-alert":
      broadcastAlert();
      break;
    case "refresh-global":
      refreshGlobalEvents().then(function () { render(); toast("Global data refreshed"); });
      break;
    case "refresh-weather":
      var rOrg = getShelterOrigin();
      refreshEnvironmentTelemetry(rOrg.lat, rOrg.lon, rOrg.label).then(function () {
        toast("Weather updated for " + (state.weather.location || rOrg.label));
      });
      break;
    case "logout":
      handleLogout();
      break;
  }
}

// ========== MAP INITIALIZATION ==========
function initLeafletMap(containerId) {
  var container = qs("#" + containerId);
  if (!container) return;
  if (leafletMap) {
    try { leafletMap.remove(); } catch (e) { }
    leafletMap = null;
    incidentMarkers = {};
    shelterMarkers = {};
    shelterRouteLayer = null;
    userMarker = null;
    floodCircles = [];
    riskCircles = [];
  }

  var origin = getShelterOrigin();
  var userLoc = (state.locationStatus === "live" && state.userLocation && isValidCoord(state.userLocation.lat, state.userLocation.lon))
    ? state.userLocation
    : null;
  var center = userLoc ? [userLoc.lat, userLoc.lon] : [origin.lat, origin.lon];
  var zoom = userLoc ? 12 : (state.shelterOriginMode === "search" ? 12 : 7);

  leafletMap = L.map(containerId, { zoomControl: true }).setView(center, zoom);

  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: '&copy; OpenStreetMap contributors',
    maxZoom: 18
  }).addTo(leafletMap);

  L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
    attribution: '&copy; Esri',
    maxZoom: 18,
    opacity: 0.3
  }).addTo(leafletMap);

  if (state.userLocation && isValidCoord(state.userLocation.lat, state.userLocation.lon)) {
    updateUserLocationMarker();
  }

  var searchBox = qs("#mapSearchInput");
  if (searchBox) {
    searchBox.addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        e.preventDefault();
        var query = searchBox.value.trim();
        if (!query) return;
        toast("Searching...");
        fetch("https://nominatim.openstreetmap.org/search?format=json&q=" + encodeURIComponent(query) + "&limit=5")
          .then(function (r) { return r.json(); })
          .then(function (results) {
            if (results.length > 0) {
              var lat = parseFloat(results[0].lat);
              var lon = parseFloat(results[0].lon);
              if (!isValidCoord(lat, lon)) {
                toast("Invalid coordinates returned", "warning");
                return;
              }
              leafletMap.setView([lat, lon], 13);
              L.marker([lat, lon]).addTo(leafletMap).bindPopup("<strong>" + escapeHtml(results[0].display_name) + "</strong>").openPopup();
              toast("Found: " + results[0].display_name.split(",")[0]);
            } else {
              toast("Place not found", "warning");
            }
          })
          .catch(function () { toast("Search failed", "warning"); });
      }
    });
  }

  updateMapMarkers();
  if (state.pendingMapFocus) {
    var pending = state.pendingMapFocus;
    state.pendingMapFocus = null;
    if (pending.type === "shelter" && pending.id) {
      focusShelterOnMap(pending.id, false);
    } else if (pending.type === "route" && shelterRouteLayer) {
      try { leafletMap.fitBounds(shelterRouteLayer.getBounds(), { padding: [36, 36] }); } catch (e) {}
    }
  }
  setTimeout(function () { if (leafletMap) leafletMap.invalidateSize(); }, 200);
}

function updateUserLocationMarker() {
  if (!leafletMap || !state.userLocation || !isValidCoord(state.userLocation.lat, state.userLocation.lon)) return;
  var lat = state.userLocation.lat;
  var lon = state.userLocation.lon;

  if (userMarker) leafletMap.removeLayer(userMarker);

  var icon = L.divIcon({
    className: "",
    html: '<div style="width:20px;height:20px;border-radius:50%;background:#3b82f6;border:3px solid #fff;box-shadow:0 0 12px rgba(59,130,246,0.6);animation:pulse 2s infinite"></div>',
    iconSize: [20, 20],
    iconAnchor: [10, 10]
  });

  userMarker = L.marker([lat, lon], { icon: icon }).addTo(leafletMap);
  userMarker.bindPopup("<strong>You are here</strong>");
}

function updateMapMarkers() {
  if (!leafletMap) return;

  Object.values(incidentMarkers).forEach(function (m) { leafletMap.removeLayer(m); });
  incidentMarkers = {};
  floodCircles.forEach(function (c) { leafletMap.removeLayer(c); });
  floodCircles = [];
  riskCircles.forEach(function (c) { leafletMap.removeLayer(c); });
  riskCircles = [];

  if (state.layers.incidents) {
    state.incidents.filter(function (i) { return i.status !== "RESOLVED"; }).forEach(function (inc) {
      var lat = inc.lat || (inc.location && inc.location.lat) || 23.727;
      var lon = inc.lon || (inc.location && inc.location.lon) || 92.717;
      var sevColor = {
        Critical: "#D92D20",
        High: "#F97316",
        Medium: "#F59E0B",
        Moderate: "#F59E0B",
        Low: "#2E8B57"
      }[inc.severity] || "#F97316";

      var icon = L.divIcon({
        className: "",
        html: '<div style="width:30px;height:30px;border-radius:50%;background:' + sevColor + ';border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,0.3);display:grid;place-items:center;color:#fff;font-size:13px;font-weight:900">!</div>',
        iconSize: [30, 30],
        iconAnchor: [15, 15]
      });

      var marker = L.marker([lat, lon], { icon: icon }).addTo(leafletMap);
      marker.bindPopup(
        '<div style="min-width:180px">' +
        '<strong>' + escapeHtml(inc.type) + '</strong> ' + riskBadge(inc.risk_score || 0) +
        '<br><small style="color:#666">' + escapeHtml(inc.severity) + ' | ' + escapeHtml(inc.status) + '</small>' +
        '<br><small>' + escapeHtml(inc.description || "") + '</small>' +
        '</div>'
      );
      incidentMarkers[inc.id || inc.type] = marker;
    });
  }

  if (state.layers.flood) {
    var floodAreas = [
      { lat: 24.0, lon: 92.5, r: 40000 },
      { lat: 25.5, lon: 91.8, r: 30000 },
      { lat: 23.7, lon: 92.7, r: 25000 }
    ];
    floodAreas.forEach(function (a) {
      var c = L.circle([a.lat, a.lon], {
        radius: a.r,
        color: "#3b82f6",
        fillColor: "#3b82f6",
        fillOpacity: 0.08,
        weight: 1,
        dashArray: "5 5"
      }).addTo(leafletMap);
      floodCircles.push(c);
    });
  }

  if (state.layers.risk) {
    var riskAreas = [
      { lat: 24.5, lon: 93.0, r: 35000, color: "#D92D20" },
      { lat: 23.9, lon: 92.0, r: 28000, color: "#F59E0B" }
    ];
    riskAreas.forEach(function (a) {
      var c = L.circle([a.lat, a.lon], {
        radius: a.r,
        color: a.color,
        fillColor: a.color,
        fillOpacity: 0.06,
        weight: 1,
        dashArray: "5 5"
      }).addTo(leafletMap);
      riskCircles.push(c);
    });
  }

  if (state.globalEvents.length) {
    state.globalEvents.forEach(function (e) {
      if (!e.lat || !e.lon) return;
      var icon = L.divIcon({
        className: "",
        html: '<div style="width:26px;height:26px;border-radius:50%;background:#7c3aed;border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,0.3);display:grid;place-items:center;color:#fff;font-size:12px">' + e.categoryIcon + '</div>',
        iconSize: [26, 26],
        iconAnchor: [13, 13]
      });
      var marker = L.marker([e.lat, e.lon], { icon: icon }).addTo(leafletMap);
      marker.bindPopup(
        '<div style="min-width:180px"><strong>' + escapeHtml(e.title) + '</strong>' +
        '<br><small style="color:#7c3aed;font-weight:600">' + escapeHtml(e.category) + '</small>' +
        '<br><small>' + (e.date ? new Date(e.date).toLocaleString() : '') + '</small>' +
        (e.description ? '<br><small>' + escapeHtml(e.description.substring(0, 100)) + '</small>' : '') +
        '</div>'
      );
      incidentMarkers["global-" + e.id] = marker;
    });
  }

  updateShelterMarkers();
  updateShelterRouteLayer();
}

// ========== SAFE-ZONE SHELTERS ==========
var OFFLINE_DEMO_SHELTERS = [
  {
    id: "SHL-DEMO-AIZAWL-1",
    name: "Demo Shelter A — Aizawl Central Zone (Placeholder)",
    shelter_type: "community_hall",
    lat: 23.7307,
    lon: 92.7195,
    address: "Demo coordinates near Aizawl Central — not a verified shelter address",
    locality: "Aizawl, Mizoram",
    contact_phone: null,
    contact_name: null,
    capacity: null,
    current_occupancy: null,
    available_capacity: null,
    accessibility_notes: "Demo placeholder — accessibility not verified",
    operating_status: "unknown",
    verification_status: "demo",
    is_demo: true,
    source: "Offline demo fallback — Demo data — not for navigation",
    last_verified_at: null
  },
  {
    id: "SHL-DEMO-AIZAWL-2",
    name: "Demo Shelter B — Aizawl North Ridge (Placeholder)",
    shelter_type: "school",
    lat: 23.7482,
    lon: 92.7244,
    address: "Demo coordinates near Aizawl North — not a verified shelter address",
    locality: "Aizawl, Mizoram",
    contact_phone: null,
    contact_name: null,
    capacity: null,
    current_occupancy: null,
    available_capacity: null,
    accessibility_notes: "Demo placeholder — accessibility not verified",
    operating_status: "unknown",
    verification_status: "demo",
    is_demo: true,
    source: "Offline demo fallback — Demo data — not for navigation",
    last_verified_at: null
  },
  {
    id: "SHL-DEMO-GUWAHATI-1",
    name: "Demo Shelter — Guwahati Sector (Placeholder)",
    shelter_type: "stadium",
    lat: 26.1489,
    lon: 91.7445,
    address: "Demo coordinates near Kamrup Metropolitan — not a verified shelter address",
    locality: "Kamrup Metropolitan, Assam",
    contact_phone: null,
    contact_name: null,
    capacity: null,
    current_occupancy: null,
    available_capacity: null,
    accessibility_notes: "Demo placeholder — accessibility not verified",
    operating_status: "unknown",
    verification_status: "demo",
    is_demo: true,
    source: "Offline demo fallback — Demo data — not for navigation",
    last_verified_at: null
  },
  {
    id: "SHL-DEMO-SHILLONG-1",
    name: "Demo Shelter — Shillong Sector (Placeholder)",
    shelter_type: "community_hall",
    lat: 25.5742,
    lon: 91.8861,
    address: "Demo coordinates near East Khasi Hills — not a verified shelter address",
    locality: "East Khasi Hills, Meghalaya",
    contact_phone: null,
    contact_name: null,
    capacity: null,
    current_occupancy: null,
    available_capacity: null,
    accessibility_notes: "Demo placeholder — accessibility not verified",
    operating_status: "unknown",
    verification_status: "demo",
    is_demo: true,
    source: "Offline demo fallback — Demo data — not for navigation",
    last_verified_at: null
  },
  {
    id: "SHL-DEMO-IMPHAL-1",
    name: "Demo Shelter — Imphal East Sector (Placeholder)",
    shelter_type: "school",
    lat: 24.8224,
    lon: 93.9442,
    address: "Demo coordinates near Imphal East — not a verified shelter address",
    locality: "Imphal East, Manipur",
    contact_phone: null,
    contact_name: null,
    capacity: null,
    current_occupancy: null,
    available_capacity: null,
    accessibility_notes: "Demo placeholder — accessibility not verified",
    operating_status: "unknown",
    verification_status: "demo",
    is_demo: true,
    source: "Offline demo fallback — Demo data — not for navigation",
    last_verified_at: null
  },
  {
    id: "SHL-DEMO-BENGALURU-CENTRAL-1",
    name: "Demo Safe Zone — Bengaluru Central (Placeholder)",
    shelter_type: "community_hall",
    lat: 12.9756,
    lon: 77.6050,
    address: "Demo coordinates near MG Road — not a verified shelter address",
    locality: "Bengaluru Central, Karnataka",
    contact_phone: null,
    contact_name: null,
    capacity: null,
    current_occupancy: null,
    available_capacity: null,
    accessibility_notes: "Demo placeholder — accessibility not verified",
    operating_status: "unknown",
    verification_status: "demo",
    is_demo: true,
    source: "Offline demo fallback — Demo data — not for navigation",
    last_verified_at: null
  },
  {
    id: "SHL-DEMO-BENGALURU-NORTH-1",
    name: "Demo Safe Zone — Bengaluru North (Placeholder)",
    shelter_type: "school",
    lat: 13.1007,
    lon: 77.5963,
    address: "Demo coordinates near Yelahanka — not a verified shelter address",
    locality: "Bengaluru North, Karnataka",
    contact_phone: null,
    contact_name: null,
    capacity: null,
    current_occupancy: null,
    available_capacity: null,
    accessibility_notes: "Demo placeholder — accessibility not verified",
    operating_status: "unknown",
    verification_status: "demo",
    is_demo: true,
    source: "Offline demo fallback — Demo data — not for navigation",
    last_verified_at: null
  },
  {
    id: "SHL-DEMO-BENGALURU-SOUTH-1",
    name: "Demo Safe Zone — Bengaluru South (Placeholder)",
    shelter_type: "relief_camp",
    lat: 12.9250,
    lon: 77.5838,
    address: "Demo coordinates near Jayanagar — not a verified shelter address",
    locality: "Bengaluru South, Karnataka",
    contact_phone: null,
    contact_name: null,
    capacity: null,
    current_occupancy: null,
    available_capacity: null,
    accessibility_notes: "Demo placeholder — accessibility not verified",
    operating_status: "unknown",
    verification_status: "demo",
    is_demo: true,
    source: "Offline demo fallback — Demo data — not for navigation",
    last_verified_at: null
  }
];

function buildOfflineDemoFallbackShelters(origin) {
  var radiusLimit = state.shelterRadiusKm ? Number(state.shelterRadiusKm) : null;
  var statusFilter = state.shelterStatusFilter || "";
  var list = OFFLINE_DEMO_SHELTERS.map(function (s) {
    var dist = isValidCoord(origin.lat, origin.lon) ? Math.round(haversineKm(origin.lat, origin.lon, s.lat, s.lon) * 100) / 100 : null;
    return Object.assign({}, s, { distance_km: dist, distance_unit: "km" });
  }).filter(function (s) {
    if (statusFilter && s.operating_status !== statusFilter) return false;
    if (radiusLimit !== null && s.distance_km !== null && s.distance_km > radiusLimit) return false;
    return true;
  });
  list.sort(function (a, b) {
    if (a.distance_km !== null && b.distance_km !== null) return a.distance_km - b.distance_km;
    return a.name.localeCompare(b.name);
  });
  return list;
}

function refreshShelters(showToast) {
  var origin = getShelterOrigin();
  if (!isValidCoord(origin.lat, origin.lon)) return Promise.resolve([]);

  var params = [
    "lat=" + encodeURIComponent(origin.lat),
    "lon=" + encodeURIComponent(origin.lon),
    "limit=50"
  ];
  if (state.shelterRadiusKm) {
    params.push("radius_km=" + encodeURIComponent(state.shelterRadiusKm));
  }
  if (state.shelterStatusFilter) {
    params.push("status=" + encodeURIComponent(state.shelterStatusFilter));
  }

  state.sheltersLoading = true;
  state.lastShelterFetchLoc = { lat: origin.lat, lon: origin.lon, time: Date.now() };
  updateSheltersUI();

  return apiGet("/api/shelters?" + params.join("&"))
    .then(function (data) {
      state.shelters = Array.isArray(data.items) ? data.items : [];
      state.sheltersError = null;
      state.sheltersSource = "backend";
      state.sheltersHasDemo = Boolean(data.has_demo_data);
      if (data.disclaimer) state.sheltersDisclaimer = data.disclaimer;
      if (showToast) toast("Shelters refreshed (" + state.shelters.length + " found)");
      return state.shelters;
    })
    .catch(function () {
      state.sheltersError = "Shelter backend is unavailable. Unable to fetch live shelter records.";
      state.sheltersSource = "offline-demo";
      state.shelters = buildOfflineDemoFallbackShelters(origin);
      state.sheltersHasDemo = true;
      if (showToast) toast("Backend unavailable — showing offline demo placeholders", "warning");
      return state.shelters;
    })
    .finally(function () {
      state.sheltersLoading = false;
      updateShelterMarkers();
      updateSheltersUI();
    });
}

function formatShelterType(t) {
  if (!t) return "Shelter";
  return String(t).replace(/_/g, " ").replace(/\b\w/g, function (c) { return c.toUpperCase(); });
}

function formatShelterTimestamp(ts) {
  if (!ts) return "Not verified";
  var d = new Date(ts);
  if (isNaN(d.getTime())) return String(ts);
  return d.toLocaleString();
}

function shelterOperatingBadge(status) {
  var labels = { open: "Open", full: "Full", closed: "Closed", unknown: "Status Unknown" };
  var cls = { open: "shelter-badge-open", full: "shelter-badge-full", closed: "shelter-badge-closed", unknown: "shelter-badge-unknown" }[status] || "shelter-badge-unknown";
  return '<span class="shelter-badge ' + cls + '">' + escapeHtml(labels[status] || "Status Unknown") + '</span>';
}

function shelterVerificationBadge(shelter) {
  var v = shelter.verification_status;
  if (v === "verified") {
    return '<span class="shelter-badge shelter-badge-verified">Verified</span>';
  }
  if (v === "demo" || shelter.is_demo) {
    return '<span class="shelter-badge shelter-badge-demo">Demo data — not for navigation</span>';
  }
  return '<span class="shelter-badge shelter-badge-unverified">Unverified</span>';
}

function shelterMarkerColor(shelter) {
  if (shelter.verification_status === "demo" || shelter.is_demo) return "#475569";
  if (shelter.operating_status === "open") {
    return shelter.verification_status === "verified" ? "#15803d" : "#0f766e";
  }
  if (shelter.operating_status === "full") return "#b45309";
  if (shelter.operating_status === "closed") return "#991b1b";
  return "#475569";
}

function updateShelterMarkers() {
  if (!leafletMap) return;
  Object.values(shelterMarkers).forEach(function (m) { leafletMap.removeLayer(m); });
  shelterMarkers = {};

  if (!state.layers.shelters) return;

  state.shelters.forEach(function (shelter) {
    var lat = Number(shelter.lat);
    var lon = Number(shelter.lon);
    if (!isValidCoord(lat, lon)) return;

    var color = shelterMarkerColor(shelter);
    var selected = state.selectedShelterId === shelter.id;
    var ring = selected ? "0 0 0 4px rgba(255,119,28,0.45), 0 3px 10px rgba(0,0,0,0.3)" : "0 2px 8px rgba(0,0,0,0.3)";

    var icon = L.divIcon({
      className: "",
      html: '<div title="' + escapeHtml(shelter.name) + '" style="width:30px;height:30px;border-radius:7px;background:' + color + ';border:2.5px solid #fff;box-shadow:' + ring + ';display:grid;place-items:center;color:#fff">' +
        '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M3 10.5L12 3l9 7.5"/><path d="M5 10v10h14V10"/><path d="M9 20v-6h6v6"/>' +
        '</svg></div>',
      iconSize: [30, 30],
      iconAnchor: [15, 15]
    });

    var distText = shelter.distance_km !== null && shelter.distance_km !== undefined
      ? escapeHtml(Number(shelter.distance_km).toFixed(2) + " km away")
      : "Distance unavailable";

    var capText = (shelter.capacity !== null && shelter.capacity !== undefined)
      ? (shelter.current_occupancy !== null && shelter.current_occupancy !== undefined
        ? escapeHtml(shelter.current_occupancy + " / " + shelter.capacity + " occupied")
        : escapeHtml("Capacity: " + shelter.capacity))
      : "Capacity: Not reported";

    var popupHtml =
      '<div class="shelter-popup">' +
        '<div class="shelter-popup-title"><strong>' + escapeHtml(shelter.name) + '</strong></div>' +
        '<div class="shelter-popup-meta">' + escapeHtml(formatShelterType(shelter.shelter_type)) + ' &bull; ' + distText + '</div>' +
        '<div class="shelter-popup-badges">' + shelterOperatingBadge(shelter.operating_status) + ' ' + shelterVerificationBadge(shelter) + '</div>' +
        (shelter.locality || shelter.address ? '<div class="shelter-popup-row">' + escapeHtml(shelter.address || shelter.locality) + '</div>' : '') +
        '<div class="shelter-popup-row">' + capText + '</div>' +
        (shelter.accessibility_notes ? '<div class="shelter-popup-row">Accessibility: ' + escapeHtml(shelter.accessibility_notes) + '</div>' : '') +
        (shelter.contact_phone ? '<div class="shelter-popup-row">Contact: ' + escapeHtml(shelter.contact_phone) + '</div>' : '') +
        '<div class="shelter-popup-source">Source: ' + escapeHtml(shelter.source || "Unknown") + '<br>Verified: ' + escapeHtml(formatShelterTimestamp(shelter.last_verified_at)) + '</div>' +
        '<div class="shelter-popup-actions">' +
          '<button type="button" class="button shelter-popup-btn" data-popup-directions="' + escapeHtml(shelter.id) + '">Directions</button>' +
        '</div>' +
      '</div>';

    var marker = L.marker([lat, lon], { icon: icon }).addTo(leafletMap);
    marker.bindPopup(popupHtml, { maxWidth: 280 });
    marker.on("popupopen", function () {
      var popupEl = marker.getPopup().getElement();
      if (!popupEl) return;
      var dirBtn = popupEl.querySelector("[data-popup-directions]");
      if (dirBtn) {
        dirBtn.addEventListener("click", function () {
          requestShelterDirections(this.getAttribute("data-popup-directions"));
        });
      }
    });
    shelterMarkers[shelter.id] = marker;
  });
}

function updateShelterRouteLayer() {
  if (!leafletMap) return;
  if (shelterRouteLayer) {
    leafletMap.removeLayer(shelterRouteLayer);
    shelterRouteLayer = null;
  }
  var r = state.shelterRoute;
  if (!r || r.status !== "ready" || !r.geometry || !Array.isArray(r.geometry.coordinates)) return;

  var latLngs = [];
  r.geometry.coordinates.forEach(function (pair) {
    if (Array.isArray(pair) && pair.length >= 2) {
      var lon = Number(pair[0]);
      var lat = Number(pair[1]);
      if (isValidCoord(lat, lon)) latLngs.push([lat, lon]);
    }
  });
  if (latLngs.length < 2) return;

  shelterRouteLayer = L.polyline(latLngs, {
    color: "#2563eb",
    weight: 5,
    opacity: 0.85
  }).addTo(leafletMap);
}

function focusShelterOnMap(shelterId, switchViewIfNeeded) {
  var shelter = state.shelters.find(function (s) { return s.id === shelterId; });
  if (!shelter) return;
  var lat = Number(shelter.lat);
  var lon = Number(shelter.lon);
  if (!isValidCoord(lat, lon)) {
    toast("Shelter has invalid coordinates", "warning");
    return;
  }
  state.selectedShelterId = shelter.id;
  if (!state.layers.shelters) {
    state.layers.shelters = true;
    saveState();
    qsa('[data-layer="shelters"]').forEach(function (el) {
      el.classList.add("active");
      el.setAttribute("aria-pressed", "true");
    });
  }

  if (state.view !== "map" && switchViewIfNeeded !== false) {
    state.pendingMapFocus = { type: "shelter", id: shelter.id };
    setView("map");
    return;
  }

  updateShelterMarkers();
  updateSheltersUI();
  if (leafletMap) {
    leafletMap.setView([lat, lon], 14);
    var marker = shelterMarkers[shelter.id];
    if (marker) marker.openPopup();
  }
  var escapedId = (typeof CSS !== "undefined" && typeof CSS.escape === "function")
    ? CSS.escape(shelter.id)
    : String(shelter.id).replace(/"/g, '\\"');
  var card = qs('[data-shelter-card="' + escapedId + '"]');
  if (card && card.scrollIntoView) {
    card.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

function findNearestShelter() {
  if (!state.shelters.length && !state.sheltersLoading) {
    refreshShelters(false).then(function () {
      if (state.shelters.length) focusShelterOnMap(state.shelters[0].id, true);
      else toast("No shelters found for the current filters", "warning");
    });
    return;
  }
  if (!state.shelters.length) {
    toast("No shelters available to select", "warning");
    return;
  }
  var nearest = state.shelters[0];
  focusShelterOnMap(nearest.id, true);
  toast("Nearest shelter: " + nearest.name + (nearest.distance_km !== null ? " (" + nearest.distance_km.toFixed(2) + " km)" : ""));
}

function buildExternalDirectionsUrls(origin, shelter) {
  var oLat = Number(origin.lat).toFixed(6);
  var oLon = Number(origin.lon).toFixed(6);
  var dLat = Number(shelter.lat).toFixed(6);
  var dLon = Number(shelter.lon).toFixed(6);
  return {
    osm: "https://www.openstreetmap.org/directions?engine=fossgis_osrm_car&route=" +
      encodeURIComponent(oLat + "," + oLon + ";" + dLat + "," + dLon),
    google: "https://www.google.com/maps/dir/?api=1&origin=" +
      encodeURIComponent(oLat + "," + oLon) + "&destination=" + encodeURIComponent(dLat + "," + dLon)
  };
}

function requestShelterDirections(shelterId) {
  var shelter = state.shelters.find(function (s) { return s.id === shelterId; });
  if (!shelter) return;
  var origin = getShelterOrigin();
  if (!isValidCoord(origin.lat, origin.lon) || !isValidCoord(Number(shelter.lat), Number(shelter.lon))) {
    toast("Invalid origin or shelter coordinates", "warning");
    return;
  }

  var links = buildExternalDirectionsUrls(origin, shelter);
  state.selectedShelterId = shelter.id;
  state.shelterRoute = {
    shelterId: shelter.id,
    shelterName: shelter.name,
    isDemo: Boolean(shelter.verification_status === "demo" || shelter.is_demo),
    status: "loading",
    originLabel: origin.label,
    originIsFallback: origin.isFallback,
    externalOsmUrl: links.osm,
    externalGoogleUrl: links.google
  };
  updateShelterMarkers();
  updateSheltersUI();

  apiPost("/api/routes/calculate", {
    origin: { lat: origin.lat, lon: origin.lon },
    destination: { lat: Number(shelter.lat), lon: Number(shelter.lon) }
  })
    .then(function (resp) {
      if (!resp || resp.source !== "osrm" || !Array.isArray(resp.routes) || !resp.routes.length) {
        throw new Error((resp && resp.error) || "Live routing service unavailable");
      }
      var chosen = resp.routes.find(function (r) { return r.id === resp.recommended_route_id; }) || resp.routes[0];
      if (!chosen || !chosen.geometry || !Array.isArray(chosen.geometry.coordinates)) {
        throw new Error("Route geometry was not returned by routing service");
      }
      state.shelterRoute = {
        shelterId: shelter.id,
        shelterName: shelter.name,
        isDemo: Boolean(shelter.verification_status === "demo" || shelter.is_demo),
        status: "ready",
        originLabel: origin.label,
        originIsFallback: origin.isFallback,
        distance_km: chosen.distance_km,
        duration_minutes: chosen.duration_minutes,
        risk_score: chosen.risk_score,
        risk_classification: chosen.risk_classification,
        reason: chosen.reason,
        geometry: chosen.geometry,
        routes: resp.routes,
        selectedRouteId: chosen.id,
        externalOsmUrl: links.osm,
        externalGoogleUrl: links.google
      };
      updateShelterRouteLayer();
      if (leafletMap && shelterRouteLayer) {
        try { leafletMap.fitBounds(shelterRouteLayer.getBounds(), { padding: [36, 36] }); } catch (e) {}
      }
      updateSheltersUI();
    })
    .catch(function (err) {
      state.shelterRoute = {
        shelterId: shelter.id,
        shelterName: shelter.name,
        isDemo: Boolean(shelter.verification_status === "demo" || shelter.is_demo),
        status: "error",
        originLabel: origin.label,
        originIsFallback: origin.isFallback,
        error: err && err.message ? err.message : "Routing failed",
        externalOsmUrl: links.osm,
        externalGoogleUrl: links.google
      };
      updateShelterRouteLayer();
      updateSheltersUI();
    });
}

function clearShelterRoute() {
  state.shelterRoute = null;
  updateShelterRouteLayer();
  updateSheltersUI();
}

function searchFallbackPlace(query) {
  var q = (query || "").trim();
  if (!q) {
    toast("Enter a place name to search", "warning");
    return;
  }
  toast("Searching fallback location...");
  fetch("https://nominatim.openstreetmap.org/search?format=json&q=" + encodeURIComponent(q) + "&limit=1")
    .then(function (r) {
      if (!r.ok) throw new Error("Geocoding failed");
      return r.json();
    })
    .then(function (results) {
      if (!Array.isArray(results) || !results.length) {
        toast("No matching place found", "warning");
        return;
      }
      var lat = parseFloat(results[0].lat);
      var lon = parseFloat(results[0].lon);
      if (!isValidCoord(lat, lon)) {
        toast("Invalid location coordinates returned", "warning");
        return;
      }
      var label = (results[0].display_name || q).split(",").slice(0, 2).join(", ");
      state.shelterCustomOrigin = { lat: lat, lon: lon, label: label };
      state.shelterOriginMode = "search";
      if (leafletMap) leafletMap.setView([lat, lon], 12);
      refreshShelters(true);
      refreshEnvironmentTelemetry(lat, lon, label);
    })
    .catch(function () {
      toast("Place search failed — check network or select a district fallback", "warning");
    });
}

function renderShelterLocationBanner(origin) {
  var notices = [];
  if (state.locationStatus === "unsupported") {
    notices.push({ cls: "shelter-alert-warning", text: "Geolocation is not supported by this browser. Select a district or search a place below." });
  } else if (state.locationStatus === "denied") {
    notices.push({ cls: "shelter-alert-warning", text: "Location permission denied. Enable browser location access or use a fallback location below." });
  } else if (state.locationStatus === "timeout") {
    notices.push({ cls: "shelter-alert-warning", text: "Location request timed out. Retry GPS or use a fallback location below." });
  } else if (state.locationStatus === "unavailable") {
    notices.push({ cls: "shelter-alert-warning", text: "Live location unavailable. Using fallback location." });
  } else if (state.locationStatus === "acquiring") {
    notices.push({ cls: "shelter-alert-info", text: "Requesting current GPS location from browser..." });
  }

  if (origin.isFallback) {
    notices.push({
      cls: "shelter-alert-fallback",
      text: "Using fallback location: " + origin.label + " (" + origin.lat.toFixed(4) + ", " + origin.lon.toFixed(4) + ")"
    });
  } else {
    notices.push({
      cls: "shelter-alert-live",
      text: "Using live GPS location (" + origin.lat.toFixed(4) + ", " + origin.lon.toFixed(4) + ")"
    });
  }

  if (state.sheltersError) {
    notices.push({
      cls: "shelter-alert-danger",
      text: state.sheltersError + " Showing offline demo placeholders (Demo data — not for navigation).",
      retry: true
    });
  }

  return notices.map(function (n) {
    return '<div class="shelter-status-banner ' + n.cls + '" role="status">' +
      '<span>' + escapeHtml(n.text) + '</span>' +
      (n.retry ? ' <button type="button" class="ghost-button shelter-btn-xs" data-shelter-action="refresh-shelters">Retry</button>' : '') +
      '</div>';
  }).join("");
}

function renderShelterRouteCard(context) {
  var r = state.shelterRoute;
  if (!r) return "";

  if (r.status === "loading") {
    return '<div class="shelter-route-card" aria-live="polite">' +
      '<strong>Calculating route to ' + escapeHtml(r.shelterName) + '...</strong>' +
      '<p>Requesting OSRM route and corridor risk assessment from ' + escapeHtml(r.originLabel) + '.</p>' +
    '</div>';
  }

  if (r.status === "error") {
    return '<div class="shelter-route-card shelter-route-card--error" aria-live="polite">' +
      '<div class="shelter-route-header">' +
        '<div><strong>Directions to ' + escapeHtml(r.shelterName) + '</strong>' +
        '<p class="shelter-route-sub">From ' + escapeHtml(r.originLabel) + (r.originIsFallback ? " (Fallback)" : "") + '</p></div>' +
        '<button type="button" class="ghost-button shelter-btn-xs" data-shelter-action="clear-route" aria-label="Close directions">Close</button>' +
      '</div>' +
      '<p class="shelter-route-error">Live routing unavailable (' + escapeHtml(r.error || "Service error") + '). Use an external maps app as fallback:</p>' +
      '<div class="action-row" style="margin-top:8px">' +
        '<a class="button shelter-btn-sm" href="' + escapeHtml(r.externalOsmUrl) + '" target="_blank" rel="noopener noreferrer">OpenStreetMap Directions</a>' +
        '<a class="ghost-button shelter-btn-sm" href="' + escapeHtml(r.externalGoogleUrl) + '" target="_blank" rel="noopener noreferrer">Google Maps Directions</a>' +
      '</div>' +
    '</div>';
  }

  var altSelectHtml = "";
  if (Array.isArray(r.routes) && r.routes.length > 1) {
    altSelectHtml = '<div class="shelter-route-alts">' +
      r.routes.map(function (alt) {
        var active = alt.id === r.selectedRouteId;
        return '<button type="button" class="chip ' + (active ? "active" : "") + '" data-shelter-route-id="' + escapeHtml(alt.id) + '">' +
          escapeHtml(alt.name || ("Route " + alt.id)) + ' (' + escapeHtml(String(alt.distance_km)) + ' km)</button>';
      }).join("") +
    '</div>';
  }

  return '<div class="shelter-route-card" aria-live="polite">' +
    '<div class="shelter-route-header">' +
      '<div>' +
        '<strong>Directions: ' + escapeHtml(r.shelterName) + '</strong>' +
        '<p class="shelter-route-sub">From ' + escapeHtml(r.originLabel) + (r.originIsFallback ? " (Fallback)" : "") + '</p>' +
      '</div>' +
      '<button type="button" class="ghost-button shelter-btn-xs" data-shelter-action="clear-route" aria-label="Clear route">Clear</button>' +
    '</div>' +
    (r.isDemo ? '<div class="shelter-demo-inline-warn">Demo destination — not for emergency navigation.</div>' : '') +
    '<div class="shelter-route-metrics">' +
      '<span><strong>' + escapeHtml(String(r.distance_km)) + ' km</strong> distance</span>' +
      '<span><strong>' + escapeHtml(String(r.duration_minutes)) + ' min</strong> drive</span>' +
      '<span>Risk: ' + riskBadge(r.risk_score || 0) + ' (' + escapeHtml(String(r.risk_score != null ? r.risk_score : "--")) + '/100)</span>' +
    '</div>' +
    (r.reason ? '<p class="shelter-route-reason">' + escapeHtml(r.reason) + '</p>' : '') +
    altSelectHtml +
    '<div class="action-row" style="margin-top:8px">' +
      (context === "emergency" ? '<button type="button" class="button shelter-btn-sm" data-shelter-action="show-route-map">Show Route on Map</button>' : '') +
      '<a class="ghost-button shelter-btn-sm" href="' + escapeHtml(r.externalOsmUrl) + '" target="_blank" rel="noopener noreferrer">Open in OSM</a>' +
      '<a class="ghost-button shelter-btn-sm" href="' + escapeHtml(r.externalGoogleUrl) + '" target="_blank" rel="noopener noreferrer">Google Maps</a>' +
    '</div>' +
  '</div>';
}

function renderShelterAdminPanel() {
  var editing = state.shelterAdminEditingId
    ? state.shelters.find(function (s) { return s.id === state.shelterAdminEditingId; }) || null
    : null;
  var origin = getShelterOrigin();
  var defLat = editing ? String(editing.lat) : (origin ? Number(origin.lat).toFixed(6) : "");
  var defLon = editing ? String(editing.lon) : (origin ? Number(origin.lon).toFixed(6) : "");

  var targetOptions = '<option value="">-- Create New Shelter --</option>' + state.shelters.map(function (s) {
    return '<option value="' + escapeHtml(s.id) + '"' + (editing && editing.id === s.id ? " selected" : "") + '>' +
      escapeHtml(s.name + " (" + s.id + ")") + '</option>';
  }).join("");

  var types = ["relief_camp", "school", "community_hall", "hospital", "stadium", "other"];
  var selectedType = (editing && editing.shelter_type) ? editing.shelter_type : "relief_camp";
  var typeOptions = types.map(function (t) {
    return '<option value="' + escapeHtml(t) + '"' + (t === selectedType ? " selected" : "") + '>' + escapeHtml(formatShelterType(t)) + '</option>';
  }).join("");

  var opStatuses = ["open", "full", "closed", "unknown"];
  var selectedOp = (editing && editing.operating_status) ? editing.operating_status : "open";
  var opOptions = opStatuses.map(function (st) {
    return '<option value="' + escapeHtml(st) + '"' + (st === selectedOp ? " selected" : "") + '>' + escapeHtml(st.charAt(0).toUpperCase() + st.slice(1)) + '</option>';
  }).join("");

  var verStatuses = ["verified", "unverified"];
  var selectedVer = (editing && editing.verification_status && editing.verification_status !== "demo")
    ? editing.verification_status
    : "verified";
  var verOptions = verStatuses.map(function (vs) {
    return '<option value="' + escapeHtml(vs) + '"' + (vs === selectedVer ? " selected" : "") + '>' + escapeHtml(vs.charAt(0).toUpperCase() + vs.slice(1)) + '</option>';
  }).join("");

  var msgHtml = state.shelterAdminMsg
    ? '<div class="shelter-admin-msg shelter-admin-msg--' + escapeHtml(state.shelterAdminMsg.type) + '" role="status">' +
        escapeHtml(state.shelterAdminMsg.text) +
      '</div>'
    : "";

  return '<details class="shelter-admin-box" id="shelterAdminBox"' + (state.shelterAdminOpen ? " open" : "") + '>' +
    '<summary class="shelter-admin-summary">Admin: Add or Update Shelter Location</summary>' +
    '<div class="shelter-admin-body">' +
      '<p class="shelter-admin-note">Authorized administrators only. Requires either <code>X-Admin-Key</code> (configured in <code>backend/.env</code>) or an authorized Firebase Admin sign-in.</p>' +
      msgHtml +
      '<form id="shelterAdminForm">' +
        '<div class="shelter-admin-grid">' +
          '<div class="form-group shelter-admin-full">' +
            '<label for="shelterAdminTarget">Action / Target Shelter</label>' +
            '<select id="shelterAdminTarget" name="target_id">' + targetOptions + '</select>' +
          '</div>' +
          '<div class="form-group shelter-admin-full">' +
            '<label for="shelterAdminKeyInput">Admin Key (X-Admin-Key)</label>' +
            '<input id="shelterAdminKeyInput" name="admin_key" type="password" value="' + escapeHtml(state.shelterAdminKey) + '" placeholder="Leave blank if signed in with Firebase Admin" autocomplete="off" />' +
          '</div>' +
          '<div class="form-group shelter-admin-full">' +
            '<label for="shelterAdminName">Shelter Name *</label>' +
            '<input id="shelterAdminName" name="name" type="text" required minlength="2" maxlength="200" value="' + escapeHtml(editing ? editing.name : "") + '" placeholder="e.g., District Relief Camp Alpha" />' +
          '</div>' +
          '<div class="form-group">' +
            '<label for="shelterAdminType">Shelter Type</label>' +
            '<select id="shelterAdminType" name="shelter_type">' + typeOptions + '</select>' +
          '</div>' +
          '<div class="form-group">' +
            '<label for="shelterAdminOpStatus">Operating Status</label>' +
            '<select id="shelterAdminOpStatus" name="operating_status">' + opOptions + '</select>' +
          '</div>' +
          '<div class="form-group">' +
            '<label for="shelterAdminLat">Latitude *</label>' +
            '<input id="shelterAdminLat" name="lat" type="number" step="any" min="-90" max="90" required value="' + escapeHtml(defLat) + '" />' +
          '</div>' +
          '<div class="form-group">' +
            '<label for="shelterAdminLon">Longitude *</label>' +
            '<input id="shelterAdminLon" name="lon" type="number" step="any" min="-180" max="180" required value="' + escapeHtml(defLon) + '" />' +
          '</div>' +
          '<div class="form-group shelter-admin-full">' +
            '<label for="shelterAdminAddress">Address / Street</label>' +
            '<input id="shelterAdminAddress" name="address" type="text" maxlength="300" value="' + escapeHtml(editing && editing.address ? editing.address : "") + '" placeholder="Road or landmark" />' +
          '</div>' +
          '<div class="form-group">' +
            '<label for="shelterAdminLocality">Locality / District</label>' +
            '<input id="shelterAdminLocality" name="locality" type="text" maxlength="200" value="' + escapeHtml(editing && editing.locality ? editing.locality : "") + '" placeholder="City, State" />' +
          '</div>' +
          '<div class="form-group">' +
            '<label for="shelterAdminVerification">Verification Status</label>' +
            '<select id="shelterAdminVerification" name="verification_status">' + verOptions + '</select>' +
          '</div>' +
          '<div class="form-group">' +
            '<label for="shelterAdminCapacity">Capacity (optional)</label>' +
            '<input id="shelterAdminCapacity" name="capacity" type="number" min="0" step="1" value="' + escapeHtml(editing && editing.capacity !== null && editing.capacity !== undefined ? String(editing.capacity) : "") + '" placeholder="Leave blank if unknown" />' +
          '</div>' +
          '<div class="form-group">' +
            '<label for="shelterAdminOccupancy">Current Occupancy (optional)</label>' +
            '<input id="shelterAdminOccupancy" name="current_occupancy" type="number" min="0" step="1" value="' + escapeHtml(editing && editing.current_occupancy !== null && editing.current_occupancy !== undefined ? String(editing.current_occupancy) : "") + '" placeholder="Leave blank if unknown" />' +
          '</div>' +
          '<div class="form-group">' +
            '<label for="shelterAdminContactName">Contact Name</label>' +
            '<input id="shelterAdminContactName" name="contact_name" type="text" maxlength="120" value="' + escapeHtml(editing && editing.contact_name ? editing.contact_name : "") + '" placeholder="e.g., DDMA Control Room" />' +
          '</div>' +
          '<div class="form-group">' +
            '<label for="shelterAdminContactPhone">Contact Phone</label>' +
            '<input id="shelterAdminContactPhone" name="contact_phone" type="text" maxlength="64" value="' + escapeHtml(editing && editing.contact_phone ? editing.contact_phone : "") + '" placeholder="+91-..." />' +
          '</div>' +
          '<div class="form-group shelter-admin-full">' +
            '<label for="shelterAdminSource">Data Source *</label>' +
            '<input id="shelterAdminSource" name="source" type="text" required maxlength="200" value="' + escapeHtml(editing && editing.source && !editing.is_demo ? editing.source : "") + '" placeholder="e.g., Mizoram SDMA / Aizawl DDMA" />' +
          '</div>' +
          '<div class="form-group shelter-admin-full">' +
            '<label for="shelterAdminAccessibility">Accessibility Notes</label>' +
            '<input id="shelterAdminAccessibility" name="accessibility_notes" type="text" maxlength="500" value="' + escapeHtml(editing && editing.accessibility_notes ? editing.accessibility_notes : "") + '" placeholder="Wheelchair ramp, generator, drinking water..." />' +
          '</div>' +
        '</div>' +
        '<div class="action-row" style="margin-top:10px">' +
          '<button type="submit" class="button shelter-btn-sm"' + (state.shelterAdminSubmitting ? " disabled" : "") + '>' +
            (state.shelterAdminSubmitting ? "Saving..." : (editing ? "Update Shelter" : "Add Shelter")) +
          '</button>' +
          '<button type="button" class="ghost-button shelter-btn-sm" data-shelter-action="admin-fill-origin">Use Current Coords</button>' +
        '</div>' +
      '</form>' +
    '</div>' +
  '</details>';
}

function renderSheltersSection(context) {
  var origin = getShelterOrigin();
  var districtOptions = Object.keys(districtCoordinates).map(function (d) {
    return '<option value="' + escapeHtml(d) + '"' + (d === state.district ? " selected" : "") + '>' + escapeHtml(d) + '</option>';
  }).join("");

  var listHtml = "";
  if (state.sheltersLoading && !state.shelters.length) {
    listHtml = '<div class="shelter-empty">Loading nearby shelters...</div>';
  } else if (!state.shelters.length) {
    listHtml = '<div class="shelter-empty">No shelters match the current location or filter criteria. Try increasing the radius or clearing filters.</div>';
  } else {
    listHtml = '<div class="shelter-list">' + state.shelters.map(function (s, idx) {
      var selected = state.selectedShelterId === s.id;
      var distLabel = (s.distance_km !== null && s.distance_km !== undefined)
        ? Number(s.distance_km).toFixed(2) + " km"
        : "Distance N/A";

      var capLabel = "Capacity: Not reported";
      if (s.capacity !== null && s.capacity !== undefined) {
        if (s.current_occupancy !== null && s.current_occupancy !== undefined) {
          var avail = s.available_capacity !== null && s.available_capacity !== undefined
            ? s.available_capacity
            : Math.max(0, Number(s.capacity) - Number(s.current_occupancy));
          capLabel = "Occupancy: " + s.current_occupancy + " / " + s.capacity + " (" + avail + " available)";
        } else {
          capLabel = "Capacity: " + s.capacity + " (occupancy not reported)";
        }
      } else if (s.current_occupancy !== null && s.current_occupancy !== undefined) {
        capLabel = "Current occupancy: " + s.current_occupancy + " (capacity not reported)";
      }

      var safeTel = sanitizePhoneHref(s.contact_phone);
      var contactHtml = s.contact_phone
        ? ('Contact: ' + (safeTel ? '<a class="shelter-tel-link" href="tel:' + escapeHtml(safeTel) + '">' + escapeHtml(s.contact_phone) + '</a>' : escapeHtml(s.contact_phone)) + (s.contact_name ? ' (' + escapeHtml(s.contact_name) + ')' : ''))
        : (s.contact_name ? 'Contact: ' + escapeHtml(s.contact_name) : 'Contact: Not reported');

      var addressLine = [s.address, s.locality].filter(Boolean).join(" — ");

      return '<article class="shelter-card ' + (selected ? "shelter-card--selected" : "") + '" data-shelter-card="' + escapeHtml(s.id) + '">' +
        '<div class="shelter-card-top">' +
          '<div>' +
            '<div class="shelter-card-title-row">' +
              '<h4>' + escapeHtml(s.name) + '</h4>' +
              (idx === 0 && s.distance_km !== null && s.distance_km !== undefined ? '<span class="shelter-nearest-tag">Closest</span>' : '') +
            '</div>' +
            '<div class="shelter-card-type">' + escapeHtml(formatShelterType(s.shelter_type)) + '</div>' +
          '</div>' +
          '<div class="shelter-distance-pill" aria-label="Distance">' + escapeHtml(distLabel) + '</div>' +
        '</div>' +
        '<div class="shelter-badges-row">' +
          shelterOperatingBadge(s.operating_status) +
          shelterVerificationBadge(s) +
        '</div>' +
        (addressLine ? '<p class="shelter-meta-line">' + escapeHtml(addressLine) + '</p>' : '') +
        '<p class="shelter-meta-line">' + escapeHtml(capLabel) + '</p>' +
        '<p class="shelter-meta-line">' + (s.accessibility_notes ? 'Accessibility: ' + escapeHtml(s.accessibility_notes) : 'Accessibility: Not reported') + '</p>' +
        '<p class="shelter-meta-line">' + contactHtml + '</p>' +
        '<p class="shelter-source-line">Source: ' + escapeHtml(s.source || "Unverified") + ' &bull; Last verified: ' + escapeHtml(formatShelterTimestamp(s.last_verified_at)) + '</p>' +
        '<div class="shelter-card-actions">' +
          '<button type="button" class="ghost-button shelter-btn-sm" data-shelter-focus="' + escapeHtml(s.id) + '">' + (context === "emergency" ? "View on Map" : "Center on Map") + '</button>' +
          '<button type="button" class="button shelter-btn-sm" data-shelter-directions="' + escapeHtml(s.id) + '">Directions</button>' +
        '</div>' +
      '</article>';
    }).join("") + '</div>';
  }

  return '<section class="panel shelters-panel" aria-label="Safe-Zone Shelters">' +
    '<div class="panel-header shelters-panel-header">' +
      '<div>' +
        '<p class="eyebrow">Emergency Shelters</p>' +
        '<h3>Safe-Zone Shelters (' + state.shelters.length + ')</h3>' +
      '</div>' +
      '<div class="action-row">' +
        '<button type="button" class="button shelter-btn-sm" data-shelter-action="find-nearest">Find Nearest</button>' +
        '<button type="button" class="ghost-button shelter-btn-sm" data-shelter-action="refresh-shelters">' + (state.sheltersLoading ? "Refreshing..." : "Refresh") + '</button>' +
      '</div>' +
    '</div>' +
    '<div class="panel-body">' +
      '<div class="shelter-disclaimer" role="note">' +
        '<strong>Safety Notice:</strong> ' + escapeHtml(state.sheltersDisclaimer) +
      '</div>' +
      '<p class="shelter-meta-line">Distance is straight-line distance, not driving distance.</p>' +
      (state.sheltersHasDemo
        ? '<div class="shelter-demo-banner" role="alert"><strong>Demo data — not for navigation:</strong> Placeholder shelter entries are shown for local demonstration only and are not verified or guaranteed open.</div>'
        : '') +
      renderShelterLocationBanner(origin) +
      '<div class="shelter-controls">' +
        '<div class="shelter-control-row">' +
          '<button type="button" class="ghost-button shelter-btn-sm" data-shelter-action="use-gps">Use My GPS</button>' +
          '<label class="sr-only" for="shelterDistrictSelect">Fallback district</label>' +
          '<select id="shelterDistrictSelect" class="shelter-select" aria-label="Fallback district location">' + districtOptions + '</select>' +
          '<button type="button" class="ghost-button shelter-btn-sm" data-shelter-action="use-district">Use District</button>' +
        '</div>' +
        '<div class="shelter-control-row">' +
          '<label class="sr-only" for="shelterPlaceInput">Search fallback place</label>' +
          '<input id="shelterPlaceInput" class="shelter-input" type="text" placeholder="Fallback city or locality..." aria-label="Search fallback place" />' +
          '<button type="button" class="ghost-button shelter-btn-sm" data-shelter-action="search-place">Set Place</button>' +
          '<label class="sr-only" for="shelterRadiusSelect">Distance radius filter</label>' +
          '<select id="shelterRadiusSelect" class="shelter-select" aria-label="Filter by radius">' +
            '<option value=""' + (state.shelterRadiusKm === "" ? " selected" : "") + '>All distances</option>' +
            '<option value="10"' + (state.shelterRadiusKm === "10" ? " selected" : "") + '>Within 10 km</option>' +
            '<option value="25"' + (state.shelterRadiusKm === "25" ? " selected" : "") + '>Within 25 km</option>' +
            '<option value="50"' + (state.shelterRadiusKm === "50" ? " selected" : "") + '>Within 50 km</option>' +
            '<option value="100"' + (state.shelterRadiusKm === "100" ? " selected" : "") + '>Within 100 km</option>' +
          '</select>' +
          '<label class="sr-only" for="shelterStatusSelect">Operating status filter</label>' +
          '<select id="shelterStatusSelect" class="shelter-select" aria-label="Filter by operating status">' +
            '<option value=""' + (state.shelterStatusFilter === "" ? " selected" : "") + '>All statuses</option>' +
            '<option value="open"' + (state.shelterStatusFilter === "open" ? " selected" : "") + '>Open</option>' +
            '<option value="full"' + (state.shelterStatusFilter === "full" ? " selected" : "") + '>Full</option>' +
            '<option value="closed"' + (state.shelterStatusFilter === "closed" ? " selected" : "") + '>Closed</option>' +
            '<option value="unknown"' + (state.shelterStatusFilter === "unknown" ? " selected" : "") + '>Unknown</option>' +
          '</select>' +
        '</div>' +
      '</div>' +
      renderShelterRouteCard(context) +
      listHtml +
      renderShelterAdminPanel() +
    '</div>' +
  '</section>';
}

function updateSheltersUI() {
  var mount = qs("#sheltersSectionMount");
  if (!mount) return;
  var ctx = state.view === "emergency" ? "emergency" : "map";
  mount.innerHTML = renderSheltersSection(ctx);
  attachShelterHandlers(mount);
}

function attachShelterHandlers(root) {
  qsa("[data-shelter-action]", root).forEach(function (btn) {
    btn.addEventListener("click", function () {
      var act = this.getAttribute("data-shelter-action");
      if (act === "find-nearest") {
        findNearestShelter();
      } else if (act === "refresh-shelters") {
        refreshShelters(true);
      } else if (act === "use-gps") {
        requestLocation(true);
      } else if (act === "use-district") {
        var sel = qs("#shelterDistrictSelect", root);
        if (sel && sel.value && districtCoordinates[sel.value]) {
          state.district = sel.value;
        }
        state.shelterOriginMode = "district";
        var dLoc = districtLocation();
        if (leafletMap) leafletMap.setView([dLoc.lat, dLoc.lon], 10);
        refreshShelters(true);
        refreshEnvironmentTelemetry(dLoc.lat, dLoc.lon, state.district);
      } else if (act === "search-place") {
        var inp = qs("#shelterPlaceInput", root);
        searchFallbackPlace(inp ? inp.value : "");
      } else if (act === "clear-route") {
        clearShelterRoute();
      } else if (act === "show-route-map") {
        state.pendingMapFocus = { type: "route" };
        setView("map");
      } else if (act === "admin-fill-origin") {
        var org = getShelterOrigin();
        var latEl = qs("#shelterAdminLat", root);
        var lonEl = qs("#shelterAdminLon", root);
        if (org && latEl && lonEl && isValidCoord(org.lat, org.lon)) {
          latEl.value = Number(org.lat).toFixed(6);
          lonEl.value = Number(org.lon).toFixed(6);
          toast("Coordinates filled from " + (org.label || "current origin"));
        }
      }
    });
  });

  var adminBox = qs("#shelterAdminBox", root);
  if (adminBox) {
    adminBox.addEventListener("toggle", function () {
      state.shelterAdminOpen = adminBox.open;
    });
  }

  var adminTarget = qs("#shelterAdminTarget", root);
  if (adminTarget) {
    adminTarget.addEventListener("change", function () {
      state.shelterAdminEditingId = this.value || "";
      state.shelterAdminMsg = null;
      state.shelterAdminOpen = true;
      updateSheltersUI();
    });
  }

  var adminKeyInput = qs("#shelterAdminKeyInput", root);
  if (adminKeyInput) {
    adminKeyInput.addEventListener("input", function () {
      state.shelterAdminKey = this.value;
    });
  }

  var adminForm = qs("#shelterAdminForm", root);
  if (adminForm) {
    adminForm.addEventListener("submit", function (e) {
      e.preventDefault();
      handleShelterAdminSubmit(this);
    });
  }

  var placeInput = qs("#shelterPlaceInput", root);
  if (placeInput) {
    placeInput.addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        e.preventDefault();
        searchFallbackPlace(this.value);
      }
    });
  }

  var radiusSel = qs("#shelterRadiusSelect", root);
  if (radiusSel) {
    radiusSel.addEventListener("change", function () {
      state.shelterRadiusKm = this.value;
      refreshShelters(false);
    });
  }

  var statusSel = qs("#shelterStatusSelect", root);
  if (statusSel) {
    statusSel.addEventListener("change", function () {
      state.shelterStatusFilter = this.value;
      refreshShelters(false);
    });
  }

  qsa("[data-shelter-focus]", root).forEach(function (btn) {
    btn.addEventListener("click", function () {
      focusShelterOnMap(this.getAttribute("data-shelter-focus"), true);
    });
  });

  qsa("[data-shelter-directions]", root).forEach(function (btn) {
    btn.addEventListener("click", function () {
      requestShelterDirections(this.getAttribute("data-shelter-directions"));
    });
  });

  qsa("[data-shelter-route-id]", root).forEach(function (btn) {
    btn.addEventListener("click", function () {
      var rid = this.getAttribute("data-shelter-route-id");
      if (!state.shelterRoute || !Array.isArray(state.shelterRoute.routes)) return;
      var chosen = state.shelterRoute.routes.find(function (r) { return r.id === rid; });
      if (!chosen || !chosen.geometry) return;
      state.shelterRoute.selectedRouteId = chosen.id;
      state.shelterRoute.distance_km = chosen.distance_km;
      state.shelterRoute.duration_minutes = chosen.duration_minutes;
      state.shelterRoute.risk_score = chosen.risk_score;
      state.shelterRoute.risk_classification = chosen.risk_classification;
      state.shelterRoute.reason = chosen.reason;
      state.shelterRoute.geometry = chosen.geometry;
      updateShelterRouteLayer();
      if (leafletMap && shelterRouteLayer) {
        try { leafletMap.fitBounds(shelterRouteLayer.getBounds(), { padding: [36, 36] }); } catch (e) {}
      }
      updateSheltersUI();
    });
  });
}

function _optText(fd, key, isPatch) {
  var val = String(fd.get(key) || "").trim();
  if (!val) return isPatch ? null : undefined;
  return val;
}

function _optInt(fd, key, isPatch) {
  var raw = String(fd.get(key) || "").trim();
  if (!raw) return isPatch ? null : undefined;
  var n = Number(raw);
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(key.replace("_", " ") + " must be a non-negative whole number.");
  }
  return n;
}

async function handleShelterAdminSubmit(form) {
  var fd = new FormData(form);
  var targetId = String(fd.get("target_id") || "").trim();
  var isPatch = Boolean(targetId);
  var adminKey = String(fd.get("admin_key") || "").trim();
  state.shelterAdminKey = adminKey;

  var name = String(fd.get("name") || "").trim();
  var source = String(fd.get("source") || "").trim();
  var lat = Number(fd.get("lat"));
  var lon = Number(fd.get("lon"));

  if (name.length < 2) {
    state.shelterAdminMsg = { type: "error", text: "Shelter name must be at least 2 characters." };
    updateSheltersUI();
    return;
  }
  if (!source) {
    state.shelterAdminMsg = { type: "error", text: "Please provide the official or verified data source." };
    updateSheltersUI();
    return;
  }
  if (!isValidCoord(lat, lon)) {
    state.shelterAdminMsg = { type: "error", text: "Please enter valid coordinates (lat -90..90, lon -180..180)." };
    updateSheltersUI();
    return;
  }

  var payload = {
    name: name,
    shelter_type: String(fd.get("shelter_type") || "other"),
    lat: lat,
    lon: lon,
    operating_status: String(fd.get("operating_status") || "unknown"),
    verification_status: String(fd.get("verification_status") || "verified"),
    source: source,
    last_verified_at: new Date().toISOString()
  };

  try {
    var cap = _optInt(fd, "capacity", isPatch);
    if (cap !== undefined) payload.capacity = cap;
    var occ = _optInt(fd, "current_occupancy", isPatch);
    if (occ !== undefined) payload.current_occupancy = occ;
  } catch (err) {
    state.shelterAdminMsg = { type: "error", text: err.message };
    updateSheltersUI();
    return;
  }

  ["address", "locality", "contact_name", "contact_phone", "accessibility_notes"].forEach(function (k) {
    var v = _optText(fd, k, isPatch);
    if (v !== undefined) payload[k] = v;
  });

  var headers = {};
  if (adminKey) headers["X-Admin-Key"] = adminKey;
  try {
    if (window.nerFirebase && typeof window.nerFirebase.getIdToken === "function") {
      var idToken = await window.nerFirebase.getIdToken();
      if (idToken) headers["Authorization"] = "Bearer " + idToken;
    }
  } catch (e) {}

  if (!headers["X-Admin-Key"] && !headers["Authorization"]) {
    state.shelterAdminMsg = {
      type: "error",
      text: "Enter X-Admin-Key or sign in with an authorized Firebase Admin account."
    };
    updateSheltersUI();
    return;
  }

  state.shelterAdminSubmitting = true;
  state.shelterAdminOpen = true;
  state.shelterAdminMsg = null;
  updateSheltersUI();

  try {
    var saved = isPatch
      ? await apiPatch("/api/shelters/" + encodeURIComponent(targetId), payload, headers)
      : await apiPost("/api/shelters", payload, headers);
    state.shelterAdminSubmitting = false;
    state.shelterAdminEditingId = "";
    state.selectedShelterId = saved.id;
    state.shelterAdminMsg = {
      type: "ok",
      text: (isPatch ? "Updated shelter: " : "Added shelter: ") + saved.name + " (" + saved.id + ")"
    };
    toast(state.shelterAdminMsg.text, "success");
    await refreshShelters(true);
    if (leafletMap && isValidCoord(Number(saved.lat), Number(saved.lon))) {
      leafletMap.setView([Number(saved.lat), Number(saved.lon)], 13);
    }
  } catch (err) {
    state.shelterAdminSubmitting = false;
    state.shelterAdminMsg = { type: "error", text: err.message || "Failed to save shelter record." };
    updateSheltersUI();
    toast(state.shelterAdminMsg.text, "danger");
  }
}

// ========== WEATHER DATA ==========
function refreshWeather(lat, lon, locationLabel) {
  return apiGet("/api/weather?lat=" + lat + "&lon=" + lon)
    .then(function (w) {
      if (w && (w.source === "open-meteo" || w.source === "demo")) {
        state.weather.source = w.source;
        state.weather.location = locationLabel || state.district;
        state.weather.temperature = Math.round(Number(w.temperature ?? state.weather.temperature));
        state.weather.humidity = Math.round(Number(w.humidity ?? state.weather.humidity));
        state.weather.rainfall = Math.round(Number(w.rainfall ?? state.weather.rainfall));
        state.weather.wind = Math.round(Number(w.wind_speed ?? w.wind ?? state.weather.wind));
        state.weather.rainProbability = Math.round(Number(w.precipitation_probability ?? state.weather.rainProbability));
        state.weather.warning = w.warning || state.weather.warning;
        state.weather.updatedAt = new Date().toISOString();
        if (Array.isArray(w.hourly) && w.hourly.length) {
          state.weather.hourly = w.hourly.map(function (h) {
            return { hour: String(h.hour).padStart(2, "0"), rain: Math.round(Number(h.rain || 0)) };
          });
        }
      }
      storage.set("ner:weather", state.weather);
    })
    .catch(function () {
      state.weather.source = "demo";
      storage.set("ner:weather", state.weather);
    });
}

function refreshEnvironmentTelemetry(lat, lon, locationLabel) {
  return Promise.all([
    refreshWeather(lat, lon, locationLabel),
    refreshFlood(lat, lon)
  ]).then(function () {
    var wHealth = qs("#healthWeather");
    if (wHealth) wHealth.textContent = state.weather.source === "open-meteo" ? "Live" : "Demo";
    runAIAnalysis();
    refreshUiAfterBackgroundFetch();
  });
}

// ========== GLOBAL DISASTERS (NASA EONET) ==========
function refreshGlobalEvents() {
  return fetch("https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=50&days=7")
    .then(function (r) { return r.json(); })
    .then(function (data) {
      var prevCount = state.globalEvents.length;
      state.globalEvents = (data.events || []).map(function (e) {
        var cat = (e.categories && e.categories[0]) || {};
        var geo = (e.geometry && e.geometry[0]) || {};
        var coords = geo.coordinates || [0, 0];
        return {
          id: e.id,
          title: e.title,
          category: cat.title || "Unknown",
          categoryIcon: getGlobalEventIcon(cat.title),
          date: e.geometry && e.geometry[0] ? e.geometry[0].date : "",
          lon: coords[0],
          lat: coords[1],
          source: e.sources && e.sources[0] ? e.sources[0].url : "",
          description: e.description || ""
        };
      });
      if (prevCount === 0 && state.globalEvents.length > 0) {
        state.globalEvents.slice(0, 3).forEach(function (e) {
          addNotification(
            "Global: " + e.title,
            e.category + " — " + (e.date ? new Date(e.date).toLocaleString() : "Recent"),
            e.category === "Earthquakes" || e.category === "Volcanoes" ? "critical" : "high",
            "NASA EONET"
          );
        });
      }
      return state.globalEvents;
    })
    .catch(function () {
      state.globalEvents = [];
      return [];
    });
}

function getGlobalEventIcon(category) {
  var icons = {
    "Wildfires": "\uD83D\uDD25",
    "Severe Storms": "\uD83C\uDF29\uFE0F",
    "Floods": "\uD83C\uDF0A",
    "Earthquakes": "\uD83C\uDF0D",
    "Volcanoes": "\uD83C\uDF0B",
    "Sea and Lake Ice": "\u2744\uFE0F",
    "Drought": "\u2600\uFE0F",
    "Dust and Haze": "\uD83C\uDF2B\uFE0F",
    "Landslides": "\uD83C\uDFD4\uFE0F",
    "Manmade": "\uD83D\uDD25",
    "Water Color": "\uD83D\uDCA7",
    "Snow": "\u2744\uFE0F",
    "Temperature Extremes": "\uD83C\uDF21\uFE0F"
  };
  return icons[category] || "\u26A0\uFE0F";
}

function renderGlobalView() {
  var events = state.globalEvents;
  if (!events.length) {
    return '<div class="section-header"><div><h2>Global Disaster Monitor</h2><p style="color:var(--muted);font-size:0.85rem">Real-time natural events worldwide via NASA EONET</p></div>' +
      '<button class="ghost-button" type="button" data-action="refresh-global">Refresh</button></div>' +
      '<div class="panel" style="padding:60px;text-align:center;margin-top:20px"><p style="color:var(--muted)">No active global disasters found. Monitoring worldwide natural events...</p></div>';
  }

  var byCategory = {};
  events.forEach(function (e) {
    if (!byCategory[e.category]) byCategory[e.category] = [];
    byCategory[e.category].push(e);
  });

  var categoryCards = Object.keys(byCategory).map(function (cat) {
    var items = byCategory[cat];
    var icon = items[0].categoryIcon;
    var itemsHtml = items.slice(0, 4).map(function (e) {
      var timeStr = e.date ? new Date(e.date).toLocaleDateString() + " " + new Date(e.date).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "Unknown";
      return '<div class="road-item" style="cursor:pointer" onclick="panToGlobalEvent(' + e.lat + ',' + e.lon + ')">' +
        '<div class="road-item-header"><h4>' + escapeHtml(e.title) + '</h4></div>' +
        '<p>' + timeStr + (e.description ? ' — ' + escapeHtml(e.description.substring(0, 80)) : '') + '</p></div>';
    }).join("");
    if (items.length > 4) {
      itemsHtml += '<p style="color:var(--muted);font-size:0.78rem;padding:8px">' + (items.length - 4) + ' more...</p>';
    }

    return '<div class="panel"><div class="panel-header"><div><p class="eyebrow">' + escapeHtml(cat) + '</p><h3>' + icon + ' ' + items.length + ' Event' + (items.length !== 1 ? 's' : '') + '</h3></div></div>' +
      '<div class="panel-body"><div class="road-list">' + itemsHtml + '</div></div></div>';
  }).join("");

  return '<div class="section-header"><div><h2>Global Disaster Monitor</h2><p style="color:var(--muted);font-size:0.85rem">' + events.length + ' active events worldwide — NASA EONET</p></div>' +
    '<button class="ghost-button" type="button" data-action="refresh-global">Refresh</button></div>' +
    '<div class="grid-2" style="margin-top:16px">' + categoryCards + '</div>';
}

function panToGlobalEvent(lat, lon) {
  setView("map");
  setTimeout(function () {
    if (leafletMap) {
      leafletMap.setView([lat, lon], 6);
    }
  }, 300);
}

// ========== FLOOD DATA ==========
function refreshFlood(lat, lon) {
  return apiGet("/api/flood?lat=" + lat + "&lon=" + lon)
    .then(function (f) {
      if (f && f.source) {
        state.weather.floodSource = f.source;
      }
      if (f && (f.source === "open-meteo-flood" || f.risk_score !== undefined)) {
        state.weather.floodIndex = Math.round(Number(f.risk_score ?? state.weather.floodIndex));
      }
      storage.set("ner:weather", state.weather);
    })
    .catch(function () { });
}

// ========== INCIDENTS ==========
function refreshIncidents() {
  return apiGet("/api/incidents")
    .then(function (data) {
      state.incidents = (data.items || []).map(function (i) { return Object.assign({}, i); });
    })
    .catch(function () { });
}

// ========== FIELD REPORTS ==========
function handleReportSubmit(e) {
  e.preventDefault();
  var form = e.currentTarget;
  var formData = new FormData(form);
  var locationStr = formData.get("location") || "23.72710, 92.71760";
  var parts = locationStr.split(",").map(Number);
  var lat = parts[0] || 23.7271;
  var lon = parts[1] || 92.7176;
  var item = {
    type: formData.get("type"),
    severity: formData.get("severity"),
    description: formData.get("description"),
    lat: lat,
    lon: lon,
    location: { lat: lat, lon: lon },
    district: state.district
  };

  if (state.offline) {
    state.queuedReports.unshift(Object.assign({}, item, { location: lat + ", " + lon, createdAt: new Date().toLocaleTimeString() }));
    storage.set("ner:queuedReports", state.queuedReports);
    toast("Saved locally (offline mode)", "warning");
    form.reset();
    render();
    return;
  }

  apiPost("/api/reports", item)
    .then(function (resp) {
      state.incidents.unshift(Object.assign({}, item, {
        id: resp.id,
        status: "REPORTED",
        risk_score: resp.risk ? resp.risk.score : 0,
        created_at: resp.created_at
      }));
      addNotification(
        "Report: " + item.type,
        item.severity + ". Risk: " + (resp.risk ? resp.risk.classification : "analyzing"),
        item.severity ? item.severity.toLowerCase() : "moderate",
        "Citizen Report"
      );
      toast("Report submitted. Risk: " + (resp.risk ? resp.risk.classification : "analyzing"));
      form.reset();
      render();
    })
    .catch(function (err) {
      state.queuedReports.unshift(Object.assign({}, item, { location: lat + ", " + lon, createdAt: new Date().toLocaleTimeString() }));
      storage.set("ner:queuedReports", state.queuedReports);
      toast("Saved locally: " + err.message, "warning");
      form.reset();
      render();
    });
}

function syncReports() {
  if (!state.queuedReports.length) { toast("Nothing to sync"); return; }
  var synced = 0;
  var total = state.queuedReports.length;

  function syncNext() {
    if (synced >= total) {
      state.queuedReports = [];
      state.offline = false;
      storage.set("ner:queuedReports", []);
      toast(synced + " of " + total + " synced");
      render();
      return;
    }
    var item = state.queuedReports[synced];
    var parts = (item.location || "23.7271, 92.7176").split(",").map(Number);
    var payload = Object.assign({}, item, { location: { lat: parts[0], lon: parts[1] } });

    apiPost("/api/reports", payload)
      .then(function () { synced++; syncNext(); })
      .catch(function () { synced++; syncNext(); });
  }
  syncNext();
}

function fillLocationFromGPS() {
  var input = qs('input[name="location"]');
  if (!input) return;
  if (state.userLocation) {
    input.value = state.userLocation.lat.toFixed(5) + ", " + state.userLocation.lon.toFixed(5);
    toast("GPS location set");
  } else if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(
      function (p) {
        input.value = p.coords.latitude.toFixed(5) + ", " + p.coords.longitude.toFixed(5);
        toast("GPS location set");
      },
      function () { input.value = "23.72710, 92.71760"; toast("Using default location", "warning"); },
      { timeout: 5000 }
    );
  } else {
    input.value = "23.72710, 92.71760";
    toast("Geolocation not available", "warning");
  }
}

function broadcastAlert() {
  var score = computeRisk();
  var classification = classifyRisk(score);
  apiPost("/api/alerts/broadcast", {
    title: "NER Alert Broadcast",
    message: "Risk: " + riskLabel(score) + " (" + score + "/100). " + (state.lastAIAnalysis ? state.lastAIAnalysis.recommendation : ""),
    severity: classification.toUpperCase()
  })
    .then(function (resp) {
      addNotification("Alert Broadcast", "Risk " + riskLabel(score) + " broadcast.", classification, "System");
      toast(resp.sent ? "Sent to " + resp.sent + " recipients" : "Alert broadcast sent");
    })
    .catch(function (err) {
      toast("Broadcast failed: " + err.message, "warning");
    });
}

// ========== WEBSOCKET ==========
function connectWebSocket() {
  if (ws && ws.readyState === WebSocket.OPEN) return;
  var wsUrl = appConfig.apiBaseUrl.replace("http", "ws") + "/ws";
  try {
    ws = new WebSocket(wsUrl);
    ws.onopen = function () {
      console.log("WebSocket connected");
      updateSidebarHealth(true);
    };
    ws.onmessage = function (event) {
      try {
        var msg = JSON.parse(event.data);
        if (msg.type === "incident_created") {
          var inc = msg.data;
          state.incidents.unshift(inc);
          addNotification("Incident: " + (inc.type || inc.id), inc.description || "New incident reported", inc.severity || "medium", "Citizen Report");
          toast("New incident: " + (inc.type || inc.id));
          if (leafletMap) updateMapMarkers();
          refreshUiAfterBackgroundFetch();
        } else if (msg.type === "incident_updated") {
          var upd = msg.data;
          var idx = state.incidents.findIndex(function (i) { return i.id === upd.id; });
          if (idx >= 0) state.incidents[idx] = Object.assign({}, state.incidents[idx], upd);
          else state.incidents.unshift(upd);
          addNotification("Incident Updated", upd.type + " status: " + upd.status, upd.severity || "moderate", "System");
          if (leafletMap) updateMapMarkers();
          refreshUiAfterBackgroundFetch();
        } else if (msg.type === "alert") {
          var alertData = msg.data;
          addNotification("Alert: " + alertData.title, alertData.message, alertData.severity || "high", "System");
          toast("ALERT: " + alertData.title, "danger");
          refreshUiAfterBackgroundFetch();
        } else if (msg.type === "weather_update") {
          var wData = msg.data;
          if (wData.temperature !== undefined) state.weather.temperature = Math.round(Number(wData.temperature));
          if (wData.rainfall !== undefined) state.weather.rainfall = Math.round(Number(wData.rainfall));
          if (wData.wind !== undefined) state.weather.wind = Math.round(Number(wData.wind));
          if (wData.humidity !== undefined) state.weather.humidity = Math.round(Number(wData.humidity));
          refreshUiAfterBackgroundFetch();
        } else if (msg.type === "shelter_created" || msg.type === "shelter_updated") {
          refreshShelters(false);
        }
      } catch (e) { }
    };
    ws.onclose = function () {
      console.log("WebSocket disconnected");
      updateSidebarHealth(false);
      wsReconnectTimer = setTimeout(connectWebSocket, 5000);
    };
    ws.onerror = function () { };
  } catch (e) { }
}

function updateSidebarHealth(connected) {
  var wsHealth = qs("#healthWs");
  if (wsHealth) {
    wsHealth.textContent = connected ? "Connected" : "Disconnected";
    var dot = wsHealth.previousElementSibling;
    if (dot && dot.classList.contains("sidebar-health-dot")) {
      dot.className = "sidebar-health-dot " + (connected ? "healthy" : "");
    }
  }
}

// ========== REFRESH ALL DATA ==========
function refreshUiAfterBackgroundFetch() {
  if ((state.view === "map" || state.view === "dashboard") && leafletMap && qs("#dashboardMap")) {
    renderKpis();
    updateAlertBadge();
    updateMapMarkers();
    updateSheltersUI();
  } else {
    render();
  }
}

function refreshAllData() {
  var origin = getShelterOrigin();
  var loc = { lat: origin.lat, lon: origin.lon };

  apiGet("/api/health")
    .then(function (health) {
      state.backendOnline = true;
      var apiHealth = qs("#healthApi");
      if (apiHealth) { apiHealth.textContent = "Online"; }
    })
    .catch(function () {
      state.backendOnline = false;
      var apiHealth = qs("#healthApi");
      if (apiHealth) { apiHealth.textContent = "Offline"; }
    });

  refreshEnvironmentTelemetry(loc.lat, loc.lon, origin.label);

  apiGet("/api/satellite/latest?lat=" + loc.lat + "&lon=" + loc.lon + "&days=30")
    .then(function (sat) {
      var satHealth = qs("#healthSat");
      if (satHealth) {
        var isLive = sat.source === "sentinel-hub-catalog";
        satHealth.textContent = isLive ? "Synced" : "Demo";
        satHealth.classList.toggle("warning", !isLive);
        satHealth.classList.remove("error");
        var dot = satHealth.previousElementSibling;
        if (dot && dot.classList.contains("sidebar-health-dot")) dot.className = "sidebar-health-dot " + (isLive ? "healthy" : "warning");
      }
    })
    .catch(function () {
      var satHealth = qs("#healthSat");
      if (satHealth) {
        satHealth.textContent = "Unavailable";
        satHealth.classList.remove("warning");
        satHealth.classList.add("error");
        var dot = satHealth.previousElementSibling;
        if (dot && dot.classList.contains("sidebar-health-dot")) dot.className = "sidebar-health-dot error";
      }
    });

  refreshIncidents().then(function () {
    runAIAnalysis();
    refreshUiAfterBackgroundFetch();
  });

  refreshShelters(false);

  refreshGlobalEvents().then(function (events) {
    if (events.length) {
      refreshUiAfterBackgroundFetch();
    }
  });
}

// ========== AI RISK ANALYSIS ENGINE ==========
function runAIAnalysis() {
  var score = computeRisk();
  var classification = classifyRisk(score);
  var prev = state.previousRiskScore;
  var rising = score > prev + 5;
  var falling = score < prev - 5;

  var factors = riskFactors();
  var topFactors = factors.slice().sort(function (a, b) { return b.value - a.value; }).slice(0, 3);

  var recommendation = "";
  if (classification === "critical") {
    recommendation = "EVACUATE immediately. Severe flood/landslide risk. Avoid all travel in affected areas.";
  } else if (classification === "high") {
    recommendation = "Avoid non-essential travel. Monitor weather closely. Prepare emergency kit.";
  } else if (classification === "elevated") {
    recommendation = "Travel with caution. Check road conditions before departing. Stay informed.";
  } else if (classification === "moderate") {
    recommendation = "Normal activity with awareness. Keep emergency contacts handy.";
  } else {
    recommendation = "Conditions favorable. Standard precautions apply.";
  }

  var analysis = {
    score: score,
    classification: classification,
    rising: rising,
    falling: falling,
    timestamp: new Date().toISOString(),
    topFactors: topFactors.map(function (f) { return f.label + ": " + f.value + "/100"; }),
    recommendation: recommendation,
    weatherSummary: state.weather.temperature + "C, " + state.weather.rainfall + "mm rain, " + state.weather.wind + "km/h wind",
    floodSummary: "Flood index: " + state.weather.floodIndex + "/100"
  };

  state.lastAIAnalysis = analysis;
  state.previousRiskScore = score;

  if (rising && score >= state.thresholds.elevated) {
    addNotification("Risk Rising: " + riskLabel(score), "AI detected increasing risk (" + prev + " -> " + score + "). " + recommendation, classification === "critical" ? "critical" : "high", "AI Engine");
    toast("ALERT: Risk rising to " + riskLabel(score) + "!", "danger");
  }

  if (classification === "critical" && prev < state.thresholds.critical) {
    addNotification("CRITICAL: Immediate Danger", "Disaster risk score reached CRITICAL (" + score + "/100). " + recommendation, "critical", "AI Engine");
    toast("CRITICAL ALERT: Immediate danger!", "danger");
  }

  if (falling && prev >= state.thresholds.high && score < state.thresholds.high) {
    addNotification("Risk Decreasing", "Risk dropped from " + riskLabel(prev) + " to " + riskLabel(score) + ".", "moderate", "AI Engine");
  }

  var w = state.weather;
  if (w.rainfall > state.thresholds.rainfall && w.floodIndex > state.thresholds.flood) {
    var key = "heavy_rain_flood";
    if (!state.notifications.some(function (n) { return n._key === key && Date.now() - new Date(n.time).getTime() < 3600000; })) {
      var notif = addNotification("Heavy Rain + High Flood Risk", "Rainfall " + w.rainfall + "mm + flood index " + w.floodIndex + ". Flash flood possible.", "high", "Weather AI");
      notif._key = key;
    }
  }

  if (w.wind > 50) {
    var windKey = "high_wind";
    if (!state.notifications.some(function (n) { return n._key === windKey && Date.now() - new Date(n.time).getTime() < 3600000; })) {
      var windNotif = addNotification("High Wind Warning", "Wind " + w.wind + " km/h. Structural damage risk.", "high", "Weather AI");
      windNotif._key = windKey;
    }
  }
}

// ========== AUTO REFRESH ==========
function startAutoRefresh() {
  if (state.autoRefreshTimer) clearInterval(state.autoRefreshTimer);
  state.autoRefreshTimer = setInterval(function () {
    if (!state.offline && state.user) {
      refreshAllData();
    }
  }, 300000);
}

// ========== GLOBAL SEARCH ==========
function handleGlobalSearch(query) {
  if (!query || query.length < 2) return;
  var q = query.toLowerCase();

  var matchedIncidents = state.incidents.filter(function (i) {
    return (i.type && i.type.toLowerCase().indexOf(q) !== -1) ||
      (i.description && i.description.toLowerCase().indexOf(q) !== -1) ||
      (i.severity && i.severity.toLowerCase().indexOf(q) !== -1);
  });

  var matchedDistricts = Object.keys(districtCoordinates).filter(function (d) {
    return d.toLowerCase().indexOf(q) !== -1;
  });

  if (matchedIncidents.length > 0) {
    toast("Found " + matchedIncidents.length + " incident(s)");
  } else if (matchedDistricts.length > 0) {
    state.district = matchedDistricts[0];
    var loc = districtCoordinates[matchedDistricts[0]];
    if (leafletMap && loc) leafletMap.setView([loc.lat, loc.lon], 10);
    toast("Navigating to " + matchedDistricts[0]);
  } else {
    toast("No results for: " + query, "warning");
  }
}

// ========== LANDING PAGE CANVAS ==========
function initDisasterCanvas() {
  var canvas = qs("#disasterCanvas");
  if (!canvas) return;
  var ctx = canvas.getContext("2d");
  var W, H;

  function resize() {
    W = canvas.width = canvas.offsetWidth;
    H = canvas.height = canvas.offsetHeight;
  }

  resize();
  window.addEventListener("resize", resize);

  var raindrops = [];
  var clouds = [];
  var particles = [];

  for (var i = 0; i < 120; i++) {
    raindrops.push({
      x: Math.random() * 2000,
      y: Math.random() * 1200,
      len: 10 + Math.random() * 20,
      speed: 4 + Math.random() * 6,
      opacity: 0.15 + Math.random() * 0.35
    });
  }

  for (var i = 0; i < 6; i++) {
    clouds.push({
      x: Math.random() * 2000,
      y: 30 + Math.random() * 120,
      w: 100 + Math.random() * 200,
      h: 40 + Math.random() * 40,
      speed: 0.2 + Math.random() * 0.3,
      opacity: 0.3 + Math.random() * 0.4
    });
  }

  for (var i = 0; i < 40; i++) {
    particles.push({
      x: Math.random() * 2000,
      y: Math.random() * 1200,
      vx: (Math.random() - 0.5) * 1.5,
      vy: (Math.random() - 0.5) * 1.5,
      r: 1 + Math.random() * 2,
      opacity: 0.2 + Math.random() * 0.5,
      color: Math.random() > 0.7 ? "rgba(255,119,28," : Math.random() > 0.5 ? "rgba(74,144,217," : "rgba(46,139,87,"
    });
  }

  var lightningBolts = [];
  var lastLightning = 0;
  var flashOpacity = 0;

  function drawCloud(c) {
    ctx.beginPath();
    ctx.fillStyle = "rgba(180,190,210," + c.opacity + ")";
    ctx.ellipse(c.x, c.y, c.w / 2, c.h / 2, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(c.x - c.w * 0.25, c.y + 5, c.w * 0.3, c.h * 0.4, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(c.x + c.w * 0.25, c.y + 3, c.w * 0.35, c.h * 0.35, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawLightning(x1, y1, x2, y2, depth) {
    if (depth <= 0) return;
    var midX = (x1 + x2) / 2 + (Math.random() - 0.5) * 60;
    var midY = (y1 + y2) / 2 + (Math.random() - 0.5) * 20;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(midX, midY);
    ctx.lineTo(x2, y2);
    ctx.strokeStyle = "rgba(255,255,200," + (0.6 + depth * 0.1) + ")";
    ctx.lineWidth = depth * 0.8;
    ctx.stroke();
    if (Math.random() > 0.5) drawLightning(midX, midY, midX + (Math.random() - 0.5) * 80, midY + 40 + Math.random() * 60, depth - 1);
    if (Math.random() > 0.6) drawLightning(midX, midY, midX + (Math.random() - 0.5) * 60, midY + 30 + Math.random() * 50, depth - 1);
  }

  function drawWave(t) {
    for (var w = 0; w < 3; w++) {
      ctx.beginPath();
      var baseY = H * 0.75 + w * 18;
      ctx.moveTo(0, baseY);
      for (var x = 0; x <= W; x += 4) {
        var y = baseY + Math.sin(x * 0.008 + t * 0.001 + w * 1.2) * (12 + w * 6) + Math.sin(x * 0.003 + t * 0.0005) * 8;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(W, H);
      ctx.lineTo(0, H);
      ctx.closePath();
      var alpha = 0.08 + w * 0.04;
      ctx.fillStyle = "rgba(74,144,217," + alpha + ")";
      ctx.fill();
    }
  }

  function frame(t) {
    ctx.clearRect(0, 0, W, H);

    var grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, "#1a1a2e");
    grad.addColorStop(0.5, "#16213e");
    grad.addColorStop(1, "#0f3460");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    particles.forEach(function (p) {
      p.x += p.vx;
      p.y += p.vy;
      if (p.x < 0) p.x = W;
      if (p.x > W) p.x = 0;
      if (p.y < 0) p.y = H;
      if (p.y > H) p.y = 0;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.globalAlpha = p.opacity;
      ctx.fillStyle = p.color + p.opacity + ")";
      ctx.fill();
      ctx.globalAlpha = 1;
    });

    clouds.forEach(function (c) {
      c.x += c.speed;
      if (c.x > W + 200) c.x = -200;
      drawCloud(c);
    });

    ctx.strokeStyle = "rgba(180,200,230,0.4)";
    ctx.lineWidth = 1;
    raindrops.forEach(function (r) {
      ctx.globalAlpha = r.opacity;
      ctx.beginPath();
      ctx.moveTo(r.x, r.y);
      ctx.lineTo(r.x - 2, r.y + r.len);
      ctx.stroke();
      r.y += r.speed;
      r.x -= 0.5;
      if (r.y > H) { r.y = -r.len; r.x = Math.random() * (W + 200); }
    });
    ctx.globalAlpha = 1;

    if (t - lastLightning > 4000 + Math.random() * 8000) {
      lastLightning = t;
      var lx = W * 0.3 + Math.random() * W * 0.4;
      lightningBolts.push({
        x: lx,
        y: 0,
        endX: lx + (Math.random() - 0.5) * 100,
        endY: H * 0.5 + Math.random() * H * 0.3,
        depth: 4 + Math.floor(Math.random() * 2),
        born: t
      });
      flashOpacity = 0.15;
    }
    lightningBolts.forEach(function (b) {
      drawLightning(b.x, b.y, b.endX, b.endY, b.depth);
    });
    lightningBolts = lightningBolts.filter(function (b) { return t - b.born < 200; });

    if (flashOpacity > 0) {
      ctx.fillStyle = "rgba(255,255,255," + flashOpacity + ")";
      ctx.fillRect(0, 0, W, H);
      flashOpacity -= 0.005;
    }

    drawWave(t);

    ctx.beginPath();
    ctx.moveTo(0, H * 0.65);
    ctx.lineTo(W * 0.15, H * 0.4);
    ctx.lineTo(W * 0.3, H * 0.55);
    ctx.lineTo(W * 0.45, H * 0.35);
    ctx.lineTo(W * 0.6, H * 0.5);
    ctx.lineTo(W * 0.75, H * 0.38);
    ctx.lineTo(W * 0.9, H * 0.52);
    ctx.lineTo(W, H * 0.45);
    ctx.lineTo(W, H * 0.7);
    ctx.lineTo(0, H * 0.7);
    ctx.closePath();
    ctx.fillStyle = "rgba(15,20,35,0.5)";
    ctx.fill();

    var pulseR = 30 + Math.sin(t * 0.002) * 15;
    ctx.beginPath();
    ctx.arc(W * 0.5, H * 0.45, pulseR, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(255,119,28,0.3)";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(W * 0.5, H * 0.45, pulseR + 20, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(255,119,28,0.15)";
    ctx.stroke();

    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

// ========== COUNTER ANIMATION ==========
function initCounterAnimation() {
  window.addEventListener("scroll", function () {
    qsa(".lp-stat-num[data-target]").forEach(function (el) {
      if (el.dataset.animated) return;
      var rect = el.getBoundingClientRect();
      if (rect.top > window.innerHeight || rect.bottom < 0) return;
      el.dataset.animated = "1";
      var target = parseInt(el.dataset.target, 10);
      var start = 0;
      var duration = 1200;
      var startTime = null;
      function step(ts) {
        if (!startTime) startTime = ts;
        var p = Math.min((ts - startTime) / duration, 1);
        var eased = 1 - Math.pow(1 - p, 3);
        el.textContent = Math.floor(eased * target);
        if (p < 1) requestAnimationFrame(step);
        else el.textContent = target;
      }
      requestAnimationFrame(step);
    });
  }, { passive: true });
}

// ========== INIT ==========
function init() {
  window.addEventListener("ner:auth", function (e) {
    var fbUser = e.detail && e.detail.user;
    if (fbUser) {
      var user = {
        uid: fbUser.uid,
        email: fbUser.email,
        name: fbUser.name || fbUser.displayName || fbUser.email,
        role: "district_officer",
        district: "Aizawl",
        photoURL: fbUser.photoURL || ""
      };
      onSignInSuccess(user);
    }
  });

  window.addEventListener("ner:toast", function (e) {
    if (e.detail && e.detail.message) toast(e.detail.message);
  });

  initDisasterCanvas();
  initCounterAnimation();

  var googleBtn = qs("#googleLoginBtn");
  if (googleBtn) {
    googleBtn.addEventListener("click", function () {
      handleGoogleSignIn();
    });
  }

  var signInBackLink = qs(".signin-back-home");
  if (signInBackLink) {
    signInBackLink.addEventListener("click", function (e) {
      e.preventDefault();
      showLanding();
    });
  }

  var topbarLogout = qs("#topbarLogoutBtn");
  if (topbarLogout) {
    topbarLogout.addEventListener("click", function () {
      handleLogout();
    });
  }

  var topbarSearch = qs("#topbarSearch");
  if (topbarSearch) {
    topbarSearch.addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        e.preventDefault();
        handleGlobalSearch(this.value);
      }
    });
  }

  var topbarEnableAlerts = qs("#topbarEnableAlerts");
  if (topbarEnableAlerts) {
    topbarEnableAlerts.addEventListener("click", function () {
      if ("Notification" in window) {
        Notification.requestPermission().then(function (perm) {
          if (perm === "granted") {
            toast("Browser notifications enabled");
          } else {
            toast("Notifications permission denied", "warning");
          }
        });
      }
    });
  }

  attachNavHandlers();

  window.addEventListener("hashchange", function () {
    var n = (location.hash || "#dashboard").replace("#", "");
    if (n && n !== state.view && viewTitles[n]) {
      setView(n);
    }
  });

  var isLoggedIn = initApp();

  if (isLoggedIn) {
    render();
    refreshAllData();
    connectWebSocket();
    if (state.view === "map" || state.view === "emergency") requestLocation(false);
    startAutoRefresh();
  }

  window.addEventListener("keydown", function (e) {
    if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA" || e.target.tagName === "SELECT") return;
    var keyMap = { d: "dashboard", m: "map", w: "weather", a: "alerts", r: "report", e: "emergency", g: "global" };
    var view = keyMap[e.key.toLowerCase()];
    if (view) {
      e.preventDefault();
      setView(view);
    }
  });
}

init();
