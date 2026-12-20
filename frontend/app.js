/**
 * FogSafe Frontend Application
 * - Location fog & 24h forecast (`GET /weather`, `GET /forecast`)
 * - Smart route fog map, checkpoint town names, & comparison (`POST /routes/compare`)
 * - Active journey tracking, route simulator, live GPS watchPosition,
 *   practical safety recommendations, browser notifications, & voice alerts
 */

const RISK_META = {
  LOW: { label: "Low Risk", color: "#22c55e" },
  MODERATE: { label: "Moderate Risk", color: "#eab308" },
  HIGH: { label: "High Risk", color: "#ef4444" },
  VERY_HIGH: { label: "Very High Risk", color: "#ef4444" },
  INSUFFICIENT_DATA: { label: "Insufficient Data", color: "#94a3b8" },
};

const SAFETY_TIPS = {
  VERY_HIGH:
    "Visibility below 200 m: Delay non-essential travel if possible. Use low-beam headlights and fog lights (never high beams), keep wide following distance, follow lane edge lines, and pull safely off the road with hazard lights on if visibility drops further.",
  HIGH:
    "Visibility 200–499 m: Reduce speed well below limits, switch on low-beam headlights, avoid overtaking, and watch carefully for slow vehicles or pedestrians.",
  MODERATE:
    "Visibility 500–1,000 m: Drive cautiously with low-beam headlights, leave extra braking distance, and monitor upcoming route checkpoints.",
  LOW:
    "Visibility above 1,000 m: Current fog risk is low, though pockets of mist can still form near bridges, fields, and water bodies.",
  INSUFFICIENT_DATA:
    "Visibility data is incomplete along part of this route. Treat unmeasured road sections cautiously and check local updates before driving.",
};

const PRESET_PLACES = {
  delhi: { name: "Delhi, India", latitude: 28.6139, longitude: 77.209 },
  "greater noida": { name: "Greater Noida, India", latitude: 28.4744, longitude: 77.504 },
  agra: { name: "Agra, India", latitude: 27.1767, longitude: 78.0081 },
  faridabad: { name: "Faridabad, India", latitude: 28.4089, longitude: 77.3178 },
  palwal: { name: "Palwal, India", latitude: 28.1487, longitude: 77.332 },
  mathura: { name: "Mathura, India", latitude: 27.4924, longitude: 77.6737 },
};

const KNOWN_CORRIDOR_CITIES = [
  { name: "Delhi", latitude: 28.6139, longitude: 77.209 },
  { name: "Noida", latitude: 28.5355, longitude: 77.391 },
  { name: "Greater Noida", latitude: 28.4744, longitude: 77.504 },
  { name: "Gurugram", latitude: 28.4595, longitude: 77.0266 },
  { name: "Ghaziabad", latitude: 28.6692, longitude: 77.4538 },
  { name: "Faridabad", latitude: 28.4089, longitude: 77.3178 },
  { name: "Ballabhgarh", latitude: 28.3418, longitude: 77.326 },
  { name: "Palwal", latitude: 28.1487, longitude: 77.332 },
  { name: "Hodal", latitude: 27.892, longitude: 77.372 },
  { name: "Kosi Kalan", latitude: 27.7955, longitude: 77.4368 },
  { name: "Vrindavan", latitude: 27.5706, longitude: 77.6946 },
  { name: "Mathura", latitude: 27.4924, longitude: 77.6737 },
  { name: "Agra", latitude: 27.1767, longitude: 78.0081 },
  { name: "Aligarh", latitude: 27.8974, longitude: 78.088 },
  { name: "Meerut", latitude: 28.9845, longitude: 77.7064 },
  { name: "Jaipur", latitude: 26.9124, longitude: 75.7873 },
  { name: "Ambala", latitude: 30.3782, longitude: 76.7767 },
  { name: "Chandigarh", latitude: 30.7333, longitude: 76.7794 },
  { name: "Lucknow", latitude: 26.8467, longitude: 80.9462 },
  { name: "Kanpur", latitude: 26.4499, longitude: 80.3319 },
];

const reverseGeoCache = new Map();

const state = {
  map: null,
  weatherLayer: null,
  sampleLayer: null,
  routeLayer: null,
  journeyLayer: null,
  sampleMarkers: [],
  vehicleMarker: null,
  routeAnalysis: null,
  selectedRouteIndex: 0,
  activeJourney: null,
  mapPickField: null,
  routePickMarkers: {},
  routePickedPlaces: {},
  demoDrive: null,
  alertHistory: loadAlertHistory(),
  alertFilter: "all",
  gpsWatchId: null,
  lastGpsSentAt: 0,
  lastGpsCoords: null,
  wakeLock: null,
  notificationsEnabled: false,
};

function riskInfo(riskState) {
  return RISK_META[riskState] || RISK_META.INSUFFICIENT_DATA;
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(a)));
}

function formatVisibility(metres) {
  if (typeof metres !== "number" || !Number.isFinite(metres)) return "Unavailable";
  if (metres >= 1000) return `${(metres / 1000).toFixed(1)} km (${Math.round(metres)} m)`;
  return `${Math.round(metres)} m`;
}

function formatDuration(minutes) {
  if (typeof minutes !== "number" || !Number.isFinite(minutes)) return "—";
  const total = Math.round(minutes);
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  return hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;
}

function formatLocalTime(isoString) {
  if (!isoString) return "Unavailable";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function createElement(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function createRiskBadge(riskState, customText) {
  const meta = riskInfo(riskState);
  const badge = createElement("span", "risk-badge", customText || meta.label);
  badge.style.backgroundColor = meta.color;
  return badge;
}

function vehicleGuidance(vehicle, riskState) {
  if (!["MODERATE", "HIGH", "VERY_HIGH"].includes(riskState)) return "";
  if (vehicle === "bike") {
    return "Motorbike: Consider delaying the ride. Keep your visor clear and allow extra room for braking on damp roads.";
  }
  if (vehicle === "truck") {
    return "Truck: Increase following distance and choose a rest area or truck stop with room for your vehicle.";
  }
  return "Car: Use the demister as needed and leave extra space behind the vehicle ahead.";
}

function createSafetyBox(riskState, vehicle) {
  const box = createElement("div", "safety-box");
  box.style.borderColor = riskInfo(riskState).color;
  box.appendChild(createElement("strong", "", "Fog Driving Safety Guidance"));
  box.appendChild(document.createTextNode(SAFETY_TIPS[riskState] || SAFETY_TIPS.INSUFFICIENT_DATA));
  const guidance = vehicle && vehicleGuidance(vehicle, riskState);
  if (guidance) box.appendChild(createElement("p", "", guidance));
  return box;
}

const VOICE_MESSAGES = {
  "hi-IN": {
    PREVIEW: "आवाज़ वाले अलर्ट हिन्दी में सुनाई देंगे।",
    PRE_JOURNEY: "आपके तय रास्ते पर दृश्यता कम रहने का अनुमान है। निकलने से पहले मौसम की जानकारी देखें।",
    UPCOMING_FOG_ZONE: ({ distance, minutes }) => `${distance ? `लगभग ${distance} किलोमीटर आगे` : "आगे"} दृश्यता कम रहने का अनुमान है। ${minutes ? `वहाँ पहुँचने में लगभग ${minutes} मिनट लगेंगे। ` : ""}गति कम करें और आगे की गाड़ी से सुरक्षित दूरी रखें।`,
    WEATHER_DETERIORATION: "अगले एक घंटे में आगे के रास्ते पर दृश्यता और कम हो सकती है।",
    DEPARTURE_TIME: "बाद में निकलने पर रास्ते के कुछ हिस्सों में दृश्यता बेहतर हो सकती है। समय बदलने से पहले पूरा पूर्वानुमान देखें।",
    FOG_WATCH: ({ threshold, place }) => `आगे ${place ? `${place} के पास ` : ""}दृश्यता ${threshold} किलोमीटर से कम रहने का अनुमान है।`,
    DEMO_START: "डेमो यात्रा शुरू हो गई है। गाड़ी चुने हुए रास्ते पर चलेगी।",
    DEMO_MIST: "डेमो चेतावनी। आगे हल्का कोहरा है। अनुमानित दृश्यता सात सौ मीटर है। आगे की गाड़ी से अधिक दूरी रखें।",
    DEMO_DENSE_FOG: "डेमो की गंभीर चेतावनी। आगे घना कोहरा है। अनुमानित दृश्यता एक सौ बीस मीटर है। यातायात से दूर किसी सुरक्षित जगह पर रुकने पर विचार करें।",
    DEMO_CLEAR: "डेमो में कोहरे वाला हिस्सा पार हो गया है। अनुमानित दृश्यता अब चार किलोमीटर है।",
  },
  "mr-IN": {
    PREVIEW: "आवाजातील सूचना मराठीत ऐकू येतील.",
    PRE_JOURNEY: "तुमच्या नियोजित मार्गावर दृश्यमानता कमी राहण्याचा अंदाज आहे. निघण्यापूर्वी हवामानाचा अंदाज पाहा.",
    UPCOMING_FOG_ZONE: ({ distance, minutes }) => `${distance ? `सुमारे ${distance} किलोमीटर पुढे` : "पुढे"} दृश्यमानता कमी राहण्याचा अंदाज आहे. ${minutes ? `तिथे पोहोचायला सुमारे ${minutes} मिनिटे लागतील. ` : ""}वेग कमी करा आणि पुढच्या वाहनापासून सुरक्षित अंतर ठेवा.`,
    WEATHER_DETERIORATION: "पुढील एका तासात मार्गावरची दृश्यमानता आणखी कमी होऊ शकते.",
    DEPARTURE_TIME: "उशिरा निघाल्यास मार्गाच्या काही भागांत दृश्यमानता सुधारू शकते. वेळ बदलण्यापूर्वी संपूर्ण अंदाज पाहा.",
    FOG_WATCH: ({ threshold, place }) => `पुढे ${place ? `${place} जवळ ` : ""}दृश्यमानता ${threshold} किलोमीटरपेक्षा कमी राहण्याचा अंदाज आहे.`,
    DEMO_START: "प्रात्यक्षिक प्रवास सुरू झाला आहे. वाहन निवडलेल्या मार्गावरून पुढे जाईल.",
    DEMO_MIST: "प्रात्यक्षिक इशारा. पुढे हलके धुके आहे. अंदाजित दृश्यमानता सातशे मीटर आहे. पुढच्या वाहनापासून अधिक अंतर ठेवा.",
    DEMO_DENSE_FOG: "प्रात्यक्षिकाचा गंभीर इशारा. पुढे दाट धुके आहे. अंदाजित दृश्यमानता एकशे वीस मीटर आहे. वाहतुकीपासून दूर सुरक्षित ठिकाणी थांबण्याचा विचार करा.",
    DEMO_CLEAR: "प्रात्यक्षिकातील धुक्याचा भाग संपला आहे. अंदाजित दृश्यमानता आता चार किलोमीटर आहे.",
  },
  "bn-IN": {
    PREVIEW: "কণ্ঠস্বরের সতর্কবার্তা এখন বাংলায় শোনা যাবে।",
    PRE_JOURNEY: "আপনার যাত্রাপথে দৃশ্যমানতা কমতে পারে। রওনা হওয়ার আগে আবহাওয়ার পূর্বাভাস দেখে নিন।",
    UPCOMING_FOG_ZONE: ({ distance, minutes }) => `${distance ? `প্রায় ${distance} কিলোমিটার সামনে` : "সামনে"} দৃশ্যমানতা কমতে পারে। ${minutes ? `সেখানে পৌঁছাতে প্রায় ${minutes} মিনিট লাগবে। ` : ""}গতি কমান এবং সামনের গাড়ি থেকে নিরাপদ দূরত্ব রাখুন।`,
    WEATHER_DETERIORATION: "আগামী এক ঘণ্টায় যাত্রাপথের সামনে দৃশ্যমানতা আরও কমতে পারে।",
    DEPARTURE_TIME: "পরে রওনা হলে যাত্রাপথের কিছু অংশে দৃশ্যমানতা ভালো হতে পারে। সময় বদলানোর আগে পুরো পূর্বাভাস দেখুন।",
    FOG_WATCH: ({ threshold, place }) => `${place ? `${place} এর কাছে` : "সামনে"} দৃশ্যমানতা ${threshold} কিলোমিটারের নিচে নামতে পারে।`,
    DEMO_START: "ডেমো যাত্রা শুরু হয়েছে। গাড়িটি আপনার বেছে নেওয়া পথ ধরে এগোচ্ছে।",
    DEMO_MIST: "ডেমো সতর্কতা। সামনে হালকা কুয়াশা। দৃশ্যমানতা সাতশো মিটার। সামনের গাড়ি থেকে বেশি দূরত্ব রাখুন।",
    DEMO_DENSE_FOG: "ডেমোর জরুরি সতর্কতা। সামনে ঘন কুয়াশা। দৃশ্যমানতা একশো বিশ মিটার। যান চলাচল থেকে দূরে নিরাপদ জায়গায় থামার কথা ভাবুন।",
    DEMO_CLEAR: "ডেমোতে কুয়াশার অংশ পেরিয়ে এসেছেন। দৃশ্যমানতা এখন চার কিলোমিটার।",
  },
};

const RECORDED_VOICE_LOCALES = { "mr-IN": "mr", "bn-IN": "bn" };
const recordedVoiceAudio = new Audio();

function stopVoicePlayback() {
  window.speechSynthesis?.cancel();
  recordedVoiceAudio.pause();
}

function speakAlert(text, key, details = {}) {
  const selector = document.getElementById("voice-language");
  const language = selector.value;
  if (language === "off" || !text) return;
  const translation = VOICE_MESSAGES[language]?.[key];
  const localized = typeof translation === "function" ? translation(details) : translation;
  const speech = window.speechSynthesis;
  const status = document.getElementById("voice-status");
  try {
    const voices = speech?.getVoices() || [];
    const findVoice = locale => voices.find(voice => voice.lang.toLowerCase() === locale.toLowerCase())
      || voices.find(voice => voice.lang.toLowerCase().split(/[-_]/)[0] === locale.split("-")[0]);
    const speak = (message, locale, onerror) => {
      const utterance = new SpeechSynthesisUtterance(message);
      utterance.lang = locale;
      const voice = findVoice(locale);
      if (voice) utterance.voice = voice;
      if (onerror) utterance.onerror = onerror;
      speech.speak(utterance);
    };
    const playEnglish = () => {
      status.textContent = speech
        ? `Voice unavailable for ${selector.selectedOptions[0].textContent}. Playing in English.`
        : "Voice playback is unavailable in this browser.";
      status.hidden = false;
      if (speech) speak(text, "en-IN");
    };
    const speakLocalized = () => {
      speak(localized, language, ({ error }) => {
        const unavailable = ["language-unavailable", "voice-unavailable", "synthesis-unavailable", "synthesis-failed", "network"];
        if (selector.value === language && unavailable.includes(error)) playEnglish();
      });
    };
    status.hidden = true;
    stopVoicePlayback();
    const recordingLocale = RECORDED_VOICE_LOCALES[language];
    if (recordingLocale && localized) {
      recordedVoiceAudio.src = `/voice/${recordingLocale}/${key}.mp3?v=2`;
      recordedVoiceAudio.play().catch(({ name }) => {
        if (name === "AbortError" || selector.value !== language) return;
        if (speech && findVoice(language)) speakLocalized();
        else playEnglish();
      });
    } else if (!speech || (localized && voices.length && !findVoice(language))) {
      playEnglish();
    } else if (localized) {
      speakLocalized();
    } else {
      speak(text, "en-IN");
    }
  } catch (_err) {
    // Ignore browser speech errors silently so UI stays responsive.
  }
}

function showBrowserNotification(title, message) {
  if (!state.notificationsEnabled || !("Notification" in window) || Notification.permission !== "granted") {
    return;
  }
  try {
    new Notification(title, { body: message });
  } catch (_err) {
    // Ignore notification restrictions in unsupported contexts.
  }
}

function syncNotificationButton() {
  const button = document.getElementById("notify-btn");
  if (!button) return;
  if (!("Notification" in window)) {
    button.textContent = "Alerts Unsupported";
    button.disabled = true;
    return;
  }
  if (Notification.permission === "granted" && state.notificationsEnabled) {
    button.textContent = "Alerts On";
    button.style.borderColor = "#22c55e";
  } else if (Notification.permission === "denied") {
    button.textContent = "Alerts Blocked";
    button.style.borderColor = "";
  } else {
    button.textContent = "Alerts Off";
    button.style.borderColor = "";
  }
}

async function toggleNotifications() {
  if (!("Notification" in window)) return;
  if (Notification.permission === "default") {
    const result = await Notification.requestPermission();
    state.notificationsEnabled = result === "granted";
  } else if (Notification.permission === "granted") {
    state.notificationsEnabled = !state.notificationsEnabled;
  } else {
    state.notificationsEnabled = false;
  }
  syncNotificationButton();
  renderFogWatch();
}

async function apiJson(url, options) {
  const response = await fetch(url, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || `Request failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return data;
}

function placeSearchName(query) {
  const aliases = { kanyakumari: "Kanniyakumari", "cape comorin": "Kanniyakumari" };
  return aliases[query.trim().toLowerCase()] || query.trim();
}

async function geocodePlace(query, field) {
  const picked = field && state.routePickedPlaces[field];
  if (picked && picked.name === query.trim()) return picked;
  const normalized = query.trim().toLowerCase();
  if (!normalized) throw new Error("Please enter a city or place name.");
  const selected = selectedPlaces.get(normalized);
  if (selected) return selected;

  const url = `https://geocoding-api.open-meteo.com/v1/search?${new URLSearchParams({
    name: placeSearchName(query),
    count: "1",
    language: "en",
    format: "json",
  })}`;
  const data = await apiJson(url);
  const match = data.results && data.results[0];
  if (!match) {
    throw new Error(`No matching place found for "${query}". Try a nearby town or a more complete name.`);
  }
  const labelParts = [match.name, match.admin1, match.country].filter(Boolean);
  return {
    name: labelParts.join(", "),
    latitude: match.latitude,
    longitude: match.longitude,
  };
}

function nearestKnownTown(latitude, longitude) {
  let closest = null;
  let bestKm = Infinity;
  KNOWN_CORRIDOR_CITIES.forEach((city) => {
    const dist = haversineKm(latitude, longitude, city.latitude, city.longitude);
    if (dist < bestKm) {
      bestKm = dist;
      closest = city.name;
    }
  });
  if (closest && bestKm <= 10) return closest;
  if (closest && bestKm <= 25) return `Near ${closest}`;
  return null;
}

function immediateCheckpointLabel(sample, index, total, originLabel, destLabel) {
  if (sample.placeName) return sample.placeName;
  if (index === 0 && originLabel) return originLabel.split(",")[0];
  if (index === total - 1 && destLabel) return destLabel.split(",")[0];
  if (sample.checkpoint_name) return sample.checkpoint_name;
  if (sample.checkpoint_kind === "FORECAST_POINT") return `Forecast point ${index + 1}`;
  const cacheKey = `${sample.latitude.toFixed(2)},${sample.longitude.toFixed(2)}`;
  if (reverseGeoCache.has(cacheKey)) return reverseGeoCache.get(cacheKey);
  return nearestKnownTown(sample.latitude, sample.longitude) || `Checkpoint ${index + 1}`;
}

async function resolveRemotePlaceName(latitude, longitude, exact = false) {
  const cacheKey = exact
    ? `location:${latitude.toFixed(4)},${longitude.toFixed(4)}`
    : `${latitude.toFixed(2)},${longitude.toFixed(2)}`;
  if (reverseGeoCache.has(cacheKey)) return reverseGeoCache.get(cacheKey);

  const localMatch = nearestKnownTown(latitude, longitude);
  const fallback = exact && localMatch && !localMatch.startsWith("Near ") ? `Near ${localMatch}` : localMatch;
  if (localMatch && !exact) {
    reverseGeoCache.set(cacheKey, localMatch);
    return localMatch;
  }

  try {
    const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?${new URLSearchParams({
      latitude: latitude.toFixed(4),
      longitude: longitude.toFixed(4),
      localityLanguage: "en",
    })}`;
    const data = await apiJson(url, { signal: AbortSignal.timeout(3500) });
    const resolved = exact
      ? [...new Set([data.locality || data.city, data.principalSubdivision, data.countryName].filter(Boolean))].join(", ")
      : data.city || data.locality || data.principalSubdivision;
    if (resolved) {
      reverseGeoCache.set(cacheKey, resolved);
    }
    return resolved || fallback;
  } catch (_err) {
    return fallback;
  }
}

