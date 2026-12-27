/** Remembers answers by id for a while, so that they are not asked for again. */
export class Recent<T> {
  private readonly answers = new Map<number, { expires: number; value: T }>();

  constructor(
    private readonly lifetimeMs: number,
    private readonly maxSize: number
  ) {}

  /** @returns The answer in an object, because it can be undefined itself. */
  get(id: number): { value: T } | undefined {
    const known = this.answers.get(id);
    return known && known.expires > Date.now() ? known : undefined;
  }

  set(id: number, value: T): void {
    const now = Date.now();
    this.answers.set(id, { expires: now + this.lifetimeMs, value });
    if (this.answers.size <= this.maxSize) return;
    for (const [key, { expires }] of this.answers) if (expires <= now) this.answers.delete(key);
    const oldest = this.answers.keys().next();
    if (this.answers.size > this.maxSize && !oldest.done) this.answers.delete(oldest.value);
  }
}
