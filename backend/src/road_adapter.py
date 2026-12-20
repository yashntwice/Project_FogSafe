"""Open-Meteo model forecasts and OSRM road geometry through standard HTTP."""

import json
import math
import os
import re
from datetime import UTC, datetime, timedelta
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from road_common import parse_timestamp
from road_engine import distance_km, visibility_risk


def airport_observation(location):
    """Return the nearest usable METAR within 50 km and 90 minutes."""
    lat, lon = location["latitude"], location["longitude"]
    padding = min(180, 0.46 / max(0.01, math.cos(math.radians(lat))))
    bounds = [max(-90, lat - 0.46), max(-180, lon - padding),
              min(90, lat + 0.46), min(180, lon + padding)]
    query = urlencode({"bbox": ",".join(f"{value:.3f}" for value in bounds), "format": "json", "hours": 2})
    request = Request("https://aviationweather.gov/api/data/metar?" + query,
                      headers={"User-Agent": "FogSafe/1.0 (visibility comparison)"})
    try:
        with urlopen(request, timeout=8) as response:
            raw = response.read(2_000_001)
            if not raw:
                return {"status": "NO_RECENT_OBSERVATION"}
            if len(raw) > 2_000_000:
                raise ValueError("Observation response exceeds size limit")
            rows = json.loads(raw)
        now = datetime.now(UTC)
        candidates = []
        for row in rows:
            try:
                stamp = datetime.fromtimestamp(float(row["obsTime"]), UTC)
                age = (now - stamp).total_seconds() / 60
                distance = distance_km([lon, lat], [float(row["lon"]), float(row["lat"])])
                visibility = str(row["visib"])
                metres = float(visibility.rstrip("+")) * 1609.344
                if not math.isfinite(metres) or metres < 0 or not -5 <= age <= 90 or distance > 50:
                    continue
                raw_report = row.get("rawOb", "")
                relation = "GREATER_THAN" if visibility.endswith("+") else "REPORTED"
                metric_visibility = re.search(r"\b(\d{4})(?:NDV)?\b", raw_report)
                if "SM" not in raw_report and metric_visibility:
                    metres = int(metric_visibility.group(1))
                    if metres == 9999:
                        metres, relation = 10000, "GREATER_THAN"
                if "M1/4SM" in raw_report:
                    relation = "LESS_THAN"
                candidates.append({"status": "AVAILABLE", "station_id": row["icaoId"],
                                   "station_name": row.get("name") or row["icaoId"],
                                   "distance_km": round(distance, 1), "visibility_m": round(metres),
                                   "visibility_relation": relation, "timestamp_iso": stamp.isoformat(),
                                   "weather_codes": row.get("wxString") or "", "raw_report": raw_report,
                                   "source": "aviationweather.gov"})
            except (KeyError, TypeError, ValueError, OverflowError):
                continue
        return min(candidates, key=lambda item: (item["distance_km"], -parse_timestamp(item["timestamp_iso"]).timestamp())) if candidates else {"status": "NO_RECENT_OBSERVATION"}
    except (OSError, ValueError, TypeError):
        return {"status": "UNAVAILABLE"}


def read_json(url, max_bytes=2_000_000, timeout=3):
    with urlopen(url, timeout=timeout) as response:
        raw = response.read(max_bytes + 1)
    if len(raw) > max_bytes:
        raise ValueError("Provider response exceeds size limit")
    return json.loads(raw)


def weather_series(location, airport_visibility=True):
    fields = ["temperature_2m", "relative_humidity_2m", "dew_point_2m",
              "wind_speed_10m", "wind_direction_10m", "weather_code", "is_day"]
    fields.append("visibility")
    query = urlencode({"latitude": location["latitude"], "longitude": location["longitude"],
                       "hourly": ",".join(fields), "forecast_days": 3, "past_days": 1,
                       "timezone": "UTC", "wind_speed_unit": "ms"})
    payload = read_json(os.environ.get("WEATHER_API_URL", "https://api.open-meteo.com/v1/forecast") + "?" + query)
    hourly = payload["hourly"]
    observation = airport_observation(location) if airport_visibility else None
    now = datetime.now(UTC)
    current_hour = now.replace(minute=0, second=0, microsecond=0)
    rows = []
    for index, stamp in enumerate(hourly["time"]):
        row = {field: hourly[field][index] if field in hourly else None for field in fields}
        row.update(timestamp_iso=parse_timestamp(stamp + "+00:00").isoformat(), source="open-meteo",
                   data_kind="MODEL_FORECAST", fetched_at=datetime.now(UTC).isoformat())
        if not airport_visibility:
            row.update(visibility_source="open-meteo", visibility_kind="MODEL_FORECAST")
            rows.append(row)
            continue
        row["forecast_visibility"] = row.get("visibility")
        row.update(visibility=None, visibility_source="aviationweather.gov",
                   visibility_kind="AIRPORT_OBSERVATION", fog_detected=None)
        if parse_timestamp(row["timestamp_iso"]) == current_hour:
            row["airport_observation"] = observation
            if observation["status"] == "AVAILABLE":
                row.update(visibility=observation["visibility_m"],
                           fog_detected="FG" in observation["weather_codes"],
                           visibility_relation=observation["visibility_relation"],
                           visibility_timestamp_iso=observation["timestamp_iso"])
        rows.append(row)
    return rows


def weather_at(rows, when, forecast=False):
    target = parse_timestamp(when)
    eligible = [row for row in rows if parse_timestamp(row["timestamp_iso"]) <= target < parse_timestamp(row["timestamp_iso"]) + timedelta(hours=1)]
    if not eligible:
        return {"risk_state": "INSUFFICIENT_DATA", "reason": "FORECAST_UNAVAILABLE", "timestamp_iso": target.isoformat()}
    row = eligible[-1]
    if forecast and "forecast_visibility" in row:
        row = {**row, "visibility": row["forecast_visibility"], "visibility_source": "open-meteo",
               "visibility_kind": "MODEL_FORECAST", "fog_detected": None}
        row.pop("visibility_relation", None)
        row.pop("visibility_timestamp_iso", None)
    if row.get("visibility_source") == "aviationweather.gov":
        now = datetime.now(UTC)
        if not now - timedelta(minutes=5) <= target <= now + timedelta(minutes=1):
            row = {**row, "visibility": None, "fog_detected": None}
    return {**row, "risk_state": visibility_risk(row.get("visibility"))}


def road_routes(origin, destination):
    coords = f"{origin['longitude']},{origin['latitude']};{destination['longitude']},{destination['latitude']}"
    base = os.environ.get("ROUTING_API_URL", "https://router.project-osrm.org").rstrip("/")
    payload = read_json(
        f"{base}/route/v1/driving/{coords}?alternatives=true&overview=full&geometries=geojson&annotations=duration&steps=true",
        max_bytes=16_000_000, timeout=8,
    )
    if payload.get("code") != "Ok" or not payload.get("routes"):
        raise ValueError("Routing provider could not find a road route")
    return payload["routes"][:3]
