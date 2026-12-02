import { AttemptBudgetLimits } from "@issuelens/api-client";
export class BudgetTracker {
  files = 0;
  bytes = 0;
  turns = 0;
  tokens: number | null = null;
  private reservations = new Map<string, number>();

  // A partial read of a previously opened path costs bytes, but no extra file slot.
  // false denotes directory or search metadata.
  reserveSourceRead(estimatedBytes: number, path?: string | false) {
    const previous =
      typeof path === "string" ? (this.reservations.get(path) ?? 0) : 0;
    const newFile = path !== false && previous === 0;
    if (
      this.turns >= AttemptBudgetLimits.maxTurns ||
      (newFile && this.files >= AttemptBudgetLimits.maxFiles) ||
      this.bytes + estimatedBytes > AttemptBudgetLimits.maxBytes
    )
      return null;
    if (newFile) this.files++;
    if (typeof path === "string") this.reservations.set(path, previous + 1);
    this.bytes += estimatedBytes;
    return {
      cancel: () => {
        if (typeof path === "string") {
          const remaining = this.reservations.get(path)! - 1;
          if (remaining) this.reservations.set(path, remaining);
          else {
            this.reservations.delete(path);
            this.files--;
          }
        } else if (newFile) this.files--;
        this.bytes -= estimatedBytes;
      },
      settle: (actualBytes: number) => {
        this.bytes -= estimatedBytes - actualBytes;
      },
    };
  }
  snapshot() {
    return {
      files: this.files,
      bytes: this.bytes,
      turns: this.turns,
      tokens: this.tokens,
    };
  }
}
