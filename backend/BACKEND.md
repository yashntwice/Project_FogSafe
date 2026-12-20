# FogSafe backend API

See the [submission README](../README.md) for the product walkthrough and local setup. Deploy the SAM template from this directory using Python 3.12 and the AWS SAM CLI. Read the stack's `ApiUrl` output to connect the local frontend proxy.

```powershell
sam build
sam deploy --stack-name fogsafe-road --region ap-southeast-2 --resolve-s3 --capabilities CAPABILITY_IAM --parameter-overrides AlertEmail=you@example.com
```

All endpoints use AWS IAM request signing. The road stack provisions RoadWeather, RoadJourneys, RoadAlerts, and a road API Lambda. Road advisory publishing uses its own SNS topic and optional email subscription.

| Endpoint | Input | Result |
| --- | --- | --- |
| GET /weather | Latitude and longitude query parameters, plus optional `include_forecast=1` and `include_observation=1` | Latest hourly model estimate and risk, with an optional 24-hour forecast and nearby airport observation. Saves the result in RoadWeather. |
| GET /forecast | latitude and longitude query parameters | Next 24 hourly estimates, next-hour deterioration indicator, potential improvement time. |
| POST /routes/analyze | origin, destination, optional departure_iso | Road geometry, route alternatives, distance, duration, eight samples per route, visibility exposure and coverage. Intermediate samples use OSRM driving maneuvers where available. Other samples are marked as forecast points. |
| POST /routes/compare | Same input, optional `compare_departures: true` | Alternatives for comparison by distance, time, coverage, and fog exposure. With departure comparison enabled, each route reports whether a 30-, 60-, or 90-minute delay within the departure window improves the forecast. |
| POST /journeys | Same input, optional route_index | Stores selected route and issues a pre-journey SNS advisory if sampled visibility is high risk. |
| GET /journeys/{journey_id} | Journey identifier | Stored road journey. |
| POST /journeys/{journey_id}/position | latitude, longitude, timestamp_iso | Refreshes remaining sample weather and issues a deduplicated upcoming-zone advisory. |

Locations use numeric latitude and longitude. Departures use an explicit UTC offset and must fall within the next 48 hours. Position observations must be recent and within 500 metres of route geometry. Distances ahead are estimates along the route to a sampled point.

Departure comparisons use the Open-Meteo hourly forecasts for the same route checkpoints. FogSafe requires usable visibility at every checkpoint for both departures before recommending a delay.

```json
{
  "origin": {"latitude": 28.6139, "longitude": 77.2090},
  "destination": {"latitude": 27.1767, "longitude": 78.0081}
}
```

Open-Meteo supplies hourly model estimates and forecasts, including earlier hours for the timeline. OSRM supplies road geometry and alternatives. Set `WEATHER_API_URL` or `ROUTING_API_URL` to use compatible endpoints.

For the in-page Street View window in My journey, set `FOGSAFE_GOOGLE_MAPS_EMBED_KEY` before starting `local_server.py`. Use a browser key restricted to the [Maps Embed API](https://developers.google.com/maps/documentation/embed/get-api-key) and the FogSafe site origin. The window follows the live or simulated position automatically.

Thresholds follow the prototype in the root README. Missing or invalid visibility produces INSUFFICIENT_DATA. Overall road safety requires additional information about traffic, road conditions, and official guidance. Humidity never substitutes for a visibility measurement.

The backend returns rule-based forecast advisories. Road zone checks run when the frontend posts a position. The frontend renders the maps and delivers browser voice alerts. The default local server simulates AWS persistence and publishing. Use `--api-url` to exercise the deployed Lambda, DynamoDB, and SNS flow.

Road alerts are recorded in RoadAlerts. Repeated advisories share a conditional key. An ambiguous SNS response can produce duplicate delivery on retry.

```powershell
$env:PYTHONPATH = 'src'
uv run --no-project --python 3.12 --with boto3 python -m unittest discover -s tests -v
```