async function enrichRouteCheckpointNames(analysis, routeIndex) {
  const route = analysis?.routes?.[routeIndex];
  if (!route || !route.samples) return;

  const total = route.samples.length;
  route.samples.forEach((sample, idx) => {
    sample.placeName = immediateCheckpointLabel(
      sample,
      idx,
      total,
      analysis.originLabel,
      analysis.destinationLabel
    );
  });

  // Add locality context to every intermediate weather checkpoint.
  let updated = false;
  await Promise.all(
    route.samples.map(async (sample, idx) => {
      if (idx === 0 || idx === total - 1 || sample.localityName) return;
      const remoteName = await resolveRemotePlaceName(sample.latitude, sample.longitude, true);
      if (remoteName) {
        sample.localityName = remoteName;
        const locality = remoteName.split(",").slice(0, 2).join(",");
        const nearby = locality.startsWith("Near ") ? locality : `Near ${locality}`;
        const maneuverLabels = { "On ramp": "Highway entry", "Off ramp": "Highway exit",
          "Turn": "Junction", "Fork": "Road fork", "Merge": "Merge" };
        const detail = sample.checkpoint_kind === "FORECAST_POINT" ? "Weather checkpoint"
          : maneuverLabels[sample.checkpoint_name] || sample.checkpoint_name;
        sample.placeName = detail ? `${nearby} · ${detail}` : nearby;
        updated = true;
      }
    })
  );

  if (updated && state.routeAnalysis === analysis && state.selectedRouteIndex === routeIndex) {
    drawRouteComparisonOnMap(analysis, routeIndex);
    renderRouteComparisonCards(analysis, routeIndex);
  }
}

function initMap() {
  state.map = L.map("map", { zoomControl: true }).setView([27.9, 77.6], 8);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 18,
    attribution: "&copy; OpenStreetMap contributors",
  }).addTo(state.map);

  state.weatherLayer = L.layerGroup().addTo(state.map);
  state.routeLayer = L.layerGroup().addTo(state.map);
  state.sampleLayer = L.layerGroup().addTo(state.map);
  state.journeyLayer = L.layerGroup().addTo(state.map);
  state.stopLayer = L.layerGroup().addTo(state.map);
  state.map.on("click", ({ latlng }) => {
    const { lat: latitude, lng: longitude } = latlng.wrap();
    if (document.body.classList.contains("route-view")) {
      const field = state.mapPickField || (!document.getElementById("origin-query").value.trim()
        ? "origin-query" : !document.getElementById("destination-query").value.trim() ? "destination-query" : null);
      const status = document.getElementById("route-map-status");
      if (!field) {
        status.textContent = "Click the Origin or Destination field, then tap the map to fill it.";
        return;
      }
      const label = field === "origin-query" ? "Origin" : "Destination";
      const name = `Selected ${label.toLowerCase()}`;
      const input = document.getElementById(field);
      input.value = name;
      const picked = { name, latitude, longitude };
      state.routePickedPlaces[field] = picked;
      state.routePickMarkers[field]?.remove();
      state.routePickMarkers[field] = L.marker([latitude, longitude])
        .addTo(state.map).bindPopup(createElement("span", "", name)).openPopup();
      state.mapPickField = field;
      status.textContent = `Finding the place name for your ${label.toLowerCase()}…`;
      resolveRemotePlaceName(latitude, longitude, true).then(placeName => {
        if (state.routePickedPlaces[field] !== picked || input.value !== name) return;
        picked.name = placeName || name;
        input.value = picked.name;
        state.routePickMarkers[field]?.setPopupContent(createElement("span", "", `${label}: ${picked.name}`));
        status.textContent = placeName ? `${label} selected: ${placeName}.`
          : `${label} selected. A place name is unavailable for this point; its exact position is saved.`;
      });
      return;
    }
    activateTab("weather-panel");
    openWeatherPlace({ latitude, longitude, zoom: state.map.getZoom() });
  });
  document.getElementById("fog-markers").addEventListener("change", event => {
    for (const layer of [state.weatherLayer, state.sampleLayer]) {
      if (event.target.checked) layer.addTo(state.map);
      else layer.remove();
    }
  });
}

