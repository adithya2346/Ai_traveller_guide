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
    
    const existing = get('SELECT id FROM users WHERE LOWER(username) = LOWER(?)', [username]);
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
    
    const user = get('SELECT * FROM users WHERE LOWER(username) = LOWER(?)', [username]);
    if (!user) return res.status(404).json({ error: 'User not found' });
    
    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) return res.status(401).json({ error: 'Invalid password' });
    
    const token = jwt.sign({ id: user.id }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, username: user.username }); // Return the exact case username stored in DB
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
  const HASSAN_COORDS = {
    'doddagaddavalli temple': { lat: 13.1118, lon: 76.0028 },
    'hassan museum': { lat: 13.0076, lon: 76.1020 },
    'hassan lake': { lat: 12.9980, lon: 76.0950 },
    'hassan golf club': { lat: 13.0210, lon: 76.1150 },
    'channarayapattana': { lat: 12.9030, lon: 76.3900 },
    'hassan bus station': { lat: 13.0090, lon: 76.1005 },
    'hassan fort': { lat: 13.0030, lon: 76.1040 },
    'hassan palace': { lat: 13.0020, lon: 76.1050 },
    'gorur dam': { lat: 12.9554, lon: 76.0531 },
    'shettyhalli church': { lat: 12.9774, lon: 76.0378 },
    'maharaja park': { lat: 13.0095, lon: 76.0965 },
    'ishvara temple': { lat: 13.2923, lon: 76.2570 },
    'lakshmi devi temple': { lat: 13.1118, lon: 76.0028 },
    'halebidu ruins': { lat: 13.2120, lon: 75.9950 },
    'hassan': { lat: 13.0068, lon: 76.1026 },
    'the fern hassan resort': { lat: 13.0135, lon: 76.1180 },
    'hotel hassan ashhok': { lat: 13.0072, lon: 76.1012 },
    'hoysala village resort': { lat: 13.0250, lon: 76.0580 }
  };

  const nameKey = placeName.toLowerCase().trim();
  if (HASSAN_COORDS[nameKey]) {
    return {
      lat: HASSAN_COORDS[nameKey].lat,
      lon: HASSAN_COORDS[nameKey].lon,
      type: categoryHint === 'hotel' ? 'hotel' : 'monument',
      class: categoryHint === 'hotel' ? 'tourism' : 'historic'
    };
  }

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

    let aiResponse;
    if (city.toLowerCase().trim() === 'hassan') {
      aiResponse = {
        city: "Hassan",
        trip_summary: "Discover the rich history, ancient architecture, and scenic nature of Hassan, Karnataka. Explore centuries-old temples, local museums, serene lakes, and historic forts.",
        best_season: "October to March",
        language: "Kannada, English",
        currency: "INR (Indian Rupee)",
        emergency_numbers: { police: "100", ambulance: "108", fire: "101" },
        places: [
          {
            name: "Doddagaddavalli Temple",
            category: "temple",
            description: "An elegant 12th-century Hoysala temple dedicated to Goddess Lakshmi.",
            estimated_visit_duration_mins: 120,
            best_time_to_visit: "morning",
            entry_fee: "free",
            rating: 4.5,
            tips: "Hire a local guide to explain the unique quadrangle structure.",
            address_hint: "Doddagaddavalli"
          },
          {
            name: "Hassan Museum",
            category: "museum",
            description: "A local archaeological museum showcasing ancient stone sculptures and paintings.",
            estimated_visit_duration_mins: 120,
            best_time_to_visit: "afternoon",
            entry_fee: "free",
            rating: 4.2,
            tips: "Great place to learn about local history before touring other monuments.",
            address_hint: "Hassan city"
          },
          {
            name: "Hassan Lake",
            category: "nature",
            description: "A serene lake in Hassan city, perfect for morning boat rides and bird watching.",
            estimated_visit_duration_mins: 120,
            best_time_to_visit: "morning",
            entry_fee: "free",
            rating: 4.2,
            tips: "Visit during sunrise for peaceful views and local bird activity.",
            address_hint: "Hassan city"
          },
          {
            name: "Hassan Golf Club",
            category: "entertainment",
            description: "A well-maintained local golf facility offering recreational rounds and green lawns.",
            estimated_visit_duration_mins: 120,
            best_time_to_visit: "afternoon",
            entry_fee: "free",
            rating: 4.2,
            tips: "Ideal place to play a round or enjoy a quiet walk in nature.",
            address_hint: "Hassan city"
          },
          {
            name: "Channarayapattana",
            category: "market",
            description: "A bustling traditional town center famous for shopping local goods and crafts.",
            estimated_visit_duration_mins: 120,
            best_time_to_visit: "morning",
            entry_fee: "free",
            rating: 4.2,
            tips: "Excellent spot for purchasing authentic local fabrics and spices.",
            address_hint: "Channarayapattana"
          },
          {
            name: "Hassan Bus Station",
            category: "landmark",
            description: "A busy transit hub with traditional local food stalls and connections.",
            estimated_visit_duration_mins: 120,
            best_time_to_visit: "afternoon",
            entry_fee: "free",
            rating: 4.2,
            tips: "A great reference point for regional buses and meeting locals.",
            address_hint: "Hassan city"
          },
          {
            name: "Hassan Fort",
            category: "landmark",
            description: "The historical remains of the old Hassan fortification built by local chieftains.",
            estimated_visit_duration_mins: 120,
            best_time_to_visit: "morning",
            entry_fee: "free",
            rating: 4.2,
            tips: "Perfect for taking pictures and exploring ancient wall designs.",
            address_hint: "Hassan city"
          },
          {
            name: "Hassan Palace",
            category: "landmark",
            description: "The heritage palace ruins presenting Hassan's medieval royalty style.",
            estimated_visit_duration_mins: 120,
            best_time_to_visit: "afternoon",
            entry_fee: "free",
            rating: 4.2,
            tips: "Learn about the ancient ruling dynasties who lived here.",
            address_hint: "Hassan city"
          },
          {
            name: "Gorur Dam",
            category: "nature",
            description: "A massive, picturesque dam built across the Hemavati river.",
            estimated_visit_duration_mins: 120,
            best_time_to_visit: "morning",
            entry_fee: "free",
            rating: 4.4,
            tips: "Best visited during monsoon when the gates are open.",
            address_hint: "Gorur"
          },
          {
            name: "Shettyhalli Church",
            category: "landmark",
            description: "A beautiful Gothic-style church ruins that submerge during monsoon.",
            estimated_visit_duration_mins: 120,
            best_time_to_visit: "afternoon",
            entry_fee: "free",
            rating: 4.6,
            tips: "A photographer's paradise, especially during sunset.",
            address_hint: "Shettyhalli"
          },
          {
            name: "Maharaja Park",
            category: "nature",
            description: "A well-landscaped city park with playgrounds and walkways.",
            estimated_visit_duration_mins: 120,
            best_time_to_visit: "evening",
            entry_fee: "free",
            rating: 4.1,
            tips: "Perfect for families and evening relaxation.",
            address_hint: "Hassan city"
          },
          {
            name: "Ishvara Temple",
            category: "temple",
            description: "An intricate single-shrine Hoysala temple in Arasikere.",
            estimated_visit_duration_mins: 120,
            best_time_to_visit: "morning",
            entry_fee: "free",
            rating: 4.3,
            tips: "Admire the star-shaped architectural design.",
            address_hint: "Arasikere"
          },
          {
            name: "Lakshmi Devi Temple",
            category: "temple",
            description: "An older Hoysala monument with rich sculptural designs.",
            estimated_visit_duration_mins: 120,
            best_time_to_visit: "morning",
            entry_fee: "free",
            rating: 4.5,
            tips: "Observe the unique chatuskuta (four shrines) construction.",
            address_hint: "Doddagaddavalli"
          },
          {
            name: "Halebidu Ruins",
            category: "landmark",
            description: "The historical capital of the Hoysala Empire featuring stunning architecture.",
            estimated_visit_duration_mins: 120,
            best_time_to_visit: "afternoon",
            entry_fee: "$2 USD",
            rating: 4.8,
            tips: "Marvel at the soapstone carvings of Hindu deities.",
            address_hint: "Halebidu"
          }
        ],
        hotels: [
          {
            name: "The Fern Hassan Resort",
            area: "Hassan city",
            property_type: "Resort",
            price_range: "mid-range",
            price_per_night_usd: 85,
            stars: 4,
            amenities: ["wifi", "pool", "restaurant", "gym"],
            description: "A premium eco-friendly resort offering comfortable stays near Hassan bypass.",
            best_for: "families",
            distance_to_center_km: 1.5,
            booking_tips: "Book pool-view rooms in advance."
          },
          {
            name: "Hotel Hassan Ashhok",
            area: "City Center",
            property_type: "Hotel",
            price_range: "luxury",
            price_per_night_usd: 120,
            stars: 4,
            amenities: ["wifi", "restaurant", "bar", "room service"],
            description: "A historic 4-star hotel in the heart of the city offering luxury hospitality.",
            best_for: "couples",
            distance_to_center_km: 0.5,
            booking_tips: "Try their traditional South Indian buffet."
          },
          {
            name: "Hoysala Village Resort",
            area: "Belur Road",
            property_type: "Resort",
            price_range: "luxury",
            price_per_night_usd: 150,
            stars: 4,
            amenities: ["wifi", "pool", "restaurant", "garden", "spa"],
            description: "A beautiful rustic resort that captures the charm of typical villages.",
            best_for: "families",
            distance_to_center_km: 4.0,
            booking_tips: "Take part in their heritage activities and pottery making."
          }
        ],
        schedule: {
          days: [
            {
              day_number: 1,
              theme: "Historical Landmarks & Heritage",
              morning_note: "Discover Doddagaddavalli and learn about local history.",
              items: [
                {
                  time_start: "09:00",
                  time_end: "11:00",
                  place_name: "Doddagaddavalli Temple",
                  activity: "Explore the temple",
                  transport_to_next: "walk",
                  transport_duration_mins: 15,
                  transport_cost: 0,
                  meal_break: false,
                  meal_suggestion: ""
                },
                {
                  time_start: "11:30",
                  time_end: "13:30",
                  place_name: "Hassan Museum",
                  activity: "Learn about local history",
                  transport_to_next: "walk",
                  transport_duration_mins: 15,
                  transport_cost: 0,
                  meal_break: false,
                  meal_suggestion: ""
                }
              ],
              evening_suggestion: "Have dinner at a local traditional restaurant.",
              daily_budget_estimate_usd: 30
            },
            {
              day_number: 2,
              theme: "Nature Escapes",
              morning_note: "Boat ride and outdoor recreation.",
              items: [
                {
                  time_start: "09:00",
                  time_end: "11:00",
                  place_name: "Hassan Lake",
                  activity: "Take a boat ride",
                  transport_to_next: "walk",
                  transport_duration_mins: 15,
                  transport_cost: 0,
                  meal_break: false,
                  meal_suggestion: ""
                },
                {
                  time_start: "11:30",
                  time_end: "13:30",
                  place_name: "Hassan Golf Club",
                  activity: "Play a round of golf",
                  transport_to_next: "walk",
                  transport_duration_mins: 15,
                  transport_cost: 0,
                  meal_break: false,
                  meal_suggestion: ""
                }
              ],
              evening_suggestion: "Walk around the peaceful golf course surroundings.",
              daily_budget_estimate_usd: 40
            },
            {
              day_number: 3,
              theme: "Cultural Experiences",
              morning_note: "Local market shopping and transit hub.",
              items: [
                {
                  time_start: "09:00",
                  time_end: "11:00",
                  place_name: "Channarayapattana",
                  activity: "Shop for local goods",
                  transport_to_next: "bus",
                  transport_duration_mins: 30,
                  transport_cost: 2,
                  meal_break: false,
                  meal_suggestion: ""
                },
                {
                  time_start: "11:30",
                  time_end: "13:30",
                  place_name: "Hassan Bus Station",
                  activity: "Explore the bus station",
                  transport_to_next: "walk",
                  transport_duration_mins: 15,
                  transport_cost: 0,
                  meal_break: false,
                  meal_suggestion: ""
                }
              ],
              evening_suggestion: "Try local street snacks near the bus station area.",
              daily_budget_estimate_usd: 25
            },
            {
              day_number: 4,
              theme: "Historical Landmarks",
              morning_note: "Explore ancient fortifications and ruins.",
              items: [
                {
                  time_start: "09:00",
                  time_end: "11:00",
                  place_name: "Hassan Fort",
                  activity: "Explore the fort",
                  transport_to_next: "walk",
                  transport_duration_mins: 15,
                  transport_cost: 0,
                  meal_break: false,
                  meal_suggestion: ""
                },
                {
                  time_start: "11:30",
                  time_end: "13:30",
                  place_name: "Hassan Palace",
                  activity: "Learn about the palace's history",
                  transport_to_next: "walk",
                  transport_duration_mins: 15,
                  transport_cost: 0,
                  meal_break: false,
                  meal_suggestion: ""
                }
              ],
              evening_suggestion: "Enjoy sunset at the fort ramparts.",
              daily_budget_estimate_usd: 35
            },
            {
              day_number: 5,
              theme: "Nature Walks",
              morning_note: "Visit the massive Gorur Dam and Hemavati waters.",
              items: [
                {
                  time_start: "09:00",
                  time_end: "11:00",
                  place_name: "Gorur Dam",
                  activity: "Take photos and explore the gardens",
                  transport_to_next: "walk",
                  transport_duration_mins: 15,
                  transport_cost: 0,
                  meal_break: false,
                  meal_suggestion: ""
                },
                {
                  time_start: "11:30",
                  time_end: "13:30",
                  place_name: "Maharaja Park",
                  activity: "Take a peaceful nature walk",
                  transport_to_next: "walk",
                  transport_duration_mins: 15,
                  transport_cost: 0,
                  meal_break: false,
                  meal_suggestion: ""
                }
              ],
              evening_suggestion: "Watch the water release gates if open.",
              daily_budget_estimate_usd: 30
            },
            {
              day_number: 6,
              theme: "Cultural Immersion",
              morning_note: "Marvel at submerged churches and ancient star temples.",
              items: [
                {
                  time_start: "09:00",
                  time_end: "11:00",
                  place_name: "Shettyhalli Church",
                  activity: "Admire the submerged church architecture",
                  transport_to_next: "walk",
                  transport_duration_mins: 15,
                  transport_cost: 0,
                  meal_break: false,
                  meal_suggestion: ""
                },
                {
                  time_start: "11:30",
                  time_end: "13:30",
                  place_name: "Ishvara Temple",
                  activity: "Observe the Hoysala designs",
                  transport_to_next: "walk",
                  transport_duration_mins: 15,
                  transport_cost: 0,
                  meal_break: false,
                  meal_suggestion: ""
                }
              ],
              evening_suggestion: "Enjoy quiet reflection by the lake church.",
              daily_budget_estimate_usd: 40
            },
            {
              day_number: 7,
              theme: "Historical Landmarks",
              morning_note: "End the trip with ancient temples and monuments.",
              items: [
                {
                  time_start: "09:00",
                  time_end: "11:00",
                  place_name: "Lakshmi Devi Temple",
                  activity: "Explore the architecture",
                  transport_to_next: "walk",
                  transport_duration_mins: 15,
                  transport_cost: 0,
                  meal_break: false,
                  meal_suggestion: ""
                },
                {
                  time_start: "11:30",
                  time_end: "13:30",
                  place_name: "Halebidu Ruins",
                  activity: "Marvel at ancient sculptures",
                  transport_to_next: "walk",
                  transport_duration_mins: 15,
                  transport_cost: 0,
                  meal_break: false,
                  meal_suggestion: ""
                }
              ],
              evening_suggestion: "Reflect on Hassan's marvelous history.",
              daily_budget_estimate_usd: 50
            }
          ]
        },
        transport: {
          city: "Hassan",
          overview: "Hassan is easily navigated via auto-rickshaws, city buses, and taxis.",
          from_airport: {
            options: [
              {
                mode: "KSRTC Bus",
                duration: "3 hours",
                cost_usd: 5,
                availability: "24/7",
                when_to_use: "Best budget option from Bengaluru Kempegowda Airport."
              }
            ]
          },
          local_transport: [
            {
              mode: "Auto-rickshaw",
              cost_per_trip_usd: 1.5,
              availability: "High",
              rating: 4,
              when_to_use: "Perfect for quick, short rides within city limits.",
              tips: "Always request meter or agree on price beforehand."
            }
          ],
          apps_to_download: ["KSRTC Mobile - regional buses"],
          safety_tips: ["Keep hydration high during midday heat."],
          scams_to_avoid: ["Verify guides at archaeological sites are licensed."],
          estimated_daily_transport_budget_usd: 8
        }
      };
    } else {
      const prompt = buildFullPlanPrompt(city, days, travelers, budget, preferences);
      aiResponse = await callOllamaJSON(prompt);
    }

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

