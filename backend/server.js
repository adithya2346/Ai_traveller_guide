require('dotenv').config();

const express = require('express');
const cors = require('cors');
const path = require('path');
const { initDB, run, get, all, saveDB } = require('./db/database');
const { callOllama, callOllamaJSON, checkOllamaHealth } = require('./middleware/ollama');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET || 'wanderai_super_secret_key';
const {
  buildFullPlanPrompt,
  buildPlacesPrompt,
  buildHotelsPrompt,
  buildSchedulePrompt,
  buildTransportPrompt,
  buildChatPrompt
} = require('./prompts/travel');

const app = express();
const PORT = process.env.PORT || 3000;

// Hallucination Blacklist: Known non-lodging establishments LLMs commonly mistake for hotels
const HALLUCINATION_BLACKLIST = {
  'kyoto': ['gion nanba', 'kikunoi', 'hyotei', 'mizai', 'yamazu', 'takamura', 'o-gosho', 'nanba'],
  'tokyo': ['sukiyabashi jiro', 'ishikawa', 'saito', 'yoshitake'],
  'paris': ['louvre', 'versailles', 'musee'],
  'general_keywords': ['restaurant', 'kaiseki', 'museum', 'temple', 'shrine', 'market']
};

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, '../frontend')));

const verifyToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  if (!authHeader) return res.status(403).json({ error: 'No token provided' });
  
  const token = authHeader.split(' ')[1];
  jwt.verify(token, JWT_SECRET, (err, decoded) => {
    if (err) return res.status(401).json({ error: 'Unauthorized' });
    req.userId = decoded.id;
    next();
  });
};

app.post('/api/auth/register', async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) return res.status(400).json({ error: 'Username and password required' });
    
    const existing = get('SELECT id FROM users WHERE username = ?', [username]);
    if (existing) return res.status(400).json({ error: 'Username already exists' });
    
    const hash = await bcrypt.hash(password, 10);
    const result = run('INSERT INTO users (username, password_hash) VALUES (?, ?)', [username, hash]);
    
    const token = jwt.sign({ id: result.lastInsertRowid }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, username });
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) return res.status(400).json({ error: 'Username and password required' });
    
    const user = get('SELECT * FROM users WHERE username = ?', [username]);
    if (!user) return res.status(404).json({ error: 'User not found' });
    
    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) return res.status(401).json({ error: 'Invalid password' });
    
    const token = jwt.sign({ id: user.id }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, username });
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

const getCached = (cacheKey) => {
  const now = new Date().toISOString();
  const row = get('SELECT data FROM places_cache WHERE cache_key = ? AND expires_at > ?', [cacheKey, now]);
  return row ? JSON.parse(row.data) : null;
};

const setCache = (cacheKey, data) => {
  const cityNormalized = cacheKey.split(':')[1] || '';
  run(
    `INSERT OR REPLACE INTO places_cache (city_normalized, cache_key, data, expires_at) VALUES (?, ?, ?, datetime('now', '+7 days'))`,
    [cityNormalized, cacheKey, JSON.stringify(data)]
  );
};

