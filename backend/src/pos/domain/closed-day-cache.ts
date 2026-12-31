/**
 * Figures of CLOSED business days (as at their close; they do not change), kept in memory by the day's id: the dashboard's
 * totals (DASH-1) and what each day sold (Mahir 8.7). Of more than `max` days the one kept longest goes first.
 */
export class ClosedDayCache<T> {
  private readonly days = new Map<string, T>();
  constructor(private readonly max = Number.POSITIVE_INFINITY) {}
  get(id: string): T | undefined { return this.days.get(id); }
  set(id: string, value: T): void {
    this.days.set(id, value);
    if (this.days.size > this.max) this.days.delete(this.days.keys().next().value!);
  }
}
