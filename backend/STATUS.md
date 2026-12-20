# FogSafe release verification

## Current AWS-backed build

The deployed Lambda was updated to match the backend source in commit `dc3d177`. The live weather endpoint returned an available airport observation and 24 forecast hours for the test location.

The browser created a journey through the deployed API (HTTP 201) and retrieved it (HTTP 200). A consistent read from the deployed DynamoDB table confirmed the same journey ID, `3b156f0da5cf4bf2986727a32be09ca8`. The test used the `fogsafe-road-live` stack in `ap-southeast-2`.

An earlier AWS smoke test confirmed a qualifying SNS advisory arrived at a temporary SQS subscriber. The test subscription and queue were removed after verification. The current journey test verified API and DynamoDB integration. It did not retest SNS delivery.

## Evidence for the recording

1. Start the frontend with the AWS API proxy using the command in the [README](../README.md).
2. In browser DevTools, open **Network**, start a journey, and show the successful `POST /journeys` response and its `journey_id`.
3. In the DynamoDB console, open the stack's journey table and show the matching item. Use a sample journey so no personal travel data appears.
4. Switch to **Demo Drive** to show moving simulated GPS and advance fog warnings. The in-app demo banner identifies the simulated readings.
