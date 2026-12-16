from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

from backend.app import database
from backend.app.main import app as fastapi_app


class VehicleConstraintAndApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmpdir.name) / "test_vehicles.db"
        self.orig_db_path = database._DB_PATH
        database.close_all_connections()
        database._DB_PATH = self.db_path
        database.init_db()

    def tearDown(self) -> None:
        database.close_all_connections()
        database._DB_PATH = self.orig_db_path
        self.tmpdir.cleanup()

    def test_duplicate_vehicle_number_returns_409_on_create_and_update(self) -> None:
        with TestClient(fastapi_app) as client:
            r1 = client.post("/api/vehicles", json={"vehicle_number": "DUP-101", "type": "Truck"})
            self.assertEqual(r1.status_code, 200)

            r_dup = client.post("/api/vehicles", json={"vehicle_number": "DUP-101", "type": "Van"})
            self.assertEqual(r_dup.status_code, 409)
            self.assertIn("already exists", r_dup.json()["detail"])

            r2 = client.post("/api/vehicles", json={"vehicle_number": "DUP-102", "type": "Jeep"})
            self.assertEqual(r2.status_code, 200)
            v2_id = r2.json()["id"]

            r_patch_dup = client.patch(f"/api/vehicles/{v2_id}", json={"vehicle_number": "DUP-101"})
            self.assertEqual(r_patch_dup.status_code, 409)
            self.assertIn("already exists", r_patch_dup.json()["detail"])

    def test_gps_update_for_missing_vehicle_returns_404(self) -> None:
        with TestClient(fastapi_app) as client:
            res = client.post(
                "/api/vehicles/gps",
                json={"vehicle_id": "VEH-DOES-NOT-EXIST", "lat": 23.73, "lon": 92.72, "speed": 20, "heading": 0},
            )
            self.assertEqual(res.status_code, 404)
            self.assertEqual(res.json()["detail"], "Vehicle not found")


if __name__ == "__main__":
    unittest.main()
