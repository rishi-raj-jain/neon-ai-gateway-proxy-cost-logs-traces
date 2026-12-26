// Sends tags and prints the cost header. Run with PROXY_URL and PROXY_KEY set: node examples/google-genai.ts
import { GoogleGenAI } from '@google/genai';

const ai = new GoogleGenAI({
  apiKey: process.env.PROXY_KEY,
  httpOptions: {
    baseUrl: `${process.env.PROXY_URL}/gemini`,
    apiVersion: 'v1beta',
    headers: { 'x-proxy-tags': 'feature=search,env=prod' },
  },
});

const result = await ai.models.generateContent({ model: 'gemini-3-8-flash', contents: 'Say hi.' });
console.log(result.text, result.sdkHttpResponse?.headers?.['x-proxy-cost-usd']);
