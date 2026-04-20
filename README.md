# WanderAI — AI Travel Planner

An AI-powered travel planning application that generates comprehensive trip itineraries, suggests hotels, creates day-by-day schedules, and provides local transportation guides using local LLM (Ollama).

## Features

- **City Input**: Enter any city and get a complete travel plan
- **Nearby Places**: 10-15 must-visit places with details (category, description, duration, rating, tips)
- **Interactive Map**: Leaflet.js map with colored markers by category, route connections via OSRM
- **Day-by-Day Schedule**: Optimized itinerary with timeline UI, transport info, meal suggestions
- **Hotels**: 8 hotel suggestions across budget/mid-range/luxury tiers with filtering
- **Transportation Guide**: From airport options, local transport modes, apps, safety tips
- **AI Chat**: Free-form Q&A about the city with conversation history

## Tech Stack

- **Backend**: Node.js + Express
- **Database**: SQLite with better-sqlite3
- **Frontend**: HTML/CSS/JavaScript
- **Maps**: Leaflet.js with OpenStreetMap
- **Routing**: OSRM (router.project-osrm.org)
- **Geocoding**: Nominatim (OpenStreetMap)
- **AI**: Ollama (local LLM with llama3 model)

## Prerequisites

- Node.js 18+ installed
- Ollama installed and running locally
- Internet connection (for map tiles, geocoding, routing)

## Installation

```bash
# Install dependencies
npm install
```

## Setup Ollama

1. **Install Ollama** (if not already installed):
   ```bash
   # macOS/Linux
   curl -fsSL https://ollama.com/install.sh | sh

   # Windows: Download from https://ollama.com/download
   ```

2. **Pull the llama3 model**:
   ```bash
   ollama pull llama3
   ```

3. **Start Ollama server** (run in a separate terminal):
   ```bash
   ollama serve
   ```

   Ollama will start on `http://localhost:11434` by default.

## Running the Application

```bash
# Start the server
npm start

# Or for development with auto-reload
npm run dev
```

Open your browser to **http://localhost:3000**

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3000` | Server port |
| `OLLAMA_URL` | `http://localhost:11434` | Ollama server URL |
| `OLLAMA_MODEL` | `llama3` | Ollama model to use |

## Project Structure

```
ai-travel-planner/
├── backend/
│   ├── db/
│   │   └── database.js      # SQLite database setup
│   ├── middleware/
│   │   └── ollama.js        # Ollama API integration
│   ├── prompts/
│   │   └── travel.js        # AI prompt builders
│   └── server.js            # Express server
├── frontend/
│   ├── css/
│   │   └── style.css         # Complete styling
│   ├── js/
│   │   └── app.js           # Frontend JavaScript
│   └── index.html           # Main HTML
├── package.json
└── README.md
```

## API Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/plan` | Generate complete trip plan |
| `GET` | `/api/places` | Get places for a city |
| `GET` | `/api/hotels` | Get hotel suggestions |
| `GET` | `/api/routes` | Get transport guide |
| `GET` | `/api/routes/between` | Get route between two points |
| `POST` | `/api/schedule` | Generate day-by-day schedule |
| `POST` | `/api/chat` | Send message to AI guide |
| `GET` | `/api/chat/:trip_id` | Get chat history |
| `GET` | `/api/trips` | List all saved trips |
| `DELETE` | `/api/trips/:id` | Delete a trip |
| `GET` | `/api/health` | Health check |

## Usage

1. **Plan a Trip**:
   - Enter a city name
   - Select number of days (1-14)
   - Select number of travelers
   - Choose budget level
   - Optionally add interests (history, food, beaches, etc.)
   - Click "Plan My Trip"

2. **Browse Results**:
   - **Places**: View all suggested places as cards
   - **Map**: See places on interactive map with route
   - **Schedule**: View day-by-day itinerary
   - **Hotels**: Browse and filter hotels by price
   - **Transport**: View transportation options

3. **Ask AI**:
   - Click "Ask AI" to open chat panel
   - Ask about visa, weather, food, safety, etc.
   - Click quick suggestions for common questions

4. **Saved Trips**:
   - Click "My Trips" to view saved trips
   - Click a trip card to reload it
   - Delete trips you no longer need

## Database

Data is stored in `backend/travel_planner.db` (SQLite). Tables:

- `trips`: Saved trip plans
- `places`: Suggested places per trip
- `hotels`: Hotel suggestions per trip
- `schedules`: Day-by-day itinerary items
- `chat_history`: AI chat messages
- `places_cache`: 7-day cache for AI responses

## Caching

AI responses are cached for 7 days to:
- Reduce Ollama load
- Speed up repeat queries
- Reduce costs

Cache key format: `type:city:params`

## External APIs

All external APIs used are free and require no API key:

- **Nominatim** (geocoding): `https://nominatim.openstreetmap.org`
- **OSRM** (routing): `https://router.project-osrm.org`
- **OpenStreetMap** (map tiles): `https://tile.openstreetmap.org`
- **Leaflet.js**: `https://unpkg.com/leaflet`
- **Google Fonts**: Playfair Display, DM Sans
- **Font Awesome**: Icons

Rate limits:
- Nominatim: 1 request/second (enforced with delays)
- OSRM: No rate limit

## Troubleshooting

### "Ollama is not running"

Make sure Ollama is running in a separate terminal:
```bash
ollama serve
```

### Model not found

Pull the model first:
```bash
ollama pull llama3
```

### Map not loading

Check your internet connection. Map tiles require OpenStreetMap access.

### Geocoding fails for some places

Some places may not be found by Nominatim. They will still display without map markers.

### Route not drawing

OSRM routing may fail for some combinations. The map will still show markers without the route line.

## License

MIT
