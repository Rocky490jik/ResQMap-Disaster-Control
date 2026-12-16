from __future__ import annotations

import math

if __package__ in (None, ""):
    import sys
    from pathlib import Path

    sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
    from backend.app.database import get_shelter, insert_shelter, list_shelters
else:
    from ..database import get_shelter, insert_shelter, list_shelters


EARTH_RADIUS_KM = 6371.0

SHELTER_DISCLAIMER = (
    "Shelter status can change rapidly during emergencies. "
    "Verify conditions locally and follow official emergency instructions."
)

# Demo placeholders only — never represent these as real, open, or officially designated shelters.
DEMO_SHELTERS = [
    {
        "id": "SHL-DEMO-AIZAWL-1",
        "name": "Demo Shelter A — Aizawl Central Zone (Placeholder)",
        "shelter_type": "community_hall",
        "lat": 23.7307,
        "lon": 92.7195,
        "address": "Demo coordinates near Aizawl Central — not a verified shelter address",
        "locality": "Aizawl, Mizoram",
        "contact_phone": None,
        "contact_name": None,
        "capacity": None,
        "current_occupancy": None,
        "accessibility_notes": "Demo placeholder — accessibility not verified",
        "operating_status": "unknown",
        "verification_status": "demo",
        "source": "Demo data — not for navigation",
        "last_verified_at": None,
        "notes": "Demo data — not for navigation. Replace with official DDMA/SDMA shelter records.",
    },
    {
        "id": "SHL-DEMO-AIZAWL-2",
        "name": "Demo Shelter B — Aizawl North Ridge (Placeholder)",
        "shelter_type": "school",
        "lat": 23.7482,
        "lon": 92.7244,
        "address": "Demo coordinates near Aizawl North — not a verified shelter address",
        "locality": "Aizawl, Mizoram",
        "contact_phone": None,
        "contact_name": None,
        "capacity": None,
        "current_occupancy": None,
        "accessibility_notes": "Demo placeholder — accessibility not verified",
        "operating_status": "unknown",
        "verification_status": "demo",
        "source": "Demo data — not for navigation",
        "last_verified_at": None,
        "notes": "Demo data — not for navigation. Replace with official DDMA/SDMA shelter records.",
    },
    {
        "id": "SHL-DEMO-AIZAWL-3",
        "name": "Demo Shelter C — Aizawl South Sector (Placeholder)",
        "shelter_type": "relief_camp",
        "lat": 23.7058,
        "lon": 92.7112,
        "address": "Demo coordinates near Aizawl South — not a verified shelter address",
        "locality": "Aizawl, Mizoram",
        "contact_phone": None,
        "contact_name": None,
        "capacity": None,
        "current_occupancy": None,
        "accessibility_notes": "Demo placeholder — accessibility not verified",
        "operating_status": "unknown",
        "verification_status": "demo",
        "source": "Demo data — not for navigation",
        "last_verified_at": None,
        "notes": "Demo data — not for navigation. Replace with official DDMA/SDMA shelter records.",
    },
    {
        "id": "SHL-DEMO-GUWAHATI-1",
        "name": "Demo Shelter — Guwahati Sector (Placeholder)",
        "shelter_type": "stadium",
        "lat": 26.1489,
        "lon": 91.7445,
        "address": "Demo coordinates near Kamrup Metropolitan — not a verified shelter address",
        "locality": "Kamrup Metropolitan, Assam",
        "contact_phone": None,
        "contact_name": None,
        "capacity": None,
        "current_occupancy": None,
        "accessibility_notes": "Demo placeholder — accessibility not verified",
        "operating_status": "unknown",
        "verification_status": "demo",
        "source": "Demo data — not for navigation",
        "last_verified_at": None,
        "notes": "Demo data — not for navigation. Replace with official ASDMA shelter records.",
    },
    {
        "id": "SHL-DEMO-SHILLONG-1",
        "name": "Demo Shelter — Shillong Sector (Placeholder)",
        "shelter_type": "community_hall",
        "lat": 25.5742,
        "lon": 91.8861,
        "address": "Demo coordinates near East Khasi Hills — not a verified shelter address",
        "locality": "East Khasi Hills, Meghalaya",
        "contact_phone": None,
        "contact_name": None,
        "capacity": None,
        "current_occupancy": None,
        "accessibility_notes": "Demo placeholder — accessibility not verified",
        "operating_status": "unknown",
        "verification_status": "demo",
        "source": "Demo data — not for navigation",
        "last_verified_at": None,
        "notes": "Demo data — not for navigation. Replace with official SDMA shelter records.",
    },
    {
        "id": "SHL-DEMO-IMPHAL-1",
        "name": "Demo Shelter — Imphal East Sector (Placeholder)",
        "shelter_type": "school",
        "lat": 24.8224,
        "lon": 93.9442,
        "address": "Demo coordinates near Imphal East — not a verified shelter address",
        "locality": "Imphal East, Manipur",
        "contact_phone": None,
        "contact_name": None,
        "capacity": None,
        "current_occupancy": None,
        "accessibility_notes": "Demo placeholder — accessibility not verified",
        "operating_status": "unknown",
        "verification_status": "demo",
        "source": "Demo data — not for navigation",
        "last_verified_at": None,
        "notes": "Demo data — not for navigation. Replace with official SDMA shelter records.",
    },
    {
        "id": "SHL-DEMO-AGARTALA-1",
        "name": "Demo Shelter — Agartala Sector (Placeholder)",
        "shelter_type": "government_building",
        "lat": 23.8369,
        "lon": 91.2932,
        "address": "Demo coordinates near West Tripura — not a verified shelter address",
        "locality": "West Tripura, Tripura",
        "contact_phone": None,
        "contact_name": None,
        "capacity": None,
        "current_occupancy": None,
        "accessibility_notes": "Demo placeholder — accessibility not verified",
        "operating_status": "unknown",
        "verification_status": "demo",
        "source": "Demo data — not for navigation",
        "last_verified_at": None,
        "notes": "Demo data — not for navigation. Replace with official SDMA shelter records.",
    },
    {
        "id": "SHL-DEMO-KOHIMA-1",
        "name": "Demo Shelter — Kohima Sector (Placeholder)",
        "shelter_type": "community_hall",
        "lat": 25.6708,
        "lon": 94.1039,
        "address": "Demo coordinates near Kohima — not a verified shelter address",
        "locality": "Kohima, Nagaland",
        "contact_phone": None,
        "contact_name": None,
        "capacity": None,
        "current_occupancy": None,
        "accessibility_notes": "Demo placeholder — accessibility not verified",
        "operating_status": "unknown",
        "verification_status": "demo",
        "source": "Demo data — not for navigation",
        "last_verified_at": None,
        "notes": "Demo data — not for navigation. Replace with official NSDMA shelter records.",
    },
    {
        "id": "SHL-DEMO-BENGALURU-CENTRAL-1",
        "name": "Demo Safe Zone — Bengaluru Central (Placeholder)",
        "shelter_type": "community_hall",
        "lat": 12.9756,
        "lon": 77.6050,
        "address": "Demo coordinates near MG Road — not a verified shelter address",
        "locality": "Bengaluru Central, Karnataka",
        "contact_phone": None,
        "contact_name": None,
        "capacity": None,
        "current_occupancy": None,
        "accessibility_notes": "Demo placeholder — accessibility not verified",
        "operating_status": "unknown",
        "verification_status": "demo",
        "source": "Demo data — not for navigation",
        "last_verified_at": None,
        "notes": "Demo data — not for navigation. Replace with official BBMP/KSNDMC shelter records.",
    },
    {
        "id": "SHL-DEMO-BENGALURU-NORTH-1",
        "name": "Demo Safe Zone — Bengaluru North (Placeholder)",
        "shelter_type": "school",
        "lat": 13.1007,
        "lon": 77.5963,
        "address": "Demo coordinates near Yelahanka — not a verified shelter address",
        "locality": "Bengaluru North, Karnataka",
        "contact_phone": None,
        "contact_name": None,
        "capacity": None,
        "current_occupancy": None,
        "accessibility_notes": "Demo placeholder — accessibility not verified",
        "operating_status": "unknown",
        "verification_status": "demo",
        "source": "Demo data — not for navigation",
        "last_verified_at": None,
        "notes": "Demo data — not for navigation. Replace with official BBMP/KSNDMC shelter records.",
    },
    {
        "id": "SHL-DEMO-BENGALURU-SOUTH-1",
        "name": "Demo Safe Zone — Bengaluru South (Placeholder)",
        "shelter_type": "relief_camp",
        "lat": 12.9250,
        "lon": 77.5838,
        "address": "Demo coordinates near Jayanagar — not a verified shelter address",
        "locality": "Bengaluru South, Karnataka",
        "contact_phone": None,
        "contact_name": None,
        "capacity": None,
        "current_occupancy": None,
        "accessibility_notes": "Demo placeholder — accessibility not verified",
        "operating_status": "unknown",
        "verification_status": "demo",
        "source": "Demo data — not for navigation",
        "last_verified_at": None,
        "notes": "Demo data — not for navigation. Replace with official BBMP/KSNDMC shelter records.",
    },
]


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Return great-circle distance in kilometers between two WGS84 coordinates."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lambda = math.radians(lon2 - lon1)

    a = (
        math.sin(d_phi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(d_lambda / 2.0) ** 2
    )
    c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))
    return EARTH_RADIUS_KM * c