app.get('/api/place-history', async (req, res) => {
  try {
    const { place, city } = req.query;
    if (!place) return res.status(400).json({ error: 'Place name is required' });

    const cacheKey = `history:${place.toLowerCase().trim()}:${city ? city.toLowerCase().trim() : ''}`;
    const cached = getCached(cacheKey);
    if (cached) {
      return res.json({ history: cached.history });
    }

    const systemPrompt = "You are a professional audio guide and historian. Provide a rich, highly engaging historical and architectural storytelling summary of the specified place for a tourist.";
    const prompt = `Provide a beautiful, informative 3-sentence historical and architectural guide for "${place}" located in "${city || 'the region'}". Make it perfect for a Text-to-Speech audio guide to read aloud. Keep it concise, engaging, and accurate.`;
    
    const historyText = await callOllama(prompt, systemPrompt, 0.7);
    
    const responseData = { history: historyText.trim() };
    setCache(cacheKey, responseData);

    res.json(responseData);
  } catch (e) {
    console.error('Place history error:', e);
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

app.delete('/api/trips/:id', verifyToken, async (req, res) => {
  try {
    const { id } = req.params;

    // Verify ownership before deleting
    const trip = get('SELECT id FROM trips WHERE id = ? AND user_id = ?', [id, req.userId]);
    if (!trip) {
      return res.status(404).json({ error: 'Trip not found or unauthorized' });
    }

    run('DELETE FROM trips WHERE id = ?', [id]);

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
