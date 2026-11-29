import { AttemptBudgetLimits } from "@issuelens/api-client";
export class BudgetTracker {
  files = 0;
  bytes = 0;
  turns = 0;
  tokens: number | null = null;
  reserveSourceRead(estimatedBytes: number) {
    if (
      this.turns >= AttemptBudgetLimits.maxTurns ||
      this.files >= AttemptBudgetLimits.maxFiles ||
      this.bytes + estimatedBytes > AttemptBudgetLimits.maxBytes
    )
      return null;
    this.files++;
    this.bytes += estimatedBytes;
    return {
      cancel: () => {
        this.files--;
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
