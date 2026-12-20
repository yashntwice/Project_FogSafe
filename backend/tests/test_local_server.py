import json
import sys
import tempfile
import threading
import unittest
from datetime import UTC, datetime, timedelta
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import MagicMock, patch
from urllib.request import Request, urlopen

from botocore.credentials import Credentials

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import local_server  # noqa: E402
import road_handler  # noqa: E402


class LocalServerTests(unittest.TestCase):
    def setUp(self):
        self.store = local_server.install_local_aws_shim()

    def test_build_api_event_matches_all_routes(self):
        self.assertEqual(local_server.build_api_event("GET", "/weather", "latitude=28.6&longitude=77.2", "")["routeKey"], "GET /weather")
        self.assertEqual(local_server.build_api_event("POST", "/routes/compare", "", "{}")["routeKey"], "POST /routes/compare")
        journey_event = local_server.build_api_event("POST", "/journeys/abc123/position", "", "{}")
        self.assertEqual(journey_event["routeKey"], "POST /journeys/{journey_id}/position")
        self.assertEqual(journey_event["pathParameters"], {"journey_id": "abc123"})
        self.assertIsNone(local_server.build_api_event("DELETE", "/journeys/abc123", "", ""))

    def test_in_memory_alert_lease_deduplicates_repeats(self):
        journey = {"journey_id": "j1"}
        first = road_handler._alert(journey, "PRE_JOURNEY", "Fog warning", "initial")
        second = road_handler._alert(journey, "PRE_JOURNEY", "Fog warning", "initial")
        self.assertEqual(first["status"], "PUBLISHED")
        self.assertEqual(second["status"], "ALREADY_RECORDED")
        self.assertEqual(len(self.store.sns.published), 1)

    def test_resolve_frontend_file_blocks_traversal(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "frontend"
            root.mkdir()
            (root / "index.html").write_text("<h1>FogSafe</h1>", encoding="utf-8")
            (Path(tmp) / "secret.txt").write_text("nope", encoding="utf-8")
            self.assertEqual(local_server.resolve_frontend_file("/", root), root / "index.html")
            self.assertIsNone(local_server.resolve_frontend_file("/../secret.txt", root))

    @patch("road_handler.road_routes")
    @patch("road_handler._weather")
    def test_http_roundtrip_journey_creation_and_lookup(self, weather, routes):
        weather.return_value = {"risk_state": "HIGH", "visibility": 300, "timestamp_iso": datetime.now(UTC).isoformat()}
        routes.return_value = [{"geometry": {"type": "LineString", "coordinates": [[77, 28], [78, 28]]}, "duration": 3600, "distance": 100000}]

        with tempfile.TemporaryDirectory() as tmp:
            frontend = Path(tmp)
            (frontend / "index.html").write_text("<html>FogSafe</html>", encoding="utf-8")

            class TestHandler(local_server.FogSafeRequestHandler):
                frontend_dir = frontend

            server = ThreadingHTTPServer(("127.0.0.1", 0), TestHandler)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            base = f"http://127.0.0.1:{server.server_address[1]}"
            try:
                with urlopen(f"{base}/health") as res:
                    self.assertEqual(json.loads(res.read()), {"status": "ok", "mode": "local"})
                with urlopen(f"{base}/") as res:
                    self.assertEqual(res.read().decode("utf-8"), "<html>FogSafe</html>")
                for key in ("", "sample-browser-key"):
                    with patch.dict("os.environ", {"FOGSAFE_GOOGLE_MAPS_EMBED_KEY": key}):
                        with urlopen(f"{base}/config/maps") as res:
                            self.assertEqual(json.loads(res.read()), {"embed_key": key})

                payload = json.dumps({
                    "origin": {"latitude": 28, "longitude": 77},
                    "destination": {"latitude": 28, "longitude": 78},
                    "departure_iso": (datetime.now(UTC) + timedelta(minutes=10)).isoformat(),
                }).encode("utf-8")
                req = Request(f"{base}/journeys", data=payload, headers={"Content-Type": "application/json"}, method="POST")
                with urlopen(req) as res:
                    created = json.loads(res.read())
                self.assertEqual(created["status"], "ACTIVE")
                self.assertEqual(created["alert"]["status"], "PUBLISHED")

                with urlopen(f"{base}/journeys/{created['journey_id']}") as res:
                    fetched = json.loads(res.read())
                self.assertEqual(fetched["journey_id"], created["journey_id"])

                now_iso = datetime.now(UTC).isoformat()
                pos_payload = json.dumps({"latitude": 28, "longitude": 77, "timestamp_iso": now_iso, "speed_ms": 10}).encode("utf-8")
                pos_req = Request(
                    f"{base}/journeys/{created['journey_id']}/position",
                    data=pos_payload,
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with patch("road_handler._outlook", return_value={
                    "latitude": 28,
                    "longitude": 78,
                    "distance_km": 100.0,
                    "weather": {"risk_state": "VERY_HIGH", "visibility": 150},
                    "deterioration_next_hour": True,
                    "potential_improvement_iso": (datetime.now(UTC) + timedelta(hours=2)).isoformat(),
                }):
                    with urlopen(pos_req) as res:
                        pos_result = json.loads(res.read())
                    self.assertEqual(pos_result["progress_km"], 0)
                    alerts = {item["alert_id"].split("-")[1]: item for item in pos_result["alerts"]}
                    upcoming = alerts["UPCOMING_FOG_ZONE"]
                    self.assertEqual(upcoming["status"], "PUBLISHED")
                    self.assertEqual(upcoming["distance_km"], 100)
                    self.assertEqual(upcoming["eta_minutes"], 167)
                    statuses = {kind: item["status"] for kind, item in alerts.items()}
                    self.assertEqual(statuses.get("WEATHER_DETERIORATION"), "PUBLISHED")
                    self.assertEqual(statuses.get("DEPARTURE_TIME"), "PUBLISHED")

                with patch("road_handler._outlook", return_value={
                    "distance_km": 0,
                    "weather": {"risk_state": "VERY_HIGH", "visibility": 150},
                }):
                    with urlopen(pos_req) as res:
                        at_checkpoint = json.loads(res.read())
                    self.assertEqual(at_checkpoint["samples"][0]["weather"]["visibility"], 150)
                    self.assertEqual(at_checkpoint["alerts"], [])
            finally:
                server.shutdown()
                server.server_close()
                thread.join(timeout=2)

    def test_aws_proxy_infers_region_and_signs_requests(self):
        fake_response = MagicMock()
        fake_response.status = 200
        fake_response.read.return_value = b'{"ok":true}'
        fake_response.headers.get.return_value = "application/json"
        fake_response.__enter__.return_value = fake_response

        with patch.dict("os.environ", {}, clear=True), patch("local_server.boto3.Session") as mock_session, patch(
            "local_server.urlopen", return_value=fake_response
        ) as mock_open:
            mock_session.return_value.region_name = None
            mock_session.return_value.get_credentials.return_value = Credentials("AKIAEXAMPLE", "SECRETKEYEXAMPLE")
            proxy = local_server.AwsApiProxy("https://abc123.execute-api.ap-southeast-2.amazonaws.com/")
            self.assertEqual(proxy.region, "ap-southeast-2")
            status, body, content_type = proxy.forward("GET", "/weather", "latitude=28&longitude=77", "")

        self.assertEqual(status, 200)
        self.assertEqual(body, '{"ok":true}')
        self.assertEqual(content_type, "application/json")
        outbound_req = mock_open.call_args[0][0]
        lower_headers = {key.lower(): value for key, value in outbound_req.header_items()}
        self.assertIn("authorization", lower_headers)
        self.assertIn("AWS4-HMAC-SHA256", lower_headers["authorization"])
        self.assertIn("x-amz-date", lower_headers)

    def test_aws_proxy_returns_500_when_credentials_missing(self):
        proxy = local_server.AwsApiProxy("https://abc123.execute-api.ap-southeast-2.amazonaws.com", region="ap-southeast-2")
        with patch("local_server.boto3.Session") as mock_session:
            mock_session.return_value.get_credentials.return_value = None
            status, body, _ = proxy.forward("GET", "/weather", "", "")
        self.assertEqual(status, 500)
        self.assertIn("credentials", json.loads(body)["error"].lower())
