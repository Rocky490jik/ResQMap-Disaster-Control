from __future__ import annotations

import asyncio
import hmac
import json
from datetime import datetime
from typing import Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, field_validator

if __package__ in (None, ""):
    import sys
    from pathlib import Path

    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
    from backend.app.config import get_settings
    from backend.app.database import (
        delete_vehicle,
        get_blocked_road_count,
        get_incident,
        get_vehicle,
        init_db,
        insert_alert,
        insert_field_report,
        insert_incident,
        insert_shelter,
        insert_vehicle,
        insert_vehicle_location,
        list_fcm_tokens,
        list_field_reports,
        list_incidents,
        list_vehicles,
        register_fcm_token,
        update_incident_status,
        update_shelter,
        update_vehicle,
        now_iso,
    )
    from backend.app.services import (
        copernicus_service,
        firebase_service,
        flood_service,
        osrm_service,
        risk_service,
        shelter_service,
        weather_service,
    )
else:
    from .config import get_settings
    from .database import (
        delete_vehicle,
        get_blocked_road_count,
        get_incident,
        get_vehicle,
        init_db,
        insert_alert,
        insert_field_report,
        insert_incident,
        insert_shelter,
        insert_vehicle,
        insert_vehicle_location,
        list_fcm_tokens,
        list_field_reports,
        list_incidents,
        list_vehicles,
        register_fcm_token,
        update_incident_status,
        update_shelter,
        update_vehicle,
        now_iso,
    )
    from .services import copernicus_service, firebase_service, flood_service, osrm_service, risk_service, shelter_service, weather_service


