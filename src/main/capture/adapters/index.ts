import { ProviderWireRegistry } from '../registry'
import { chatgptAdapter } from './chatgpt'
import { claudeAdapter } from './claude'
import { deepseekAdapter } from './deepseek'
import { kimiAdapter } from './kimi'
import { zaiAdapter } from './zai'

/**
 * Wire adapters enabled in the MVP+. Gemini stays manual/accessibility for now
 * (design §7.2); its batchexecute RPC is not worth a parser yet.
 */
export function createDefaultWireRegistry(): ProviderWireRegistry {
  return new ProviderWireRegistry([
    chatgptAdapter,
    claudeAdapter,
    deepseekAdapter,
    kimiAdapter,
    zaiAdapter,
  ])
}
