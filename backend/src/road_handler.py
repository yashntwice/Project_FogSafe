"""Road weather, forecast, route comparison, and journey advisory API."""

import json
import os
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from urllib.error import URLError
from uuid import uuid4

import boto3

from road_common import ApiError, _body, _identifier, table
from road_common import parse_timestamp
from road_adapter import airport_observation, road_routes, weather_at, weather_series
from road_engine import LEVELS, coordinate, distance_km, exposure, sample_geometry


def response(status, data):
    return {"statusCode": status, "headers": {"content-type": "application/json", "cache-control": "no-store"},
            "body": json.dumps(data, default=float, allow_nan=False)}


def _weather(location, when, delays=()):
    try:
        rows = weather_series(location, airport_visibility=False)
        current = weather_at(rows, when)
        if delays:
            current["later_risks"] = [
                weather_at(rows, when + timedelta(minutes=delay))["risk_state"]
                for delay in delays
            ]
        return current
    except (OSError, URLError, ValueError, KeyError, IndexError):
        return {"risk_state": "INSUFFICIENT_DATA", "reason": "WEATHER_PROVIDER_UNAVAILABLE", "timestamp_iso": when.isoformat()}


def _outlook(point):
    now = datetime.now(UTC)
    try:
        rows = weather_series(point, airport_visibility=False)
        current = weather_at(rows, now)
        later = [weather_at(rows, now + timedelta(hours=hour)) for hour in range(1, 7)]
        rank = LEVELS.get(current["risk_state"])
        improvement = next((row["timestamp_iso"] for row in later if rank is not None
                            and 0 <= LEVELS.get(row["risk_state"], -1) < rank), None)
        return {**point, "weather": current, "deterioration_next_hour": rank is not None
                and LEVELS.get(later[0]["risk_state"], -1) > rank, "potential_improvement_iso": improvement}
    except (OSError, ValueError, KeyError, IndexError):
        return {**point, "weather": {"risk_state": "INSUFFICIENT_DATA"}}


def _departure_advice(samples, departure, delays):
    baseline = [LEVELS.get(sample["weather"]["risk_state"]) for sample in samples]
    alternatives = [sample["weather"].pop("later_risks", [None] * len(delays)) for sample in samples]
    if None in baseline:
        return {"status": "INSUFFICIENT_DATA"}

    def score(risks):
        return (max(risks), sum(risk >= LEVELS["HIGH"] for risk in risks), sum(risks))

    best_score = score(baseline)
    advice = {"status": "NO_IMPROVEMENT"}
    complete = False
    for delay, states in zip(delays, zip(*alternatives)):
        ranks = [LEVELS.get(state) for state in states]
        if None in ranks:
            continue
        complete = True
        candidate = score(ranks)
        if candidate < best_score:
            best_score = candidate
            advice = {"status": "IMPROVED", "delay_minutes": delay,
                      "departure_iso": (departure + timedelta(minutes=delay)).isoformat(),
                      "heavy_checkpoints": candidate[1], "original_heavy_checkpoints": score(baseline)[1]}
    return advice if complete else {"status": "INSUFFICIENT_DATA"}


def analyze_route(route, departure, delays=()):
    legs = route.get("legs", [])
    durations = [
        seconds for leg in legs
        for seconds in leg.get("annotation", {}).get("duration", [])
    ]
    steps = [step for leg in legs for step in leg.get("steps", [])]
    points = sample_geometry(route["geometry"]["coordinates"], segment_seconds=durations, steps=steps)
    total = points[-1]["distance_km"]
    timing_method = "SEGMENT_DURATION" if "travel_fraction" in points[-1] else "DISTANCE_PROPORTION"

    def inspect(point):
        distance_fraction = point["distance_km"] / total if total else 0
        fraction = point.pop("travel_fraction", distance_fraction)
        arrival = departure + timedelta(seconds=route["duration"] * fraction)
        weather = _weather(point, arrival, delays) if delays else _weather(point, arrival)
        return {**point, "expected_arrival_iso": arrival.isoformat(), "weather": weather}

    with ThreadPoolExecutor(max_workers=8) as pool:
        samples = list(pool.map(inspect, points))
    advice = {"departure_advice": _departure_advice(samples, departure, delays)} if delays else {}
    return {"geometry": route["geometry"], "distance_km": route["distance"] / 1000,
            "duration_mins": route["duration"] / 60, "timing_method": timing_method,
            "directions": [{"road": step.get("name") or step.get("ref") or "",
                            "distance_m": step.get("distance", 0), "duration_seconds": step.get("duration", 0),
                            "maneuver": step.get("maneuver", {}), "exit": step.get("exits")}
                           for step in steps],
            "samples": samples, **exposure(samples), **advice}


