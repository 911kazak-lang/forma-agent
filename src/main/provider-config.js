import { parse } from 'smol-toml';
import { AppError, endpoint, providerIdForUrl, providers } from './core.js';

export function importCodexConfig(text) {
  try {
    const value = parse(text);
    const active = typeof value.model_provider === 'string' ? value.model_provider : 'openai';
    const table = value.model_providers;
    const provider = table && Object.hasOwn(table, active) ? table[active] : {};
    const url = provider.base_url ? endpoint(provider.base_url) : active === 'openai' ? providers.openai.url : '';
    if (!url || typeof value.model !== 'string' || !value.model.trim()) throw new AppError('providerConfigFile');
    const id = providerIdForUrl(url);
    const wire = provider.wire_api === 'chat' ? 'chat' : 'responses';
    const envKey = provider.env_key || (id === 'openai' ? 'OPENAI_API_KEY' : '');
    if (envKey && !/^[A-Z_][A-Z0-9_]{0,127}$/i.test(envKey)) throw new AppError('invalidEnvKey');
    return { id, settings: { url, model: value.model, wire, envKey, connection: id === 'agentrouter' && wire === 'responses' ? 'codex' : 'direct' } };
  } catch {
    throw new AppError('providerConfigFile');
  }
}
