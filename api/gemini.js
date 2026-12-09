// Vercel Serverless Function for Gemini API
//
// BYOK (bring your own key) is ENFORCED. The caller must supply their own
// Gemini API key on every request. This function never falls back to a
// server-side GEMINI_API_KEY, so it cannot be used to spend the operator's
// quota. Do not reintroduce a server-side key fallback here.

import { GoogleGenerativeAI } from '@google/generative-ai';

// gemini-2.5-flash and gemini-2.5-pro both reached their shutdown date on
// 1 December 2026 and are now silently auto-routed by Google. Pinned to a
// current-generation model that is available on Google's free tier, which
// matters because SermonDive is BYOK and most users bring a free-tier key.
// gemini-4-hydrogen was tried first but its free tier allows only 20 requests
// per day, so one study could use a key's whole allowance.
const MODEL_NAME = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

// CORS headers for the response
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

export default async function handler(req, res) {
  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    res.status(200).setHeader('Access-Control-Allow-Origin', '*')
      .setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
      .setHeader('Access-Control-Allow-Headers', 'Content-Type')
      .end();
    return;
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { action, payload } = req.body;

    // BYOK is mandatory. There is deliberately NO server-side key fallback:
    // this endpoint must never be able to spend the operator's Gemini quota.
    // Every request has to carry the caller's own key.
    const requestApiKey = (req.body.apiKey || '').trim();

    if (!requestApiKey) {
      return res.status(401).json({
        error: 'An API key is required. SermonDive uses your own Gemini API key \u2014 please enter one to generate a study.',
        code: 'API_KEY_REQUIRED'
      });
    }

    // No key-format check here on purpose. Google does not document a stable
    // prefix, and auth keys (the default for keys created from 28 May 2026)
    // do not use the old "AIza" prefix. Rejecting on shape would lock out
    // valid current keys. Requiring a key is what enforces BYOK; validating
    // its format adds no protection, and Gemini rejects bad keys itself.

    if (!action || !payload) {
      return res.status(400).json({ error: 'Missing action or payload' });
    }

    const genAI = new GoogleGenerativeAI(requestApiKey);

    const model = genAI.getGenerativeModel({
      model: MODEL_NAME,
      generationConfig: {
        maxOutputTokens: payload.maxOutputTokens || 8192,
        temperature: payload.temperature || 0.7,
        ...(payload.responseMimeType && { responseMimeType: payload.responseMimeType }),
        ...(payload.responseSchema && { responseSchema: payload.responseSchema }),
      }
    });

    const result = await generateWithRetry(model, {
      systemInstruction: payload.systemInstruction,
      generationConfig: model.generationConfig,
      contents: payload.contents
    });

    const responseText = result.response.text();

    Object.entries(corsHeaders).forEach(([key, value]) => {
      res.setHeader(key, value);
    });

    return res.status(200).json({
      success: true,
      text: responseText
    });

  } catch (error) {
    console.error('Gemini API Fatal Error:', {
      message: error.message,
      stack: error.stack,
      cause: error.cause,
      details: error
    });

    // Attempt to extract useful status
    const status = extractStatus(error) || 500;

    // Ensure CORS headers are present even on error
    Object.entries(corsHeaders).forEach(([key, value]) => {
      res.setHeader(key, value);
    });

    return res.status(status).json({
      error: error.message || 'Internal server error',
      status: status,
      code: isDailyQuotaError(error)
        ? 'DAILY_QUOTA'
        : /RECITATION/.test(error.message || '') ? 'RECITATION_BLOCKED' : undefined,
      details: process.env.NODE_ENV === 'development' ? error.stack : undefined
    });
  }
}

function extractStatus(err) {
  if (!err) return undefined;
  if (typeof err.status === 'number') return err.status;
  if (err.response?.status) return err.response.status;
  const message = err.message || '';
  const match = message.match(/[(d{3})]/);
  if (match) return Number(match[1]);
  return undefined;
}

function isDailyQuotaError(err) {
  return extractStatus(err) === 429 && /PerDay|per day/i.test(err?.message || '');
}

async function generateWithRetry(model, request, maxAttempts = 3, initialDelay = 800) {
  let attempt = 0;
  let delay = initialDelay;
  while (attempt < maxAttempts) {
    try {
      return await model.generateContent(request);
    } catch (err) {
      const status = extractStatus(err);
      const retriable = (status === 429 && !isDailyQuotaError(err)) || status === 503;
      attempt += 1;
      if (!retriable || attempt >= maxAttempts) throw err;
      await new Promise((resolve) => setTimeout(resolve, delay));
      delay *= 2;
    }
  }
}
