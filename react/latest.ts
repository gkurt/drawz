/** A plain object of options, not a class instance, an array or a picture. */
function plain(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Where the latest options are: a React ref, or the place in one a nested object is. */
interface Latest {
  readonly current: unknown;
}

/**
 * `given` with each callback, at any depth of plain objects, calling the one `latest` holds
 * at that place now: what reads its options once (a controller, a mounted surface) stays
 * current as the component renders again or is hot reloaded, without being rebuilt. Whether a
 * callback is given is read once; one the latest render left out is the first one still.
 * The keys in `skip` are handed over as they are.
 */
export function following<T extends object>(given: T, latest: Latest, skip: readonly string[] = []): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(given)) out[key] = skip.includes(key) ? value : follow(given, value, key, latest);

  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the same keys, each of the same type
  return out as T;
}

function follow(owner: object, value: unknown, key: string, latest: Latest): unknown {
  const holder = () => {
    const parent = latest.current;
    return plain(parent) ? parent : null;
  };
  if (plain(value)) {
    return following(value, {
      get current() {
        return holder()?.[key];
      },
    });
  }
  if (typeof value !== 'function') return value;
  return (...args: unknown[]): unknown => {
    const parent = holder();
    const current = parent?.[key];
    // Called on the object it came from, for a method that reads `this`.
    return typeof current === 'function' ? Reflect.apply(current, parent, args) : Reflect.apply(value, owner, args);
  };
}
