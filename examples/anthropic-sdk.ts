// Sends tags and prints the cost header. Run with PROXY_URL and PROXY_KEY set: node examples/anthropic-sdk.ts
import Anthropic from '@anthropic-ai/sdk';

const client = new Anthropic({
  baseURL: `${process.env.PROXY_URL}/anthropic`,
  apiKey: process.env.PROXY_KEY,
  defaultHeaders: { 'x-proxy-tags': 'feature=search,env=prod' },
});

const { data, response } = await client.messages
  .create({ model: 'claude-haiku-5-5', max_tokens: 200, messages: [{ role: 'user', content: 'Say hi.' }] })
  .withResponse();
console.log(data.content, response.headers.get('x-proxy-cost-usd'));