function activateTab(targetId) {
  state.mapPickField = null;
  document.querySelectorAll(".route-map-pick").forEach(button => button.setAttribute("aria-pressed", "false"));
  for (const marker of Object.values(state.routePickMarkers)) {
    if (targetId === "route-panel") marker.addTo(state.map);
    else marker.remove();
  }
  if (state.journeyLayer) {
    if (targetId === "journey-panel") state.journeyLayer.addTo(state.map);
    else state.journeyLayer.remove();
  }
  state.stopLayer?.clearLayers();
  document.body.classList.toggle("weather-view", targetId === "weather-panel");
  document.body.classList.toggle("route-view", targetId === "route-panel");
  document.body.classList.toggle("journey-view", targetId === "journey-panel");
  document.body.classList.toggle("alerts-view", targetId === "alerts-panel");
  const buttons = document.querySelectorAll(".tab");
  const panels = document.querySelectorAll(".panel");
  buttons.forEach((btn) => {
    const active = btn.dataset.tab === targetId;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  panels.forEach((panel) => {
    const match = panel.id === targetId;
    panel.classList.toggle("active", match);
    panel.hidden = !match;
  });
  renderJourneyStreetView();
  if (state.map) {
    requestAnimationFrame(() => state.map.invalidateSize());
  }
}

function initTabs() {
  document.querySelectorAll(".tab").forEach((button) => {
    button.addEventListener("click", () => activateTab(button.dataset.tab));
  });
}

function setDefaultDepartureTime() {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  const [date, time] = now.toISOString().slice(0, 16).split("T");
  document.getElementById("departure-date").value = date;
  document.getElementById("departure-time").value = time;
}

function drawHourlyTrend(values, currentIndex, stride, color, compact = false) {
  const canvas = createElement("canvas", "hourly-trend");
  canvas.setAttribute("aria-hidden", "true");
  const width = values.length * stride;
  const height = compact ? 38 : 80;
  const scale = window.devicePixelRatio || 1;
  canvas.width = width * scale;
  canvas.height = height * scale;
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  const context = canvas.getContext("2d");
  const known = values.filter(Number.isFinite);
  if (!context || !known.length) return canvas;
  context.scale(scale, scale);
  const low = Math.min(...known);
  const range = Math.max(...known) - low;
  const x = index => (index + 0.5) * stride;
  const inset = compact ? 4 : 12;
  const y = value => range ? height - inset - (value - low) / range * (height - inset * 2) : height / 2;

  context.strokeStyle = "#334155";
  for (const guide of compact ? [] : [inset, height / 2, height - inset]) {
    context.beginPath();
    context.moveTo(0, guide);
    context.lineTo(width, guide);
    context.stroke();
  }
  if (currentIndex >= 0) {
    context.fillStyle = "#38bdf81a";
    context.fillRect(currentIndex * stride, 0, stride, height);
  }
  if (!compact) {
    const fill = context.createLinearGradient(0, 0, 0, height);
    fill.addColorStop(0, `${color}55`);
    fill.addColorStop(1, `${color}00`);
    context.fillStyle = fill;
    let index = 0;
    while (index < values.length) {
      if (!Number.isFinite(values[index])) {
        index += 1;
        continue;
      }
      context.beginPath();
      context.moveTo(x(index), height);
      while (Number.isFinite(values[index])) {
        context.lineTo(x(index), y(values[index]));
        index += 1;
      }
      context.lineTo(x(index - 1), height);
      context.fill();
    }
  }
  context.strokeStyle = color;
  context.lineWidth = 2.5;
  context.lineJoin = "round";
  context.beginPath();
  values.forEach((value, index) => {
    if (!Number.isFinite(value)) return;
    if (Number.isFinite(values[index - 1])) context.lineTo(x(index), y(value));
    else context.moveTo(x(index), y(value));
  });
  context.stroke();
  values.forEach((value, index) => {
    if (!Number.isFinite(value)) return;
    if (compact) return;
    context.fillStyle = index === currentIndex ? "#e0f2fe" : color;
    context.beginPath();
    context.arc(x(index), y(value), index === currentIndex ? 6 : 3, 0, Math.PI * 2);
    context.fill();
  });
  return canvas;
}

const DASHBOARD_METRICS = [
  { label: "Visibility", field: "visibility", icon: "visibility", color: "#5ccafa",
    format: value => value >= 1000 ? `${(value / 1000).toFixed(1)} km` : `${Math.round(value)} m` },
  { label: "Temperature", field: "temperature_2m", icon: "thermometer", color: "#f4b45b",
    format: value => `${value.toFixed(1)} \u00b0C` },
  { label: "Humidity", field: "relative_humidity_2m", icon: "humidity_percentage", color: "#7daaff",
    format: value => `${Math.round(value)}%` },
  { label: "Wind speed", field: "wind_speed_10m", icon: "air", color: "#8ce1dc",
    format: value => `${value.toFixed(1)} m/s` },
  { label: "Fog risk", field: "risk_state", icon: "foggy", color: "#4ade80" },
  { label: "Dew point", field: "dew_point_2m", icon: "dew_point", color: "#bfabf5",
    format: value => `${value.toFixed(1)} \u00b0C` },
];
const FOG_LEVELS = ["LOW", "MODERATE", "HIGH", "VERY_HIGH"];

function metricTrendSummary(metric, values) {
  if (values.length < 2 || !values.every(Number.isFinite)) return "Trend unavailable — forecast data is incomplete.";
  const first = values[0];
  const last = values.at(-1);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const tolerance = metric.field === "risk_state" ? 0 : Math.max(0.1, Math.abs(first) * 0.02);
  const range = `Next ${values.length - 1} hours`;
  if (metric.field === "risk_state") {
    if (low === high) return `${range}: stays ${riskInfo(FOG_LEVELS[first]).label.toLowerCase()}.`;
    return `${range}: ${riskInfo(FOG_LEVELS[low]).label} to ${riskInfo(FOG_LEVELS[high]).label}.`;
  }
  if (high - low <= tolerance) return `${range}: steady near ${metric.format(first)}.`;
  const peak = values.indexOf(high);
  const trough = values.indexOf(low);
  let description;
  if (peak > 0 && peak < values.length - 1 && high - Math.max(first, last) > tolerance) {
    description = `peaks at ${metric.format(high)}, then eases`;
  } else if (trough > 0 && trough < values.length - 1 && Math.min(first, last) - low > tolerance) {
    description = `dips to ${metric.format(low)}, then rises`;
  } else if (last - first > tolerance) {
    description = `rises from ${metric.format(first)} to ${metric.format(last)}`;
  } else if (first - last > tolerance) {
    description = `falls from ${metric.format(first)} to ${metric.format(last)}`;
  } else {
    description = `varies between ${metric.format(low)} and ${metric.format(high)}`;
  }
  return `${range}: ${description}.`;
}

function metricReading(metric, weather) {
  const value = weather[metric.field];
  if (metric.field === "risk_state") return riskInfo(value).label.replace(" Risk", "");
  return Number.isFinite(value) ? metric.format(value) : "Unavailable";
}

function updateWeatherChecklist(weather, place) {
  const list = document.querySelector(".fog-checklist");
  const rows = [];
  const risk = weather.risk_state;
  if (["HIGH", "VERY_HIGH"].includes(risk)) {
    rows.push(["Consider delaying travel", `Forecast visibility is ${formatVisibility(weather.visibility)}. Review local road warnings before setting off.`]);
    rows.push(["Use low-beam headlights", "Leave extra following distance and avoid overtaking in fog."]);
    rows.push(["Choose a place away from traffic", "If visibility becomes extremely poor, look for a parking area or rest stop to wait."]);
  } else if (risk === "MODERATE") {
    rows.push(["Allow more reaction time", `Forecast visibility is ${formatVisibility(weather.visibility)}. Leave extra following distance.`]);
    rows.push(["Use low beams in mist", "Keep your windscreen clear and watch for changing visibility."]);
  } else if (risk === "LOW") {
    rows.push(["Low fog risk at this hour", `Forecast visibility is ${formatVisibility(weather.visibility)}. Check conditions along the rest of your route.`]);
  } else {
    rows.push(["Visibility is unavailable", "Check local observations and road warnings before travel."]);
  }
  const code = weather.weather_code;
  if ([51,53,55,56,57,61,63,65,66,67,80,81,82,95,96,99].includes(code)) {
    rows.push(["Prepare for wet roads", "Rain or drizzle is forecast. Allow extra braking distance."]);
  }
  rows.push(["Check again before departure", "Conditions can change between forecasts."]);
  list.replaceChildren(...rows.map(([title, description]) => {
    const row = document.createElement("li");
    row.append(createElement("strong", "", title), createElement("span", "", description));
    return row;
  }));
  document.getElementById("checklist-location").textContent = `${place.name} · ${new Date(weather.timestamp_iso).toLocaleString()} · forecast`;
}

function addWindArrow(element, hour) {
  if (!Number.isFinite(hour.wind_direction_10m) || !Number.isFinite(hour.wind_speed_10m)) return;
  const arrow = createElement("span", "wind-arrow", "\u2191");
  arrow.style.transform = `rotate(${hour.wind_direction_10m + 180}deg)`;
  arrow.setAttribute("role", "img");
  arrow.setAttribute("aria-label", `Wind from ${Math.round(hour.wind_direction_10m)} degrees`);
  element.appendChild(arrow);
}

function markWeatherPlace(place) {
  state.weatherLayer.clearLayers();
  if (Number.isFinite(place.accuracy)) {
    L.circle([place.latitude, place.longitude], {
      radius: place.accuracy, color: "#5cc0f7", fillOpacity: 0.12, weight: 1, interactive: false,
    }).addTo(state.weatherLayer);
  }
  return L.circleMarker([place.latitude, place.longitude], {
    radius: 10, color: "#0a1224", weight: 2, fillColor: "#5cc0f7", fillOpacity: 0.9, bubblingMouseEvents: false,
  }).addTo(state.weatherLayer);
}

function renderLocationWeatherAndForecast(place, weatherPayload, forecastPayload, refresh) {
  const container = document.getElementById("weather-result");
  const previousPeriod = refresh ? container.querySelector(".forecast-range")?.value : null;
  const previousHour = refresh ? container.querySelector('.hour-button[aria-pressed="true"][data-now="false"]')?.dataset.time : null;
  const now = new Date();
  const forecast = forecastPayload.forecast || [];
  const today = (forecastPayload.day_timeline || forecast).filter(hour =>
    new Date(hour.timestamp_iso).toDateString() === now.toDateString());
  const current = weatherPayload.weather || {};
  const currentTime = current.timestamp_iso;
  const observed = weatherPayload.airport_observation;
  const useObservedVisibility = observed?.status === "AVAILABLE" && observed.distance_km <= 50 &&
    Number.isFinite(observed.visibility_m) &&
    Date.now() - Date.parse(observed.timestamp_iso) >= -300000 &&
    Date.now() - Date.parse(observed.timestamp_iso) <= 5400000;
  const periods = { upcoming: forecast.slice(0, 12), today, full: forecast };
  let period = previousPeriod || "today";
  let hours = periods[period];
  let selected = Math.max(0, hours.findIndex(hour => hour.timestamp_iso === (previousHour || currentTime)));
  let selectedWeather = current;

  const marker = markWeatherPlace(place);
  const popup = createElement("span", "", place.name);
  marker.bindPopup(popup);

  const verdict = createElement("section", "card fog-verdict");
  const verdictBody = createElement("div", "verdict-body");
  const ring = createElement("div", "visibility-ring");
  const ringValue = createElement("strong");
  ring.append(ringValue, createElement("span", "", "Visibility"));

  const verdictDetails = createElement("div", "verdict-details");
  const badges = createElement("div", "verdict-badges");
  const timeLabel = createElement("span", "selected-hour");
  const riskBadge = createRiskBadge(current.risk_state);
  badges.append(riskBadge, timeLabel);
  const headline = createElement("h3", "", place.name);
  const verdictAdvice = createElement("p", "verdict-advice");
  const model = createElement("p", "card-subtitle");
  const actions = createElement("div", "verdict-actions");
  const plan = createElement("button", "btn-primary", "Plan a route here");
  const share = createElement("button", "btn-chip", "Share conditions");
  const save = createElement("button", "btn-chip", "Save place");
  plan.addEventListener("click", () => {
    selectedPlaces.set(place.name.toLowerCase(), place);
    document.getElementById("destination-query").value = place.name;
    activateTab("route-panel");
    document.getElementById("origin-query").focus();
  });
  share.addEventListener("click", async () => {
    const url = new URL(location.pathname, location.href);
    url.search = new URLSearchParams({ lat: place.latitude, lon: place.longitude, place: place.name });
    const text = `${place.name} | ${metricReading(DASHBOARD_METRICS[0], selectedWeather)} visibility | ${riskInfo(selectedWeather.risk_state).label} | ${formatLocalTime(selectedWeather.timestamp_iso)} model estimate`;
    try {
      if (navigator.share) await navigator.share({ title: "FogSafe conditions", text, url: url.href });
      else {
        await navigator.clipboard.writeText(`${text}\n${url.href}`);
        share.textContent = "Copied";
      }
    } catch (error) {
      if (error.name !== "AbortError") showLocationFeedback("Sharing is unavailable in this browser.");
    }
  });
  save.addEventListener("click", () => {
    if (saveWeatherPlace(place)) save.textContent = "Saved";
  });
  actions.append(plan, share, save);
  verdictDetails.append(badges, headline, verdictAdvice, model, actions);
  verdictBody.append(ring, verdictDetails);

  const road = createElement("figure", "road-view");
  const roadImage = createElement("img");
  roadImage.src = "/road-view.svg";
  roadImage.alt = "Illustrated road stretching toward hills";
  const fogLayer = createElement("span", "road-fog");
  fogLayer.setAttribute("aria-hidden", "true");
  const roadCaption = createElement("figcaption");
  const fogLabel = createElement("span", "road-condition");
  roadCaption.append(createElement("span", "", "Road view \u00b7 Illustration"), fogLabel);
  road.append(roadImage, fogLayer, roadCaption);
  verdict.append(verdictBody, road);

  const tiles = createElement("section", "dashboard-metrics");
  tiles.setAttribute("aria-label", "Conditions at the selected hour");
  const tileValues = DASHBOARD_METRICS.map(metric => {
    const tile = createElement("div", "card dashboard-metric");
    const icon = createElement("span", "dashboard-metric-icon material-symbols-outlined", metric.icon);
    icon.style.color = metric.color;
    icon.setAttribute("aria-hidden", "true");
    const details = createElement("div");
    const value = createElement("strong");
    details.append(createElement("span", "metric-label", metric.label), value);
    details.querySelector(".metric-label").style.color = metric.color;
    tile.append(icon, details);
    const values = forecast.slice(0, 8).map(hour => metric.field === "risk_state"
      ? (FOG_LEVELS.includes(hour.risk_state) ? FOG_LEVELS.indexOf(hour.risk_state) : null) : hour[metric.field]);
    if (values.some(Number.isFinite)) tile.appendChild(drawHourlyTrend(values, -1, 24, metric.color, true));
    const trend = createElement("p", "metric-trend-summary", metricTrendSummary(metric, values));
    tile.appendChild(trend);
    tiles.appendChild(tile);
    return value;
  });

  const advisory = createElement("section", "card travel-advisory");
  const advisoryTitle = createElement("h3", "", "Travel advisory");
  advisory.appendChild(advisoryTitle);
  if (forecastPayload.potential_improvement_iso) {
    advisory.appendChild(createElement("p", "hint",
      `Visibility may improve around ${formatLocalTime(forecastPayload.potential_improvement_iso)}.`));
  }
  if (forecastPayload.deterioration_next_hour) {
    advisory.appendChild(createElement("p", "notice notice-warn", "Visibility may decrease over the next hour."));
  }

  const forecastCard = createElement("section", "card dashboard-forecast");
  const forecastHeader = createElement("div", "dashboard-forecast-header");
  const heading = createElement("h3", "", "Today's timeline");
  const range = createElement("select", "forecast-range");
  range.setAttribute("aria-label", "Forecast time range");
  for (const [value, label] of [["upcoming", "Next 12 hours"], ["today", "Today"], ["full", "Next 24 hours"]]) {
    const option = createElement("option", "", label);
    option.value = value;
    range.appendChild(option);
  }
  range.value = period;
  const backToNow = createElement("button", "btn-chip", "Back to now");
  backToNow.type = "button";
  const forecastActions = createElement("div", "forecast-actions");
  forecastActions.append(range, backToNow);
  forecastHeader.append(heading, forecastActions);
  const control = createElement("div", "forecast-scrub");
  const slider = createElement("input");
  slider.type = "range";
  slider.min = "0";
  slider.setAttribute("aria-label", "Inspect forecast hour");
  const scrubTime = createElement("output");
  control.append(slider, scrubTime);
  const timeline = createElement("div", "dashboard-timeline");
  timeline.setAttribute("role", "region");
  timeline.setAttribute("aria-label", "Synchronized hourly weather forecast");
  timeline.tabIndex = 0;
  forecastCard.append(forecastHeader, control, timeline);
  const hourLabel = stamp => {
    if (!stamp) return "Time unavailable";
    const day = new Date(stamp);
    const tomorrow = day.toDateString() !== now.toDateString();
    return `${tomorrow ? day.toLocaleDateString([], { weekday: "short" }) + " " : ""}${formatLocalTime(stamp)}`;
  };
  const stride = 72;
  let buttons = [];
  let tracks = [];
  let bands = [];
  let column;

  function selectHour(index) {
    selected = index;
    selectedWeather = hours[index] || current;
    if (selectedWeather.timestamp_iso === currentTime) selectedWeather = current;
    const showingObservation = useObservedVisibility && selectedWeather.timestamp_iso === currentTime;
    if (showingObservation) {
      const visibility = observed.visibility_m;
      selectedWeather = { ...selectedWeather, visibility,
        risk_state: visibility > 1000 ? "LOW" : visibility >= 500 ? "MODERATE" : visibility >= 200 ? "HIGH" : "VERY_HIGH" };
    }
    const risk = selectedWeather.risk_state;
    const meta = riskInfo(risk);
    const fog = FOG_LEVELS.indexOf(risk);
    const isNow = selectedWeather.timestamp_iso === currentTime;
    const time = hourLabel(selectedWeather.timestamp_iso);
    const visibility = selectedWeather.visibility;
    const ringUnit = ring.querySelector("span");
    ringValue.textContent = Number.isFinite(visibility)
      ? (visibility >= 1000 ? (visibility / 1000).toFixed(1) : String(Math.round(visibility))) : "\u2014";
    ringUnit.textContent = Number.isFinite(visibility) ? (visibility >= 1000 ? "km visibility" : "m visibility") : "No visibility estimate";
    ring.style.setProperty("--risk-color", meta.color);
    ring.style.setProperty("--visibility-arc", Number.isFinite(selectedWeather.visibility)
      ? `${Math.min(100, selectedWeather.visibility / 50)}%` : "0%");
    riskBadge.textContent = meta.label;
    riskBadge.style.backgroundColor = meta.color;
    timeLabel.textContent = showingObservation
      ? `Observed · ${formatLocalTime(observed.timestamp_iso)}`
      : isNow ? `Now \u00b7 ${time}` : time;
    headline.textContent = ["Good visibility", "Reduced visibility", "Poor visibility", "Very poor visibility"][fog] || "Visibility unavailable";
    verdictAdvice.textContent = SAFETY_TIPS[risk] || SAFETY_TIPS.INSUFFICIENT_DATA;
    model.textContent = showingObservation
      ? `Visibility observed at ${observed.station_id}, ${observed.distance_km} km away · Other weather readings use Open-Meteo.`
      : selectedWeather.visibility_source === "open-meteo"
        ? `${place.name} · ${time} · Open-Meteo forecast visibility and weather`
        : `${place.name} · ${time} · Weather from Open-Meteo. Visibility requires a recent nearby airport observation.`;
    fogLayer.style.opacity = String([0, 0.28, 0.54, 0.78][fog] ?? 0);
    fogLabel.textContent = fog < 0 ? "Fog layer unavailable" : ["No fog indicated", "Light haze", "Reduced visibility", "Dense fog"][fog];
    if (showingObservation && observed.weather_codes.includes("FG")) {
      fogLabel.textContent = observed.weather_codes.includes("MIFG") ? "Shallow fog observed" : "Fog observed";
    } else if (showingObservation) {
      fogLayer.style.opacity = "0";
      fogLabel.textContent = "No fog reported at airport";
    }
    fogLabel.style.borderColor = meta.color;
    marker.setStyle({ fillColor: meta.color });
    const mapVisibility = document.getElementById("map-visibility");
    mapVisibility.hidden = false;
    mapVisibility.textContent = Number.isFinite(visibility)
      ? `${metricReading(DASHBOARD_METRICS[0], selectedWeather)} visibility` : "Visibility unavailable";
    mapVisibility.style.setProperty("--risk-color", meta.color);
    popup.textContent = `${place.name} | ${meta.label} | ${time}`;
    advisory.style.borderLeftColor = meta.color;
    updateWeatherChecklist(selectedWeather, place);
    DASHBOARD_METRICS.forEach((metric, metricIndex) => {
      const value = tileValues[metricIndex];
      value.textContent = metricReading(metric, selectedWeather);
      if (metric.field === "wind_speed_10m") addWindArrow(value, selectedWeather);
    });
    slider.value = String(index);
    slider.setAttribute("aria-valuetext", time);
    scrubTime.textContent = time;
    backToNow.disabled = isNow || !currentTime;
    buttons.forEach((button, hourIndex) => button.setAttribute("aria-pressed", String(hourIndex === index)));
    bands.forEach(cells => cells.forEach((cell, hourIndex) => cell.classList.toggle("selected", hourIndex === index)));
    tracks.forEach(({ metric, graph, cells }) => {
      cells.forEach((cell, hourIndex) => cell.classList.toggle("selected-hour-cell", hourIndex === index));
      if (graph) {
        const values = hours.map(hour => metric.field === "risk_state"
          ? (FOG_LEVELS.includes(hour.risk_state) ? FOG_LEVELS.indexOf(hour.risk_state) : null) : hour[metric.field]);
        graph.replaceChildren(drawHourlyTrend(values, index, stride, metric.color));
      }
    });
    if (column) column.style.left = `calc(var(--track-label-width) + ${index * stride}px)`;
  }

  function renderTracks() {
    slider.max = String(Math.max(0, hours.length - 1));
    slider.disabled = !hours.length;
    control.hidden = !hours.length;
    buttons = [];
    tracks = [];
    bands = [];
    column = null;
    timeline.replaceChildren();
    if (!hours.length) {
      timeline.appendChild(createElement("p", "hint", "Hourly estimates are unavailable."));
      selectHour(0);
      return;
    }
    const grid = createElement("div", "forecast-tracks");
    grid.style.setProperty("--track-hour-width", `${stride}px`);
    grid.style.setProperty("--track-width", `${stride * hours.length}px`);
    column = createElement("div", "scrub-column");
    column.setAttribute("aria-hidden", "true");
    grid.appendChild(column);
    const axis = createElement("div", "forecast-axis");
    axis.appendChild(createElement("span", "track-label", "Local time"));
    for (const [index, hour] of hours.entries()) {
      const button = createElement("button", "hour-button", hourLabel(hour.timestamp_iso));
      const status = hour.timestamp_iso === currentTime ? "Now" : new Date(hour.timestamp_iso) < new Date(currentTime) ? "Earlier" : "Forecast";
      button.appendChild(createElement("span", "hour-status", status));
      button.type = "button";
      button.dataset.time = hour.timestamp_iso;
      button.dataset.now = String(hour.timestamp_iso === currentTime);
      button.addEventListener("click", () => selectHour(index));
      buttons.push(button);
      axis.appendChild(button);
    }
    grid.appendChild(axis);
    for (const [label, describe] of [
      ["Daylight", hour => hour.is_day === 1 ? ["Daylight", "#9ad9fb"]
        : hour.is_day === 0 ? ["Night", "#293a5a"] : ["Unknown", "#53647a"]],
      ["Fog risk", hour => { const risk = riskInfo(hour.risk_state); return [risk.label, risk.color]; }],
    ]) {
      const band = createElement("div", "forecast-band");
      band.appendChild(createElement("span", "track-label", label));
      const cells = hours.map(hour => {
        const [description, color] = describe(hour);
        const cell = createElement("span", "forecast-band-cell");
        cell.title = description;
        cell.style.setProperty("--band-color", color);
        band.appendChild(cell);
        return cell;
      });
      bands.push(cells);
      grid.appendChild(band);
    }
    for (const metric of DASHBOARD_METRICS) {
      const track = createElement("div", "forecast-track");
      const label = createElement("span", "track-label", metric.label);
      label.style.color = metric.color;
      const body = createElement("div", "track-body");
      const isWind = metric.field === "wind_speed_10m";
      const graph = isWind ? null : createElement("div", "track-graph");
      if (graph) body.appendChild(graph);
      const values = createElement("div", "track-values");
      const cells = hours.map(hour => {
        const value = createElement("span", "track-value");
        if (isWind) addWindArrow(value, hour);
        value.appendChild(document.createTextNode(metricReading(metric, hour)));
        values.appendChild(value);
        return value;
      });
      body.appendChild(values);
      track.append(label, body);
      grid.appendChild(track);
      tracks.push({ metric, graph, cells });
    }
    timeline.appendChild(grid);
    selectHour(selected);
    timeline.scrollLeft = Math.max(0, buttons[selected].offsetLeft - (timeline.clientWidth - stride) / 2);
  }
  slider.addEventListener("input", () => {
    const index = Number(slider.value);
    selectHour(index);
    const button = buttons[index];
    timeline.scrollLeft = Math.max(0, button.offsetLeft - (timeline.clientWidth - stride) / 2);
  });
  range.addEventListener("change", () => {
    const stamp = selectedWeather.timestamp_iso;
    period = range.value;
    hours = periods[period];
    const match = hours.findIndex(hour => hour.timestamp_iso === stamp);
    selected = match >= 0 ? match : Math.max(0, hours.findIndex(hour => hour.timestamp_iso === currentTime));
    timeline.scrollLeft = 0;
    renderTracks();
  });
  backToNow.addEventListener("click", () => {
    let index = hours.findIndex(hour => hour.timestamp_iso === currentTime);
    if (index < 0) {
      range.value = "upcoming";
      period = range.value;
      hours = periods[period];
      index = hours.findIndex(hour => hour.timestamp_iso === currentTime);
    }
    selected = Math.max(0, index);
    renderTracks();
    buttons[selected]?.scrollIntoView({ block: "nearest", inline: "center" });
  });
  container.className = "weather-dashboard";
  const airport = createElement("section", "card");
  airport.appendChild(createElement("h3", "card-title", "Nearby airport observation"));
  const observation = weatherPayload.airport_observation;
  if (observation?.status === "AVAILABLE") {
    const bound = observation.visibility_relation === "LESS_THAN" ? "Below "
      : observation.visibility_relation === "GREATER_THAN" ? "Above " : "";
    airport.appendChild(createElement("p", "", `${bound}${formatVisibility(observation.visibility_m)} visibility · ${observation.station_name} (${observation.station_id}) · ${observation.distance_km} km away`));
    airport.appendChild(createElement("p", "hint", `Observed ${new Date(observation.timestamp_iso).toLocaleString()} · your timezone. Airport conditions can differ from your road.`));
    const report = createElement("details");
    report.append(createElement("summary", "", "Airport report"), createElement("p", "", observation.raw_report));
    airport.appendChild(report);
  } else {
    airport.appendChild(createElement("p", "hint", observation?.status === "UNAVAILABLE"
      ? "Airport observations are temporarily unavailable."
      : "No usable airport visibility report within 50 km from the last 90 minutes."));
  }
  const forecastOutput = advisory.childElementCount > 1 ? [advisory, forecastCard] : [forecastCard];
  container.replaceChildren(verdict, airport, tiles, ...forecastOutput);
  renderTracks();
}

let weatherRefreshTimer;
let weatherRequest = 0;

async function loadLocationFog(place, refresh = false, nameReady = null) {
  clearTimeout(weatherRefreshTimer);
  const request = ++weatherRequest;
  const container = document.getElementById("weather-result");
  if (!refresh) {
    markWeatherPlace(place);
    state.map.setView([place.latitude, place.longitude], place.zoom ?? 10);
    document.getElementById("map-visibility").hidden = true;
    container.className = "card empty-state";
    container.textContent = "Fetching visibility and the hourly forecast...";
  }

  try {
    const query = new URLSearchParams({
      latitude: String(place.latitude),
      longitude: String(place.longitude),
    });
    const weatherUrl = `/weather?${query}&include_forecast=1&include_observation=1`;
    let weatherPayload;
    try {
      weatherPayload = await apiJson(weatherUrl);
    } catch (error) {
      if (![502, 503, 504].includes(error.status) || request !== weatherRequest) throw error;
      await new Promise(resolve => setTimeout(resolve, 500));
      if (request !== weatherRequest) return;
      weatherPayload = await apiJson(weatherUrl);
    }
    const forecastPayload = Array.isArray(weatherPayload.forecast)
      ? weatherPayload : await apiJson(`/forecast?${query}`);
    await nameReady;
    if (request !== weatherRequest) return;
    renderLocationWeatherAndForecast(place, weatherPayload, forecastPayload, refresh);
    const interval = 3600000;
    weatherRefreshTimer = setTimeout(() => loadLocationFog(place, true), interval - Date.now() % interval + 1000);
  } catch (error) {
    if (request !== weatherRequest) return;
    if (refresh) {
      weatherRefreshTimer = setTimeout(() => loadLocationFog(place, true), 60000);
      return;
    }
    const errCard = createElement("div", "card error-card");
    const retry = createElement("button", "btn-chip", "Retry weather");
    retry.type = "button";
    retry.addEventListener("click", () => loadLocationFog(place, false, nameReady));
    errCard.append(createElement("p", "", error.message || "Unable to load weather."), retry);
    container.className = "";
    container.replaceChildren(errCard);
  }
}

function drawSampleMarkers(layer, samples, labelPrefix = "Checkpoint") {
  const markers = [];
  (samples || []).forEach((sample, idx) => {
    const sampleWeather = sample.weather || {};
    const sampleRisk = riskInfo(sampleWeather.risk_state);
    const placeTitle = sample.placeName || `${labelPrefix} ${idx + 1}`;
    const marker = L.circleMarker([sample.latitude, sample.longitude], {
      bubblingMouseEvents: false,
      radius: 8,
      color: "#0f172a",
      weight: 2,
      fillColor: sampleRisk.color,
      fillOpacity: 0.95,
    }).addTo(layer);

    const popup = createElement("div");
    popup.appendChild(createElement("strong", "", `${placeTitle} (${sample.distance_km.toFixed(1)} km)`));
    popup.appendChild(document.createElement("br"));
    popup.appendChild(document.createTextNode(`${sampleRisk.label} · ${formatVisibility(sampleWeather.visibility)}`));
    if (sample.expected_arrival_iso) {
      popup.appendChild(document.createElement("br"));
      popup.appendChild(document.createTextNode(`ETA: ${formatLocalTime(sample.expected_arrival_iso)}`));
    }
    marker.bindPopup(popup);
    markers.push(marker);
  });
  return markers;
}

function routeTrack(route) {
  let distance = 0;
  return (route.geometry?.coordinates || []).map(([lon, lat], index, coordinates) => {
    if (index) {
      const [previousLon, previousLat] = coordinates[index - 1];
      distance += haversineKm(previousLat, previousLon, lat, lon);
    }
    return { lat, lon, distance };
  });
}

function trackSection(track, start, end) {
  const coordinates = [];
  for (let index = 1; index < track.length; index++) {
    const a = track[index - 1];
    const b = track[index];
    const length = b.distance - a.distance;
    if (b.distance <= start || a.distance >= end || length <= 0) continue;
    for (const distance of [Math.max(start, a.distance), Math.min(end, b.distance)]) {
      const fraction = (distance - a.distance) / length;
      coordinates.push([a.lat + fraction * (b.lat - a.lat), a.lon + fraction * (b.lon - a.lon)]);
    }
  }
  return coordinates;
}

function drawFogSegments(layer, route, samples) {
  const track = routeTrack(route);
  const levels = ["LOW", "MODERATE", "HIGH", "VERY_HIGH"];
  for (let index = 1; index < samples.length; index++) {
    const previous = samples[index - 1];
    const current = samples[index];
    const ranks = [previous, current].map(sample => levels.indexOf(sample.weather?.risk_state));
    const worst = Math.max(...ranks);
    const risk = worst >= 2 || !ranks.includes(-1) ? levels[worst] : "INSUFFICIENT_DATA";
    const end = index === samples.length - 1 ? track.at(-1)?.distance : current.distance_km;
    const path = trackSection(track, previous.distance_km, end);
    if (path.length) {
      const segment = L.polyline(path, { color: riskInfo(risk).color, weight: 6, bubblingMouseEvents: false }).addTo(layer);
      segment.bindPopup(createElement("p", "", `${riskInfo(risk).label} · route km ${previous.distance_km.toFixed(1)}–${current.distance_km.toFixed(1)}. Estimated from checkpoint forecasts.`));
    }
  }
}

function departurePanel(advice) {
  const panel = createElement("div", "route-planning-tool");
  const button = createElement("button", "btn-secondary", "Best Time to Leave");
  button.type = "button";
  const result = createElement("p", "hint");
  result.hidden = true;
  result.setAttribute("role", "status");
  button.addEventListener("click", () => {
    if (advice?.status === "IMPROVED") {
      const time = new Date(advice.departure_iso).toLocaleString([], {
        month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
      });
      const detail = advice.original_heavy_checkpoints > advice.heavy_checkpoints
        ? ` High-risk checkpoints drop from ${advice.original_heavy_checkpoints} to ${advice.heavy_checkpoints}.`
        : " Some visibility forecasts improve along this route.";
      result.textContent = `Leaving ${advice.delay_minutes} minutes later, at ${time}, has a better forecast.${detail}`;
    } else {
      result.textContent = advice?.status === "NO_IMPROVEMENT"
        ? "The available forecasts for leaving 30, 60, or 90 minutes later show no improvement."
        : "There isn’t enough forecast coverage to compare later departures.";
    }
    result.hidden = false;
  });
  panel.append(button, result);
  return panel;
}

function streetViewLink(latitude, longitude) {
  return `https://www.google.com/maps/@?${new URLSearchParams({
    api: "1", map_action: "pano", viewpoint: `${latitude},${longitude}`,
  })}`;
}

function checkpointStreetView(sample) {
  const section = createElement("div", "checkpoint-street-view");
  const link = createElement("a", "btn-chip", "360° Street View ↗");
  link.href = streetViewLink(sample.latitude, sample.longitude);
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  section.append(link, createElement("p", "hint", "Previously captured imagery."));
  return section;
}

function drivingInstruction(step) {
  const maneuver = step.maneuver || {};
  const modifier = (maneuver.modifier || "").replaceAll("_", " ");
  const road = step.road ? ` onto ${step.road}` : "";
  switch (maneuver.type) {
    case "depart": return step.road ? `Start on ${step.road}` : "Start your journey";
    case "arrive": return modifier ? `Arrive at your destination on the ${modifier}` : "Arrive at your destination";
    case "roundabout":
    case "rotary": return `Enter the roundabout${maneuver.exit ? ` and take exit ${maneuver.exit}` : ""}${road}`;
    case "exit roundabout":
    case "exit rotary": return `Exit the roundabout${road}`;
    case "merge": return `Merge${modifier ? ` ${modifier}` : ""}${road}`;
    case "on ramp": return `Take the ramp${modifier ? ` on the ${modifier}` : ""}${road}`;
    case "off ramp": return `Take the exit${step.exit ? ` ${step.exit}` : ""}${modifier ? ` on the ${modifier}` : ""}${road}`;
    case "fork": return `Keep ${modifier || "ahead"} at the fork${road}`;
    default:
      if (modifier === "uturn") return `Make a U-turn${road}`;
      if (modifier && modifier !== "straight") return `Turn ${modifier}${road}`;
      return step.road ? `Continue on ${step.road}` : "Continue ahead";
  }
}

function routeDirections(route) {
  const panel = createElement("details", "card route-directions");
  panel.appendChild(createElement("summary", "card-title", "Turn-by-turn directions"));
  if (!route.directions?.length) {
    panel.appendChild(createElement("p", "hint", "Compare this route again to load driving directions."));
    return panel;
  }
  const list = createElement("ol", "driving-steps");
  const layout = createElement("div", "directions-layout");
  const preview = createElement("div", "directions-preview");
  const mapElement = createElement("div", "directions-map");
  mapElement.setAttribute("aria-label", "Selected turn map");
  preview.appendChild(mapElement);
  let turnMap;
  let turnMarker;
  const showTurn = (step, row) => {
    const location = step.maneuver?.location;
    if (!location || location.length !== 2) return;
    if (!turnMap) {
      turnMap = L.map(mapElement, { scrollWheelZoom: true });
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19, attribution: "&copy; OpenStreetMap contributors",
      }).addTo(turnMap);
      const coordinates = (route.geometry?.coordinates || []).map(([lon, lat]) => [lat, lon]);
      if (coordinates.length) L.polyline(coordinates, { color: "#0b7cd0", weight: 5 }).addTo(turnMap);
      const track = routeTrack(route);
      turnMap.on("click", ({ latlng }) => {
        const match = nearestTrackPoint(track, latlng.lat, latlng.lng);
        const total = track.at(-1)?.distance || 0;
        if (!total || !Number.isFinite(match.distance)) return;
        const distance = match.distance / total * route.distance_km * 1000;
        let travelled = 0;
        let index = 0;
        for (; index < route.directions.length - 1; index++) {
          travelled += route.directions[index].distance_m;
          if (distance <= travelled) break;
        }
        const row = list.children[index];
        showTurn(route.directions[index], row);
        list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - 12;
      });
    }
    turnMap.invalidateSize();
    turnMap.setView([location[1], location[0]], 16);
    turnMarker?.remove();
    turnMarker = L.circleMarker([location[1], location[0]], { radius: 8, color: "#0b7cd0", fillOpacity: 1 }).addTo(turnMap);
    list.querySelectorAll("li").forEach(item => item.classList.toggle("active-turn", item === row));
    list.querySelectorAll("button").forEach(button => button.setAttribute("aria-pressed", String(button.closest("li") === row)));
  };
  panel.addEventListener("toggle", () => {
    if (!panel.open) return;
    requestAnimationFrame(() => {
      if (turnMap) turnMap.invalidateSize();
      else {
        const first = route.directions.findIndex(step => step.maneuver?.location?.length === 2);
        if (first >= 0) showTurn(route.directions[first], list.children[first]);
      }
    });
  });
  for (const step of route.directions) {
    const row = createElement("li");
    const modifier = step.maneuver?.modifier || "";
    const arrow = modifier === "uturn" ? "↶" : modifier.includes("left") ? "↰"
      : modifier.includes("right") ? "↱" : ["roundabout", "rotary"].includes(step.maneuver?.type) ? "↻"
      : step.maneuver?.type === "arrive" ? "●" : "↑";
    const icon = createElement("span", "turn-icon", arrow);
    icon.setAttribute("aria-hidden", "true");
    row.appendChild(icon);
    row.appendChild(createElement("strong", "", drivingInstruction(step)));
    const distance = step.distance_m >= 1000 ? `${(step.distance_m / 1000).toFixed(1)} km` : `${Math.round(step.distance_m)} m`;
    if (step.maneuver?.type !== "arrive") {
      row.appendChild(createElement("p", "hint", `${distance} · ${step.duration_seconds < 60 ? "under 1 min" : formatDuration(step.duration_seconds / 60)}`));
    }
    const location = step.maneuver?.location;
    if (location?.length === 2) {
      const show = createElement("button", "btn-chip", "View turn");
      show.type = "button";
      show.setAttribute("aria-pressed", "false");
      show.addEventListener("click", () => showTurn(step, row));
      row.appendChild(show);
    }
    list.appendChild(row);
  }
  layout.append(list, preview);
  panel.appendChild(layout);
  return panel;
}

