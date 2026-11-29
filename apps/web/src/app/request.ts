// Each resource slot accepts only the latest request, including repeated reads of the same ID.
export class LatestRequest {
  private current?: { target: string };

  begin(target: string) {
    const request = { target };
    this.current = request;
    return () => this.current === request;
  }

  invalidate() {
    delete this.current;
  }
}
