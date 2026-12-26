// Sends tags and prints the cost header. Run with PROXY_URL and PROXY_KEY set: node examples/openai-sdk.ts
import OpenAI from 'openai';

const client = new OpenAI({
  baseURL: `${process.env.PROXY_URL}/v1`,
  apiKey: process.env.PROXY_KEY,
  defaultHeaders: { 'x-proxy-tags': 'feature=search,env=prod' },
});

const { data, response } = await client.chat.completions
  .create({ model: 'gpt-5-4-mini', messages: [{ role: 'user', content: 'Say hi.' }] })
  .withResponse();
console.log(data.choices[0].message.content, response.headers.get('x-proxy-cost-usd'));
