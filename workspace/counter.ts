export const label: string = 'counter';

export interface Counter {
  inc(by?: number): number;
  readonly value: number;
}

export function createCounter(start = 0): Counter {
  let value = start;
  return {
    inc(by = 1) {
      value += by;
      return value;
    },
    get value() {
      return value;
    },
  };
}

export function ping(name = 'world'): string {
  return `pong ${name}`;
}