function nearestTrackPoint(track, lat, lon) {
  const longitudeScale = Math.cos(lat * Math.PI / 180);
  let nearest = { offset: Infinity };
  for (let index = 1; index < track.length; index++) {
    const a = track[index - 1];
    const b = track[index];
    const dx = (b.lon - a.lon) * longitudeScale;
    const dy = b.lat - a.lat;
    const lengthSquared = dx * dx + dy * dy;
    if (!lengthSquared) continue;
    const fraction = Math.max(0, Math.min(1, ((lon - a.lon) * longitudeScale * dx + (lat - a.lat) * dy) / lengthSquared));
    const offset = haversineKm(lat, lon, a.lat + fraction * dy, a.lon + fraction * (b.lon - a.lon));
    if (offset < nearest.offset) nearest = { offset, distance: a.distance + fraction * (b.distance - a.distance) };
  }
  return nearest;
}

let workingStopEndpoint;

async function mappedStopsBefore(track, start, end) {
  const corridor = trackSection(track, start, end);
  if (!corridor.length) return [];
  let south = 90, north = -90, west = 180, east = -180;
  for (const [lat, lon] of corridor) {
    south = Math.min(south, lat);
    north = Math.max(north, lat);
    west = Math.min(west, lon);
    east = Math.max(east, lon);
  }
  const longitudePadding = 0.006 / Math.max(0.01, Math.cos(Math.max(Math.abs(south), Math.abs(north)) * Math.PI / 180));
  const bounds = [Math.max(-90, south - 0.006), Math.max(-180, west - longitudePadding),
    Math.min(90, north + 0.006), Math.min(180, east + longitudePadding)];
  if (east - west > 180) throw new Error("Stop lookup crosses the international date line");
  const box = `(${bounds.map(value => value.toFixed(5)).join(",")})`;
  const query = `[out:json][timeout:8];(nwr["amenity"~"^(fuel|cafe)$"]${box};nwr["highway"~"^(services|rest_area)$"]${box};);out center;`;
  const globalEndpoint = "https://maps.mail.ru/osm/tools/overpass/api/interpreter";
  let endpoint = globalEndpoint;
  if (south >= 5 && north <= 37 && west >= 65 && east <= 100) {
    endpoint = "https://ovp.dresel.systems/api-as/interpreter";
  } else if (south >= 24 && north <= 50 && west >= -125 && east <= -66) {
    endpoint = "https://ovp.dresel.systems/api-na/interpreter";
  }
  const endpoints = [...new Set([workingStopEndpoint, endpoint, globalEndpoint,
    "https://maps.vk.com/osm/tools/overpass/api/interpreter"].filter(Boolean))];
  let data;
  for (const provider of endpoints) {
    try {
      const response = await fetch(`${provider}?data=${encodeURIComponent(query)}`, {
        signal: AbortSignal.timeout(6500),
      });
      if (!response.ok) continue;
      const payload = await response.json();
      if (payload.remark || !Array.isArray(payload.elements)) continue;
      data = payload;
      workingStopEndpoint = provider;
      break;
    } catch {
      // Try the next provider if this one times out or cannot be reached.
    }
  }
  if (!data) throw new Error("Stop lookup unavailable");
  const places = [];
  for (const item of data.elements) {
    const { lat, lon } = item.center || item;
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || item.tags?.access === "private" || item.tags?.access === "no") continue;
    const match = nearestTrackPoint(track, lat, lon);
    if (match.offset > 0.65 || match.distance < start || match.distance > end) continue;
    const type = item.tags?.amenity === "fuel" ? "Fuel station" : item.tags?.amenity === "cafe" ? "Café" : "Rest area";
    const tags = item.tags || {};
    const name = (tags.name || tags.brand || tags.operator || type).replace(/\s*;\s*/g, " / ");
    if (places.some(place => place.name === name && haversineKm(place.lat, place.lon, lat, lon) < 0.15)) continue;
    const street = [tags["addr:housenumber"], tags["addr:street"] || tags["addr:place"]].filter(Boolean).join(" ");
    const address = tags["addr:full"] || [...new Set([street, tags["addr:suburb"],
      tags["addr:city"] || tags["addr:town"] || tags["addr:village"], tags["addr:postcode"]].filter(Boolean))].join(", ");
    places.push({ lat, lon, name, type, address, hours: tags.opening_hours, distance: match.distance, offset: match.offset });
  }
  return places.sort((a, b) => b.distance - a.distance).slice(0, 4);
}

let stopMapPreview;

function updateStopMapVehicle() {
  const preview = stopMapPreview;
  const position = document.body.classList.contains("journey-view") && state.vehicleMarker?.getLatLng();
  if (!preview?.frame.isConnected) return;
  if (position) {
    preview.vehicle.setLatLng(position).addTo(preview.map);
  } else {
    preview.vehicle.remove();
  }
}

function toggleStopMapPreview(item, button, place, track) {
  if (stopMapPreview?.button === button) {
    stopMapPreview.frame.remove();
    stopMapPreview.note.remove();
    button.setAttribute("aria-expanded", "false");
    button.textContent = "Show on map";
    stopMapPreview.button = null;
    return;
  }
  if (!stopMapPreview) {
    const frame = createElement("div", "inline-stop-map map-frame");
    item.appendChild(frame);
    const map = L.map(frame, { zoomControl: true });
    const focus = createElement("button", "btn-chip", "Zoom to stop");
    focus.type = "button";
    const viewControl = L.control({ position: "topleft" });
    L.DomEvent.disableClickPropagation(focus);
    viewControl.onAdd = () => focus;
    viewControl.addTo(map);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map);
    const note = createElement("p", "route-stop-location", "Blue line: planned route. Pin: stop location. Use a signed entrance or legal turn. Road access from your lane is unverified.");
    stopMapPreview = { frame, map, note, focus, route: L.polyline([], { color: "#0b7cd0", weight: 5 }).addTo(map),
      marker: L.marker([place.lat, place.lon]).addTo(map),
      vehicle: L.circleMarker([0, 0], { radius: 7, color: "#fff", fillColor: "#0b7cd0", fillOpacity: 1 })
        .bindTooltip("Journey position"), button: null };
  }
  const preview = stopMapPreview;
  if (preview.button) {
    preview.button.setAttribute("aria-expanded", "false");
    preview.button.textContent = "Show on map";
  }
  item.append(preview.frame, preview.note);
  preview.frame.setAttribute("aria-label", `Map of ${place.name}`);
  preview.map.invalidateSize({ pan: false });
  preview.route.setLatLngs(track.map(({ lat, lon }) => [lat, lon]));
  const bounds = preview.route.getBounds().extend([place.lat, place.lon]);
  preview.marker.setLatLng([place.lat, place.lon]).unbindTooltip()
    .bindTooltip(createElement("span", "", place.name), { permanent: true, direction: "auto" });
  updateStopMapVehicle();
  if (preview.map.hasLayer(preview.vehicle)) {
    bounds.extend(preview.vehicle.getLatLng());
  }
  const fitStopAndVehicle = () => {
    const position = preview.map.hasLayer(preview.vehicle) ? preview.vehicle.getLatLng() : null;
    const vehicleDistance = position ? nearestTrackPoint(track, position.lat, position.lng).distance : place.distance;
    const from = Number.isFinite(vehicleDistance) ? vehicleDistance : place.distance;
    const nearby = trackSection(track, Math.max(0, Math.min(from, place.distance) - 0.45), Math.max(from, place.distance) + 0.45);
    const stopBounds = L.latLngBounds([...nearby, [place.lat, place.lon]]);
    if (position) stopBounds.extend(position);
    preview.map.fitBounds(stopBounds, { padding: [30, 28], maxZoom: 16, animate: false });
  };
  fitStopAndVehicle();
  preview.focus.textContent = "Full route";
  preview.focus.onclick = () => {
    const zoomIn = preview.focus.textContent !== "Full route";
    if (zoomIn) {
      fitStopAndVehicle();
    } else {
      preview.map.fitBounds(bounds, { padding: [18, 18], maxZoom: 17 });
    }
    preview.focus.textContent = zoomIn ? "Full route" : preview.map.hasLayer(preview.vehicle) ? "Vehicle to stop" : "Zoom to stop";
  };
  preview.button = button;
  button.setAttribute("aria-expanded", "true");
  button.textContent = "Hide map";
}

