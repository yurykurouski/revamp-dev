// REV-236: finds uses of the Interest model in a source file, however it is imported. Only the files that own the model
// may use it (see interest-isolation.spec.ts).

/** Source with comments blanked, so a mention in a comment is not a use */
const stripComments = (source: string): string =>
  source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

/** Descriptions of each use of the `Interest` model in the source; empty when there is none */
export function findInterestUses(source: string): string[] {
  const code = stripComments(source);
  const found: string[] = [];
  // (a) a braced import or re-export clause naming `Interest` as a whole word, over any number of lines
  for (const m of code.matchAll(
    /\b(?:import|export)\b(?:\s+type)?\s*(?:[\w$]+\s*,\s*)?\{([\s\S]*?)\}\s*from\s*['"][^'"]+['"]/g,
  )) {
    if (/(?<![\w$])Interest(?![\w$])/.test(m[1]!))
      found.push('a braced import or export names Interest');
  }
  // the model file itself, imported or re-exported by path
  if (/\bfrom\s*['"][^'"]*Interest\.model(?:\.js)?['"]/.test(code))
    found.push('imports the Interest model file');
  // (b) a default or namespace import, then `<name>.Interest`
  for (const m of code.matchAll(
    /\bimport\s+(?:type\s+)?(?:\*\s+as\s+([\w$]+)|([\w$]+)(?:\s*,\s*\{[\s\S]*?\})?)\s+from\s*['"]/g,
  )) {
    const name = m[1] ?? m[2]!;
    if (
      new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}\\s*\\.\\s*Interest(?![\\w$])`).test(code)
    )
      found.push(`uses ${name}.Interest`);
  }
  // (c) require() destructuring naming `Interest`
  for (const m of code.matchAll(/\{([^{}]*)\}\s*=\s*require\s*\(/g)) {
    if (/(?<![\w$])Interest(?![\w$])/.test(m[1]!)) found.push('require() destructures Interest');
  }
  return found;
}
