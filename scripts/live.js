import { providers } from '../src/main/core.js';
import { ProviderClient } from '../src/main/provider.js';
import { CodexClient } from '../src/main/codex.js';

const candidates = [
  ['openai', process.env.OPENAI_API_KEY, process.env.FORMA_OPENAI_MODEL],
  ['agentrouter', process.env.AGENTROUTER_API_KEY, process.env.FORMA_AGENTROUTER_MODEL]
];
let failed = false;
for (const [id, credential, model] of candidates) {
  if (!credential) {
    console.log(JSON.stringify({ provider: id, result: 'missing_credentials' }));
    continue;
  }
  const settings = { ...providers[id], model: model || providers[id].model };
  const direct = settings.connection !== 'codex';
  const args = { id, settings, credential: credential.trim() };
  const client = direct ? new ProviderClient(args) : new CodexClient(args);
  if (direct) {
    try {
      const count = (await client.models()).length;
      console.log(JSON.stringify({ provider: id, check: 'models', result: 'received', count }));
    } catch (error) {
      failed = true;
      console.log(JSON.stringify({ provider: id, check: 'models', result: error.code || 'failed', status: error.details?.status }));
    }
  }
  try {
    const result = await client.complete({
      messages: [{ role: 'user', content: 'Reply with only OK.' }], maxOutput: 32, signal: AbortSignal.timeout(30000)
    });
    const ok = result.text.trim() === 'OK';
    console.log(JSON.stringify({ provider: id, check: 'generation', result: ok ? 'verified' : 'unexpected_response', usageReported: Boolean(result.usage) }));
    failed ||= !ok;
  } catch (error) {
    failed = true;
    console.log(JSON.stringify({ provider: id, check: 'generation', result: error.code || 'failed', status: error.details?.status }));
  }
}
process.exitCode = Number(failed);