function stopSearchPanel(route, samples = [], progress = 0) {
  const track = routeTrack(route);
  const panel = createElement("div", "route-planning-tool route-stop-search");
  panel.stopRoute = route;
  const button = createElement("button", "btn-secondary");
  button.type = "button";
  const status = createElement("p", "hint");
  status.setAttribute("role", "status");
  const list = createElement("ul", "route-stop-options");
  const results = [];
  let selectedStopMarker;
  let lastSearch;
  const nextFogDistance = () => {
    if (state.demoDrive?.journey.route === route) {
      const stage = DEMO_STAGES.find(item => item.start > state.demoDrive.elapsed && item.risk === "VERY_HIGH");
      return stage ? track.at(-1).distance * stage.start / DEMO_DURATION_MS : null;
    }
    return samples.find(sample => sample.distance_km >= progress && ["HIGH", "VERY_HIGH"].includes(sample.weather?.risk_state))?.distance_km ?? null;
  };
  panel.refreshStops = (nextSamples, nextProgress) => {
    samples = nextSamples;
    progress = state.demoDrive?.journey.route === route
      ? (track.at(-1)?.distance || 0) * state.demoDrive.elapsed / DEMO_DURATION_MS
      : nextProgress;
    const label = nextFogDistance() !== null ? "Find Stops Before Heavy Fog" : "Show Nearby Fuel & Rest Stops";
    if (button.textContent !== label) button.textContent = label;
    const hadResults = results.length > 0;
    for (let index = results.length - 1; index >= 0; index--) {
      const result = results[index];
      if (result.distance < progress) {
        if (result.item.contains(stopMapPreview?.frame)) {
          stopMapPreview.frame.remove();
          stopMapPreview.button = null;
        }
        if (result.marker === selectedStopMarker) selectedStopMarker = null;
        result.marker?.removeFrom(state.stopLayer);
        result.item.remove();
        results.splice(index, 1);
      } else {
        result.refresh();
      }
    }
    if (hadResults && !results.length) status.textContent = "You passed these stops.";
    if (!results.length && lastSearch && !button.disabled && progress > lastSearch.progress &&
        (hadResults || (progress - lastSearch.progress >= 2 && Date.now() - lastSearch.time >= 12000))) {
      button.click();
    }
  };
  panel.refreshStops(samples, progress);
  button.addEventListener("click", async () => {
    lastSearch = { progress, time: Date.now() };
    const fogDistance = nextFogDistance();
    const limit = fogDistance === null ? track.at(-1)?.distance || 0 : fogDistance - 0.25;
    const isDemo = state.demoDrive?.journey.route === route;
    const demoLookAhead = isDemo ? (track.at(-1)?.distance || 0) * 6000 / DEMO_DURATION_MS : 0;
    const start = progress + Math.min(demoLookAhead, Math.max(0, (limit - progress) / 2));
    if (limit <= start) {
      status.textContent = fogDistance !== null ? "No room to look for a stop before the fog zone." : "No route remaining to search.";
      return;
    }
    button.disabled = true;
    status.textContent = "Looking for mapped places to pull off the road…";
    list.replaceChildren();
    results.length = 0;
    selectedStopMarker = null;
    state.stopLayer?.clearLayers();
    try {
      let places = [];
      for (let offset = 0; offset < 36 && start + offset < limit && !places.length; offset += 12) {
        const segmentStart = Math.max(progress, start + offset);
        const segmentEnd = Math.min(limit, start + offset + 12);
        if (segmentStart >= segmentEnd) continue;
        places = (await mappedStopsBefore(track, segmentStart, segmentEnd)).filter(place => place.distance >= progress);
        if (!panel.isConnected) return;
      }
      if (!panel.isConnected) return;
      status.textContent = places.length
        ? "Mapped places near your route. Check access, parking, and opening hours before choosing a stop."
        : "No mapped stops found in the stretch searched ahead.";
      for (const place of places) {
        const item = document.createElement("li");
        const offset = place.offset < 0.02 ? "Beside the route" : `~${Math.round(place.offset * 1000)} m from the route (straight line)`;
        const positionLabels = [];
        const result = { distance: place.distance, item, refresh: () => {
          const ahead = place.distance - progress;
          const text = `${ahead < 0.05 ? "Near your position on the route" : `${ahead.toFixed(1)} km ${progress > 0 ? "ahead" : "from the route start"}`} · ${offset}`;
          for (const label of positionLabels) if (label.textContent !== text) label.textContent = text;
        } };
        const addressLabels = [];
        const appendDetails = target => {
          const position = createElement("div", "route-stop-location");
          const address = createElement("div", "route-stop-location", place.address || "See map for location");
          addressLabels.push(address);
          positionLabels.push(position);
          target.append(address, position);
          if (place.hours) target.appendChild(createElement("div", "route-stop-location", `Listed hours · ${place.hours}`));
        };
        const heading = createElement("div", "route-stop-heading");
        const label = createElement("span", "");
        label.appendChild(createElement("strong", "", place.name));
        if (place.name !== place.type) label.appendChild(document.createTextNode(` · ${place.type}`));
        heading.appendChild(label);
        item.appendChild(heading);
        appendDetails(item);
        list.appendChild(item);
        if (state.stopLayer) {
          const popup = createElement("div");
          popup.appendChild(createElement("strong", "", place.name));
          appendDetails(popup);
          result.marker = L.circleMarker([place.lat, place.lon], {
            radius: 9, color: "#e2e8f0", weight: 2, fillColor: "#38bdf8", fillOpacity: 1, bubblingMouseEvents: false,
          }).addTo(state.stopLayer).bindPopup(popup).bindTooltip(`${place.type}: ${place.name}`);
          const view = createElement("button", "btn-chip", "Show on map");
          view.type = "button";
          view.setAttribute("aria-expanded", "false");
          view.addEventListener("click", () => {
            selectedStopMarker?.setStyle({ radius: 9, fillColor: "#38bdf8", weight: 2 }).closeTooltip();
            toggleStopMapPreview(item, view, place, track);
            selectedStopMarker = stopMapPreview.button === view ? result.marker : null;
            selectedStopMarker?.setStyle({ radius: 11, fillColor: "#facc15", weight: 3 }).bringToFront().openTooltip();
          });
          heading.appendChild(view);
        }
        results.push(result);
        result.refresh();
        if (!place.address) {
          resolveRemotePlaceName(place.lat, place.lon, true).then(name => {
            if (!item.isConnected || !name) return;
            const area = name.split(", ").slice(0, 2).join(", ");
            for (const label of addressLabels) label.textContent = area.startsWith("Near ") ? area : `Near ${area}`;
          });
        }
      }
    } catch {
      status.textContent = "Stop lookup is temporarily unavailable. Try again later.";
    } finally {
      button.disabled = false;
    }
  });
  panel.append(button, status, list);
  return panel;
}

function drawRouteComparisonOnMap(analysis, selectedIndex) {
  state.routeLayer.clearLayers();
  state.sampleLayer.clearLayers();
  state.sampleMarkers = [];
  const routes = analysis.routes || [];
  let selectedBounds = null;

  routes.forEach((route, index) => {
    const latLngs = (route.geometry?.coordinates || []).map(([lon, lat]) => [lat, lon]);
    if (!latLngs.length) return;

    const isSelected = index === selectedIndex;
    const worstMeta = riskInfo(route.known_worst_risk || route.risk_state);
    const polyline = L.polyline(latLngs, {
      bubblingMouseEvents: false,
      color: isSelected ? "#38bdf8" : worstMeta.color,
      weight: isSelected ? 6 : 4,
      opacity: isSelected ? 0.95 : 0.45,
      dashArray: isSelected ? null : "6 6",
    }).addTo(state.routeLayer);

    polyline.on("click", () => selectAnalyzedRoute(index));
    if (isSelected) {
      selectedBounds = polyline.getBounds();
    }
  });

  const chosen = routes[selectedIndex];
  if (chosen) {
    drawFogSegments(state.routeLayer, chosen, chosen.samples || []);
    state.sampleMarkers = drawSampleMarkers(state.sampleLayer, chosen.samples);
  }

  routes.forEach((route, index) => {
    if (index === selectedIndex) return;
    const coordinates = (route.geometry?.coordinates || []).map(([lon, lat]) => [lat, lon]);
    if (coordinates.length < 2) return;
    L.polyline(coordinates, {
      color: "#ffffff", weight: 22, opacity: 0, bubblingMouseEvents: false,
    }).addTo(state.routeLayer)
      .bindTooltip(`Select Route ${index + 1} · ${route.distance_km.toFixed(1)} km · ${formatDuration(route.duration_mins)}`)
      .on("click", () => selectAnalyzedRoute(index));
  });

  if (selectedBounds && selectedBounds.isValid()) {
    state.map.fitBounds(selectedBounds, { padding: [36, 36] });
  }
}

function selectAnalyzedRoute(index) {
  if (!state.routeAnalysis) return;
  if (state.selectedRouteIndex !== index) state.stopLayer?.clearLayers();
  state.selectedRouteIndex = index;
  enrichRouteCheckpointNames(state.routeAnalysis, index);
  drawRouteComparisonOnMap(state.routeAnalysis, index);
  renderRouteComparisonCards(state.routeAnalysis, index);
}

function renderRouteComparisonCards(analysis, selectedIndex) {
  renderRouteSummary(analysis?.routes?.[selectedIndex]?.samples || []);
  const container = document.getElementById("routes-result");
  const nodes = [];

  (analysis.routes || []).forEach((route, index) => {
    const isSelected = index === selectedIndex;
    const card = createElement("div", `card route-card${isSelected ? " selected" : ""}`);
    card.addEventListener("click", (event) => {
      if (event.target.closest("button, a, details")) return;
      selectAnalyzedRoute(index);
    });

    const header = createElement("div", "card-header");
    const titleWrap = createElement("div");
    titleWrap.appendChild(createElement("h3", "card-title", `Route ${index + 1}${isSelected ? " (Selected)" : ""}`));
    titleWrap.appendChild(
      createElement("p", "card-subtitle", `${route.distance_km.toFixed(1)} km · ${formatDuration(route.duration_mins)}`)
    );
    header.appendChild(titleWrap);

    const badgeRisk = route.risk_state;
    const badgeText =
      route.risk_state === "INSUFFICIENT_DATA" && route.known_worst_risk && route.known_worst_risk !== "INSUFFICIENT_DATA"
        ? `Incomplete (${riskInfo(route.known_worst_risk).label})`
        : riskInfo(badgeRisk).label;
    header.appendChild(createRiskBadge(badgeRisk, badgeText));
    card.appendChild(header);

    const metrics = createElement("div", "metrics-grid");
    const coveragePct = Math.round((route.coverage_fraction || 0) * 100);
    const highRiskPct = Math.round((route.high_risk_sample_fraction || 0) * 100);
    [
      ["Known Worst Risk", riskInfo(route.known_worst_risk).label],
      ["Data Coverage", `${coveragePct}% (${(route.samples || []).length} pts)`],
      ["High/Very High Exposure", `${highRiskPct}% of checkpoints`],
      ["Departure", formatLocalTime(analysis.departure_iso)],
    ].forEach(([label, value]) => {
      const tile = createElement("div", "metric-tile");
      tile.appendChild(createElement("span", "metric-label", label));
      tile.appendChild(createElement("span", "metric-value", value));
      metrics.appendChild(tile);
    });
    card.appendChild(metrics);

    const viewSwitch = createElement("div", "route-view-switch");
    viewSwitch.setAttribute("role", "group");
    viewSwitch.setAttribute("aria-label", `Route ${index + 1} view`);
    const view = route.displayView || "checkpoints";
    for (const [value, label] of [["checkpoints", "Route checkpoints"], ["directions", "Directions"]]) {
      const button = createElement("button", "", label);
      button.type = "button";
      button.setAttribute("aria-pressed", String(view === value));
      button.addEventListener("click", () => {
        route.displayView = value;
        selectAnalyzedRoute(index);
      });
      viewSwitch.appendChild(button);
    }
    card.appendChild(viewSwitch);
    if (isSelected && view === "directions") {
      const directions = routeDirections(route);
      directions.open = true;
      directions.classList.add("embedded-directions");
      card.appendChild(directions);
    }
    if (isSelected && view === "checkpoints") {
      const checkpointView = createElement("div", "route-checkpoint-view route-tab-content");
      checkpointView.tabIndex = 0;
      checkpointView.setAttribute("role", "region");
      checkpointView.setAttribute("aria-label", "Route checkpoints");
      const sectionHeading = createElement("p", "card-subtitle", "Route checkpoints · select a stop for its arrival forecast");
      sectionHeading.style.marginTop = "0.7rem";
      checkpointView.appendChild(sectionHeading);

      const sectionsList = createElement("ol", "route-timeline");
      (route.samples || []).forEach((sample, idx) => {
        const sampleWeather = sample.weather || {};
        const sampleRisk = riskInfo(sampleWeather.risk_state);
        const stop = createElement("li", "route-stop");
        stop.style.setProperty("--stop-color", sampleRisk.color);
        if (idx > 0) {
          const previous = route.samples[idx - 1];
          const minutes = (Date.parse(sample.expected_arrival_iso) - Date.parse(previous.expected_arrival_iso)) / 60000;
          if (Number.isFinite(minutes) && minutes >= 0) {
            const duration = minutes < 1 ? "<1 min" : formatDuration(minutes);
            stop.appendChild(createElement("div", "route-stop-duration", `${duration} drive`));
          }
        }
        const details = createElement("details", "route-stop-details");
        const row = createElement("summary", "section-row");

        const label = sample.placeName || `Checkpoint ${idx + 1}`;
        const nameCol = createElement("span");
        nameCol.appendChild(createElement("strong", "", label));
        nameCol.appendChild(document.createTextNode(` · ${sample.distance_km.toFixed(0)} km`));

        const arrival = new Date(sample.expected_arrival_iso);
        const eta = Number.isNaN(arrival.getTime()) ? "Arrival unavailable" : `ETA ${arrival.toLocaleDateString([], { month: "short", day: "numeric" })} · ${formatLocalTime(sample.expected_arrival_iso)}`;
        nameCol.appendChild(createElement("span", "route-stop-eta section-meta", eta));

        const riskCol = createElement("span", "forecast-risk");
        const dot = createElement("span", "dot");
        dot.style.backgroundColor = sampleRisk.color;
        riskCol.appendChild(dot);
        riskCol.appendChild(document.createTextNode(sampleRisk.label));

        row.appendChild(nameCol);
        row.appendChild(riskCol);

        details.appendChild(row);
        details.appendChild(createCheckpointWeather(sampleWeather));
        details.appendChild(checkpointStreetView(sample));
        details.addEventListener("toggle", () => {
          if (!details.open) return;
          const marker = state.sampleMarkers[idx];
          state.map.setView([sample.latitude, sample.longitude], 11);
          if (marker) marker.openPopup();
        });
        stop.appendChild(details);
        sectionsList.appendChild(stop);
      });
      checkpointView.appendChild(sectionsList);
      checkpointView.appendChild(createSafetyBox(route.known_worst_risk || route.risk_state, analysis.vehicle));
      card.appendChild(checkpointView);
    }

    const actions = createElement("div", "route-actions");
    const inspectBtn = createElement("button", "btn-secondary", "View Checkpoints");
    inspectBtn.type = "button";
    inspectBtn.disabled = !route.samples?.length;
    inspectBtn.addEventListener("click", () => {
      route.displayView = "checkpoints";
      selectAnalyzedRoute(index);
      const firstStop = container.querySelector(".route-card.selected .route-stop summary");
      firstStop?.focus({ preventScroll: true });
      firstStop?.scrollIntoView({ block: "center" });
    });

    const startBtn = createElement("button", "btn-primary", "Start Journey");
    startBtn.type = "button";
    startBtn.addEventListener("click", () => startJourneyFromRoute(index));

    actions.appendChild(inspectBtn);
    actions.appendChild(startBtn);
    card.appendChild(actions);
    nodes.push(card);
  });

  const selectedRoute = analysis.routes?.[selectedIndex];
  if (selectedRoute) {
    const departure = departurePanel(selectedRoute.departure_advice);
    departure.classList.add("card", "route-feature-card");
    nodes.push(departure);
    const stops = stopSearchPanel(selectedRoute, selectedRoute.samples);
    if (stops) {
      stops.classList.add("card", "route-feature-card");
      nodes.push(stops);
    }
  }
  container.replaceChildren(...nodes);
}

