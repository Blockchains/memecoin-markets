// memecoin.markets has no TanStack server. createServerFn(...).handler(fn) runs fn in the browser;
// a source that refuses cross-origin reads simply fails and the copied code shows its own fallback.

export function createServerFn(_opts?: unknown) {
  const b = {
    validator: () => b, inputValidator: () => b, middleware: () => b,
    handler: <T,>(fn: (ctx: { data: any }) => T) => async (arg?: { data?: unknown }): Promise<Awaited<T>> => await fn({ data: arg?.data }),
  };
  return b;
}
