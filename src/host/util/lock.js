/**
 * Minimal async serialisation helpers (no dependencies).
 */

/** A tail-chained queue: tasks run strictly one after another; a failed task does not stall the queue. */
export function createSerialQueue() {
  let tail = Promise.resolve();
  /**
   * @template T
   * @param {() => Promise<T> | T} task
   * @returns {Promise<T>}
   */
  return function enqueue(task) {
    const run = tail.then(task, task);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}
