// Sends tags and prints the cost header. Run with PROXY_URL and PROXY_KEY set: node examples/ai-sdk.ts
import { createNeon } from '@neon/ai-sdk-provider';
import { generateText } from 'ai';

const neon = createNeon({ baseURL: process.env.PROXY_URL, apiKey: process.env.PROXY_KEY });

const { text, response } = await generateText({
  model: neon('claude-haiku-5-5'),
  prompt: 'Say hi.',
  headers: { 'x-proxy-tags': 'feature=search,env=prod' },
});
console.log(text, response.headers?.['x-proxy-cost-usd']);
