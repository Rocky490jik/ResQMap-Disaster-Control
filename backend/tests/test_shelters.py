from __future__ import annotations

import os
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from backend.app import database
from backend.app.services import shelter_service

try:
    from fastapi.testclient import TestClient  # type: ignore
    from backend.app.main import app as fastapi_app
    HAS_FASTAPI = True
except ImportError:
    TestClient = None
    fastapi_app = None
    HAS_FASTAPI = False


class ShelterDbAndServiceTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmpdir.name) / "test_ner.db"
        self.orig_db_path = database._DB_PATH
        database.close_all_connections()
        database._DB_PATH = self.db_path
        database.init_db()

    def tearDown(self) -> None:
        database.close_all_connections()
        database._DB_PATH = self.orig_db_path
        self.tmpdir.cleanup()

    def test_init_db_safely_migrates_existing_database(self) -> None:
        # Simulate an older database that only has vehicles table and no shelters table
        database.close_all_connections()
        legacy_path = Path(self.tmpdir.name) / "legacy.db"
        conn = sqlite3.connect(str(legacy_path))
        conn.execute("CREATE TABLE vehicles (id TEXT PRIMARY KEY, vehicle_number TEXT UNIQUE NOT NULL, type TEXT NOT NULL, driver_name TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL)")
        conn.execute("INSERT INTO vehicles VALUES ('VEH-1', 'TRK-1', 'Truck', 'Test', 'available', '2026-01-01T00:00:00Z')")
        conn.commit()
        conn.close()

        database._DB_PATH = legacy_path
        database.init_db()

        vehicles = database.list_vehicles()
        self.assertEqual(len(vehicles), 1)
        self.assertEqual(vehicles[0]["id"], "VEH-1")
        self.assertEqual(database.list_shelters(), [])

    def test_insert_get_update_without_inferring_missing_fields(self) -> None:
        created = database.insert_shelter({
            "id": "SHL-TEST-1",
            "name": "Test Community Hall",
            "shelter_type": "community_hall",
            "lat": 23.7300,
            "lon": 92.7200,
            "locality": "Aizawl",
            "operating_status": "unknown",
            "verification_status": "verified",
            "source": "Test DDMA",
        })
        self.assertEqual(created["id"], "SHL-TEST-1")
        self.assertIsNone(created["capacity"])
        self.assertIsNone(created["current_occupancy"])
        self.assertIsNone(created["available_capacity"])
        self.assertIsNone(created["contact_phone"])
        self.assertFalse(created["is_demo"])

        updated = database.update_shelter("SHL-TEST-1", {
            "capacity": 120,
            "current_occupancy": 45,
            "operating_status": "open",
            "last_verified_at": "2026-12-09T10:00:00Z",
        })
        self.assertIsNotNone(updated)
        self.assertEqual(updated["available_capacity"], 75)
        self.assertEqual(updated["operating_status"], "open")

    def test_haversine_and_proximity_sorting(self) -> None:
        # Known distance Aizawl (23.7271, 92.7176) to Guwahati (26.1445, 91.7362) ~ 286 km
        dist = shelter_service.haversine_km(23.7271, 92.7176, 26.1445, 91.7362)
        self.assertTrue(270.0 < dist < 305.0, f"Unexpected Haversine distance: {dist}")

        database.insert_shelter({
            "id": "SHL-FAR",
            "name": "Guwahati Shelter",
            "shelter_type": "stadium",
            "lat": 26.1445,
            "lon": 91.7362,
            "operating_status": "open",
            "verification_status": "verified",
            "source": "ASDMA",
        })
        database.insert_shelter({
            "id": "SHL-NEAR",
            "name": "Aizawl Near Shelter",
            "shelter_type": "school",
            "lat": 23.7350,
            "lon": 92.7200,
            "operating_status": "open",
            "verification_status": "verified",
            "source": "Mizoram SDMA",
        })

        res = shelter_service.query_shelters(lat=23.7271, lon=92.7176)
        self.assertEqual(res["distance_unit"], "km")
        self.assertEqual([item["id"] for item in res["items"]], ["SHL-NEAR", "SHL-FAR"])
        self.assertLess(res["items"][0]["distance_km"], 2.0)

        within_10 = shelter_service.query_shelters(lat=23.7271, lon=92.7176, radius_km=10.0)
        self.assertEqual([item["id"] for item in within_10["items"]], ["SHL-NEAR"])

        bounded = shelter_service.query_shelters(bounds=(25.0, 27.0, 91.0, 92.5))
        self.assertEqual([item["id"] for item in bounded["items"]], ["SHL-FAR"])

    def test_demo_seeding_is_idempotent_and_clearly_labeled(self) -> None:
        inserted = shelter_service.seed_demo_shelters()
        self.assertGreater(inserted, 0)
        self.assertEqual(shelter_service.seed_demo_shelters(), 0)

        all_items = shelter_service.query_shelters(lat=23.7271, lon=92.7176)["items"]
        self.assertTrue(all(item["verification_status"] == "demo" for item in all_items))
        self.assertTrue(all(item["operating_status"] == "unknown" for item in all_items))
        self.assertTrue(all("Demo data" in item["source"] for item in all_items))
        self.assertTrue(all(item["capacity"] is None for item in all_items))