function loadAlertHistory() {
  try {
    const saved = JSON.parse(localStorage.getItem("fogsafe-alert-history") || "[]");
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

function saveAlertHistory() {
  try {
    localStorage.setItem("fogsafe-alert-history", JSON.stringify(state.alertHistory.slice(0, 50)));
  } catch {
    // ignore storage quota errors
  }
}

function getAlertPriority(alert) {
  if (alert.priority) return alert.priority;
  const kind = (alert.kind || "").toUpperCase();
  const msg = (alert.message || "").toLowerCase();
  if (kind === "DEPARTURE_TIME" || kind === "FOG_WATCH" || kind === "ADVISORY") return "info";
  if (msg.includes("very high") || msg.includes("severe") || msg.includes("< 200") || msg.includes("critical") ||
      (kind === "DEMO_DRIVE" && msg.includes("urgent warning"))) return "critical";
  return "warning";
}

function clearAlerts() {
  state.alertHistory = [];
  saveAlertHistory();
  renderAlertsFeed();
}

function renderPlannedRouteAlerts() {
  const preview = document.getElementById("alerts-preview");
  if (!preview) return;
  const route = state.routeAnalysis?.routes?.[state.selectedRouteIndex];
  if (!route || state.activeJourney) {
    preview.replaceChildren();
    return;
  }
  const samples = route.samples || [];
  const riskySamples = samples.filter(sample => ["HIGH", "VERY_HIGH", "MODERATE"].includes(sample.weather?.risk_state));
  if (!riskySamples.length) {
    const complete = samples.length && samples.every(sample => sample.weather?.risk_state === "LOW");
    preview.replaceChildren(
      createElement("div", "card alert-card alert-info", complete
        ? "Planned route preview: Low fog risk at all checkpoints."
        : "Planned route preview: Forecast coverage is incomplete. Checkpoint fog risk is unavailable in some areas.")
    );
    return;
  }
  const cards = riskySamples.slice(0, 5).map((sample) => {
    const { risk_state: risk, visibility } = sample.weather;
    const priority = risk === "VERY_HIGH" ? "critical" : "warning";
    const card = createElement("div", `card alert-card${priority === "critical" ? " alert-critical" : ""}`);
    const meta = createElement("div", "alert-meta");
    const left = createElement("span", "");
    left.appendChild(createElement("span", `alert-badge badge-${priority}`, priority));
    left.appendChild(document.createTextNode("ROUTE PREVIEW"));
    meta.appendChild(left);
    meta.appendChild(createElement("span", "", `${sample.distance_km ?? "?"} km`));
    card.appendChild(meta);
    const vis = Number.isFinite(visibility) ? `${Math.round(visibility)} m visibility` : "Low visibility";
    const name = sample.placeName || sample.checkpoint_name || "Checkpoint";
    card.appendChild(createElement("div", "", `${name} · ${vis} (${riskInfo(risk).label})`));
    return card;
  });
  preview.replaceChildren(...cards);
}

function recordAlerts(alerts) {
  const newMessages = [];
  (alerts || []).forEach((item) => {
    if (!item || !item.message || item.status !== "PUBLISHED") return;
    const kind = (item.alert_id || "").split("-")[1] || "ADVISORY";
    const journey = state.activeJourney;
    const risk = worstRiskRank(journey?.aheadSamples || []);
    const guidance = ["PRE_JOURNEY", "UPCOMING_FOG_ZONE"].includes(kind) && vehicleGuidance(journey?.vehicle, risk);
    const message = guidance ? `${item.message} ${guidance}` : item.message;
    state.alertHistory.unshift({
      kind,
      message,
      priority: item.priority,
      time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
    });
    newMessages.push({ kind, message, voiceKey: item.voiceKey || kind, distance: item.distance_km, minutes: item.eta_minutes });
  });
  saveAlertHistory();
  renderAlertsFeed();
  if (newMessages.length) {
    const first = newMessages[0];
    speakAlert(first.message, first.voiceKey, first);
    showBrowserNotification(`FogSafe | ${first.kind.replace(/_/g, " ")}`, first.message);
  }
}

function renderAlertsFeed() {
  renderPlannedRouteAlerts();
  const feed = document.getElementById("alerts-feed");
  if (!state.alertHistory.length) {
    feed.replaceChildren(
      createElement("div", "card empty-state", "No alerts yet.")
    );
    return;
  }

  const filtered = state.alertHistory.filter((alert) => {
    if (state.alertFilter === "all") return true;
    return getAlertPriority(alert) === state.alertFilter;
  });

  if (!filtered.length) {
    feed.replaceChildren(
      createElement("div", "card empty-state", `No ${state.alertFilter} alerts found.`)
    );
    return;
  }

  const cards = filtered.map((alert) => {
    const priority = getAlertPriority(alert);
    const cardClass = priority === "info" ? " alert-info" : priority === "critical" ? " alert-critical" : "";
    const card = createElement("div", `card alert-card${cardClass}`);
    const meta = createElement("div", "alert-meta");
    const left = createElement("span", "");
    left.appendChild(createElement("span", `alert-badge badge-${priority}`, priority));
    left.appendChild(document.createTextNode(alert.kind.replace(/_/g, " ")));
    meta.appendChild(left);
    meta.appendChild(createElement("span", "", alert.time));
    card.appendChild(meta);
    card.appendChild(createElement("div", "", alert.message));
    return card;
  });
  feed.replaceChildren(...cards);
}

function updateVehicleMarker(lat, lon) {
  if (!state.journeyLayer) return;
  if (!state.vehicleMarker) {
    state.vehicleMarker = L.circleMarker([lat, lon], {
      radius: 10,
      color: "#ffffff",
      weight: 3,
      fillColor: "#38bdf8",
      fillOpacity: 1,
    }).addTo(state.journeyLayer);
  } else {
    state.vehicleMarker.setLatLng([lat, lon]);
  }
  state.vehicleMarker.bindPopup(`<strong>${state.demoDrive ? "Demo vehicle · simulated GPS" : "Active Vehicle"}</strong><br>Progress: ${(state.activeJourney?.progressKm || 0).toFixed(1)} km`);
  updateStopMapVehicle();
  renderJourneyStreetView();
}

const journeyStreetView = { key: null, requestedConfig: false, displayed: null };

function renderJourneyStreetView() {
  const card = document.getElementById("journey-street-view");
  const frame = document.getElementById("journey-street-view-frame");
  const status = document.getElementById("journey-street-view-status");
  const position = state.vehicleMarker?.getLatLng();
  const onJourney = document.body.classList.contains("journey-view") && Boolean(state.activeJourney);
  if (onJourney && !journeyStreetView.requestedConfig) {
    journeyStreetView.requestedConfig = true;
    apiJson("/config/maps").then(config => {
      journeyStreetView.key = config.embed_key || "";
    }).catch(() => {
      journeyStreetView.key = "";
    }).finally(renderJourneyStreetView);
  }
  const showCard = onJourney && Boolean(journeyStreetView.key);
  const showFrame = Boolean(showCard && position && journeyStreetView.key);
  card.hidden = !showCard;
  frame.hidden = !showFrame;
  status.hidden = showFrame;
  if (!showFrame && frame.hasAttribute("src")) {
    frame.removeAttribute("src");
    journeyStreetView.displayed = null;
  }
  if (!showCard) return;

  if (!showFrame) status.textContent = "Waiting for a journey position.";
  if (!showFrame) return;

  const previous = journeyStreetView.displayed;
  const now = Date.now();
  const isDemo = Boolean(state.demoDrive);
  const location = `${position.lat.toFixed(5)},${position.lng.toFixed(5)}`;
  // The demo moves several times per second. Hold each panorama long enough to load.
  if (previous?.isDemo === isDemo && (previous.location === location || (isDemo && now - previous.time < 6000))) return;
  const params = new URLSearchParams({ key: journeyStreetView.key, location });
  frame.src = `https://www.google.com/maps/embed/v1/streetview?${params}`;
  journeyStreetView.displayed = { location, time: now, isDemo };
}

function worstRiskRank(samples) {
  const order = { LOW: 0, MODERATE: 1, HIGH: 2, VERY_HIGH: 3 };
  let worst = "INSUFFICIENT_DATA";
  let bestScore = -1;
  (samples || []).forEach((sample) => {
    const risk = sample?.weather?.risk_state;
    if (risk in order && order[risk] > bestScore) {
      bestScore = order[risk];
      worst = risk;
    }
  });
  return worst;
}

function stopLiveGpsTracking() {
  if (state.gpsWatchId !== null && "geolocation" in navigator) {
    navigator.geolocation.clearWatch(state.gpsWatchId);
  }
  state.gpsWatchId = null;
  releaseWakeLock();
}

async function requestWakeLock() {
  if (!("wakeLock" in navigator) || state.wakeLock) return;
  try {
    state.wakeLock = await navigator.wakeLock.request("screen");
    state.wakeLock.addEventListener("release", () => {
      state.wakeLock = null;
    });
  } catch {
    // Wake Lock can be rejected on low battery or unsupported browsers.
  }
}

function releaseWakeLock() {
  if (!state.wakeLock) return;
  state.wakeLock.release().catch(() => {});
  state.wakeLock = null;
}

function formatFogEta(journey, samples) {
  const progressKm = journey.progressKm || 0;
  const nextFog = (samples || []).find(
    (s) => s.distance_km > progressKm && ["MODERATE", "HIGH", "VERY_HIGH"].includes(s.weather?.risk_state)
  );
  if (!nextFog) return null;
  const distKm = Math.max(0.1, nextFog.distance_km - progressKm);
  const speedKmh = journey.speedKmh;
  if (typeof journey.etaMinutes === "number" && journey.etaMinutes >= 1 && speedKmh && speedKmh >= 5) {
    return `Next fog zone in ${distKm.toFixed(1)} km (~${journey.etaMinutes} min at ${Math.round(speedKmh)} km/h)`;
  }
  if (speedKmh && speedKmh >= 5) {
    const mins = Math.max(1, Math.round((distKm / speedKmh) * 60));
    return `Next fog zone in ${distKm.toFixed(1)} km (~${mins} min at ${Math.round(speedKmh)} km/h)`;
  }
  return `Next fog zone in ${distKm.toFixed(1)} km`;
}

const DEMO_DURATION_MS = 120000;
const DEMO_STAGES = [
  { start: 0, visibility: 3000, label: "Clear section", speed: 65, risk: "LOW",
    notice: { voiceKey: "DEMO_START", priority: "info", message: "Demo drive started. Simulated GPS is moving along your selected road." } },
  { start: 35000, warningLead: 21000, visibility: 700, label: "Mist section", speed: 42, risk: "MODERATE",
    warning: { voiceKey: "DEMO_MIST", priority: "warning", message: "Demo warning: mist ahead. Sample visibility is 700 metres. Increase following distance." } },
  { start: 65000, warningLead: 27000, visibility: 120, label: "Dense fog section", speed: 25, risk: "VERY_HIGH",
    warning: { voiceKey: "DEMO_DENSE_FOG", priority: "critical", message: "Demo urgent warning: dense fog ahead. Sample visibility is 120 metres. Consider waiting in a place away from traffic." } },
  { start: 90500, visibility: 4000, label: "Clear section", speed: 70, risk: "LOW",
    notice: { voiceKey: "DEMO_CLEAR", priority: "info", message: "Demo update: you have passed the simulated fog zone. Sample visibility has improved to 4 kilometres." } },
];

function stopDemoDrive() {
  const demo = state.demoDrive;
  if (!demo) return;
  clearInterval(demo.timer);
  Object.assign(demo.journey, demo.original);
  state.demoDrive = null;
  state.journeyLayer.clearLayers();
  state.vehicleMarker = null;
  const { route, aheadSamples } = demo.journey;
  const samples = aheadSamples || route.samples;
  if (demo.livePosition) {
    drawFogSegments(state.journeyLayer, route, samples);
    drawSampleMarkers(state.journeyLayer, samples, "Ahead");
    updateVehicleMarker(demo.livePosition.lat, demo.livePosition.lng);
  }
  renderRouteSummary(samples, true);
  renderFogWatch();
}

function startDemoDrive() {
  if (!state.activeJourney) return;
  stopDemoDrive();
  stopLiveGpsTracking();
  const journey = state.activeJourney;
  const track = routeTrack(journey.route);
  const total = track.at(-1)?.distance || 0;
  if (!total) {
    renderActiveJourneyPanel("Choose a route with road geometry to run a demo.");
    return;
  }
  const demo = {
    journey, elapsed: 0, stage: null, warning: null, paused: false, lastTick: performance.now(),
    livePosition: state.vehicleMarker?.getLatLng(),
    original: { route: journey.route, progressKm: journey.progressKm,
      hasGpsPosition: journey.hasGpsPosition, aheadSamples: journey.aheadSamples,
      speedKmh: journey.speedKmh, etaMinutes: journey.etaMinutes },
  };
  state.demoDrive = demo;
  journey.etaMinutes = null;
  const stageAt = elapsed => DEMO_STAGES.findLast(stage => stage.start <= elapsed);
  const samples = journey.route.samples.map(sample => {
    const fraction = sample.distance_km / (journey.route.samples.at(-1)?.distance_km || 1);
    const { visibility, risk } = stageAt(fraction * DEMO_DURATION_MS);
    return { ...sample, weather: { visibility,
      risk_state: risk,
      source: "DEMO", data_kind: "SIMULATED", timestamp_iso: new Date().toISOString() } };
  });
  journey.route = { ...journey.route, samples };
  state.journeyLayer.clearLayers();
  state.vehicleMarker = null;
  DEMO_STAGES.forEach((stage, index) => {
    const end = DEMO_STAGES[index + 1]?.start ?? DEMO_DURATION_MS;
    const path = trackSection(track, total * stage.start / DEMO_DURATION_MS, total * end / DEMO_DURATION_MS);
    L.polyline(path, { color: riskInfo(stage.risk).color, weight: 6, bubblingMouseEvents: false })
      .addTo(state.journeyLayer).bindPopup(`Demo ${stage.label.toLowerCase()} · ${formatVisibility(stage.visibility)}`);
  });
  drawSampleMarkers(state.journeyLayer, samples, "Demo checkpoint");
  const symbols = { car: "directions_car", bike: "two_wheeler", truck: "local_shipping" };
  state.vehicleMarker = L.marker([track[0].lat, track[0].lon], {
    icon: L.divIcon({ className: "demo-vehicle-marker",
      html: `<span class="material-symbols-outlined">${symbols[journey.vehicle] || symbols.car}</span>`,
      iconSize: [34, 34], iconAnchor: [17, 17] }),
  }).addTo(state.journeyLayer);
  state.map.fitBounds(track.map(point => [point.lat, point.lon]), { padding: [30, 30] });
  const tick = () => {
    if (state.demoDrive !== demo) return;
    const now = performance.now();
    const delta = Math.min(1000, now - demo.lastTick);
    demo.lastTick = now;
    if (demo.paused) return;
    demo.elapsed = Math.min(DEMO_DURATION_MS, demo.elapsed + delta);
    const fraction = demo.elapsed / DEMO_DURATION_MS;
    const distance = total * fraction;
    let index = track.findIndex(point => point.distance >= distance);
    index = Math.max(1, index);
    const a = track[index - 1], b = track[index];
    const part = (distance - a.distance) / (b.distance - a.distance || 1);
    const lat = a.lat + (b.lat - a.lat) * part;
    const lon = a.lon + (b.lon - a.lon) * part;
    journey.progressKm = journey.route.distance_km * fraction;
    journey.hasGpsPosition = true;
    journey.aheadSamples = samples.filter(sample => sample.distance_km >= samples.at(-1).distance_km * fraction);
    const stage = stageAt(demo.elapsed);
    const upcoming = DEMO_STAGES.find(item => item.start > demo.elapsed);
    const secondsToNext = upcoming ? Math.ceil((upcoming.start - demo.elapsed) / 1000) : null;
    const warning = upcoming?.warning && upcoming.start - demo.elapsed <= upcoming.warningLead ? upcoming.warning : null;
    const announcement = warning && warning !== demo.warning ? warning
      : stage !== demo.stage ? stage.notice : null;
    journey.speedKmh = stage.speed;
    if (stage !== demo.stage || warning !== demo.warning) {
      demo.stage = stage;
      demo.warning = warning;
      renderActiveJourneyPanel();
    }
    if (announcement) {
      recordAlerts([{ alert_id: `demo-DEMO_DRIVE-${Date.now()}`, status: "PUBLISHED", ...announcement }]);
    }
    updateVehicleMarker(lat, lon);
    if (!state.map.getBounds().contains([lat, lon])) state.map.panTo([lat, lon]);
    const progress = document.querySelector("#journey-status .card-subtitle");
    if (progress) progress.textContent = `Demo · ${journey.progressKm.toFixed(1)} of ${journey.route.distance_km.toFixed(1)} km · ${Math.round(fraction * 100)}%`;
    const fill = document.querySelector("#journey-status .progress-fill");
    if (fill) fill.style.width = `${fraction * 100}%`;
    const conditions = document.getElementById("demo-conditions");
    if (conditions) {
      const timing = warning ? ` · ${upcoming.label} in ${secondsToNext} s` : "";
      conditions.textContent = `Sample visibility here: ${stage.visibility} m · ${stage.label} · ${stage.speed} km/h${timing}`;
    }
    renderRouteSummary(journey.aheadSamples, true);
    if (fraction >= 1) {
      clearInterval(demo.timer);
      demo.paused = true;
      renderActiveJourneyPanel("Demo complete.");
    }
  };
  demo.timer = setInterval(tick, 250);
  tick();
}

function toggleLiveGpsTracking() {
  if (state.demoDrive) stopDemoDrive();
  if (state.gpsWatchId !== null) {
    stopLiveGpsTracking();
    renderActiveJourneyPanel();
    return;
  }
  if (!("geolocation" in navigator)) {
    renderActiveJourneyPanel("Browser geolocation is unavailable. You can still preview route checkpoints.");
    return;
  }

  state.lastGpsSentAt = 0;
  state.lastGpsCoords = null;
  requestWakeLock();
  state.gpsWatchId = navigator.geolocation.watchPosition(
    (pos) => {
      if (typeof pos.coords.accuracy === "number" && pos.coords.accuracy > 100) return;
      const now = Date.now();
      const lat = pos.coords.latitude;
      const lon = pos.coords.longitude;
      const movedKm = state.lastGpsCoords
        ? haversineKm(state.lastGpsCoords.lat, state.lastGpsCoords.lon, lat, lon)
        : Infinity;
      if (now - state.lastGpsSentAt < 15000 && movedKm < 0.1) return;
      state.lastGpsSentAt = now;
      state.lastGpsCoords = { lat, lon };
      postJourneyPosition(lat, lon, pos.coords.speed, pos.coords.accuracy);
    },
    (err) => {
      stopLiveGpsTracking();
      renderActiveJourneyPanel(`Live GPS stopped (${err.message}). You can still preview route checkpoints.`);
    },
    { enableHighAccuracy: true, maximumAge: 10000, timeout: 10000 }
  );
  renderActiveJourneyPanel();
}

function renderActiveJourneyPanel(errorText) {
  renderJourneyStreetView();
  document.getElementById("briefing-gps").disabled = !state.activeJourney || Boolean(state.demoDrive);
  document.getElementById("gps-help").hidden = Boolean(state.activeJourney);
  const statusEl = document.getElementById("journey-status");
  const journey = state.activeJourney;
  if (!journey) {
    statusEl.className = "card empty-state";
    statusEl.textContent = "No active journey yet. Compare routes and click Start Journey on one.";
    return;
  }

  const totalKm = journey.route.distance_km || 0;
  const progressKm = journey.progressKm || 0;
  const pct = totalKm > 0 ? Math.min(100, Math.round((progressKm / totalKm) * 100)) : 0;
  const currentSamples = journey.aheadSamples || journey.route.samples || [];
  const demoStage = state.demoDrive?.stage;
  const activeRisk = demoStage?.risk || worstRiskRank(currentSamples);
  const riskLabel = `${demoStage ? "Here" : "Ahead"} · ${riskInfo(activeRisk).label}`;

  const card = createElement("div", "card journey-card");
  const header = createElement("div", "card-header");
  const titleWrap = createElement("div");
  titleWrap.appendChild(createElement("h3", "card-title", journey.label || "Active Journey"));
  titleWrap.appendChild(
    createElement("p", "card-subtitle", journey.hasGpsPosition
      ? `${progressKm.toFixed(1)} of ${totalKm.toFixed(1)} km · ${pct}% along route`
      : `${totalKm.toFixed(1)} km · Waiting for an on-route GPS position`)
  );
  header.appendChild(titleWrap);
  header.appendChild(createRiskBadge(activeRisk, riskLabel));
  card.appendChild(header);
  if (state.demoDrive) {
    const banner = createElement("div", "notice notice-warn", "Demo Drive · Simulated GPS and weather");
    banner.setAttribute("role", "status");
    card.appendChild(banner);
    const { stage, warning } = state.demoDrive;
    const conditions = createElement("p", "demo-conditions", `Sample visibility here: ${stage.visibility} m · ${stage.label} · ${stage.speed} km/h`);
    conditions.id = "demo-conditions";
    card.appendChild(conditions);
    if (!warning && DEMO_STAGES.some(upcoming => upcoming.start > stage.start && upcoming.risk === "VERY_HIGH")) {
      card.appendChild(createElement("p", "hint", "Very high risk farther ahead on the demo route."));
    }
    if (warning) {
      const notice = createElement("p", "notice notice-warn", warning.message);
      notice.setAttribute("role", "status");
      card.appendChild(notice);
    }
  }

  const track = createElement("div", "progress-track");
  const fill = createElement("div", "progress-fill");
  fill.style.width = `${pct}%`;
  track.appendChild(fill);
  card.appendChild(track);

  const actions = createElement("div", "route-actions");
  const gpsBtn = createElement("button", "btn-secondary", "Check GPS Once");
  gpsBtn.type = "button";
  gpsBtn.addEventListener("click", sendBrowserGpsPosition);

  const watchActive = state.gpsWatchId !== null;
  const watchBtn = createElement(
    "button",
    watchActive ? "btn-secondary active-toggle" : "btn-primary",
    watchActive ? "Stop Live GPS" : "Start Live GPS"
  );
  watchBtn.type = "button";
  watchBtn.addEventListener("click", toggleLiveGpsTracking);

  actions.appendChild(watchBtn);
  actions.appendChild(gpsBtn);
  const demoBtn = createElement("button", "btn-secondary", state.demoDrive ? "Restart Demo" : "Demo Drive");
  demoBtn.type = "button";
  demoBtn.addEventListener("click", startDemoDrive);
  actions.appendChild(demoBtn);
  if (state.demoDrive) {
    const pause = createElement("button", "btn-secondary", state.demoDrive.paused ? "Resume Demo" : "Pause Demo");
    pause.type = "button";
    pause.addEventListener("click", () => {
      state.demoDrive.paused = !state.demoDrive.paused;
      renderActiveJourneyPanel();
    });
    const exit = createElement("button", "btn-secondary", "Exit Demo");
    exit.type = "button";
    exit.addEventListener("click", () => { stopDemoDrive(); renderActiveJourneyPanel(); });
    actions.append(pause, exit);
    watchBtn.disabled = true;
    gpsBtn.disabled = true;
  }
  card.appendChild(actions);

  if (!state.demoDrive && journey.hasGpsPosition) {
    const etaText = formatFogEta(journey, currentSamples);
    if (etaText) card.appendChild(createElement("p", "hint", etaText));
  }

  card.appendChild(createSafetyBox(activeRisk, journey.vehicle));
  const openStopPanel = statusEl.querySelector(".route-stop-search");
  const stops = openStopPanel?.stopRoute === journey.route ? openStopPanel : stopSearchPanel(journey.route, currentSamples, progressKm);
  stops.refreshStops(currentSamples, progressKm);
  if (stops) card.appendChild(stops);

  if (errorText) {
    const notice = createElement("div", "notice notice-warn", errorText);
    notice.setAttribute("role", "status");
    card.appendChild(notice);
  }

  statusEl.className = "";
  statusEl.replaceChildren(...(state.demoDrive ? [card] : [card, renderJourneyPreview(journey), routeDirections(journey.route)]));
}

async function startJourneyFromRoute(routeIndex) {
  if (!state.routeAnalysis) return;
  stopDemoDrive();
  stopLiveGpsTracking();
  selectAnalyzedRoute(routeIndex);
  activateTab("journey-panel");
  window.scrollTo({ top: 0, left: 0, behavior: "instant" });

  const statusEl = document.getElementById("journey-status");
  statusEl.className = "card empty-state";
  statusEl.textContent = `Starting journey on Route ${routeIndex + 1}...`;

  try {
    const analysisDeparture = new Date(state.routeAnalysis.departure_iso);
    const now = new Date();
    const safeDeparture = analysisDeparture < now ? now : analysisDeparture;

    const journey = await apiJson("/journeys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        origin: state.routeAnalysis.origin,
        destination: state.routeAnalysis.destination,
        departure_iso: safeDeparture.toISOString(),
        route_index: routeIndex,
      }),
    });

    const analyzedSamples = state.routeAnalysis.routes?.[routeIndex]?.samples || [];
    if (journey.route?.samples) {
      journey.route.samples.forEach((sample, idx) => {
        const match = analyzedSamples.find(point => point.latitude === sample.latitude && point.longitude === sample.longitude);
        sample.placeName = match?.placeName || immediateCheckpointLabel(
          sample, idx, journey.route.samples.length, state.routeAnalysis.originLabel, state.routeAnalysis.destinationLabel
        );
      });
    }

    state.activeJourney = {
      ...journey,
      vehicle: state.routeAnalysis.vehicle,
      progressKm: 0,
      aheadSamples: journey.route?.samples || [],
      label: `${state.routeAnalysis.originLabel} → ${state.routeAnalysis.destinationLabel}`,
    };
    state.alertHistory = [];
    state.journeyLayer.clearLayers();
    state.stopLayer?.clearLayers();
    state.vehicleMarker = null;

    if (journey.alert) {
      recordAlerts([journey.alert]);
    } else {
      renderAlertsFeed();
    }
    renderActiveJourneyPanel();
  } catch (error) {
    statusEl.className = "";
    statusEl.replaceChildren(createElement("div", "card error-card", `Could not start journey: ${error.message}`));
  }
}