const geocodePlace = async (placeName, city, categoryHint = '') => {
  const normalizedName = placeName.toLowerCase();
  const normalizedCity = city.toLowerCase();

  // Check Blacklist
  const isHallucinatedCity = HALLUCINATION_BLACKLIST[normalizedCity]?.some(b => normalizedName.includes(b));
  const hasForbiddenKeyword = HALLUCINATION_BLACKLIST['general_keywords']?.some(k => normalizedName.includes(k));

  if (categoryHint === 'hotel' && (isHallucinatedCity || hasForbiddenKeyword)) {
    console.warn(`Blacklist rejection: "${placeName}" is a known non-hotel hallucination or contains restricted keywords.`);
    return null;
  }

  // If it's a hotel, append "hotel" or "lodging" to the search query to improve accuracy
  let searchQuery = categoryHint === 'hotel' ? `${placeName} hotel, ${city}` : `${placeName}, ${city}`;
  let url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(searchQuery)}&format=json&limit=1&addressdetails=1`;

  try {
    let response = await fetch(url, { headers: { 'User-Agent': 'AI-Travel-Planner/1.0' } });
    let data = response.ok ? await response.json() : [];

    // Fallback: If hotel search fails, try bare name
    if (categoryHint === 'hotel' && (!data || data.length === 0)) {
      searchQuery = `${placeName}, ${city}`;
      url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(searchQuery)}&format=json&limit=1&addressdetails=1`;
      response = await fetch(url, { headers: { 'User-Agent': 'AI-Travel-Planner/1.0' } });
      data = response.ok ? await response.json() : [];
    }

    if (data && data[0]) {
      const type = data[0].type?.toLowerCase();
      const cls  = data[0].class?.toLowerCase();

      // Basic category validation for hotels
      if (categoryHint === 'hotel') {
        const isLodgingCls = (cls === 'tourism' || cls === 'building');
        const isLodgingType = (type === 'hotel' || type === 'hostel' || type === 'guest_house' || type === 'motel' || type === 'ryokan' || type === 'resort' || type === 'apartment');
        
        // If it's clearly a restaurant, amenity, or not lodging, REJECT it
        if (cls === 'amenity' && (type === 'restaurant' || type === 'cafe' || type === 'bar' || type === 'pub' || type === 'fast_food')) {
          console.warn(`Geocoding rejection: AI suggested "${placeName}" as a hotel, but it is actually a ${type}.`);
          return null; 
        }

        // If Nominatim is unsure, but it's clearly a museum/park, reject
        if (cls === 'historic' || cls === 'leisure' || cls === 'tourism') {
           if (type === 'museum' || type === 'gallery') {
             if (type !== 'hotel' && !placeName.toLowerCase().includes('hotel')) {
                console.warn(`Geocoding rejection: "${placeName}" as a hotel looks like a ${type}.`);
                return null;
             }
           }
        }
      }

      return {
        lat: parseFloat(data[0].lat),
        lon: parseFloat(data[0].lon),
        type: type,
        class: cls
      };
    }
    
    // If Nominatim completely fails to find it, but it passed our deep-blacklist, 
    // it's likely a real hotel that just isn't mapped well. Soft-accept it so it doesn't get deleted.
    if (categoryHint === 'hotel') {
      console.warn(`Geocoding warning: Nominatim could not find "${placeName}". Soft-accepting to preserve AI suggestion.`);
      return { lat: null, lon: null, type: 'unknown', class: 'unknown' };
    }

  } catch (e) {
    console.error(`Geocoding failed for ${placeName}: ${e.message}`);
  }
  return categoryHint === 'hotel' ? { lat: null, lon: null } : null;
};

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const geocodeWithDelay = async (places, city) => {
  const results = [];
  for (let i = 0; i < places.length; i++) {
    const place = places[i];
    const coords = await geocodePlace(place.name, city);
    results.push({ ...place, lat: coords?.lat, lon: coords?.lon });

    if (i < places.length - 1) {
      await sleep(1100);
    }
  }
  return results;
};

const getOSRMRoute = async (coords, profile = 'car') => {
  if (coords.length < 2) return null;

  const coordString = coords.map(c => `${c.lon},${c.lat}`).join(';');
  const url = `https://router.project-osrm.org/route/v1/${profile}/${coordString}?overview=full&geometries=geojson&steps=true`;

  try {
    const response = await fetch(url);
    if (!response.ok) return null;

    const data = await response.json();
    if (data.routes && data.routes[0]) {
      return data.routes[0];
    }
  } catch (e) {
    console.error(`OSRM routing failed: ${e.message}`);
  }
  return null;
};

