import { inspect } from "node:util";
import type { z } from "zod";

const MASK = "[secret]";

export interface Secret<T> {
  reveal(): T;
  toJSON(): "[secret]";
  toString(): "[secret]";
}

class SecretValue<T> implements Secret<T> {
  readonly #value: T;

  constructor(value: T) {
    this.#value = value;
  }

  reveal(): T {
    return this.#value;
  }

  toJSON(): "[secret]" {
    return MASK;
  }

  toString(): "[secret]" {
    return MASK;
  }

  [Symbol.toPrimitive](): "[secret]" {
    return MASK;
  }

  [inspect.custom](): "[secret]" {
    return MASK;
  }
}

/** Wraps the parsed value so logs, JSON and string conversions print "[secret]"; read it with reveal(). */
export function secret<T extends z.ZodType>(schema: T): z.ZodType<Secret<z.output<T>>> {
  return schema.transform((value) => new SecretValue(value));
}