async function postJourneyPosition(latitude, longitude, speedMs = null, accuracyM = null) {
  if (state.demoDrive) return;
  const journey = state.activeJourney;
  if (!journey) return;
  if (typeof speedMs === "number" && Number.isFinite(speedMs) && speedMs >= 0) {
    journey.speedKmh = speedMs * 3.6;
  }

  const payload = {
    latitude,
    longitude,
    timestamp_iso: new Date().toISOString(),
  };
  if (typeof speedMs === "number" && Number.isFinite(speedMs) && speedMs >= 0) {
    payload.speed_ms = speedMs;
  }
  if (typeof accuracyM === "number" && Number.isFinite(accuracyM) && accuracyM >= 0) {
    payload.accuracy_m = accuracyM;
  }

  try {
    const result = await apiJson(`/journeys/${encodeURIComponent(journey.journey_id)}/position`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (journey !== state.activeJourney || state.demoDrive) return;

    const originalSamples = journey.route?.samples || [];
    const refreshed = (result.samples || []).map((sample) => {
      const match = originalSamples.find((orig) => Math.abs(orig.distance_km - sample.distance_km) < 0.05);
      return match?.placeName ? { ...sample, placeName: match.placeName } : sample;
    });

    journey.progressKm = Math.max(journey.progressKm || 0, result.progress_km || 0);
    if (typeof result.speed_kmh === "number") journey.speedKmh = result.speed_kmh;
    journey.etaMinutes = typeof result.eta_minutes === "number" ? result.eta_minutes : null;
    journey.hasGpsPosition = true;
    journey.aheadSamples = refreshed;
    state.journeyLayer.clearLayers();
    state.vehicleMarker = null;
    drawFogSegments(state.journeyLayer, journey.route, refreshed);
    drawSampleMarkers(state.journeyLayer, refreshed, "Ahead");
    updateVehicleMarker(latitude, longitude);
    state.map.panTo([latitude, longitude]);

    recordAlerts(result.alerts);
    renderRouteSummary(refreshed, true);
    checkFogWatch(journey, refreshed);
    renderActiveJourneyPanel();
  } catch (error) {
    if (journey !== state.activeJourney) return;
    const message = !navigator.onLine || error instanceof TypeError
      ? "Offline — showing last known fog forecast. Live updates will resume when signal returns."
      : error.message.includes("within 500 metres")
      ? "You’re outside the planned route. GPS progress updates when your location is within 500 m of the route. Use checkpoint preview to explore the route from here."
      : `Position check failed: ${error.message}`;
    renderActiveJourneyPanel(message);
  }
}

function renderJourneyPreview(journey) {
  const card = createElement("section", "card journey-card");
  const label = createElement("label", "card-title", "Preview a checkpoint");
  label.htmlFor = "journey-checkpoint";
  const select = createElement("select", "journey-checkpoint");
  select.id = label.htmlFor;
  const samples = journey.route.samples || [];
  const placeholder = createElement("option", "", "Choose a stop");
  placeholder.value = "";
  select.appendChild(placeholder);
  samples.forEach((sample, index) => {
    const name = sample.placeName || `Checkpoint ${index + 1}`;
    const option = createElement("option", "", `${name} · ${Math.round(sample.distance_km)} km`);
    option.value = String(index);
    select.appendChild(option);
  });
  const forecast = createElement("div", "journey-preview");
  let previewRequest = 0;
  const renderForecast = () => {
    const request = ++previewRequest;
    const sample = samples[select.value];
    forecast.replaceChildren();
    if (!sample) return;
    const localDate = new Date(sample.expected_arrival_iso).toLocaleDateString([], { month: "short", day: "numeric" });
    forecast.appendChild(createElement("h3", "checkpoint-section-title", "Predicted Weather at Arrival"));
    forecast.appendChild(createElement("p", "hint", `Expected arrival: ${localDate}, ${formatLocalTime(sample.expected_arrival_iso)} · Open-Meteo visibility prediction`));
    forecast.appendChild(createCheckpointWeather(sample.weather || {}));
    forecast.appendChild(checkpointStreetView(sample));
    const current = createElement("section", "journey-current-weather");
    current.appendChild(createElement("h3", "checkpoint-section-title", "Current Weather (Live Now)"));
    current.appendChild(createElement("p", "hint", "Loading current weather at this checkpoint…"));
    forecast.appendChild(current);
    const query = new URLSearchParams({
      latitude: String(sample.latitude), longitude: String(sample.longitude),
    });
    apiJson(`/weather?${query}`).then(data => {
      if (request !== previewRequest || !current.isConnected) return;
      const weather = data.weather || {};
      const stamp = new Date(weather.timestamp_iso);
      const time = Number.isNaN(stamp.getTime()) ? "Time unavailable" : stamp.toLocaleString();
      current.replaceChildren(
        createElement("h3", "checkpoint-section-title", "Current Weather (Live Now)"),
        createElement("p", "hint", `Observed: ${time} (your timezone) · Visibility from nearby airport reports; other readings from Open-Meteo`),
        createCheckpointWeather(weather)
      );
    }).catch(() => {
      if (request !== previewRequest || !current.isConnected) return;
      current.replaceChildren(
        createElement("h3", "checkpoint-section-title", "Current Weather (Live Now)"),
        createElement("p", "hint", "Current weather is temporarily unavailable for this checkpoint.")
      );
    });
  };
  select.value = journey.previewIndex ?? "";
  select.addEventListener("change", () => {
    journey.previewIndex = select.value;
    renderForecast();
    const sample = samples[select.value];
    if (sample) state.map.setView([sample.latitude, sample.longitude], 10);
  });
  select.disabled = !samples.length;
  if (!samples.length) forecast.textContent = "No route checkpoints are available.";
  else renderForecast();
  card.append(label, select, forecast);
  return card;
}

function createCheckpointWeather(weather) {
  const readings = createElement("div", "metrics-grid route-stop-weather");
  for (const metric of DASHBOARD_METRICS) {
    const tile = createElement("div", "metric-tile");
    tile.appendChild(createElement("span", "metric-label", metric.label));
    const value = createElement("span", "metric-value", metricReading(metric, weather));
    if (metric.field === "wind_speed_10m") addWindArrow(value, weather);
    tile.appendChild(value);
    readings.appendChild(tile);
  }
  return readings;
}

function sendBrowserGpsPosition() {
  if (state.demoDrive) return;
  if (!("geolocation" in navigator)) {
    renderActiveJourneyPanel("Browser geolocation is unavailable. You can still preview route checkpoints.");
    return;
  }
  navigator.geolocation.getCurrentPosition(
    (pos) => postJourneyPosition(pos.coords.latitude, pos.coords.longitude, pos.coords.speed, pos.coords.accuracy),
    (err) => renderActiveJourneyPanel(`GPS unavailable (${err.message}). You can still preview route checkpoints.`),
    { enableHighAccuracy: true, timeout: 5000 }
  );
}

async function handleRouteSubmit(event) {
  event.preventDefault();
  const originText = document.getElementById("origin-query").value.trim();
  const destText = document.getElementById("destination-query").value.trim();
  const date = document.getElementById("departure-date").value;
  const time = document.getElementById("departure-time").value;
  const vehicle = document.getElementById("route-vehicle").value;
  const container = document.getElementById("routes-result");

  container.replaceChildren(createElement("div", "card empty-state", "Geocoding places and analyzing road routes..."));

  try {
    const departureDate = new Date(`${date}T${time}`);
    if (Number.isNaN(departureDate.getTime())) {
      throw new Error("Please select a valid departure date and time.");
    }
    const [originPlace, destPlace] = await Promise.all([
      geocodePlace(originText, "origin-query"), geocodePlace(destText, "destination-query"),
    ]);

    const analysis = await apiJson("/routes/compare", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        origin: { latitude: originPlace.latitude, longitude: originPlace.longitude },
        destination: { latitude: destPlace.latitude, longitude: destPlace.longitude },
        departure_iso: departureDate.toISOString(),
        compare_departures: true,
      }),
    });

    state.routeAnalysis = {
      ...analysis,
      vehicle,
      originLabel: originPlace.name,
      destinationLabel: destPlace.name,
    };
    state.selectedRouteIndex = 0;
    rememberRoute(originPlace, destPlace, vehicle);
    state.stopLayer?.clearLayers();
    document.getElementById("export-briefing").disabled = !analysis.routes.length;
    document.getElementById("export-help").hidden = Boolean(analysis.routes.length);

    enrichRouteCheckpointNames(state.routeAnalysis, 0);
    drawRouteComparisonOnMap(state.routeAnalysis, 0);
    renderRouteComparisonCards(state.routeAnalysis, 0);
    renderPlannedRouteAlerts();
  } catch (error) {
    container.replaceChildren(createElement("div", "card error-card", `Route analysis failed: ${error.message}`));
  }
}

function recentRoutes() {
  try {
    const rows = JSON.parse(localStorage.getItem("fogsafe-routes") || "[]");
    return Array.isArray(rows) ? rows.filter(row => row && typeof row.name === "string" &&
      [row.origin, row.destination].every(place => place && typeof place.name === "string" &&
        Number.isFinite(place.latitude) && Math.abs(place.latitude) <= 90 &&
        Number.isFinite(place.longitude) && Math.abs(place.longitude) <= 180)) : [];
  } catch { return []; }
}

function storeRoutes(routes) {
  try {
    localStorage.setItem("fogsafe-routes", JSON.stringify(routes));
    document.getElementById("route-storage-status").textContent = "";
    renderRecentRoutes();
    return true;
  } catch {
    document.getElementById("route-storage-status").textContent = "Browser storage is unavailable. This route could not be saved.";
    return false;
  }
}

function rememberRoute(origin, destination, vehicle) {
  const key = JSON.stringify([origin.latitude, origin.longitude, destination.latitude, destination.longitude]);
  const rows = recentRoutes();
  const previous = rows.find(row => row.key === key);
  const recent = { key, origin, destination, vehicle,
    name: previous?.name || `${origin.name.split(",")[0]} → ${destination.name.split(",")[0]}`,
    bookmarked: previous?.bookmarked || false };
  const others = rows.filter(row => row.key !== key);
  const bookmarks = others.filter(row => row.bookmarked);
  storeRoutes([recent, ...bookmarks, ...others.filter(row => !row.bookmarked).slice(0, 5)]);
}

function renderRecentRoutes() {
  const list = document.getElementById("saved-routes");
  if (!list) return;
  const rows = recentRoutes();
  list.replaceChildren();
  if (!rows.length) list.appendChild(createElement("p", "hint", "No recent or saved routes."));
  for (const row of rows) {
    const entry = createElement("div", "saved-route");
    const check = createElement("button", "btn-secondary", `${row.bookmarked ? "Saved" : "Recent"} · ${row.name} · Check now`);
    check.type = "button";
    check.addEventListener("click", async () => {
      check.disabled = true;
      activateTab("route-panel");
      for (const [id, place] of [["origin-query", row.origin], ["destination-query", row.destination]]) {
        document.getElementById(id).value = place.name;
        selectedPlaces.set(place.name.toLowerCase(), place);
      }
      const now = new Date();
      const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString();
      document.getElementById("departure-date").value = local.slice(0, 10);
      document.getElementById("departure-time").value = local.slice(11, 16);
      document.getElementById("route-vehicle").value = ["car", "bike", "truck"].includes(row.vehicle) ? row.vehicle : "car";
      try { await handleRouteSubmit({ preventDefault() {} }); }
      finally { check.disabled = false; }
    });
    const save = createElement("button", "btn-chip", row.bookmarked ? "Rename" : "Save commute");
    save.type = "button";
    save.addEventListener("click", () => {
      const name = window.prompt("Name this commute, for example Home → Office", row.name);
      if (!name?.trim()) return;
      storeRoutes(recentRoutes().map(item => item.key === row.key ? { ...item, name: name.trim().slice(0, 100), bookmarked: true } : item));
    });
    const remove = createElement("button", "btn-chip", "Remove");
    remove.type = "button";
    remove.setAttribute("aria-label", `Remove ${row.name}`);
    remove.addEventListener("click", () => storeRoutes(recentRoutes().filter(item => item.key !== row.key)));
    entry.append(check, save, remove);
    list.appendChild(entry);
  }
}

function showLocationFeedback(message) {
  const feedback = document.getElementById("location-feedback");
  feedback.textContent = message;
  feedback.hidden = !message;
}

function savedWeatherPlaces() {
  try {
    const places = JSON.parse(localStorage.getItem("fogsafe-places") || "[]");
    return Array.isArray(places) ? places : [];
  } catch {
    return [];
  }
}

function renderSavedPlaces() {
  const list = document.getElementById("saved-places");
  const places = savedWeatherPlaces();
  list.hidden = false;
  list.replaceChildren(createElement("span", "hint", "Saved"));
  for (const place of places) {
    const button = createElement("button", "btn-chip", place.name);
    button.type = "button";
    button.setAttribute("aria-pressed", String(state.weatherPlace?.latitude === place.latitude && state.weatherPlace?.longitude === place.longitude));
    button.addEventListener("click", () => openWeatherPlace(place));
    list.appendChild(button);
  }
  const add = createElement("button", "btn-chip", "+ Add place");
  add.type = "button";
  add.addEventListener("click", () => {
    if (state.weatherPlace && saveWeatherPlace(state.weatherPlace)) {
      showLocationFeedback("Place saved.");
    } else {
      document.getElementById("location-query").focus();
      showLocationFeedback("Check a place first to save it.");
    }
  });
  list.appendChild(add);
}

