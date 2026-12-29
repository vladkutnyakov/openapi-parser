import type { PluginContext } from '@vladkutnyakov/qapi-plugin-runtime';

export interface PluginCommand {
  id: string;
  title: string;
  description?: string;
  run: () => void | Promise<void>;
}

/** Сервис `commands`: именованные действия, которые плагин показывает пользователю. */
export class CommandRegistry {
  private commands = new Map<string, PluginCommand>();
  private listeners = new Set<() => void>();

  register(command: PluginCommand): () => void {
    if (!command || typeof command !== 'object') {
      throw new TypeError('Command must be an object');
    }
    if (typeof command.id !== 'string' || !command.id.trim()) {
      throw new TypeError('Command id must be a non-empty string');
    }
    if (typeof command.title !== 'string' || !command.title.trim()) {
      throw new TypeError('Command title must be a non-empty string');
    }
    if (typeof command.run !== 'function') {
      throw new TypeError('Command run must be a function');
    }
    if (this.commands.has(command.id)) {
      throw new Error(`Command "${command.id}" is already registered`);
    }

    const stored: PluginCommand = {
      id: command.id,
      title: command.title,
      description: command.description,
      run: command.run,
    };
    this.commands.set(stored.id, stored);
    this.changed();

    return () => {
      if (this.commands.get(stored.id) !== stored) return;
      this.commands.delete(stored.id);
      this.changed();
    };
  }

  list(): PluginCommand[] {
    return [...this.commands.values()];
  }

  async run(id: string): Promise<void> {
    const command = this.commands.get(id);
    if (!command) throw new Error(`Command "${id}" is not registered`);
    await command.run();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Представление сервиса для одного плагина: регистрация привязана к его
   * жизненному циклу через `ctx.effect`, а префикс `builtin:` зарезервирован.
   */
  scoped(ctx: PluginContext): Pick<CommandRegistry, 'register'> {
    return {
      register: (command: PluginCommand) =>
        ctx.effect(() => {
          if (command?.id?.startsWith('builtin:') && !ctx.pluginId.startsWith('builtin:')) {
            throw new Error('Reserved command id');
          }
          return this.register(command);
        }),
    };
  }

  private changed(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // ошибка подписчика интерфейса не должна ломать реестр команд
      }
    }
  }
}

/** Работает на чистой установке, без внешних сервисов. */
export const PLUGIN_EXAMPLE = `({
  inject: ['ui'],
  apply(ctx) {
    ctx.ui.registerTab({
      id: ctx.pluginId + '/operation',
      title: 'OpenAPI JSON',
      render({ endpoint }) {
        return JSON.stringify(endpoint.operation, null, 2);
      },
    });
  },
})`;
