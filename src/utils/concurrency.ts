export async function runWithConcurrency<T>(
    items: readonly T[],
    concurrency: number,
    worker: (item: T, index: number) => Promise<void>,
    shouldStop?: () => boolean
): Promise<void> {
    if (items.length === 0) {
        return;
    }
    const limit = Math.max(1, Math.min(Math.floor(concurrency), items.length));
    let nextIndex = 0;
    const runners: Promise<void>[] = [];
    for (let i = 0; i < limit; i++) {
        runners.push((async () => {
            while (true) {
                if (shouldStop?.()) {
                    return;
                }
                const current = nextIndex++;
                if (current >= items.length) {
                    return;
                }
                await worker(items[current], current);
            }
        })());
    }
    await Promise.all(runners);
}
