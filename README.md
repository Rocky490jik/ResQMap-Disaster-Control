# ResQMap

AI-assisted logistics intelligence and accessibility platform for India’s North Eastern Region.

This repo now contains:

- A fast browser frontend in `index.html`, `styles.css`, `app.js`
- Firebase Google login and FCM browser-alert wiring
- FastAPI backend with real integration points for Open-Meteo, Open-Meteo Flood, OSRM and Copernicus/Sentinel Hub
- Backend Firebase Admin hooks for token verification and push broadcasts
- PostGIS starter schema in `database/schema.sql`

## Run Locally

Open two PowerShell windows.

Frontend:

```powershell
.\run_frontend.ps1
```

Open:

```text
http://127.0.0.1:5500
```

Backend:

```powershell
Copy-Item backend\.env.example backend\.env
.\run_backend.ps1
```

The checked-in `backend\.env.example` is only a template; it does not contain credentials. Copy it to `backend\.env`, then add provider credentials to enable Firebase Admin or live Copernicus data. Do not commit `backend\.env`.

API docs:

```text
http://127.0.0.1:8000/docs
```

## Add Firebase

Firebase web config goes in `config.js`. These are public browser values:

```js
window.NER_FIREBASE_CONFIG = {
  apiKey: "...",
  authDomain: "...",
  projectId: "...",
  storageBucket: "...",
  messagingSenderId: "...",
  appId: "...",
  measurementId: "..."
};

window.NER_FIREBASE_VAPID_KEY = "...";
```

Firebase Admin service-account values go in `backend/.env`:

```text
FIREBASE_PROJECT_ID=
FIREBASE_CLIENT_EMAIL=
FIREBASE_PRIVATE_KEY=
```

Keep the private key server-side only.

## Add Copernicus / Sentinel Hub

Put these in `backend/.env`:

```text
COPERNICUS_CLIENT_ID=
COPERNICUS_CLIENT_SECRET=
```

The backend uses OAuth client credentials, then searches Sentinel-1 GRD and Sentinel-2 L2A observations through the Sentinel Hub Catalog API.

## What Works

- Weather page calls FastAPI, which calls Open-Meteo
- Flood score calls FastAPI, which calls Open-Meteo Flood
- Route calculation calls FastAPI, which calls OSRM and ranks routes by risk
- Satellite card calls FastAPI, which calls Copernicus/Sentinel Hub if credentials exist
- Reports post to FastAPI and attach Firebase ID token when logged in
- FCM token registration works after Firebase config and VAPID key are added
- Safe-Zone Shelters feature on the **Map** and **Emergency** screens sorts nearby shelters by straight-line distance, shows map markers with an independent `Shelters` layer toggle, and offers `Find Nearest`, OSRM directions, external map fallbacks, and district/place fallback locations
- If backend or credentials are missing, the UI stays usable with demo fallback data (visibly marked as demo and not for navigation)

## Safe-Zone Shelters

### User Flow

1. Open **Map** (`#map`) or **Emergency** (`#emergency`).
2. Opening the Map or Emergency screen requests browser location permission to sort shelters and center the map. You can also click **Use My GPS** in the Safe-Zone Shelters panel.
3. If GPS permission is denied, unavailable, timed out, or unsupported, use **Use District** or **Set Place** to pick a fallback reference location.
4. Click **Find Nearest** to center the map on the closest shelter, or click **Directions** on any shelter to calculate an OSRM driving route with risk assessment (or open OpenStreetMap / Google Maps directions if routing is unavailable).

### API Examples

List shelters near a coordinate (distances returned in `km` via `distance_km`, sorted nearest-first):

```bash
curl "http://127.0.0.1:8000/api/shelters?lat=23.7271&lon=92.7176&radius_km=50"
```

Filter by geographic bounding box and operating status:

```bash
curl "http://127.0.0.1:8000/api/shelters?min_lat=23.5&max_lat=24.0&min_lon=92.5&max_lon=93.0&status=open"
```

Retrieve a single shelter:

```bash
curl "http://127.0.0.1:8000/api/shelters/SHL-DEMO-AIZAWL-1?lat=23.7271&lon=92.7176"
```

### Administrator Workflow (Adding & Updating Verified Shelters)

Creating (`POST /api/shelters`) and updating (`PATCH /api/shelters/{shelter_id}`) shelter records requires admin authorization via either:

1. **Firebase Admin ID Token** (`Authorization: Bearer <firebase_id_token>`), optionally restricted by `SHELTER_ADMIN_EMAILS` (comma-separated) in `backend/.env`, **or**
2. **Admin API Key** (`SHELTER_ADMIN_KEY=<secret>` in `backend/.env`), sent via `X-Admin-Key: <secret>` or `Authorization: Bearer <secret>`.

Create a verified shelter:

```bash
curl -X POST "http://127.0.0.1:8000/api/shelters" \
  -H "Content-Type: application/json" \
  -H "X-Admin-Key: YOUR_SHELTER_ADMIN_KEY" \
  -d '{
    "id": "SHL-MZ-AIZ-001",
    "name": "District Relief Camp Alpha",
    "shelter_type": "relief_camp",
    "lat": 23.7365,
    "lon": 92.7141,
    "address": "Treasury Square Road",
    "locality": "Aizawl, Mizoram",
    "contact_phone": "+91-389-2320000",
    "contact_name": "Aizawl DDMA Control Room",
    "capacity": 250,
    "current_occupancy": 40,
    "accessibility_notes": "Ground-floor entry, backup generator, drinking water",
    "operating_status": "open",
    "verification_status": "verified",
    "source": "Mizoram SDMA / Aizawl DDMA",
    "last_verified_at": "2026-12-09T10:30:00Z"
  }'
```

Update occupancy or operating status:

```bash
curl -X PATCH "http://127.0.0.1:8000/api/shelters/SHL-MZ-AIZ-001" \
  -H "Content-Type: application/json" \
  -H "X-Admin-Key: YOUR_SHELTER_ADMIN_KEY" \
  -d '{
    "current_occupancy": 250,
    "operating_status": "full",
    "last_verified_at": "2026-12-09T14:15:00Z"
  }'
```

### Data-Source Limitations

- This repository **does not** ship with a live feed of real emergency shelters.
- Seeded SQLite records and offline fallback records are placeholder demo entries labeled **`Demo data — not for navigation`** with `verification_status: "demo"` and `operating_status: "unknown"`.
- Capacity, occupancy, accessibility, and contact details are never inferred; unverified fields remain unset (`null` / `Not reported`).
- Shelter availability and road access can change rapidly during disasters. Always verify conditions locally and follow official SDMA/NDMA/DDMA emergency instructions.

## Demo Flow

1. Start frontend and backend.
2. Add Firebase/Copernicus credentials if available.
3. Open Dashboard and check Admin for integration status.
4. Click `Run SIH Demo`.
5. Open Routes and click `Calculate Safest Route`.
6. Submit a Field Report.
7. Enable Emergency Mode.

## Important Limit

This is a working prototype, not a scientifically validated landslide/flood prediction model. It performs AI-assisted disruption and corridor risk assessment using weather, flood, satellite metadata, reports and route signals.
