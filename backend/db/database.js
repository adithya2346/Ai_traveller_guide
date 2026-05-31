const initSqlJs = require('sql.js');
const fs = require('fs');
const path = require('path');

const dbPath = path.join(__dirname, 'travel_planner.db');

let db = null;

async function initDB() {
  const SQL = await initSqlJs();

  if (fs.existsSync(dbPath)) {
    const fileBuffer = fs.readFileSync(dbPath);
    db = new SQL.Database(fileBuffer);
  } else {
    db = new SQL.Database();
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS trips (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      city TEXT NOT NULL,
      city_lat REAL,
      city_lon REAL,
      days INTEGER NOT NULL,
      travelers INTEGER NOT NULL,
      preferences TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);
  
  // Safely add user_id to existing trips tables for backwards compatibility
  try {
    db.run("ALTER TABLE trips ADD COLUMN user_id INTEGER REFERENCES users(id) ON DELETE CASCADE;");
  } catch(e) {
    // Column likely already exists
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS places (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trip_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      category TEXT,
      description TEXT,
      lat REAL,
      lon REAL,
      visit_duration_mins INTEGER,
      rating REAL,
      address TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (trip_id) REFERENCES trips(id) ON DELETE CASCADE
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS hotels (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trip_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      address TEXT,
      lat REAL,
      lon REAL,
      price_range TEXT,
      rating REAL,
      amenities TEXT,
      booking_url TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (trip_id) REFERENCES trips(id) ON DELETE CASCADE
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trip_id INTEGER NOT NULL,
      day_number INTEGER NOT NULL,
      place_id INTEGER,
      start_time TEXT,
      end_time TEXT,
      activity TEXT,
      transport_from TEXT,
      transport_duration_mins INTEGER,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (trip_id) REFERENCES trips(id) ON DELETE CASCADE,
      FOREIGN KEY (place_id) REFERENCES places(id) ON DELETE SET NULL
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS chat_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trip_id INTEGER NOT NULL,
      role TEXT CHECK(role IN ('user', 'assistant')) NOT NULL,
      message TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (trip_id) REFERENCES trips(id) ON DELETE CASCADE
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS places_cache (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      city_normalized TEXT NOT NULL,
      cache_key TEXT UNIQUE NOT NULL,
      data TEXT NOT NULL,
      expires_at DATETIME NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  try {
    db.run('CREATE INDEX IF NOT EXISTS idx_places_trip ON places(trip_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_hotels_trip ON hotels(trip_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_schedules_trip ON schedules(trip_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_chat_trip ON chat_history(trip_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_cache_key ON places_cache(cache_key)');
    db.run('CREATE INDEX IF NOT EXISTS idx_cache_expires ON places_cache(expires_at)');
  } catch (e) {
  }

  saveDB();
  return db;
}

function saveDB() {
  if (db) {
    const data = db.export();
    const buffer = Buffer.from(data);
    fs.writeFileSync(dbPath, buffer);
  }
}

function run(sql, params = []) {
  try {
    db.run(sql, params);
    const result = db.exec("SELECT last_insert_rowid()");
    const lastId = result.length > 0 && result[0].values.length > 0 ? result[0].values[0][0] : 0;
    saveDB();
    return { lastInsertRowid: lastId };
  } catch (e) {
    console.error('DB run error:', e.message);
    return { lastInsertRowid: 0 };
  }
}

function get(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  if (stmt.step()) {
    const row = stmt.getAsObject();
    stmt.free();
    return row;
  }
  stmt.free();
  return null;
}

function all(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const results = [];
  while (stmt.step()) {
    results.push(stmt.getAsObject());
  }
  stmt.free();
  return results;
}

module.exports = {
  initDB,
  run,
  get,
  all,
  saveDB
};