app = FastAPI(title="ResQMap API", version="0.3.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

connected_clients: list[WebSocket] = []


@app.on_event("startup")
async def startup():
    init_db()
    _seed_demo_data()


def _seed_demo_data():
    shelter_service.seed_demo_shelters()
    existing = list_vehicles()
    if existing:
        return
    demo_vehicles = [
        {"vehicle_number": "TRUCK-104", "type": "Truck", "driver_name": "Lalrinmawia", "status": "in_transit",
         "origin": "Silchar", "destination": "Aizawl Medical Store", "load_type": "Medicine",
         "current_lat": 24.65, "current_lon": 92.75, "speed": 42, "eta": "3h 15m", "risk_score": 74},
        {"vehicle_number": "VAN-221", "type": "Van", "driver_name": "R. Debbarma", "status": "in_transit",
         "origin": "Agartala", "destination": "Relief warehouse", "load_type": "Food",
         "current_lat": 23.90, "current_lon": 91.30, "speed": 36, "eta": "2h 05m", "risk_score": 38},
        {"vehicle_number": "AMB-017", "type": "Ambulance", "driver_name": "N. Singh", "status": "priority",
         "origin": "Imphal East", "destination": "District Hospital", "load_type": "Emergency",
         "current_lat": 24.82, "current_lon": 93.94, "speed": 51, "eta": "48m", "risk_score": 58},
        {"vehicle_number": "TRUCK-312", "type": "Truck", "driver_name": "P. Chutia", "status": "in_transit",
         "origin": "Guwahati", "destination": "Construction depot", "load_type": "Materials",
         "current_lat": 26.14, "current_lon": 91.74, "speed": 44, "eta": "4h 30m", "risk_score": 46},
        {"vehicle_number": "JEEP-088", "type": "Jeep", "driver_name": "K. Syiem", "status": "survey",
         "origin": "Shillong", "destination": "Field unit", "load_type": "Field team",
         "current_lat": 25.58, "current_lon": 91.89, "speed": 28, "eta": "1h 10m", "risk_score": 67},
    ]
    for v in demo_vehicles:
        insert_vehicle(v)


class Coordinate(BaseModel):
    lat: float = Field(..., ge=-90, le=90)
    lon: float = Field(..., ge=-180, le=180)


class RouteRequest(BaseModel):
    origin: Coordinate
    destination: Coordinate


class FieldReport(BaseModel):
    type: str
    severity: Literal["Low", "Medium", "Moderate", "High", "Critical"]
    description: str
    location: Coordinate
    road_status: Literal["Open", "Restricted", "Blocked", "Unknown"] = "Unknown"
    corridor: str | None = None
    photo_url: str | None = None
    district: str | None = None


class AlertRequest(BaseModel):
    title: str
    message: str
    severity: Literal["LOW", "MODERATE", "ELEVATED", "HIGH", "CRITICAL"] = "HIGH"
    target_role: str | None = None


class FcmTokenRequest(BaseModel):
    token: str
    role: str | None = None
    district: str | None = None


class VehicleCreate(BaseModel):
    vehicle_number: str
    type: str = "Truck"
    driver_name: str = "Unknown"
    status: str = "available"
    origin: str = ""
    destination: str = ""
    load_type: str = ""
    current_lat: float = 23.727
    current_lon: float = 92.717
    speed: float = 0
    heading: float = 0
    risk_score: int = 0
    eta: str = ""


class VehicleUpdate(BaseModel):
    vehicle_number: str | None = None
    type: str | None = None
    driver_name: str | None = None
    status: str | None = None
    origin: str | None = None
    destination: str | None = None
    load_type: str | None = None
    current_lat: float | None = None
    current_lon: float | None = None
    speed: float | None = None
    heading: float | None = None
    risk_score: int | None = None
    eta: str | None = None


class IncidentStatusUpdate(BaseModel):
    status: Literal["REPORTED", "UNDER_REVIEW", "VERIFIED", "ACTIVE", "RESOLVED"]


class GpsUpdate(BaseModel):
    vehicle_id: str
    lat: float
    lon: float
    speed: float = 0
    heading: float = 0


def _validate_iso_timestamp(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = value.strip()
    if not cleaned:
        return None
    try:
        datetime.fromisoformat(cleaned.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ValueError("last_verified_at must be a valid ISO-8601 timestamp") from exc
    return cleaned


class ShelterCreate(BaseModel):
    id: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{3,64}$")
    name: str = Field(..., min_length=2, max_length=200)
    shelter_type: str = Field(default="other", min_length=1, max_length=64)
    lat: float = Field(..., ge=-90, le=90)
    lon: float = Field(..., ge=-180, le=180)
    address: str | None = Field(default=None, max_length=300)
    locality: str | None = Field(default=None, max_length=200)
    contact_phone: str | None = Field(default=None, max_length=64)
    contact_name: str | None = Field(default=None, max_length=120)
    capacity: int | None = Field(default=None, ge=0)
    current_occupancy: int | None = Field(default=None, ge=0)
    accessibility_notes: str | None = Field(default=None, max_length=500)
    operating_status: Literal["open", "full", "closed", "unknown"] = "unknown"
    verification_status: Literal["verified", "unverified", "demo"] = "unverified"
    source: str = Field(default="unverified", min_length=1, max_length=200)
    last_verified_at: str | None = Field(default=None, max_length=64)
    notes: str | None = Field(default=None, max_length=1000)

    @field_validator("name", "shelter_type", "source")
    @classmethod
    def strip_required(cls, v: str) -> str:
        stripped = v.strip()
        if not stripped:
            raise ValueError("Field must not be blank")
        return stripped

    @field_validator("last_verified_at")
    @classmethod
    def check_last_verified(cls, v: str | None) -> str | None:
        return _validate_iso_timestamp(v)


class ShelterUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=200)
    shelter_type: str | None = Field(default=None, min_length=1, max_length=64)
    lat: float | None = Field(default=None, ge=-90, le=90)
    lon: float | None = Field(default=None, ge=-180, le=180)
    address: str | None = Field(default=None, max_length=300)
    locality: str | None = Field(default=None, max_length=200)
    contact_phone: str | None = Field(default=None, max_length=64)
    contact_name: str | None = Field(default=None, max_length=120)
    capacity: int | None = Field(default=None, ge=0)
    current_occupancy: int | None = Field(default=None, ge=0)
    accessibility_notes: str | None = Field(default=None, max_length=500)
    operating_status: Literal["open", "full", "closed", "unknown"] | None = None
    verification_status: Literal["verified", "unverified", "demo"] | None = None
    source: str | None = Field(default=None, min_length=1, max_length=200)
    last_verified_at: str | None = Field(default=None, max_length=64)
    notes: str | None = Field(default=None, max_length=1000)

    @field_validator("name", "shelter_type", "source")
    @classmethod
    def strip_optional_nonblank(cls, v: str | None) -> str | None:
        if v is None:
            return None
        stripped = v.strip()
        if not stripped:
            raise ValueError("Field must not be blank")
        return stripped

    @field_validator("last_verified_at")
    @classmethod
    def check_last_verified(cls, v: str | None) -> str | None:
        return _validate_iso_timestamp(v)


async def optional_user(authorization: str | None = Header(default=None)) -> dict | None:
    if not authorization or not authorization.lower().startswith("bearer "):
        return None
    token = authorization.split(" ", 1)[1].strip()
    return await firebase_service.verify_id_token(token)


async def require_shelter_admin(
    authorization: str | None = Header(default=None),
    x_admin_key: str | None = Header(default=None, alias="X-Admin-Key"),
) -> dict:
    settings = get_settings()
    bearer_token = ""
    if authorization and authorization.lower().startswith("bearer "):
        bearer_token = authorization.split(" ", 1)[1].strip()

    if settings.shelter_admin_key:
        candidate = x_admin_key or bearer_token
        if candidate and hmac.compare_digest(candidate, settings.shelter_admin_key):
            return {"uid": "admin_key", "role": "admin"}

    if bearer_token and firebase_service.is_admin_configured(settings):
        user = await firebase_service.verify_id_token(bearer_token)
        if not user:
            raise HTTPException(status_code=401, detail="Invalid or expired Firebase ID token.")
        allowed_roles = {"admin", "district_officer", "emergency_officer"}
        user_role = user.get("role")
        allowed_emails = {
            e.strip().lower()
            for e in settings.shelter_admin_emails.split(",")
            if e.strip()
        }
        user_email = (user.get("email") or "").lower()
        if allowed_emails:
            if user_email not in allowed_emails and user_role not in allowed_roles:
                raise HTTPException(status_code=403, detail="User is not authorized to manage shelter records.")
        elif user_role is not None and user_role not in allowed_roles:
            raise HTTPException(status_code=403, detail="Insufficient role to manage shelter records.")
        return user

    if not settings.shelter_admin_key and not firebase_service.is_admin_configured(settings):
        raise HTTPException(
            status_code=401,
            detail="Admin authentication is required. Configure Firebase Admin or SHELTER_ADMIN_KEY in backend/.env.",
        )
    raise HTTPException(status_code=401, detail="Missing or invalid admin credentials.")


async def broadcast(message: dict) -> None:
    dead = []
    for ws in connected_clients:
        try:
            await ws.send_json(message)
        except Exception:
            dead.append(ws)
    for ws in dead:
        connected_clients.remove(ws)


@app.get("/api/health")
async def health() -> dict:
    settings = get_settings()
    return {
        "status": "ok",
        "service": "ResQMap",
        "timestamp": now_iso(),
        "integrations": {
            "firebase_admin": firebase_service.is_admin_configured(settings),
            "copernicus": copernicus_service.is_configured(settings),
            "open_meteo": True,
            "open_meteo_flood": True,
            "osrm": bool(settings.osrm_base_url),
        },
    }


@app.get("/api/config")
async def public_config() -> dict:
    settings = get_settings()
    return {
        "api_version": app.version,
        "environment": settings.app_environment,
        "integrations": {
            "firebase_admin": firebase_service.is_admin_configured(settings),
            "copernicus": copernicus_service.is_configured(settings),
            "open_meteo": True,
            "open_meteo_flood": True,
            "osrm": bool(settings.osrm_base_url),
        },
    }


@app.get("/api/dashboard")
async def dashboard() -> dict:
    active = list_incidents()
    blocked = get_blocked_road_count()
    vehicles = list_vehicles()
    return {
        "active_vehicles": len(vehicles),
        "active_incidents": len([i for i in active if i["status"] != "RESOLVED"]),
        "blocked_roads": blocked,
        "weather_risk_areas": 6,
        "deliveries_in_transit": len([v for v in vehicles if v["status"] == "in_transit"]),
        "critical_corridors": len([i for i in active if i.get("severity") in ("High", "Critical") and i["status"] != "RESOLVED"]),
    }


@app.get("/api/weather")
async def weather(lat: float, lon: float) -> dict:
    return await weather_service.get_weather(lat=lat, lon=lon)


@app.get("/api/flood")
async def flood(lat: float, lon: float) -> dict:
    return await flood_service.get_flood(lat=lat, lon=lon)


@app.get("/api/satellite/latest")
async def latest_satellite(lat: float, lon: float, days: int = 30) -> dict:
    return await copernicus_service.search_latest_observations(lat=lat, lon=lon, days=days)


@app.post("/api/risk")
async def risk(report: FieldReport) -> dict:
    weather_payload = await weather_service.get_weather(lat=report.location.lat, lon=report.location.lon)
    flood_payload = await flood_service.get_flood(lat=report.location.lat, lon=report.location.lon)
    return risk_service.score_report(
        report=report.model_dump(),
        weather=weather_payload,
        flood=flood_payload,
        active_reports=list_incidents(),
    )


@app.post("/api/routes/calculate")
async def calculate_route(payload: RouteRequest) -> dict:
    weather_payload = await weather_service.get_weather(lat=payload.origin.lat, lon=payload.origin.lon)
    flood_payload = await flood_service.get_flood(lat=payload.origin.lat, lon=payload.origin.lon)
    result = await osrm_service.calculate_ranked_routes(
        origin=payload.origin.model_dump(),
        destination=payload.destination.model_dump(),
        weather=weather_payload,
        flood=flood_payload,
        active_reports=list_incidents(),
    )
    await broadcast({"type": "route_updated", "data": result})
    return result


@app.post("/api/reports")
async def create_report(report: FieldReport, user: dict | None = Depends(optional_user)) -> dict:
    risk_payload = await risk(report)
    item = insert_incident({
        "type": report.type,
        "severity": report.severity,
        "description": report.description,
        "lat": report.location.lat,
        "lon": report.location.lon,
        "road_status": report.road_status,
        "corridor": report.corridor or "",
        "district": report.district or "",
        "reported_by": user.get("uid") if user else "anonymous",
        "status": "REPORTED",
        "risk_score": risk_payload.get("score", 0),
    })
    item["risk"] = risk_payload
    await broadcast({"type": "incident_created", "data": item})
    return item


@app.get("/api/incidents")
async def incidents(status: str | None = None) -> dict:
    return {"items": list_incidents(status)}


@app.get("/api/incidents/{incident_id}")
async def get_incident_detail(incident_id: str) -> dict:
    item = get_incident(incident_id)
    if not item:
        raise HTTPException(status_code=404, detail="Incident not found")
    return item


@app.patch("/api/incidents/{incident_id}/status")
async def change_incident_status(incident_id: str, update: IncidentStatusUpdate) -> dict:
    item = update_incident_status(incident_id, update.status)
    if not item:
        raise HTTPException(status_code=404, detail="Incident not found")
    await broadcast({"type": "incident_updated", "data": item})
    return item


@app.post("/api/vehicles")
async def create_vehicle_endpoint(vehicle: VehicleCreate) -> dict:
    try:
        item = insert_vehicle(vehicle.model_dump())
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    await broadcast({"type": "vehicle_created", "data": item})
    return item


@app.get("/api/vehicles")
async def list_vehicles_endpoint() -> dict:
    return {"items": list_vehicles()}


@app.get("/api/vehicles/{vehicle_id}")
async def get_vehicle_endpoint(vehicle_id: str) -> dict:
    item = get_vehicle(vehicle_id)
    if not item:
        raise HTTPException(status_code=404, detail="Vehicle not found")
    return item


@app.patch("/api/vehicles/{vehicle_id}")
async def update_vehicle_endpoint(vehicle_id: str, update: VehicleUpdate) -> dict:
    data = {k: v for k, v in update.model_dump().items() if v is not None}
    try:
        item = update_vehicle(vehicle_id, data)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    if not item:
        raise HTTPException(status_code=404, detail="Vehicle not found")
    await broadcast({"type": "vehicle_updated", "data": item})
    return item


@app.delete("/api/vehicles/{vehicle_id}")
async def delete_vehicle_endpoint(vehicle_id: str) -> dict:
    ok = delete_vehicle(vehicle_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Vehicle not found")
    await broadcast({"type": "vehicle_deleted", "data": {"id": vehicle_id}})
    return {"deleted": True}


@app.post("/api/vehicles/gps")
async def receive_gps(update: GpsUpdate) -> dict:
    ok = insert_vehicle_location(update.vehicle_id, update.lat, update.lon, update.speed, update.heading)
    if not ok:
        raise HTTPException(status_code=404, detail="Vehicle not found")
    vehicle = get_vehicle(update.vehicle_id)
    await broadcast({"type": "vehicle_location", "data": {
        "vehicle_id": update.vehicle_id,
        "lat": update.lat, "lon": update.lon,
        "speed": update.speed, "heading": update.heading,
    }})
    return {"ok": True, "vehicle": vehicle}


@app.post("/api/alerts/register-token")
async def register_fcm_token_endpoint(payload: FcmTokenRequest) -> dict:
    count = register_fcm_token(payload.token, payload.role or "", payload.district or "")
    return {"registered": True, "token_count": count}


@app.post("/api/alerts/broadcast")
async def broadcast_alert(payload: AlertRequest) -> dict:
    insert_alert({
        "type": "alert",
        "title": payload.title,
        "message": payload.message,
        "severity": payload.severity,
        "target_role": payload.target_role,
    })
    tokens = list_fcm_tokens()
    if not tokens:
        await broadcast({"type": "alert", "data": {"title": payload.title, "message": payload.message, "severity": payload.severity}})
        return {"sent": 0, "message": "No FCM tokens registered. Alert broadcast via WebSocket."}
    result = await firebase_service.send_multicast(
        tokens=[t["token"] for t in tokens],
        title=payload.title,
        body=payload.message,
        data={"severity": payload.severity, "target_role": payload.target_role or "all"},
    )
    await broadcast({"type": "alert", "data": {"title": payload.title, "message": payload.message, "severity": payload.severity}})
    return result


@app.get("/api/field-reports")
async def get_field_reports() -> dict:
    return {"items": list_field_reports()}


@app.get("/api/shelters")
async def list_shelters_endpoint(
    lat: float | None = Query(default=None, ge=-90, le=90),
    lon: float | None = Query(default=None, ge=-180, le=180),
    radius_km: float | None = Query(default=None, gt=0, le=2000),
    min_lat: float | None = Query(default=None, ge=-90, le=90),
    max_lat: float | None = Query(default=None, ge=-90, le=90),
    min_lon: float | None = Query(default=None, ge=-180, le=180),
    max_lon: float | None = Query(default=None, ge=-180, le=180),
    status: Literal["open", "full", "closed", "unknown"] | None = Query(default=None),
    include_demo: bool = Query(default=True),
    limit: int = Query(default=50, ge=1, le=200),
) -> dict:
    if (lat is None) != (lon is None):
        raise HTTPException(status_code=422, detail="Both lat and lon are required for proximity filtering.")
    if radius_km is not None and (lat is None or lon is None):
        raise HTTPException(status_code=422, detail="lat and lon are required when radius_km is specified.")

    bound_vals = (min_lat, max_lat, min_lon, max_lon)
    bounds = None
    if any(v is not None for v in bound_vals):
        if any(v is None for v in bound_vals):
            raise HTTPException(status_code=422, detail="min_lat, max_lat, min_lon, and max_lon must all be provided together.")
        if min_lat > max_lat or min_lon > max_lon:
            raise HTTPException(status_code=422, detail="Invalid geographic bounds: min values must be <= max values.")
        bounds = (min_lat, max_lat, min_lon, max_lon)

    return shelter_service.query_shelters(
        lat=lat,
        lon=lon,
        radius_km=radius_km,
        bounds=bounds,
        operating_status=status,
        include_demo=include_demo,
        limit=limit,
    )


@app.get("/api/shelters/{shelter_id}")
async def get_shelter_endpoint(
    shelter_id: str,
    lat: float | None = Query(default=None, ge=-90, le=90),
    lon: float | None = Query(default=None, ge=-180, le=180),
) -> dict:
    if (lat is None) != (lon is None):
        raise HTTPException(status_code=422, detail="Both lat and lon must be provided together.")
    item = shelter_service.get_shelter_detail(shelter_id, lat=lat, lon=lon)
    if not item:
        raise HTTPException(status_code=404, detail="Shelter not found")
    return item


@app.post("/api/shelters", status_code=201)
async def create_shelter_endpoint(
    payload: ShelterCreate,
    _admin: dict = Depends(require_shelter_admin),
) -> dict:
    try:
        item = insert_shelter(payload.model_dump())
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    await broadcast({"type": "shelter_created", "data": item})
    return item


@app.patch("/api/shelters/{shelter_id}")
async def update_shelter_endpoint(
    shelter_id: str,
    payload: ShelterUpdate,
    _admin: dict = Depends(require_shelter_admin),
) -> dict:
    updates = payload.model_dump(include=payload.model_fields_set)
    non_nullable = ("name", "shelter_type", "lat", "lon", "operating_status", "verification_status", "source")
    for field in non_nullable:
        if field in updates and updates[field] is None:
            raise HTTPException(status_code=422, detail=f"Field '{field}' cannot be null.")
    item = update_shelter(shelter_id, updates)
    if not item:
        raise HTTPException(status_code=404, detail="Shelter not found")
    await broadcast({"type": "shelter_updated", "data": item})
    return item


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    await websocket.accept()
    connected_clients.append(websocket)
    try:
        while True:
            data = await websocket.receive_text()
            if data == "ping":
                await websocket.send_json({"type": "pong"})
    except WebSocketDisconnect:
        if websocket in connected_clients:
            connected_clients.remove(websocket)
    except Exception:
        if websocket in connected_clients:
            connected_clients.remove(websocket)
