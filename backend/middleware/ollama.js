const Groq = require('groq-sdk');

// ---------------------------------------------------------------------------
// Groq Cloud API — drop-in replacement for the old Ollama middleware.
// Same exported names so server.js requires zero changes.
//
// Get a FREE key at: https://console.groq.com
// Set it in .env as:  GROQ_API_KEY=gsk_...
// ---------------------------------------------------------------------------

const GROQ_MODEL = process.env.GROQ_MODEL || 'llama-3.3-70b-versatile';

// Re-exported so any existing destructured imports still work
const OLLAMA_MODEL = GROQ_MODEL;
const OLLAMA_URL   = 'https://api.groq.com';

// Lazy-initialise the client so we only throw when a request is made
let _client = null;
function getClient() {
  if (!_client) {
    if (!process.env.GROQ_API_KEY) {
      throw new Error(
        'GROQ_API_KEY is not set. Get a free key at https://console.groq.com and add it to your .env file.'
      );
    }
    _client = new Groq({ apiKey: process.env.GROQ_API_KEY });
  }
  return _client;
}

// ---------------------------------------------------------------------------
// Core helper
// ---------------------------------------------------------------------------
async function callGroq(prompt, systemPrompt = 'You are a helpful travel assistant.', temperature = 0.7, forceJSON = false) {
  const client = getClient();
  const options = {
    model: GROQ_MODEL,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user',   content: prompt }
    ],
    temperature,
    max_tokens: 4096
  };

  if (forceJSON) {
    options.response_format = { type: 'json_object' };
  }

  const chatCompletion = await client.chat.completions.create(options);
  return chatCompletion.choices[0]?.message?.content || '';
}

// ---------------------------------------------------------------------------
// Public API — identical signatures to the old Ollama helpers
// ---------------------------------------------------------------------------
function callOllama(prompt, systemPrompt, temperature) {
  return callGroq(prompt, systemPrompt, temperature);
}

function tryToCloseJSON(str) {
  let stack = [];
  let inString = false;
  let escaped = false;
  
  for (let i = 0; i < str.length; i++) {
    const char = str[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === '\\') {
      escaped = true;
      continue;
    }
    if (char === '"') {
      inString = !inString;
      continue;
    }
    if (!inString) {
      if (char === '{' || char === '[') stack.push(char === '{' ? '}' : ']');
      else if (char === '}' || char === ']') {
        if (stack.length > 0 && stack[stack.length - 1] === char) stack.pop();
      }
    }
  }

  let healed = str;
  if (inString) healed += '"';
  while (stack.length > 0) {
    healed += stack.pop();
  }
  return healed;
}

function callOllamaJSON(prompt, systemPrompt) {
  return callGroq(prompt, systemPrompt, 0.3, true).then((text) => {
    let rawText = text.trim();
    let cleaned = rawText;

    // 1. Strip markdown code fences
    const fenceMatch = cleaned.match(/^```(?:json)?\s*([\s\S]*?)```$/);
    if (fenceMatch) {
      cleaned = fenceMatch[1].trim();
    }

    // 2. Extract JSON block
    const jsonStart = cleaned.indexOf('{');
    const arrayStart = cleaned.indexOf('[');
    let startIdx = -1;

    if (jsonStart !== -1 && (arrayStart === -1 || jsonStart < arrayStart)) {
      startIdx = jsonStart;
    } else if (arrayStart !== -1) {
      startIdx = arrayStart;
    }

    if (startIdx !== -1) {
      cleaned = cleaned.substring(startIdx);
      // If we don't have a closing bracket, it's truncated
      if (!cleaned.includes('}') && !cleaned.includes(']')) {
         cleaned = tryToCloseJSON(cleaned);
      } else {
         // Truncated mid-object?
         const lastBrace = cleaned.lastIndexOf('}');
         const lastBracket = cleaned.lastIndexOf(']');
         const lastEnd = Math.max(lastBrace, lastBracket);
         if (lastEnd !== -1) {
           cleaned = cleaned.substring(0, lastEnd + 1);
         }
      }
    }

    // 3. Syntax Doctor
    // Fix missing quotes for keys
    cleaned = cleaned.replace(/([{,]\s*)(\w+)(\s*:)/g, '$1"$2"$3');
    // Fix missing quotes for string values that look like times or dates
    cleaned = cleaned.replace(/:\s*(\d{1,2}:\d{2})(?=\s*[,}\]])/g, ': "$1"');
    // Fix trailing commas
    cleaned = cleaned.replace(/,\s*([}\]])/g, '$1');

    try {
      return JSON.parse(cleaned);
    } catch (e) {
      // 4. Emergency Healing
      const healed = tryToCloseJSON(cleaned);
      try {
        return JSON.parse(healed);
      } catch (e2) {
        throw new Error(`JSON Doctor failed. Truncation too severe. Raw snippet: ${rawText.substring(0, 200)}`);
      }
    }
  });
}

function checkOllamaHealth() {
  // No local daemon to ping — just verify the key exists
  return new Promise((resolve) => {
    if (!process.env.GROQ_API_KEY) {
      return resolve({
        healthy: false,
        error: 'GROQ_API_KEY is not set. Get a free key at https://console.groq.com and add it to your .env file.',
        needsOllama: false,
        provider: 'groq'
      });
    }
    resolve({
      healthy:      true,
      models:       [GROQ_MODEL],
      modelNames:   [GROQ_MODEL],
      defaultModel: GROQ_MODEL,
      needsModel:   false,
      provider:     'groq'
    });
  });
}

module.exports = {
  callOllama,
  callOllamaJSON,
  checkOllamaHealth,
  OLLAMA_MODEL,
  OLLAMA_URL
};
