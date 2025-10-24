# Color Prediction Prototype (Play Money)

This is a ready-to-run **play-money** demo of a color-prediction site (looks & behaves like production, but uses virtual credits).

## What is included
- Backend: Node.js + Express (SQLite file DB). Auto-creates rounds and supports admin-controlled settlement.
- Frontend: Static single-page HTML/JS demo UI (player + admin functions).
- Docker Compose to run the app locally or on a VPS with one command.

## Defaults
- Admin: admin@demo / DemoPass!23
- Player: player@demo / playerpass

## Run (using Docker Compose)
1. Ensure Docker & Docker Compose are installed on the host.
2. Extract the ZIP and `cd` into the folder.
3. Run:

```bash
docker-compose up --build
```

4. Visit the frontend: http://<server-ip>:3000
   Backend: http://<server-ip>:4000/_health

## Notes
- This is a demo (play-money). No real money or payment integrations are included.
- To convert to a licensed real-money system, engage a payments/KYC team and follow legal/regulatory requirements. See the Integration Guide in the original package for touchpoints.

Enjoy the demo!
