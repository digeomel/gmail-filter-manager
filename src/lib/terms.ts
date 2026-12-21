/**
 * Gmail criteria fields often hold a plain list of alternatives:
 *   dzone.com OR neo4j.com OR "Ruben Hassid"      (also accepted: {dzone.com neo4j.com})
 * These helpers turn such a value into terms and back, so it can be edited as chips.
 * Anything more complex (AND, grouping, negation, operators) is left alone: splitOrTerms
 * returns null and the UI falls back to plain text.
 */

type Token = { kind: 'word' | 'quoted' | 'open' | 'close' | 'lbrace' | 'rbrace'; text: string };

function tokenize(value: string): Token[] | null {
  const tokens: Token[] = [];
  let i = 0;
  while (i < value.length) {
    const ch = value[i];
    if (/\s/.test(ch)) {
      i++;
    } else if (ch === '"') {
      const end = value.indexOf('"', i + 1);
      if (end < 0) return null; // unbalanced quote
      tokens.push({ kind: 'quoted', text: value.slice(i, end + 1) });
      i = end + 1;
    } else if ('(){}'.includes(ch)) {
      tokens.push({ kind: ({ '(': 'open', ')': 'close', '{': 'lbrace', '}': 'rbrace' } as const)[ch as '(' | ')' | '{' | '}'], text: ch });
      i++;
    } else {
      let j = i;
      while (j < value.length && !/[\s"(){}]/.test(value[j])) j++;
      tokens.push({ kind: 'word', text: value.slice(i, j) });
      i = j;
    }
  }
  return tokens;
}

const isTerm = (t: Token) =>
  t.kind === 'quoted' || (t.kind === 'word' && t.text !== 'OR' && t.text !== 'AND' && !t.text.startsWith('-'));

/** Terms of a plain OR list (a single term counts too); [] for empty; null when it isn't one. */
export function splitOrTerms(value: string): string[] | null {
  let tokens = tokenize(value.trim());
  if (!tokens) return null;
  if (!tokens.length) return [];

  // Unwrap one pair of surrounding parentheses: "(a OR b)".
  if (tokens[0].kind === 'open' && tokens[tokens.length - 1].kind === 'close') tokens = tokens.slice(1, -1);

  // Gmail's {a b c} means "any of".
  if (tokens.length >= 2 && tokens[0].kind === 'lbrace' && tokens[tokens.length - 1].kind === 'rbrace') {
    const inner = tokens.slice(1, -1);
    return inner.length && inner.every(isTerm) ? inner.map((t) => t.text) : null;
  }

  // term (OR term)*
  const terms: string[] = [];
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (k % 2 === 0) {
      if (!isTerm(t)) return null;
      terms.push(t.text);
    } else if (!(t.kind === 'word' && t.text === 'OR')) {
      return null;
    }
  }
  return tokens.length % 2 === 1 ? terms : null; // must not end with OR
}

export function joinOrTerms(terms: string[]): string {
  return terms.join(' OR ');
}

/**
 * Cleans one typed or pasted term. Multi-word terms become quoted phrases so they stay one
 * alternative. Returns '' for nothing usable.
 */
export function normalizeTerm(raw: string): string {
  let t = raw.trim().replace(/\s+/g, ' ');
  if (!t) return '';
  if (t.startsWith('"') && t.endsWith('"') && t.length >= 2) t = t.slice(1, -1).trim();
  t = t.replace(/"/g, '');
  if (!t) return '';
  return /[\s(){}]/.test(t) || t === 'OR' || t === 'AND' ? `"${t}"` : t;
}

/** Comparison key: case-insensitive, quotes ignored. */
export function termKey(term: string): string {
  return term.replace(/"/g, '').trim().toLowerCase();
}

/** Splits user input (typed or pasted) into normalized terms: OR lists, commas, semicolons, new lines. */
export function parseInput(raw: string): string[] {
  const asList = splitOrTerms(raw);
  const parts = asList && asList.length > 1 ? asList : raw.split(/[,;\n]+/);
  return parts.map(normalizeTerm).filter(Boolean);
}
