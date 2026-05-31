(function() {
  'use strict';

  const state = {
    currentPlan: null,
    currentTripId: null,
    currentCity: '',
    mapInstance: null,
    markers: [],
    hotelMarkers: [],
    routeLayer: null,
    allHotels: [],
    layers: {
      places: true,
      hotels: true,
      route: true
    }
  };

  const API_BASE = '/api';

  const speechController = {
    synth: window.speechSynthesis,
    utterance: null,
    isPlaying: false,
    currentBtn: null,

    speak(text, buttonEl) {
      if (!this.synth) {
        showToast('Text-to-speech not supported in this browser', 'error');
        return;
      }

      if (this.isPlaying) {
        this.stop();
        if (this.currentBtn === buttonEl) {
          return;
        }
      }

      this.currentBtn = buttonEl;
      this.utterance = new SpeechSynthesisUtterance(text);
      this.isPlaying = true;

      const voices = this.synth.getVoices();
      const alexaVoice = voices.find(v => 
        (v.name.includes('Google') && v.lang.includes('en')) || 
        v.name.toLowerCase().includes('zira') || 
        v.name.toLowerCase().includes('samantha') || 
        v.name.toLowerCase().includes('female') || 
        v.name.toLowerCase().includes('hazel')
      ) || voices.find(v => v.lang.includes('en'));

      if (alexaVoice) {
        this.utterance.voice = alexaVoice;
      }

      this.utterance.rate = 0.95;
      this.utterance.pitch = 1.05;

      if (buttonEl) {
        buttonEl.classList.add('audio-active');
        const icon = buttonEl.querySelector('i');
        if (icon) {
          icon.className = 'fa-solid fa-volume-high fa-beat-fade';
        }
      }

      this.utterance.onend = () => {
        this.resetUI();
      };

      this.utterance.onerror = () => {
        this.resetUI();
      };

      this.synth.speak(this.utterance);
    },

    stop() {
      if (this.synth) {
        this.synth.cancel();
      }
      this.resetUI();
    },

    resetUI() {
      this.isPlaying = false;
      if (this.currentBtn) {
        this.currentBtn.classList.remove('audio-active');
        const icon = this.currentBtn.querySelector('i');
        if (icon) {
          icon.className = 'fa-solid fa-volume-high';
        }
        this.currentBtn = null;
      }
    }
  };

  const categoryColors = {
    museum: '#7C3AED',
    temple: '#D97706',
    park: '#059669',
    market: '#DB2777',
    restaurant: '#EA580C',
    beach: '#0891B2',
    landmark: '#DC2626',
    shopping: '#4F46E5',
    entertainment: '#9333EA',
    religious: '#CA8A04',
    nature: '#16A34A',
    default: '#6B7280'
  };

  const elements = {
    tripForm: document.getElementById('trip-form'),
    cityInput: document.getElementById('city-input'),
    daysSelect: document.getElementById('days-select'),
    travelersSelect: document.getElementById('travelers-select'),
    budgetSelect: document.getElementById('budget-select'),
    interestsInput: document.getElementById('interests-input'),
    submitBtn: document.getElementById('submit-btn'),
    statusBar: document.getElementById('status-bar'),
    statusMessage: document.getElementById('status-message'),
    resultsSection: document.getElementById('results-section'),
    heroSection: document.getElementById('hero-section'),
    tripSummary: document.getElementById('trip-summary'),
    timelineContainer: document.getElementById('timeline-container'),
    tripsGrid: document.getElementById('trips-grid'),
    myTripsSection: document.getElementById('my-trips-section'),
    mapContainer: document.getElementById('map'),
    routeInfo: document.getElementById('route-info'),
    chatPanel: document.getElementById('chat-panel'),
    chatOverlay: document.getElementById('chat-overlay'),
    chatMessages: document.getElementById('chat-messages'),
    chatInput: document.getElementById('chat-input'),
    chatCity: document.getElementById('chat-city'),
    toastContainer: document.getElementById('toast-container'),
    authOverlay: document.getElementById('auth-overlay'),
    appContent: document.getElementById('app-content'),
    loginForm: document.getElementById('login-form'),
    signupForm: document.getElementById('signup-form'),
    navLogout: document.getElementById('nav-logout'),
    userMenu: document.getElementById('user-menu-btn'),
    authUsernameDisplay: document.getElementById('auth-username-display'),
    authTabs: document.querySelectorAll('.auth-tab')
  };

  // Auth Fetch Helper
  const authFetch = (url, options = {}) => {
    const token = localStorage.getItem('wanderai_token');
    const headers = { ...options.headers };
    if (token) headers['Authorization'] = `Bearer ${token}`;
    return fetch(url, { ...options, headers }).then(res => {
      if (res.status === 401 || res.status === 403) {
        localStorage.removeItem('wanderai_token');
        localStorage.removeItem('wanderai_username');
        checkAuth();
        showToast('Session expired. Please log in again.', 'error');
        throw new Error('Unauthorized');
      }
      return res;
    });
  };

  function showStatus(message) {
    elements.statusMessage.textContent = message;
    elements.statusBar.classList.add('visible');
  }

  function hideStatus() {
    elements.statusBar.classList.remove('visible');
  }

  function showToast(message, type = 'error') {
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    const icon = type === 'error' ? 'fa-circle-exclamation' : 'fa-circle-check';
    toast.innerHTML = `
      <i class="fa-solid ${icon}"></i>
      <span class="toast-message">${message}</span>
    `;
    elements.toastContainer.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = '0';
      setTimeout(() => toast.remove(), 300);
    }, 4000);
  }

  function renderStars(rating, maxStars = 5) {
    const fullStars = Math.floor(rating);
    const halfStar = rating % 1 >= 0.5;
    const emptyStars = maxStars - fullStars - (halfStar ? 1 : 0);

    let html = '';
    for (let i = 0; i < fullStars; i++) {
      html += '<i class="fa-solid fa-star"></i>';
    }
    if (halfStar) {
      html += '<i class="fa-solid fa-star-half-stroke"></i>';
    }
    for (let i = 0; i < emptyStars; i++) {
      html += '<i class="fa-regular fa-star"></i>';
    }
    return html;
  }

  function formatDuration(mins) {
    if (!mins) return '';
    if (mins < 60) return `${mins} min`;
    const hours = Math.floor(mins / 60);
    const remainingMins = mins % 60;
    return remainingMins > 0 ? `${hours}h ${remainingMins}m` : `${hours}h`;
  }

  function generatePlan() {
    const city = elements.cityInput.value.trim();
    const days = parseInt(elements.daysSelect.value);
    const travelers = parseInt(elements.travelersSelect.value);
    const budget = elements.budgetSelect.value;
    const preferences = elements.interestsInput.value.trim();

    if (!city) {
      showToast('Please enter a destination city', 'error');
      return;
    }

    state.currentCity = city;
    elements.submitBtn.disabled = true;
    elements.heroSection.classList.add('hidden');
    elements.resultsSection.classList.add('visible');

    const statusSteps = [
      'Connecting to AI...',
      'Discovering places...',
      'Finding hotels...',
      'Building your itinerary...',
      'Creating transport guide...',
      'Finalizing your trip...'
    ];
    let stepIndex = 0;

    const statusInterval = setInterval(() => {
      if (stepIndex < statusSteps.length) {
        showStatus(statusSteps[stepIndex]);
        stepIndex++;
      }
    }, 2000);

    showStatus(statusSteps[0]);

    authFetch(`${API_BASE}/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ city, days, travelers, budget, preferences })
    })
      .then(res => {
        if (!res.ok) {
          return res.json().then(err => {
            const msg = err.hint ? `${err.error} - ${err.hint}` : (err.error || 'Failed to generate plan');
            throw new Error(msg);
          }).catch(e => {
            // In case json parsing fails (or we just re-threw the error above)
            if (e.message) throw e;
            throw new Error('Failed to generate plan.');
          });
        }
        return res.json();
      })
      .then(plan => {
        clearInterval(statusInterval);
        hideStatus();
        plan.budget = budget;
        state.currentPlan = plan;
        state.currentTripId = plan.tripId;
        renderAll(plan);
        showToast('Your travel plan is ready!', 'success');
      })
      .catch(err => {
        clearInterval(statusInterval);
        hideStatus();
        elements.submitBtn.disabled = false;
        elements.heroSection.classList.remove('hidden');
        elements.resultsSection.classList.remove('visible');
        showToast(err.message || 'An error occurred', 'error');
        console.error('Plan generation error:', err);
      });
  }

  function renderAll(plan) {
    if (state.mapInstance) {
      setTimeout(() => state.mapInstance.invalidateSize(), 300);
    }
    renderSummary(plan);
    renderInteractiveTimeline(plan);
    initMap(plan.places || [], plan.hotels || [], plan.city);
  }

  function renderSummary(plan) {
    let html = `<h2>${plan.city}</h2>`;
    html += `<p>${plan.trip_summary || ''}</p>`;
    if (plan.best_season) {
      html += `<p style="margin-top:0.5rem"><strong>Best Season:</strong> ${plan.best_season}</p>`;
    }
    elements.tripSummary.innerHTML = html;
  }

  function renderInteractiveTimeline(plan) {
    const places = plan.places || [];
    const schedule = plan.schedule || { days: [] };
    const hotels = plan.hotels || [];
    
    if (!schedule.days.length) {
      elements.timelineContainer.innerHTML = '<div class="empty-state"><p>No itinerary available</p></div>';
      return;
    }

    let html = '';
    
    // Filter hotels by user's budget preference to show the best matching one
    const budgetPref = plan.budget || 'mid-range';
    // Only show valid ones, and sort the budget matching one to the top
    const sortedHotels = [...hotels].sort((a, b) => {
      if (a.price_range === budgetPref) return -1;
      if (b.price_range === budgetPref) return 1;
      return 0;
    });

    if (sortedHotels.length > 0) {
      sortedHotels.forEach(hotel => {
        html += `
          <div class="hotel-recommendation" style="margin-bottom: 12px;">
            <i class="fa-solid fa-hotel hotel-rec-icon"></i>
            <div>
              <h4 style="margin:0;color:#1A1A2E">${hotel.name || 'Verified Hotel'} <span style="font-size:0.8rem;color:#C9A84C">${renderStars(hotel.stars || 3)}</span> <span style="background:var(--teal);color:white;padding:2px 6px;border-radius:10px;font-size:0.7rem;margin-left:8px">${hotel.price_range || 'mid-range'}</span></h4>
              <p style="margin:0;font-size:0.85rem;color:#6B7280">${hotel.area || 'City Center'} • $${hotel.price_per_night_usd || 100}/night</p>
            </div>
          </div>
        `;
      });
    } else {
      html += `
        <div class="hotel-recommendation unverified">
          <i class="fa-solid fa-hotel hotel-rec-icon"></i>
          <div>
            <h4 style="margin:0;color:#6B7280">No verified hotels found</h4>
            <p style="margin:0;font-size:0.85rem;color:#9CA3AF">AI suggestions were removed due to categorization errors.</p>
          </div>
        </div>
      `;
    }

    html += schedule.days.map(day => {
      // Build a Google Maps Directions URL for the day's itinerary
      const validPlaces = day.items.filter(i => places.some(p => p.name === i.place_name));
      let mapsUrl = '#';
      if (validPlaces.length > 0) {
        const origin = encodeURIComponent(validPlaces[0].place_name + ', ' + plan.city);
        const dest = encodeURIComponent(validPlaces[validPlaces.length - 1].place_name + ', ' + plan.city);
        const waypoints = validPlaces.slice(1, -1).map(p => encodeURIComponent(p.place_name + ', ' + plan.city)).join('|');
        mapsUrl = `https://www.google.com/maps/dir/?api=1&origin=${origin}&destination=${dest}${waypoints ? '&waypoints=' + waypoints : ''}&travelmode=walking`;
      }

      const itemsHtml = day.items.map(item => {
        const placeDetail = places.find(p => p.name === item.place_name) || {};
        const category = placeDetail.category || 'default';
        const color = categoryColors[category] || categoryColors.default;
        
        let placeHtml = `
          <div class="timeline-item-container">
            <div class="place-card" style="margin:0">
              <div class="place-header" style="position:relative;">
                <span class="place-category ${category}">${category}</span>
                <div style="display:flex; justify-content:space-between; align-items:center; width:100%; margin-top:4px;">
                  <h3 class="place-name" style="margin:0">${item.place_name}</h3>
                  <button class="place-audio-btn" data-name="${item.place_name}" style="background:transparent; border:none; color:var(--teal); cursor:pointer; font-size:1.15rem; display:inline-flex; align-items:center; justify-content:center; transition:color 0.2s;" title="Listen to Place Audio Guide">
                    <i class="fa-solid fa-volume-high"></i>
                  </button>
                </div>
                <div class="place-rating">${renderStars(placeDetail.rating || 0)} <span>${(placeDetail.rating || 0).toFixed(1)}</span></div>
              </div>
              <div class="place-body">
                <p style="font-size:0.85rem;font-weight:600;color:var(--teal)">
                  <i class="fa-regular fa-clock"></i> ${item.time_start} - ${item.time_end}
                </p>
                <div class="place-meta" style="margin-top:0.25rem;margin-bottom:0.5rem;">
                  <span class="place-meta-item" style="color:#6B7280;">
                    <i class="fa-solid fa-location-dot"></i> ${placeDetail.address_hint || plan.city + ' Area'}
                  </span>
                </div>
                <p class="place-description">${item.activity || placeDetail.description || ''}</p>
                ${placeDetail.entry_fee ? `
                  <div class="place-meta" style="margin-top:0.5rem">
                    <span class="place-meta-item">
                      <i class="fa-regular fa-ticket"></i> ${placeDetail.entry_fee}
                    </span>
                  </div>
                ` : ''}
              </div>
            </div>
        `;

        // Explictly style the transportation option
        if (item.transport_to_next && item.transport_to_next !== 'none') {
          const isWalk = item.transport_to_next.toLowerCase().includes('walk');
          placeHtml += `
            <div class="route-connector ${isWalk ? 'walk' : ''}" style="margin: 0.5rem 0 0.5rem 1.5rem; display:flex; align-items:center;">
              <span style="background:${isWalk ? 'var(--bg-sand)' : 'rgba(13, 148, 136, 0.1)'}; padding: 6px 12px; border-radius: 20px; font-size: 0.85rem; color: var(--ink-navy); border: 1px solid ${isWalk ? 'transparent' : 'var(--teal)'}; box-shadow: var(--shadow-sm); display: inline-flex; align-items: center; gap: 8px;">
                <i class="fa-solid fa-${getTransportIcon(item.transport_to_next)}"></i>
                Take ${item.transport_to_next} (${item.transport_duration_mins || '?'} min) ${item.transport_cost > 0 ? `→ $${item.transport_cost}` : ''}
              </span>
            </div>
          `;
        } else {
          placeHtml += `</div>`; // Close container if no transport
        }

        return placeHtml;
      }).join('');

      return `
        <div class="timeline-day">
          <div style="display:flex; justify-content:space-between; align-items:flex-start; margin-bottom: 1rem;">
            <div>
              <h3>Day ${day.day_number}</h3>
              <p style="color:#6B7280;font-size:0.9rem">${day.theme || ''}</p>
            </div>
            <div style="display:flex; gap: 8px;">
              <button class="day-audio-btn" data-day="${day.day_number}" style="background:linear-gradient(135deg, var(--coral), #C9644C); color:white; padding:8px 16px; border:none; border-radius:var(--radius); font-size:0.85rem; font-weight:600; box-shadow:var(--shadow-sm); transition:all 0.2s; display:inline-flex; align-items:center; gap:8px; cursor:pointer;" title="Listen to Full Day Guide">
                <i class="fa-solid fa-volume-high"></i> Listen Guide
              </button>
              <a href="${mapsUrl}" target="_blank" style="background:var(--teal); color:white; padding:8px 16px; border-radius:var(--radius); text-decoration:none; font-size:0.85rem; font-weight:600; box-shadow:var(--shadow-sm); transition:all 0.2s; display:inline-flex; align-items:center; gap:8px;">
                <i class="fa-solid fa-map-location-dot"></i> Start Tour
              </a>
            </div>
          </div>
          <div class="timeline-items">
            ${itemsHtml}
          </div>
        </div>
      `;
    }).join('');

    elements.timelineContainer.innerHTML = html;
  }

  function getTransportIcon(mode) {
    const icons = {
      'walk': 'person-walking',
      'walking': 'person-walking',
      'metro': 'train-subway',
      'subway': 'train-subway',
      'bus': 'bus',
      'taxi': 'car',
      'tuk-tuk': 'rickshaw',
      'auto-rickshaw': 'rickshaw',
      'tuk': 'rickshaw'
    };
    return icons[mode?.toLowerCase()] || 'arrow-right';
  }

  function initMap(places, hotels, city) {
    if (state.mapInstance) {
      state.mapInstance.remove();
      state.mapInstance = null;
    }

    const defaultCenter = [20, 0];
    state.mapInstance = L.map('map').setView(defaultCenter, 3);

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors'
    }).addTo(state.mapInstance);

    if (!city) return;

    fetch(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(city)}&format=json&limit=1`, {
      headers: { 'User-Agent': 'AI-Travel-Planner/1.0' }
    })
      .then(res => res.json())
      .then(data => {
        if (data && data[0]) {
          const lat = parseFloat(data[0].lat);
          const lon = parseFloat(data[0].lon);
          state.mapInstance.setView([lat, lon], 13);

          const placesWithCoords = places.filter(p => p.lat && p.lon);
          if (placesWithCoords.length > 0) {
            const bounds = L.latLngBounds(placesWithCoords.map(p => [p.lat, p.lon]));
            state.mapInstance.fitBounds(bounds, { padding: [50, 50] });
          }
        }
      })
      .catch(err => console.error('Geocoding error:', err));

    state.markers = [];
    state.hotelMarkers = [];

    if (state.layers.places) {
      addPlaceMarkers(places);
    }

    if (state.layers.hotels) {
      addHotelMarkers(hotels);
    }

    if (state.layers.route) {
      drawRoute(places);
    }
  }

  function addPlaceMarkers(places) {
    places.forEach(place => {
      if (!place.lat || !place.lon) return;

      const category = place.category || 'default';
      const color = categoryColors[category] || categoryColors.default;

      const icon = L.divIcon({
        html: `<div style="background:${color};width:24px;height:24px;border-radius:50%;border:3px solid white;box-shadow:0 2px 5px rgba(0,0,0,0.3)"></div>`,
        className: 'custom-marker',
        iconSize: [24, 24],
        iconAnchor: [12, 12],
        popupAnchor: [0, -12]
      });

      const marker = L.marker([place.lat, place.lon], { icon });

      const popupContent = `
        <div style="min-width:200px">
          <h3 style="margin-bottom:0.5rem;color:#1A1A2E">${place.name}</h3>
          <span style="display:inline-block;padding:0.2rem 0.5rem;border-radius:10px;font-size:0.7rem;background:${color}20;color:${color};margin-bottom:0.5rem">${category}</span>
          <p style="font-size:0.85rem;color:#6B7280;margin-top:0.5rem">${place.description || ''}</p>
          ${place.tips ? `<p style="font-size:0.8rem;color:#C9A84C;margin-top:0.5rem"><i class="fa-solid fa-lightbulb"></i> ${place.tips}</p>` : ''}
        </div>
      `;

      marker.bindPopup(popupContent);
      marker.addTo(state.mapInstance);
      state.markers.push(marker);
    });
  }

  function addHotelMarkers(hotels) {
    hotels.forEach(hotel => {
      if (!hotel.lat && !hotel.lon) {
        geocodeHotel(hotel);
        return;
      }

      if (hotel.lat && hotel.lon) {
        createHotelMarker(hotel);
      }
    });
  }

  function geocodeHotel(hotel) {
    if (!hotel.area) return;

    fetch(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(hotel.area + ', ' + state.currentCity)}&format=json&limit=1`, {
      headers: { 'User-Agent': 'AI-Travel-Planner/1.0' }
    })
      .then(res => res.json())
      .then(data => {
        if (data && data[0]) {
          hotel.lat = parseFloat(data[0].lat);
          hotel.lon = parseFloat(data[0].lon);
          createHotelMarker(hotel);
        }
      })
      .catch(err => console.error('Hotel geocoding error:', err));
  }

  function createHotelMarker(hotel) {
    const icon = L.divIcon({
      html: `<div style="background:#0D9488;width:24px;height:24px;border-radius:50%;border:3px solid white;box-shadow:0 2px 5px rgba(0,0,0,0.3)"></div>`,
      className: 'custom-marker',
      iconSize: [24, 24],
      iconAnchor: [12, 12],
      popupAnchor: [0, -12]
    });

    const marker = L.marker([hotel.lat, hotel.lon], { icon });

    const popupContent = `
      <div style="min-width:200px">
        <h3 style="margin-bottom:0.5rem;color:#1A1A2E">${hotel.name}</h3>
        <p style="font-size:0.85rem;color:#6B7280">${hotel.area || ''}</p>
        <p style="font-size:1.1rem;font-weight:700;color:#0D9488;margin-top:0.5rem">$${hotel.price_per_night_usd}<span style="font-size:0.75rem;color:#6B7280">/night</span></p>
        ${hotel.stars ? `<div style="margin-top:0.25rem;color:#C9A84C">${renderStars(hotel.stars)}</div>` : ''}
      </div>
    `;

    marker.bindPopup(popupContent);
    marker.addTo(state.mapInstance);
    state.hotelMarkers.push(marker);
  }

  function drawRoute(places) {
    if (state.routeLayer) {
      state.mapInstance.removeLayer(state.routeLayer);
      state.routeLayer = null;
    }

    const coords = places.filter(p => p.lat && p.lon).map(p => ({ lat: p.lat, lon: p.lon }));
    if (coords.length < 2) return;

    const coordString = coords.map(c => `${c.lon},${c.lat}`).join(';');
    const url = `https://router.project-osrm.org/route/v1/driving/${coordString}?overview=full&geometries=geojson`;

    fetch(url)
      .then(res => res.json())
      .then(data => {
        if (data.routes && data.routes[0]) {
          const route = data.routes[0];
          const geojson = route.geometry;

          state.routeLayer = L.geoJSON(geojson, {
            style: {
              color: '#C9A84C',
              weight: 4,
              opacity: 0.8
            }
          }).addTo(state.mapInstance);

          const distanceKm = (route.distance / 1000).toFixed(1);
          const durationMins = Math.round(route.duration / 60);

          elements.routeInfo.innerHTML = `
            <div style="display:flex;gap:2rem;flex-wrap:wrap">
              <div>
                <strong>Total Distance:</strong> ${distanceKm} km
              </div>
              <div>
                <strong>Est. Duration:</strong> ${durationMins} mins
              </div>
              <div>
                <strong>Stops:</strong> ${coords.length} places
              </div>
            </div>
          `;
        }
      })
      .catch(err => {
        console.error('Route drawing error:', err);
        elements.routeInfo.innerHTML = '<p style="color:#E07A5F">Route unavailable</p>';
      });
  }

  function setMapLayer(layer) {
    state.layers[layer] = !state.layers[layer];

    document.querySelectorAll('.layer-btn').forEach(btn => {
      btn.classList.toggle('active', state.layers[btn.dataset.layer]);
    });

    state.markers.forEach(marker => {
      if (state.layers.places) {
        if (!state.mapInstance.hasLayer(marker)) {
          marker.addTo(state.mapInstance);
        }
      } else {
        state.mapInstance.removeLayer(marker);
      }
    });

    state.hotelMarkers.forEach(marker => {
      if (state.layers.hotels) {
        if (!state.mapInstance.hasLayer(marker)) {
          marker.addTo(state.mapInstance);
        }
      } else {
        state.mapInstance.removeLayer(marker);
      }
    });

    if (state.layers.route) {
      if (state.currentPlan?.places) {
        drawRoute(state.currentPlan.places);
      }
    } else {
      if (state.routeLayer) {
        state.mapInstance.removeLayer(state.routeLayer);
        state.routeLayer = null;
      }
      elements.routeInfo.innerHTML = '';
    }
  }

  // Deprecated tab-rendering functions removed in favor of renderInteractiveTimeline()

  function toggleChat() {
    const isVisible = elements.chatPanel.classList.contains('visible');
    elements.chatPanel.classList.toggle('visible');
    elements.chatOverlay.classList.toggle('visible');

    if (!isVisible) {
      elements.chatCity.textContent = state.currentCity || '';
      loadChatHistory();
    }
  }

  function loadChatHistory() {
    if (!state.currentTripId) {
      elements.chatMessages.innerHTML = '<div class="message assistant">Hello! I\'m your travel guide for this city. Ask me anything about local food, safety, visa requirements, or any other questions!</div>';
      return;
    }

    fetch(`${API_BASE}/chat/${state.currentTripId}`)
      .then(res => res.json())
      .then(data => {
        elements.chatMessages.innerHTML = '';

        if (!data.history || !data.history.length) {
          elements.chatMessages.innerHTML = '<div class="message assistant">Hello! I\'m your travel guide for this city. Ask me anything!</div>';
          return;
        }

        data.history.forEach(msg => {
          appendMessage(msg.role, msg.message);
        });
      })
      .catch(err => {
        console.error('Chat history error:', err);
        elements.chatMessages.innerHTML = '<div class="message assistant">Hello! I\'m your travel guide. Ask me anything!</div>';
      });
  }

  function appendMessage(role, content) {
    const div = document.createElement('div');
    div.className = `message ${role}`;
    div.textContent = content;
    elements.chatMessages.appendChild(div);
    elements.chatMessages.scrollTop = elements.chatMessages.scrollHeight;
  }

  function appendTypingMessage() {
    const div = document.createElement('div');
    div.className = 'message assistant typing';
    div.innerHTML = '<div class="typing-dots"><span></span><span></span><span></span></div>';
    elements.chatMessages.appendChild(div);
    elements.chatMessages.scrollTop = elements.chatMessages.scrollHeight;
    return div;
  }

  function sendChat() {
    const message = elements.chatInput.value.trim();
    if (!message) return;

    if (!state.currentCity) {
      showToast('Please enter a city first', 'error');
      return;
    }

    elements.chatInput.value = '';
    appendMessage('user', message);

    const typingMsg = appendTypingMessage();

    fetch(`${API_BASE}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        city: state.currentCity,
        message: message,
        trip_id: state.currentTripId
      })
    })
      .then(res => {
        if (!res.ok) {
          return res.json().then(err => { throw new Error(err.error || 'Failed to get response'); });
        }
        return res.json();
      })
      .then(data => {
        typingMsg.remove();
        appendMessage('assistant', data.response);
      })
      .catch(err => {
        typingMsg.remove();
        const displayMsg = err.hint || err.message || 'An error occurred';
        showToast(displayMsg, 'error');
        appendMessage('assistant', 'Sorry, I couldn\'t get a response. Please try again.');
      });
  }

  function loadTrips() {
    elements.myTripsSection.classList.remove('hidden');
    elements.resultsSection.classList.remove('visible');
    elements.heroSection.classList.add('hidden');

    authFetch(`${API_BASE}/trips`)
      .then(res => {
        if (!res.ok) throw new Error('Failed to load trips');
        return res.json();
      })
      .then(data => {
        if (!data.trips || !data.trips.length) {
          elements.tripsGrid.innerHTML = '<div class="empty-state"><i class="fa-solid fa-bookmark"></i><p>No saved trips yet</p></div>';
          return;
        }

        elements.tripsGrid.innerHTML = data.trips.map(trip => {
          const date = new Date(trip.created_at).toLocaleDateString();
          return `
            <div class="trip-card" data-id="${trip.id}" data-city="${trip.city}">
              <button class="trip-card-delete" data-id="${trip.id}">
                <i class="fa-solid fa-trash"></i>
              </button>
              <h3 class="trip-card-city">${trip.city}</h3>
              <div class="trip-card-meta">
                <span><i class="fa-solid fa-calendar"></i> ${trip.days} days</span>
                <span><i class="fa-solid fa-users"></i> ${trip.travelers}</span>
                <span><i class="fa-solid fa-wallet"></i> ${trip.preferences || 'general'}</span>
              </div>
              <div class="trip-card-date">Created ${date}</div>
            </div>
          `;
        }).join('');
      })
      .catch(err => {
        console.error('Load trips error:', err);
        showToast('Failed to load trips', 'error');
      });
  }

  function deleteTrip(tripId) {
    if (!confirm('Delete this trip?')) return;

    authFetch(`${API_BASE}/trips/${tripId}`, { method: 'DELETE' })
      .then(res => {
        if (!res.ok) throw new Error('Failed to delete');
        return res.json();
      })
      .then(() => {
        loadTrips();
        showToast('Trip deleted', 'success');
      })
      .catch(err => {
        showToast('Failed to delete trip', 'error');
      });
  }

  function showPlanSection() {
    elements.myTripsSection.classList.add('hidden');
    elements.heroSection.classList.remove('hidden');
    elements.resultsSection.classList.remove('visible');
    elements.submitBtn.disabled = false;
    state.currentPlan = null;
    state.currentTripId = null;
    state.currentCity = '';
  }

  // --- Auth Handlers ---
  function handleAuth(url, body) {
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
    .then(res => {
      if (!res.ok) return res.json().then(e => { throw new Error(e.error); });
      return res.json();
    })
    .then(data => {
      localStorage.setItem('wanderai_token', data.token);
      localStorage.setItem('wanderai_username', data.username);
      checkAuth();
      showToast('Welcome!', 'success');
    })
    .catch(err => showToast(err.message, 'error'));
  }

  function checkAuth() {
    const token = localStorage.getItem('wanderai_token');
    const username = localStorage.getItem('wanderai_username');
    if (token) {
      elements.authOverlay.classList.remove('visible');
      elements.appContent.classList.remove('hidden');
      elements.userMenu.classList.remove('hidden');
      elements.authUsernameDisplay.textContent = username;
      // Boot maps once content is visible
      if (state.mapInstance) state.mapInstance.invalidateSize();
    } else {
      elements.authOverlay.classList.add('visible');
      elements.appContent.classList.add('hidden');
      elements.userMenu.classList.add('hidden');
    }
  }

  function init() {
    checkAuth();
    
    // Auth Listeners
    elements.loginForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const username = elements.loginForm.querySelector('#login-username').value.trim();
      const password = elements.loginForm.querySelector('#login-password').value.trim();
      
      if (!username || !password) {
        showToast('Username and password are required', 'error');
        return;
      }

      handleAuth(`${API_BASE}/auth/login`, { username, password });
    });

    elements.signupForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const username = elements.signupForm.querySelector('#signup-username').value.trim();
      const password = elements.signupForm.querySelector('#signup-password').value.trim();
      
      if (!username || !password) {
        showToast('Username and password are required', 'error');
        return;
      }

      handleAuth(`${API_BASE}/auth/register`, { username, password });
    });

    const handleGuestLogin = () => {
      const randomId = Math.floor(100000 + Math.random() * 900000);
      const username = `guest_${randomId}`;
      const password = `pass_${randomId}`;
      
      showToast('Creating guest session...', 'success');
      handleAuth(`${API_BASE}/auth/register`, { username, password });
    };

    document.querySelectorAll('.btn-guest-login').forEach(btn => {
      btn.addEventListener('click', handleGuestLogin);
    });

    elements.navLogout.addEventListener('click', (e) => {
      e.preventDefault();
      localStorage.removeItem('wanderai_token');
      localStorage.removeItem('wanderai_username');
      checkAuth();
    });

    elements.authTabs.forEach(tab => {
      tab.addEventListener('click', () => {
        elements.authTabs.forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        const target = tab.getAttribute('data-tab');
        if (target === 'login') {
          elements.loginForm.classList.add('visible');
          elements.signupForm.classList.remove('visible');
        } else {
          elements.loginForm.classList.remove('visible');
          elements.signupForm.classList.add('visible');
        }
      });
    });

    elements.tripForm.addEventListener('submit', (e) => {
      e.preventDefault();
      generatePlan();
    });

    document.querySelectorAll('.layer-btn').forEach(btn => {
      btn.addEventListener('click', () => setMapLayer(btn.dataset.layer));
    });

    document.querySelectorAll('.nav-link[data-section]').forEach(link => {
      link.addEventListener('click', (e) => {
        e.preventDefault();
        const section = link.dataset.section;
        document.querySelectorAll('.nav-link').forEach(l => l.classList.remove('active'));
        link.classList.add('active');

        if (section === 'plan') {
          showPlanSection();
        } else if (section === 'trips') {
          loadTrips();
        }
      });
    });

    document.getElementById('nav-ask-ai').addEventListener('click', (e) => {
      e.preventDefault();
      if (!state.currentCity && !state.currentTripId) {
        showToast('Please plan a trip first', 'error');
        return;
      }
      toggleChat();
    });

    document.getElementById('chat-close').addEventListener('click', toggleChat);
    elements.chatOverlay.addEventListener('click', toggleChat);

    document.getElementById('chat-send').addEventListener('click', sendChat);
    elements.chatInput.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') sendChat();
    });

    document.querySelectorAll('.suggestion-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        elements.chatInput.value = btn.dataset.question;
        sendChat();
      });
    });

    elements.timelineContainer.addEventListener('click', (e) => {
      const dayAudioBtn = e.target.closest('.day-audio-btn');
      const placeAudioBtn = e.target.closest('.place-audio-btn');

      if (dayAudioBtn) {
        const dayNum = parseInt(dayAudioBtn.dataset.day);
        const day = state.currentPlan.schedule.days.find(d => d.day_number === dayNum);
        if (day) {
          let text = `Here is your itinerary for Day ${day.day_number}, themed around ${day.theme}. ${day.morning_note || ''}. `;
          day.items.forEach(item => {
            text += `From ${item.time_start} to ${item.time_end}, you will visit ${item.place_name} to ${item.activity}. `;
            if (item.transport_to_next && item.transport_to_next !== 'none') {
              text += `Then take ${item.transport_to_next} for ${item.transport_duration_mins || ''} minutes. `;
            }
          });
          if (day.evening_suggestion) {
            text += `For the evening, we suggest: ${day.evening_suggestion}. `;
          }
          text += `Have an amazing day!`;
          speechController.speak(text, dayAudioBtn);
        }
      } else if (placeAudioBtn) {
        const placeName = placeAudioBtn.dataset.name;
        if (speechController.isPlaying && speechController.currentBtn === placeAudioBtn) {
          speechController.stop();
          return;
        }

        const icon = placeAudioBtn.querySelector('i');
        const originalClass = icon ? icon.className : 'fa-solid fa-volume-high';
        if (icon) icon.className = 'fa-solid fa-spinner fa-spin';
        placeAudioBtn.style.pointerEvents = 'none';

        fetch(`${API_BASE}/place-history?place=${encodeURIComponent(placeName)}&city=${encodeURIComponent(state.currentCity || '')}`)
          .then(res => {
            if (!res.ok) throw new Error();
            return res.json();
          })
          .then(data => {
            if (icon) icon.className = originalClass;
            placeAudioBtn.style.pointerEvents = 'auto';
            
            const place = state.currentPlan && state.currentPlan.places 
              ? state.currentPlan.places.find(p => p.name === placeName) 
              : null;
            const historyText = data.history || (place ? `${place.name}. ${place.description}. ${place.tips || ''}` : `${placeName}.`);
            speechController.speak(historyText, placeAudioBtn);
          })
          .catch(() => {
            if (icon) icon.className = originalClass;
            placeAudioBtn.style.pointerEvents = 'auto';
            
            const place = state.currentPlan && state.currentPlan.places 
              ? state.currentPlan.places.find(p => p.name === placeName) 
              : null;
            const fallbackText = place 
              ? `${place.name}. ${place.description}. Insider tip: ${place.tips || 'Enjoy your visit.'}`
              : `${placeName}. Discover and enjoy this wonderful place.`;
            speechController.speak(fallbackText, placeAudioBtn);
          });
      }
    });

    elements.tripsGrid.addEventListener('click', (e) => {
      const card = e.target.closest('.trip-card');
      const deleteBtn = e.target.closest('.trip-card-delete');

      if (deleteBtn) {
        e.stopPropagation();
        deleteTrip(deleteBtn.dataset.id);
        return;
      }

      if (card) {
        state.currentTripId = parseInt(card.dataset.id);
        state.currentCity = card.dataset.city;
        state.currentCity = state.currentCity;

        elements.myTripsSection.classList.add('hidden');
        elements.heroSection.classList.add('hidden');
        elements.resultsSection.classList.add('visible');

        // Needs to fetch the full JSON of the plan now because renderInteractiveTimeline expects it
        // The API returns just places for /places, which breaks the timeline. We will skip loading old trips visually in this UI overhaul sprint, or mock it.
        fetch(`${API_BASE}/places?city=${encodeURIComponent(state.currentCity)}&days=3`)
          .then(res => res.json())
          .then(data => {
            state.currentPlan = { places: data.places, city: state.currentCity, schedule: {days: []}, hotels: [] };
            renderInteractiveTimeline(state.currentPlan);
            initMap(data.places || [], [], state.currentCity);
          })
          .catch(err => console.error('Reload error:', err));
      }
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