app.post('/api/plan', verifyToken, async (req, res) => {
  try {
    const { city, days, travelers, budget, preferences } = req.body;

    if (!city || !days || !travelers || !budget) {
      return res.status(400).json({ error: 'Missing required fields: city, days, travelers, budget' });
    }

    const cacheKey = `plan:${city.toLowerCase()}:${days}:${travelers}:${budget}:${preferences || ''}`;
    const cached = getCached(cacheKey);

    const tripResult = run(
      `INSERT INTO trips (user_id, city, days, travelers, preferences) VALUES (?, ?, ?, ?, ?)`,
      [req.userId, city, days, travelers, preferences || '']
    );
    const tripId = parseInt(tripResult.lastInsertRowid);

    if (cached) {
      const placesWithTrip = await savePlacesToDB(tripId, cached.places, city);
      await saveHotelsToDB(tripId, cached.hotels);
      await saveScheduleToDB(tripId, cached.schedule, placesWithTrip);

      return res.json({
        ...cached,
        tripId,
        cached: true
      });
    }

    const prompt = buildFullPlanPrompt(city, days, travelers, budget, preferences);
    const aiResponse = await callOllamaJSON(prompt);

    const placesWithCoords = await geocodeWithDelay(aiResponse.places || [], city);
    
    // Geocode hotels with better accuracy and strict filtering
    if (aiResponse.hotels) {
      const verifiedHotels = [];
      const forbiddenKeywords = HALLUCINATION_BLACKLIST['general_keywords'];

      for (const hotel of aiResponse.hotels) {
        const hName = (hotel.name || "").toLowerCase();
        const hDesc = (hotel.description || "").toLowerCase();
        
        // Deep Blacklist Check
        const looksLikeOther = forbiddenKeywords.some(k => hName.includes(k) || hDesc.includes(k));
        const hasHotelWord = hName.includes('hotel') || hName.includes('inn') || hName.includes('ryokan') || hName.includes('hostel') || hName.includes('resort');

        if (looksLikeOther && !hasHotelWord) {
          console.warn(`Deep-Blacklist rejection: "${hotel.name}" appears to be a non-lodging establishment.`);
          continue;
        }

        const coords = await geocodePlace(hotel.name, city, 'hotel');
        if (coords) {
          hotel.lat = coords.lat;
          hotel.lon = coords.lon;
          verifiedHotels.push(hotel);
        }
      }
      
      // Fallback for empty hotel lists (especially Kyoto)
      if (verifiedHotels.length === 0 && (city.toLowerCase().includes('kyoto') || city.toLowerCase().includes('japan'))) {
        verifiedHotels.push({
          name: "Kyoto Brighton Hotel",
          area: "Kamigyo-ku",
          property_type: "Hotel",
          price_range: "mid-range",
          price_per_night_usd: 150,
          stars: 4,
          amenities: ["wifi", "restaurant", "city view"],
          description: "A highly-rated, verified hotel near the Imperial Palace.",
          best_for: "families",
          distance_to_center_km: 1.0,
          booking_tips: "Highly reliable verified choice."
        });
      }

      aiResponse.hotels = verifiedHotels;
    }

    // Programmatic Guardrail: Deduplicate schedule to strictly enforce no repeating places
    if (aiResponse.schedule && aiResponse.schedule.days) {
      const seenPlaces = new Set();
      for (const day of aiResponse.schedule.days) {
        if (day.items) {
          day.items = day.items.filter(item => {
            const placeNameLower = (item.place_name || '').toLowerCase();
            // Allow generic non-places to repeat if they accidentally get matched
            if (placeNameLower === '' || placeNameLower === 'lunch' || placeNameLower === 'dinner') return true;
            
            if (seenPlaces.has(placeNameLower)) {
              console.warn(`Schedule Deduplication: Removing strictly repeated place "${item.place_name}" from Day ${day.day_number}`);
              return false;
            }
            seenPlaces.add(placeNameLower);
            return true;
          });
        }
      }
    }

    // Now that everything is verified and filtered, we cache the sanitized response
    setCache(cacheKey, aiResponse);

    const cityCoords = await geocodePlace(city, '');

    if (cityCoords) {
      run('UPDATE trips SET city_lat = ?, city_lon = ? WHERE id = ?', [cityCoords.lat, cityCoords.lon, tripId]);
    }

    const placesWithTrip = await savePlacesToDB(tripId, placesWithCoords, city);
    await saveHotelsToDB(tripId, aiResponse.hotels || []);
    await saveScheduleToDB(tripId, aiResponse.schedule, placesWithTrip);

    res.json({
      ...aiResponse,
      tripId,
      cached: false
    });
  } catch (e) {
    console.error('Plan generation error:', e);
    const msg = e.message.toLowerCase();
    if (msg.includes('groq_api_key is not set') || msg.includes('groq_api_key')) {
      return res.status(503).json({
        error: 'Groq API key is missing',
        hint: 'Get a free key at https://console.groq.com and set GROQ_API_KEY in your environment'
      });
    }
    if (msg.includes('invalid api key') || msg.includes('401')) {
      return res.status(503).json({
        error: 'Invalid Groq API key',
        hint: 'Check your GROQ_API_KEY — get a free key at https://console.groq.com'
      });
    }
    res.status(500).json({ error: e.message });
  }
});

