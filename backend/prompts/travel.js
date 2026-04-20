function buildFullPlanPrompt(city, days, travelers, budget, preferences) {
  return `You are an expert travel planner AI. Generate a comprehensive travel plan for ${city}.

TRIP DETAILS:
- City: ${city}
- Duration: ${days} days
- Travelers: ${travelers}
- Budget: ${budget}
- Interests: ${preferences || 'general sightseeing'}

Return ONLY valid JSON in this exact format (no markdown, no text outside the JSON):
{
  "city": "${city}",
  "trip_summary": "A brief 2-3 sentence overview of this trip",
  "best_season": "Best months to visit",
  "language": "Primary language spoken",
  "currency": "Currency code and name",
  "emergency_numbers": {
    "police": "number",
    "ambulance": "number",
    "fire": "number"
  },
  "places": [
    {
      "name": "Place Name",
      "category": "museum|temple|park|market|restaurant|beach|landmark|shopping|entertainment|religious|nature",
      "description": "1 short sentence description",
      "estimated_visit_duration_mins": 60,
      "best_time_to_visit": "morning|afternoon|evening",
      "entry_fee": "free|$X USD",
      "rating": 4.5,
      "tips": "Short tip",
      "address_hint": "General area"
    }
  ],
  "hotels": [
    {
      "name": "Hotel Name",
      "area": "Area/district name",
      "property_type": "Hotel|Ryokan|Resort|Hostel|Apartment",
      "price_range": "budget|mid-range|luxury",
      "price_per_night_usd": 75,
      "stars": 3,
      "amenities": ["wifi", "pool"],
      "description": "1 short sentence",
      "best_for": "solo|couples|families|business",
      "distance_to_center_km": 2.5,
      "booking_tips": "Short tip"
    }
  ],
  "schedule": {
    "days": [
      {
        "day_number": 1,
        "theme": "Theme for the day (e.g., 'Historical Core')",
        "morning_note": "Brief note about morning activities",
        "items": [
          {
            "time_start": "09:00",
            "time_end": "11:00",
            "place_name": "Place Name",
            "activity": "What to do here",
            "transport_to_next": "walk|tuk-tuk|metro|bus|taxi",
            "transport_duration_mins": 15,
            "transport_cost": 2,
            "meal_break": false,
            "meal_suggestion": ""
          }
        ],
        "evening_suggestion": "What to do in the evening",
        "daily_budget_estimate_usd": 50
      }
    ]
  },
  "transport": {
    "city": "${city}",
    "overview": "Brief overview of transportation in the city",
    "from_airport": {
      "options": [
        {
          "mode": "Metro/Train",
          "duration": "30 mins",
          "cost_usd": 5,
          "availability": "5am-midnight",
          "when_to_use": "Best for budget travelers"
        }
      ]
    },
    "local_transport": [
      {
        "mode": "Metro",
        "cost_per_trip_usd": 0.50,
        "availability": "High|Medium|Low",
        "rating": 4,
        "when_to_use": "Best for getting around city center",
        "tips": "Get a rechargeable card"
      }
    ],
    "apps_to_download": ["App name - brief description"],
    "safety_tips": ["Safety tip 1", "Safety tip 2"],
    "scams_to_avoid": ["Scam to avoid 1", "Scam to avoid 2"],
    "estimated_daily_transport_budget_usd": 10
  }
}

Generate exactly ${days * 2} places.
TRUTHFULNESS REQUIREMENT: You MUST only suggest real-world locations that exist in ${city}.
CATEGORY PROTECTION: Double-check that every establishment suggested as a "hotel" is a lodging establishment. NEVER suggest a restaurant, landmark, temple, or museum as a hotel.
IMPORTANT: If specific "Interests" are provided, strictly prioritize places that match those interests. Avoid generic must-see attractions. KEEP DESCRIPTIONS EXTREMELY BRIEF (max 10 words).
Generate 3 hotels strictly covering all tiers: exactly 1 budget, 1 mid-range, and 1 luxury. Ensure their "price_range" accurately reflects these tiers.
CRITICAL ITINERARY RULE: DO NOT repeat any place in the schedule. Every single place visited across all ${days} days MUST be unique. You cannot visit the same place on Day 1 and Day 4.
Generate a ${days}-day schedule with 2 focus activities per day to avoid truncation. Keep all text extremely concise.`;
}

