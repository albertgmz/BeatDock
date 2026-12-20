// Per-guild playback state that lives outside the lavalink-client player.
export class PlayerState {
  readonly #autoplay = new Map<string, boolean>();
  readonly #active = new Set<string>();

  constructor(private readonly autoplayDefault: boolean) {}

  isAutoplay(guildId: string): boolean {
    return this.#autoplay.get(guildId) ?? false;
  }

  setAutoplay(guildId: string, enabled: boolean): void {
    this.#autoplay.set(guildId, enabled);
  }

  // Forgets the guild's choice so the next track start applies the default again.
  resetAutoplay(guildId: string): void {
    this.#autoplay.delete(guildId);
  }

  trackStarted(guildId: string): void {
    if (!this.#autoplay.has(guildId)) this.#autoplay.set(guildId, this.autoplayDefault);
    this.#active.add(guildId);
  }

  get activeCount(): number {
    return this.#active.size;
  }

  forgetGuild(guildId: string): void {
    this.#autoplay.delete(guildId);
    this.#active.delete(guildId);
  }
}