def _routes(data):
    origin, destination = coordinate(data.get("origin")), coordinate(data.get("destination"))
    departure = parse_timestamp(data.get("departure_iso", datetime.now(UTC).isoformat()))
    now = datetime.now(UTC)
    horizon = now + timedelta(hours=48)
    if not now - timedelta(minutes=5) <= departure <= horizon:
        raise ValueError("departure_iso must be within the next 48 hours")
    delays = tuple(delay for delay in (30, 60, 90)
                   if departure + timedelta(minutes=delay) <= horizon) if data.get("compare_departures") is True else ()
    routes = [analyze_route(route, departure, delays) for route in road_routes(origin, destination)]
    return {"origin": origin, "destination": destination, "departure_iso": departure.isoformat(), "routes": routes,
            "advisory": "Route colors predict visibility at checkpoint arrival times using Open-Meteo. Current-condition reports use nearby airport observations. Review local road conditions and official guidance."}


def _stored(data):
    return json.loads(json.dumps(data, default=float, allow_nan=False), parse_float=Decimal)


def _journey(journey_id):
    found = table("ROAD_JOURNEYS_TABLE").get_item(Key={"journey_id": journey_id}, ConsistentRead=True).get("Item")
    if not found:
        raise ApiError(404, "Journey not found")
    return json.loads(json.dumps(found, default=float))


def _position(journey, data):
    """Require a recent, accurate GPS point near route geometry before estimating distance ahead."""
    position = coordinate(data)
    accuracy_m = data.get("accuracy_m")
    if accuracy_m is not None and float(accuracy_m) > 100:
        raise ValueError("GPS accuracy must be 100 metres or better")
    stamp = parse_timestamp(data["timestamp_iso"])
    age = (datetime.now(UTC) - stamp).total_seconds()
    if age < -60 or age > 120:
        raise ValueError("Position timestamp must be within the last two minutes")
    coords = journey["route"]["geometry"]["coordinates"]
    current = [position["longitude"], position["latitude"]]
    index = min(range(len(coords)), key=lambda i: distance_km(coords[i], current))
    if distance_km(coords[index], current) > 0.5:
        raise ValueError("Position must be within 500 metres of the planned route")
    progress = sum(distance_km(a, b) for a, b in zip(coords[:index], coords[1:index + 1]))
    progress = max(float(journey.get("progress_km") or 0), progress)
    zones = [sample for sample in journey["route"]["samples"]
             if sample["distance_km"] >= progress and sample["weather"]["risk_state"] in ("HIGH", "VERY_HIGH")]
    return position, progress, zones


def _alert(journey, kind, message, fingerprint):
    """Lease a specific advisory before publishing; retry after a failed/ambiguous publish."""
    alerts = table("ROAD_ALERTS_TABLE")
    key = {"alert_id": f"{journey['journey_id']}-{kind}-{fingerprint}"}
    now = int(datetime.now(UTC).timestamp())
    try:
        alerts.update_item(Key=key, UpdateExpression="SET lease_until = :lease, #state = :pending, journey_id = :journey, message = :message",
                           ConditionExpression="attribute_not_exists(alert_id) OR (#state = :pending AND lease_until < :now)",
                           ExpressionAttributeNames={"#state": "status"},
                           ExpressionAttributeValues={":lease": now + 45, ":pending": "PENDING", ":now": now,
                                                      ":journey": journey["journey_id"], ":message": message})
    except alerts.meta.client.exceptions.ConditionalCheckFailedException:
        return {**key, "status": "ALREADY_RECORDED"}
    published = boto3.client("sns").publish(TopicArn=os.environ["FOG_ALERTS_TOPIC_ARN"], Subject=f"FogSafe | {kind}", Message=message)
    alerts.update_item(Key=key, UpdateExpression="SET #state = :sent, sns_message_id = :id, created_at = :time",
                       ExpressionAttributeNames={"#state": "status"},
                       ExpressionAttributeValues={":sent": "PUBLISHED", ":id": published["MessageId"], ":time": datetime.now(UTC).isoformat()})
    return {**key, "status": "PUBLISHED", "message": message}