def seed_demo_shelters() -> int:
    """Seed missing demo placeholders on an empty/demo database, without polluting real-only data."""
    existing = list_shelters()
    if existing and not any(item.get("verification_status") == "demo" for item in existing):
        return 0
    existing_ids = {item["id"] for item in existing}
    inserted = 0
    for item in DEMO_SHELTERS:
        if item["id"] in existing_ids:
            continue
        insert_shelter(item)
        inserted += 1
    return inserted


def query_shelters(
    lat: float | None = None,
    lon: float | None = None,
    radius_km: float | None = None,
    bounds: tuple[float, float, float, float] | None = None,
    operating_status: str | None = None,
    include_demo: bool = True,
    limit: int = 50,
) -> dict:
    """List shelters filtered by bounds/proximity, sorted nearest-first when origin is provided."""
    items = list_shelters(
        bounds=bounds,
        operating_status=operating_status,
        include_demo=include_demo,
    )

    if lat is not None and lon is not None:
        enriched = []
        for item in items:
            dist = round(haversine_km(lat, lon, float(item["lat"]), float(item["lon"])), 2)
            if radius_km is not None and dist > radius_km:
                continue
            item["distance_km"] = dist
            item["distance_unit"] = "km"
            enriched.append(item)
        enriched.sort(key=lambda s: (s["distance_km"], (s.get("name") or "").lower()))
        items = enriched
    else:
        for item in items:
            item["distance_km"] = None
            item["distance_unit"] = "km"

    items = items[:limit]
    return {
        "items": items,
        "count": len(items),
        "distance_unit": "km",
        "has_demo_data": any(item.get("verification_status") == "demo" for item in items),
        "disclaimer": SHELTER_DISCLAIMER,
    }


def get_shelter_detail(
    shelter_id: str,
    lat: float | None = None,
    lon: float | None = None,
) -> dict | None:
    item = get_shelter(shelter_id)
    if not item:
        return None
    if lat is not None and lon is not None:
        item["distance_km"] = round(haversine_km(lat, lon, float(item["lat"]), float(item["lon"])), 2)
    else:
        item["distance_km"] = None
    item["distance_unit"] = "km"
    return item
