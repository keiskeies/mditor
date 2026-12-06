/**
 * Command bus (design doc §7.1 app/commands.ts).
 * Commands are the single action surface: menus, palette, keymap and buttons
 * all route through here, guaranteeing identical behavior + enabled-state.
 */
import { create } from "zustand";
import { t } from "../i18n/index.js";

export interface CommandContext {
  [key: string]: unknown;
}

export interface Command {
  id: string;
  titleKey: string; // i18n key
  group?: string;
  run(ctx?: CommandContext): void | Promise<void>;
  enabled?(): boolean;
}

class CommandRegistry {
  private cmds = new Map<string, Command>();
  private order: string[] = [];

  register(c: Command): void {
    if (this.cmds.has(c.id)) {
      // idempotent re-register (HMR / re-mount) replaces the definition
    }
    this.cmds.set(c.id, c);
    if (!this.order.includes(c.id)) this.order.push(c.id);
  }

  unregister(id: string): void {
    this.cmds.delete(id);
    this.order = this.order.filter((x) => x !== id);
  }

  get(id: string): Command | undefined {
    return this.cmds.get(id);
  }

  list(): Command[] {
    return this.order.map((id) => this.cmds.get(id)!).filter(Boolean);
  }

  isEnabled(id: string): boolean {
    const c = this.cmds.get(id);
    if (!c) return false;
    return c.enabled ? c.enabled() : true;
  }

  async run(id: string, ctx?: CommandContext): Promise<void> {
    const c = this.cmds.get(id);
    if (!c) return;
    if (c.enabled && !c.enabled()) return;
    await c.run(ctx);
  }

  title(id: string): string {
    const c = this.cmds.get(id);
    return c ? t(c.titleKey) : id;
  }
}

export const commands = new CommandRegistry();

/** recently used commands for palette ranking */
interface RecentStore {
  recent: string[];
  push(id: string): void;
}

export const useRecent = create<RecentStore>()((set) => ({
  recent: [],
  push(id) {
    set((s) => ({ recent: [id, ...s.recent.filter((x) => x !== id)].slice(0, 12) }));
  },
}));

export async function runCommand(id: string, ctx?: CommandContext): Promise<void> {
  useRecent.getState().push(id);
  await commands.run(id, ctx);
}
