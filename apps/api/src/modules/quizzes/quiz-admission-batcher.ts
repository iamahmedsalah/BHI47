// One in-flight transaction per quiz revision per API process. Requests that
// arrive while it commits fill the next batch; no HTTP success before commit.
type Entry<T> = {
  value: T;
  resolve: () => void;
  reject: (error: unknown) => void;
};
type Group<T> = {
  pending: Entry<T>[];
  running: boolean;
  timer?: ReturnType<typeof setTimeout>;
};

export class QuizAdmissionBatcher<T> {
  private readonly groups = new Map<string, Group<T>>();

  constructor(private readonly commit: (rows: T[]) => Promise<void>) {}

  add(key: string, value: T): Promise<void> {
    let group = this.groups.get(key);
    if (!group) {
      group = { pending: [], running: false };
      this.groups.set(key, group);
    }
    const current = group;
    return new Promise((resolve, reject) => {
      current.pending.push({ value, resolve, reject });
      if (current.running) return;
      if (current.pending.length >= 25) {
        clearTimeout(current.timer);
        void this.flush(key, current);
      } else if (!current.timer) {
        current.timer = setTimeout(() => void this.flush(key, current), 20);
      }
    });
  }

  private async flush(key: string, group: Group<T>) {
    group.running = true;
    while (group.pending.length) {
      await this.write(group.pending.splice(0, 25));
    }
    this.groups.delete(key);
  }

  private async write(entries: Entry<T>[]): Promise<void> {
    try {
      await this.commit(entries.map(({ value }) => value));
      for (const entry of entries) entry.resolve();
    } catch (error) {
      // A duplicate admission aborts the entire transaction. Isolate the
      // conflicting row; only that caller needs the existing resume path.
      if (entries.length > 1 && (error as { code?: number })?.code === 11000) {
        const rest = entries.splice(Math.ceil(entries.length / 2));
        await this.write(entries);
        await this.write(rest);
        return;
      }
      for (const entry of entries) entry.reject(error);
    }
  }
}
