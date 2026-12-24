/** Where long work is: the part it is on, and how much of that part is done (0..1). */
export interface StepMark {
  part: string;
  done: number;
  /** Nothing to do until something outside is ready (the graphics card): come back a little later. */
  wait?: boolean;
}

/**
 * Long work that says where a break is fine. The browser runs it in slices so
 * the page stays alive (`BuildRunner`), everyone else straight through with
 * `runSteps`: it is the same code in the same order, so the result is the same.
 */
export type Steps<T> = Generator<StepMark, T, void>;

export function runSteps<T>(steps: Steps<T>): T {
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
  }
}