def lambda_handler(event, context):
    route = event.get("routeKey")
    try:
        if route in ("GET /weather", "GET /forecast"):
            params = event.get("queryStringParameters") or {}
            location = coordinate({key: float(params[key]) for key in ("latitude", "longitude")})
            try:
                rows = weather_series(location)
            except OSError:
                return response(503, {"error": "The weather service is temporarily unavailable.",
                                      "risk_state": "INSUFFICIENT_DATA"})
            now = datetime.now(UTC)
            snapshot = {"location": location}
            if route == "GET /weather":
                weather = weather_at(rows, now)
                snapshot = {"location_id": f"{location['latitude']:.4f},{location['longitude']:.4f}",
                            "location": location, "weather": weather}
                snapshot["airport_observation"] = weather.get("airport_observation", {"status": "NO_RECENT_OBSERVATION"})
                table("ROAD_WEATHER_TABLE").put_item(Item=_stored(snapshot))
                if params.get("include_forecast") != "1":
                    return response(200, snapshot)
            forecast = [weather_at(rows, now + timedelta(hours=hour), forecast=True) for hour in range(24)]
            current_rank = LEVELS.get(forecast[0]["risk_state"])
            deterioration = current_rank is not None and LEVELS.get(forecast[1]["risk_state"], -1) > current_rank
            improvement = next((row["timestamp_iso"] for row in forecast[1:]
                                if current_rank is not None and 0 <= LEVELS.get(row["risk_state"], -1) < current_rank), None)
            return response(200, {**snapshot, "forecast": forecast,
                                  "day_timeline": [weather_at(rows, now.replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(hours=hour), forecast=True) for hour in range(-24, 48)],
                                  "deterioration_next_hour": deterioration,
                                  "potential_improvement_iso": improvement,
                                  "method": "AIRPORT_VISIBILITY_WITH_OPEN_METEO_WEATHER"})
        if route in ("POST /routes/analyze", "POST /routes/compare", "POST /journeys"):
            data = _body(event)
            analysis = _routes(data)
            if route != "POST /journeys":
                return response(200, analysis)
            index = data.get("route_index", 0)
            if type(index) is not int or not 0 <= index < len(analysis["routes"]):
                raise ValueError("route_index is outside the returned alternatives")
            journey = {"journey_id": uuid4().hex, "route": analysis["routes"][index], "departure_iso": analysis["departure_iso"],
                       "origin": analysis["origin"], "destination": analysis["destination"], "status": "ACTIVE"}
            table("ROAD_JOURNEYS_TABLE").put_item(Item=_stored(journey))
            if journey["route"]["known_worst_risk"] in ("HIGH", "VERY_HIGH"):
                journey["alert"] = _alert(journey, "PRE_JOURNEY", "Reduced visibility is forecast along your planned route. Review conditions before departure.", "initial")
            return response(201, journey)
        params = event.get("pathParameters") or {}
        journey_id = _identifier(params.get("journey_id"), "journey_id")
        journey = _journey(journey_id)
        if route == "GET /journeys/{journey_id}":
            return response(200, journey)
        if route == "POST /journeys/{journey_id}/position":
            data = _body(event)
            position, progress, zones = _position(journey, data)
            raw_speed = data.get("speed_ms")
            speed_kmh = round(float(raw_speed) * 3.6, 1) if raw_speed is not None and float(raw_speed) >= 0 else None
            # Refresh weather at remaining sample points using the current time.
            ahead = [sample for sample in journey["route"]["samples"] if sample["distance_km"] >= progress]
            with ThreadPoolExecutor(max_workers=8) as pool:
                refreshed = list(pool.map(_outlook, ahead))
            zones = [point for point in refreshed
                     if point["distance_km"] > progress and point["weather"]["risk_state"] in ("HIGH", "VERY_HIGH")]
            alert = None
            advisories = []
            eta_minutes = None
            if zones:
                zone = zones[0]
                distance = round(max(0.1, zone["distance_km"] - progress), 1)
                if speed_kmh and speed_kmh >= 5:
                    eta_minutes = max(1, round((distance / speed_kmh) * 60))
                    eta_suffix = f" (~{eta_minutes} min at {round(speed_kmh)} km/h)"
                else:
                    eta_suffix = ""
                alert = _alert(journey, "UPCOMING_FOG_ZONE", f"Reduced visibility is estimated near a route sample approximately {distance} km ahead{eta_suffix}. Adjust speed and following distance for conditions.", str(zone["distance_km"]))
                advisories.append({**alert, "distance_km": distance, "eta_minutes": eta_minutes})
            if any(point.get("deterioration_next_hour") for point in refreshed):
                advisories.append(_alert(journey, "WEATHER_DETERIORATION", "Visibility is forecast to deteriorate near remaining route samples during the next hour.", datetime.now(UTC).strftime("%Y%m%d%H")))
            improvements = [point["potential_improvement_iso"] for point in refreshed if point.get("potential_improvement_iso")]
            if improvements:
                improvement = max(improvements)
                advisories.append(_alert(journey, "DEPARTURE_TIME", f"Forecast visibility may improve at some remaining route samples by {improvement}. Review the full route forecast before changing departure time.", improvement))
            table("ROAD_JOURNEYS_TABLE").update_item(Key={"journey_id": journey_id},
                UpdateExpression="SET last_position = :position, position_timestamp = :stamp, progress_km = :progress, remaining_weather = :weather",
                ExpressionAttributeValues={":position": _stored(position), ":stamp": parse_timestamp(data["timestamp_iso"]).isoformat(), ":progress": _stored(progress), ":weather": _stored(refreshed)})
            return response(200, {"progress_km": progress, "samples": refreshed, "alerts": advisories, "speed_kmh": speed_kmh, "eta_minutes": eta_minutes})
        raise ApiError(404, "Route not found")
    except ApiError as error:
        return response(error.status, {"error": str(error)})
    except (ValueError, KeyError, TypeError, OverflowError) as error:
        return response(400, {"error": str(error)})
    except (OSError, URLError):
        return response(503, {"error": "Weather or routing provider is unavailable", "risk_state": "INSUFFICIENT_DATA"})