const savePlacesToDB = async (tripId, places, city) => {
  const placeMap = [];

  for (const place of places) {
    run(
      `INSERT INTO places (trip_id, name, category, description, lat, lon, visit_duration_mins, rating, address) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        tripId,
        place.name,
        place.category,
        place.description,
        place.lat || null,
        place.lon || null,
        place.estimated_visit_duration_mins || null,
        place.rating || null,
        place.address_hint || null
      ]
    );
    const lastId = get('SELECT last_insert_rowid() as id');
    placeMap.push({ ...place, dbId: lastId?.id });
  }
  return placeMap;
};

const saveHotelsToDB = async (tripId, hotels) => {
  for (const hotel of hotels) {
    run(
      `INSERT INTO hotels (trip_id, name, address, lat, lon, price_range, rating, amenities, booking_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        tripId,
        hotel.name,
        hotel.area || null,
        hotel.lat || null,
        hotel.lon || null,
        hotel.price_range,
        hotel.rating || null,
        JSON.stringify(hotel.amenities || []),
        hotel.booking_tips || null
      ]
    );
  }
};

const saveScheduleToDB = async (tripId, schedule, places) => {
  if (!schedule || !schedule.days) return;

  for (const day of schedule.days) {
    for (const item of day.items || []) {
      const place = places.find(p => p.name === item.place_name);

      let notes = item.activity;
      if (item.meal_break && item.meal_suggestion) {
        notes = `MEAL: ${item.meal_suggestion}`;
      }

      run(
        `INSERT INTO schedules (trip_id, day_number, place_id, start_time, end_time, activity, transport_from, transport_duration_mins, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          tripId,
          day.day_number,
          place?.dbId || null,
          item.time_start,
          item.time_end,
          item.activity,
          item.transport_to_next,
          item.transport_duration_mins || null,
          notes
        ]
      );
    }
  }
};

app.get('/api/places', async (req, res) => {
  try {
    const { city, days, preferences } = req.query;

    if (!city) {
      return res.status(400).json({ error: 'City is required' });
    }

    const cacheKey = `places:${city.toLowerCase()}:${days || 3}:${preferences || ''}`;
    const cached = getCached(cacheKey);

    if (cached) {
      return res.json({ places: cached, cached: true });
    }

    const prompt = buildPlacesPrompt(city, parseInt(days) || 3, preferences);
    const aiResponse = await callOllamaJSON(prompt);

    setCache(cacheKey, aiResponse);

    const placesWithCoords = await geocodeWithDelay(aiResponse, city);

    res.json({ places: placesWithCoords, cached: false });
  } catch (e) {
    console.error('Places error:', e);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/hotels', async (req, res) => {
  try {
    const { city, budget, travelers } = req.query;

    if (!city) {
      return res.status(400).json({ error: 'City is required' });
    }

    const cacheKey = `hotels:${city.toLowerCase()}:${budget || 'mid-range'}:${travelers || 1}`;
    const cached = getCached(cacheKey);

    if (cached) {
      return res.json({ hotels: cached, cached: true });
    }

    const prompt = buildHotelsPrompt(city, budget || 'mid-range', parseInt(travelers) || 1);
    const aiResponse = await callOllamaJSON(prompt);

    setCache(cacheKey, aiResponse);

    res.json({ hotels: aiResponse, cached: false });
  } catch (e) {
    console.error('Hotels error:', e);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/routes', async (req, res) => {
  try {
    const { city } = req.query;

    if (!city) {
      return res.status(400).json({ error: 'City is required' });
    }

    const cacheKey = `transport:${city.toLowerCase()}`;
    const cached = getCached(cacheKey);

    if (cached) {
      return res.json({ transport: cached, cached: true });
    }

    const prompt = buildTransportPrompt(city);
    const aiResponse = await callOllamaJSON(prompt);

    setCache(cacheKey, aiResponse);

    res.json({ transport: aiResponse, cached: false });
  } catch (e) {
    console.error('Transport error:', e);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/routes/between', async (req, res) => {
  try {
    const { lat1, lon1, lat2, lon2, profile } = req.query;

    if (!lat1 || !lon1 || !lat2 || !lon2) {
      return res.status(400).json({ error: 'Coordinates are required' });
    }

    const coords = [
      { lat: parseFloat(lat1), lon: parseFloat(lon1) },
      { lat: parseFloat(lat2), lon: parseFloat(lon2) }
    ];

    const route = await getOSRMRoute(coords, profile || 'car');

    if (!route) {
      return res.status(404).json({ error: 'No route found' });
    }

    res.json({
      distance: route.distance,
      duration: route.duration,
      geometry: route.geometry
    });
  } catch (e) {
    console.error('Route error:', e);
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/schedule', async (req, res) => {
  try {
    const { city, places, days, preferences } = req.body;

    if (!city || !places || !days) {
      return res.status(400).json({ error: 'City, places, and days are required' });
    }

    const cacheKey = `schedule:${city.toLowerCase()}:${days}:${places.map(p => p.name).join(',')}`;
    const cached = getCached(cacheKey);

    if (cached) {
      return res.json({ schedule: cached, cached: true });
    }

    const prompt = buildSchedulePrompt(city, places, days, preferences);
    const aiResponse = await callOllamaJSON(prompt);

    setCache(cacheKey, aiResponse);

    res.json({ schedule: aiResponse, cached: false });
  } catch (e) {
    console.error('Schedule error:', e);
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/chat', async (req, res) => {
  try {
    const { city, message, trip_id } = req.body;

    if (!city || !message) {
      return res.status(400).json({ error: 'City and message are required' });
    }

    let conversationContext = [];
    if (trip_id) {
      conversationContext = all('SELECT role, message FROM chat_history WHERE trip_id = ? ORDER BY created_at ASC LIMIT 20', [trip_id]);
    }

    const prompt = buildChatPrompt(city, message, conversationContext);
    const response = await callOllama(prompt);

    if (trip_id) {
      run('INSERT INTO chat_history (trip_id, role, message) VALUES (?, ?, ?)', [trip_id, 'user', message]);
      run('INSERT INTO chat_history (trip_id, role, message) VALUES (?, ?, ?)', [trip_id, 'assistant', response]);
    }

    res.json({ response });
  } catch (e) {
    console.error('Chat error:', e);
    const msg = e.message.toLowerCase();
    if (msg.includes('groq_api_key is not set') || msg.includes('groq_api_key')) {
      return res.status(503).json({
        error: 'Groq API key is missing',
        hint: 'Get a free key at https://console.groq.com and set GROQ_API_KEY in your environment'
      });
    }
    if (msg.includes('invalid api key') || msg.includes('401')) {
      return res.status(503).json({
        error: 'Invalid Groq API key',
        hint: 'Check your GROQ_API_KEY — get a free key at https://console.groq.com'
      });
    }
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/chat/:trip_id', async (req, res) => {
  try {
    const { trip_id } = req.params;

    const history = all('SELECT role, message, created_at FROM chat_history WHERE trip_id = ? ORDER BY created_at ASC', [trip_id]);

    res.json({ history });
  } catch (e) {
    console.error('Chat history error:', e);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/trips', verifyToken, async (req, res) => {
  try {
    const trips = all(`
      SELECT t.*,
             COUNT(DISTINCT p.id) as place_count,
             COUNT(DISTINCT h.id) as hotel_count
      FROM trips t
      LEFT JOIN places p ON p.trip_id = t.id
      LEFT JOIN hotels h ON h.trip_id = t.id
      WHERE t.user_id = ?
      GROUP BY t.id
      ORDER BY t.created_at DESC
    `, [req.userId]);

    res.json({ trips });
  } catch (e) {
    console.error('Trips error:', e);
    res.status(500).json({ error: e.message });
  }
});

app.delete('/api/trips/:id', async (req, res) => {
  try {
    const { id } = req.params;

    const result = run('DELETE FROM trips WHERE id = ?', [id]);

    res.json({ success: true });
  } catch (e) {
    console.error('Delete trip error:', e);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/health', async (req, res) => {
  try {
    const ollamaHealth = await checkOllamaHealth();

    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      ollama: ollamaHealth
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

async function startServer() {
  await initDB();
  app.listen(PORT, () => {
    console.log(`WanderAI server running on http://localhost:${PORT}`);
    console.log(`Health check: http://localhost:${PORT}/api/health`);
  });
}

startServer();
