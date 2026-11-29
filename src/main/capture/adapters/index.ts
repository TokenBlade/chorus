import { ProviderWireRegistry } from '../registry'
import { chatgptAdapter } from './chatgpt'
import { claudeAdapter } from './claude'

/** Wire adapters enabled in the MVP (design §7.2; DeepSeek/Kimi/Z.AI follow). */
export function createDefaultWireRegistry(): ProviderWireRegistry {
  return new ProviderWireRegistry([chatgptAdapter, claudeAdapter])
}
