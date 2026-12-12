// Pure helpers for the check that the OpenAPI reference (../Revamp-docs/api-docs/reference/openapi.yaml) describes every
// API route (REV-263). No I/O here; route-auth.spec.ts reads the file when REVAMP_OPENAPI_SPEC points at it.

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

/** One handler is registered for both paths, so the reference documents them as one operation (the `.gif` form) */
export const OPERATION_ALIASES: Record<string, string> = {
  'GET /track/open/{token}': 'GET /track/open/{token}.gif',
};

/** Every `METHOD /path` under `paths` of a parsed OpenAPI document; keys such as `parameters` or `summary` are ignored */
export function specOperations(doc: unknown): string[] {
  const paths = (doc as { paths?: Record<string, Record<string, unknown>> } | null)?.paths ?? {};
  return Object.entries(paths)
    .flatMap(([path, item]) =>
      METHODS.filter((method) => item && typeof item === 'object' && method in item).map(
        (method) => `${method.toUpperCase()} ${path}`,
      ),
    )
    .sort();
}

/** An Express route (`GET /leads/:id`) in the reference's form (`GET /leads/{id}`) */
export const apiOperation = (route: string): string => route.replace(/:([A-Za-z0-9_]+)/g, '{$1}');

// Parameter names may differ between the code and the reference (`{id}` vs `{viewToken}`); only the shape must match
const mask = (operation: string): string => operation.replace(/\{[^}]*\}/g, '{}');

/** Routes of the API that the reference lacks (`missing`) and operations of the reference that no route serves (`extra`) */
export function compareOperations(
  routes: string[],
  spec: string[],
): { missing: string[]; extra: string[] } {
  const actual = new Map<string, string>();
  for (const route of routes) {
    const operation = apiOperation(route);
    actual.set(
      mask(OPERATION_ALIASES[operation] ?? operation),
      OPERATION_ALIASES[operation] ?? operation,
    );
  }
  const documented = new Map(spec.map((operation) => [mask(operation), operation] as const));
  return {
    missing: [...actual]
      .filter(([key]) => !documented.has(key))
      .map(([, operation]) => operation)
      .sort(),
    extra: [...documented]
      .filter(([key]) => !actual.has(key))
      .map(([, operation]) => operation)
      .sort(),
  };
}
