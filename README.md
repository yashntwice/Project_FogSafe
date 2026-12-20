# FogSafe

**Fog visibility forecasts and advance warnings for road journeys.**

Fog can form partway through a drive, hours after departure. FogSafe estimates visibility at points along each route using the time the driver is expected to reach them. Drivers can compare routes and departure times, see where visibility may deteriorate, and find mapped fuel and rest stops ahead.

## What to evaluate

| Screen | What to try |
| --- | --- |
| **Check fog** | Search for a location and review the visibility estimate, hourly forecast, and nearby airport observation when available. |
| **Plan a route** | Compare available driving routes by travel time, forecast coverage, and fog exposure. Switch between route checkpoints and turn-by-turn directions. Use **Best Time to Leave** to compare departure options and **Show Nearby Fuel & Rest Stops** to preview stops on the route map. |
| **My journey** | Use live GPS or run **Demo Drive**. Watch the vehicle advance, the local risk change, warnings appear ahead of fog, and the stop list update as the vehicle moves. |
| **Safety alerts** | Review the advisory history. Voice alerts can be set to English, Hindi, Marathi, or Bengali, or turned off. |

## Run locally

From the repository root with Python 3.12 or newer:

```powershell
python -m pip install boto3
python backend/local_server.py
```

Open [FogSafe on localhost](http://127.0.0.1:8000). This mode uses in-memory storage and simulated SNS publishing. Routing, weather, and map services require internet access. The demo drive supplies simulated GPS and visibility so judges can see changing conditions while stationary.

## Judge walkthrough

1. Open **Plan a route**, enter an origin and destination, and compare the available routes. Navi Mumbai to Srinagar gives a longer route for showing multiple forecasts.
2. Select a route and click **Start Journey**. For the AWS recording, do this through the AWS-backed server and capture the successful journey creation and the matching DynamoDB item.
3. Click **Demo Drive**. The two-minute drive shows clear conditions, mist, dense fog, and clear conditions again. Watch for the advance warning while the vehicle is still approaching the fog zone, then compare it with the current visibility badge as the vehicle enters.
4. Open the stop finder and click **Show on map** for a stop. The inline map shows the planned route and the stop pin. It also shows the vehicle position when available. The demo continues and passed stops are removed as progress updates.

## AWS architecture

```text
Browser → local SigV4 proxy → Amazon API Gateway → AWS Lambda
                                             Lambda → Amazon DynamoDB
                                             Lambda → Amazon SNS
```

- **API Gateway** exposes IAM-protected weather, route, journey, and position endpoints.
- **Lambda** combines OSRM route geometry with Open-Meteo visibility forecasts, assesses risk at checkpoint arrival times, and checks for upcoming fog when a journey position arrives.
- **DynamoDB** stores weather snapshots, journeys, and advisory records. Advisory keys help deduplicate repeat warnings.
- **SNS** publishes qualifying advisories to configured subscribers. Browser voice alerts are a frontend feature.

For the demo with deployed AWS resources, use an AWS identity with permission to invoke the API. Replace the URL with the `ApiUrl` output of your stack:

```powershell
python backend/local_server.py --port 8088 --api-url 'https://YOUR_API_ID.execute-api.ap-southeast-2.amazonaws.com' --region ap-southeast-2
```

Open [the AWS-backed demo](http://127.0.0.1:8088). The proxy signs requests server-side. See the [backend setup and API reference](backend/BACKEND.md) and [release verification](backend/STATUS.md) for the checks performed and the evidence to capture.

## Data and limitations

- **Weather:** Open-Meteo supplies modeled visibility. Nearby airport observations add context where available. Roadside visibility can vary between forecast checkpoints.
- **Routing and stops:** OSRM supplies route geometry. OpenStreetMap supplies map and stop data. Off-route distances are straight-line estimates. Check the stop entrance, access, and opening hours locally.
- **Risk bands:** Low above 1,000 m, moderate 500–1,000 m, high 200–499 m, and very high below 200 m. Missing visibility is shown as insufficient data.
- **Warning timing:** Demo warnings follow scripted lead times. Live warnings depend on GPS updates, forecast coverage, and the distance to the next sampled point. Follow official road guidance and observed conditions.

## Run tests

```powershell
$env:PYTHONPATH = 'backend/src'
python -m unittest discover -s backend/tests -v
```

## License

FogSafe is released under the [MIT License](LICENSE).