function saveWeatherPlace(place) {
  const recent = savedWeatherPlaces().filter(item => item.latitude !== place.latitude || item.longitude !== place.longitude);
  try {
    localStorage.setItem("fogsafe-places", JSON.stringify([place, ...recent].slice(0, 5)));
    renderSavedPlaces();
    return true;
  } catch {
    showLocationFeedback("This browser could not save the place.");
    return false;
  }
}

function openWeatherPlace(place) {
  stopWeatherLocation?.();
  const resolveName = !place.name;
  if (resolveName) place.name = `${place.latitude.toFixed(4)}, ${place.longitude.toFixed(4)}`;
  state.weatherPlace = place;
  selectedPlaces.set(place.name.toLowerCase(), place);
  document.getElementById("location-query").value = place.name;
  showLocationFeedback(Number.isFinite(place.accuracy)
    ? `Using your device location · accuracy about ${Math.ceil(place.accuracy)} m` : "");
  renderSavedPlaces();
  const nameReady = resolveName ? resolveRemotePlaceName(place.latitude, place.longitude, true).then(name => {
    const input = document.getElementById("location-query");
    if (!name || state.weatherPlace !== place) return;
    if (input.value === place.name) input.value = name;
    place.name = name;
    selectedPlaces.set(name.toLowerCase(), place);
  }) : null;
  return loadLocationFog(place, false, nameReady);
}

let stopWeatherLocation;

function useWeatherLocation() {
  if (!navigator.geolocation) {
    showLocationFeedback("Location access is unavailable. Search for a place instead.");
    return;
  }
  const button = document.getElementById("use-location");
  button.disabled = true;
  showLocationFeedback("Finding your location...");
  let best;
  let watchId;
  let timer;
  const stop = () => {
    navigator.geolocation.clearWatch(watchId);
    clearTimeout(timer);
    stopWeatherLocation = null;
    button.disabled = false;
  };
  const finish = () => {
    if (stopWeatherLocation !== stop) return;
    stop();
    if (best) {
      const { latitude, longitude, accuracy } = best;
      openWeatherPlace({ latitude, longitude, accuracy, zoom: 14 });
    } else {
      showLocationFeedback("Could not get a fresh location. Check browser permissions or choose a point on the map.");
    }
  };
  stopWeatherLocation = stop;
  timer = setTimeout(finish, 12000);
  watchId = navigator.geolocation.watchPosition(({ coords }) => {
    if (stopWeatherLocation !== stop) return;
    const firstFix = !best;
    if (!best || coords.accuracy < best.accuracy) best = coords;
    if (best.accuracy <= 50) finish();
    else {
      if (firstFix) {
        clearTimeout(timer);
        timer = setTimeout(finish, 2500);
      }
      showLocationFeedback(`Location accuracy is about ${Math.ceil(best.accuracy)} m. Looking for a better fix...`);
    }
  }, error => {
    if (error.code === 1) finish();
  }, { enableHighAccuracy: true, maximumAge: 0, timeout: 12000 });
}

function exportRouteBriefing() {
  const analysis = state.routeAnalysis;
  const route = analysis?.routes?.[state.selectedRouteIndex];
  if (!route) return;
  const lines = [
    "FogSafe route briefing",
    `${analysis.originLabel} to ${analysis.destinationLabel}`,
    `Departure: ${new Date(analysis.departure_iso).toLocaleString()}`,
    `Route ${state.selectedRouteIndex + 1} | ${route.distance_km.toFixed(1)} km | ${formatDuration(route.duration_mins)}`,
    `Visibility assessment: ${riskInfo(route.risk_state).label}`,
    "",
    ...route.samples.map((sample, index) => `${sample.placeName || `Checkpoint ${index + 1}`} | ${formatLocalTime(sample.expected_arrival_iso)} | ${formatVisibility(sample.weather?.visibility)} | ${riskInfo(sample.weather?.risk_state).label}`),
    "",
    "Model estimates from Open-Meteo. Follow official road guidance.",
  ];
  const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/plain" }));
  const link = createElement("a");
  link.href = url;
  link.download = "fogsafe-route-briefing.txt";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const fogWatch = { enabled: false, threshold: 1000, activeWarning: false, journeyId: null };

function renderFogWatch() {
  const toggle = document.getElementById("fog-watch-toggle");
  toggle.setAttribute("aria-pressed", String(fogWatch.enabled));
  toggle.textContent = fogWatch.enabled ? "On" : "Off";
  for (const button of document.querySelectorAll("[data-visibility-limit]")) {
    button.setAttribute("aria-pressed", String(Number(button.dataset.visibilityLimit) === fogWatch.threshold));
  }
  const voice = document.getElementById("voice-language").value !== "off";
  const notifications = state.notificationsEnabled && window.Notification?.permission === "granted";
  document.getElementById("watch-voice").setAttribute("aria-pressed", String(voice));
  document.getElementById("watch-notifications").setAttribute("aria-pressed", String(notifications));
}

function checkFogWatch(journey, samples) {
  if (!fogWatch.enabled) return;
  if (fogWatch.journeyId !== journey.journey_id) {
    fogWatch.journeyId = journey.journey_id;
    fogWatch.activeWarning = false;
  }
  const ahead = samples.filter(sample => sample.distance_km > journey.progressKm);
  const known = ahead.filter(sample => Number.isFinite(sample.weather?.visibility));
  const upcoming = known.find(sample => sample.weather.visibility < fogWatch.threshold);
  if (!upcoming) {
    if (known.length === ahead.length) fogWatch.activeWarning = false;
    return;
  }
  if (fogWatch.activeWarning) return;
  fogWatch.activeWarning = true;
  const message = `Visibility is estimated below ${fogWatch.threshold / 1000} km near ${upcoming.placeName || "an upcoming checkpoint"}.`;
  state.alertHistory.unshift({ kind: "FOG_WATCH", message, time: formatLocalTime(new Date().toISOString()) });
  renderAlertsFeed();
  speakAlert(message, "FOG_WATCH", { threshold: fogWatch.threshold / 1000, place: upcoming.placeName });
  showBrowserNotification("FogSafe | Fog watch", message);
}

function renderRouteSummary(samples, live = false) {
  const summary = document.getElementById("route-summary");
  const note = document.getElementById("route-summary-status");
  note.textContent = samples.length
    ? (live && state.demoDrive ? "DEMO · Simulated fog at remaining checkpoints" : live ? "Remaining checkpoints" : "Forecast at checkpoint arrival times")
    : (live ? "No checkpoints ahead." : "Plan a route to see visibility at its checkpoints.");
  summary.replaceChildren(...samples.map((sample, index) => {
    const row = createElement("li");
    const risk = riskInfo(sample.weather?.risk_state);
    const dot = createElement("span", "dot");
    dot.style.backgroundColor = risk.color;
    const reading = createElement("span", "route-reading", metricReading(DASHBOARD_METRICS[0], sample.weather || {}));
    reading.style.color = risk.color;
    reading.title = risk.label;
    row.append(dot, createElement("strong", "", sample.placeName || `Checkpoint ${index + 1}`), reading);
    return row;
  }));
  const track = summary.parentElement;
  track.querySelector(".route-vehicle-rail")?.remove();
  if (samples.length > 1) {
    const vehicle = live ? state.activeJourney?.vehicle : state.routeAnalysis?.vehicle;
    const symbols = { car: "directions_car", bike: "two_wheeler", truck: "local_shipping" };
    const rail = createElement("span", "route-vehicle-rail");
    rail.setAttribute("aria-hidden", "true");
    const icon = createElement("span", "route-travel-vehicle material-symbols-outlined", symbols[vehicle] || symbols.car);
    rail.appendChild(icon);
    track.appendChild(rail);
  }
}

function wireForms() {
  document.getElementById("notify-btn")?.addEventListener("click", toggleNotifications);
  document.getElementById("use-location").addEventListener("click", useWeatherLocation);
  document.getElementById("fog-watch-toggle").addEventListener("click", () => {
    fogWatch.enabled = !fogWatch.enabled;
    fogWatch.activeWarning = false;
    renderFogWatch();
  });
  for (const choice of document.querySelectorAll("[data-visibility-limit]")) {
    choice.addEventListener("click", () => {
      fogWatch.threshold = Number(choice.dataset.visibilityLimit);
      fogWatch.activeWarning = false;
      renderFogWatch();
    });
  }
  const voiceLanguage = document.getElementById("voice-language");
  const voicePreferenceKey = "fogsafe-voice-language";
  const voiceMutedKey = "fogsafe-voice-muted";
  let lastVoiceLanguage = voiceLanguage.value;
  try {
    const saved = localStorage.getItem(voicePreferenceKey);
    if (saved !== "off" && Array.from(voiceLanguage.options).some(option => option.value === saved)) lastVoiceLanguage = saved;
    voiceLanguage.value = localStorage.getItem(voiceMutedKey) === "true" ? "off" : lastVoiceLanguage;
  } catch {
    // Voice language is still available when storage is blocked.
  }
  const applyVoiceSelection = (preview) => {
    const muted = voiceLanguage.value === "off";
    if (!muted) lastVoiceLanguage = voiceLanguage.value;
    try {
      localStorage.setItem(voicePreferenceKey, lastVoiceLanguage);
      localStorage.setItem(voiceMutedKey, String(muted));
    } catch {
      // Keep the selection for this page when storage is blocked.
    }
    document.getElementById("voice-status").hidden = true;
    if (muted) stopVoicePlayback();
    else if (preview) speakAlert("You’re hearing the English voice for FogSafe alerts.", "PREVIEW");
    renderFogWatch();
  };
  voiceLanguage.addEventListener("change", () => applyVoiceSelection(true));
  document.getElementById("watch-voice").addEventListener("click", () => {
    voiceLanguage.value = voiceLanguage.value === "off" ? lastVoiceLanguage : "off";
    applyVoiceSelection(false);
  });
  document.getElementById("watch-notifications").addEventListener("click", toggleNotifications);
  document.getElementById("export-briefing").addEventListener("click", exportRouteBriefing);
  document.getElementById("briefing-gps").addEventListener("click", () => {
    activateTab("journey-panel");
    if (state.activeJourney && state.gpsWatchId === null) toggleLiveGpsTracking();
  });

  document.getElementById("location-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const query = document.getElementById("location-query").value.trim();
    const container = document.getElementById("weather-result");
    try {
      container.className = "card empty-state";
      container.textContent = `Searching for "${query}"...`;
      const place = await geocodePlace(query);
      await openWeatherPlace(place);
    } catch (error) {
      const errCard = createElement("div", "card error-card", error.message);
      container.className = "";
      container.replaceChildren(errCard);
    }
  });

  document.getElementById("route-form")?.addEventListener("submit", handleRouteSubmit);
  document.getElementById("clear-alerts-btn")?.addEventListener("click", clearAlerts);
  document.querySelectorAll("[data-alert-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.alertFilter = btn.dataset.alertFilter || "all";
      document.querySelectorAll("[data-alert-filter]").forEach((b) =>
        b.classList.toggle("active-toggle", b === btn)
      );
      renderAlertsFeed();
    });
  });
  document.getElementById("route-vehicle")?.addEventListener("change", event => {
    if (!state.routeAnalysis) return;
    state.routeAnalysis.vehicle = event.target.value;
    renderRouteComparisonCards(state.routeAnalysis, state.selectedRouteIndex);
  });
}

document.addEventListener("DOMContentLoaded", () => {
  for (const field of ["origin-query", "destination-query"]) {
    const input = document.getElementById(field);
    const chooseField = () => {
      state.mapPickField = field;
      document.querySelectorAll(".route-map-pick").forEach(button =>
        button.setAttribute("aria-pressed", String(button.dataset.mapField === field)));
      document.getElementById("route-map-status").textContent =
        `Tap the map to fill ${field === "origin-query" ? "Origin" : "Destination"}, or type a place name.`;
    };
    input.addEventListener("focus", chooseField);
    input.addEventListener("click", chooseField);
  }
  document.querySelectorAll(".route-map-pick").forEach(button => {
    button.addEventListener("click", () => {
      const field = button.dataset.mapField;
      state.mapPickField = state.mapPickField === field ? null : field;
      document.querySelectorAll(".route-map-pick").forEach(item =>
        item.setAttribute("aria-pressed", String(item.dataset.mapField === state.mapPickField)));
      document.getElementById("route-map-status").textContent = state.mapPickField
        ? `Select a point on the map for your ${field === "origin-query" ? "origin" : "destination"}.`
        : "Map selection cancelled.";
      if (state.mapPickField) {
        document.getElementById("map").scrollIntoView({ block: "center", behavior: "smooth" });
        document.getElementById("map").focus({ preventScroll: true });
      }
    });
  });
  document.getElementById("emergency-button").addEventListener("click", () => {
    const details = document.getElementById("emergency-details");
    details.hidden = !details.hidden;
    document.getElementById("emergency-button").setAttribute("aria-expanded", String(!details.hidden));
  });
  document.getElementById("copy-emergency").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText("112");
      document.getElementById("emergency-status").textContent = "112 copied.";
    } catch {
      document.getElementById("emergency-status").textContent = "Dial 112 on your phone.";
    }
  });
  document.getElementById("departure-shortcuts").addEventListener("click", event => {
    const button = event.target.closest("[data-delay]");
    if (!button) return;
    const date = document.getElementById("departure-date");
    const time = document.getElementById("departure-time");
    const feedback = document.getElementById("departure-feedback");
    const departure = new Date(`${date.value}T${time.value}`);
    departure.setMinutes(departure.getMinutes() + Number(button.dataset.delay));
    if (Number.isNaN(departure.getTime()) || departure.getTime() > Date.now() + 48 * 3600000) {
      feedback.textContent = "Choose a valid departure within the next 48 hours.";
      return;
    }
    const local = new Date(departure.getTime() - departure.getTimezoneOffset() * 60000).toISOString();
    date.value = local.slice(0, 10);
    time.value = local.slice(11, 16);
    feedback.textContent = `Checking departure at ${departure.toLocaleString()}.`;
    document.getElementById("route-form").requestSubmit();
  });
  renderRecentRoutes();
  const lightButton = document.getElementById("light-mode");
  const applyLight = enabled => {
    document.body.classList.toggle("light-mode", enabled);
    lightButton.setAttribute("aria-pressed", String(enabled));
    lightButton.textContent = enabled ? "Dark mode" : "Light mode";
  };
  try {
    const light = localStorage.getItem("fogsafe-light") === "true";
    applyLight(light);
  } catch { applyLight(false); }
  lightButton.addEventListener("click", () => {
    const enabled = !document.body.classList.contains("light-mode");
    applyLight(enabled);
    try {
      localStorage.setItem("fogsafe-light", String(enabled));
    } catch {}
  });
  ["location-query", "origin-query", "destination-query"].forEach(setupPlaceSuggestions);
  initMap();
  initTabs();
  setDefaultDepartureTime();
  syncNotificationButton();
  wireForms();
  renderFogWatch();
  renderSavedPlaces();
  renderAlertsFeed();
  const shared = new URLSearchParams(location.search);
  if (shared.has("lat") && shared.has("lon")) {
    const latitude = Number(shared.get("lat"));
    const longitude = Number(shared.get("lon"));
    if (Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180) {
      openWeatherPlace({ name: shared.get("place") || "Shared location", latitude, longitude });
    }
  }
});


// Preserve the chosen coordinates when different cities share a name.
const selectedPlaces = new Map();

function setupPlaceSuggestions(id) {
  const input = document.getElementById(id);
  const wrapper = createElement("div", "place-search");
  input.parentNode.insertBefore(wrapper, input);
  wrapper.appendChild(input);
  const list = createElement("div", "place-suggestions");
  list.id = `${id}-suggestions`;
  list.setAttribute("role", "listbox");
  list.hidden = true;
  wrapper.appendChild(list);
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-controls", list.id);
  input.setAttribute("aria-expanded", "false");
  input.autocomplete = "off";
  let timer;
  let controller;
  let active = -1;
  function close() {
    clearTimeout(timer);
    controller?.abort();
    list.hidden = true;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  }
  function select(place) {
    input.value = place.name;
    selectedPlaces.set(place.name.toLowerCase(), place);
    close();
    input.focus();
  }
  input.addEventListener("input", () => {
    close();
    const query = input.value.trim();
    if (query.length < 2) return;
    timer = setTimeout(async () => {
      controller = new AbortController();
      try {
        const response = await fetch(`https://geocoding-api.open-meteo.com/v1/search?${new URLSearchParams({ name: placeSearchName(query), count: "6", language: "en", format: "json" })}`, { signal: controller.signal });
        if (!response.ok) throw new Error("Place search unavailable");
        const data = await response.json();
        if (input.value.trim() !== query) return;
        active = -1;
        list.replaceChildren();
        (data.results || []).forEach((place, index) => {
          const name = [place.name, place.admin1, place.country].filter(Boolean).join(", ");
          const option = createElement("button", "place-option", name);
          option.type = "button";
          option.id = `${id}-option-${index}`;
          option.setAttribute("role", "option");
          option.setAttribute("aria-selected", "false");
          option.addEventListener("click", () => select({ name, latitude: place.latitude, longitude: place.longitude }));
          list.appendChild(option);
        });
        if (!list.children.length) list.appendChild(createElement("p", "search-status", "No matching places found. Try an alternate spelling or a nearby town."));
        list.hidden = false;
        input.setAttribute("aria-expanded", "true");
      } catch (error) {
        if (error.name === "AbortError") return;
        list.replaceChildren(createElement("p", "search-status", "Suggestions are unavailable. You can still submit a place name."));
        list.hidden = false;
        input.setAttribute("aria-expanded", "true");
      }
    }, 250);
  });
  input.addEventListener("keydown", event => {
    const options = [...list.querySelectorAll("button")];
    if (event.key === "Escape") { close(); return; }
    if (list.hidden || !options.length) return;
    if (["ArrowDown", "ArrowUp"].includes(event.key)) {
      event.preventDefault();
      active = (active + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
      options.forEach((option, index) => option.setAttribute("aria-selected", String(index === active)));
      input.setAttribute("aria-activedescendant", options[active].id);
      options[active].scrollIntoView({ block: "nearest" });
    }
    if (event.key === "Enter" && active >= 0) { event.preventDefault(); options[active].click(); }
  });
  input.form?.addEventListener("submit", close);
  document.addEventListener("pointerdown", event => { if (!wrapper.contains(event.target)) close(); });
  wrapper.addEventListener("focusout", event => { if (!wrapper.contains(event.relatedTarget)) close(); });
}
