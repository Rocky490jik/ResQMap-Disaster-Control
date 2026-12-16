from __future__ import annotations

import json
import os
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

_IS_VERCEL = os.environ.get("VERCEL", "0") == "1"
_DB_PATH = None if _IS_VERCEL else Path(__file__).resolve().parents[2] / "ner_data.db"
_local = threading.local()
_conn_lock = threading.RLock()
_conn_registry: list[sqlite3.Connection] = []
_initialized_keys: set[str] = set()


def _db_key() -> str:
    return str(_DB_PATH) if _DB_PATH else ":memory:"


def _raw_conn() -> sqlite3.Connection:
    current_key = _db_key()
    if getattr(_local, "conn", None) is not None and getattr(_local, "db_key", None) != current_key:
        try:
            _local.conn.close()
        except Exception:
            pass
        _local.conn = None

    if not hasattr(_local, "conn") or _local.conn is None:
        if _DB_PATH:
            conn = sqlite3.connect(str(_DB_PATH), check_same_thread=False)
        else:
            conn = sqlite3.connect(":memory:", check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA foreign_keys=ON")
        _local.conn = conn
        _local.db_key = current_key
        with _conn_lock:
            _conn_registry.append(conn)
    return _local.conn


def _conn() -> sqlite3.Connection:
    key = _db_key()
    if key not in _initialized_keys:
        init_db()
    return _raw_conn()


def close_all_connections() -> None:
    with _conn_lock:
        for conn in _conn_registry:
            try:
                conn.close()
            except Exception:
                pass
        _conn_registry.clear()
        _initialized_keys.clear()
    _local.conn = None
    _local.db_key = None


def init_db() -> None:
    key = _db_key()
    with _conn_lock:
        conn = _raw_conn()
        conn.executescript("""
        CREATE TABLE IF NOT EXISTS vehicles (
            id TEXT PRIMARY KEY,
            vehicle_number TEXT UNIQUE NOT NULL,
            type TEXT NOT NULL,
            driver_name TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'available',
            origin TEXT,
            destination TEXT,
            load_type TEXT,
            current_lat REAL DEFAULT 23.727,
            current_lon REAL DEFAULT 92.717,
            speed REAL DEFAULT 0,
            heading REAL DEFAULT 0,
            risk_score INTEGER DEFAULT 0,
            eta TEXT,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS vehicle_locations (
            id TEXT PRIMARY KEY,
            vehicle_id TEXT NOT NULL,
            lat REAL NOT NULL,
            lon REAL NOT NULL,
            speed REAL,
            heading REAL,
            timestamp TEXT NOT NULL,
            FOREIGN KEY (vehicle_id) REFERENCES vehicles(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS incidents (
            id TEXT PRIMARY KEY,
            type TEXT NOT NULL,
            severity TEXT NOT NULL,
            description TEXT,
            lat REAL NOT NULL,
            lon REAL NOT NULL,
            photo_url TEXT,
            road_status TEXT DEFAULT 'Unknown',
            corridor TEXT,
            district TEXT,
            reported_by TEXT,
            status TEXT NOT NULL DEFAULT 'REPORTED',
            risk_score INTEGER DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            resolved_at TEXT
        );

        CREATE TABLE IF NOT EXISTS field_reports (
            id TEXT PRIMARY KEY,
            user_id TEXT,
            type TEXT NOT NULL,
            description TEXT,
            lat REAL NOT NULL,
            lon REAL NOT NULL,
            photo_url TEXT,
            severity TEXT NOT NULL,
            road_status TEXT DEFAULT 'Unknown',
            corridor TEXT,
            district TEXT,
            offline_created INTEGER DEFAULT 0,
            synced_at TEXT,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS alerts (
            id TEXT PRIMARY KEY,
            type TEXT NOT NULL,
            title TEXT NOT NULL,
            message TEXT NOT NULL,
            severity TEXT NOT NULL,
            lat REAL,
            lon REAL,
            target_role TEXT,
            target_district TEXT,
            created_at TEXT NOT NULL,
            expires_at TEXT
        );

        CREATE TABLE IF NOT EXISTS fcm_tokens (
            token TEXT PRIMARY KEY,
            role TEXT,
            district TEXT,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS shelters (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            shelter_type TEXT NOT NULL DEFAULT 'other',
            lat REAL NOT NULL,
            lon REAL NOT NULL,
            address TEXT,
            locality TEXT,
            contact_phone TEXT,
            contact_name TEXT,
            capacity INTEGER,
            current_occupancy INTEGER,
            accessibility_notes TEXT,
            operating_status TEXT NOT NULL DEFAULT 'unknown',
            verification_status TEXT NOT NULL DEFAULT 'unverified',
            source TEXT NOT NULL DEFAULT 'unverified',
            last_verified_at TEXT,
            notes TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_shelters_lat_lon ON shelters (lat, lon);
        CREATE INDEX IF NOT EXISTS idx_shelters_status ON shelters (operating_status);
    """)
        _ensure_shelter_columns(conn)
        conn.commit()
        _initialized_keys.add(key)


def _ensure_shelter_columns(conn: sqlite3.Connection) -> None:
    """Safely add any missing columns if a pre-existing shelters table has an older schema."""
    expected = {
        "shelter_type": "TEXT NOT NULL DEFAULT 'other'",
        "address": "TEXT",
        "locality": "TEXT",
        "contact_phone": "TEXT",
        "contact_name": "TEXT",
        "capacity": "INTEGER",
        "current_occupancy": "INTEGER",
        "accessibility_notes": "TEXT",
        "operating_status": "TEXT NOT NULL DEFAULT 'unknown'",
        "verification_status": "TEXT NOT NULL DEFAULT 'unverified'",
        "source": "TEXT NOT NULL DEFAULT 'unverified'",
        "last_verified_at": "TEXT",
        "notes": "TEXT",
        "created_at": "TEXT NOT NULL DEFAULT ''",
        "updated_at": "TEXT NOT NULL DEFAULT ''",
    }
    cols = {row["name"] for row in conn.execute("PRAGMA table_info(shelters)").fetchall()}
    for col, col_def in expected.items():
        if col not in cols:
            conn.execute(f"ALTER TABLE shelters ADD COLUMN {col} {col_def}")


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def gen_id(prefix: str = "ID") -> str:
    return f"{prefix}-{uuid4().hex[:8].upper()}"


def _require_row(row: dict | None, label: str, record_id: str) -> dict:
    """Narrow post-insert lookup results from `dict | None` to `dict`."""
    if row is None:
        raise RuntimeError(f"Failed to load newly inserted {label} '{record_id}'")
    return row


def insert_vehicle(data: dict) -> dict:
    conn = _conn()
    vid = gen_id("VEH")
    ts = now_iso()
    try:
        conn.execute(
            """INSERT INTO vehicles (id, vehicle_number, type, driver_name, status, origin, destination,
               load_type, current_lat, current_lon, speed, heading, risk_score, eta, created_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                vid, data["vehicle_number"], data.get("type", "Truck"), data.get("driver_name", "Unknown"),
                data.get("status", "available"), data.get("origin", ""), data.get("destination", ""),
                data.get("load_type", ""), data.get("current_lat", 23.727), data.get("current_lon", 92.717),
                data.get("speed", 0), data.get("heading", 0), data.get("risk_score", 0),
                data.get("eta", ""), ts,
            ),
        )
        conn.commit()
    except sqlite3.IntegrityError as exc:
        conn.rollback()
        raise ValueError(f"Vehicle with number '{data['vehicle_number']}' already exists") from exc
    return _require_row(get_vehicle(vid), "vehicle", vid)


def get_vehicle(vid: str) -> dict | None:
    row = _conn().execute("SELECT * FROM vehicles WHERE id=?", (vid,)).fetchone()
    return dict(row) if row else None


def list_vehicles() -> list[dict]:
    rows = _conn().execute("SELECT * FROM vehicles ORDER BY created_at DESC").fetchall()
    return [dict(r) for r in rows]


def update_vehicle(vid: str, data: dict) -> dict | None:
    conn = _conn()
    fields = []
    values = []
    for key in ("vehicle_number", "type", "driver_name", "status", "origin", "destination",
                "load_type", "current_lat", "current_lon", "speed", "heading", "risk_score", "eta"):
        if key in data:
            fields.append(f"{key}=?")
            values.append(data[key])
    if not fields:
        return get_vehicle(vid)
    values.append(vid)
    try:
        conn.execute(f"UPDATE vehicles SET {', '.join(fields)} WHERE id=?", values)
        conn.commit()
    except sqlite3.IntegrityError as exc:
        conn.rollback()
        raise ValueError(f"Vehicle with number '{data.get('vehicle_number')}' already exists") from exc
    return get_vehicle(vid)


def delete_vehicle(vid: str) -> bool:
    conn = _conn()
    cur = conn.execute("DELETE FROM vehicles WHERE id=?", (vid,))
    conn.commit()
    return cur.rowcount > 0


def insert_vehicle_location(vid: str, lat: float, lon: float, speed: float = 0, heading: float = 0) -> bool:
    if not get_vehicle(vid):
        return False
    conn = _conn()
    loc_id = gen_id("VLOC")
    conn.execute(
        "INSERT INTO vehicle_locations (id, vehicle_id, lat, lon, speed, heading, timestamp) VALUES (?,?,?,?,?,?,?)",
        (loc_id, vid, lat, lon, speed, heading, now_iso()),
    )
    conn.execute("UPDATE vehicles SET current_lat=?, current_lon=?, speed=?, heading=? WHERE id=?",
                 (lat, lon, speed, heading, vid))
    conn.commit()
    return True


def insert_incident(data: dict) -> dict:
    conn = _conn()
    iid = gen_id("INC")
    ts = now_iso()
    conn.execute(
        """INSERT INTO incidents (id, type, severity, description, lat, lon, photo_url,
           road_status, corridor, district, reported_by, status, risk_score, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (
            iid, data["type"], data.get("severity", "Medium"), data.get("description", ""),
            data["lat"], data["lon"], data.get("photo_url"),
            data.get("road_status", "Unknown"), data.get("corridor", ""),
            data.get("district", ""), data.get("reported_by", "anonymous"),
            data.get("status", "REPORTED"), data.get("risk_score", 0), ts, ts,
        ),
    )
    conn.commit()
    return _require_row(get_incident(iid), "incident", iid)


def get_incident(iid: str) -> dict | None:
    row = _conn().execute("SELECT * FROM incidents WHERE id=?", (iid,)).fetchone()
    return dict(row) if row else None


def list_incidents(status: str | None = None) -> list[dict]:
    if status:
        rows = _conn().execute("SELECT * FROM incidents WHERE status=? ORDER BY created_at DESC", (status,)).fetchall()
    else:
        rows = _conn().execute("SELECT * FROM incidents ORDER BY created_at DESC").fetchall()
    return [dict(r) for r in rows]


def update_incident_status(iid: str, status: str) -> dict | None:
    conn = _conn()
    ts = now_iso()
    resolved_at = ts if status == "RESOLVED" else None
    conn.execute(
        "UPDATE incidents SET status=?, updated_at=?, resolved_at=COALESCE(?, resolved_at) WHERE id=?",
        (status, ts, resolved_at, iid),
    )
    conn.commit()
    return _require_row(get_incident(iid), "incident", iid)


def insert_field_report(data: dict) -> dict:
    conn = _conn()
    rid = gen_id("RPT")
    ts = now_iso()
    conn.execute(
        """INSERT INTO field_reports (id, user_id, type, description, lat, lon, photo_url,
           severity, road_status, corridor, district, offline_created, synced_at, created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (
            rid, data.get("user_id"), data["type"], data.get("description", ""),
            data["lat"], data["lon"], data.get("photo_url"),
            data.get("severity", "Medium"), data.get("road_status", "Unknown"),
            data.get("corridor", ""), data.get("district", ""),
            1 if data.get("offline_created") else 0, ts, ts,
        ),
    )
    conn.commit()
    return {"id": rid, "created_at": ts}


def list_field_reports() -> list[dict]:
    rows = _conn().execute("SELECT * FROM field_reports ORDER BY created_at DESC").fetchall()
    return [dict(r) for r in rows]


def insert_alert(data: dict) -> dict:
    conn = _conn()
    aid = gen_id("ALT")
    ts = now_iso()
    conn.execute(
        """INSERT INTO alerts (id, type, title, message, severity, lat, lon, target_role, target_district, created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?)""",
        (
            aid, data.get("type", "general"), data["title"], data["message"],
            data.get("severity", "HIGH"), data.get("lat"), data.get("lon"),
            data.get("target_role"), data.get("target_district"), ts,
        ),
    )
    conn.commit()
    return {"id": aid, "created_at": ts}


def register_fcm_token(token: str, role: str = "", district: str = "") -> int:
    conn = _conn()
    conn.execute(
        "INSERT OR REPLACE INTO fcm_tokens (token, role, district, created_at) VALUES (?,?,?,?)",
        (token, role, district, now_iso()),
    )
    conn.commit()
    row = conn.execute("SELECT COUNT(*) as cnt FROM fcm_tokens").fetchone()
    return row["cnt"]


def list_fcm_tokens() -> list[dict]:
    rows = _conn().execute("SELECT * FROM fcm_tokens").fetchall()
    return [dict(r) for r in rows]


def get_active_incidents() -> list[dict]:
    return list_incidents()


def get_blocked_road_count() -> int:
    row = _conn().execute("SELECT COUNT(*) as cnt FROM incidents WHERE road_status='Blocked' AND status != 'RESOLVED'").fetchone()
    return row["cnt"]


def _enrich_shelter_row(row: sqlite3.Row | dict) -> dict:
    item = dict(row)
    cap = item.get("capacity")
    occ = item.get("current_occupancy")
    if cap is not None and occ is not None:
        item["available_capacity"] = max(0, int(cap) - int(occ))
    else:
        item["available_capacity"] = None
    item["is_demo"] = item.get("verification_status") == "demo"
    return item


def insert_shelter(data: dict) -> dict:
    conn = _conn()
    sid = data.get("id") or gen_id("SHL")
    existing = get_shelter(sid)
    if existing:
        raise ValueError(f"Shelter with id '{sid}' already exists")
    ts = now_iso()
    conn.execute(
        """INSERT INTO shelters (
            id, name, shelter_type, lat, lon, address, locality,
            contact_phone, contact_name, capacity, current_occupancy,
            accessibility_notes, operating_status, verification_status,
            source, last_verified_at, notes, created_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (
            sid,
            data["name"],
            data.get("shelter_type", "other"),
            float(data["lat"]),
            float(data["lon"]),
            data.get("address"),
            data.get("locality"),
            data.get("contact_phone"),
            data.get("contact_name"),
            data.get("capacity"),
            data.get("current_occupancy"),
            data.get("accessibility_notes"),
            data.get("operating_status", "unknown"),
            data.get("verification_status", "unverified"),
            data.get("source", "unverified"),
            data.get("last_verified_at"),
            data.get("notes"),
            ts,
            ts,
        ),
    )
    conn.commit()
    return _require_row(get_shelter(sid), "shelter", sid)


def get_shelter(sid: str) -> dict | None:
    row = _conn().execute("SELECT * FROM shelters WHERE id=?", (sid,)).fetchone()
    return _enrich_shelter_row(row) if row else None


def list_shelters(
    bounds: tuple[float, float, float, float] | None = None,
    operating_status: str | None = None,
    include_demo: bool = True,
) -> list[dict]:
    query = "SELECT * FROM shelters WHERE 1=1"
    params: list = []
    if bounds is not None:
        min_lat, max_lat, min_lon, max_lon = bounds
        query += " AND lat >= ? AND lat <= ? AND lon >= ? AND lon <= ?"
        params.extend([min_lat, max_lat, min_lon, max_lon])
    if operating_status:
        query += " AND operating_status = ?"
        params.append(operating_status)
    if not include_demo:
        query += " AND verification_status != 'demo'"
    query += " ORDER BY name ASC"
    rows = _conn().execute(query, params).fetchall()
    return [_enrich_shelter_row(r) for r in rows]


def update_shelter(sid: str, data: dict) -> dict | None:
    conn = _conn()
    existing = get_shelter(sid)
    if not existing:
        return None
    allowed_fields = (
        "name", "shelter_type", "lat", "lon", "address", "locality",
        "contact_phone", "contact_name", "capacity", "current_occupancy",
        "accessibility_notes", "operating_status", "verification_status",
        "source", "last_verified_at", "notes",
    )
    fields = []
    values = []
    for key in allowed_fields:
        if key in data:
            fields.append(f"{key}=?")
            values.append(data[key])
    if not fields:
        return existing
    fields.append("updated_at=?")
    values.append(now_iso())
    values.append(sid)
    conn.execute(f"UPDATE shelters SET {', '.join(fields)} WHERE id=?", values)
    conn.commit()
    return _require_row(get_shelter(sid), "shelter", sid)