function buildPlacesPrompt(city, days, preferences) {
  return `You are an expert travel guide for ${city}. Generate a list of must-visit places.

City: ${city}
Days: ${days}
Interests: ${preferences || 'general sightseeing'}

Return ONLY valid JSON array (no markdown, no text outside the JSON):
[
  {
    "name": "Place Name",
    "category": "museum|temple|park|market|restaurant|beach|landmark|shopping|entertainment|religious|nature",
    "description": "2-3 sentence description",
    "estimated_visit_duration_mins": 60,
    "best_time_to_visit": "morning|afternoon|evening|all day",
    "entry_fee": "free|$X USD|$$X USD",
    "rating": 4.5,
    "tips": "One insider tip",
    "address_hint": "General area or neighborhood"
  }
]

TRUTHFULNESS: Verify that every place is real and notable.
CATEGORY CHECK: Ensure each place matches its assigned category correctly.
Generate ${Math.min(days * 4, 15)} places. IMPORTANT: If specific "Interests" are provided, strictly prioritize or ONLY include places that match those interests and categories. Be specific with real places and practical information.`;
}

function buildHotelsPrompt(city, budget, travelers) {
  const budgetFilter = budget === 'budget' ? 'budget' : budget === 'luxury' ? 'luxury' : 'all tiers';
  return `You are a travel accommodation expert for ${city}. Suggest hotels for travelers.

City: ${city}
Primary Budget: ${budget}
Travelers: ${travelers}

Return ONLY valid JSON array (no markdown, no text outside the JSON):
[
  {
    "name": "Hotel Name",
    "area": "Area/district name",
    "property_type": "Hotel|Ryokan|Resort|Hostel|Apartment",
    "price_range": "budget|mid-range|luxury",
    "price_per_night_usd": 75,
    "stars": 3,
    "amenities": ["wifi", "breakfast", "pool"],
    "description": "2 sentence description",
    "best_for": "solo|couples|families|business",
    "distance_to_center_km": 2.5,
    "booking_tips": "One booking tip"
  }
]

CRITICAL GUARDRAIL: YOU MUST ONLY SUGGEST ESTABLISHMENTS THAT PROVIDE OVERNIGHT LODGING. 
- NEVER suggest a restaurant (e.g. Michelin restaurants), museum, temple, or park as a hotel.
- If a place name sounds like a hotel but is a landmark (like "Gion Nanba"), DO NOT suggest it as a hotel.
Generate 8 real-world hotels covering budget, mid-range, and luxury tiers. Include realistic prices in USD.`;
}

function buildSchedulePrompt(city, places, days, preferences) {
  const placesList = places.map(p => `- ${p.name} (${p.category})`).join('\n');
  return `You are an expert travel planner. Create a day-by-day itinerary for ${city}.

City: ${city}
Days: ${days}
Preferences: ${preferences || 'general sightseeing'}

Places available:
${placesList}

Return ONLY valid JSON (no markdown, no text outside the JSON):
{
  "days": [
    {
      "day_number": 1,
      "theme": "Theme for the day",
      "morning_note": "Brief note about morning",
      "items": [
        {
          "time_start": "09:00",
          "time_end": "11:00",
          "place_name": "Exact place name from the list",
          "activity": "What to do here",
          "transport_to_next": "walk|tuk-tuk|metro|bus|taxi|auto-rickshaw",
          "transport_duration_mins": 15,
          "transport_cost": 2,
          "meal_break": false,
          "meal_suggestion": ""
        },
        {
          "time_start": "11:00",
          "time_end": "12:30",
          "place_name": "Next place name",
          "activity": "What to do",
          "transport_to_next": "walk",
          "transport_duration_mins": 10,
          "transport_cost": 0,
          "meal_break": true,
          "meal_suggestion": "Try local restaurant name or cuisine type"
        }
      ],
      "evening_suggestion": "Evening activity or dinner recommendation",
      "daily_budget_estimate_usd": 50
    }
  ]
}

CRITICAL ITINERARY RULE: DO NOT repeat any place in the schedule. Every single place visited across all ${days} days MUST be unique. You cannot visit the same place on multiple days.
Create a ${days}-day schedule with 3-5 activities per day based strictly on the selected places and user preferences. Include meal breaks. Optimize for proximity and logical flow.`;
}

