# VidSave - Project Documentation

## Project Overview

VidSave is a web application for downloading public YouTube videos/Shorts and Instagram videos (reels/posts) through a simple paste-and-download interface.

The app now runs as a standard Node.js web service (Express) and is deployed as a Docker container on Render.

---

## Current Deployment Architecture

1. User opens the website in browser.
2. Express serves static frontend from `public/`.
3. Frontend sends API requests to:
   - `POST /api/download` to fetch available download formats.
   - `GET /api/stream` to stream/download media.
4. Backend uses:
   - `@distube/ytdl-core` and optionally `yt-dlp` for YouTube format extraction.
   - Instagram fetch/parsing logic for public Instagram URLs.
   - `ffmpeg` when merge/transcode path is needed.
5. App runs inside Docker and is hosted on Render.

---

## Tech Stack

| Layer | Technology | Purpose |
|---|---|---|
| Frontend | HTML5 | Page structure and content |
| Frontend | CSS3 | Styling and responsive layout |
| Frontend | Vanilla JavaScript | UI logic, API calls, language switching |
| Backend runtime | Node.js (v22) | Server runtime |
| Web server | Express.js | Serves static files and API routes |
| YouTube extraction | `@distube/ytdl-core` | Metadata and stream URLs |
| YouTube fallback/extraction | `yt-dlp` | Robust extraction/format fallback |
| Media processing | `ffmpeg` | Merge/stream handling for selected download paths |
| HTTP access | Native Fetch API | Instagram page/API requests |
| Containerization | Docker | Build and run reproducible app image |
| Container registry | Docker Hub | Stores Docker image for deployment |
| Hosting | Render Web Service | Runs container publicly |
| Health monitoring | `/healthz` endpoint | Render health check endpoint |

---

## Project Structure

```text
dwnload_yt_insta/
|-- public/
|   |-- index.html
|   `-- style.css
|-- api/
|   |-- download.js
|   `-- stream.js
|-- server.js
|-- Dockerfile
|-- .dockerignore
|-- package.json
|-- package-lock.json
|-- vercel.json
`-- PROJECT.md
```

---

## Local Development Commands

```powershell
# 1) Move to project
cd d:\projects\dwnload_yt_insta

# 2) Install dependencies
npm install

# 3) Run app locally (Express)
npm start
```

Default local URL:

```text
http://localhost:3000
```

---

## Docker Commands (Local)

```powershell
# 1) Build image
docker build -t vidsave:latest .

# 2) Run container
docker run --rm -p 3000:3000 vidsave:latest

# 3) Optional: run in detached mode
docker run -d --name vidsave-app -p 3000:3000 vidsave:latest

# 4) View logs (if detached)
docker logs -f vidsave-app

# 5) Stop detached container
docker stop vidsave-app
```

---

## Docker Hub Commands

Use your Docker Hub username (`kiranghalenjr11`):

```powershell
# 1) Login
docker login

# 2) Tag local image for your Docker Hub repo
docker tag vidsave:latest kiranghalenjr11/vidsave:latest

# 3) Push image
docker push kiranghalenjr11/vidsave:latest
```

Image reference:

```text
docker.io/kiranghalenjr11/vidsave:latest
```

---

## Render Deployment (Without GitHub)

### Method used
Deploy from an existing Docker image in Docker Hub.

### Steps

1. Open Render Dashboard.
2. Create **New Web Service**.
3. Select **Existing Image**.
4. Set Image URL:
   - `docker.io/kiranghalenjr11/vidsave:latest`
5. Choose service name, region, and instance type.
6. Deploy.

### Recommended settings

- Health endpoint: `/healthz`
- App listens on `process.env.PORT` (already handled in `server.js`)

Live URL:

```text
https://video-save.onrender.com/
```

---

## Environment Variables

No required environment variables for base operation.

Optional:

- `INSTAGRAM_FALLBACK_ENDPOINT` - fallback API endpoint if Instagram extraction path gets blocked.

---

## API Endpoints

| Endpoint | Method | Purpose |
|---|---|---|
| `/api/download` | POST | Parse input URL and return available download options |
| `/api/stream` | GET | Stream file with attachment headers |
| `/healthz` | GET | Health check (`ok`) |

---

## Operational Notes

- Render free instances may spin down on inactivity (cold start delay).
- YouTube and Instagram can change internals; extractor logic may need periodic updates.
- Signed media links may expire quickly; downloads should be started immediately.

---

## Previous Vercel Setup

The project still contains `vercel.json` and serverless-style handlers under `api/`, but the current production setup is Docker + Render via `server.js`.
