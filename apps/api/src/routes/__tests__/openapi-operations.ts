// Pure helpers for the check that the OpenAPI document of the registry (apps/api/src/openapi) describes every API route
// (REV-263, REV-178). The document is built from code, so the comparison runs on every PR; no I/O here.

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

/** One handler is registered for both paths, so the document describes them as one operation (the `.gif` form) */
export const OPERATION_ALIASES: Record<string, string> = {
  'GET /track/open/{token}': 'GET /track/open/{token}.gif',
};

/** An operation in the document's form (`GET /track/open/{token}.gif`) for an operation in the route's form */
export const documentedOperation = (operation: string): string =>
  OPERATION_ALIASES[operation] ?? operation;

/** Every `METHOD /path` under `paths` of an OpenAPI document; keys such as `parameters` or `summary` are ignored */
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

/** An Express route (`GET /leads/:id`) in the document's form (`GET /leads/{id}`) */
export const apiOperation = (route: string): string => route.replace(/:([A-Za-z0-9_]+)/g, '{$1}');

// Parameter names may differ between the code and the document (`{id}` vs `{viewToken}`); only the shape must match
const mask = (operation: string): string => operation.replace(/\{[^}]*\}/g, '{}');

/** Routes of the API the document lacks (`missing`) and operations of the document that no route serves (`extra`) */
export function compareOperations(
  routes: string[],
  spec: string[],
): { missing: string[]; extra: string[] } {
  const actual = new Map<string, string>();
  for (const route of routes) {
    const operation = documentedOperation(apiOperation(route));
    actual.set(mask(operation), operation);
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