function buildTransportPrompt(city) {
  return `You are a local transportation expert for ${city}. Provide a comprehensive transport guide.

City: ${city}

Return ONLY valid JSON (no markdown, no text outside the JSON):
{
  "city": "${city}",
  "overview": "Brief overview of transportation options and general feel",
  "from_airport": {
    "options": [
      {
        "mode": "Metro/Train",
        "duration": "30 mins",
        "cost_usd": 5,
        "availability": "5am-midnight",
        "when_to_use": "When to use this option"
      },
      {
        "mode": "Taxi/Ride-share",
        "duration": "25 mins",
        "cost_usd": 15,
        "availability": "24/7",
        "when_to_use": "When to use this option"
      }
    ]
  },
  "local_transport": [
    {
      "mode": "Metro/Subway",
      "cost_per_trip_usd": 0.50,
      "availability": "High|Medium|Low",
      "rating": 4,
      "when_to_use": "Best for getting around",
      "tips": "Practical tip for this mode"
    },
    {
      "mode": "Bus",
      "cost_per_trip_usd": 0.30,
      "availability": "High",
      "rating": 3,
      "when_to_use": "When metro is too crowded",
      "tips": "Get a route map at station"
    },
    {
      "mode": "Taxi",
      "cost_per_trip_usd": 5,
      "availability": "High",
      "rating": 3,
      "when_to_use": "Late nights or short trips",
      "tips": "Always use meter or agree on price first"
    },
    {
      "mode": " Tuk-tuk/Auto-rickshaw",
      "cost_per_trip_usd": 3,
      "availability": "High",
      "rating": 3,
      "when_to_use": "Short distances in traffic",
      "tips": "Negotiate price before riding"
    },
    {
      "mode": "Walking",
      "cost_per_trip_usd": 0,
      "availability": "High",
      "rating": 5,
      "when_to_use": "Historic centers and short hops",
      "tips": "Wear comfortable shoes"
    }
  ],
  "apps_to_download": [
    "App Name - Brief description"
  ],
  "safety_tips": [
    "Safety tip 1",
    "Safety tip 2"
  ],
  "scams_to_avoid": [
    "Scam to avoid 1",
    "Scam to avoid 2"
  ],
  "estimated_daily_transport_budget_usd": 10
}

Be specific to ${city}. Include realistic prices in USD.`;
}

function buildChatPrompt(city, userMessage, conversationContext) {
  const context = conversationContext && conversationContext.length > 0
    ? `\n\nConversation history:\n${conversationContext.map(m => `${m.role}: ${m.message}`).join('\n')}\n\n`
    : '\n\n';

  return `${context}You are a friendly, knowledgeable local travel guide for ${city}. Answer the user's question in a helpful, conversational way.

City: ${city}
User question: ${userMessage}

Provide a helpful, specific answer about ${city}. If you're not sure about something, say so honestly. Include practical tips when relevant.`;
}

module.exports = {
  buildFullPlanPrompt,
  buildPlacesPrompt,
  buildHotelsPrompt,
  buildSchedulePrompt,
  buildTransportPrompt,
  buildChatPrompt
};
