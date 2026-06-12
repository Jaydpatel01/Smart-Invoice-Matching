const { GoogleGenAI } = require('@google/genai');

if (!process.env.GEMINI_API_KEY) {
  console.error(
    '❌  GEMINI_API_KEY is not set. Please add it to your .env file.\n' +
    '    Example: GEMINI_API_KEY=your_api_key_here'
  );
  process.exit(1);
}

const genAI = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

module.exports = genAI;
