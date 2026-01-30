const express = require('express');
const rateLimit = require('express-rate-limit');
require('dotenv').config();
const pool = require('../config/database');
const { authenticate, requireStudent } = require('../middleware/auth');
const router = express.Router();

const aiRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: 'Too many AI chat requests. Please wait a few minutes before trying again.',
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => {

    const message = req.body?.message || '';
    const lowerText = message.toLowerCase();
    const emergencyKeywords = ['suicide', 'suicidal', 'kill myself', 'end my life', 'want to die'];
    return emergencyKeywords.some(keyword => lowerText.includes(keyword));
  }
});

const requestQueue = [];
let processingQueue = false;
const MAX_CONCURRENT_REQUESTS = 3;
let activeRequests = 0;

const responseCache = new Map();
const CACHE_TTL = 5 * 60 * 1000;

let geminiClients = [];
let gemmaModels = [];
let currentKeyIndex = 0;
let modelsInitialized = false;

async function listAvailableGeminiModels(apiKey) {
  try {
    const https = require('https');
    const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`;
    
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Model listing timeout')), 10000);
      
      https.get(url, (res) => {
        let data = '';
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => {
          clearTimeout(timeout);
          try {
            const response = JSON.parse(data);
            if (response.models) {
              const availableModels = response.models
                .filter(m => m.supportedGenerationMethods && m.supportedGenerationMethods.includes('generateContent'))
                .map(m => m.name.replace('models/', ''));
              resolve(availableModels);
            } else {
              resolve([]);
            }
          } catch (parseError) {
            reject(parseError);
          }
        });
      }).on('error', (err) => {
        clearTimeout(timeout);
        reject(err);
      });
    });
  } catch (error) {
    throw error;
  }
}

async function discoverAvailableGemmaModels() {
  if (geminiClients.length === 0) {
    console.warn('⚠️ No clients available to discover models');
    return;
  }
  
  try {
    console.log('🔍 Discovering available Gemma models...');
    const availableModels = await listAvailableGeminiModels(geminiClients[0].fullKey);

    const gemmaModelList = availableModels.filter(m => 
      m.toLowerCase().includes('gemma') && 
      !m.toLowerCase().includes('embedding')
    );
    
    if (gemmaModelList.length > 0) {
      gemmaModels = gemmaModelList;
      console.log(`✅ Found ${gemmaModels.length} Gemma models: ${gemmaModels.join(', ')}`);
      console.log(`✅ Total capacity per API key: ${gemmaModels.length * 14400} requests/day`);
    } else {

      console.warn('⚠️ No Gemma models found. Falling back to Gemini Flash models.');
      gemmaModels = availableModels.filter(m => 
        m.toLowerCase().includes('flash') && 
        !m.toLowerCase().includes('2.5') &&
        !m.toLowerCase().includes('tts') &&
        !m.toLowerCase().includes('native-audio')
      );
      
      if (gemmaModels.length === 0) {

        gemmaModels = availableModels.slice(0, 5);
        console.warn(`⚠️ Using first 5 available models: ${gemmaModels.join(', ')}`);
      } else {
        console.log(`✅ Using Gemini Flash models: ${gemmaModels.join(', ')}`);
      }
    }
    
    modelsInitialized = true;
    console.log(`✅ Multi-key system ready with ${geminiClients.length} active key(s) and ${gemmaModels.length} model(s)`);
  } catch (error) {
    console.error('❌ Failed to discover models:', error.message);

    gemmaModels = ['gemini-1.5-flash'];
    modelsInitialized = true;
    console.warn('⚠️ Using fallback model: gemini-1.5-flash');
  }
}

function initializeGeminiKeys() {
  const { GoogleGenerativeAI } = require('@google/generative-ai');

  const keys = [];
  const baseKey = process.env.GEMINI_API_KEY;
  if (baseKey && baseKey.trim() !== '') keys.push(baseKey);
  for (let i = 2; i <= 10; i++) {
    const k = process.env[`GEMINI_API_KEY_${i}`];
    if (k && k.trim() !== '') keys.push(k);
  }
  
  if (keys.length === 0) {
    console.warn('⚠️ No GEMINI_API_KEY found in environment variables');
    console.warn('⚠️ Set GEMINI_API_KEY, GEMINI_API_KEY_2, and GEMINI_API_KEY_3 for multi-key support');
    return;
  }
  
  console.log(`🔍 Found ${keys.length} Gemini API key(s)`);

  keys.forEach((key, index) => {
    try {
      const client = new GoogleGenerativeAI(key);
      geminiClients.push({
        client: client,
        key: key.substring(0, 10) + '...',
        fullKey: key,
        isActive: true,
        lastError: null,
        errorCount: 0,
        index: index
      });
      console.log(`✅ Gemini client ${index + 1} initialized with key: ${key.substring(0, 10)}...`);
    } catch (error) {
      console.error(`❌ Failed to initialize Gemini client ${index + 1}:`, error.message);
    }
  });
  
  if (geminiClients.length === 0) {
    console.error('❌ No Gemini clients initialized');
    return;
  }

  geminiClients.forEach(client => {
    client.currentModelIndex = 0;
    client.modelFailures = {};
  });

  discoverAvailableGemmaModels();
}

try {
  initializeGeminiKeys();
} catch (error) {
  console.error('❌ Gemini initialization error:', error.message);
  console.warn('⚠️ Gemini package not installed. Install with: npm install @google/generative-ai');
}

function getNextGeminiClient() {
  if (geminiClients.length === 0) return null;

  const activeClients = geminiClients.filter(c => c.isActive);
  
  if (activeClients.length === 0) {

    console.warn('⚠️ All API keys failed, resetting all keys');
    geminiClients.forEach(c => {
      c.isActive = true;
      c.errorCount = 0;
      c.currentModelIndex = 0;
      c.modelFailures = {};
    });
    return geminiClients[0];
  }

  const client = activeClients[currentKeyIndex % activeClients.length];
  currentKeyIndex = (currentKeyIndex + 1) % activeClients.length;
  
  return client;
}

function getNextGemmaModel(client) {

  if (!modelsInitialized || gemmaModels.length === 0) {

    return 'gemini-1.5-flash';
  }

  const maxAttempts = gemmaModels.length;
  
  for (let i = 0; i < maxAttempts; i++) {
    const modelIndex = (client.currentModelIndex + i) % gemmaModels.length;
    const modelName = gemmaModels[modelIndex];

    const failureTime = client.modelFailures[modelName];
    if (failureTime && Date.now() - failureTime < 5 * 60 * 1000) {
      continue;
    }

    client.currentModelIndex = (modelIndex + 1) % gemmaModels.length;
    return modelName;
  }

  client.modelFailures = {};
  client.currentModelIndex = 1;
  return gemmaModels[0];
}

function markModelFailed(client, modelName) {
  client.modelFailures[modelName] = Date.now();
  console.warn(`⚠️ Model ${modelName} failed for key ${client.index + 1}. Will skip for 5 minutes.`);
}

function markClientFailed(client, error) {
  const errorMessage = error.message || '';

  if (errorMessage.includes('429') || errorMessage.includes('quota') || errorMessage.includes('rate limit')) {
    client.isActive = false;
    client.lastError = errorMessage;
    client.errorCount++;
    console.warn(`⚠️ Key ${client.index + 1} (${client.key}) hit quota/rate limit. Disabling for 2 minutes.`);

    setTimeout(() => {
      client.isActive = true;
      client.errorCount = 0;
      console.log(`✅ Key ${client.index + 1} (${client.key}) re-enabled after cooldown.`);
    }, 2 * 60 * 1000);
  } else {

    client.errorCount++;
    if (client.errorCount >= 3) {
      client.isActive = false;
      console.warn(`⚠️ Key ${client.index + 1} (${client.key}) disabled after ${client.errorCount} errors.`);

      setTimeout(() => {
        client.isActive = true;
        client.errorCount = 0;
        console.log(`✅ Key ${client.index + 1} (${client.key}) re-enabled after cooldown.`);
      }, 30 * 1000);
    }
  }
}


const RISK_KEYWORDS = [
  'suicide', 'suicidal', 'kill myself', 'end my life', 'want to die',
  'self harm', 'cutting', 'hurting myself', 'harm myself',
  'no reason to live', 'better off dead', 'give up'
];

const detectRiskKeywords = (text) => {
  const lowerText = text.toLowerCase();
  return RISK_KEYWORDS.some(keyword => lowerText.includes(keyword));
};

async function retryWithBackoff(fn, maxRetries = 2, initialDelay = 500) {
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (attempt === maxRetries - 1) throw error;

      const errorMessage = error.message || '';
      if (errorMessage.includes('429') || errorMessage.includes('quota') || errorMessage.includes('rate limit')) {

        throw error;
      } else {

        const delay = initialDelay * Math.pow(2, attempt);
        console.log(`⚠️ Retry attempt ${attempt + 1}/${maxRetries} after ${delay}ms`);
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  }
}

async function callGeminiAPI(model, messageWithContext, chatHistory, timeoutMs = 20000) {
  return Promise.race([
    retryWithBackoff(async () => {
      const chat = chatHistory.length > 0 
        ? model.startChat({ history: chatHistory })
        : model.startChat();
      
      const result = await chat.sendMessage(messageWithContext, {
        generationConfig: {
          maxOutputTokens: 150,
          temperature: 0.7,
        }
      });
      
      return result.response.text();
    }, 1),
    new Promise((_, reject) => 
      setTimeout(() => reject(new Error('Gemini API timeout')), timeoutMs)
    )
  ]);
}

async function processQueue() {
  if (processingQueue || requestQueue.length === 0 || activeRequests >= MAX_CONCURRENT_REQUESTS) {
    return;
  }
  
  processingQueue = true;
  
  while (requestQueue.length > 0 && activeRequests < MAX_CONCURRENT_REQUESTS) {
    const { req, res, next } = requestQueue.shift();
    activeRequests++;

    handleAIRequest(req, res, next).finally(() => {
      activeRequests--;
      processQueue();
    });
  }
  
  processingQueue = false;
}

async function handleAIRequest(req, res, next) {
  try {
    const { message, conversationHistory } = req.body;
    const userId = req.user.id;

    if (!message || typeof message !== 'string') {
      return res.status(400).json({ message: 'Message is required' });
    }

    const cacheKey = message.toLowerCase().trim().substring(0, 100);
    if (!detectRiskKeywords(message)) {
      const cached = responseCache.get(cacheKey);
      if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
        console.log('💾 Serving from cache');
        return res.json({
          message: cached.response,
          isEmergency: false
        });
      }
    }

    const hasRiskKeywords = detectRiskKeywords(message);

    if (hasRiskKeywords) {
      await pool.query(
        `INSERT INTO emergency_flags (user_id, flag_type, severity, context)
         VALUES ($1, $2, $3, $4)`,
        [userId, 'ai_keyword', 'critical', `Risk keywords detected in AI chat: ${message.substring(0, 200)}`]
      );

      return res.json({
        message: `I'm concerned about what you've shared. Your safety is important. Please reach out to:

• National Suicide Prevention Lifeline: ${process.env.EMERGENCY_HOTLINE || '988'}
• Crisis Text Line: Text HOME to 741741
• Institution Support: ${process.env.INSTITUTION_EMAIL || 'support@institution.edu'}

These services are available 24/7 and are here to help.`,
        isEmergency: true,
        emergencyContacts: {
          hotline: process.env.EMERGENCY_HOTLINE || '988',
          institutionEmail: process.env.INSTITUTION_EMAIL || 'support@institution.edu',
          institutionPhone: process.env.INSTITUTION_PHONE || '+1-800-HELP'
        }
      });
    }

    if (geminiClients.length === 0) {
      return res.json({
        message: 'I\'m here to listen and support you. While I\'m not a replacement for professional help, I can help you explore your feelings. Would you like to access our resource hub or speak with a counselor?',
        isEmergency: false
      });
    }

    let contextPrompt = 'You are a supportive, empathetic AI assistant for a mental health platform. ';
    contextPrompt += 'Respond naturally and conversationally, like a caring friend who listens well. ';
    contextPrompt += 'Keep responses brief and genuine. If users express serious concerns about self-harm or suicide, encourage them to seek professional help immediately. ';

    const screeningPromise = pool.query(
      `SELECT test_type, score, severity FROM screening_results 
       WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [userId]
    ).catch(err => {
      console.warn('Screening query error (non-blocking):', err.message);
      return { rows: [] };
    });

    let aiResponse;
    let lastError = null;
    let quotaErrors = 0;

    const maxKeyAttempts = Math.min(geminiClients.length, 3);
    for (let keyAttempt = 0; keyAttempt < maxKeyAttempts; keyAttempt++) {
      const geminiClient = getNextGeminiClient();
      
      if (!geminiClient) {
        console.error('❌ No available Gemini clients');
        break;
      }

      const maxModelAttempts = gemmaModels.length;
      let modelSuccess = false;
      
      for (let modelAttempt = 0; modelAttempt < maxModelAttempts; modelAttempt++) {
        const modelToUse = getNextGemmaModel(geminiClient);
        
        try {
          console.log(`🤖 Using key ${geminiClient.index + 1} (${geminiClient.key}) with model ${modelToUse}`);
          const model = geminiClient.client.getGenerativeModel({ model: modelToUse });

      const chatHistory = [];
      if (conversationHistory && Array.isArray(conversationHistory) && conversationHistory.length > 1) {
        const recentHistory = conversationHistory.slice(-4);
        for (const msg of recentHistory) {
          if (msg.role === 'user' || msg.role === 'assistant') {
            chatHistory.push({
              role: msg.role === 'user' ? 'user' : 'model',
              parts: [{ text: msg.content }]
            });
          }
        }
      }

      const screeningResult = await screeningPromise;
      if (screeningResult.rows.length > 0) {
        const latest = screeningResult.rows[0];
        contextPrompt += `The user recently completed a ${latest.test_type} screening with a ${latest.severity} severity score (${latest.score}). `;
      }
      
          const messageWithContext = contextPrompt + '\n\nUser: ' + message;
          
          console.log('📤 Sending message to Gemma model...');
          const startTime = Date.now();
          
          aiResponse = await callGeminiAPI(model, messageWithContext, chatHistory);
          
          const responseTime = Date.now() - startTime;
          console.log(`✅ Received response from key ${geminiClient.index + 1} model ${modelToUse} in ${responseTime}ms`);

          if (!detectRiskKeywords(message)) {
            responseCache.set(cacheKey, {
              response: aiResponse,
              timestamp: Date.now()
            });

            if (responseCache.size > 100) {
              const oldestKey = responseCache.keys().next().value;
              responseCache.delete(oldestKey);
            }
          }

          modelSuccess = true;
          return res.json({
            message: aiResponse,
            isEmergency: false
          });
          
        } catch (modelError) {
          console.error(`❌ Model ${modelToUse} error with key ${geminiClient.index + 1}:`, modelError.message);
          lastError = modelError;
          
          const errorMessage = modelError.message || '';

          markModelFailed(geminiClient, modelToUse);

          if (errorMessage.includes('429') || errorMessage.includes('quota') || errorMessage.includes('rate limit')) {

            console.log(`⚠️ Model ${modelToUse} hit quota. Trying next Gemma model...`);
            continue;
          } else {

            console.log(`⚠️ Model ${modelToUse} failed. Trying next Gemma model...`);
            await new Promise(resolve => setTimeout(resolve, 100));
            continue;
          }
        }
      }

      if (!modelSuccess) {
        console.warn(`⚠️ All Gemma models exhausted for key ${geminiClient.index + 1}. Moving to next API key...`);
        quotaErrors++;
        markClientFailed(geminiClient, lastError);

        if (quotaErrors >= maxKeyAttempts) {
          console.error('❌ All attempted keys and models exhausted. Failing fast.');
          break;
        }

        if (keyAttempt < maxKeyAttempts - 1) {
          await new Promise(resolve => setTimeout(resolve, 100));
          continue;
        }
      }
    }

    if (lastError) {
      const errorMessage = lastError.message || 'Unknown error';
      let userMessage = 'I\'m experiencing some technical difficulties with the AI service. ';

      if (errorMessage.includes('timeout')) {
        userMessage += 'The request took too long. Please try again with a shorter message.';
      } else if (errorMessage.includes('quota') || errorMessage.includes('429') || errorMessage.includes('rate limit')) {

        const retryAfterMatch = errorMessage.match(/retry in ([\d.]+)s/i);
        if (retryAfterMatch) {
          const retrySeconds = Math.ceil(parseFloat(retryAfterMatch[1]));
          userMessage += `All API keys have reached their usage limits. Please wait about ${retrySeconds} seconds and try again.`;
        } else {
          userMessage += 'All API keys have reached their usage limits for now. Please wait a few minutes and try again.';
        }
      } else if (errorMessage.includes('403') || errorMessage.includes('401')) {
        userMessage += 'There\'s an authentication issue. Please contact support.';
      } else {
        userMessage += 'Please try again in a moment, or contact support if the issue persists.';
      }
      
      return res.json({
        message: userMessage,
        isEmergency: false
      });
    }

    return res.json({
      message: 'I\'m experiencing some technical difficulties. Please try again in a moment.',
      isEmergency: false
    });
  } catch (error) {
    console.error('AI chat error:', error);
    res.status(500).json({ message: 'Failed to process chat message' });
  }
}

router.post('/chat', authenticate, requireStudent, aiRateLimiter, (req, res, next) => {

  if (activeRequests >= MAX_CONCURRENT_REQUESTS) {
    requestQueue.push({ req, res, next });
    console.log(`📋 Request queued. Queue length: ${requestQueue.length}`);
  } else {
    activeRequests++;
    handleAIRequest(req, res, next).finally(() => {
      activeRequests--;
      processQueue();
    });
  }
});

module.exports = router;