@unittest.skipUnless(HAS_FASTAPI, "FastAPI not installed in active Python environment")
class ShelterApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmpdir.name) / "api_test.db"
        self.orig_db_path = database._DB_PATH
        database.close_all_connections()
        database._DB_PATH = self.db_path
        database.init_db()
        shelter_service.seed_demo_shelters()
        self.client = TestClient(fastapi_app)

    def tearDown(self) -> None:
        database.close_all_connections()
        database._DB_PATH = self.orig_db_path
        self.tmpdir.cleanup()

    def test_list_and_get_shelter_endpoints(self) -> None:
        r = self.client.get("/api/shelters?lat=23.7271&lon=92.7176&radius_km=25")
        self.assertEqual(r.status_code, 200)
        data = r.json()
        self.assertEqual(data["distance_unit"], "km")
        self.assertTrue(data["has_demo_data"])
        self.assertGreater(len(data["items"]), 0)
        distances = [i["distance_km"] for i in data["items"]]
        self.assertEqual(distances, sorted(distances))

        bad = self.client.get("/api/shelters?lat=23.7271")
        self.assertEqual(bad.status_code, 422)

        detail = self.client.get("/api/shelters/SHL-DEMO-AIZAWL-1?lat=23.7271&lon=92.7176")
        self.assertEqual(detail.status_code, 200)
        self.assertEqual(detail.json()["id"], "SHL-DEMO-AIZAWL-1")

    def test_admin_create_and_update_auth_enforced(self) -> None:
        payload = {
            "id": "SHL-AUTH-1",
            "name": "Verified Relief Hall",
            "shelter_type": "relief_camp",
            "lat": 23.73,
            "lon": 92.71,
            "operating_status": "open",
            "verification_status": "verified",
            "source": "Mizoram SDMA",
        }
        unauth = self.client.post("/api/shelters", json=payload)
        self.assertEqual(unauth.status_code, 401)

        with patch("backend.app.main.get_settings") as mock_settings:
            mock_settings.return_value.shelter_admin_key = "test-secret"
            mock_settings.return_value.shelter_admin_emails = ""
            mock_settings.return_value.firebase_project_id = ""
            mock_settings.return_value.firebase_client_email = ""
            mock_settings.return_value.firebase_private_key = ""
            mock_settings.return_value.firebase_service_account_file = ""

            created = self.client.post(
                "/api/shelters",
                json=payload,
                headers={"X-Admin-Key": "test-secret"},
            )
            self.assertEqual(created.status_code, 201)
            self.assertEqual(created.json()["id"], "SHL-AUTH-1")

            patched = self.client.patch(
                "/api/shelters/SHL-AUTH-1",
                json={"operating_status": "full", "capacity": 100, "current_occupancy": 100},
                headers={"X-Admin-Key": "test-secret"},
            )
            self.assertEqual(patched.status_code, 200)
            self.assertEqual(patched.json()["operating_status"], "full")
            self.assertEqual(patched.json()["available_capacity"], 0)


if __name__ == "__main__":
    unittest.main()
